import PizZip from 'pizzip';

// Word parts that can hold tokens.
const PART_PATTERN = /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/;
const TOKEN_PATTERN = /\{\{\s*([#^/]?)\s*([^{}]+?)\s*\}\}/g;

/**
 * List the {{tokens}} in a .docx. Word splits text across <w:r> runs, so tags are
 * stripped first; then {{name}}, {{#section}} and {{^inverted}} are collected.
 * @param {Buffer} buffer
 * @returns {{ name: string, kind: 'value' | 'section' | 'inverted' }[]}
 */
export function extractTokens(buffer) {
  const zip = new PizZip(buffer);
  const found = new Map();
  for (const name of Object.keys(zip.files)) {
    if (!PART_PATTERN.test(name)) continue;
    // End each paragraph with a newline, then drop every tag, leaving plain text.
    const text = zip.file(name).asText().replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '');
    for (const [, prefix, token] of text.matchAll(TOKEN_PATTERN)) {
      if (prefix === '/') continue;
      const kind = prefix === '#' ? 'section' : prefix === '^' ? 'inverted' : 'value';
      // A token used as both {{#x}} and {{^x}} is still one section.
      if (!found.has(token) || kind === 'section') found.set(token, kind);
    }
  }
  return [...found].map(([name, kind]) => ({ name, kind }));
}
