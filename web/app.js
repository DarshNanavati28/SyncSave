'use strict';
const $ = id => document.getElementById(id);
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
let state, library = [], pending = false, refreshTask, online = false, noticeTimer;
const watches = new Map();
let scanning = false;
const watchStore = new Promise(resolve => {
  const open = indexedDB.open('syncsave-folders',1);
  open.onupgradeneeded = () => open.result.createObjectStore('watches',{keyPath:'id'});
  open.onerror = () => resolve(null);
  open.onsuccess = () => resolve(open.result);
});
async function saveWatch(watch,remove=false) {
  const db=await watchStore;
  if(!db) return;
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('watches','readwrite'), store=tx.objectStore('watches');
    if(remove) store.delete(watch.id); else store.put(watch);
    tx.oncomplete=resolve;
    tx.onerror=()=>reject(tx.error);
  });
}
async function loadWatches() {
  const db=await watchStore;
  if(!db) return;
  const req=db.transaction('watches').objectStore('watches').getAll();
  req.onsuccess=()=>{for(const row of req.result) watches.set(row.id,row);};
}
function toast(message, hold = false) {
  clearTimeout(noticeTimer);
  $('notice').hidden = false;
  $('notice').textContent = message;
  if ($('modal').open) {
    let feedback = $('modalFeedback');
    if (!feedback) {
      feedback = el('p'); feedback.id = 'modalFeedback'; feedback.setAttribute('role','status');
      $('modalBody').append(feedback);
    }
    feedback.textContent = message;
  }
  if (!hold) noticeTimer = setTimeout(() => $('notice').hidden = true, 8000);
}
function guard(fn) {
  return async (...args) => {
    try { await fn(...args); } catch (err) {
      if (err.name !== 'AbortError') toast(err.message || String(err));
    }
  };
}
function button(label, fn) {
  const b = el('button', label);
  b.onclick = guard(fn);
  return b;
}
function link(label, href, name) {
  const a = el('a', label);
  a.href = href;
  if (name) a.download = name;
  return a;
}
function dialog(title, ...children) {
  $('modalTitle').textContent = title;
  $('modalBody').replaceChildren(...children);
  if (!$('modal').open) $('modal').showModal();
}
$('close').onclick = () => $('modal').close();
async function api(path, body, options = {}) {
  const init = body === undefined ? {} : {method:'POST', headers:{'X-SyncSave':'1','Content-Type':'application/json'}, body:JSON.stringify(body)};
  const res = await fetch('/api/'+path, {...init, ...options, cache:'no-store'});
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const err = new Error(data.error || 'Laptop request failed ('+res.status+').');
    err.status = res.status;
    throw err;
  }
  return res.json();
}
function showPage(page) {
  for (const id of ['overview','library','parcels']) $(id).hidden = page !== id;
  document.querySelectorAll('nav [data-page]').forEach(b => {
    b.classList.toggle('selected', b.dataset.page === page);
    b.setAttribute('aria-current', b.dataset.page === page ? 'page' : 'false');
  });
}
document.querySelectorAll('[data-page]').forEach(b => b.onclick = () => showPage(b.dataset.page));
function size(n) {
  if (n < 1024) return n+' B';
  if (n < 1048576) return (n/1024).toFixed(1)+' KiB';
  if (n < 1073741824) return (n/1048576).toFixed(1)+' MiB';
  return (n/1073741824).toFixed(1)+' GiB';
}
function renderList(target, items, message) {
  target.replaceChildren();
  if (!items.length) return target.append(el('div',message,'empty'));
  items.forEach(item => {
    const box = el('div',undefined,'collection');
    const b = button('', () => openCollection(item));
    const title = el('span',item.title,'rowName');
    const date = new Date(item.stamp*1000).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
    title.append(el('span',item.kind+' · '+item.owner+' · '+item.count+' file'+(item.count===1?'':'s')+' · '+size(item.size)+' · '+date,'meta'));
    b.append(el('span',item.kind==='Transfer'?'↗':'▱','fileIcon'),title,el('span','→','arrow'));
    box.append(b); target.append(box);
  });
}
function render() {
  const empty = online ? 'Your transfers and backups will appear here.' : 'Connect to your laptop to browse saved files.';
  renderList($('recent'),library.slice(0,3),empty);
  const found = library.filter(r => r.title.toLowerCase().includes($('search').value.toLowerCase()) && ($('filter').selectedIndex === 0 || $('filter').value === r.kind));
  renderList($('allFiles'),found,library.length?'No matching collections.':empty);
}
$('search').oninput = $('filter').onchange = render;
async function openCollection(item) {
  const files = await api('items/'+item.id);
  const list = el('ul');
  for (const f of files) {
    const li = el('li');
    li.append(link(f.path,'/api/file/'+f.id,f.path.split('/').pop()),el('span',size(f.size),'meta'));
    list.append(li);
  }
  const actions=[el('p','Download individual files or restore the full collection with its folder structure.')];
  if(window.showDirectoryPicker) actions.push(button('Restore into a folder',async()=>{
    const parent=await window.showDirectoryPicker({mode:'readwrite'});
    const name='SyncSave restore '+crypto.randomUUID().slice(0,8);
    const root=await parent.getDirectoryHandle(name,{create:true});
    $('modal').close();
    try {
      for(const f of files) {
        const parts=f.path.split('/');
        let dir=root;
        for(const part of parts.slice(0,-1)) dir=await dir.getDirectoryHandle(part,{create:true});
        const res=await fetch('/api/file/'+f.id);
        if(!res.ok) throw new Error('Download failed.');
        const handle=await dir.getFileHandle(parts[parts.length-1],{create:true});
        toast('Restoring '+f.path,true);
        await res.body.pipeTo(await handle.createWritable());
      }
    } catch(err) {throw new Error('Restore interrupted in '+name+'. '+err.message);}
    toast('Restored '+files.length+' files into '+name+'.');
  }));
  const archive=el('p');
  archive.append(link('Restore collection as ZIP','/api/archive/'+item.id,'SyncSave.zip'));
  dialog(item.title,...actions,archive,list);
}
async function refresh(force=false) {
  if(refreshTask) {
    if(!force) return refreshTask;
    await refreshTask;
  }
  refreshTask=readState().finally(()=>{refreshTask=null;});
  return refreshTask;
}
async function readState() {
  try {
    const s = await api('state',undefined,{signal:AbortSignal.timeout(6000)});
    state = s; online = true;
    localStorage.setItem('role',s.role); localStorage.setItem('parcelKey',s.key);
    localStorage.setItem('previousKeys', JSON.stringify(s.oldKeys || []));
    $('connection').classList.add('online');
    $('connection').textContent = s.role==='Phone' ? 'Laptop connected' : (s.active ? 'Phone connected' : 'Laptop online');
    $('heroText').textContent = s.role==='Phone' ? 'Connected to '+s.host+'. Your file library is ready.' : (s.active?'Your phone is here. Send files in either direction.':s.paired?'Phone paired. Open SyncSave on your phone to reconnect.':'Pair your phone to start sharing with this laptop.');
    $('pairButton').textContent = s.role==='Phone'?'Browse laptop files ↗':s.paired?'Pair a replacement phone ↗':'Pair a phone ↗';
    library = await api('library');
  } catch(err) {
    state = null; online = false; library = [];
    $('connection').classList.remove('online');
    const unpaired = err.status === 401;
    $('connection').textContent = unpaired?'Pairing required':'Laptop offline';
    $('heroText').textContent = unpaired?'Enter the code shown on your laptop to connect.':'Reconnect to browse your library, or use an encrypted package.';
    $('pairButton').textContent = unpaired?'Enter pairing code ↗':'Open Drive fallback ↗';
    $('pairButton').dataset.action = unpaired?'login':'parcels';
  } finally {render();}
}
async function login(code) {
  await api('login',{code:code.trim()});
  $('modal').close();
  await refresh();
}
$('pairButton').onclick = guard(async () => {
  if (!state && $('pairButton').dataset.action==='parcels') return showPage('parcels');
  if (!state) {
    const input = el('input'); input.inputMode = 'numeric'; input.maxLength = 8; input.placeholder = '8-digit code'; input.setAttribute('aria-label','Pairing code');
    const submit = button('Connect',()=>login(input.value));
    input.onkeydown = e => {if(e.key==='Enter') submit.click();};
    dialog('Pair with your laptop',el('p','On the laptop, choose Pair a phone. Enter the code within five minutes.'),input,submit);
    input.focus(); return;
  }
  if (state.role==='Phone') return showPage('library');
  const invite = await api('invite',{});
  const qr = qrcode(0,'M'); qr.addData(invite.link); qr.make();
  const img = el('img'); img.alt='Scan with your phone camera to pair'; img.src=qr.createDataURL(6,12);
  dialog('Pair your phone',el('p','With Tailscale connected on both devices, scan this code using your phone camera.'),img,el('p','Or open this address on your phone and enter the code:'),el('b',invite.url,'url'),el('strong',invite.code,'code'),el('p','Expires in five minutes. Pairing replaces the previous phone.'));
});
function pickFiles(directory, accept='') {
  return new Promise(resolve => {
    const input = el('input'); input.type='file'; input.multiple=true;
    if(directory) input.webkitdirectory=true;
    if(accept) input.accept=accept;
    input.onchange=()=>resolve(Array.from(input.files));
    input.oncancel=()=>resolve([]);
    input.click();
  });
}
async function scan(dir,prefix=dir.name,files=[]) {
  for await(const [name,entry] of dir.entries()) {
    if(entry.kind==='directory') await scan(entry,prefix+'/'+name,files);
    else files.push({file:await entry.getFile(),path:prefix+'/'+name});
  }
  return files;
}
function sendFile(batch, entry, progress) {
  return new Promise((resolve,reject)=>{
    const req = new XMLHttpRequest();
    req.open('POST','/api/upload/'+batch);
    req.setRequestHeader('X-SyncSave','1');
    req.setRequestHeader('X-File-Path',encodeURIComponent(entry.path));
    req.upload.onprogress=e=>progress(e.loaded);
    req.onerror=()=>reject(new Error('Connection lost. Select the files again to retry.'));
    req.onload=()=>req.status===201?resolve():reject(new Error('Could not save '+entry.path+' ('+req.status+').'));
    req.send(entry.file);
  });
}
async function upload(kind, entries) {
  if (!entries.length) throw new Error('Choose a folder containing at least one file.');
  if (pending) throw new Error('A transfer is already running.');
  pending=true;
  try {
    const title = kind==='Transfer' ? entries[0].file.name+(entries.length>1?' + '+(entries.length-1):'') : entries[0].path.split('/')[0];
    const batch=await api('batch',{kind,title});
    let sent=0;
    const total=entries.reduce((n,e)=>n+e.file.size,0);
    for(const entry of entries){
      const report=n=>toast('Saving '+entry.file.name+' · '+size(sent+n)+' / '+size(total),true);
      report(0); await sendFile(batch.id,entry,report); sent+=entry.file.size;
    }
    await api('finish/'+batch.id,{count:entries.length});
    toast('Saved '+entries.length+' file'+(entries.length===1?'':'s')+' to your laptop.');
    await refresh(true);
  } finally {pending=false;}
}
async function checkWatch() {
  if(scanning || pending || document.hidden || !online) return;
  scanning=true;
  try {
    for(const watch of watches.values()) {
      if(await watch.dir.queryPermission()!=='granted') continue;
      const entries=await scan(watch.dir);
      const signature=JSON.stringify(entries.map(e=>[e.path,e.file.size,e.file.lastModified]).sort((a,b)=>a[0].localeCompare(b[0])));
      if(signature!==watch.signature && entries.length && watches.has(watch.id)) {
        await upload(watch.kind,entries);
        watch.signature=signature;
        if(watches.has(watch.id)) await saveWatch(watch);
      }
    }
  } finally {scanning=false;}
}
async function choose(kind,folder) {
  const files=await pickFiles(folder);
  if(!files.length) return;
  $('modal').close();
  await upload(kind,uniqueEntries(files));
}
function uniqueEntries(files) {
  const used=new Set();
  return files.map(file=>{
    const original=file.webkitRelativePath || file.name;
    let path=original, n=1;
    while(used.has(path)) path=(++n)+'-'+original;
    used.add(path);
    return {file,path};
  });
}
document.querySelectorAll('[data-pick]').forEach(b=>b.onclick=guard(async()=>{
  if(!online) throw new Error('Connect and pair your device first.');
  if(pending) throw new Error('A transfer is already running.');
  const kind=b.dataset.pick;
  if(kind==='Transfer') return choose(kind,false);
  const help=kind==='WhatsApp'?'Select a shared WhatsApp media or exported-chat folder. Private chat databases are controlled by WhatsApp.':'Select a folder to save a dated copy, including files in subfolders.';
  const controls=[el('p',help),button('Choose folder',()=>choose(kind,true))];
  if(kind==='WhatsApp') controls.push(button('Choose exported files',()=>choose(kind,false)));
  if(window.showDirectoryPicker) controls.push(el('p','Watch folders to save changes every minute while SyncSave is visible.'),button('Watch a folder',async()=>{
    const dir=await window.showDirectoryPicker();
    for(const w of watches.values()) if(await dir.isSameEntry(w.dir)) throw new Error('You are already watching this folder.');
    const w={id:crypto.randomUUID(),dir,kind,signature:''};
    await saveWatch(w); watches.set(w.id,w); $('modal').close(); await checkWatch();
  }));
  for(const w of watches.values()) {
    controls.push(el('p','Watched folder · '+w.dir.name));
    if(await w.dir.queryPermission()!=='granted') controls.push(button('Resume access',async()=>{
      if(await w.dir.requestPermission()!=='granted') throw new Error('Folder access is required to resume.');
      $('modal').close(); await checkWatch();
    }));
    controls.push(button('Stop watching',async()=>{await saveWatch(w,true);watches.delete(w.id);$('modal').close();toast('Folder watch stopped.');}));
  }
  dialog(kind==='WhatsApp'?'Back up WhatsApp files':'Back up a folder',...controls);
}));
setInterval(guard(checkWatch),60000);

const LIMIT = 96*1024*1024;
async function parcelKey(raw=localStorage.getItem('parcelKey')) {
  if(!raw) throw new Error('Pair with the laptop once before using encrypted packages.');
  return crypto.subtle.importKey('raw',Uint8Array.from(atob(raw),c=>c.charCodeAt(0)),'AES-GCM',false,['encrypt','decrypt']);
}
function offer(blob,name,share=false) {
  const actions=$(share?'packageActions':'restoreActions'); actions.replaceChildren();
  if(actions.dataset.url) URL.revokeObjectURL(actions.dataset.url);
  const url=URL.createObjectURL(blob); actions.dataset.url=url;
  actions.append(link('Save '+name,url,name));
  const file=new File([blob],name,{type:'application/octet-stream'});
  if(share && navigator.canShare?.({files:[file]})) actions.append(button('Share to Drive',()=>navigator.share({files:[file]})));
}
async function createPackage(folder) {
  const files=await pickFiles(folder);
  if(!files.length) return;
  const key=await parcelKey();
  if(files.reduce((n,f)=>n+f.size,0)>LIMIT || files.length>1024) throw new Error('Choose at most 96 MiB and 1,024 files per package.');
  toast('Encrypting package…',true);
  const writer=new zip.ZipWriter(new zip.BlobWriter('application/zip'),{useWebWorkers:false,level:0});
  for(const {path,file} of uniqueEntries(files)) await writer.add(path,new zip.BlobReader(file));
  const archive=await writer.close();
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,await archive.arrayBuffer());
  offer(new Blob(['SSP1',iv,encrypted]),'syncsave-'+crypto.randomUUID()+'.ssp',true);
  toast('Package ready. Save it or share it to your Drive.');
}
$('pack').onclick=guard(()=>createPackage(false));
$('packFolder').onclick=guard(()=>createPackage(true));
$('unpack').onclick=guard(async()=>{
  const [file]=await pickFiles(false,'.ssp');
  if(!file) return;
  if(file.size>LIMIT+2*1024*1024) throw new Error('Package exceeds the size limit.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(new TextDecoder().decode(bytes.slice(0,4))!=='SSP1') throw new Error('Choose a SyncSave .ssp package.');
  let plain;
  for(const raw of [localStorage.getItem('parcelKey'),...JSON.parse(localStorage.getItem('previousKeys')||'[]')]) {
    const key=await parcelKey(raw);
    try {
      plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(4,16)},key,bytes.slice(16));
      break;
    } catch(err) {if(err.name!=='OperationError') throw err;}
  }
  if(!plain) throw new Error('This package is damaged or belongs to a different pairing.');
  offer(new Blob([plain],{type:'application/zip'}),'SyncSave-restored.zip');
  toast('Unlocked. Save the ZIP to restore your files.');
});
(async()=>{
  const params=new URLSearchParams(location.hash.slice(1));
  const code=params.get('pair'); if(code) history.replaceState(null,'',location.pathname);
  if(code) await guard(()=>login(code))();
  await refresh();
  await loadWatches();
  if('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(()=>{});
  setInterval(()=>{if(!document.hidden) refresh();},7000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) refresh();});
})();
