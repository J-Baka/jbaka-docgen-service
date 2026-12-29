import { buildApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';
import { startQueue } from './queue.js';

const app = await buildApp();
await app.listen({ port: config.port, host: '0.0.0.0' });

// RUN_WORKER=true: render jobs in this process too, so a single machine is the whole service.
// Good for low traffic (the machine only runs while someone is using the API); run
// src/worker.js separately instead when rendering needs to scale on its own.
const stopQueue = config.runWorker ? await startQueue({ log: app.log }) : null;

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    app.log.info(`${signal} received, shutting down`);
    await app.close(); // stop taking requests first
    if (stopQueue) await stopQueue(); // then let in-flight jobs finish
    await pool.end();
    process.exit(0);
  });
}
