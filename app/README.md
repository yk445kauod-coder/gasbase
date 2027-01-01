# gasBase

قاعدة بيانات + تخزين + مصادقة + استضافة، كلها على Google Drive، بتكلفة صفرية.
مبنية لتكون **Agent First**: الوكيل الذكي يبني التطبيق بالكامل عبر MCP.

## المعمارية

```
Google Drive
└── gasBase/
    ├── projects.json            فهرس المشاريع ومفاتيحها
    └── p_<id>/
        ├── db/_schema.json      الجداول والسياسات
        ├── db/t_<table>.json    الصفوف
        ├── auth/users.json      مستخدمو المشروع
        ├── files/               التخزين
        ├── sites/default/       صفحات HTML المنشورة
        └── events.json          سجل التغييرات (realtime)
```

الواجهة: React 18 + Tailwind (CDN) داخل Apps Script Web App.
الخادم: `Code.gs` (راوتر) + `Db/Auth/Storage/Projects/Sites/Agents`.

## البدء

1. افتح رابط التطبيق → فوّض الحساب → أنشئ كلمة مرور المالك.
2. أنشئ مشروعًا → ستحصل على `anon` و`service` keys.
3. أنشئ جدولًا أو اربط وكيلك.

## Agent First

### خادم MCP

```bash
node /path/to/gasbase-mcp/index.js
# أو
npx -y gasbase-mcp
```

متغيرات البيئة:

| المتغير | القيمة |
|---|---|
| `GASBASE_URL` | رابط `/exec` |
| `GASBASE_PROJECT` | معرّف المشروع |
| `GASBASE_KEY` | المفتاح `service` |

إعداد Claude/Cursor:

```json
{ "mcpServers": { "gasbase": {
  "command": "npx", "args": ["-y", "gasbase-mcp"],
  "env": { "GASBASE_URL": "...", "GASBASE_PROJECT": "...", "GASBASE_KEY": "..." }
} } }
```

### الأدوات (14)

`mb_list_projects` · `mb_create_project` · `mb_list_tables` · `mb_create_table` ·
`mb_query_rows` · `mb_insert_rows` · `mb_update_row` · `mb_delete_row` ·
`mb_upload_file` · `mb_list_files` · `mb_create_user` · `mb_publish_site` ·
`mb_list_sites` · `mb_api_reference`

## API

كل طلب: `{ action, project, key, ... }` → `{ ok, data | error }`.

```bash
# قراءة
curl "$EXEC?project=$PID&table=posts&key=$ANON&limit=5"

# كتابة
curl -X POST "$EXEC" -H 'Content-Type: application/json' \
  -d "{\"action\":\"rowInsert\",\"project\":\"$PID\",\"key\":\"$SERVICE\",\"table\":\"posts\",\"rows\":[{\"title\":\"Hi\"}]}"
```

فلاتر: `$gt $gte $lt $lte $ne $contains $in $exists $or $and`.


## الميزات (v6)

| الميزة | الوصف |
|---|---|
| جداول وصفوف | أنواع: text/number/boolean/timestamp/json + تحقق عند الكتابة |
| فلاتر | `$gt $gte $lt $lte $ne $contains $in $exists $or $and` |
| **علاقات** | `expand: {"author":"users"}` يضيف `author_obj` للصف دون استعلام ثانٍ من العميل |
| مصادقة | بريد/كلمة مرور لكل مشروع + توكنات موقّعة 7 أيام |
| تخزين | رفع حتى 25MB + روابط عامة |
| **استضافة** | نشر HTML من Drive على `?site=<pid>&path=` |
| **نسخ احتياطي** | `projectExport` / `projectImport` (JSON كامل، استيراد idempotent) |
| **فحص صحة** | `?action=health` يمرّ على المسار كاملًا (30 فحصًا/ساعة) |
| Realtime | `?action=changes&since=N` |

## ملاحظة أداء

Drive يكلّف ~2–4 ثوانٍ لكل عملية كتابة. تحسينات v7:

| التغيير | الأثر |
|---|---|
| CacheService لمعرّفات المجلدات/الملفات ومحتوى JSON | القراءة المتكررة ~0.1s بدل ~2s |
| إنشاء المجلدات عند الحاجة بدل إنشاء المشروع | إنشاء مشروع 7.5s → 2.8s |
| ملف الصفوف يُنشأ عند أول إدخال | إنشاء جدول 7s → 5.3s |
| سجل التغييرات يُكتب فقط أثناء polling حي | إدخال 7s → 5.6s |
| قياس لكل خطوة عبر `?action=health` | 30s → 17.7s للمسار البارد الكامل |

التحسين التالي: تخزين الجدول في ملف واحد (schema+rows) وتجميع الكتابات،
أو التحويل إلى Google Sheets للمشاريع الكبيرة.

## الاستضافة والنطاق

- **Hosting**: `?site=<projectId>&path=index.html` يخدم HTML من Drive (بلا تكلفة).
- **النطاق المخصص**: CNAME إلى Cloudflare Worker (خطة مجانية) يمرّر الطلبات إلى الـ `/exec`.
- **النشر**: كل حفظ = نسخة جديدة تلقائيًا؛ لا حاجة لـ CI.

**مشروع جديد من الصفر** (بدل تحديث مشروع موجود):

```bash
python3 app/new_app.py --title "gasBase egytronic" --dry-run   # يعرض الخطة
python3 app/new_app.py --title "gasBase egytronic"            # ينشئ وينشر
python3 app/new_app.py --title "gasBase egytronic" --adopt    # ويخلّي deploy.py يحدّثه بعد كده
```

بيعمل: `POST /projects` → `PUT /content` → `POST /versions` → `POST /deployments`،
وبيطبع رابط `/exec`. نفس `app/.secrets` اللي `deploy.py` بيقرأها، والتوكن لازم
يكون فيه `script.projects` و`script.deployments`.

## الحدود

- 6 دقائق لكل تنفيذ، ~18MB للجدول الواحد، حصة Drive اليومية.
- البيانات الكبيرة: استخدم Sheets أو قسّم الجداول.

## الترخيص

MIT

## SaaS (الطبقة التجارية)

- **لوحة المنصّة**: يدخل المؤسس بكلمة مروره ويرى المطوّرين، الخطط، MRR/ARR، الحصص، وسجل الأحداث.
- **دخول المطوّر**: تبويب «مطوّر» في شاشة الدخول (بريد + كلمة مرور). كل مطوّر معزول تمامًا عن مشاريع غيره.
- **الحصص**: `free / starter / pro / scale` — تُفرض عند إنشاء المشروع.
- **الحافة**: Cloudflare Worker في `../gasbase-edge` يوجّه `https://<edge-host>/<slug>` إلى نشر المشروع.
- التفاصيل وقائمة الإطلاق: [`docs/SAAS.md`](docs/SAAS.md).
