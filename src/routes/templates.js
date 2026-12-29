import { pool, withTransaction } from '../db.js';
import { extractTokens } from '../lib/tokens.js';
import { validateTemplate } from '../lib/render.js';
import { FORMAT_PATTERN } from '../lib/mapper.js';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const idParams = {
  type: 'object',
  properties: { id: { type: 'string', format: 'uuid' } },
  required: ['id'],
};

const mappingsBody = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['sourcePath', 'token'],
    properties: {
      sourcePath: { type: 'string', minLength: 1 },
      token: { type: 'string', minLength: 1 },
      format: { type: ['string', 'null'], pattern: FORMAT_PATTERN },
      valueMap: { type: ['object', 'null'], additionalProperties: { type: 'string' } },
      defaultValue: { type: ['string', 'null'] },
    },
  },
};

const toTemplate = (row) => ({
  id: row.id,
  name: row.name,
  fileName: row.file_name,
  tokens: row.tokens,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toMapping = (row) => ({
  sourcePath: row.source_path,
  token: row.token,
  format: row.format,
  valueMap: row.value_map,
  defaultValue: row.default_value,
});

export async function templateRoutes(app) {
  // Upload a template: multipart with an optional `name` field followed by a `file` field.
  app.post('/', async (req, reply) => {
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'Send a .docx in a multipart field named "file"' });
    if (!file.filename.toLowerCase().endsWith('.docx')) {
      return reply.code(400).send({ error: 'Only .docx templates are supported' });
    }
    const content = await file.toBuffer();
    const name = file.fields.name?.value?.trim() || file.filename.replace(/\.docx$/i, '');

    let tokens;
    try {
      validateTemplate(content);
      tokens = extractTokens(content);
    } catch (err) {
      return reply.code(400).send({ error: err.message });
    }

    try {
      const { rows } = await pool.query(
        `insert into templates (name, file_name, content, tokens)
         values ($1, $2, $3, $4) returning *`,
        [name, file.filename, content, JSON.stringify(tokens)],
      );
      return reply.code(201).send(toTemplate(rows[0]));
    } catch (err) {
      if (err.code === '23505') return reply.code(409).send({ error: `A template named "${name}" already exists` });
      throw err;
    }
  });

  app.get('/', async () => {
    const { rows } = await pool.query(
      'select id, name, file_name, tokens, created_at, updated_at from templates order by created_at desc',
    );
    return rows.map(toTemplate);
  });

  app.get('/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { rows } = await pool.query(
      'select id, name, file_name, tokens, created_at, updated_at from templates where id = $1',
      [req.params.id],
    );
    if (!rows.length) return reply.code(404).send({ error: 'Template not found' });
    const mappings = await pool.query(
      'select * from template_mappings where template_id = $1 order by sequence',
      [req.params.id],
    );
    return { ...toTemplate(rows[0]), mappings: mappings.rows.map(toMapping) };
  });

  app.get('/:id/file', { schema: { params: idParams } }, async (req, reply) => {
    const { rows } = await pool.query('select file_name, content from templates where id = $1', [req.params.id]);
    if (!rows.length) return reply.code(404).send({ error: 'Template not found' });
    return reply
      .type(DOCX_MIME)
      .header('content-disposition', `attachment; filename="${rows[0].file_name}"`)
      .send(rows[0].content);
  });

  // Replace the template's mappings in one transaction.
  app.put('/:id/mappings', { schema: { params: idParams, body: mappingsBody } }, async (req, reply) => {
    const { rows } = await pool.query('select tokens from templates where id = $1', [req.params.id]);
    if (!rows.length) return reply.code(404).send({ error: 'Template not found' });

    const tokens = new Set(rows[0].tokens.map((t) => t.name));
    const duplicate = req.body.map((m) => m.token).find((t, i, all) => all.indexOf(t) !== i);
    if (duplicate) return reply.code(400).send({ error: `Token "${duplicate}" is mapped twice` });

    await withTransaction(async (client) => {
      await client.query('delete from template_mappings where template_id = $1', [req.params.id]);
      for (const [i, m] of req.body.entries()) {
        await client.query(
          `insert into template_mappings (template_id, source_path, token, format, value_map, default_value, sequence)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [req.params.id, m.sourcePath, m.token, m.format ?? null, m.valueMap ?? null, m.defaultValue ?? null, i],
        );
      }
      await client.query('update templates set updated_at = now() where id = $1', [req.params.id]);
    });

    const mapped = new Set(req.body.map((m) => m.token));
    return {
      saved: req.body.length,
      // Warnings, not errors: tokens inside loops are filled from list items, not mappings.
      unknownTokens: [...mapped].filter((t) => !tokens.has(t)),
      unmappedTokens: [...tokens].filter((t) => !mapped.has(t)),
    };
  });

  app.delete('/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { rowCount } = await pool.query('delete from templates where id = $1', [req.params.id]);
    if (!rowCount) return reply.code(404).send({ error: 'Template not found' });
    return reply.code(204).send();
  });
}
