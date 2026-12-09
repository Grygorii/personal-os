// Device-independent positions in one chapter or PDF page. Count an illustration as
// one position so image-only sections can be turned and resumed as well.
export function indexReaderContent(root) {
  const parts = [];
  let length = 0;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  while (walk.nextNode()) {
    const node = walk.currentNode;
    const size = node.nodeType === 3 ? node.length : node.localName === 'img' ? 1 : 0;
    if (size) { parts.push({node, start:length, size}); length += size; }
  }
  function partIndex(offset) {
    let lo = 0, hi = parts.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (parts[mid].start <= offset) lo = mid; else hi = mid - 1;
    }
    return lo;
  }
  function partRect(part, offset) {
    if (part.node.nodeType !== 3) return part.node.getClientRects()[0];
    const start = Math.min(part.size - 1, Math.max(0, offset - part.start));
    const range = document.createRange();
    range.setStart(part.node, start); range.setEnd(part.node, start + 1);
    return range.getClientRects()[0];
  }
  function rectAt(offset) {
    const i = partIndex(offset);
    // Pretty-printed XHTML often has invisible whitespace between paragraphs.
    // Its parent's first fragment may be many screens behind this position.
    for (let n = i; n < parts.length; n++) {
      const r = partRect(parts[n], offset);
      if (r?.height) return r;
    }
    for (let n = i - 1; n >= 0; n--) {
      const r = partRect(parts[n], offset);
      if (r?.height) return r;
    }
    return null;
  }
  function firstWhere(predicate) {
    let lo = 0, hi = Math.max(0, length - 1);
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (predicate(mid)) hi = mid; else lo = mid + 1;
    }
    return lo;
  }
  function offsetIn(element, textOffset = 0) {
    let last = 0;
    for (const part of parts) {
      if (!element.contains(part.node)) continue;
      last = part.start + part.size - 1;
      if (part.node.nodeType !== 3) { if (!textOffset) return part.start; continue; }
      if (textOffset < part.size) return part.start + textOffset;
      textOffset -= part.size;
    }
    return last;
  }
  function blockAt(offset, selector) {
    let part, block;
    for (let n = partIndex(offset); n < parts.length; n++) {
      part = parts[n];
      const el = part.node.nodeType === 3 ? part.node.parentElement : part.node;
      block = el.closest(selector);
      if (block && root.contains(block)) break;
      block = null;
    }
    if (!block) return null;
    const range = document.createRange(); range.selectNodeContents(block);
    if (part.node.nodeType === 3) range.setEnd(part.node, Math.min(part.size, Math.max(0,offset-part.start)));
    else range.setEndBefore(part.node);
    return {block, offset:range.toString().length};
  }
  return {length, rectAt, firstWhere, offsetIn, blockAt};
}

export function makeReadingSheets(frame, columns, index, changed) {
  const position = {screen:0, count:1, offset:0};
  let width = 1;
  function columnAt(offset) {
    const rect = index.rectAt(offset);
    if (!rect) return 0;
    return Math.max(0, Math.min(position.count - 1, Math.floor((rect.left - columns.getBoundingClientRect().left + .5) / width)));
  }
  function show(screen, offset) {
    position.screen = Math.max(0, Math.min(position.count - 1, screen));
    position.offset = offset ?? (position.screen ? index.firstWhere(at => columnAt(at) >= position.screen) : 0);
    frame.scrollLeft = position.screen * width;
    changed();
  }
  function seek(offset) {
    const at = Math.max(0, Math.min(index.length - 1, Number(offset) || 0));
    show(columnAt(at), at);
  }
  function fit() {
    if (!frame.isConnected || !frame.clientWidth || !frame.clientHeight) return;
    width = frame.clientWidth;
    columns.style.width = width + 'px';
    position.count = Math.max(1, Math.ceil((columns.scrollWidth - 1) / width));
    seek(position.offset);
  }
  const observer = new ResizeObserver(fit);
  observer.observe(frame);
  fit();
  return {position, show, seek, fit, destroy:()=>observer.disconnect()};
}
