// Service worker (v3 / Firebase): يفتح التطبيق دون إنترنت. لا يعترض أي طلب إلى Firebase أبداً.
const V='school-app-v3-56';
// مكتبات Firebase والخطوط في مخزن مستقل يبقى بين التحديثات (كانت تُحذف مع كل إصدار فتُحمَّل من جديد وتبطئ أول دخول)
const X='school-app-ext-v1';
// وثائق المعلم (صفحات مصوَّرة كبيرة): تُحمَّل مرة واحدة وتبقى بين التحديثات ولا تُجلب من جديد
const D='school-app-docs-v1';
const CORE=['./','index.html','config.js','logo.png','manifest.json','icon-192.png','icon-512.png','icon-maskable-512.png'];
const CACHE_HOSTS=['www.gstatic.com','fonts.googleapis.com','fonts.gstatic.com','cdnjs.cloudflare.com'];
const FIXED_HOSTS=['www.gstatic.com','fonts.gstatic.com'];   // ملفات بنسخ محدّدة لا تتغير: تُقدَّم من المخزن دون إعادة جلب
// مكتبتا PDF المحلية تُخزَّن مسبقاً مرة واحدة في المخزن الدائم فيعمل زر PDF دون إنترنت من أول مرة
const LIBS=['lib/pdf/html2canvas.min.js','lib/pdf/jspdf.umd.min.js'];
const PRE_LIBS=()=>caches.open(D).then(c=>Promise.all(LIBS.map(u=>c.match(u).then(h=>h||c.add(u)).catch(()=>{}))));
self.addEventListener('install',e=>{
  e.waitUntil(Promise.all([PRE_LIBS(),caches.open(V).then(c=>Promise.all(CORE.map(u=>c.add(u).catch(()=>{})))).then(()=>self.skipWaiting())]));
});
self.addEventListener('activate',e=>{
  e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==V&&k!==X&&k!==D).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',e=>{
  const req=e.request;
  if(req.method!=='GET')return;
  const u=new URL(req.url);
  const same=u.origin===self.location.origin;
  if(same&&u.pathname.indexOf('/docs/')>=0){
    if(req.headers.get('range'))return;   // طلبات الأجزاء (PDF) مباشرة من الشبكة
    e.respondWith(caches.open(D).then(async c=>{
      const hit=await c.match(req,{ignoreSearch:true});
      if(hit)return hit;
      try{const r=await fetch(req);if(r&&r.status===200)c.put(req,r.clone()).catch(()=>{});return r;}catch(_){return Response.error();}
    }));
    return;
  }
  if(same&&(u.pathname.indexOf('/lib/pdfjs/')>=0||u.pathname.indexOf('/lib/pdf/')>=0)){   // قارئ PDF المحلي: ملفات ثابتة كبيرة تُحمَّل مرة واحدة وتبقى بين التحديثات
    e.respondWith(caches.open(D).then(async c=>{
      const hit=await c.match(req,{ignoreSearch:true});
      if(hit)return hit;
      try{const r=await fetch(req);if(r&&r.status===200)c.put(req,r.clone()).catch(()=>{});return r;}catch(_){return Response.error();}
    }));
    return;
  }
  if(!same&&!CACHE_HOSTS.includes(u.hostname))return;   // Firebase (googleapis.com) وغيره: مباشرة من الشبكة
  e.respondWith(caches.open(same?V:X).then(async c=>{
    const key=req.mode==='navigate'?'index.html':req;
    const hit=await c.match(key,{ignoreSearch:true});
    if(hit&&!same&&FIXED_HOSTS.includes(u.hostname))return hit;
    const net=fetch(req).then(r=>{if(r&&(r.ok||r.type==='opaque'))c.put(key,r.clone());return r;}).catch(()=>null);
    if(hit){e.waitUntil(net);return hit;}
    const r=await net;
    return r||(req.mode==='navigate'?c.match('index.html'):Response.error());
  }));
});
