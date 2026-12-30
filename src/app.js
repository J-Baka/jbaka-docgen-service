import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import * as Sentry from '@sentry/node';
import { config } from './config.js';
import { pool } from './db.js';
import { templateRoutes } from './routes/templates.js';
import { generationRoutes } from './routes/generations.js';
import { demoRoutes } from './routes/demo.js';
import { propertyDemoRoutes, propertyAdminRoutes } from './routes/properties.js';
import { agentDemoRoutes } from './routes/agent.js';
import { agentActionRoutes } from './routes/agent-actions.js';
import { createChatEvents } from './lib/chat-events.js';

export async function buildApp({ agent } = {}) {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' } });

  if (process.env.SENTRY_DSN) Sentry.setupFastifyErrorHandler(app);

  await app.register(cors, { origin: config.corsOrigin });
  await app.register(multipart, { limits: { fileSize: config.maxUploadBytes, files: 1 } });
  // Only routes that opt in with config.rateLimit are limited (the public /demo routes).
  await app.register(rateLimit, { global: false });

  // Optional shared-secret auth. /health and the fenced-in /demo routes stay open;
  // /agent-actions checks its own, narrower key.
  app.addHook('onRequest', async (req, reply) => {
    if (!config.apiKey || req.url === '/health' || req.url.startsWith('/demo/') || req.url.startsWith('/agent-actions/') || req.method === 'OPTIONS') return;
    if (req.headers['x-api-key'] !== config.apiKey) {
      return reply.code(401).send({ error: 'Missing or invalid x-api-key header' });
    }
  });

  app.get('/health', async (req, reply) => {
    try {
      await pool.query('select 1');
      return { status: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'db_unavailable' });
    }
  });

  await app.register(templateRoutes, { prefix: '/templates' });
  await app.register(generationRoutes, { prefix: '/generations' });
  await app.register(demoRoutes, { prefix: '/demo' });
  await app.register(propertyDemoRoutes, { prefix: '/demo' });
  // Actions the agent runs come back through /agent-actions; this links them to the open chat.
  const chatEvents = createChatEvents();
  await app.register(agentDemoRoutes, { prefix: '/demo', chatEvents, ...agent });
  await app.register(agentActionRoutes, { prefix: '/agent-actions', chatEvents });
  await app.register(propertyAdminRoutes, { prefix: '/properties' });

  return app;
}
