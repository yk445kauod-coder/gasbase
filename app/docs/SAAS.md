# melonBase SaaS — التشغيل التجاري

## العناوين

| الغرض | العنوان |
|---|---|
| التطبيق (الواجهة) | https://melonbase.pages.dev |
| واجهة API | `POST https://melonbase.pages.dev/api` |
| الحافة للمشاريع | https://melonbase.yk445kauod.workers.dev/&lt;slug&gt; |
| موقع مشروع | https://melonbase.pages.dev/s/&lt;slug&gt; |

الواجهة **ملف ثابت** يُخدَم من Cloudflare Pages، والبيانات تصل إلى Apps Script عبر
`/api` (Worker يعيد توجيه الطلب إلى `doPost`). لا يوجد iframe من Apps Script،
ولذلك لا تنهار الصفحة عند أخطاء الإطار.

## الطبقات

| الطبقة | الملف | الدور |
|---|---|---|
| لوحة المؤسس | `Platform.gs` + صفحة «المنصّة» | إدارة المطوّرين، الخطط، الحصص، الإيقاف، سجل الأحداث |
| الهوية | `devLogin` / `devMe` | كل مطوّر يدخل ببريده؛ التوكن يحمل `role: dev` وينتهي بعد 7 أيام |
| العزل | `requireProject_` + `CURRENT_CTX` | مطوّر لا يرى أو يلمس إلا مشاريعه (`owner`) |
| الحصص | `devQuota_` | عدد المشاريع محدود بالخطة قبل الإنشاء |
| الحافة | `melonbase-edge/worker.js` | توجيه النطاقات إلى نشر المشروع عبر Cloudflare |

## الخطط

| الخطة | السعر | مشاريع | صفوف | تخزين | نطاقات |
|---|---|---|---|---|---|
| Free | $0 | 1 | 5,000 | 50MB | 0 |
| Starter | $9 | 3 | 50,000 | 500MB | 1 |
| Pro | $29 | 10 | 250,000 | 2GB | 3 |
| Scale | $99 | 50 | 1,000,000 | 10GB | 10 |

الإيراد الشهري (MRR) يُحسب من الخطط النشطة فقط ويظهر في اللوحة.

## تهيئة الحافة (مرة واحدة)

صفحة «المنصّة» ← بطاقة «حافة Cloudflare» ← أدخل:

- `Account ID`
- `API Token` (يُخزَّن في Script Properties على الخادم، لا في المتصفح ولا في Drive)
- `KV Namespace`
- `Edge Host`

ثم «حفظ». يتحوّل مؤشر الحافة إلى «متصل».

## نشر مطوّر على الحافة

زر «نشر» بجانب المطوّر يكتب في Cloudflare KV:

- `slug:<slug>` → رابط `/exec` الخاص بالمنصّة
- `<domain>` → نفس الرابط عند ربط نطاق مخصّص

العنوان يصبح `https://<edge-host>/<slug>`.

## نطاق مخصّص

1. أضف النطاق إلى Cloudflare (Zone).
2. أضف سجل `CNAME` يشير إلى `<edge-host>` (أو `AAAA 100::` مع تفعيل الوكيل).
3. اضبط مسار Worker `*.<domain>/*` على `melonbase`.
4. أدخل النطاق في حقل `domain` للمطوّر ثم اضغط «نشر».

## قائمة الإطلاق

- [x] عزل المستأجرين واختبار التصاريح
- [x] حصص الخطط قبل الإنشاء
- [x] سجل أحداث للمؤسس (آخر 200 حدث)
- [x] حافة Cloudflare + KV
- [x] صفحة خطأ معزولة لكل شاشة (لا يسقط الموقع بسبب صفحة)
- [ ] تفعيل Stripe / بوابة دفع (الـ webhook يحدّث `plan` عبر `developerUpdate`)
- [ ] بريد ترحيب عند إنشاء المطوّر
- [ ] صفحة فواتير للمطوّر (`devMe` جاهز للعرض)
- [ ] مراقبة: تنبيه عند تجاوز الحصة

## بوابة الدفع (مخطط)

`POST /exec` مع `action=developerUpdate` ومفتاح مؤسس داخلي من خدمة الدفع
→ تغيير `plan` أو `status` تلقائيًا. أضف تحقق توقيع المزوّد قبل التنفيذ.

## لماذا لا يوجد دخول بجوجل

Apps Script ينفّذ السكربت باسم **مالك النشر**، لذلك `Session.getActiveUser().getEmail()`
يرجع فارغًا للزوّار. إظهار زر Google في هذه الحالة يعطي زرًا لا يعمل، فتم إخفاؤه
تلقائيًا (`authInfo.google = false`).

لتفعيله فعليًا: أنشئ OAuth Web Client في Google Cloud، ثم تحقّق من ID Token
على الخادم عبر `https://oauth2.googleapis.com/tokeninfo?id_token=...`.
البديل غير المنصوح به: تحويل النشر إلى `executeAs: USER_ACCESSING` — عندها
يصبح تخزين كل مستخدم في Drive الخاص به، لا في Drive المنصّة.

## المسارات

| المسار | المحتوى |
|---|---|
| `/` | صفحة الهبوط (تسويق + أسعار + Agent-First) |
| `/app` | لوحة التحكم — دخول المطوّر وإنشاء حساب |
| `/sudo` | نفس اللوحة + تبويب **المؤسس** (مخفي عن العامة) |
| `/api` | جسر JSON إلى Apps Script |
| `/s/<slug>` | موقع مشروع منشور |

دخول المؤسس **غير مكشوف**: التبويب لا يظهر إلا عندما يحتوي المسار أو الهاش على
`sudo` (`/sudo`، `#sudo`، `?sudo=1`). في وضع الإعداد الأول (`setup`) يظهر دائمًا
لأنه الطريقة الوحيدة لإنشاء كلمة مرور المالك.

## الخطط

| الخطة | شهري | سنوي | مشاريع | صفوف | تخزين | نطاقات |
|---|---|---|---|---|---|---|
| Free | 0 | 0 | 1 | 5K | 50MB | — |
| Starter | 9 | 86 | 3 | 50K | 500MB | 1 |
| Pro | 29 | 278 | 10 | 250K | 2GB | 3 |
| Scale | 99 | 950 | 50 | 1M | 10GB | 10 |

`PLANS` في `Platform.gs` هو المصدر الوحيد، ويُقرأ عبر `action=plans` (عام بلا توكن).

## بناء الواجهة الثابتة

```bash
cd /workspace/tools/melonbase-pages
python3 build.py            # app/index.html من Ui.html + App.html، و index.html من landing.html
npx wrangler pages deploy . --project-name=melonbase --branch=main
```

## تسجيل الدخول الاجتماعي (Google + GitHub)

الوحدات: `OAuth.gs` · الإعدادات محفوظة في `platform.json → oauth` (لا تحتاج إعادة نشر).

### المسارات
| المسار | الغرض |
|---|---|
| `POST /api {action:"oauthProviders"}` | عام: أي المزوّدين مفعّل + `googleClientId` |
| `POST /api {action:"googleSignIn", idToken}` | يتحقق من رمز Google (tokeninfo) ثم ينشئ/يفتح الجلسة |
| `POST /api {action:"githubStart"}` | يعيد رابط تفويض GitHub مع `state` موقّع (10 دقائق) |
| `POST /api {action:"githubCallback", code, state}` | يبادل الرمز ويقرأ البريد ثم جلسة |
| `POST /api {action:"oauthConfig"}` | للمؤسس فقط: قراءة/حفظ الإعدادات |

### الإعداد (دقيقتان)
1. **Google** — Google Cloud → Credentials → OAuth client ID → **Web application**
   - Authorized JavaScript origins: `https://melonbase.pages.dev`
   - انسخ الـ Client ID.
2. **GitHub** — Settings → Developer settings → OAuth Apps → New
   - Homepage: `https://melonbase.pages.dev`
   - Callback URL: `https://melonbase.pages.dev/app`
   - انسخ Client ID وClient Secret.
3. افتح `/sudo` → سجّل دخول المؤسس → **تسجيل الدخول الاجتماعي** → الصق القيم → حفظ.
   الأزرار تظهر فورًا في `/app` دون إعادة نشر.

### الأمان
- `state` موقّع بـ HMAC ومحدود الصلاحية → لا CSRF.
- يُتحقق من `aud` و`email_verified` و`exp` في رمز Google.
- GitHub: البريد يُؤخذ من `/user/emails` ويُشترط `verified`.
- حساب OAuth بلا كلمة مرور (`pw: null`) — الدخول بالبريد وكلمة المرور يرفضه.
