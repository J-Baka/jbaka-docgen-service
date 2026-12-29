// The Word template behind the portfolio's DocGen demo (https://j-baka.github.io).
// It uses the same token names as the demo's client-side template, so the site can send the
// token JSON it already builds. Built in code so the repo needs no binary fixture.
//   node scripts/portfolio-template.js   -> out/portfolio-enrollment-summary.docx
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import PizZip from 'pizzip';

const NAVY = '0B2A5B';
const GREY = '6B7185';
const LINE = 'D5D9E3';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A run of text. Options: bold, italic, size (pt), color, caps. */
function run(text, { bold, italic, size, color, caps } = {}) {
  const props = [
    '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>',
    bold && '<w:b/>',
    italic && '<w:i/>',
    caps && '<w:caps/>',
    color && `<w:color w:val="${color}"/>`,
    size && `<w:sz w:val="${size * 2}"/>`,
  ].filter(Boolean).join('');
  return `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
}

/** A paragraph. Options: after (pt of space after), border ('bottom' | 'top'). */
function para(runs, { after = 2, before = 0, border } = {}) {
  const b = border
    ? `<w:pBdr><w:${border} w:val="single" w:sz="6" w:space="1" w:color="${border === 'top' ? '1F2330' : LINE}"/></w:pBdr>`
    : '';
  return `<w:p><w:pPr>${b}<w:spacing w:before="${before * 20}" w:after="${after * 20}"/></w:pPr>${[].concat(runs).join('')}</w:p>`;
}

const heading = (text) => para(run(text, { bold: true, size: 9, color: NAVY, caps: true }), { before: 12, after: 4, border: 'bottom' });
const tag = (t) => para(run(t), { after: 0 }); // a paragraph holding only a section tag (removed on render)

function cell(content, { width, shade, borders = false } = {}) {
  const b = borders
    ? `<w:tcBorders>${['top', 'left', 'bottom', 'right'].map((s) => `<w:${s} w:val="single" w:sz="4" w:color="${LINE}"/>`).join('')}</w:tcBorders>`
    : '';
  const fill = shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${shade}"/>` : '';
  return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${b}${fill}</w:tcPr>${para(content, { after: 1 })}</w:tc>`;
}

const row = (cells) => `<w:tr>${cells.join('')}</w:tr>`;
const table = (rows, widths) =>
  `<w:tbl><w:tblPr><w:tblW w:w="${widths.reduce((a, b) => a + b)}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>` +
  `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${rows.join('')}</w:tbl>`;

const label = (t) => run(t, { bold: true, color: GREY, size: 10 });
const value = (t) => run(t, { size: 10 });
const box = (token, text) => run(`{{#${token}}}☑{{/${token}}}{{^${token}}}☐{{/${token}}} ${text}     `, { size: 10 });

const STATUSES = ['Active', 'Waitlisted', 'Exited'];
const SERVICES = [
  ['IF_SvcCaseMgmt', 'Case Management'],
  ['IF_SvcRental', 'Rental Assistance'],
  ['IF_SvcEmployment', 'Employment Support'],
  ['IF_SvcTransport', 'Transportation'],
];

const kvWidths = [1500, 3200, 1600, 3060];
const hhWidths = [4560, 2900, 1900];

const body = [
  para(run('Program Enrollment Summary', { bold: true, size: 18, color: NAVY }), { after: 1 }),
  para(run('Enrollment {{EnrollmentNumber}} · Generated {{GeneratedDate}}', { color: GREY, size: 10 }), { after: 4 }),

  heading('Participant'),
  table(
    [
      row([
        cell(label('Name'), { width: kvWidths[0] }),
        cell(value('{{ClientName}}'), { width: kvWidths[1] }),
        cell(label('Date of birth'), { width: kvWidths[2] }),
        cell(value('{{ClientDOB}}{{#ClientAge}} (age {{ClientAge}}){{/ClientAge}}'), { width: kvWidths[3] }),
      ]),
      row([
        cell(label('Program'), { width: kvWidths[0] }),
        cell(value('{{ProgramName}}'), { width: kvWidths[1] }),
        cell(label('Start date'), { width: kvWidths[2] }),
        cell(value('{{StartDate}}'), { width: kvWidths[3] }),
      ]),
    ],
    kvWidths,
  ),

  heading('Enrollment status'),
  para(STATUSES.map((s) => box(`IF_Status${s}`, s))),

  heading('Services'),
  para(SERVICES.map(([token, text]) => box(token, text))),

  heading('Household members'),
  tag('{{#IF_HasHousehold}}'),
  table(
    [
      row(['Name', 'Relationship', 'Age'].map((h, i) => cell(label(h), { width: hhWidths[i], shade: 'F1F3F8', borders: true }))),
      // {{#HH}} in the first cell and {{/HH}} in the last: the whole row repeats per member.
      row([
        cell(value('{{#HH}}{{Name}}'), { width: hhWidths[0], borders: true }),
        cell(value('{{Relationship}}'), { width: hhWidths[1], borders: true }),
        cell(value('{{Age}}{{/HH}}'), { width: hhWidths[2], borders: true }),
      ]),
    ],
    hhWidths,
  ),
  tag('{{/IF_HasHousehold}}'),
  para(run('{{^IF_HasHousehold}}No household members listed.{{/IF_HasHousehold}}', { italic: true, color: GREY, size: 10 })),

  heading('Consent to share information'),
  para(
    run(
      '{{^IF_ConsentBlank}}{{#IF_Consent}}☑ Yes     ☐ No{{/IF_Consent}}{{^IF_Consent}}☐ Yes     ☑ No{{/IF_Consent}}{{/IF_ConsentBlank}}' +
        '{{#IF_ConsentBlank}}☐ Yes     ☐ No     (not yet answered){{/IF_ConsentBlank}}',
      { size: 10 },
    ),
  ),

  // {{IMG_Client}} becomes the drawn signature (see src/lib/images.js); the section around it
  // keeps the paragraph empty when there is no signature.
  para(run('{{#IMG_Client}}{{IMG_Client}}{{/IMG_Client}}'), { before: 18, after: 0 }),
  para(
    run('{{#IMG_Client}}Signed electronically on {{GeneratedDate}}{{/IMG_Client}}{{^IMG_Client}}Awaiting participant signature{{/IMG_Client}}', {
      italic: true,
      color: GREY,
      size: 9,
    }),
    { after: 2 },
  ),
  para(run('{{ClientName}}, Participant', { size: 10 }), { border: 'top' }),
].join('');

export function buildPortfolioTemplate() {
  const zip = new PizZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>',
  );
  zip.file(
    'word/document.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      body +
      // US Letter, 0.75in margins (text width 9360 twips = the table widths above)
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1440" w:bottom="1080" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>' +
      '</w:body></w:document>',
  );
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// Token JSON in the shape the portfolio demo sends (its "Token JSON" tab).
export const portfolioSampleTokens = {
  EnrollmentNumber: 'PE-000123',
  GeneratedDate: '12/28/2026',
  ClientName: 'Jordan Rivera',
  ClientDOB: '06/14/1990',
  ClientAge: 36,
  ProgramName: 'Housing Stability',
  StartDate: '03/02/2026',
  IF_StatusActive: true,
  IF_StatusWaitlisted: false,
  IF_StatusExited: false,
  IF_SvcCaseMgmt: true,
  IF_SvcRental: true,
  IF_SvcEmployment: false,
  IF_SvcTransport: false,
  IF_Consent: true,
  IF_ConsentBlank: false,
  IF_HasHousehold: true,
  HH: [
    { Name: 'Alex Rivera', Relationship: 'Spouse', Age: 34 },
    { Name: 'Sam Rivera', Relationship: 'Child', Age: 7 },
  ],
  IMG_Client: { src: '069DEMO00000001', width: 200, height: 70 },
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mkdir('out', { recursive: true });
  await writeFile('out/portfolio-enrollment-summary.docx', buildPortfolioTemplate());
  console.log('wrote out/portfolio-enrollment-summary.docx');
}
