import { readFileSync } from 'node:fs';
import pg from 'pg';
import { config } from './config.js';

/**
 * Connection options shared by the pool, the worker's LISTEN client and migrations.
 * Keep sslmode out of the URL: the DATABASE_SSL setting below controls TLS.
 */
export function connectionOptions(connectionString = config.databaseUrl) {
  const options = { connectionString };
  if (config.databaseSsl === 'require') {
    options.ssl = { rejectUnauthorized: false }; // encrypted, server not verified
  } else if (config.databaseSsl === 'verify') {
    if (!config.databaseCaCert) throw new Error('DATABASE_SSL=verify needs DATABASE_CA_CERT (path to the server CA)');
    options.ssl = { rejectUnauthorized: true, ca: readFileSync(config.databaseCaCert, 'utf8') };
  } else if (config.databaseSsl !== 'off') {
    throw new Error(`DATABASE_SSL must be off, require or verify (got "${config.databaseSsl}")`);
  }
  return options;
}

export const pool = new pg.Pool({ ...connectionOptions(), max: 10 });

// PostGIS lives in the "extensions" schema on Supabase (public on plain Postgres). A role-level
// search_path isn't reliably applied through Supabase's pooler, so set it per connection.
// A schema that doesn't exist in search_path is simply skipped.
pool.on('connect', (client) => {
  client.query('set search_path = public, extensions').catch(() => {});
});

/** Run fn(client) inside a transaction; rolls back on any thrown error. */
export async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}
