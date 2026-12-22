const CACHE='syncsave-shell-v1';
const shell=['/','/app.js','/style.css','/manifest.webmanifest','/vendor/qr.js','/vendor/zip.js','/icon.png','/icon-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(shell)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('syncsave-shell-') && k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  const url=new URL(e.request.url);
  if(e.request.method!=='GET'||url.origin!==self.location.origin||!shell.includes(url.pathname)) return;
  e.respondWith(caches.match(url.pathname).then(hit=>hit||fetch(e.request)));
});