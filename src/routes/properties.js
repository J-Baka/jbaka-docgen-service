// Property search for the portfolio's map demo, backed by PostGIS.
//
// Public (no key, rate limited per visitor IP), under /demo:
//   GET /demo/properties/near     radius search, nearest first, split by availability
//   GET /demo/properties/in-view  everything inside the map's current bounds
// Key-protected, under /properties:
//   PUT /properties               replace all listings (used by scripts/seed-properties.js)
import { pool, withTransaction } from '../db.js';

const METERS_PER_MILE = 1609.344;
const MAX_RESULTS = 300;
const clientKey = (req) => req.headers['fly-client-ip'] ?? req.ip;
const limit = (max) => ({ rateLimit: { max, timeWindow: '1 minute', keyGenerator: clientKey } });

const lat = { type: 'number', minimum: -90, maximum: 90 };
const lon = { type: 'number', minimum: -180, maximum: 180 };

// Shared SELECT list. $1 = origin longitude, $2 = origin latitude (or nulls for in-view).
const COLUMNS = `
  id, address, metro, bedrooms, rent, in_unit_access as "inUnitAccess",
  (current_date + available_offset_days)::text as "availableOn",
  available_offset_days <= 0 as available,
  round(st_y(location::geometry)::numeric, 6)::float as lat,
  round(st_x(location::geometry)::numeric, 6)::float as lon`;

async function timed(sql, params) {
  const started = performance.now();
  const { rows } = await pool.query(sql, params);
  return { rows, queryMs: Math.round((performance.now() - started) * 10) / 10 };
}

export async function propertyDemoRoutes(app) {
  // Radius search. ST_DWithin uses the GiST index to find candidates; <-> orders nearest first.
  app.get(
    '/properties/near',
    {
      config: limit(60),
      schema: {
        querystring: {
          type: 'object',
          required: ['lat', 'lon'],
          properties: {
            lat,
            lon,
            radiusMi: { type: 'number', minimum: 1, maximum: 50, default: 10 },
            windowDays: { type: 'integer', minimum: 0, maximum: 90, default: 30 },
          },
        },
      },
    },
    async (req) => {
      const { lat: la, lon: lo, radiusMi, windowDays } = req.query;
      const { rows, queryMs } = await timed(
        `with origin as (select st_setsrid(st_makepoint($1, $2), 4326)::geography as g)
         select ${COLUMNS},
                round((st_distance(p.location, origin.g) / ${METERS_PER_MILE})::numeric, 2)::float as "distanceMi"
           from properties p, origin
          where st_dwithin(p.location, origin.g, $3 * ${METERS_PER_MILE})
            and p.available_offset_days <= $4
          order by p.location <-> origin.g
          limit ${MAX_RESULTS}`,
        [lo, la, radiusMi, windowDays],
      );

      let nearest = null;
      if (!rows.length) {
        // Nothing in range: find the closest listing (index-assisted KNN with <->), then return
        // the center of its metro's listings, so "Go there" lands in the middle of the metro.
        const { rows: [n] } = await pool.query(
          `with o as (select st_setsrid(st_makepoint($1, $2), 4326)::geography as g),
                closest as (
                  select metro, st_distance(location, o.g) as meters
                    from properties, o
                   order by location <-> o.g
                   limit 1),
                center as (
                  select st_centroid(st_collect(p.location::geometry)) as c
                    from properties p join closest using (metro))
           select closest.metro, round((closest.meters / ${METERS_PER_MILE})::numeric)::int as "distanceMi",
                  st_y(center.c) as lat, st_x(center.c) as lon
             from closest, center`,
          [lo, la],
        );
        nearest = n ?? null;
      }

      return {
        radiusMi,
        windowDays,
        queryMs,
        available: rows.filter((r) => r.available),
        openingSoon: rows.filter((r) => !r.available),
        nearest,
      };
    },
  );

  // Bounding-box search for "Search this area": && is an index-only box overlap test.
  app.get(
    '/properties/in-view',
    {
      config: limit(60),
      schema: {
        querystring: {
          type: 'object',
          required: ['west', 'south', 'east', 'north'],
          properties: { west: lon, south: lat, east: lon, north: lat },
        },
      },
    },
    async (req, reply) => {
      const { west, south, east, north } = req.query;
      if (south >= north || west >= east) return reply.code(400).send({ error: 'Invalid map bounds' });
      if (north - south > 3 || east - west > 4) {
        return reply.code(400).send({ error: 'Zoom in a little to search this area.' });
      }
      const { rows, queryMs } = await timed(
        `select ${COLUMNS}
           from properties
          where location && st_makeenvelope($1, $2, $3, $4, 4326)::geography
          order by available_offset_days, id
          limit ${MAX_RESULTS + 1}`,
        [west, south, east, north],
      );
      const truncated = rows.length > MAX_RESULTS;
      const listings = rows.slice(0, MAX_RESULTS);
      return {
        queryMs,
        truncated,
        available: listings.filter((r) => r.available),
        openingSoon: listings.filter((r) => !r.available),
      };
    },
  );

}

const listingSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['address', 'metro', 'bedrooms', 'rent', 'inUnitAccess', 'availableOffsetDays', 'lat', 'lon'],
  properties: {
    address: { type: 'string', minLength: 1, maxLength: 200 },
    metro: { type: 'string', minLength: 1, maxLength: 100 },
    bedrooms: { type: 'integer', minimum: 0, maximum: 6 },
    rent: { type: 'integer', minimum: 1 },
    inUnitAccess: { type: 'string', enum: ['Yes', 'No', 'Pending'] },
    availableOffsetDays: { type: 'integer', minimum: -365, maximum: 365 },
    lat,
    lon,
  },
};

export async function propertyAdminRoutes(app) {
  // Replace every listing in one transaction (the map never sees a half-loaded table).
  app.put(
    '/',
    { bodyLimit: 8 * 1024 * 1024, schema: { body: { type: 'array', maxItems: 20000, items: listingSchema } } },
    async (req) => {
      const rows = req.body;
      await withTransaction(async (client) => {
        await client.query('delete from properties');
        // Insert in chunks through unnest() arrays: one round trip per 1000 rows.
        for (let i = 0; i < rows.length; i += 1000) {
          const chunk = rows.slice(i, i + 1000);
          const col = (k) => chunk.map((r) => r[k]);
          await client.query(
            `insert into properties (address, metro, bedrooms, rent, in_unit_access, available_offset_days, location)
             select a, m, b, r, acc, off, st_setsrid(st_makepoint(lo, la), 4326)::geography
               from unnest($1::text[], $2::text[], $3::smallint[], $4::int[], $5::text[], $6::smallint[], $7::float8[], $8::float8[])
                 as t(a, m, b, r, acc, off, lo, la)`,
            [col('address'), col('metro'), col('bedrooms'), col('rent'), col('inUnitAccess'), col('availableOffsetDays'), col('lon'), col('lat')],
          );
        }
      });
      return { replaced: rows.length };
    },
  );
}
