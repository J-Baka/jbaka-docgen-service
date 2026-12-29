// Public chat proxy for the portfolio's Agentforce assistant (the Portfolio_Guide agent).
//
// The site can't hold Salesforce credentials, so the browser talks to these routes and this
// service talks to the Agent API. Fenced in like the other /demo routes:
// - per-IP rate limits, a global daily cap on new chats, and a per-chat message cap
// - messages are short plain text
// - a chat ID is only usable if this process created it, so the proxy can't be pointed at
//   other Agent API sessions; chats expire after CHAT_TTL_MS
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { createAgentClient, AgentApiError } from '../lib/agent-api.js';

const MAX_MESSAGE_CHARS = 500;
const MAX_MESSAGES_PER_CHAT = 20;
const CHAT_TTL_MS = 30 * 60 * 1000;

const clientKey = (req) => req.headers['fly-client-ip'] ?? req.ip;

const chatParams = {
  type: 'object',
  properties: { id: { type: 'string', format: 'uuid' } },
  required: ['id'],
};

const messageBody = {
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: { text: { type: 'string', minLength: 1, maxLength: MAX_MESSAGE_CHARS, pattern: '\\S' } }, // not blank
};

/**
 * @param {import('fastify').FastifyInstance} app
 * @param {{ client?: ReturnType<typeof createAgentClient>, now?: () => number }} opts  (tests inject these)
 */
export async function agentDemoRoutes(app, opts) {
  const sf = config.agent;
  const client =
    opts.client ??
    (sf.myDomain && sf.clientId && sf.clientSecret && sf.agentId ? createAgentClient(sf) : null);
  const now = opts.now ?? Date.now;

  // chatId (ours, handed to the browser) -> { sessionId (Salesforce's), seq, createdAt, ip }
  const chats = new Map();
  let day = '';
  let chatsToday = 0;

  const sweep = () => {
    for (const [id, c] of chats) {
      if (now() - c.createdAt > CHAT_TTL_MS) {
        chats.delete(id);
        client?.endSession(c.sessionId).catch(() => {});
      }
    }
  };
  const timer = setInterval(sweep, 60_000);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));

  const unavailable = (reply) =>
    reply.code(503).send({ error: 'The chat assistant is not available right now. Please use the contact links instead.' });

  const fail = (req, reply, err) => {
    req.log.warn({ err: err.message }, 'agent api call failed');
    if (err instanceof AgentApiError && err.status === 404) {
      return reply.code(410).send({ error: 'This chat has ended. Start a new one.' });
    }
    return reply.code(502).send({ error: 'The assistant did not answer. Please try again in a moment.' });
  };

  app.post(
    '/agent/chats',
    { config: { rateLimit: { max: 5, timeWindow: '10 minutes', keyGenerator: clientKey } } },
    async (req, reply) => {
      if (!client) return unavailable(reply);
      const today = new Date(now()).toISOString().slice(0, 10);
      if (today !== day) {
        day = today;
        chatsToday = 0;
      }
      if (chatsToday >= sf.dailyChatLimit) {
        return reply.code(429).send({ error: 'The assistant has reached its limit for today. Please try again tomorrow.' });
      }
      sweep();
      try {
        const chatId = randomUUID();
        const { sessionId, welcome } = await client.startSession(chatId);
        chatsToday += 1;
        chats.set(chatId, { sessionId, seq: 0, createdAt: now(), ip: clientKey(req) });
        return reply.code(201).send({ chatId, welcome, maxMessages: MAX_MESSAGES_PER_CHAT, maxChars: MAX_MESSAGE_CHARS });
      } catch (err) {
        return fail(req, reply, err);
      }
    }
  );

  app.post(
    '/agent/chats/:id/messages',
    {
      schema: { params: chatParams, body: messageBody },
      bodyLimit: 4 * 1024,
      config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: clientKey } },
    },
    async (req, reply) => {
      if (!client) return unavailable(reply);
      const chat = chats.get(req.params.id);
      if (!chat || now() - chat.createdAt > CHAT_TTL_MS) {
        chats.delete(req.params.id);
        return reply.code(410).send({ error: 'This chat has ended. Start a new one.' });
      }
      if (chat.seq >= MAX_MESSAGES_PER_CHAT) {
        return reply.code(429).send({ error: `This chat has reached its ${MAX_MESSAGES_PER_CHAT}-message limit. Start a new one to keep going.` });
      }
      if (chat.busy) return reply.code(409).send({ error: 'Still answering your last message.' });
      chat.busy = true;
      chat.seq += 1;
      try {
        const text = await client.send(chat.sessionId, chat.seq, req.body.text.trim());
        return { reply: text || "Sorry, I don't have an answer for that.", remaining: MAX_MESSAGES_PER_CHAT - chat.seq };
      } catch (err) {
        if (err instanceof AgentApiError && err.status === 404) chats.delete(req.params.id);
        return fail(req, reply, err);
      } finally {
        chat.busy = false;
      }
    }
  );

  // POST (not DELETE) so the browser can call it with navigator.sendBeacon when the page closes:
  // a beacon is a simple CORS request and CORS here only allows GET/HEAD/POST.
  app.post(
    '/agent/chats/:id/end',
    { schema: { params: chatParams }, config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: clientKey } } },
    async (req, reply) => {
      const chat = chats.get(req.params.id);
      if (chat) {
        chats.delete(req.params.id);
        client?.endSession(chat.sessionId).catch(() => {});
      }
      return reply.code(204).send();
    }
  );
}
