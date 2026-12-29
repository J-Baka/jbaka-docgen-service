// End-to-end demo against a running stack: upload template -> save mappings ->
// queue DOCX + PDF generations -> poll -> download into out/.
//   docker compose up -d --build && npm run demo
import { mkdir, writeFile } from 'node:fs/promises';
import { buildSampleTemplate, sampleMappings, sampleInput } from './sample-template.js';

const API = process.env.API_URL ?? 'http://localhost:8080';
const headers = process.env.API_KEY ? { 'x-api-key': process.env.API_KEY } : {};

async function call(method, path, body) {
  const isForm = body instanceof FormData;
  const res = await fetch(API + path, {
    method,
    headers: { ...headers, ...(body && !isForm ? { 'content-type': 'application/json' } : {}) },
    body: isForm ? body : body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
  return res;
}

const name = `enrollment-summary-${Date.now()}`;
const form = new FormData();
form.append('name', name);
form.append('file', new Blob([buildSampleTemplate()]), 'enrollment-summary.docx');
const template = await (await call('POST', '/templates', form)).json();
console.log(`template ${template.id}, tokens:`, template.tokens.map((t) => t.name).join(', '));

const mappingResult = await (await call('PUT', `/templates/${template.id}/mappings`, sampleMappings)).json();
console.log('mappings saved:', mappingResult);

await mkdir('out', { recursive: true });
for (const format of ['docx', 'pdf']) {
  let gen = await (await call('POST', '/generations', { templateId: template.id, format, data: sampleInput })).json();
  process.stdout.write(`${format}: queued ${gen.id}`);
  const deadline = Date.now() + 90_000;
  while (gen.status === 'queued' || gen.status === 'processing') {
    if (Date.now() > deadline) throw new Error('timed out waiting for the worker');
    await new Promise((r) => setTimeout(r, 500));
    gen = await (await call('GET', `/generations/${gen.id}`)).json();
    process.stdout.write('.');
  }
  if (gen.status !== 'succeeded') throw new Error(`\n${format} generation failed: ${gen.error}`);
  const file = Buffer.from(await (await call('GET', gen.fileUrl)).arrayBuffer());
  await writeFile(`out/demo.${format}`, file);
  console.log(` ${gen.status} in ${gen.durationMs} ms -> out/demo.${format} (${file.length} bytes)`);
}
