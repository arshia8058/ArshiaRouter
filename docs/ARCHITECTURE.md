# معماری ArshiaRouter

این سند حاصل «مرحلهٔ اول: بررسی» و «مرحلهٔ دوم: طراحی معماری» است. هدف آن ثبت یافته‌های بررسی سه مرجع، مقایسهٔ آن‌ها، و معماری نهایی انتخاب‌شده برای ArshiaRouter است.

> هیچ کدی از مراجع کپی نشده است. همهٔ کد ArshiaRouter از ابتدا نوشته شده و فقط از الگوها و ایده‌ها الهام گرفته است. هر سه مرجع مجوز MIT دارند (جزئیات در بخش «مجوزها»).

---

## ۱. بررسی مراجع

### ۱.۱ Amyrax Panel (مرجع Base و ساختار)

- مخزن: `AmyraxVPN-Main/Amyrax-Panel` — مجوز **MIT** — نسخهٔ بررسی‌شده 1.12.1
- ماهیت: پنل مدیریت VPN/کانفیگ. **هیچ‌کدام از قابلیت‌های VPN، پروتکل، سرور، کانفیگ یا اشتراک آن منتقل نشده است.**

یافته‌های ساختاری قابل‌استفاده:

| حوزه | آنچه در Amyrax دیده شد | آنچه در ArshiaRouter برداشته شد |
|---|---|---|
| ساختار پروژه | یک سرور Node.js (Express) با ماژول‌های جدا در `scripts/*.cjs` و فرانت‌اند استاتیک در `assets/` | جداسازی کامل `server/` (بک‌اند)، `web/` (پنل) و `server/src/router` (موتور مسیریابی) با TypeScript |
| اجرا | `npm install` و `node index.js`، خواندن `PORT`/`SERVER_PORT`، بدون نیاز به Docker | ZIP آمادهٔ اجرا مثل Amyrax: `index.js` باندل‌شده + `public/`؛ فقط `node index.js`، خواندن `PORT` (عدد یا سوکت)، بدون Docker |
| داده | پوشهٔ دادهٔ ماندگار قابل‌تنظیم با متغیر محیطی (`AMYRAX_DATA_DIR`) | پوشهٔ `data/` قابل‌تنظیم با `DATA_DIR` (SQLite + فایل کلید رمزنگاری) |
| راه‌اندازی اولیه | ساخت رمز در اولین ورود، `SETUP_KEY` برای امن‌کردن اولین راه‌اندازی، `PANEL_PASSWORD` از محیط | ساخت حساب مدیر در اولین اجرا با «توکن راه‌اندازی» یک‌بارمصرف که در کنسول چاپ می‌شود؛ یا `ADMIN_USERNAME/ADMIN_PASSWORD` از محیط |
| احراز هویت | Session کوکی، hash رمز با scrypt، شمارش تلاش ناموفق، middlewareهای `sessionOnly` و `sameOrigin` برای درخواست‌های تغییردهنده | Session کوکی httpOnly/sameSite=strict، scrypt، قفل brute-force، بررسی Origin و هدر اختصاصی برای درخواست‌های تغییردهنده |
| ارتباط پنل ↔ بک‌اند | API JSON زیر مسیر پنل (`/panel/api/...`)، `fetch` با `credentials: same-origin` و `cache: no-store`، Polling دوره‌ای فقط وقتی صفحه دیده می‌شود | API JSON زیر `/api/admin/*`، کلاینت `fetch` واحد با مدیریت خطا، Polling فقط برای صفحهٔ فعال و تب قابل‌مشاهده |
| Navigation | Sidebar ثابت دسکتاپ + Drawer موبایل با دکمهٔ همبرگری و Scrim + نوار پایین موبایل؛ مسیریابی hash (`#/home`) | همان الگو: Sidebar (سمت راست در RTL)، Drawer و نوار پایین موبایل، مسیریابی hash |
| ساختار صفحه | سرتیتر هر صفحه: eyebrow انگلیسی کوچک + عنوان h1 فارسی + توضیح؛ کارت‌های `panel` با `card-heading` (عنوان + chip) | همان الگوی سرتیتر و کارت |
| Dashboard | کارت‌های خلاصه، نمودار SVG سبک، حلقهٔ منابع، کارت وضعیت سلامت | کارت‌های آماری Router، نمودار SVG بدون کتابخانهٔ سنگین، کارت سلامت Router |
| جداول | نوار ابزار با جست‌وجو + Selectهای فیلتر | نوار ابزار جست‌وجو/فیلتر برای همهٔ جداول |
| Modal | `dialog` برای ساخت/ویرایش، تأیید عملیات خطرناک با متن توضیحی | Modal استاندارد + ConfirmDialog با توضیح پیامد |
| پشتیبان | خروجی JSON، پیش‌نمایش قبل از بازیابی، ادغام بدون بازنویسی خودکار | Backup JSON، پیش‌نمایش، حالت ادغام یا جایگزینی |
| UX | فونت وزیر، تم تیره پیش‌فرض با تم دوم، حفظ نمایش دادهٔ قبلی هنگام اختلال شبکه | فونت وزیرمتن (بستهٔ `@fontsource`)، تم تیره/روشن، حفظ دادهٔ قبلی هنگام خطای شبکه |

نکات منفی که تکرار نشد: فایل یک‌تکهٔ ۶۰۰۰+ خطی `index.js`، رشته‌های بزرگ embed‌شده در کد، و ذخیرهٔ داده در فایل‌های JSON متعدد. ArshiaRouter از ماژول‌های کوچک، TypeScript و SQLite استفاده می‌کند.

### ۱.۲ 9Router (مرجع عملکردی)

- مخزن: `decolua/9router` — مجوز **MIT** — JavaScript، Next.js
- ساختار: `src/` (اپ Next.js و داشبورد) + `open-sse/` (موتور مستقل مسیریابی/ترجمه) + `cli/`
- جریان درخواست: route `/v1/*` → handler چت (combo expansion و حلقهٔ انتخاب اکانت) → `chatCore` (تشخیص فرمت، ترجمه، dispatch به executor، retry) → executorهای هر Provider (`default` برای OpenAI-compatible) → translator → SSE.
- Fallback: «combo» = لیست مرتب مدل‌ها؛ برای هر مدل، اکانت‌ها یکی‌یکی امتحان می‌شوند؛ خطاهای قابل fallback باعث cooldown اکانت و رفتن به اکانت/مدل بعدی می‌شوند.
- ترجمه با فرمت OpenAI به‌عنوان فرمت میانی (pivot).
- پایداری: درایور SQLite با زنجیرهٔ fallback، استخراج IP از سوکت و عدم اعتماد به `X-Forwarded-For` مگر از proxy محلی.
- ایده‌های برداشته‌شده: جداسازی موتور مسیریابی از اپ، Adapter پیش‌فرض OpenAI-compatible، fallback دو‌سطحی (کلید → مدل)، cooldown کلید روی خطاهای rate-limit/auth، فرمت میانی OpenAI.

### ۱.۳ OmniRoute (مرجع عملکردی)

- مخزن: `OmniRoute/OmniRoute` (منتقل‌شده به `cheaper-inference/OmniRoute`) — مجوز **MIT** — TypeScript، Next.js
- ساختار مشابه 9Router (`src/` + `open-sse/`) با سرویس‌های زیاد: `connectionCircuitBreaker`، `routingStrategies` (priority، round-robin، latency-aware، cooldown)، `rateLimitManager`، `providerCooldownTracker`، `upstreamRetryAfter`.
- سیاست Failover: طبقه‌بندی خطا قبل از تصمیم retry؛ timeout/شبکه/429/5xx گذرا هستند؛ quota تمام‌شده (402 یا 429 quota) روی همان Provider retry نمی‌شود ولی به Provider دیگر می‌رود؛ خطاهای auth/invalid request کورکورانه retry نمی‌شوند؛ بعد از اولین بایت stream هیچ failover انجام نمی‌شود؛ مدل با پیشوند `provider/model` به Provider دیگر منتقل نمی‌شود.
- Circuit breaker با حالت‌های `closed / open / half_open` و probe محدود؛ breaker برای هر اکانت جدا (یک اکانت خراب کل Provider را نمی‌بندد) ولی خطای شبکه روی سطح Provider.
- Route preview: پیش‌نمایش قطعی ترتیب کاندیداها بدون ارسال درخواست.
- ایده‌های برداشته‌شده: طبقه‌بندی خطا، breaker به‌ازای هر کلید، احترام به `Retry-After`، route preview، قانون «بدون failover بعد از اولین بایت».

### ۱.۴ مقایسه

| معیار | Amyrax | 9Router | OmniRoute | ArshiaRouter |
|---|---|---|---|---|
| زبان | JS | JS | TS | TS |
| بک‌اند | Express | Next.js | Next.js | Fastify (سبک، سریع) |
| فرانت | Vanilla JS | React/Next | React/Next | React + Vite + Tailwind (بیلد استاتیک) |
| داده | فایل JSON | SQLite | SQLite | SQLite (node:sqlite با WAL، یا sql.js/WASM روی Node 20) |
| تعداد Provider | — | ۴۰+ (OAuth و API) | ۳۰۰+ | OpenAI-compatible + Anthropic + پریست‌ها؛ Adapter قابل‌افزودن |
| Fallback | — | combo + account | combo + provider + breaker | alias chain + model fallback + key fallback + breaker |
| مصرف منابع | کم | متوسط/زیاد (Next) | زیاد | کم (بدون SSR، بدون Next) |
| UI فارسی RTL | ✓ | ✗ (i18n) | ✗ (i18n) | ✓ |

جمع‌بندی: 9Router و OmniRoute بسیار گسترده‌اند (OAuth، صدها Provider، MITM، ابزارهای CLI) ولی سنگین‌اند. ArshiaRouter روی هستهٔ واقعی یک Router (مسیریابی، failover، کلیدها، آمار، امنیت) با مصرف منابع کم تمرکز دارد و ساختار پنل و تجربهٔ کاربری را از Amyrax می‌گیرد.

---

## ۲. معماری انتخاب‌شده

```
Client (OpenAI SDK, ...)            Admin (Browser)
        │  Bearer ar-...                  │ cookie session
        ▼                                 ▼
┌──────────────────── Fastify server ─────────────────────┐
│ gateway/ (/v1/*)          admin/ (/api/*)   static (web)│
│   auth api-key, limits      auth, CRUD, analytics       │
│        │                                                │
│        ▼                                                │
│ router/ (Router Engine) ── resolve → plan → execute     │
│   resolver  strategies  circuit  ratelimit  errors      │
│        │                                                │
│        ▼                                                │
│ adapters/ (openai-compatible, anthropic, …)             │
│        │  undici Agent (keep-alive, SSRF-safe lookup)   │
└────────┼────────────────────────────────────────────────┘
         ▼
   Upstream providers
```

سه لایه کاملاً جدا هستند:

1. **Backend** (`server/src/admin`, `server/src/db`, `server/src/services`): API مدیریت، دیتابیس، امنیت.
2. **Router Engine** (`server/src/router`): مستقل از Fastify؛ ورودی آن یک درخواست نرمال‌شده و خروجی آن یک پاسخ/stream است. با تست واحد بدون سرور HTTP قابل‌آزمایش است.
3. **Frontend** (`web/`): بیلد استاتیک Vite که فقط از طریق API JSON با بک‌اند حرف می‌زند.

### ۲.۱ ساختار پوشه‌ها

```
ArshiaRouter/
├── package.json            اسکریپت‌های build/start/test
├── tsconfig.json           تنظیم TypeScript سرور
├── server/src/
│   ├── index.ts            نقطهٔ ورود: config، db، listen، graceful shutdown
│   ├── app.ts              ساخت اپ Fastify (برای تست هم استفاده می‌شود)
│   ├── config.ts           متغیرهای محیطی
│   ├── db/                 اتصال SQLite، migrations، repositoryها
│   ├── security/           رمزنگاری AES-GCM، hash رمز، SSRF، rate limiter، session
│   ├── adapters/           Adapterهای Provider + رجیستری
│   ├── router/             موتور مسیریابی: resolver، planner، circuit، errors، executor
│   ├── gateway/            Endpointهای /v1
│   ├── admin/              Endpointهای /api (auth و مدیریت)
│   └── services/           logging دسته‌ای، analytics، health checker، backup، settings
├── web/                    پنل React + Tailwind (Vite)
│   └── src/{api,components,pages,lib}
├── tests/{unit,integration,helpers}
└── docs/ARCHITECTURE.md
```

### ۲.۲ طراحی دیتابیس (SQLite، حالت WAL)

| جدول | ستون‌های اصلی | توضیح |
|---|---|---|
| `admins` | id, username, password_hash, created_at | hash با scrypt (N=16384, r=8, p=1) و salt تصادفی |
| `sessions` | id_hash, admin_id, created_at, expires_at, last_seen_at, ip, user_agent | فقط hash توکن ذخیره می‌شود |
| `settings` | key, value(JSON) | تنظیمات Router و عمومی |
| `providers` | id, name (یکتا)، adapter, base_url, enabled, priority, weight, rpm_limit, timeout_ms, headers(JSON رمزنگاری‌شده), options(JSON) | |
| `provider_keys` | id, provider_id, label, key_enc, key_hint, enabled, priority, weight, rpm_limit, last_error, last_error_at, last_used_at, cooldown_until, success_count, failure_count | کلید با AES-256-GCM رمز می‌شود؛ فقط ۴ کاراکتر آخر نمایش داده می‌شود |
| `models` | id, provider_id, upstream_id, display_name, category, enabled, priority, weight, caps(JSON: vision/tools/streaming/json/embeddings/…)، price_input, price_output (دلار به ازای ۱M توکن)، context_length, fallback_model, source(auto/manual) | یکتا روی (provider_id, upstream_id) |
| `aliases` | id, name (یکتا)، targets(JSON آرایهٔ مرتب)، strategy (اختیاری)، enabled, description | مثل `gpt-6 → provider-a/model-x` یا زنجیرهٔ چندمرحله‌ای |
| `api_keys` | id, name, prefix, key_hash (SHA-256)، status, created_at, expires_at, rpm_limit, daily_request_limit, token_limit, allowed_models(JSON)، requests_total, tokens_total, cost_total, last_used_at | کلید فقط هنگام ساخت نمایش داده می‌شود |
| `request_logs` | ts, api_key_id, endpoint, requested_model, resolved_model, provider_id, provider_key_id, status_code, success, stream, prompt_tokens, completion_tokens, latency_ms, ttfb_ms, retries, fallbacks, cost, error, client_ip | فقط متادیتا؛ **محتوای درخواست ذخیره نمی‌شود** |
| `events` | ts, level, category, message, meta(JSON) | لاگ رخدادهای سیستم |

ایندکس روی `request_logs(ts)`، `request_logs(provider_id, ts)`، `request_logs(api_key_id, ts)` و `events(ts)`. نوشتن لاگ‌ها در صف حافظه جمع می‌شود و هر ۱ ثانیه (یا هر ۲۰۰ مورد) در یک تراکنش درج می‌شود. پاک‌سازی خودکار بر اساس «مدت نگهداری لاگ».

### ۲.۳ Provider Adapter

```ts
interface ProviderAdapter {
  id: string; label: string; description: string;
  defaultBaseUrl?: string;
  capabilities: { chat; embeddings; images; speech; transcription; responses; listModels };
  listModels(ctx): Promise<RemoteModel[]>;
  chat(ctx, body, { stream, signal }): Promise<UpstreamResult>;   // پاسخ نرمال‌شده یا stream
  passthrough?(ctx, endpoint, body, signal): Promise<UpstreamResult>; // embeddings, images, audio, responses
}
```

- `openai-compatible`: ارسال مستقیم بدنه، stream بدون بافر (chunkها همان‌طور که می‌رسند به کلاینت نوشته می‌شوند و فقط برای استخراج `usage` اسکن سبک می‌شوند).
- `anthropic`: نمونهٔ Adapter اختصاصی؛ تبدیل `chat.completions` ↔ `messages` شامل tools و تبدیل stream رویدادهای Anthropic به chunkهای OpenAI.
- پریست‌ها (OpenAI، OpenRouter، Groq، DeepSeek، Together، Mistral، Gemini OpenAI-compat، Ollama محلی) فقط Base URL پیش‌فرض‌اند و از Adapter `openai-compatible` استفاده می‌کنند.
- افزودن Adapter جدید: یک فایل در `server/src/adapters/` + یک خط در `BUILTIN_ADAPTERS` در `registry.ts` (یا `registerAdapter()` از هر ماژول). هیچ جای دیگری از هسته تغییر نمی‌کند.

### ۲.۳.۱ Custom Provider (نسخهٔ 1.2)

- **گزینه‌های مشترک هر Provider** (`ProviderOptions` در `types.ts`، ذخیره در ستون `options` به‌صورت JSON — بدون راز): `authStyle` (`bearer|header|query|none`؛ خالی = پیش‌فرض پروتکل)، `authHeaderName`، `authPrefix`، `authQueryParam`، `paths.{chat,models,embeddings}` (نسبی، `{{model}}` جایگزین می‌شود)، `extraBody` (ادغام سطحی، مقدار کلاینت برنده است)، `defaultModel`، و برای پروتکل Custom HTTP شیء `custom`. همهٔ Adapterها از `adapters/common.ts` (`applyAuth`، `buildUrl`، `customHeaders`، `withExtraBody`) استفاده می‌کنند، پس این گزینه‌ها برای OpenAI-compatible و Anthropic هم کار می‌کنند.
- **هدرهای اختصاصی** کاملاً رمزنگاری‌شده در `headers_enc`؛ API مدیریت فقط `{name, value, secret}` برمی‌گرداند و مقادیر شبیه راز (`isSecretHeader`: نام شامل auth/key/token/secret/… یا مقدار شبیه کلید) را ماسک می‌کند. در ویرایش، مقدار خالی یا ماسک‌شده یعنی «بدون تغییر».
- **Adapter `custom-http`** (`adapters/customHttp.ts`): قالب درخواست JSON پارس و پیمایش می‌شود (بدون eval)؛ Placeholder کامل نوع واقعی را قرار می‌دهد و مقدار undefined کلید را حذف می‌کند. پاسخ با `adapters/jsonpath.ts` (توکن‌ساز امن؛ `__proto__`/`constructor`/`prototype` رد می‌شوند؛ فقط کلیدهای own) به `chat.completion` تبدیل می‌شود. Stream به روش SSE یا NDJSON به chunkهای OpenAI تبدیل می‌شود؛ بدون Stream، موتور پاسخ JSON را به SSE تبدیل می‌کند.
- قلاب‌های اختیاری جدید در `ProviderAdapter`: `canListModels(provider)` (اگر false باشد تست اتصال یک chat واقعی به مدل پیش‌فرض می‌فرستد) و `isStreamResponse(ctx, req, contentType)` (برای Stream غیر SSE مثل NDJSON). `parseListModels(json, provider)` تنظیمات Provider را هم می‌گیرد.
- **Resolver**: نام خالی Provider (یا `provider/`) به `provider/defaultModel` تبدیل می‌شود (بعد از Alias/مدل‌های ثبت‌شده).
- **نام Provider**: هر رشتهٔ ۱ تا ۱۲۸ نویسه (از 1.4.0؛ پیش‌تر ۶۴) بدون `/` و نویسهٔ کنترلی؛ یکتایی بدون حساسیت به حروف. هدرهای پاسخ `x-arshiarouter-*` برای نام‌های غیر ASCII percent-encode می‌شوند.
- **SSRF**: Base URL محدودیت دامنه ندارد؛ آدرس‌های خصوصی/loopback/link-local/metadata به‌طور پیش‌فرض هم در اعتبارسنجی ایستا و هم هنگام اتصال (DNS lookup) مسدودند و با تنظیم `allowPrivateProviderUrls` (پنل → تنظیمات) برای میزبان‌های خودمیزبان/LAN باز می‌شوند. مسیرهای سفارشی فقط نسبی‌اند (بدون scheme، `//` یا `..`) تا نتوانند میزبان را عوض کنند.
- **Admin API**: `POST /api/admin/providers/test-draft` (همهٔ گزینه‌ها + `providerId` برای استفادهٔ مجدد از کلید/هدرهای ذخیره‌شده)، `POST /api/admin/providers/:id/test-message` (درخواست واقعی، ثبت در تاریخچهٔ تست مدل)، `GET /api/admin/adapters` (شامل لیست Placeholderها و قالب پیش‌فرض).

### ۲.۴ Router Engine

مراحل هر درخواست:

1. **Resolve**: نام مدل درخواستی →
   - اگر Alias فعال باشد: اهداف مرتب آن (هر هدف `provider/model` یا نام مدل).
   - اگر `provider/model` باشد: فقط همان Provider (به Provider دیگر منتقل نمی‌شود، ولی بین کلیدهای آن failover دارد).
   - در غیر این صورت: همهٔ مدل‌های فعال با همان شناسه در همهٔ Providerها (پشتیبانی از نام یکسان).
   - سپس زنجیرهٔ `fallback_model` هر مدل (با جلوگیری از حلقه و حداکثر عمق).
2. **Plan**: هر «مرحله» (step) لیستی از کاندیدها `(provider, model, key)` است. فیلترها: Provider/مدل/کلید غیرفعال، breaker باز، cooldown ناشی از 429، سقف RPM محلی، عدم تطابق قابلیت (tools، vision، streaming)، مجوز مدل در API Key. مرتب‌سازی بر اساس استراتژی:
   `priority` | `round_robin` | `weighted` | `least_latency` (EWMA) | `cost` (قیمت تخمینی) | `health` (امتیاز ترکیبی نرخ خطا و تأخیر).
3. **Execute**: تلاش کاندیدها به ترتیب. برای هر کاندیدا تا `maxRetriesPerCandidate` تلاش روی خطای گذرا با backoff نمایی + jitter. سقف کل تلاش‌ها `maxAttempts`.

طبقه‌بندی خطا (`router/errors.ts`):

| نوع | نمونه | رفتار |
|---|---|---|
| `transient` | timeout، ECONNRESET، 500/502/503/504/529 | retry روی همان کاندیدا، سپس کاندیدای بعدی؛ ثبت شکست در breaker |
| `rate_limit` | 429 | cooldown کلید (Retry-After یا مقدار پیش‌فرض)، رفتن به کاندیدای بعدی |
| `quota` | 402، 429 با پیام quota/insufficient | cooldown طولانی کلید، رفتن به بعدی |
| `auth` | 401، 403 | کلید علامت خطا می‌خورد و breaker آن باز می‌شود؛ رفتن به کلید بعدی |
| `model_unavailable` | 404 | رفتن به کاندیدای بعدی بدون باز کردن breaker |
| `client` | 400، 413، 422 | بدون retry؛ خطا مستقیم به کلاینت |

Circuit breaker به ازای هر کلید Provider: پس از `failureThreshold` شکست متوالی باز می‌شود، پس از `openDurationMs` به half-open می‌رود و حداکثر `halfOpenMaxProbes` درخواست آزمایشی می‌گیرد؛ موفقیت → بسته، شکست → باز (با دو برابر شدن مدت تا سقف). Health checker دوره‌ای (قابل تنظیم) با فراخوانی `listModels` بازیابی خودکار را سرعت می‌دهد.

قانون Stream: failover فقط تا قبل از ارسال اولین بایت به کلاینت مجاز است. بعد از آن خطا به صورت یک رویداد SSE خطا و پایان stream گزارش می‌شود.

Timeoutها: `connectTimeoutMs`، `requestTimeoutMs` (تا دریافت هدر پاسخ)، `streamIdleTimeoutMs` (فاصلهٔ بین chunkها). قطع اتصال کلاینت باعث abort درخواست upstream می‌شود.

### ۲.۵ API Gateway

- `POST /v1/chat/completions` (stream و غیر stream)
- `POST /v1/completions`، `POST /v1/embeddings`، `POST /v1/responses`، `POST /v1/images/generations`، `POST /v1/audio/speech`، `POST /v1/audio/transcriptions` (multipart، عبور خام) — برای Adapterهایی که پشتیبانی می‌کنند.
- `GET /v1/models`، `GET /v1/models/:id`، `GET /v1/health`
- از 1.4.0 هر Endpoint هم زیر `/v1` و هم در ریشه ثبت می‌شود (`/models`، `/chat/completions` …). `isGatewayUrl` هر دو شکل را Gateway می‌داند تا CORS، خطای OpenAI و 404 استاندارد (به‌جای بازگشت SPA) اعمال شود.
- احراز هویت: `Authorization: Bearer ar-...` یا `x-api-key`.
- خطاها در فرمت استاندارد OpenAI: `{ "error": { "message", "type", "code" } }`.
- هدرهای پاسخ: `x-arshiarouter-provider`، `x-arshiarouter-model`، `x-arshiarouter-attempts`. کلید upstream هرگز در پاسخ یا لاگ نمی‌آید.

### ۲.۶ ساختار پنل

- مسیریابی hash: `#/dashboard`، `#/providers`، `#/models`، `#/router`، `#/keys`، `#/requests`، `#/analytics`، `#/logs`، `#/settings`.
- Layout: Sidebar دسکتاپ (راست)، Topbar با وضعیت اتصال و تغییر تم، Drawer و نوار پایین موبایل.
- کامپوننت‌ها: `Card`، `StatCard`، `Button`، `Modal`، `ConfirmDialog`، `DataTable` (جست‌وجو/فیلتر/صفحه‌بندی)، `Badge`، `Toggle`، `Field`، `Toast`، `AreaChart`/`BarChart` (SVG خالص).
- هر عملیات پنل به یک Endpoint واقعی متصل است؛ UI نمایشی بدون عملکرد وجود ندارد.

### ۲.۷ امنیت

- رمز مدیر: scrypt + salt، مقایسهٔ زمان‌ثابت.
- اولین راه‌اندازی: توکن یک‌بارمصرف در کنسول/فایل `data/setup-token.txt`، یا متغیرهای محیطی.
- Session: توکن ۳۲ بایتی تصادفی، کوکی `httpOnly`، `sameSite=strict`، `secure` روی HTTPS، انقضای قابل‌تنظیم، ذخیرهٔ hash.
- CSRF: درخواست‌های تغییردهندهٔ `/api` باید هدر `x-arshia-csrf: 1` داشته باشند و Origin (در صورت وجود) با Host یکسان باشد.
- Brute force: قفل تصاعدی بر اساس IP و نام کاربری.
- Rate limit: محدودیت عمومی API مدیریت به ازای IP؛ RPM و سقف روزانه/توکن به ازای API Key.
- اعتبارسنجی ورودی با zod؛ همهٔ کوئری‌ها پارامتری (prepared statements در هر دو درایور).
- SSRF: فقط http/https؛ بررسی IP مقصد در زمان اتصال (lookup سفارشی undici، مقاوم در برابر DNS rebinding)؛ دسترسی به آدرس‌های خصوصی/loopback فقط با تنظیم صریح «اجازهٔ آدرس محلی». از 1.4.0: شکل‌های IPv4-mapped / IPv4-compatible / NAT64 پیش از بررسی Decode می‌شوند و link-local و Metadata ابری همیشه (حتی با آن تنظیم) مسدودند (`security/ssrf.ts`).
- جداسازی کلید: تغییر مبدأ Base URL یک Provider دارای راز نیاز به `confirmKeyTransfer` دارد؛ `test-draft` و `detect` راز ذخیره‌شده را فقط برای مبدأ خود Provider استفاده می‌کنند.
- Gateway: بیش از ۶۰ کلید نامعتبر از یک IP در دقیقه ← `429 too_many_auth_failures`.
- رمزنگاری: AES-256-GCM با کلید اصلی از `ARSHIA_SECRET_KEY` یا فایل `data/secret.key` (ساخته‌شده با مجوز 600).
- CORS: پیش‌فرض بسته؛ فقط originهای مجاز در تنظیمات برای `/v1`.
- هدرهای امنیتی: CSP، `X-Content-Type-Options`، `X-Frame-Options: DENY`، `Referrer-Policy`.

### ۲.۸ پایداری

- undici `Agent` با keep-alive و pool مشترک.
- stream بدون بافر و با backpressure.
- Graceful shutdown: توقف پذیرش، انتظار برای درخواست‌های جاری (با سقف زمانی)، flush لاگ‌ها، بستن دیتابیس.
- `process.on('unhandledRejection')` با ثبت رخداد.
- پاک‌سازی دوره‌ای ساختارهای حافظه (پنجره‌های rate limit، sessionهای منقضی).
- Backup/Restore JSON (کلیدهای Provider فقط با passphrase در فایل قرار می‌گیرند و با آن دوباره رمز می‌شوند).

---

## ۳. مجوزها

| پروژه | مجوز | استفاده |
|---|---|---|
| Amyrax Panel | MIT © 2026 AmyraxVPN-Main | فقط الهام ساختاری (layout، navigation، الگوی setup/session). کدی کپی نشده. |
| 9Router | MIT © 2024-2026 decolua and contributors | الهام از جداسازی موتور، fallback کلید/مدل. کدی کپی نشده. |
| OmniRoute | MIT © 2026 Cheaper Inference | الهام از طبقه‌بندی خطا، breaker به ازای کلید، route preview. کدی کپی نشده. |

قدردانی از این پروژه‌ها در `README.md` آمده است.


---

## ۳. بسته‌بندی و انتشار (Release ZIP)

هدف: نصب مثل Amyrax Panel — یک ZIP که روی هاست Node.js (cPanel/DirectAdmin «Setup Node.js App» با Passenger، یا VPS) Extract می‌شود و با `node index.js` بالا می‌آید.

- `npm run package` (`scripts/package.mjs`): پنل را با Vite می‌سازد (`base: './'` تا زیر هر مسیری کار کند)، کل سرور را با esbuild در یک `index.js` (CommonJS، target node20، همهٔ وابستگی‌ها inline) باندل می‌کند، `public/`، `sql-wasm.wasm`، `package.json` بدون dependency، `.env.example`، `README-INSTALL.md` و مجوزها را کنار آن می‌گذارد و `release/ArshiaRouter-v<version>.zip` را می‌سازد. `data/` هرگز در ZIP نیست، پس به‌روزرسانی = Extract روی نسخهٔ قبلی.
- خروجی CommonJS است چون loader پیش‌فرض Passenger فایل startup را با `require()` بار می‌کند.
- `server/src/runtime.ts`: در باندل، پوشهٔ برنامه = پوشهٔ `index.js` (نه cwd)؛ `data/` و `public/` نسبت به آن پیدا می‌شوند. `.env` کنار `index.js` اختیاری خوانده می‌شود (متغیرهای محیطی اولویت دارند).
- **دیتابیس بدون ماژول Native** (`server/src/db/driver.ts`): زیرمجموعهٔ API مورد استفاده از better-sqlite3 (`prepare/run/get/all`، `exec`، `pragma`، `transaction` تو در تو با savepoint) روی دو درایور:
  - `node:sqlite` (Node 22.13+): فایل روی دیسک، WAL؛ هنگام بستن checkpoint و برگشت به journal معمولی تا فایل برای sql.js هم قابل‌خواندن باشد.
  - `sql.js` (WASM، Node 20): دیتابیس در حافظه؛ بعد از هر نوشتن با debounce (۳۰۰ms، حداکثر ۲s) کل فایل به‌صورت اتمیک ذخیره می‌شود (فایل موقت + fsync + rename + fsync پوشه)، و هنگام SIGTERM/SIGINT/exit و uncaughtException هم flush می‌شود. فایل قفل (`arshiarouter.db.lock` با PID) از اجرای هم‌زمان دو پروسه جلوگیری می‌کند.
  - انتخاب: `DB_DRIVER=auto|node|sqljs`. همهٔ تست‌ها روی هر دو درایور اجرا می‌شوند (`npm run test:all`).
- **سازگاری هاست**: `PORT` غیرعددی = مسیر سوکت؛ `BASE_PATH` با `rewriteUrl` در Fastify حذف می‌شود (درخواست‌های بدون پیشوند هم پذیرفته می‌شوند، برای هاست‌هایی که خودشان پیشوند را حذف می‌کنند)، `index.html` با `<meta name="arshia-base">` سرو می‌شود و کلاینت پنل همهٔ فراخوانی‌های API را با آن پیشوند می‌زند؛ مسیر کوکی نشست = `BASE_PATH/`. `TRUST_PROXY` پیش‌فرض `loopback` است.
- **CI** (`.github/workflows/release.yml`): با push تگ `v*` → تست روی Node 20 و 22 (و sql.js اجباری روی 22) → ساخت ZIP → تست دود ZIP واقعی (`scripts/smoke-release.mjs`) روی Node 20/sql.js، 22/node:sqlite و 22/sql.js → ضمیمه به GitHub Release.

---

## ۴. نسخهٔ 1.1 — Combo Models، Model Testing و پنل جدید

- **مهاجرت ۲ دیتابیس** (`db/database.ts`): جدول‌های `combos`، `combo_runs` (تاریخچهٔ اجرای هر Combo با مسیر کامل تلاش‌ها `trail`) و `model_tests` (نتیجهٔ تست‌های واقعی)، ستون‌های `test_status / test_at / test_latency_ms / test_error` روی `models` و `combo_id` روی `request_logs`.
- **Combo در Resolver** (`router/resolver.ts`): نام Combo قبل از Alias بررسی می‌شود؛ هر مدل Combo یک step جدا با `comboIndex` و استراتژی `priority` است و زنجیرهٔ fallback_model مدل‌ها برای Combo اعمال نمی‌شود (ترتیب Combo صریح است).
- **Engine** (`router/engine.ts`): Retry و Timeout اختصاصی Combo، سیاست Failover (`default` / `any` = عبور از خطای 4xx / `none` = فقط step اول)، سقف تلاش برابر تعداد کاندیداها × (Retry+1) تا حداکثر ۱۰۰، ثبت `trail` هر تلاش در `ExecMeta`، هدر `x-arshiarouter-combo`. پیام خطای upstream پیش از ارسال به کلاینت با `redact` پاک می‌شود.
- **Model Testing** (`services/modeltest.ts`): درخواست مستقیم با Adapter و کلید Provider (بدون Planner)، اعتبارسنجی شکل پاسخ (choices / embedding / chunkهای SSE)، `sanitizeError` (حذف خود کلید و هر رشتهٔ شبیه کلید)، اجرای گروهی با هم‌زمانی محدود.
- **نگهداری** (`services/maintenance.ts`): پاک‌سازی ساعتی و بلافاصله پس از تغییر تنظیمات نگهداری برای `request_logs`، `combo_runs`، `model_tests` و `events`.
- **پنل**: صفحات `Combos.tsx` و `ModelTesting.tsx`؛ مسیریابی به تب «Router و Routing» در تنظیمات و تاریخچهٔ درخواست‌ها به صفحهٔ گزارش‌ها منتقل شد (لینک‌های قدیمی `#/router` و `#/requests` همچنان کار می‌کنند). تم تیرهٔ خنثی با رنگ تأکیدی نارنجی و Sidebar گروه‌بندی‌شده با الهام از 9Router — بدون کپی کد.

---

## ۵. نسخهٔ 1.3 — به‌روزرسانی از داخل پنل (Self-update)

### ۵.۱ بررسی به‌روزرسان Amyrax Panel (v1.12.1، MIT)

در `scripts/panel-updates.cjs` بستهٔ ریلیز Amyrax: بررسی `releases/latest` مخزن عمومی (هر ساعت، با کش نتیجه)، تطبیق نام asset و الزام `digest` با SHA-256، باز کردن ZIP با یک پارسر دستی روی `zlib.inflateRawSync` (بررسی CRC و نام‌های ناامن)، کامپایل بدون اجرای `index.js` با `vm.Script` برای کشف فایل خراب، نصب نسخه در یک پوشهٔ جدا داخل پوشهٔ داده (`.amyrax-updates/versions/<id>`) و اجرای `npm ci`، پشتیبان از فایل‌های JSON داده، و یک **راه‌انداز (supervisor)** که `index.js` اصلی را والد نگه می‌دارد و نسخهٔ فعال را به‌عنوان فرزند با کانال IPC اجرا می‌کند: درخواست راه‌اندازی مجدد با کد خروج ۷۵، دورهٔ آزمایشی با پیام `ready` + health check، و بازگشت خودکار به نسخهٔ قبل در صورت شکست.

آنچه برداشته شد (بازنویسی، نه کپی): الگوی ناظر والد/فرزند با کد خروج ۷۵ و پیام ready، دورهٔ آزمایشی و بازگشت خودکار، پارسر ZIP مستقل با بررسی‌های امنیتی، کامپایل آزمایشی bundle. آنچه متفاوت است: ArshiaRouter وابستگی ندارد (`npm ci` لازم نیست)، فایل‌ها **درجا** در پوشهٔ برنامه جایگزین می‌شوند (همان قالب تک‌ZIP و `node index.js`)، مخزن عمومی بدون توکن کار می‌کند و توکن اختیاری (برای فورک خصوصی یا سقف درخواست بیشتر) رمزنگاری‌شده ذخیره می‌شود، بارگذاری دستی ZIP و دکمه/CLI بازگشت وجود دارد. هیچ قابلیت VPN/کانفیگ Amyrax منتقل نشده است.

### ۵.۲ ساختار

```
server/src/index.ts          نقطهٔ ورود: --rollback ← CLI | ناظر | import('./main.js') (سرور، با lazy import تا ناظر سبک بماند)
server/src/main.ts           سرور (قبلاً index.ts)؛ پیام ready به ناظر، خروج 75 برای راه‌اندازی مجدد
server/src/update/
  version.ts                 مقایسهٔ SemVer (با prerelease)
  zip.ts                     خوانندهٔ ZIP خالص (stored/deflate، CRC، محدودیت حجم/تعداد، ضد zip-slip/symlink/ZIP64/رمزدار)
  package.ts                 اعتبارسنجی بستهٔ ArshiaRouter (فایل‌های لازم، نام/نسخهٔ package.json، بنر نسخه در index.js، کامپایل vm، مسیرهای محافظت‌شده، قانون نسخه)
  github.ts                  Releases API با توکن اختیاری؛ دانلود asset از API با Accept: octet-stream و دنبال کردن دستی redirect بدون ارسال توکن به میزبان دیگر؛ بررسی size و digest
  files.ts                   state.json، پشتیبان‌ها (data/backups/update-*)، staging داخل پوشهٔ برنامه، swap با rename، restore
  service.ts                 UpdateService: تنظیمات (توکن رمزنگاری‌شده در settings state)، بررسی دوره‌ای ۶ساعته، کار نصب/بازگشت، onBoot
  supervisor.ts              ناظر و CLI بازگشت (فقط ماژول‌های داخلی Node)
server/src/admin/update.ts   /api/admin/update/{status,config,check,install,upload,rollback,dismiss}
web/src/pages/UpdatePanel.tsx کارت «به‌روزرسانی» در تنظیمات ← سیستم
```

### ۵.۳ جریان نصب

`check` ← `install` (یا `upload` که بلافاصله اعتبارسنجی می‌شود) ← دانلود با نوار پیشرفت ← `readZip` + `validatePackage` ← پشتیبان: `logs.flush()` + `db.backupTo()` (درایور node:sqlite: `VACUUM INTO`؛ sql.js: ذخیرهٔ اتمیک و کپی فایل) + کپی فایل‌های برنامه ← نوشتن در `.arshia-update-staging-*` کنار برنامه ← `swapIntoApp` (فایل‌ها با یک rename؛ پوشه‌ها با کنار گذاشتن قبلی؛ `index.js` آخر؛ در صورت خطا restore از پشتیبان) ← `state.pending` ← خاموشی آرام سرور و خروج با کد 75 (زیر ناظر) یا 0 (بدون ناظر).

ناظر پس از کد 75 `state.pending` را می‌خواند و فرزند جدید را در حالت آزمایشی اجرا می‌کند؛ اگر پیش از پیام `arshia-ready` بسته شود یا در `ARSHIA_UPDATE_TRIAL_MS` (پیش‌فرض ۱۲۰ ثانیه) آماده نشود، فایل‌های پشتیبان را برمی‌گرداند، `lastResult` را با `rolledBack` ثبت و نسخهٔ قبلی را اجرا می‌کند. سرور جدید در `onBoot` نتیجهٔ موفق را ثبت و `pending` را پاک می‌کند. هر خروج دیگر فرزند = خروج ناظر با همان کد (رفتار Restart هاست حفظ می‌شود)؛ قطع IPC (مرگ ناظر) = خاموشی فرزند.

مسیرهای محافظت‌شده: `data` (و پوشهٔ `DATA_DIR` اگر داخل پوشهٔ برنامه باشد)، `.env`، `node_modules`، `.git`، `.arshia-update*`. هیچ تغییر Schema دیتابیس در این نسخه وجود ندارد؛ تنظیمات به‌روزرسان در کلیدهای `state:update.*` جدول `settings` ذخیره می‌شوند (جزو Backup JSON نیستند).

تست‌ها: `tests/unit/update.test.ts`، `tests/integration/update.test.ts`، و `scripts/e2e-update.mjs` (ZIP واقعی + پروسهٔ واقعی + GitHub شبیه‌سازی‌شدهٔ خصوصی؛ در CI ریلیز اجرا می‌شود).

---

## ۶. نسخهٔ 1.4 — Hermes، Gemini بومی، تست کامل Provider

### ۶.۱ سازگاری کلاینت (Hermes Agent)
Hermes ابتدا `{base}/models` را می‌خواند و `/chat/completions` را عیناً به Base URL اضافه می‌کند. Gateway حالا همهٔ مسیرها را در ریشه هم سرو می‌کند (`gateway/routes.ts`، `app.ts`). شناسهٔ مدل بدون تغییر به upstream می‌رسد (شامل `/` و `:`). tool_calls و نتیجهٔ ابزار در هر سه Adapter (OpenAI عبوری، Anthropic ترجمه‌ای، Gemini ترجمه‌ای) و در Combo با Fallback پشتیبانی می‌شوند. تست: `tests/integration/clientCompat.test.ts`؛ اجرای واقعی Hermes در گزارش ممیزی.

### ۶.۲ Adapter `gemini` (`adapters/gemini.ts`)
- مسیرها: `models.list` (فقط مدل‌های دارای `generateContent`؛ Embedding جدا)، `models/{m}:generateContent`، `:streamGenerateContent?alt=sse`، `:batchEmbedContents`.
- تبدیل: `messages` ← `contents` + `systemInstruction`؛ تصویر ← `inlineData`؛ `tools` ← `functionDeclarations` با پاک‌سازی JSON Schema (`$ref`، آرایهٔ type، `additionalProperties` …)؛ `tool_choice` ← `functionCallingConfig`؛ پیام‌های `tool` ← `functionResponse`؛ `thoughtSignature` با LRU محدود و `extra_content.google.thought_signature` رفت‌وبرگشت می‌شود.
- احراز هویت: `x-goog-api-key` (یا `?key=`). خطای `400 API_KEY_INVALID` در `router/errors.ts` = `auth`.
- با API واقعی گوگل تست نشده؛ با `scripts/mock-llm.mjs` (شبیه‌ساز OpenAI/Anthropic/Gemini) و تست‌های خودکار بررسی شده است.

### ۶.۳ تست کامل و دسته‌بندی خطا
- `POST /api/admin/providers/:id/diagnose` (`checks`: connection، chat، stream، tools): درخواست‌های واقعی، زمان هر مرحله، وضعیت HTTP، متن خطای upstream (پاک‌شده)، دسته و راهنمای فارسی. خلاصه در `state provider-test:<id>` ذخیره و به‌صورت `lastTest` در فهرست Providerها برمی‌گردد. اجرای هم‌زمان برای یک Provider ← 409.
- `diagnoseFailure()` در `router/errors.ts`: `auth`، `model_not_found`، `base_url`، `protocol_mismatch`، `dns`، `connection_refused`، `timeout`، `tls`، `ssrf_blocked`، `rate_limit`، `quota`، `provider_down`، `bad_request`، `unsupported`، `unknown`. Probe فهرست مدل، پاسخ HTML و JSON غیرفهرستی را خطا گزارش می‌کند.
- `POST /api/admin/providers/detect`: برای هر پروتکل یک GET واقعی فهرست مدل با احراز هویت بومی همان پروتکل، روی آدرس واردشده و با `/v1` یا `/v1beta`؛ تطبیق فقط بر اساس شکل پاسخ.

### ۶.۴ پنل موبایل
`Modal` (`web/src/components/ui.tsx`): `onClose` از طریق ref (Effect باز شدن فقط یک بار در هر باز شدن اجرا می‌شود؛ پیش‌تر Poll دوره‌ای صفحه با onClose جدید Effect را دوباره اجرا و فوکوس را به دکمهٔ بستن منتقل می‌کرد ← بسته شدن کیبورد)، عدم دزدیدن فوکوسی که داخل دیالوگ است، فوکوس روی خود دیالوگ در دستگاه‌های لمسی، اندازه بر اساس `visualViewport`، بدنهٔ اسکرول‌شونده و Footer چسبان با Safe-area؛ `interactive-widget=resizes-content` در `web/index.html`. تست: `tests/ui/mobile_forms.py` (Playwright، شبیه‌سازی لمسی و باز شدن کیبورد).

## ۷. نسخهٔ 1.5 — سازگاری جهانی Provider (Hermes در دنیای واقعی)

- **مسیریابی مدل ناشناخته** (`router/resolver.ts` مرحلهٔ ۶): شناسهٔ ثبت‌نشده با مدل مجازی (`virtual`) به همهٔ Providerهای فعال (مرتب بر اساس priority) یا یک Provider مشخص می‌رود؛ نام Combo/Alias غیرفعال رزرو است. `router/errors.ts` پاسخ 400/422/403 با مضمون «مدل ناموجود» را `model_unavailable` (قابل Failover، بدون اثر روی Circuit) طبقه‌بندی می‌کند.
- **سیاست پارامتر** (`adapters/common.ts` → `applyParamPolicy`): پس از ادغام `extraBody`، فیلدهای OpenRouter برای میزبان‌های دیگر، `dropParams`، پارامترهای آموخته‌شده و `paramOverrides` اعمال می‌شوند. `rejectedParams` نام فیلدهای ردشده را از پیام خطا (OpenAI «Unrecognized request argument»، Pydantic `loc`، «Unknown parameter» و …) استخراج می‌کند؛ فیلدهای محافظت‌شده (`model`، `messages`، `tools`، `stream`، …) هرگز حذف نمی‌شوند.
- **یادگیری در موتور** (`router/engine.ts`): خطای 400/422 با فیلد ردشده ← حذف و تلاش مجدد روی همان کاندید (حداکثر ۲ بار، خارج از شمارش Retry)، ذخیره در `paramMemory` (کلید providerId:model، TTL شش ساعت، حداکثر ۱۰۰۰). Retry اختصاصی Provider (`options.retry`) جایگزین مقدار سراسری می‌شود مگر Combo مقدار خودش را داشته باشد.
- **کاتالوگ** (`gateway/routes.ts` → `modelMeta`، `db/store.ts` → `providerSlug`): متادیتای OpenRouter-style فقط برای مقادیر معلوم؛ شناسهٔ slug برای نام‌های دارای فاصله/غیر ASCII و نگاشت آن در `providerByName` (نام واقعی اولویت دارد).
- **کشف** (`adapters/openai.ts` → `parseModelList`): پارسر واحد برای همهٔ شکل‌های رایج و متادیتای قابلیت.
- محدودیت‌های فعلی: Endpoint ورودی `/v1/messages` (Anthropic) و Adapter بالادستی Responses API پیاده نشده‌اند (Responses فقط عبوری با مسیر قابل تنظیم)؛ نرمال‌سازی Stream (مثلاً `index` گمشده در tool_calls) انجام نمی‌شود.

