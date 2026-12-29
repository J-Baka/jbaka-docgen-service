import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { createAgentClient, AgentApiError } from '../src/lib/agent-api.js';
import { agentDemoRoutes } from '../src/routes/agent.js';

// ---- Agent API client, against a fake fetch ----

function fakeSalesforce() {
  const calls = [];
  let tokens = 0;
  let expireNext = false;
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body });
    if (String(url).endsWith('/services/oauth2/token')) {
      tokens += 1;
      return json(200, { access_token: `tok${tokens}`, api_instance_url: 'https://api.example.com' });
    }
    if (expireNext) {
      expireNext = false;
      return json(401, { error: 'expired' });
    }
    if (String(url).endsWith('/agents/AGENT/sessions')) {
      return json(200, { sessionId: 'sess-1', messages: [{ type: 'Inform', message: 'Hi there!' }] });
    }
    if (String(url).endsWith('/sessions/sess-1/messages')) {
      return json(200, { messages: [{ type: 'Inform', message: 'Answer one.' }, { type: 'Inform', message: 'Answer two.' }] });
    }
    if (String(url).endsWith('/sessions/missing/messages')) return new Response('', { status: 404 });
    if (init.method === 'DELETE') return new Response('', { status: 204 });
    return json(500, {});
  };
  return { fetch, calls, expire: () => { expireNext = true; }, tokenCount: () => tokens };
}

const opts = (sf) => ({ myDomain: 'https://org.example.com', clientId: 'id', clientSecret: 'secret', agentId: 'AGENT', fetch: sf.fetch });

test('agent client logs in once, starts a session and joins reply messages', async () => {
  const sf = fakeSalesforce();
  const client = createAgentClient(opts(sf));
  const { sessionId, welcome } = await client.startSession('key-1');
  assert.equal(sessionId, 'sess-1');
  assert.equal(welcome, 'Hi there!');
  assert.equal(await client.send('sess-1', 1, 'Hello'), 'Answer one.\n\nAnswer two.');
  assert.equal(sf.tokenCount(), 1, 'token is reused');

  const start = sf.calls.find((c) => c.url.endsWith('/sessions') && c.method === 'POST');
  assert.equal(start.url, 'https://api.example.com/einstein/ai-agent/v1/agents/AGENT/sessions');
  assert.equal(start.headers.authorization, 'Bearer tok1');
  const body = JSON.parse(start.body);
  assert.equal(body.externalSessionKey, 'key-1');
  assert.equal(body.instanceConfig.endpoint, 'https://org.example.com');
  assert.equal(body.bypassUser, true);

  const msg = JSON.parse(sf.calls.find((c) => c.url.endsWith('/messages')).body);
  assert.deepEqual(msg, { message: { sequenceId: 1, type: 'Text', text: 'Hello' } });
});

test('agent client logs in again once when the token is rejected', async () => {
  const sf = fakeSalesforce();
  const client = createAgentClient(opts(sf));
  await client.startSession('key-1');
  sf.expire();
  assert.equal(await client.send('sess-1', 1, 'Hello'), 'Answer one.\n\nAnswer two.');
  assert.equal(sf.tokenCount(), 2);
});

test('agent client reports a missing session as a 404 error', async () => {
  const sf = fakeSalesforce();
  const client = createAgentClient(opts(sf));
  await assert.rejects(client.send('missing', 1, 'Hello'), (err) => err instanceof AgentApiError && err.status === 404);
});

// ---- Proxy routes, against a fake client ----

async function buildRoutes(client, now = () => Date.parse('2026-12-29T12:00:00Z')) {
  const app = Fastify();
  await app.register(rateLimit, { global: false });
  await app.register(agentDemoRoutes, { prefix: '/demo', client, now });
  return app;
}

function fakeClient() {
  const sent = [];
  const ended = [];
  let n = 0;
  return {
    sent,
    ended,
    startSession: async () => ({ sessionId: `sf-${++n}`, welcome: 'Welcome!' }),
    send: async (sessionId, seq, text) => {
      sent.push({ sessionId, seq, text });
      return `You said: ${text}`;
    },
    endSession: async (sessionId) => { ended.push(sessionId); },
  };
}

test('chat routes start a chat, relay messages in sequence and end it', async () => {
  const client = fakeClient();
  const app = await buildRoutes(client);

  const start = await app.inject({ method: 'POST', url: '/demo/agent/chats' });
  assert.equal(start.statusCode, 201);
  const { chatId, welcome, maxMessages } = start.json();
  assert.match(chatId, /^[0-9a-f-]{36}$/);
  assert.equal(welcome, 'Welcome!');
  assert.equal(maxMessages, 20);
  assert.ok(!('sessionId' in start.json()), "Salesforce's session id stays on the server");

  for (const [i, text] of ['Hi', 'Certifications?'].entries()) {
    const res = await app.inject({ method: 'POST', url: `/demo/agent/chats/${chatId}/messages`, payload: { text: `  ${text} ` } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().reply, `You said: ${text}`);
    assert.equal(res.json().remaining, 20 - (i + 1));
  }
  assert.deepEqual(client.sent.map((s) => [s.sessionId, s.seq]), [['sf-1', 1], ['sf-1', 2]]);

  const end = await app.inject({ method: 'POST', url: `/demo/agent/chats/${chatId}/end` });
  assert.equal(end.statusCode, 204);
  assert.deepEqual(client.ended, ['sf-1']);

  const after = await app.inject({ method: 'POST', url: `/demo/agent/chats/${chatId}/messages`, payload: { text: 'Hi' } });
  assert.equal(after.statusCode, 410);
  await app.close();
});

test('chat routes reject unknown chats, bad input and long messages', async () => {
  const app = await buildRoutes(fakeClient());
  const unknown = await app.inject({ method: 'POST', url: '/demo/agent/chats/9b2f1a3e-0000-4000-8000-000000000000/messages', payload: { text: 'Hi' } });
  assert.equal(unknown.statusCode, 410);
  const notUuid = await app.inject({ method: 'POST', url: '/demo/agent/chats/abc/messages', payload: { text: 'Hi' } });
  assert.equal(notUuid.statusCode, 400);

  const { chatId } = (await app.inject({ method: 'POST', url: '/demo/agent/chats' })).json();
  const empty = await app.inject({ method: 'POST', url: `/demo/agent/chats/${chatId}/messages`, payload: { text: '' } });
  assert.equal(empty.statusCode, 400);
  const long = await app.inject({ method: 'POST', url: `/demo/agent/chats/${chatId}/messages`, payload: { text: 'x'.repeat(501) } });
  assert.equal(long.statusCode, 400);
  const blank = await app.inject({ method: 'POST', url: `/demo/agent/chats/${chatId}/messages`, payload: { text: '   ' } });
  assert.equal(blank.statusCode, 400);
  await app.close();
});

test('chat routes cap messages per chat', async () => {
  const app = await buildRoutes(fakeClient());
  const { chatId } = (await app.inject({ method: 'POST', url: '/demo/agent/chats' })).json();
  // 19 answered messages, inside the per-IP limit of 20 a minute
  for (let i = 0; i < 19; i++) {
    const res = await app.inject({ method: 'POST', url: `/demo/agent/chats/${chatId}/messages`, payload: { text: `m${i}` } });
    assert.equal(res.statusCode, 200);
  }
  const last = await app.inject({ method: 'POST', url: `/demo/agent/chats/${chatId}/messages`, payload: { text: 'm19' } });
  assert.equal(last.json().remaining, 0);
  await app.close();
});

test('chat routes expire chats after 30 minutes', async () => {
  let t = Date.parse('2026-12-29T12:00:00Z');
  const app = await buildRoutes(fakeClient(), () => t);
  const { chatId } = (await app.inject({ method: 'POST', url: '/demo/agent/chats' })).json();
  t += 31 * 60 * 1000;
  const expired = await app.inject({ method: 'POST', url: `/demo/agent/chats/${chatId}/messages`, payload: { text: 'Hi' } });
  assert.equal(expired.statusCode, 410);
  await app.close();
});

test('chat routes answer 503 when Salesforce is not configured, and 502 when it fails', async () => {
  const off = await buildRoutes(null);
  // opts.client null falls back to config, which has no Salesforce settings in tests
  assert.equal((await off.inject({ method: 'POST', url: '/demo/agent/chats' })).statusCode, 503);
  await off.close();

  const broken = await buildRoutes({ ...fakeClient(), startSession: async () => { throw new AgentApiError('down', 502); } });
  const res = await broken.inject({ method: 'POST', url: '/demo/agent/chats' });
  assert.equal(res.statusCode, 502);
  assert.match(res.json().error, /did not answer/);
  await broken.close();
});
