// Generates the sample listings for the property map and loads them into a running API.
//
//   LOCATIONIQ_KEY=... node scripts/seed-properties.js                 -> out/properties.json
//   LOCATIONIQ_KEY=... API_URL=... API_KEY=... node scripts/seed-properties.js --upload
//
// Listings are made up: deterministic random points around the 50 largest US metros.
// Points that land on water are dropped by reading the map-tile pixel under each one
// (LocationIQ's "streets" style paints all water one flat color). Tiles are cached in
// out/tile-cache, so re-runs don't spend the tile quota again.
//
// The portfolio's LocationIQ key only answers requests whose Referer is the portfolio
// (or localhost), so this script sends TILE_REFERER, the same header the site sends.
// That is fine for this one-off run on your own key; don't put this key on a server.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

// [label, lat, lon, rent multiplier]
export const METROS = [
  ['New York, NY', 40.7128, -74.006, 1.9], ['Los Angeles, CA', 34.0522, -118.2437, 1.7],
  ['Chicago, IL', 41.8781, -87.6298, 1.15], ['Dallas, TX', 32.7767, -96.797, 1.05],
  ['Houston, TX', 29.7604, -95.3698, 0.95], ['Washington, DC', 38.9072, -77.0369, 1.5],
  ['Philadelphia, PA', 39.9526, -75.1652, 1.1], ['Miami, FL', 25.7617, -80.1918, 1.45],
  ['Atlanta, GA', 33.749, -84.388, 1.05], ['Boston, MA', 42.3601, -71.0589, 1.7],
  ['Phoenix, AZ', 33.4484, -112.074, 1.0], ['San Francisco, CA', 37.7749, -122.4194, 2.0],
  ['Riverside, CA', 33.9806, -117.3755, 1.25], ['Detroit, MI', 42.3314, -83.0458, 0.8],
  ['Seattle, WA', 47.6062, -122.3321, 1.55], ['Minneapolis, MN', 44.9778, -93.265, 1.0],
  ['San Diego, CA', 32.7157, -117.1611, 1.65], ['Tampa, FL', 27.9506, -82.4572, 1.1],
  ['Denver, CO', 39.7392, -104.9903, 1.25], ['Baltimore, MD', 39.2904, -76.6122, 1.0],
  ['St. Louis, MO', 38.627, -90.1994, 0.8], ['Orlando, FL', 28.5383, -81.3792, 1.1],
  ['Charlotte, NC', 35.2271, -80.8431, 1.0], ['San Antonio, TX', 29.4241, -98.4936, 0.85],
  ['Portland, OR', 45.5152, -122.6784, 1.2], ['Sacramento, CA', 38.5816, -121.4944, 1.25],
  ['Pittsburgh, PA', 40.4406, -79.9959, 0.8], ['Austin, TX', 30.2672, -97.7431, 1.15],
  ['Las Vegas, NV', 36.1699, -115.1398, 1.0], ['Cincinnati, OH', 39.1031, -84.512, 0.8],
  ['Kansas City, MO', 39.0997, -94.5786, 0.8], ['Columbus, OH', 39.9612, -82.9988, 0.85],
  ['Indianapolis, IN', 39.7684, -86.1581, 0.8], ['Cleveland, OH', 41.4993, -81.6944, 0.75],
  ['San Jose, CA', 37.3382, -121.8863, 2.0], ['Nashville, TN', 36.1627, -86.7816, 1.05],
  ['Virginia Beach, VA', 36.8529, -75.978, 0.95], ['Providence, RI', 41.824, -71.4128, 1.05],
  ['Jacksonville, FL', 30.3322, -81.6557, 0.95], ['Milwaukee, WI', 43.0389, -87.9065, 0.85],
  ['Raleigh, NC', 35.7796, -78.6382, 1.0], ['Oklahoma City, OK', 35.4676, -97.5164, 0.75],
  ['Memphis, TN', 35.1495, -90.049, 0.75], ['Richmond, VA', 37.5407, -77.436, 0.95],
  ['Louisville, KY', 38.2527, -85.7585, 0.8], ['New Orleans, LA', 29.9511, -90.0715, 0.9],
  ['Salt Lake City, UT', 40.7608, -111.891, 1.05], ['Hartford, CT', 41.7658, -72.6734, 1.0],
  ['Buffalo, NY', 42.8864, -78.8784, 0.75], ['Birmingham, AL', 33.5186, -86.8104, 0.75],
];

const STREETS = ['Oak', 'Maple', 'Cedar', 'Elm', 'Willow', 'Birch', 'Pine', 'Lake', 'Hill', 'Park', 'River', 'Spruce', 'Ash', 'Sunset', 'Grove'];
const SUFFIXES = ['St', 'Ave', 'Blvd', 'Ct', 'Dr', 'Ln', 'Pl', 'Way'];
const ACCESS = ['Yes', 'No', 'Pending'];
const PER_METRO = 120;
const CANDIDATES = 170; // extra, since some land on water
const MAX_MILES = 40;

function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic candidate listings around one metro (no water check). */
export function candidatesFor(metroIndex, count = CANDIDATES) {
  const [metro, clat, clon, cost] = METROS[metroIndex];
  const rand = mulberry32(1000 + metroIndex);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const out = [];
  for (let i = 0; i < count; i++) {
    const miles = MAX_MILES * rand() ** 1.8; // denser near the center, like a real metro
    const bearing = rand() * 2 * Math.PI;
    const lat = clat + (miles / 69) * Math.cos(bearing);
    const lon = clon + (miles / (69 * Math.cos((clat * Math.PI) / 180))) * Math.sin(bearing);
    const bedrooms = 1 + Math.floor(rand() * 4);
    const available = rand() > 0.42;
    out.push({
      address: `${100 + Math.floor(rand() * 9800)} ${pick(STREETS)} ${pick(SUFFIXES)}`,
      metro,
      bedrooms,
      rent: Math.round(((700 + bedrooms * 250 + rand() * 900) * cost) / 25) * 25,
      inUnitAccess: pick(ACCESS),
      availableOffsetDays: available ? -Math.floor(rand() * 20) : 1 + Math.floor(rand() * 44),
      lat: Math.round(lat * 1e6) / 1e6,
      lon: Math.round(lon * 1e6) / 1e6,
    });
  }
  return out;
}

/* ---------- water check ---------- */

const ZOOM = 10;
const WATER = [160, 200, 240];
const tiles = new Map();
let lastFetch = 0;

async function tile(x, y) {
  const key = `${ZOOM}-${x}-${y}`;
  if (!tiles.has(key)) {
    tiles.set(key, (async () => {
      const file = `out/tile-cache/${key}.png`;
      let bytes;
      if (existsSync(file)) {
        bytes = await readFile(file);
      } else {
        // Be polite to the tile server: at most ~3 requests a second.
        const wait = lastFetch + 350 - Date.now();
        lastFetch = Math.max(Date.now(), lastFetch + 350);
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        const res = await fetch(`https://a-tiles.locationiq.com/v3/streets/r/${ZOOM}/${x}/${y}.png?key=${process.env.LOCATIONIQ_KEY}`, {
          headers: { referer: process.env.TILE_REFERER ?? 'https://j-baka.github.io/' },
        });
        if (!res.ok) throw new Error(`tile ${key}: HTTP ${res.status}`);
        bytes = Buffer.from(await res.arrayBuffer());
        await writeFile(file, bytes);
      }
      return PNG.sync.read(bytes);
    })());
  }
  return tiles.get(key);
}

async function onLand({ lat, lon }) {
  const n = 2 ** ZOOM;
  const tx = ((lon + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const ty = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  const png = await tile(Math.floor(tx), Math.floor(ty));
  const px = Math.floor((tx % 1) * png.width);
  const py = Math.floor((ty % 1) * png.height);
  const i = (py * png.width + px) * 4;
  const [cr, cg, cb] = [png.data[i], png.data[i + 1], png.data[i + 2]];
  return !(Math.abs(cr - WATER[0]) < 8 && Math.abs(cg - WATER[1]) < 8 && Math.abs(cb - WATER[2]) < 8);
}

async function main() {
  if (!process.env.LOCATIONIQ_KEY) throw new Error('Set LOCATIONIQ_KEY (used only to read map tiles for the water check)');
  await mkdir('out/tile-cache', { recursive: true });

  const listings = [];
  let water = 0;
  for (let m = 0; m < METROS.length; m++) {
    const keep = [];
    for (const c of candidatesFor(m)) {
      if (keep.length === PER_METRO) break;
      if (await onLand(c)) keep.push(c);
      else water++;
    }
    listings.push(...keep);
    process.stdout.write(`\r${m + 1}/${METROS.length} metros, ${listings.length} listings, ${water} dropped on water, ${tiles.size} tiles`);
  }
  console.log();
  await writeFile('out/properties.json', JSON.stringify(listings));
  console.log(`wrote out/properties.json (${listings.length} listings)`);

  if (process.argv.includes('--upload')) {
    const api = process.env.API_URL ?? 'http://localhost:8080';
    const res = await fetch(`${api}/properties`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...(process.env.API_KEY ? { 'x-api-key': process.env.API_KEY } : {}) },
      body: JSON.stringify(listings),
    });
    if (!res.ok) throw new Error(`PUT /properties -> ${res.status} ${await res.text()}`);
    console.log(`uploaded to ${api}:`, await res.json());
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
