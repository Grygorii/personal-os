import { getDocument, GlobalWorkerOptions, OPS } from '/pdfjs/pdf.mjs';

GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.mjs';

export async function openPdf(buffer) {
  const task = getDocument({
    data: new Uint8Array(buffer.slice(0)),
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    isEvalSupported: false,
    enableXfa: false,
    disableFontFace: true,
    useWasm: false,
  });
  try {
    return await task.promise;
  } catch (error) {
    await task.destroy().catch(() => {});
    if (error.name === 'PasswordException') throw new Error('Choose a PDF without a password.');
    throw new Error('This PDF could not be opened.');
  }
}

export async function pdfPageText(page) {
  const { items } = await page.getTextContent();
  return items.filter(item => typeof item.str === 'string')
    .map(item => item.str + (item.hasEOL ? '\n' : ' ')).join('').trim();
}

// Keep the raw characters (including hard line endings) so older saved quote offsets still
// identify the same words. CSS wraps prose, while gaps, indents and type changes separate it.
export async function pdfParagraphs(page) {
  const { items } = await page.getTextContent();
  const paragraphs = [];
  const sizes = new Map();
  let previous, text = '', height = 0;
  function finish() {
    if (text.trim()) paragraphs.push({text, height});
    text = ''; height = 0;
  }
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    if (item.str.trim()) {
      if (previous && (Math.abs(item.transform[5] - previous.transform[5]) > previous.height * 1.65 ||
          (previous.hasEOL && (item.transform[4] > previous.lineStart + previous.height * .8 ||
                               Math.abs(item.height - previous.height) > previous.height * .22)))) {
        finish();
      }
      height ||= item.height;
      sizes.set(item.height, (sizes.get(item.height) || 0) + item.str.trim().length);
      const lineStart = !previous || previous.hasEOL ? item.transform[4] : previous.lineStart;
      previous = { ...item, lineStart };
    } else if (item.hasEOL && previous) previous.hasEOL = true;
    text += item.str + (item.hasEOL ? '\n' : ' ');
  }
  finish();
  if (!paragraphs.length) return [];
  paragraphs[0].text = paragraphs[0].text.trimStart();
  paragraphs.at(-1).text = paragraphs.at(-1).text.trimEnd();
  const bodyHeight = [...sizes].sort((a,b) => b[1]-a[1])[0]?.[0];
  for (const part of paragraphs) part.heading = part.height > bodyHeight * 1.23 && part.text.length < 190;
  // Preserve illustrations and scans with just a folio or caption in the text layer.
  if (paragraphs.reduce((sum, part) => sum + part.text.length, 0) < 180) {
    const { fnArray } = await page.getOperatorList();
    if (fnArray.some(op => op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject)) return [];
  }
  return paragraphs;
}

// Use the browser's line-breaking engine, including its font metrics after rotation or
// resizing. The public position is a character offset, independent of screen dimensions.
export function makePdfSheets(frame, paragraphs, changed) {
  const lines = document.createElement('div');
  lines.className = 'pdf-lines';
  const ranges = [];
  let length = 0;
  for (const paragraph of paragraphs) {
    const span = document.createElement('span');
    span.dir = 'auto';
    if (paragraph.heading) span.className = 'pdf-heading';
    const node = document.createTextNode(paragraph.text);
    span.append(node);
    lines.append(span);
    ranges.push({ node, start: length });
    length += paragraph.text.length;
  }
  frame.replaceChildren(lines);
  const position = { screen: 0, count: 1, offset: 0 };
  const range = document.createRange();
  let width = 1;
  function columnAt(offset) {
    const at = Math.max(0, Math.min(length - 1, offset));
    const part = ranges.findLast(part => part.start <= at);
    range.setStart(part.node, at - part.start);
    range.setEnd(part.node, at - part.start + 1);
    const rect = range.getClientRects()[0];
    return rect ? Math.max(0, Math.min(position.count - 1,
      Math.floor((rect.left - lines.getBoundingClientRect().left + .5) / width))) : 0;
  }
  function show(screen, offset) {
    position.screen = Math.max(0, Math.min(position.count - 1, screen));
    if (offset == null && position.screen) {
      let lo = 0, hi = length - 1;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (columnAt(mid) < position.screen) lo = mid + 1;
        else hi = mid;
      }
      offset = lo;
    }
    position.offset = offset || 0;
    frame.scrollLeft = position.screen * width;
    changed();
  }
  function seek(offset) { show(columnAt(offset), offset); }
  function fit() {
    if (!frame.isConnected || !frame.clientWidth || !frame.clientHeight) return;
    width = frame.clientWidth;
    lines.style.width = width + 'px';
    position.count = Math.max(1, Math.ceil((lines.scrollWidth - 1) / width));
    seek(position.offset);
  }
  const observer = new ResizeObserver(fit);
  observer.observe(frame);
  fit();
  return { position, show, seek, fit, destroy: () => observer.disconnect() };
}

async function inkBounds(page) {
  const natural = page.getViewport({ scale: 1 });
  const view = page.getViewport({ scale: 300 / Math.max(natural.width, natural.height) });
  const probe = document.createElement('canvas');
  probe.width = Math.ceil(view.width); probe.height = Math.ceil(view.height);
  await page.render({ canvas: probe, viewport: view }).promise;
  const { data } = probe.getContext('2d').getImageData(0, 0, probe.width, probe.height);
  let left = probe.width, top = probe.height, right = 0, bottom = 0;
  for (let y = 0; y < probe.height; y++) {
    for (let x = 0; x < probe.width; x++) {
      const i = (y * probe.width + x) * 4;
      if (data[i+3] && Math.min(data[i], data[i+1], data[i+2]) < 227) {
        left = Math.min(left,x); top = Math.min(top,y);
        right = Math.max(right,x+1); bottom = Math.max(bottom,y+1);
      }
    }
  }
  if (right <= left || bottom <= top) return null;
  // Limit trimming on sparse pages, so a lone folio never fills the screen.
  left = Math.max(0, Math.min(left-4, view.width*.22));
  right = Math.min(view.width, Math.max(right+4, view.width*.78));
  top = Math.max(0, Math.min(top-4, view.height*.22));
  bottom = Math.min(view.height, Math.max(bottom+4, view.height*.78));
  return { x:left/view.scale, y:top/view.scale, width:(right-left)/view.scale, height:(bottom-top)/view.scale };
}

export async function drawPdfPage(page, canvas, width, trim = false) {
  const natural = page.getViewport({ scale: 1 });
  const crop = trim ? await inkBounds(page) : null;
  const scale = width / (crop?.width || natural.width);
  const viewport = page.getViewport({ scale });
  const density = Math.min(window.devicePixelRatio || 1, 2, 3200 / Math.max(viewport.width, viewport.height));
  canvas.width = Math.max(1, Math.ceil(width * density));
  canvas.height = Math.max(1, Math.ceil((crop ? crop.height * scale : viewport.height) * density));
  canvas.style.width = `${width}px`;
  await page.render({
    canvas, viewport,
    transform: [density, 0, 0, density, -(crop?.x || 0) * scale * density, -(crop?.y || 0) * scale * density],
  }).promise;
}
