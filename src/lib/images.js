// Image tokens for Word templates, without docxtemplater's paid image module.
//
// A token whose value is { src, width, height } (the OmniStudio DocGen IMG_ shape) and whose
// src is a base64 PNG or JPEG data URL renders as a picture:
//
//   {{#IMG_Client}}{{IMG_Client}}{{/IMG_Client}}{{^IMG_Client}}Not signed{{/IMG_Client}}
//
// How: while rendering, the plain {{IMG_x}} tag prints a unique marker (sections still see the
// object, so {{#IMG_x}} works as a test). After rendering, each marker is swapped for an inline
// <w:drawing>, the bytes are added under word/media/, and the relationship and content type
// that Word needs are registered. Any other src (e.g. a Salesforce ContentDocument id) has no
// bytes to embed, so the tag renders empty.

const MAX_IMAGE_BYTES = 200 * 1024;
const MAX_PX = 1000;
const EMU_PER_PX = 9525; // Word measures in EMUs: 914400 per inch, 96 px per inch

const NS = {
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  rel: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
};

const DATA_URL = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/;

/** True for the { src, width, height } shape used by IMG_ tokens. */
export const isImageValue = (v) => v != null && typeof v === 'object' && !Array.isArray(v) && typeof v.src === 'string';

/** Decode and check a data URL. Returns { ext, bytes, naturalWidth, naturalHeight } or throws. */
export function decodeImage(src) {
  const m = DATA_URL.exec(src);
  if (!m) return null; // not a data URL: nothing to embed
  const ext = m[1] === 'jpeg' ? 'jpeg' : 'png';
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`Image is too large (${Math.round(bytes.length / 1024)} KB, max ${MAX_IMAGE_BYTES / 1024} KB)`);
  const size = ext === 'png' ? pngSize(bytes) : jpegSize(bytes);
  if (!size) throw new Error(`Image data is not a valid ${ext.toUpperCase()}`);
  return { ext, bytes, naturalWidth: size.w, naturalHeight: size.h };
}

function pngSize(b) {
  const sig = '89504e470d0a1a0a';
  if (b.length < 24 || b.subarray(0, 8).toString('hex') !== sig || b.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

function jpegSize(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    const len = b.readUInt16BE(i + 2);
    // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC) carry the frame size.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

/** Fit the picture inside the requested width x height box, keeping its aspect ratio. */
function displaySize(img, value) {
  const clamp = (n, fallback) => Math.min(MAX_PX, Math.max(1, Math.round(Number(n) || fallback)));
  const boxW = clamp(value.width, img.naturalWidth);
  const boxH = clamp(value.height, img.naturalHeight);
  const scale = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
  return { w: Math.max(1, Math.round(img.naturalWidth * scale)), h: Math.max(1, Math.round(img.naturalHeight * scale)) };
}

/**
 * Collects images during one render. Pass `parser` to Docxtemplater, render, then call
 * `apply(zip)` on the rendered zip.
 */
export function createImageCollector() {
  const images = []; // { marker, img, size }
  const markerFor = (value) => {
    const img = decodeImage(value.src);
    if (!img) return '';
    const marker = `@@DOCGEN_IMAGE_${images.length}@@`;
    images.push({ marker, img, size: displaySize(img, value) });
    return marker;
  };

  const parser = (tag) => ({
    get(scope, context) {
      const value = tag === '.' ? scope : scope?.[tag];
      // Sections ({{#IMG_x}} / {{^IMG_x}}) get the object itself, so they work as truthiness tests.
      if (context?.meta?.part?.module === 'loop') return value;
      return isImageValue(value) ? markerFor(value) : value;
    },
  });

  function apply(zip) {
    if (!images.length) return;
    const docPath = 'word/document.xml';
    const relsPath = 'word/_rels/document.xml.rels';
    let doc = zip.file(docPath).asText();
    let rels = zip.file(relsPath)?.asText() ??
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;

    // docPr ids must be unique in the document; start above any already used.
    let docPrId = Math.max(0, ...[...doc.matchAll(/<wp:docPr [^>]*id="(\d+)"/g)].map((m) => Number(m[1]))) + 1;

    images.forEach(({ marker, img, size }, i) => {
      const rId = `rIdDocgenImg${i}`;
      const target = `media/docgen_image_${i}.${img.ext}`;
      zip.file(`word/${target}`, img.bytes);
      rels = rels.replace('</Relationships>', `<Relationship Id="${rId}" Type="${NS.rel}" Target="${target}"/></Relationships>`);
      // The marker sits inside <w:t>…</w:t>: close the text, add the drawing, reopen the text.
      doc = doc.split(marker).join(`</w:t>${drawingXml(rId, docPrId++, size)}<w:t xml:space="preserve">`);
    });

    zip.file(docPath, doc);
    zip.file(relsPath, rels);

    let types = zip.file('[Content_Types].xml').asText();
    for (const ext of new Set(images.map((x) => x.img.ext))) {
      if (!new RegExp(`<Default [^>]*Extension="${ext}"`, 'i').test(types)) {
        types = types.replace('</Types>', `<Default Extension="${ext}" ContentType="image/${ext}"/></Types>`);
      }
    }
    zip.file('[Content_Types].xml', types);
  }

  return { parser, apply, get count() { return images.length; } };
}

function drawingXml(rId, id, { w, h }) {
  const cx = w * EMU_PER_PX;
  const cy = h * EMU_PER_PX;
  const name = `Image ${id}`;
  return (
    `<w:drawing><wp:inline xmlns:wp="${NS.wp}" distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="${name}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="${NS.a}" noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic xmlns:a="${NS.a}"><a:graphicData uri="${NS.pic}"><pic:pic xmlns:pic="${NS.pic}">` +
    `<pic:nvPicPr><pic:cNvPr id="${id}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip xmlns:r="${NS.r}" r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`
  );
}
