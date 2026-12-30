import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { pool } from '../src/db.js';
import { createChatEvents } from '../src/lib/chat-events.js';
import { createPlaceFinder, findMetro } from '../src/lib/places.js';
import { sampleEnrollment } from '../src/lib/sample-enrollment.js';
import { extractTokens } from '../src/lib/tokens.js';
import { buildPortfolioTemplate } from '../scripts/portfolio-template.js';
import { agentActionRoutes } from '../src/routes/agent-actions.js';

const KEY = 'test-key';
const JOB = '6f1c2a9e-1234-4abc-8def-000000000001';
const spec = JSON.parse(await readFile(new URL('../openapi/agent-actions.json', import.meta.url), 'utf8'));

async function build(opts = {}) {
  const app = Fastify();
  const bodies = {};
  app.addHook('onRoute', (r) => { bodies[r.url] = r.schema?.body; });
  await app.register(rateLimit, { global: false });
  await app.register(agentActionRoutes, { prefix: '/agent-actions', apiKey: KEY, publicUrl: 'https://api.example.com', ...opts });
  const post = (path, payload, key = KEY) =>
    app.inject({ method: 'POST', url: `/agent-actions${path}`, payload, headers: key ? { 'x-api-key': key } : {} });
  return { app, post, bodies };
}

/** Stand in for Postgres: the first [pattern, rows] whose pattern is in the SQL answers. */
function fakeDb(t, answers) {
  const queries = [];
  t.mock.method(pool, 'query', async (sql, params) => {
    queries.push({ sql, params });
    const hit = answers.find(([pattern]) => sql.includes(pattern));
    return { rows: hit ? hit[1] : [] };
  });
  return queries;
}

const listing = { address: '1 Test St', metro: 'Chicago, IL', bedrooms: 2, rent: 1800, inUnitAccess: 'Yes', availableOn: '2026-12-30', distanceMi: 0.2 };

test('places: metros match however people write them', () => {
  for (const text of ['Chicago', 'chicago, il', 'near Chicago', 'Chicago area']) assert.equal(findMetro(text)?.label, 'Chicago, IL', text);
  assert.equal(findMetro('NYC').label, 'New York, NY');
  assert.equal(findMetro('St. Louis').label, 'St. Louis, MO');
  assert.equal(findMetro('Narnia'), null);
});

test('places: other text goes to the geocoder only when a key is set', async () => {
  let asked;
  const fetch = async (url) => {
    asked = new URL(url);
    return Response.json([{ lat: '41.9484', lon: '-87.6553', display_name: 'Wrigley Field, 1060, West Addison Street, Chicago' }]);
  };
  assert.equal(await createPlaceFinder({ fetch })('Wrigley Field'), null);
  assert.equal(asked, undefined);
  assert.deepEqual(await createPlaceFinder({ geocoderKey: 'k', fetch })('Wrigley Field'), { label: 'Wrigley Field, 1060, West Addison Street', lat: 41.9484, lon: -87.6553 });
  assert.equal(asked.searchParams.get('q'), 'Wrigley Field');
  const none = createPlaceFinder({ geocoderKey: 'k', fetch: async () => new Response('{}', { status: 404 }) });
  assert.equal(await none('zzzz'), null);
});

test('actions need their own key, and are off without one', async () => {
  const { app, post } = await build();
  assert.equal((await post('/listings/search', { place: 'Chicago' }, null)).statusCode, 401);
  assert.equal((await post('/documents', {}, 'wrong')).statusCode, 401);
  await app.close();
  const off = await build({ apiKey: '' });
  assert.equal((await off.post('/listings/search', { place: 'Chicago' }, '')).statusCode, 503);
  await off.app.close();
});

test('listing search returns the nearest matches and shows them in the chat', async (t) => {
  const queries = fakeDb(t, [['from properties', [{ ...listing, total: 12 }]]]);
  const chatEvents = createChatEvents();
  const shown = [];
  chatEvents.subscribe('ref-1', (e) => shown.push(e));
  const { app, post } = await build({ chatEvents });

  const body = (await post('/listings/search', { place: 'chicago', maxRent: 2000, chatRef: 'ref-1' })).json();
  assert.equal(body.placeFound, true);
  assert.equal(body.place, 'Chicago, IL');
  assert.equal(body.totalCount, 12);
  assert.deepEqual(body.listings, [listing]);
  assert.equal(body.cardShown, true);
  assert.deepEqual(queries[0].params, [-87.6298, 41.8781, 10, null, 2000]);
  assert.deepEqual(shown, [{ type: 'listings', place: 'Chicago, IL', radiusMi: 10, totalCount: 12, listings: [listing] }]);

  assert.equal((await post('/listings/search', { place: 'chicago' })).json().cardShown, false);
  const unknown = (await post('/listings/search', { place: 'Narnia' })).json();
  assert.equal(unknown.placeFound, false);
  assert.match(unknown.message, /large US city/);
  assert.equal((await post('/listings/search', { place: ' ' })).statusCode, 400);
  await app.close();
});

test('document action queues the demo template and hands back a link', async (t) => {
  const queries = fakeDb(t, [
    ['from templates', [{ id: 'tpl' }]],
    ['count(*)', [{ today: 0 }]],
    ['insert into generations', [{ id: JOB, status: 'queued', output_format: 'docx' }]],
    ['select status', [{ status: 'succeeded' }]],
  ]);
  const { app, post } = await build();
  const body = (await post('/documents', { clientName: 'Casey', program: 'youth mentoring', format: 'docx' })).json();
  assert.equal(body.ready, true);
  assert.equal(body.program, 'Youth Mentoring');
  assert.equal(body.downloadUrl, `https://api.example.com/demo/generations/${JOB}/file?wait=45`);
  const [, format, data] = queries.find((q) => q.sql.includes('insert')).params;
  assert.equal(format, 'docx');
  assert.equal(data.ClientName, 'Casey');

  const bad = await post('/documents', { program: 'Knitting' });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json().error, /Housing Stability/);
  await app.close();
});

test('document action respects the shared daily cap', async (t) => {
  fakeDb(t, [['from templates', [{ id: 'tpl' }]], ['count(*)', [{ today: 100000 }]]]);
  const { app, post } = await build();
  assert.equal((await post('/documents', {})).statusCode, 429);
  await app.close();
});

test('sample enrollment covers every template token except the signature', () => {
  const tokens = extractTokens(buildPortfolioTemplate()).map((t) => t.name);
  const { data } = sampleEnrollment();
  const given = new Set([...Object.keys(data), ...Object.keys(data.HH[0])]);
  assert.deepEqual(tokens.filter((t) => !given.has(t)).sort(), ['ClientAge', 'IMG_Client']);
});

test('the OpenAPI spec Salesforce imports matches the routes', async (t) => {
  fakeDb(t, [
    ['from properties', [{ ...listing, total: 1 }]],
    ['from templates', [{ id: 'tpl' }]],
    ['count(*)', [{ today: 0 }]],
    ['insert into generations', [{ id: JOB }]],
    ['select status', [{ status: 'succeeded' }]],
  ]);
  const { app, post, bodies } = await build();
  const schema = (ref) => spec.components.schemas[ref.split('/').pop()];
  for (const [path, { post: op }] of Object.entries(spec.paths)) {
    const request = schema(op.requestBody.content['application/json'].schema.$ref);
    assert.deepEqual(Object.keys(request.properties).sort(), Object.keys(bodies[path].properties).sort(), path);
    assert.deepEqual(request.required ?? [], bodies[path].required ?? []);
    const response = schema(op.responses['200'].content['application/json'].schema.$ref);
    const res = await post(path.replace('/agent-actions', ''), request.required ? { place: 'Chicago' } : {});
    assert.deepEqual(Object.keys(res.json()).sort(), Object.keys(response.properties).sort(), path);
  }
  assert.deepEqual(Object.keys(spec.components.schemas.Listing.properties).sort(), Object.keys(listing).sort());
  await app.close();
});
