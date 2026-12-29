import { test } from 'node:test';
import assert from 'node:assert/strict';
import { METROS, candidatesFor } from '../scripts/seed-properties.js';

const milesBetween = (a, b) => {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(h));
};

test('candidates are deterministic', () => {
  assert.deepEqual(candidatesFor(2, 20), candidatesFor(2, 20));
  assert.notDeepEqual(candidatesFor(2, 20), candidatesFor(3, 20));
});

test('candidates stay within 40 miles of their metro and pass the API schema rules', () => {
  METROS.forEach(([, lat, lon], m) => {
    for (const c of candidatesFor(m, 50)) {
      assert.ok(milesBetween({ lat, lon }, c) <= 40.5, `${c.metro} point too far out`);
      assert.ok(c.bedrooms >= 1 && c.bedrooms <= 4);
      assert.ok(Number.isInteger(c.rent) && c.rent > 0);
      assert.ok(['Yes', 'No', 'Pending'].includes(c.inUnitAccess));
      assert.ok(c.availableOffsetDays >= -19 && c.availableOffsetDays <= 44);
    }
  });
});
