// Minimal client for the Salesforce Agent API (Agentforce), used by the portfolio chat proxy.
//
// Auth is the OAuth 2.0 client credentials flow against an External Client App. The app must
// issue JWT-based access tokens ("Issue JSON Web Token (JWT)-based access tokens for named
// users"): with ordinary opaque tokens, api.salesforce.com answers every session request with
// an empty 404.

export class AgentApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/**
 * @param {{ myDomain: string, clientId: string, clientSecret: string, agentId: string, chatVariable?: string,
 *           fetch?: typeof fetch, now?: () => number }} opts
 */
export function createAgentClient({ myDomain, clientId, clientSecret, agentId, chatVariable = '', fetch = globalThis.fetch, now = Date.now }) {
  let token = null; // { value, apiBase, expiresAt }

  async function getToken() {
    if (token && token.expiresAt > now()) return token;
    const res = await fetch(`${myDomain}/services/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) {
      throw new AgentApiError(`Salesforce login failed (${res.status} ${body.error ?? ''})`.trim(), 502);
    }
    token = {
      value: body.access_token,
      apiBase: `${body.api_instance_url || 'https://api.salesforce.com'}/einstein/ai-agent/v1`,
      // Client credentials tokens carry no expires_in; refresh well inside the org's session timeout.
      expiresAt: now() + 20 * 60 * 1000,
    };
    return token;
  }

  async function request(method, path, payload, { headers = {}, retried = false } = {}) {
    const t = await getToken();
    const res = await fetch(`${t.apiBase}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${t.value}`,
        'content-type': 'application/json',
        ...(method === 'DELETE' ? { 'x-session-end-reason': 'UserRequest' } : {}),
        ...headers,
      },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (res.status === 401 && !retried) {
      token = null; // expired early: log in again once
      return request(method, path, payload, { headers, retried: true });
    }
    if (!res.ok) throw new AgentApiError(`Agent API returned ${res.status}`, res.status === 404 ? 404 : 502);
    return res;
  }

  async function call(method, path, payload) {
    const text = await (await request(method, path, payload)).text();
    return text ? JSON.parse(text) : {};
  }

  // The agent's replies: the text of each Inform message, in order.
  const replyText = (body) =>
    (body.messages ?? [])
      .filter((m) => typeof m.message === 'string' && m.message.trim())
      .map((m) => m.message.trim())
      .join('\n\n');

  return {
    /** chatRef reaches the agent's actions through the session variable named by chatVariable. */
    async startSession(externalSessionKey, chatRef) {
      const body = await call('POST', `/agents/${agentId}/sessions`, {
        externalSessionKey,
        instanceConfig: { endpoint: myDomain },
        streamingCapabilities: { chunkTypes: ['Text'] },
        bypassUser: true, // run as the agent's own Einstein Agent user
        ...(chatVariable && chatRef ? { variables: [{ name: chatVariable, type: 'Text', value: chatRef }] } : {}),
      });
      if (!body.sessionId) throw new AgentApiError('Agent API returned no session', 502);
      return { sessionId: body.sessionId, welcome: replyText(body) };
    },
    async send(sessionId, sequenceId, text) {
      const body = await call('POST', `/sessions/${encodeURIComponent(sessionId)}/messages`, {
        message: { sequenceId, type: 'Text', text },
      });
      return replyText(body);
    },
    /**
     * Like send(), but reports the reply as it is written. onEvent receives
     *   { type: 'progress', text }  the agent is working (e.g. running an action)
     *   { type: 'text', text }      the next piece of the reply
     *   { type: 'reset' }           drop the pieces so far: the reply failed validation and is rewritten
     * Resolves to the full reply, which replaces the pieces.
     */
    async sendStream(sessionId, sequenceId, text, onEvent) {
      const res = await request(
        'POST',
        `/sessions/${encodeURIComponent(sessionId)}/messages/stream`,
        { message: { sequenceId, type: 'Text', text } },
        { headers: { accept: 'text/event-stream' } },
      );
      const messages = []; // finished Inform messages
      let pieces = ''; // of the message being written now
      for await (const { message } of sseData(res.body)) {
        if (message?.type === 'ProgressIndicator') {
          onEvent({ type: 'progress', text: message.message ?? '' });
        } else if (message?.type === 'TextChunk') {
          const piece = message.message ?? '';
          if (!piece) continue;
          onEvent({ type: 'text', text: !pieces && messages.length ? `\n\n${piece}` : piece });
          pieces += piece;
        } else if (message?.type === 'ValidationFailureChunk') {
          pieces = '';
          onEvent({ type: 'reset' });
          if (messages.length) onEvent({ type: 'text', text: replyText({ messages }) });
        } else if (message?.type === 'Inform') {
          messages.push(message);
          pieces = '';
        } else if (message?.type === 'EndOfTurn') {
          return replyText({ messages });
        }
      }
      throw new AgentApiError('Agent API stream ended early', 502);
    },
    async endSession(sessionId) {
      await call('DELETE', `/sessions/${encodeURIComponent(sessionId)}`);
    },
  };
}

/** Parse a server-sent event stream into the JSON objects its events carry. */
async function* sseData(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const bytes of body) {
    buffer += decoder.decode(bytes, { stream: true });
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop();
    for (const event of events) {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, ''))
        .join('\n');
      if (data) yield JSON.parse(data);
    }
  }
}
