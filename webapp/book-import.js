// Validate and preview a batch before changing the shelf. Only the current file's bytes are in memory.
async function bookInfo(file) {
  if (!file || file.size > MAX_BOOK_BYTES) throw new Error('Choose a file under 40 MiB.');
  if (!/\.(epub|pdf)$/i.test(file.name) && !['application/pdf','application/epub+zip'].includes(file.type))
    throw new Error('Choose an EPUB or PDF.');
  const bytes = await file.arrayBuffer();
  if (!bytes.byteLength) throw new Error('This file is empty.');
  let title, author;
  if (isPdfFile(bytes)) {
    const reader = await pdfReader(), pdf = await reader.openPdf(bytes);
    try {const meta = await pdf.getMetadata(); title=meta.info?.Title; author=meta.info?.Author;}
    finally {await pdf.destroy();}
  } else {
    const epub = await parseEpub(bytes);
    title=epub.title;author=epub.author;
  }
  return {title:String(title||file.name.replace(/\.(epub|pdf)$/i,'')).slice(0,300),
    author:String(author||'').slice(0,200), fileKey:await fileFingerprint(bytes)};
}

async function importBooks(files) {
  if (!files.length) return;
  const {bg,close}=openSheet('<div class="sheet-head">Import books</div><div class="sheet-body" id="import-list"></div><div class="form-footer"><button class="btn" id="import-save" disabled>Import selected</button><button class="btn ghost" id="import-close">Close</button></div>','Import books');
  const list=bg.querySelector('#import-list'),saveButton=bg.querySelector('#import-save');
  const rows=[];
  const updateSave=()=>{
    saveButton.disabled=!rows.some(row=>!row.saved&&row.pick.value!=='skip');
  };
  bg.querySelector('#import-close').onclick=close;
  for (const file of files) {
    if(!bg.isConnected) return;
    const wrap=document.createElement('div');wrap.className='import-row';
    const title=document.createElement('b'), status=document.createElement('p'), pick=document.createElement('select');
    title.textContent=file.name;status.textContent='Checking file…';wrap.append(title,status);list.append(wrap);
    try{
      const meta=await bookInfo(file);
      if(!bg.isConnected) return;
      title.textContent=meta.title;status.textContent=file.name;
      pick.ariaLabel='Import destination for '+meta.title;pick.add(new Option('Create a new book','new'));
      const names=[meta.title,file.name.replace(/\.(epub|pdf)$/i,'')].map(foldText);
      const candidates=state.books.filter(b=>!hasFile.has(b.id));
      for(const b of candidates) pick.add(new Option('Attach to '+b.title,'book:'+b.id));
      pick.add(new Option('Skip this file','skip'));
      const matches=candidates.filter(b=>names.includes(foldText(b.title)));
      if(matches.length===1) pick.value='book:'+matches[0].id;
      if(rows.some(r=>r.meta.fileKey===meta.fileKey)||state.books.some(b=>hasFile.has(b.id)&&rdPrefs()['file:'+b.id]===meta.fileKey)){
        pick.value='skip';status.textContent='Already present · '+file.name;
      }
      wrap.append(pick);rows.push({file,meta,pick,status});pick.onchange=updateSave;
    }catch(e){
      status.textContent=e.message||'Could not read this file.';
      const retry=document.createElement('button');retry.className='rdkeep';retry.textContent='Choose another file';
      retry.onclick=()=>$('batch-files').click();wrap.append(retry);
    }
  }
  updateSave();
  saveButton.onclick=async()=>{
    saveButton.disabled=true;
    for(const row of rows){
      if(!bg.isConnected) break;
      if(row.pick.value==='skip'||row.saved) continue;
      const fresh=row.pick.value==='new';
      const id=fresh?uid():row.pick.value.slice(5);
      if(!fresh&&(!state.books.some(b=>b.id===id)||hasFile.has(id))){row.status.textContent='This book has changed. Choose another destination.';continue;}
      if(fresh&&state.books.length>=500){row.status.textContent='Your shelf is full.';continue;}
      try{
        const bytes=await row.file.arrayBuffer();
        await filePut(id,bytes);
        clearReaderPosition(id);
        const prefs=rdPrefs();prefs['file:'+id]=row.meta.fileKey;rdSavePrefs(prefs);
        const now=Date.now();
        if(fresh){state.books.push({id,title:row.meta.title,author:row.meta.author,status:'reading',page:0,total:null,rating:0,notes:[],started:now,updated:now});step('book_added');}
        hasFile.add(id);save();step('book_file_added');renderLibrary();
        row.status.textContent='On this device';row.pick.hidden=true;row.saved=true;
        const open=document.createElement('button');open.className='rdkeep';open.textContent='Read';row.status.after(open);
        open.onclick=()=>{close();rdOpen(id);};
      }catch{row.status.textContent='Could not save this file. Check device space, then retry.';}
    }
    saveButton.disabled=rows.every(r=>r.saved||r.pick.value==='skip');
    saveButton.textContent=saveButton.disabled?'Import complete':'Retry selected';
  };
}
