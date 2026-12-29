import { test } from 'node:test';
import assert from 'node:assert/strict';
import PizZip from 'pizzip';
import { PNG } from 'pngjs';
import { renderDocx } from '../src/lib/render.js';
import { decodeImage } from '../src/lib/images.js';

function pngDataUrl(w, h) {
  const png = new PNG({ width: w, height: h });
  png.data.fill(0x40);
  return 'data:image/png;base64,' + PNG.sync.write(png).toString('base64');
}

function template(body) {
  const zip = new PizZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  );
  return zip.generate({ type: 'nodebuffer' });
}

const SIG_TEMPLATE = template(
  '<w:p><w:r><w:t xml:space="preserve">Signature: {{#IMG_Client}}{{IMG_Client}} (signed){{/IMG_Client}}{{^IMG_Client}}not signed{{/IMG_Client}}</w:t></w:r></w:p>',
);
const read = (buf) => new PizZip(buf);
const text = (zip) => zip.file('word/document.xml').asText().replace(/<w:drawing>.*?<\/w:drawing>/g, '[IMG]').replace(/<[^>]+>/g, '');

test('a data-URL image token becomes an embedded picture', () => {
  const zip = read(renderDocx(SIG_TEMPLATE, { IMG_Client: { src: pngDataUrl(600, 180), width: 200, height: 70 } }));
  const doc = zip.file('word/document.xml').asText();

  assert.equal(text(zip), 'Signature: [IMG] (signed)');
  // 600x180 fit into 200x70 keeps the 10:3 ratio: 200x60 px = 1905000 x 571500 EMU
  assert.match(doc, /<wp:extent cx="1905000" cy="571500"\/>/);
  assert.match(doc, /r:embed="rIdDocgenImg0"/);
  assert.ok(zip.file('word/media/docgen_image_0.png'), 'image bytes are in the package');
  assert.match(zip.file('word/_rels/document.xml.rels').asText(), /Id="rIdDocgenImg0"[^>]*Target="media\/docgen_image_0.png"/);
  assert.match(zip.file('[Content_Types].xml').asText(), /Extension="png" ContentType="image\/png"/);
});

test('a missing image takes the inverted section, and a non-data src renders nothing', () => {
  assert.equal(text(read(renderDocx(SIG_TEMPLATE, { IMG_Client: null }))), 'Signature: not signed');
  const zip = read(renderDocx(SIG_TEMPLATE, { IMG_Client: { src: '069DEMO00000001', width: 200, height: 70 } }));
  assert.equal(text(zip), 'Signature:  (signed)');
  assert.equal(zip.file('word/media/docgen_image_0.png'), null);
});

test('several images get distinct ids', () => {
  const tpl = template('<w:p><w:r><w:t>{{A}}|{{B}}</w:t></w:r></w:p>');
  const doc = read(renderDocx(tpl, { A: { src: pngDataUrl(10, 10) }, B: { src: pngDataUrl(20, 10) } })).file('word/document.xml').asText();
  assert.deepEqual([...doc.matchAll(/<wp:docPr id="(\d+)"/g)].map((m) => m[1]), ['1', '2']);
  assert.match(doc, /r:embed="rIdDocgenImg1"/);
});

test('bad image data is rejected with a readable error', () => {
  assert.throws(() => decodeImage('data:image/png;base64,' + Buffer.from('not a png').toString('base64')), /not a valid PNG/);
  assert.throws(() => renderDocx(SIG_TEMPLATE, { IMG_Client: { src: 'data:image/png;base64,' + 'A'.repeat(300_000) } }), /too large/);
  assert.equal(decodeImage('https://example.com/x.png'), null);
});
