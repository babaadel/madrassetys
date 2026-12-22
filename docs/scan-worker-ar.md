# تفعيل «روابط تصوير الكشوف» — خطوات لمرة واحدة

الميزة تحتاج ثلاثة أشياء خارج الكود: **قواعد Firestore**، **مفتاح Gemini**، **Worker** وسيط. بدونها يعمل الرابط لكن زر الاستخراج يقول «الخدمة غير مفعّلة».

## 1) نشر قواعد Firestore
1. افتح Firebase Console ← مشروع `madressetys` ← Firestore Database ← **Rules**.
2. انسخ كامل محتوى ملف `firestore.rules` من المستودع والصقه مكان القديم ← **Publish**.

## 2) مفتاح Gemini
1. افتح https://aistudio.google.com/apikey ← **Create API key** (يمكن إنشاؤه في مشروع جديد).
2. انسخ المفتاح (لا تضعه في أي ملف في المستودع).
> تنبيه: الطبقة المجانية قد تسمح لجوجل باستخدام المحتوى (صور الكشوف وأسماء التلاميذ) لتحسين منتجاتها. للخصوصية الأقوى فعّل الفوترة على مشروع المفتاح (تُحسب بالاستعمال وهي رخيصة جدًا لهذا الغرض).

## 3) نشر الـWorker (اسمه `kashoufi-scan`، منفصل تمامًا عن `madrassety-api`)
**من لوحة Cloudflare (الأسهل من الهاتف أو الحاسوب):**
1. Workers & Pages ← **Create** ← Worker ← الاسم `kashoufi-scan` ← Deploy.
2. **Edit code** ← امسح الكود الافتراضي والصق محتوى `worker/kashoufi-scan/index.js` ← Deploy.
3. Settings ← **Variables and Secrets** ← أضف:
   - `GEMINI_API_KEY` (نوع **Secret**) = المفتاح.
   - `FIREBASE_PROJECT_ID` = `madressetys`
   - `ALLOWED_ORIGIN` = `https://madrassetys.pages.dev`
   - (اختياري) `GEMINI_MODEL` = اسم النموذج (الافتراضي `gemini-3.6-flash`؛ جرّب `gemini-3.8-flash` إن أردت قراءة أدق للخط اليدوي)، و`MAX_SCANS` = أقصى قراءات لكل رابط (افتراضي 20)، و`THINK_LEVEL` = مستوى تفكير النموذج: `low` (الافتراضي، الأسرع) أو `medium` أو `high`، أو `default` لترك إعداد النموذج الأصلي (أبطأ). يتوقف الـWorker بعد نحو 100 ثانية برسالة واضحة بدل أن ينقطع الاتصال.
4. (اختياري، يحمي مفتاحك من الإفراط) Storage & Databases ← KV ← أنشئ Namespace، ثم في الـWorker: Settings ← Bindings ← Add ← KV namespace باسم `SCAN_KV`.
5. انسخ رابط الـWorker (مثل `https://kashoufi-scan.xxx.workers.dev`).

**أو بسطر الأوامر:** `cd worker/kashoufi-scan && npx wrangler deploy && npx wrangler secret put GEMINI_API_KEY`.

## 4) ربط الموقع بالـWorker
في ملف `config.js` ضع الرابط في `scanWorker: 'https://kashoufi-scan.xxx.workers.dev'` (بدون `/` في آخره) ثم ارفع التعديل.

## 5) تجربة
في صفحة الدرجات (وضع المدير) اضغط **📷 رابط تصوير** ← ولّد رابطًا ← افتحه في متصفح آخر ← صوّر كشفًا ← راجع ← أرسل. يجب أن يصلك إشعار «وصلت N درجة» وتظهر الدرجات.

## ملاحظات
- كل رابط مرتبط بعميل وقسم وامتحان، ويحمل نسخة من قائمة التلاميذ والمواد وقت إنشائه. إن أضفت تلاميذ أو غيّرت مواد فاضغط «🔄 تحديث القائمة» على الرابط.
- الدرجات المرسلة **تكتب فوق** الموجودة في الخانات المقروءة فقط؛ الخانات الفارغة في الكشف لا تمسح شيئًا.
- قواعد Firestore لا تقدر على فحص مدى كل مادة؛ الفحص يتم في صفحة العميل وفي المنصة.
