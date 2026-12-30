// Turns what a person types ("Chicago", "near Austin, TX", "NYC") into a point to search from.
//
// The sample listings only exist around these 50 metros, so matching their names covers most
// questions without calling anything. Neighborhoods, addresses and landmarks need a geocoder:
// set LOCATIONIQ_SERVER_KEY to turn that on. Use a separate LocationIQ token for it, not the
// portfolio's browser key.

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

const ALIASES = {
  nyc: 'New York, NY', 'new york city': 'New York, NY', manhattan: 'New York, NY', brooklyn: 'New York, NY',
  la: 'Los Angeles, CA', sf: 'San Francisco, CA', 'san fran': 'San Francisco, CA', 'bay area': 'San Francisco, CA',
  dc: 'Washington, DC', philly: 'Philadelphia, PA', vegas: 'Las Vegas, NV', 'saint louis': 'St. Louis, MO',
  nola: 'New Orleans, LA', slc: 'Salt Lake City, UT', 'twin cities': 'Minneapolis, MN',
};

const normalize = (s) =>
  s.toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^(near|in|around|by) /, '').replace(/ (area|metro|metro area)$/, '');

const byName = new Map();
for (const [label, lat, lon] of METROS) {
  const place = { label, lat, lon };
  byName.set(normalize(label), place); // "chicago il"
  byName.set(normalize(label.split(',')[0]), place); // "chicago"
}
for (const [alias, label] of Object.entries(ALIASES)) byName.set(alias, byName.get(normalize(label)));

/** @returns {{ label: string, lat: number, lon: number } | null} */
export const findMetro = (text) => byName.get(normalize(text)) ?? null;

/**
 * @param {{ geocoderKey?: string, fetch?: typeof fetch }} [opts]
 * @returns {(text: string) => Promise<{ label: string, lat: number, lon: number } | null>}
 */
export function createPlaceFinder({ geocoderKey = '', fetch = globalThis.fetch } = {}) {
  return async (text) => {
    const metro = findMetro(text);
    if (metro || !geocoderKey) return metro;
    const url = `https://us1.locationiq.com/v1/search?${new URLSearchParams({ key: geocoderKey, q: text, format: 'json', limit: '1', countrycodes: 'us' })}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (res.status === 404) return null; // LocationIQ's "no match"
    if (!res.ok) throw new Error(`Geocoder returned ${res.status}`);
    const [hit] = await res.json();
    const [lat, lon] = [Number(hit?.lat), Number(hit?.lon)];
    if (!hit || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return { label: String(hit.display_name).split(',').slice(0, 3).join(',').trim(), lat, lon };
  };
}
