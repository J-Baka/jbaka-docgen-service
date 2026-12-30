// Public chat proxy for the portfolio's Agentforce assistant (the Portfolio_Guide agent).
//
// The site can't hold Salesforce credentials, so the browser talks to these routes and this
// service talks to the Agent API. Fenced in like the other /demo routes:
// - per-IP rate limits, a global daily cap on new chats, and a per-chat message cap
// - messages are short plain text
// - a chat ID is only usable if this process created it, so the proxy can't be pointed at
//   other Agent API sessions; chats expire after CHAT_TTL_MS
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { config } from '../config.js';
import { createAgentClient, AgentApiError } from '../lib/agent-api.js';
import { createChatEvents } from '../lib/chat-events.js';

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
 * @param {{ client?: ReturnType<typeof createAgentClient>, chatEvents?: ReturnType<typeof createChatEvents>, now?: () => number }} opts  (tests inject these)
 */
export async function agentDemoRoutes(app, opts) {
  const sf = config.agent;
  const client =
    opts.client ??
    (sf.myDomain && sf.clientId && sf.clientSecret && sf.agentId ? createAgentClient(sf) : null);
  const chatEvents = opts.chatEvents ?? createChatEvents();
  const now = opts.now ?? Date.now;

  // chatId (ours, handed to the browser) -> { sessionId (Salesforce's), ref (links the agent's actions to this chat), seq, createdAt, ip }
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

  const describe = (req, err) => {
    req.log.warn({ err: err.message }, 'agent api call failed');
    return err instanceof AgentApiError && err.status === 404
      ? { status: 410, error: 'This chat has ended. Start a new one.' }
      : { status: 502, error: 'The assistant did not answer. Please try again in a moment.' };
  };
  const fail = (req, reply, err) => {
    const { status, error } = describe(req, err);
    return reply.code(status).send({ error });
  };

  /** The chat a message is for, marked busy; or null when the refusal has been sent. */
  const takeTurn = (req, reply) => {
    const chat = chats.get(req.params.id);
    if (!chat || now() - chat.createdAt > CHAT_TTL_MS) {
      chats.delete(req.params.id);
      reply.code(410).send({ error: 'This chat has ended. Start a new one.' });
      return null;
    }
    if (chat.seq >= MAX_MESSAGES_PER_CHAT) {
      reply.code(429).send({ error: `This chat has reached its ${MAX_MESSAGES_PER_CHAT}-message limit. Start a new one to keep going.` });
      return null;
    }
    if (chat.busy) {
      reply.code(409).send({ error: 'Still answering your last message.' });
      return null;
    }
    chat.busy = true;
    chat.seq += 1;
    return chat;
  };

  const NO_ANSWER = "Sorry, I don't have an answer for that.";
  const messageRoute = {
    schema: { params: chatParams, body: messageBody },
    bodyLimit: 4 * 1024,
    // One budget for both message routes, so streaming doesn't double it.
    config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: clientKey, groupId: 'agent-messages' } },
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
        const ref = randomUUID();
        const { sessionId, welcome } = await client.startSession(chatId, ref);
        chatsToday += 1;
        chats.set(chatId, { sessionId, ref, seq: 0, createdAt: now(), ip: clientKey(req) });
        return reply.code(201).send({ chatId, welcome, maxMessages: MAX_MESSAGES_PER_CHAT, maxChars: MAX_MESSAGE_CHARS });
      } catch (err) {
        return fail(req, reply, err);
      }
    }
  );

  app.post('/agent/chats/:id/messages', messageRoute, async (req, reply) => {
    if (!client) return unavailable(reply);
    const chat = takeTurn(req, reply);
    if (!chat) return reply;
    const actions = [];
    const stop = chatEvents.subscribe(chat.ref, (action) => actions.push(action));
    try {
      const text = await client.send(chat.sessionId, chat.seq, req.body.text.trim());
      return { reply: text || NO_ANSWER, actions, remaining: MAX_MESSAGES_PER_CHAT - chat.seq };
    } catch (err) {
      if (err instanceof AgentApiError && err.status === 404) chats.delete(req.params.id);
      return fail(req, reply, err);
    } finally {
      stop();
      chat.busy = false;
    }
  });

  // The same message, answered as server-sent events:
  //   progress { text }             the agent is working
  //   text     { text }             the next piece of the reply
  //   reset    {}                   drop the pieces so far
  //   action   { type, ... }        what an action returned (listings or a document), for a card
  //   done     { reply, remaining } the full reply; ends the stream
  //   error    { status, error }    ends the stream
  app.post('/agent/chats/:id/messages/stream', messageRoute, async (req, reply) => {
    if (!client) return unavailable(reply);
    const chat = takeTurn(req, reply);
    if (!chat) return reply;

    const out = new PassThrough();
    const emit = (event, data) => {
      if (!out.destroyed) out.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const stop = chatEvents.subscribe(chat.ref, (action) => emit('action', action));

    // Runs on after the headers go out. If the visitor leaves, the turn still finishes, so the
    // session's message sequence stays right.
    client
      .sendStream(chat.sessionId, chat.seq, req.body.text.trim(), ({ type, ...data }) => emit(type, data))
      .then((text) => emit('done', { reply: text || NO_ANSWER, remaining: MAX_MESSAGES_PER_CHAT - chat.seq }))
      .catch((err) => {
        if (err instanceof AgentApiError && err.status === 404) chats.delete(req.params.id);
        emit('error', describe(req, err));
      })
      .finally(() => {
        stop();
        chat.busy = false;
        out.end();
      });

    return reply
      .header('content-type', 'text/event-stream; charset=utf-8')
      .header('cache-control', 'no-cache, no-transform')
      .send(out);
  });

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
