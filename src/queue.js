// The job queue: claims queued generations from Postgres and renders them.
// Runs either as its own process (src/worker.js) or inside the API (RUN_WORKER=true).
// Several loops, processes or machines can run at once: FOR UPDATE SKIP LOCKED makes each
// row go to exactly one of them.
import os from 'node:os';
import pg from 'pg';
import * as Sentry from '@sentry/node';
import { config } from './config.js';
import { pool, connectionOptions } from './db.js';
import { mapData } from './lib/mapper.js';
import { renderDocx, convertToPdf } from './lib/render.js';

const workerId = `${os.hostname()}:${process.pid}`;
const MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
};
async function claimNext() {
  // Also reclaims jobs whose worker died mid-render (lock older than STALE_LOCK_MINUTES).
  const { rows } = await pool.query(
    `update generations g
        set status = 'processing', locked_at = now(), locked_by = $1,
            attempts = attempts + 1, started_at = coalesce(started_at, now())
      where id = (
        select id from generations
         where (status = 'queued' and run_after <= now())
            or (status = 'processing' and locked_at < now() - make_interval(mins => $2))
         order by created_at
         for update skip locked
         limit 1)
      returning g.id, g.template_id, g.output_format, g.input, g.attempts, g.max_attempts`,
    [workerId, config.staleLockMinutes],
  );
  return rows[0];
}

async function runJob(job) {
  const started = Date.now();
  const { rows: [template] } = await pool.query('select content from templates where id = $1', [job.template_id]);
  if (!template) throw Object.assign(new Error('Template was deleted'), { permanent: true });
  const { rows: mappings } = await pool.query(
    `select source_path as "sourcePath", token, format, value_map as "valueMap", default_value as "defaultValue"
       from template_mappings where template_id = $1 order by sequence`,
    [job.template_id],
  );

  let output;
  try {
    output = renderDocx(template.content, mapData(job.input, mappings));
  } catch (err) {
    err.permanent = true; // a broken template or bad data won't fix itself on retry
    throw err;
  }
  if (job.output_format === 'pdf') output = await convertToPdf(output);

  await pool.query(
    `update generations
        set status = 'succeeded', output = $2, output_mime = $3, error = null,
            duration_ms = $4, completed_at = now(), locked_at = null, locked_by = null
      where id = $1`,
    [job.id, output, MIME[job.output_format], Date.now() - started],
  );
}

async function fail(job, err) {
  const retry = !err.permanent && job.attempts < job.max_attempts;
  const backoffSeconds = 5 * 2 ** (job.attempts - 1); // 5s, 10s, 20s...
  await pool.query(
    `update generations
        set status = $2::generation_status, error = $3, locked_at = null, locked_by = null,
            run_after = now() + make_interval(secs => $4),
            completed_at = case when $2::generation_status = 'failed' then now() end
      where id = $1`,
    [job.id, retry ? 'queued' : 'failed', String(err.message).slice(0, 2000), backoffSeconds],
  );
  return retry;
}

/**
 * Start the claim loops. Returns stop(), which lets in-flight jobs finish, then closes the
 * LISTEN connection. It does not close the shared pool: the caller owns that.
 * @param {{ concurrency?: number, log?: { info: Function, error: Function } }} [options]
 */
export async function startQueue({ concurrency = config.workerConcurrency, log = console } = {}) {
  let stopping = false;
  const waiters = new Set();

  async function loop(n) {
    while (!stopping) {
      let job;
      try {
        job = await claimNext();
      } catch (err) {
        log.error(`[loop ${n}] claim failed: ${err.message}`);
        await sleep(config.workerPollMs);
        continue;
      }
      if (!job) {
        await sleep(config.workerPollMs); // a NOTIFY ends the wait early
        continue;
      }
      try {
        await Sentry.startSpan({ name: 'generation.render', op: 'queue.process', attributes: { id: job.id } }, () =>
          runJob(job),
        );
        log.info(`[loop ${n}] ${job.id} succeeded (${job.output_format})`);
      } catch (err) {
        Sentry.captureException(err, { tags: { generationId: job.id } });
        const retry = await fail(job, err).catch((e) => log.error(`could not record failure: ${e.message}`));
        log.error(`[loop ${n}] ${job.id} ${retry ? 'will retry' : 'failed'}: ${err.message}`);
      }
    }
  }

  // Sleep until the timeout or until a NOTIFY / shutdown wakes every sleeping loop.
  function sleep(ms) {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      waiters.add(done);
    });
  }

  function wakeAll() {
    for (const done of [...waiters]) done();
  }

  // A dedicated connection for LISTEN (pool connections get recycled).
  async function listen() {
    const client = new pg.Client(connectionOptions());
    client.on('notification', wakeAll);
    client.on('error', (err) => {
      log.error(`LISTEN connection lost: ${err.message}; polling only`);
    });
    await client.connect();
    await client.query('listen generation_queued');
    return client;
  }

  const listener = await listen();
  log.info(`queue ${workerId} started with ${concurrency} loop(s)`);
  const loops = Array.from({ length: concurrency }, (_, i) => loop(i + 1));

  return async function stop() {
    stopping = true;
    wakeAll();
    await Promise.all(loops);
    await listener.end().catch(() => {});
  };
}
