import PizZip from 'pizzip';
import Docxtemplater from 'docxtemplater';
import { config } from '../config.js';
import { createImageCollector } from './images.js';

function compile(buffer, parser) {
  return new Docxtemplater(new PizZip(buffer), {
    delimiters: { start: '{{', end: '}}' }, // Mustache-style, like OmniStudio DocGen
    paragraphLoop: true, // a {{#list}} alone on a line repeats the whole paragraph
    linebreaks: true,
    nullGetter: () => '', // missing values render blank instead of "undefined"
    errorLogging: false,
    ...(parser && { parser }),
  });
}

/** Throws a readable error if the template has broken tags (e.g. an unclosed {{#section}}). */
export function validateTemplate(buffer) {
  try {
    compile(buffer);
  } catch (err) {
    throw new Error(describeTemplateError(err));
  }
}

/** Fill the template and return the .docx bytes. */
export function renderDocx(buffer, data) {
  try {
    const images = createImageCollector(); // {{IMG_x}} values with a data-URL src become pictures
    const doc = compile(buffer, images.parser);
    doc.render(data);
    images.apply(doc.getZip());
    return doc.toBuffer({ compression: 'DEFLATE' });
  } catch (err) {
    throw new Error(describeTemplateError(err));
  }
}

function describeTemplateError(err) {
  const errors = err.properties?.errors;
  if (!errors?.length) return err.message;
  return 'Template error: ' + errors.map((e) => e.properties?.rootError?.message ?? e.properties?.explanation ?? e.message).join('; ');
}

/** Convert .docx -> .pdf through Gotenberg's LibreOffice route. */
export async function convertToPdf(docxBuffer) {
  const form = new FormData();
  form.append('files', new Blob([docxBuffer]), 'document.docx');
  const res = await fetch(`${config.gotenbergUrl}/forms/libreoffice/convert`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Gotenberg ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return Buffer.from(await res.arrayBuffer());
}
