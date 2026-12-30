// Queueing for the public demo template, shared by the portfolio's DocGen demo and the
// Agentforce "generate a sample document" action, so both count toward the same daily cap.
import { pool } from '../db.js';
import { config } from '../config.js';

/** @returns {Promise<{ row?: object, status?: number, error?: string }>} the queued row, or why not */
export async function queueDemoGeneration(format, data) {
  const { rows: [template] } = await pool.query('select id from templates where name = $1', [config.demoTemplateName]);
  if (!template) return { status: 503, error: 'The demo template is not set up' };

  // Housekeeping first: old demo output doesn't need to live in the database.
  await pool.query(
    `delete from generations where template_id = $1 and created_at < now() - make_interval(hours => $2)`,
    [template.id, config.demoRetentionHours],
  );

  const { rows: [{ today }] } = await pool.query(
    `select count(*)::int as today from generations where template_id = $1 and created_at > now() - interval '1 day'`,
    [template.id],
  );
  if (today >= config.demoDailyLimit) {
    return { status: 429, error: 'The demo has hit its daily limit. Please try again tomorrow.' };
  }

  const { rows: [row] } = await pool.query(
    `insert into generations (template_id, output_format, input)
     values ($1, $2, $3) returning id, status, output_format, duration_ms`,
    [template.id, format, data],
  );
  return { row };
}

/** Wait until a generation finishes or maxMs passes. Returns its last seen status (null = no such row). */
export async function waitForGeneration(id, maxMs, { pollMs = 400 } = {}) {
  const deadline = Date.now() + maxMs;
  for (;;) {
    const { rows: [row] } = await pool.query('select status from generations where id = $1', [id]);
    if (!row || row.status === 'succeeded' || row.status === 'failed') return row?.status ?? null;
    if (Date.now() + pollMs > deadline) return row.status;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
