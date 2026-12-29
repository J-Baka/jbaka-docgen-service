import { pool } from '../db.js';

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
    templateId: { type: 'string', format: 'uuid' },
    templateName: { type: 'string', minLength: 1 },
    format: { type: 'string', enum: ['docx', 'pdf'], default: 'pdf' },
    data: { type: 'object' },
  },
  oneOf: [{ required: ['templateId'] }, { required: ['templateName'] }],
};

const toGeneration = (row) => ({
  id: row.id,
  templateId: row.template_id,
  status: row.status,
  format: row.output_format,
  attempts: row.attempts,
  error: row.error,
  durationMs: row.duration_ms,
  createdAt: row.created_at,
  completedAt: row.completed_at,
  fileUrl: row.status === 'succeeded' ? `/generations/${row.id}/file` : null,
});

const META_COLUMNS =
  'id, template_id, status, output_format, attempts, error, duration_ms, created_at, completed_at';

export async function generationRoutes(app) {
  // Queue a generation. Returns 202 right away; the worker does the rendering.
  app.post('/', { schema: { body: createBody } }, async (req, reply) => {
    const { templateId, templateName, format, data } = req.body;
    const { rows: templates } = await pool.query(
      templateId ? 'select id from templates where id = $1' : 'select id from templates where name = $1',
      [templateId ?? templateName],
    );
    if (!templates.length) return reply.code(404).send({ error: 'Template not found' });

    const { rows } = await pool.query(
      `insert into generations (template_id, output_format, input)
       values ($1, $2, $3) returning ${META_COLUMNS}`,
      [templates[0].id, format, data],
    );
    return reply.code(202).header('location', `/generations/${rows[0].id}`).send(toGeneration(rows[0]));
  });

  app.get('/', async (req) => {
    const limit = Math.min(Number(req.query.limit ?? 20) || 20, 100);
    const { rows } = await pool.query(
      `select ${META_COLUMNS} from generations order by created_at desc limit $1`,
      [limit],
    );
    return rows.map(toGeneration);
  });

  app.get('/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { rows } = await pool.query(`select ${META_COLUMNS} from generations where id = $1`, [req.params.id]);
    if (!rows.length) return reply.code(404).send({ error: 'Generation not found' });
    return toGeneration(rows[0]);
  });

  app.get('/:id/file', { schema: { params: idParams } }, async (req, reply) => {
    const { rows } = await pool.query(
      'select status, output, output_mime, output_format from generations where id = $1',
      [req.params.id],
    );
    if (!rows.length) return reply.code(404).send({ error: 'Generation not found' });
    const g = rows[0];
    if (g.status !== 'succeeded') return reply.code(409).send({ error: `Generation is ${g.status}` });
    return reply
      .type(g.output_mime)
      .header('content-disposition', `attachment; filename="${req.params.id}.${g.output_format}"`)
      .send(g.output);
  });
}
