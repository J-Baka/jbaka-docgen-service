// Actions for the Portfolio_Guide Agentforce agent.
//
// Salesforce calls these through a Named Credential and an External Service built from
// openapi/agent-actions.json; keep that spec in step with the schemas here. They have their
// own key (AGENT_ACTIONS_KEY) because the main API key can also replace listings and delete
// templates, which an agent never needs.
import { createHash, timingSafeEqual } from 'node:crypto';
import { pool } from '../db.js';
import { config } from '../config.js';
import { createPlaceFinder } from '../lib/places.js';
import { queueDemoGeneration, waitForGeneration } from '../lib/demo-generations.js';
import { sampleEnrollment } from '../lib/sample-enrollment.js';

const METERS_PER_MILE = 1609.344;
const MAX_LISTINGS = 5; // enough to talk about in a chat
const DOCUMENT_WAIT_MS = 5000; // a .docx is ready by then; a cold PDF finishes behind the link

const chatRef = { type: 'string', maxLength: 64 };

const listingsBody = {
  type: 'object',
  additionalProperties: false,
  required: ['place'],
  properties: {
    place: { type: 'string', minLength: 1, maxLength: 120, pattern: '\\S' },
    radiusMi: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
    minBedrooms: { type: 'integer', minimum: 0, maximum: 6 },
    maxRent: { type: 'integer', minimum: 1, maximum: 100000 },
    chatRef,
  },
};

const documentBody = {
  type: 'object',
  additionalProperties: false,
  properties: {
    clientName: { type: 'string', maxLength: 80 },
    program: { type: 'string', maxLength: 40 },
    status: { type: 'string', maxLength: 40 },
    format: { type: 'string', enum: ['docx', 'pdf'], default: 'pdf' },
    chatRef,
  },
};

const digest = (s) => createHash('sha256').update(s).digest();

/**
 * @param {import('fastify').FastifyInstance} app
 * @param {{ chatEvents?: { publish: Function }, apiKey?: string, publicUrl?: string,
 *           findPlace?: Function }} opts  (tests inject the last three)
 */
export async function agentActionRoutes(app, opts) {
  const apiKey = opts.apiKey ?? config.agentActions.apiKey;
  const publicUrl = opts.publicUrl ?? config.agentActions.publicUrl;
  const findPlace = opts.findPlace ?? createPlaceFinder({ geocoderKey: config.agentActions.geocoderKey });
  /** Show the result as a card in the visitor's chat. False when no chat is waiting for it. */
  const showCard = (ref, event) => opts.chatEvents?.publish(ref, event) ?? false;

  app.addHook('onRequest', async (req, reply) => {
    if (!apiKey) return reply.code(503).send({ error: 'Agent actions are not set up' });
    if (!timingSafeEqual(digest(String(req.headers['x-api-key'] ?? '')), digest(apiKey))) {
      return reply.code(401).send({ error: 'Missing or invalid x-api-key header' });
    }
  });

  // Every caller is Salesforce, so this is one shared limit rather than one per visitor.
  // Per-visitor limits are on the chat routes.
  const limit = (max) => ({ rateLimit: { max, timeWindow: '1 minute', keyGenerator: () => 'agent-actions' } });

  app.post('/listings/search', { schema: { body: listingsBody }, config: limit(60) }, async (req, reply) => {
    const { place: asked, radiusMi, minBedrooms, maxRent, chatRef: ref } = req.body;
    let place;
    try {
      place = await findPlace(asked);
    } catch (err) {
      req.log.warn({ err: err.message }, 'place lookup failed');
      return reply.code(502).send({ error: 'The place lookup is not answering. Try a large US city.' });
    }
    if (!place) {
      return {
        placeFound: false,
        place: asked,
        radiusMi,
        totalCount: 0,
        listings: [],
        cardShown: false,
        message: 'That place was not recognized. The sample listings cover the 50 largest US metro areas, so ask for a large US city.',
      };
    }

    const { rows } = await pool.query(
      `with origin as (select st_setsrid(st_makepoint($1, $2), 4326)::geography as g)
       select address, metro, bedrooms, rent, in_unit_access as "inUnitAccess",
              (current_date + greatest(available_offset_days, 0))::text as "availableOn",
              round((st_distance(p.location, origin.g) / ${METERS_PER_MILE})::numeric, 2)::float as "distanceMi",
              count(*) over ()::int as total
         from properties p, origin
        where st_dwithin(p.location, origin.g, $3::float8 * ${METERS_PER_MILE})
          and available_offset_days <= 30
          and ($4::int is null or bedrooms >= $4)
          and ($5::int is null or rent <= $5)
        order by p.location <-> origin.g
        limit ${MAX_LISTINGS}`,
      [place.lon, place.lat, radiusMi, minBedrooms ?? null, maxRent ?? null],
    );
    const totalCount = rows[0]?.total ?? 0;
    const listings = rows.map(({ total, ...listing }) => listing);
    const result = { place: place.label, radiusMi, totalCount, listings };
    return {
      placeFound: true,
      ...result,
      cardShown: showCard(ref, { type: 'listings', ...result }),
      message: totalCount
        ? `${totalCount} sample listings match. The ${listings.length} nearest are included.`
        : 'No sample listings match. A larger radius or fewer filters may help.',
    };
  });

  app.post('/documents', { schema: { body: documentBody }, config: limit(20) }, async (req, reply) => {
    const { format, chatRef: ref, ...fields } = req.body;
    const { data, clientName, program, error: invalid } = sampleEnrollment(fields);
    if (invalid) return reply.code(400).send({ error: invalid });

    const queued = await queueDemoGeneration(format, data);
    if (queued.error) return reply.code(queued.status).send({ error: queued.error });

    const { id } = queued.row;
    const status = await waitForGeneration(id, DOCUMENT_WAIT_MS);
    if (status === 'failed' || status === null) return reply.code(502).send({ error: 'The document could not be generated.' });

    // The link waits for the file, so it works even while the document is still rendering.
    const path = `/demo/generations/${id}/file?wait=45`;
    return {
      cardShown: showCard(ref, { type: 'document', path, format, clientName, program }),
      ready: status === 'succeeded',
      format,
      clientName,
      program,
      downloadUrl: `${publicUrl}${path}`,
      message:
        status === 'succeeded'
          ? 'The sample document is ready to download.'
          : 'The sample document is still rendering. The link will deliver it in a few seconds.',
    };
  });
}
