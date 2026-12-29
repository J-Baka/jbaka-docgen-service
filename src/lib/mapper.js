// A tiny DataMapper: turns nested input JSON into the flat token object a template expects.

/**
 * Read an OmniStudio-style path. Segments are separated by ':'; 'Items|2' means the
 * 2nd element (1-based) of the Items list.
 */
export function getPath(data, sourcePath) {
  let current = data;
  for (const segment of sourcePath.split(':')) {
    if (current == null) return undefined;
    const [key, index] = segment.split('|');
    current = current[key];
    if (index !== undefined) {
      if (!Array.isArray(current)) return undefined;
      current = current[Number(index) - 1];
    }
  }
  return current;
}

const TRUE_STRINGS = new Set(['true', 'yes', 'y', '1', 'checked']);
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function toDate(value) {
  if (value instanceof Date) return value;
  // A bare 'YYYY-MM-DD' is a calendar date: build it locally so it doesn't shift a day in UTC.
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(value);
}

export function formatDate(value, pattern) {
  const d = toDate(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  const parts = {
    yyyy: d.getFullYear(),
    yy: pad(d.getFullYear() % 100),
    MM: pad(d.getMonth() + 1),
    dd: pad(d.getDate()),
    HH: pad(d.getHours()),
    mm: pad(d.getMinutes()),
    ss: pad(d.getSeconds()),
  };
  return pattern.replace(/yyyy|yy|MM|dd|HH|mm|ss/g, (t) => parts[t]);
}

/** Apply a format: String | Boolean | Integer | Currency | Date(pattern). */
export function applyFormat(value, format) {
  if (value == null || !format) return value;
  if (Array.isArray(value) || typeof value === 'object') return value; // lists feed loops untouched
  if (format === 'String') return String(value);
  if (format === 'Boolean') return value === true || TRUE_STRINGS.has(String(value).toLowerCase());
  if (format === 'Integer') return Math.trunc(Number(value));
  if (format === 'Currency') return currency.format(Number(value));
  const date = /^Date\((.+)\)$/.exec(format);
  if (date) return formatDate(value, date[1]);
  throw new Error(`Unknown format "${format}"`);
}

export const FORMAT_PATTERN = '^(String|Boolean|Integer|Currency|Date\\(.+\\))$';

/**
 * @param {object} data  the request's input JSON
 * @param {{ sourcePath: string, token: string, format?: string, valueMap?: object, defaultValue?: string }[]} mappings
 * @returns {object} token -> value. With no mappings, the input passes through unchanged.
 */
export function mapData(data, mappings) {
  if (!mappings?.length) return data;
  const out = {};
  for (const m of mappings) {
    let value = getPath(data, m.sourcePath);
    if (m.valueMap && value != null && Object.hasOwn(m.valueMap, String(value))) {
      value = m.valueMap[String(value)];
    }
    if ((value == null || value === '') && m.defaultValue != null) value = m.defaultValue;
    out[m.token] = applyFormat(value, m.format);
  }
  return out;
}
