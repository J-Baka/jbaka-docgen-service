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
 * @param {{ myDomain: string, clientId: string, clientSecret: string, agentId: string,
 *           fetch?: typeof fetch, now?: () => number }} opts
 */
export function createAgentClient({ myDomain, clientId, clientSecret, agentId, fetch = globalThis.fetch, now = Date.now }) {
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

  async function call(method, path, payload, { retried = false } = {}) {
    const t = await getToken();
    const res = await fetch(`${t.apiBase}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${t.value}`,
        'content-type': 'application/json',
        ...(method === 'DELETE' ? { 'x-session-end-reason': 'UserRequest' } : {}),
      },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (res.status === 401 && !retried) {
      token = null; // expired early: log in again once
      return call(method, path, payload, { retried: true });
    }
    const text = await res.text();
    if (!res.ok) throw new AgentApiError(`Agent API returned ${res.status}`, res.status === 404 ? 404 : 502);
    return text ? JSON.parse(text) : {};
  }

  // The agent's replies: the text of each Inform message, in order.
  const replyText = (body) =>
    (body.messages ?? [])
      .filter((m) => typeof m.message === 'string' && m.message.trim())
      .map((m) => m.message.trim())
      .join('\n\n');

  return {
    async startSession(externalSessionKey) {
      const body = await call('POST', `/agents/${agentId}/sessions`, {
        externalSessionKey,
        instanceConfig: { endpoint: myDomain },
        streamingCapabilities: { chunkTypes: ['Text'] },
        bypassUser: true, // run as the agent's own Einstein Agent user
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
    async endSession(sessionId) {
      await call('DELETE', `/sessions/${encodeURIComponent(sessionId)}`);
    },
  };
}
