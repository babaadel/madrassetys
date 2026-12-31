// Service worker (v3 / Firebase): يفتح التطبيق دون إنترنت. لا يعترض أي طلب إلى Firebase أبداً.
const V='school-app-v3-142';
// مكتبات Firebase والخطوط في مخزن مستقل يبقى بين التحديثات (كانت تُحذف مع كل إصدار فتُحمَّل من جديد وتبطئ أول دخول)
const X='school-app-ext-v1';
// وثائق المعلم (صفحات مصوَّرة كبيرة): تُحمَّل مرة واحدة وتبقى بين التحديثات ولا تُجلب من جديد
const D='school-app-docs-v1';
// صور تُشارَك إلى التطبيق من تطبيق آخر (واتساب مثلًا): تُحفظ هنا مؤقتًا إلى أن تفتحها الصفحة ثم تُمسح
const SH='school-app-share-v1',SHS='school-app-share-sheet-v1';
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
  e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==V&&k!==X&&k!==D&&k!==SH).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
// استلام الصور المشاركة (Web Share Target): نقرأ الملفات من الطلب ونخزّنها ثم نحوّل المتصفح إلى التطبيق
async function shareIn(req){
  const to=n=>new URL('./index.html?shared='+n,self.registration.scope).href;
  try{
    const fd=await req.formData();
    const sh=fd.getAll('sheets').filter(f=>f&&typeof f==='object'&&f.size>0&&/\.(xlsx|csv|tsv|txt)$/i.test(f.name||'')||(f&&typeof f==='object'&&f.size>0&&/spreadsheetml|csv|text\/plain|ms-excel/i.test(f.type||'')));
    if(sh.length){   // ملف جدول مشارك (Excel/CSV): يُحفظ في مخزن مستقل ثم تفتحه الصفحة
      const cs=await caches.open(SHS);
      for(const k of await cs.keys())await cs.delete(k);
      const f0=sh[0];
      await cs.put(new URL('/share-sheet/0',self.location.origin).href,new Response(f0,{headers:{'content-type':f0.type||'application/octet-stream','x-name':encodeURIComponent(f0.name||'table.xlsx'),'x-t':String(Date.now())}}));
      return Response.redirect(new URL('./index.html?shared=1&k=sheet',self.registration.scope).href,303);
    }
    const fs=fd.getAll('photos').filter(f=>f&&typeof f==='object'&&f.size>0&&/^image\//.test(f.type||'image/jpeg')).slice(0,4);
    const c=await caches.open(SH);
    for(const k of await c.keys())await c.delete(k);
    let n=0;
    for(const f of fs){
      await c.put(new URL('/share-tmp/'+n,self.location.origin).href,new Response(f,{headers:{'content-type':f.type||'image/jpeg','x-name':encodeURIComponent(f.name||('photo'+n+'.jpg')),'x-t':String(Date.now())}}));
      n++;
    }
    return Response.redirect(to(n),303);
  }catch(err){return Response.redirect(to(0),303);}
}
self.addEventListener('fetch',e=>{
  const req=e.request;
  if(req.method==='POST'){
    const pu=new URL(req.url);
    if(pu.origin===self.location.origin&&/\/share-target\/?$/.test(pu.pathname))e.respondWith(shareIn(req));
    return;
  }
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
