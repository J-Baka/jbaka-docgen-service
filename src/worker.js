// Standalone worker process: runs only the job queue (see queue.js).
// Use it to scale rendering separately from the API; otherwise set RUN_WORKER=true on the API.
import { pool } from './db.js';
import { startQueue } from './queue.js';

const stop = await startQueue();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    console.log(`${signal} received, finishing current jobs`);
    await stop();
    await pool.end();
    process.exit(0);
  });
}
