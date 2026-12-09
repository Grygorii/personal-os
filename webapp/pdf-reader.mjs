import { getDocument, GlobalWorkerOptions } from '/pdfjs/pdf.mjs';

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

export async function drawPdfPage(page, canvas, width) {
  const natural = page.getViewport({ scale: 1 });
  const scale = width / natural.width;
  const viewport = page.getViewport({ scale });
  const density = Math.min(window.devicePixelRatio || 1, 2, 3200 / Math.max(viewport.width, viewport.height));
  canvas.width = Math.max(1, Math.ceil(viewport.width * density));
  canvas.height = Math.max(1, Math.ceil(viewport.height * density));
  canvas.style.width = `${viewport.width}px`;
  await page.render({
    canvas, viewport,
    transform: density === 1 ? undefined : [density, 0, 0, density, 0, 0],
  }).promise;
}
