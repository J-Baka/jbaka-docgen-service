// Builds a small Word template in code, so the repo needs no binary fixture.
// Run directly to write out/enrollment-summary.docx, then open it in Word to see the tokens.
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import PizZip from 'pizzip';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const run = (text, { bold = false, size } = {}) =>
  `<w:r><w:rPr>${bold ? '<w:b/>' : ''}${size ? `<w:sz w:val="${size}"/>` : ''}</w:rPr>` +
  `<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
const para = (...runs) => `<w:p>${runs.join('')}</w:p>`;

const body = [
  para(run('Program Enrollment Summary', { bold: true, size: 36 })),
  // "{{ClientName}}" is split across two runs on purpose: Word does this all the time.
  para(run('Client: ', { bold: true }), run('{{Client'), run('Name}}')),
  para(run('Program: ', { bold: true }), run('{{ProgramName}}')),
  para(run('Enrolled on: ', { bold: true }), run('{{EnrollmentDate}}')),
  para(run('Monthly fee: ', { bold: true }), run('{{MonthlyFee}}')),
  para(run('Status: ', { bold: true }), run('{{#IF_Active}}☑ Active ☐ Inactive{{/IF_Active}}{{^IF_Active}}☐ Active ☑ Inactive{{/IF_Active}}')),
  para(run('Services received', { bold: true, size: 28 })),
  para(run('{{#Services}}')),
  para(run('• {{Name}}, completed {{CompletedDate}}')),
  para(run('{{/Services}}')),
  para(run('{{^Services}}No services recorded yet.{{/Services}}')),
  para(run('Generated {{GeneratedOn}}')),
].join('');

export function buildSampleTemplate() {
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
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`,
  );
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// Mappings for the template above, written against the nested demo input below.
export const sampleMappings = [
  { sourcePath: 'Enrollment:Account:Name', token: 'ClientName', format: 'String' },
  { sourcePath: 'Enrollment:Program:Name', token: 'ProgramName' },
  { sourcePath: 'Enrollment:StartDate', token: 'EnrollmentDate', format: 'Date(MM/dd/yyyy)' },
  { sourcePath: 'Enrollment:MonthlyFee', token: 'MonthlyFee', format: 'Currency' },
  { sourcePath: 'Enrollment:Status', token: 'IF_Active', format: 'Boolean', valueMap: { Active: 'true', Inactive: 'false' } },
  { sourcePath: 'Enrollment:Services', token: 'Services' },
  { sourcePath: 'Meta:GeneratedOn', token: 'GeneratedOn', format: 'Date(MM/dd/yyyy)' },
];

export const sampleInput = {
  Enrollment: {
    Account: { Name: 'Jordan Rivera' },
    Program: { Name: 'Housing Stability' },
    StartDate: '2026-03-01',
    MonthlyFee: 1250.5,
    Status: 'Active',
    Services: [
      { Name: 'Intake assessment', CompletedDate: '03/02/2026' },
      { Name: 'Budget coaching', CompletedDate: '04/15/2026' },
    ],
  },
  Meta: { GeneratedOn: new Date().toISOString().slice(0, 10) },
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mkdir('out', { recursive: true });
  await writeFile('out/enrollment-summary.docx', buildSampleTemplate());
  console.log('wrote out/enrollment-summary.docx');
}
