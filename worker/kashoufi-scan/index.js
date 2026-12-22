// Cloudflare Worker «kashoufi-scan»: وسيط بين صفحة تصوير الكشوف (رابط ?scanToken=) وGemini API.
// - يتحقق من الرابط بقراءة grade_links/{token} من Firestore (القواعد لا تسمح بقراءته إلا إن كان فعّالًا ولم تنتهِ مدته).
// - لا يثق بأي قائمة تلاميذ أو مواد من المتصفح: يأخذها من وثيقة الرابط نفسها (stu, subs).
// - يُرسل الصور إلى Gemini ويُرجع الدرجات JSON منظّمة بعد تدقيقها (مطابقة المواد، حدود الدرجات، تكرار التلاميذ).
// المتغيرات (Settings ← Variables and Secrets):
//   GEMINI_API_KEY      (Secret)  مفتاح Gemini API
//   FIREBASE_PROJECT_ID           madressetys
//   ALLOWED_ORIGIN                https://madrassetys.pages.dev   (يمكن عدة أصول مفصولة بفاصلة)
//   GEMINI_MODEL        (اختياري) افتراضيًا gemini-3.6-flash
//   MAX_SCANS           (اختياري) أقصى عدد عمليات قراءة لكل رابط (افتراضيًا 20) ويحتاج ربط KV باسم SCAN_KV
//   THINK_LEVEL         (اختياري) مستوى «تفكير» النموذج: low (الافتراضي، الأسرع) أو medium أو high، أو default لترك إعداد النموذج الأصلي (أبطأ)
const DEFAULT_MODEL = 'gemini-3.6-flash';
const FALLBACK_MODEL = 'gemini-3.8-flash';
const MAX_IMAGES = 4, MAX_B64 = 3_500_000, MAX_TOTAL_B64 = 9_000_000;
// العميل ينتظر 120 ثانية ثم يقطع، لذا نتوقف قبل ذلك برسالة واضحة بدل أن ينقطع الاتصال بلا تفسير
const BUDGET_MS = 100000, ATTEMPT_MS = 55000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const norm = s => String(s == null ? '' : s)
  .replace(/[ً-ٰٟـ]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
  .replace(/\s+/g, ' ').trim();

// تحويل قيم Firestore REST ذات الأنواع إلى كائنات عادية
function fv(v) {
  if (v == null) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fv);
  if ('mapValue' in v) { const o = {}, f = v.mapValue.fields || {}; for (const k in f) o[k] = fv(f[k]); return o; }
  return null;
}

function corsHeaders(req, env) {
  const origin = req.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGIN || 'https://madrassetys.pages.dev').split(',').map(s => s.trim()).filter(Boolean);
  const h = { 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };
  if (origin && allowed.includes(origin)) h['Access-Control-Allow-Origin'] = origin;
  return { h, ok: !origin || allowed.includes(origin) };
}
const json = (obj, status, cors) => new Response(JSON.stringify(obj), { status: status || 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, cors) });
const fail = (status, error, cors) => json({ ok: false, error }, status, cors);

function buildRosterPrompt(link) {
  const stu = link.stu.length ? link.stu.map(s => `${s.id} | ${s.c || '-'} | ${s.n}`).join('\n') : '(none: no registered students yet)';
  return `You are reading photographed pages of ONE school class LIST (students' names, usually with a call number next to each name; handwritten and/or printed, Arabic, Mauritania). Scores are NOT needed.

REGISTERED STUDENTS (id | call number | full name):
${stu}

Rules:
1. Return one row per student name that is physically written in the image, in the order they appear.
2. readName = the full name exactly as written (do not shorten or "correct" it). callNo = the number printed/written next to that row if any, otherwise null.
3. studentId = the id of the registered student ONLY if you are confident it is the same person (tolerate spelling variants, hamza / ta marbuta / ya differences, word order). Otherwise null. Never match by elimination.
4. Set unsure true when the name is hard to read (smudged, crossed out, cut off, two plausible readings).
5. NEVER invent rows or names. Do not repeat the same line twice.
6. The photo may be rotated (sideways or upside down). Mentally rotate it so the Arabic text reads horizontally from right to left BEFORE reading anything.
7. Column headings and labels are NEVER names: for example الاسم, الاسم واللقب, الجنس, ذكر, أنثى, رقم, المجموع. Ignore scribbles and crossed-out lines.
8. Return JSON only, following the schema. "scores" must be an empty array in every row.`;
}

function buildPrompt(link) {
  if (!link.subs.length) return buildRosterPrompt(link);
  const stu = link.stu.length ? link.stu.map(s => `${s.id} | ${s.c || '-'} | ${s.n}`).join('\n')
    : '(none: this class has no registered students yet. Return EVERY row with studentId null, readName = the name exactly as written, and callNo = the row number if printed.)';
  const subs = link.subs.map(s => `${s.n} | ${s.m}`).join('\n');
  return `You are reading photographed pages of ONE school results sheet (handwritten and/or printed, Arabic, Mauritania) for one class and one exam.

REGISTERED STUDENTS (id | call number | full name):
${stu}

APPROVED SUBJECTS (exact name | maximum score):
${subs}

Rules:
1. Every row of the sheet is a student. Match each row to exactly ONE registered student using the name (tolerate spelling variants, hamza / ta marbuta / ya differences, word order, missing or extra name parts) and the call number. Never invent students and never use the same student twice. If you cannot match a row with reasonable confidence, set studentId to null and write what you read in readName.
2. Map every score column to the right approved subject by the MEANING of its heading, even if the order, wording or abbreviations differ from the approved list (for example "عربية" = اللغة العربية, "فرنسية" = اللغة الفرنسية, "إسلامية" or "تربية دينية" = التربية الإسلامية, "رياضيات" or "حساب" = الرياضيات). Ignore every column that is not an approved subject (total, average, rank, remarks, signature, attendance, etc.). In the output use the subject names EXACTLY as written in the approved list.
3. Read digits carefully: Arabic-Indic digits (٠-٩), Western digits and handwritten digits. A decimal separator may be "," or ".". Output plain numbers.
4. A score can never exceed the maximum of its subject. If what you read exceeds the maximum, return value null and unsure true. Do not guess.
5. An empty cell, a dash, or a cell that is clearly not filled: value null, unsure false. A cell that is hard to read (smudged, crossed out, two plausible readings, cut off): give your best reading in value and set unsure true; if nothing is readable: value null, unsure true.
6. Set the row's unsure to true when you are not confident that the row belongs to the student you chose.
7. If the sheet has a printed or written total per student, use it only as a sanity check: when the sum of your readings disagrees with it, set unsure true on the cells you are least sure about.
8. Return JSON only, following the schema. Include a score entry for EVERY approved subject in every row.
9. NEVER invent rows or names. Return a row only for a line that is physically visible in the image. A registered student who does not appear on the sheet gets NO row, and never match a row to a registered student by elimination or because the name "looks like it should be there". If a name on the sheet is unreadable, put your best partial reading in readName and set unsure true. Do not repeat the same line twice.
10. The photo may be rotated (sideways or upside down). Mentally rotate it so the Arabic text reads horizontally from right to left BEFORE reading anything.
11. Words that are column headings or labels are NEVER student names or rows: for example الاسم, الاسم واللقب, الجنس, ذكر, أنثى, رقم, المجموع, المعدل, الترتيب, النتيجة, and the subject names. Ignore a gender column. Ignore scribbles and crossed-out lines.
12. If the sheet is not a neat table (free-form handwriting), return only what is clearly written: one row per student name that is visibly written together with its own scores.`;
}

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    rows: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          studentId: { type: 'STRING', nullable: true },
          readName: { type: 'STRING' },
          callNo: { type: 'STRING', nullable: true },
          unsure: { type: 'BOOLEAN' },
          scores: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: { subject: { type: 'STRING' }, value: { type: 'NUMBER', nullable: true }, unsure: { type: 'BOOLEAN' } },
              required: ['subject', 'value', 'unsure']
            }
          }
        },
        required: ['studentId', 'readName', 'unsure', 'scores']
      }
    },
    notes: { type: 'STRING' }
  },
  required: ['rows']
};

// level: مستوى التفكير (low/medium/high) أو null لعدم إرسال thinkingConfig. قراءة الأرقام لا تحتاج تفكيرًا عميقًا، وتقليله يختصر معظم زمن الانتظار.
async function callGemini(env, model, parts, level, ms) {
  const gc = { responseMimeType: 'application/json', responseSchema: SCHEMA, maxOutputTokens: 16384 };
  if (level) gc.thinkingConfig = { thinkingLevel: level };
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: gc })
    });
  } finally { clearTimeout(to); }
}

// يدقّق مخرجات النموذج ويطابقها مع قائمة الرابط
function normalize(link, data) {
  const subIdx = new Map(link.subs.map(s => [norm(s.n), s]));
  const byId = new Map(link.stu.map(s => [String(s.id), s]));
  const used = new Set(), rows = [], unmatched = [];
  (data.rows || []).forEach(r => {
    const scores = {};
    (r.scores || []).forEach(c => {
      const sub = subIdx.get(norm(c.subject)); if (!sub) return;
      let v = (typeof c.value === 'number' && isFinite(c.value)) ? c.value : null, u = !!c.unsure;
      if (v !== null && (v < 0 || v > sub.m)) { v = null; u = true; }
      if (v !== null) v = Math.round(v * 100) / 100;
      scores[sub.n] = { v, u };
    });
    let st = r.studentId != null ? byId.get(String(r.studentId)) : null, how = 'id';
    if (!st && r.callNo) { const c = link.stu.filter(x => String(x.c) === String(r.callNo)); if (c.length === 1) { st = c[0]; how = 'call'; } }
    if (!st && r.readName) { const c = link.stu.filter(x => norm(x.n) === norm(r.readName)); if (c.length === 1) { st = c[0]; how = 'name'; } }
    if (!st && !String(r.readName || '').trim()) return;   // صف بلا اسم مقروء: يُهمل
    if (!st) { unmatched.push({ name: String(r.readName || ''), c: String(r.callNo || ''), scores }); return; }
    if (used.has(st.id)) { unmatched.push({ name: String(r.readName || st.n) + ' (مكرَّر)', c: '', scores }); return; }
    used.add(st.id);
    rows.push({ id: st.id, u: !!r.unsure || how !== 'id', scores });
  });
  return { rows, unmatched, notes: String(data.notes || '') };
}

export default {
  async fetch(req, env) {
    const { h: cors, ok: originOk } = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    if (req.method !== 'POST' || url.pathname !== '/scan') return fail(404, 'غير موجود', cors);
    if (!originOk) return fail(403, 'مصدر غير مسموح', cors);
    if (!env.GEMINI_API_KEY || !env.FIREBASE_PROJECT_ID) return fail(500, 'الخدمة غير مهيأة بعد (مفتاح Gemini أو معرّف Firebase ناقص)', cors);

    let body;
    try { body = await req.json(); } catch (e) { return fail(400, 'طلب غير صالح', cors); }
    const token = body && body.token, imgs = body && body.images;
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{24,64}$/.test(token)) return fail(400, 'رمز الرابط غير صالح', cors);
    if (!Array.isArray(imgs) || !imgs.length || imgs.length > MAX_IMAGES) return fail(400, 'أرسل من 1 إلى ' + MAX_IMAGES + ' صور', cors);
    let total = 0;
    for (const i of imgs) {
      if (!i || typeof i.data !== 'string' || !/^image\/(jpeg|png|webp)$/.test(i.mime || '') || i.data.length > MAX_B64) return fail(400, 'صورة غير صالحة أو كبيرة جدًا', cors);
      total += i.data.length;
    }
    if (total > MAX_TOTAL_B64) return fail(400, 'حجم الصور كبير جدًا، قلّل عددها', cors);

    // 1) التحقق من الرابط: القواعد تمنع قراءته إن كان ملغى أو منتهيًا
    let link;
    try {
      const fr = await fetch(`https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/grade_links/${token}`);
      if (fr.status === 403 || fr.status === 404) return fail(403, 'هذا الرابط غير صالح أو انتهت مدته أو أُلغي', cors);
      if (!fr.ok) return fail(502, 'تعذّر التحقق من الرابط، أعد المحاولة', cors);
      const d = await fr.json();
      link = fv({ mapValue: { fields: d.fields || {} } });
    } catch (e) { return fail(502, 'تعذّر التحقق من الرابط، أعد المحاولة', cors); }
    if (!link || !Array.isArray(link.stu) || !Array.isArray(link.subs)) return fail(400, 'بيانات الرابط ناقصة، اطلب من المسؤول تحديث قائمة الرابط', cors);

    // 2) حدّ عدد القراءات لكل رابط (اختياري، يحتاج ربط KV باسم SCAN_KV) حمايةً لمفتاح Gemini
    if (env.SCAN_KV) {
      const key = 'n:' + token, n = Number(await env.SCAN_KV.get(key)) || 0, max = Number(env.MAX_SCANS) || 20;
      if (n >= max) return fail(429, 'بلغ هذا الرابط الحد الأقصى لعمليات القراءة (' + max + ')', cors);
      await env.SCAN_KV.put(key, String(n + 1), { expirationTtl: 60 * 60 * 24 * 30 });
    }

    // 3) Gemini
    const parts = [{ text: buildPrompt(link) }];
    imgs.forEach(i => parts.push({ inline_data: { mime_type: i.mime, data: i.data } }));
    // عند الازدحام (503/429) أو غياب النموذج (404) نبدّل بين النموذجين بدل الإصرار على واحد
    const primary = env.GEMINI_MODEL || DEFAULT_MODEL;
    const models = [primary, primary === FALLBACK_MODEL ? DEFAULT_MODEL : FALLBACK_MODEL];
    const lv = String(env.THINK_LEVEL || 'low').toLowerCase();
    let level = ['low', 'medium', 'high', 'minimal'].includes(lv) ? lv : (lv === 'default' ? null : 'low');
    const budget = Number(env.BUDGET_MS) || BUDGET_MS, perTry = Number(env.ATTEMPT_MS) || ATTEMPT_MS;
    const t0 = Date.now();
    let gr = null, lastErr = null;
    for (let k = 0; k < 5; k++) {
      const left = budget - (Date.now() - t0);
      if (k > 0 && left < Math.min(10000, perTry / 2)) break;
      try {
        gr = await callGemini(env, models[k % 2], parts, level, Math.max(1000, Math.min(perTry, left)));
        lastErr = null;
      } catch (e) {   // انتهت مهلة المحاولة أو انقطع الاتصال: نجرّب النموذج الآخر
        gr = null; lastErr = e; continue;
      }
      if (gr.status === 400 && level) {   // نموذج لا يقبل مستوى التفكير المطلوب: نعيد بدونه ولا نكرر الخطأ
        let t = ''; try { t = await gr.clone().text(); } catch (e) {}
        if (/thinking/i.test(t)) { level = null; k--; continue; }
      }
      if (![404, 429, 500, 503, 504].includes(gr.status)) break;
      if (Date.now() - t0 + 2000 < budget) await sleep(k === 0 ? 700 : 1500);
    }
    if (!gr) {
      if (lastErr && lastErr.name === 'AbortError') return fail(504, 'استغرقت خدمة الذكاء الاصطناعي وقتًا طويلًا ولم تردّ (ليس عندك خطأ). انتظر دقيقة ثم أعد المحاولة، أو أدخل الدرجات يدويًا', cors);
      return fail(502, 'تعذّر الاتصال بخدمة الذكاء الاصطناعي', cors);
    }
    if (gr.status === 429) return fail(429, 'الخدمة مشغولة أو بلغت حدّها المجاني، أعد المحاولة بعد دقيقة', cors);
    if (gr.status === 503 || gr.status === 500 || gr.status === 504) return fail(503, 'خدمة Gemini مزدحمة الآن (ليس عندك خطأ). انتظر دقيقة ثم اضغط «استخراج الدرجات من جديد»، أو أدخل الدرجات يدويًا', cors);
    if (!gr.ok) {
      // نُظهر رسالة جوجل نفسها (لا تحتوي أسرارًا) لتسهيل التشخيص، مع تلميح بالعربية لأشهر الأسباب
      let gm = '';
      try { const ej = await gr.json(); gm = String((ej && ej.error && ej.error.message) || ''); } catch (e) {}
      let hint = '';
      if (/API key|API_KEY|credentials|permission/i.test(gm)) hint = 'تحقق من مفتاح GEMINI_API_KEY في إعدادات الـWorker. ';
      else if (/location/i.test(gm)) hint = 'خدمة Gemini المجانية غير متاحة من موقع الخادم الحالي. ';
      else if (/not found|not supported|unsupported/i.test(gm)) hint = 'تحقق من اسم النموذج GEMINI_MODEL. ';
      return fail(502, 'خطأ من Gemini (' + gr.status + '): ' + hint + gm.slice(0, 220), cors);
    }
    let data;
    try {
      const g = await gr.json(), cand = g.candidates && g.candidates[0];
      if (!cand || !cand.content) return fail(502, 'لم تُرجع الخدمة نتيجة (قد تكون الصورة مرفوضة). جرّب صورة أوضح', cors);
      if (cand.finishReason === 'MAX_TOKENS') return fail(502, 'الكشف كبير جدًا لقراءة واحدة، صوّره على صفحات أصغر', cors);
      data = JSON.parse((cand.content.parts || []).map(p => p.text || '').join(''));
      if (!data || !Array.isArray(data.rows)) throw new Error('shape');
    } catch (e) { return fail(502, 'تعذّر فهم نتيجة الذكاء الاصطناعي، أعد المحاولة', cors); }

    return json(Object.assign({ ok: true }, normalize(link, data)), 200, cors);
  }
};
