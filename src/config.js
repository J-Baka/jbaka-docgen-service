// All configuration comes from environment variables (12-factor style).
export const config = {
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://docgen:docgen@localhost:5433/docgen',
  // Migrations need the table owner; the running app can use a least-privilege role.
  migrateDatabaseUrl: process.env.MIGRATE_DATABASE_URL || process.env.DATABASE_URL || 'postgres://docgen:docgen@localhost:5433/docgen',
  // off | require (encrypt only) | verify (encrypt + check the server certificate against DATABASE_CA_CERT)
  databaseSsl: process.env.DATABASE_SSL ?? 'off',
  databaseCaCert: process.env.DATABASE_CA_CERT || null,
  port: Number(process.env.PORT ?? 8080),
  gotenbergUrl: process.env.GOTENBERG_URL ?? 'http://localhost:3000',
  apiKey: process.env.API_KEY || null,
  // Comma-separated list of browser origins allowed to call the API.
  corsOrigin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',').map((s) => s.trim()) : false,
  maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES ?? 10 * 1024 * 1024),
  runWorker: process.env.RUN_WORKER === 'true', // also process jobs inside the API process
  workerConcurrency: Number(process.env.WORKER_CONCURRENCY ?? 2),
  workerPollMs: Number(process.env.WORKER_POLL_MS ?? 10_000),
  // Public demo endpoints (/demo/*): one template, rate limited, capped per day.
  demoTemplateName: process.env.DEMO_TEMPLATE_NAME ?? 'portfolio-enrollment-summary',
  demoRatePerMinute: Number(process.env.DEMO_RATE_PER_MINUTE ?? 5),
  demoDailyLimit: Number(process.env.DEMO_DAILY_LIMIT ?? 200),
  demoRetentionHours: Number(process.env.DEMO_RETENTION_HOURS ?? 24),
  staleLockMinutes: Number(process.env.STALE_LOCK_MINUTES ?? 5),
  // Portfolio chat (/demo/agent/*): Salesforce Agent API via an External Client App
  // (client credentials, JWT tokens). Unset values turn the chat routes off (503).
  agent: {
    myDomain: (process.env.SF_MY_DOMAIN || '').replace(/\/$/, ''),
    clientId: process.env.SF_CLIENT_ID || '',
    clientSecret: process.env.SF_CLIENT_SECRET || '',
    agentId: process.env.SF_AGENT_ID || '',
    // Name of an API-settable variable in the agent that carries this service's chat reference
    // into its actions. Leave unset until the published agent declares it (see README).
    chatVariable: process.env.SF_AGENT_CHAT_VARIABLE || '',
    dailyChatLimit: Number(process.env.AGENT_DAILY_CHAT_LIMIT ?? 150),
  },
  // Actions the agent calls back into (/agent-actions/*). No key = routes off (503).
  agentActions: {
    apiKey: process.env.AGENT_ACTIONS_KEY || '',
    geocoderKey: process.env.LOCATIONIQ_SERVER_KEY || '',
    publicUrl: (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT ?? 8080}`).replace(/\/$/, ''),
  },
};
