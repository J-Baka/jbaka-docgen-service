import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getPath, applyFormat, mapData } from '../src/lib/mapper.js';
import { sampleInput, sampleMappings } from '../scripts/sample-template.js';

test('getPath reads colon paths and 1-based list indexes', () => {
  const data = { A: { B: [{ C: 'first' }, { C: 'second' }] } };
  assert.equal(getPath(data, 'A:B|2:C'), 'second');
  assert.equal(getPath(data, 'A:Missing:C'), undefined);
  assert.equal(getPath(data, 'A:B|9:C'), undefined);
});

test('applyFormat handles each format', () => {
  assert.equal(applyFormat('2026-03-01', 'Date(MM/dd/yyyy)'), '03/01/2026');
  assert.equal(applyFormat(1250.5, 'Currency'), '$1,250.50');
  assert.equal(applyFormat('Yes', 'Boolean'), true);
  assert.equal(applyFormat('no', 'Boolean'), false);
  assert.equal(applyFormat('42.9', 'Integer'), 42);
  assert.equal(applyFormat(7, 'String'), '7');
  assert.throws(() => applyFormat('x', 'Shout'), /Unknown format/);
});

test('mapData applies value maps, defaults and formats', () => {
  const out = mapData(sampleInput, sampleMappings);
  assert.equal(out.ClientName, 'Jordan Rivera');
  assert.equal(out.EnrollmentDate, '03/01/2026');
  assert.equal(out.MonthlyFee, '$1,250.50');
  assert.equal(out.IF_Active, true);
  assert.equal(out.Services.length, 2);

  const withDefault = mapData({}, [{ sourcePath: 'X', token: 'Y', defaultValue: 'n/a' }]);
  assert.deepEqual(withDefault, { Y: 'n/a' });
});

test('mapData passes input through when there are no mappings', () => {
  const data = { Name: 'x' };
  assert.equal(mapData(data, []), data);
});
