import { test } from 'node:test';
import assert from 'node:assert/strict';
import PizZip from 'pizzip';
import { renderDocx } from '../src/lib/render.js';
import { buildPortfolioTemplate, portfolioSampleTokens } from '../scripts/portfolio-template.js';

const textOf = (docx) =>
  new PizZip(docx).file('word/document.xml').asText()
    .replace(/<\/w:p>/g, '\n').replace(/<\/w:tc>/g, ' | ').replace(/<[^>]+>/g, '');

test('portfolio template renders the demo token JSON', () => {
  const text = textOf(renderDocx(buildPortfolioTemplate(), portfolioSampleTokens));
  assert.match(text, /Enrollment PE-000123/);
  assert.match(text, /06\/14\/1990 \(age 36\)/);
  assert.match(text, /☑ Active/);
  assert.match(text, /☐ Waitlisted/);
  assert.match(text, /☑ Rental Assistance/);
  assert.match(text, /Alex Rivera/);
  assert.match(text, /Sam Rivera/); // the table row repeated
  assert.match(text, /☑ Yes {5}☐ No/);
  assert.match(text, /Signed electronically on 12\/28\/2026/);
  assert.doesNotMatch(text, /\{\{|undefined|object Object/);
});

test('portfolio template handles no household, blank consent and no signature', () => {
  const tokens = { ...portfolioSampleTokens, IF_HasHousehold: false, HH: [], IF_ConsentBlank: true, IF_Consent: false, IMG_Client: null };
  const text = textOf(renderDocx(buildPortfolioTemplate(), tokens));
  assert.match(text, /No household members listed\./);
  assert.doesNotMatch(text, /Relationship/); // the table is gone
  assert.match(text, /\(not yet answered\)/);
  assert.match(text, /Awaiting participant signature/);
});
