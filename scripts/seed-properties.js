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
import { METROS } from '../src/lib/places.js';

export { METROS };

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
