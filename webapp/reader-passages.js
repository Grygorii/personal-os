// Passage positions refer to the exact file that produced them, even on a second device.
async function fileFingerprint(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map(n => n.toString(16).padStart(2, '0')).join('');
}

const passageBlocks = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,td,figcaption,.pdf-lines';

function readerPassage() {
  if (!rd || rd.restoring || rd.loading || rd.sectionFailed || !rd.fileKey) return null;
  const point = { file: rd.fileKey, format: rd.pdf ? 'pdf' : 'epub', section: rd.idx };
  const root = $('rd-body');
  const blocks = [...root.querySelectorAll(passageBlocks)];
  const selection = getSelection();
  const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  const node = range?.startContainer;
  const selected = (node?.nodeType === 1 ? node : node?.parentElement)?.closest(passageBlocks);
  let index = blocks.indexOf(selected);
  if (index >= 0) {
    const prefix = document.createRange();
    prefix.selectNodeContents(selected);
    prefix.setEnd(range.startContainer, range.startOffset);
    point.offset = prefix.toString().length;
    point.length = Math.min(256, range.toString().length);
  } else if (rd.pdf && rd.sheets) {
    point.block = 0;
    point.offset = rd.sheets.position.offset;
    return point;
  } else if (rd.sheets && rd.contentIndex) {
    const mark = rd.contentIndex.blockAt(rd.sheets.position.offset, passageBlocks);
    if (mark) { index = blocks.indexOf(mark.block); point.offset = mark.offset; }
  } else {
    const top = $('rd-scroll').getBoundingClientRect().top;
    index = blocks.findIndex(block => block.getBoundingClientRect().bottom > top + 8);
  }
  if (index >= 0) point.block = index;
  return point;
}

function highlightBlock(index, offset, length) {
  const block = $('rd-body').querySelectorAll(passageBlocks)[index];
  if (!block) return;
  const sheets = rd?.sheets;
  if (sheets) sheets.seek(rd.pdf ? offset || 0 : rd.contentIndex.offsetIn(block, offset || 0));
  else block.scrollIntoView({block:'center'});
  block.classList.add('source-mark');
  if (Number.isInteger(offset) && length > 0) {
    const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let at = 0, start, end;
    while (walk.nextNode()) {
      const n = walk.currentNode, stop = at + n.length;
      if (!start && offset < stop) start = [n, Math.max(0,offset-at)];
      if (start && offset + length <= stop) { end = [n,offset+length-at]; break; }
      at = stop;
    }
    if (start && end && globalThis.CSS?.highlights) {
      const range = document.createRange();
      range.setStart(...start); range.setEnd(...end);
      CSS.highlights.set('passage', new Highlight(range));
      if (sheets) return;
      const delta = range.getBoundingClientRect().top - $('rd-scroll').getBoundingClientRect().top;
      $('rd-scroll').scrollTop += delta - 70;
    }
  }
}

async function openPassage(book, item) {
  if (!book || !item) return;
  if (!item.passage && !item.page) { openBook(book.id); return; }
  if (!hasFile.has(book.id)) {
    openBook(book.id);
    const input = $('b-file');
    input.pendingPassage = item;
    toast('Attach the matching EPUB or PDF to open this passage.');
    $('b-file-pick')?.focus(); return;
  }
  await rdOpen(book.id);
  if (!rd || rd.id !== book.id) return;
  const session = rd, point = item.passage;
  if (point) {
    if (point.file !== rd.fileKey || point.format !== (rd.pdf?'pdf':'epub')) {
      toast('This passage belongs to another edition.'); return;
    }
    if (rd.pdf && Number.isInteger(point.offset)) rd.textMode = true;
    await rdShow(point.section, rd.pdf ? {forceText:Number.isInteger(point.offset)} : undefined);
    if (rd === session) highlightBlock(point.block, point.offset, point.length);
    return;
  }
  if (item.pageSource === 'pdf' && rd.pdf) { await rdShow(item.page-1); return; }
  if (!rd.pdf && item.pageSource !== 'pdf') {
    const pos = rdLocate(item.page);
    await rdShow(pos.idx,{fraction:pos.frac});
    if (rd === session) toast('Approximate print page');
    return;
  }
  toast('This note uses a different page numbering system.');
}

function addBookSearch(sheet, session, close) {
  const form=document.createElement('form');
  const search=document.createElement('input'), submit=document.createElement('button');
  search.type='search'; search.placeholder='Find words in this book'; search.ariaLabel='Search this book';
  submit.className='rdkeep'; submit.textContent='Search';
  const fields=document.createElement('div'); fields.className='action-pair';
  fields.append(search,submit); form.append(fields);
  const hits=document.createElement('div'); hits.className='sheet-scroll'; hits.setAttribute('aria-live','polite');
  sheet.querySelector('.sheet-head').after(form,hits);
  let generation=0;
  form.onsubmit=async ev=>{
    ev.preventDefault(); const q=search.value.trim().toLocaleLowerCase(), job=++generation;
    hits.replaceChildren(); if(!q) return;
    const valid=()=>job===generation && rd===session && sheet.isConnected;
    const status=document.createElement('small'); hits.append(status); status.textContent='Searching…';
    let count=0;
    try {
      for(let section=0;section<session.spineLen && count<60 && valid();section++){
        let paragraphs;
        if(session.pdf) {
          const page=await session.pdf.getPage(section+1);
          paragraphs=[await session.reader.pdfPageText(page)];
        }else{
          const source=await session.epub.zip.text(session.epub.spine[section].path);
          const doc=sanitizeInto(new DOMParser().parseFromString(source,'application/xhtml+xml'));
          const blocks=[...doc.querySelectorAll(passageBlocks)];
          paragraphs=blocks.length?blocks.map(node=>node.textContent):[doc.documentElement.textContent];
        }
        if(!valid()) return;
        for(let block=0;block<paragraphs.length&&count<60;block++){
          const value=paragraphs[block]||'', match=value.toLocaleLowerCase().indexOf(q);
          if(match<0) continue;
          count++;
          const bt=document.createElement('button'); bt.type='button';bt.className='pick';
          bt.textContent=(session.pdf?'PDF p.':'Section ')+(section+1)+' · '+value.slice(Math.max(0,match-35),match+q.length+65).trim();
          bt.onclick=async()=>{close();if(rd!==session)return;if(session.pdf) session.textMode=true;
            await rdShow(section,session.pdf?{forceText:true}:undefined);if(rd===session) highlightBlock(block,match,q.length);};
          hits.append(bt);
        }
        if(section%8===0) await new Promise(resolve=>setTimeout(resolve,0));
      }
      if(valid()) status.textContent=count?(count===60?'First 60 matches':count+' matched passages'):'No matching text. Scanned pages may contain only images.';
    }catch{if(valid()) status.textContent='Could not finish searching this book.';}
  };
}
async function addPdfOutline(bg, session, close){
  try{
    const outline=await session.pdf.getOutline();
    if(!outline?.length||!bg.isConnected||rd!==session) return;
    const list=document.createElement('div');list.className='sheet-scroll';
    const group=document.createElement('details'),head=document.createElement('summary');head.textContent='Contents';
    group.append(head,list);bg.querySelector('#pdf-jump').after(group);
    const items=[...outline];
    while(items.length){
      const it=items.shift();if(it.items?.length) items.unshift(...it.items);
      if(!it.dest) continue;
      const button=document.createElement('button');button.className='pick';button.textContent=it.title||'Section';
      button.onclick=async()=>{try{
        const dest=typeof it.dest==='string'?await session.pdf.getDestination(it.dest):it.dest;
        if(!dest) return;
        const index=Number.isInteger(dest[0])?dest[0]:await session.pdf.getPageIndex(dest[0]);
        if(bg.isConnected&&rd===session){close();await rdShow(index);}
      }catch{toast('This destination is unavailable.');}};
      list.append(button);
    }
  }catch{ /* The numeric page picker works for PDFs with no usable outline. */ }
}
