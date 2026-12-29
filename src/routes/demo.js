// Public, unauthenticated demo endpoints for the portfolio site.
//
// A static site can't keep a secret, so instead of an API key these routes are fenced in:
// - they only ever render ONE template (DEMO_TEMPLATE_NAME); templates and mappings stay behind the key
// - small request bodies, a per-IP rate limit, and a global daily cap on generations
// - demo results are deleted after DEMO_RETENTION_HOURS
// - status/file lookups only return generations of the demo template
import { pool } from '../db.js';
import { config } from '../config.js';

const idParams = {
  type: 'object',
  properties: { id: { type: 'string', format: 'uuid' } },
  required: ['id'],
};

const createBody = {
  type: 'object',
  additionalProperties: false,
  required: ['data'],
  properties: {
    format: { type: 'string', enum: ['docx', 'pdf'], default: 'pdf' },
    data: { type: 'object', maxProperties: 100 },
  },
};

// Behind Fly's proxy every request comes from the proxy; Fly-Client-IP is the visitor.
const clientKey = (req) => req.headers['fly-client-ip'] ?? req.ip;

// Image tokens ({ src: 'data:image/png;base64,…' }) are what make demo requests big. Allow one
// signature-sized image per request and keep every other value small.
const MAX_IMAGES = 1;
const MAX_IMAGE_CHARS = 150 * 1024; // ~110 KB of PNG once decoded
const MAX_TEXT_CHARS = 2000;

function checkDemoData(data) {
  let images = 0;
  const walk = (v, depth) => {
    if (depth > 6) return 'Data is nested too deeply';
    if (typeof v === 'string') return v.length > MAX_TEXT_CHARS ? 'A text value is too long' : null;
    if (Array.isArray(v)) {
      if (v.length > 50) return 'A list has too many items';
      for (const item of v) { const e = walk(item, depth + 1); if (e) return e; }
      return null;
    }
    if (v && typeof v === 'object') {
      if (typeof v.src === 'string' && v.src.startsWith('data:')) {
        if (++images > MAX_IMAGES) return `Only ${MAX_IMAGES} image is allowed`;
        if (v.src.length > MAX_IMAGE_CHARS) return 'The image is too large';
        if (!/^data:image\/(png|jpeg);base64,/.test(v.src)) return 'Images must be PNG or JPEG data URLs';
        return null;
      }
      for (const item of Object.values(v)) { const e = walk(item, depth + 1); if (e) return e; }
    }
    return null;
  };
  return walk(data, 0);
}

const toStatus = (row) => ({
  id: row.id,
  status: row.status,
  format: row.output_format,
  error: row.status === 'failed' ? 'Generation failed' : null, // don't leak internals publicly
  durationMs: row.duration_ms,
  fileUrl: row.status === 'succeeded' ? `/demo/generations/${row.id}/file` : null,
});

async function demoTemplateId() {
  const { rows } = await pool.query('select id from templates where name = $1', [config.demoTemplateName]);
  return rows[0]?.id ?? null;
}

export async function demoRoutes(app) {
  app.post(
    '/generations',
    {
      schema: { body: createBody },
      bodyLimit: 192 * 1024, // room for one signature image (see checkDemoData)
      config: { rateLimit: { max: config.demoRatePerMinute, timeWindow: '1 minute', keyGenerator: clientKey } },
    },
    async (req, reply) => {
      const problem = checkDemoData(req.body.data);
      if (problem) return reply.code(400).send({ error: problem });

      const templateId = await demoTemplateId();
      if (!templateId) return reply.code(503).send({ error: 'The demo template is not set up' });

      // Housekeeping first: old demo output doesn't need to live in the database.
      await pool.query(
        `delete from generations where template_id = $1 and created_at < now() - make_interval(hours => $2)`,
        [templateId, config.demoRetentionHours],
      );

      const { rows: [{ today }] } = await pool.query(
        `select count(*)::int as today from generations where template_id = $1 and created_at > now() - interval '1 day'`,
        [templateId],
      );
      if (today >= config.demoDailyLimit) {
        return reply.code(429).send({ error: 'The demo has hit its daily limit. Please try again tomorrow.' });
      }

      const { rows } = await pool.query(
        `insert into generations (template_id, output_format, input)
         values ($1, $2, $3) returning id, status, output_format, duration_ms`,
        [templateId, req.body.format, req.body.data],
      );
      return reply.code(202).send(toStatus(rows[0]));
    },
  );

  const readLimit = { rateLimit: { max: 120, timeWindow: '1 minute', keyGenerator: clientKey } };

  app.get('/generations/:id', { schema: { params: idParams }, config: readLimit }, async (req, reply) => {
    const { rows } = await pool.query(
      `select g.id, g.status, g.output_format, g.duration_ms
         from generations g join templates t on t.id = g.template_id
        where g.id = $1 and t.name = $2`,
      [req.params.id, config.demoTemplateName],
    );
    if (!rows.length) return reply.code(404).send({ error: 'Not found' });
    return toStatus(rows[0]);
  });

  app.get('/generations/:id/file', { schema: { params: idParams }, config: readLimit }, async (req, reply) => {
    const { rows } = await pool.query(
      `select g.status, g.output, g.output_mime, g.output_format
         from generations g join templates t on t.id = g.template_id
        where g.id = $1 and t.name = $2`,
      [req.params.id, config.demoTemplateName],
    );
    if (!rows.length) return reply.code(404).send({ error: 'Not found' });
    const g = rows[0];
    if (g.status !== 'succeeded') return reply.code(409).send({ error: `Generation is ${g.status}` });
    return reply
      .type(g.output_mime)
      .header('content-disposition', `attachment; filename="Enrollment_Summary.${g.output_format}"`)
      .send(g.output);
  });
}
