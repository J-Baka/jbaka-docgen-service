import { test } from 'node:test';
import assert from 'node:assert/strict';
import PizZip from 'pizzip';
import { extractTokens } from '../src/lib/tokens.js';
import { renderDocx } from '../src/lib/render.js';
import { mapData } from '../src/lib/mapper.js';
import { buildSampleTemplate, sampleInput, sampleMappings } from '../scripts/sample-template.js';

const textOf = (docx) =>
  new PizZip(docx).file('word/document.xml').asText().replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '');

test('extractTokens finds values, sections and inverted sections, even split across runs', () => {
  const tokens = Object.fromEntries(extractTokens(buildSampleTemplate()).map((t) => [t.name, t.kind]));
  assert.equal(tokens.ClientName, 'value');
  assert.equal(tokens.IF_Active, 'section');
  assert.equal(tokens.Services, 'section');
  assert.equal(tokens.Name, 'value');
});

test('renderDocx fills tokens, checkboxes and loops', () => {
  const text = textOf(renderDocx(buildSampleTemplate(), mapData(sampleInput, sampleMappings)));
  assert.match(text, /Client: Jordan Rivera/);
  assert.match(text, /Monthly fee: \$1,250\.50/);
  assert.match(text, /☑ Active ☐ Inactive/);
  assert.match(text, /• Intake assessment, completed 03\/02\/2026/);
  assert.match(text, /• Budget coaching/);
  assert.doesNotMatch(text, /No services recorded/);
  assert.doesNotMatch(text, /\{\{|undefined/);
});

test('renderDocx shows the inverted section for an empty list', () => {
  const text = textOf(renderDocx(buildSampleTemplate(), { Services: [], IF_Active: false }));
  assert.match(text, /No services recorded yet\./);
  assert.match(text, /☐ Active ☑ Inactive/);
});
