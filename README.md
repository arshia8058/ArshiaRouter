<div dir="rtl">

# ArshiaRouter

**ArshiaRouter** یک AI API Router مستقل و خودمیزبان (Self-hosted) با Node.js است. همهٔ درخواست‌های هوش مصنوعی را از یک API واحد و **سازگار با OpenAI** دریافت می‌کند و بر اساس سیاست‌های قابل تنظیم، آن‌ها را به Provider و کلید مناسب هدایت می‌کند؛ با Failover خودکار، Retry هوشمند، Circuit Breaker، محدودیت نرخ، آمار کامل و یک پنل مدیریت فارسی، راست‌به‌چپ و موبایل‌پسند.

- قابلیت‌ها با الهام از [9Router](https://github.com/decolua/9router) و [OmniRoute](https://github.com/OmniRoute/OmniRoute)
- ساختار پنل و تجربهٔ کاربری با الهام از [Amyrax Panel](https://amyraxvpn-main.github.io/Amyrax-Panel/)
- همهٔ کدها از ابتدا نوشته شده‌اند. جزئیات بررسی و معماری: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)

---

## فهرست

- [قابلیت‌ها](#قابلیتها)
- [پیش‌نیازها](#پیشنیازها)
- [نصب](#نصب)
- [راه‌اندازی اولیه](#راهاندازی-اولیه)
- [افزودن Provider](#افزودن-provider)
- [افزودن مدل و Alias](#افزودن-مدل-و-alias)
- [ساخت API Key](#ساخت-api-key)
- [نحوهٔ استفاده از API](#نحوهٔ-استفاده-از-api)
- [مسیریابی و Failover](#مسیریابی-و-failover)
- [تنظیمات](#تنظیمات)
- [Backup و Restore](#backup-و-restore)
- [امنیت](#امنیت)
- [عیب‌یابی](#عیبیابی)
- [توسعه و تست](#توسعه-و-تست)
- [مجوز و قدردانی](#مجوز-و-قدردانی)

---

## قابلیت‌ها

**API Gateway سازگار با OpenAI**
- `POST /v1/chat/completions` با **Streaming واقعی (SSE)** بدون بافر؛ chunkها به محض رسیدن ارسال می‌شوند
- `POST /v1/completions`، `/v1/embeddings`، `/v1/responses`، `/v1/images/generations`، `/v1/audio/speech`، `/v1/audio/transcriptions`، `/v1/audio/translations` (برای Adapterهایی که پشتیبانی می‌کنند)
- `GET /v1/models`، `GET /v1/models/{id}`، `GET /v1/health`
- خطاها در فرمت استاندارد OpenAI؛ کلید اصلی Provider هرگز به کلاینت نمی‌رسد

**Providerها (معماری Adapter)**
- Adapter عمومی **OpenAI Compatible** (OpenAI، OpenRouter، Groq، DeepSeek، Together، Mistral، xAI، Gemini (OpenAI-compat)، Ollama، LM Studio، vLLM و …)
- Adapter اختصاصی **Anthropic** با تبدیل کامل پیام‌ها، Tools، تصویر و Streaming به فرمت OpenAI
- چند کلید برای هر Provider، اولویت، وزن، سقف درخواست در دقیقه، Timeout اختصاصی، هدرهای سفارشی
- تست اتصال (حتی پیش از ذخیره)، دریافت خودکار مدل‌ها، نمایش وضعیت و خطاهای اخیر

**مدل‌ها**
- دریافت خودکار و افزودن دستی، ویرایش، حذف، عملیات گروهی
- نام یکسان در چند Provider (Router بینشان انتخاب می‌کند)، نام نمایشی دوم
- دسته‌بندی، اولویت، وزن، قیمت ورودی/خروجی، طول Context، قابلیت‌ها (Streaming، Tools، Vision، JSON، Reasoning)
- مدل جایگزین (Fallback Model) و **Alias** مثل `gpt-6 → provider-a/model-x` با زنجیرهٔ چندمرحله‌ای
- تست مدل از داخل پنل

**موتور مسیریابی**
- استراتژی‌ها: اولویت، Round Robin، وزنی، کمترین تأخیر، کمترین هزینه، بر اساس سلامت
- Failover بین کلیدها، Providerها و مدل‌های جایگزین
- طبقه‌بندی خطا (موقت / Rate limit / اتمام اعتبار / احراز هویت / مدل ناموجود / خطای درخواست)
- Retry هوشمند با backoff نمایی و jitter، Circuit Breaker به ازای هر کلید (closed / open / half-open)
- احترام به `Retry-After`، استراحت خودکار کلیدها، پایش سلامت دوره‌ای و بازیابی خودکار
- Timeout اتصال، پاسخ و سکوت Stream؛ لغو درخواست upstream هنگام قطع کلاینت
- **پیش‌نمایش مسیر** بدون ارسال درخواست

**کلیدهای API کاربران**
- نام، وضعیت، تاریخ ساخت/انقضا، سقف درخواست در دقیقه و روز، سقف مصرف توکن، مدل‌های مجاز (با الگوی `*` و `provider/*`)
- لغو، فعال‌سازی دوباره، ساخت مجدد، صفر کردن مصرف
- ذخیرهٔ hash شده؛ کلید فقط یک‌بار هنگام ساخت نمایش داده می‌شود

**پنل مدیریت**
- فارسی، RTL، تم تیره و روشن، موبایل و دسکتاپ
- صفحات: داشبورد، Providerها، مدل‌ها، مسیریابی، کلیدهای API، درخواست‌ها، آمار، گزارش‌ها، تنظیمات
- نمودارهای سبک SVG، جداول قابل فیلتر و جست‌وجو، Modalهای استاندارد

**آمار و Logging** — زمان، مدل درخواستی و نهایی، Provider و کلید، توکن ورودی/خروجی، زمان پاسخ و اولین بایت، وضعیت، Retry، Fallback، کلید API، خطا و هزینهٔ تخمینی. **محتوای پیام‌ها ذخیره نمی‌شود.**

**پایداری** — مصرف حافظهٔ کم، Connection Pool با keep-alive، نوشتن دسته‌ای لاگ‌ها، Graceful Shutdown، پاک‌سازی خودکار داده‌های قدیمی، Backup/Restore.

---

## پیش‌نیازها

- **Node.js 20 یا جدیدتر** (`node -v`)
- npm
- حدود ۲۰۰ مگابایت فضای دیسک برای وابستگی‌ها؛ در حالت عادی حدود ۵۰ تا ۱۰۰ مگابایت RAM
- Docker لازم نیست

> `better-sqlite3` برای اغلب سیستم‌ها (Linux/macOS/Windows، x64 و arm64) نسخهٔ از پیش ساخته‌شده دارد. اگر نصب آن خطا داد، ابزار build لازم است: در Debian/Ubuntu `sudo apt install build-essential python3`.

---

## نصب

```bash
git clone https://github.com/arshia8058/ArshiaRouter.git
cd ArshiaRouter
npm install
npm run build
npm start
```

پورت پیش‌فرض `3000` است. برای تغییر:

```bash
PORT=8080 npm start
```

پنل: `http://SERVER_IP:PORT/` — API: `http://SERVER_IP:PORT/v1`

### اجرای دائمی روی VPS

نمونهٔ سرویس systemd (`/etc/systemd/system/arshiarouter.service`):

```ini
[Unit]
Description=ArshiaRouter
After=network.target

[Service]
WorkingDirectory=/opt/ArshiaRouter
ExecStart=/usr/bin/node dist/server/index.js
Environment=PORT=3000
Environment=DATA_DIR=/opt/ArshiaRouter/data
Restart=always
User=arshia

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now arshiarouter
```

یا با pm2: `pm2 start dist/server/index.js --name arshiarouter`.

برای HTTPS، ArshiaRouter را پشت Nginx/Caddy قرار دهید و `TRUST_PROXY=true` را تنظیم کنید. در Nginx برای Streaming، `proxy_buffering off;` را فعال کنید (Router هدر `X-Accel-Buffering: no` را هم می‌فرستد).

### متغیرهای محیطی

| متغیر | پیش‌فرض | توضیح |
|---|---|---|
| `PORT` (یا `SERVER_PORT`) | `3000` | پورت HTTP |
| `HOST` | `0.0.0.0` | آدرس گوش دادن |
| `DATA_DIR` | `./data` | پوشهٔ ماندگار (دیتابیس SQLite، کلید رمزنگاری، توکن راه‌اندازی) |
| `ARSHIA_SECRET_KEY` | — | کلید اصلی رمزنگاری (حداقل ۳۲ نویسه). اگر تعیین نشود، فایل `data/secret.key` ساخته می‌شود |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | — | ساخت خودکار حساب مدیر در اولین اجرا (بدون نیاز به توکن) |
| `TRUST_PROXY` | `false` | اعتماد به هدرهای `X-Forwarded-*` (فقط پشت reverse proxy خودتان) |
| `WEB_DIR` | `./dist/web` | مسیر فایل‌های بیلدشدهٔ پنل |

یک نمونه در [`.env.example`](.env.example) هست. برنامه فایل `.env` را خودکار نمی‌خواند؛ متغیرها را در محیط سرویس تنظیم کنید.

---

## راه‌اندازی اولیه

در اولین اجرا، اگر حساب مدیری وجود نداشته باشد، یک **توکن راه‌اندازی یک‌بارمصرف** در کنسول چاپ و در `data/setup-token.txt` ذخیره می‌شود:

```
================ ArshiaRouter first-run setup ================
 No admin account exists yet. Open the panel and use this setup token:
   xxxxxxxxxxxxxxxxxxxxxxxx
```

پنل را باز کنید، توکن، نام کاربری و رمز عبور (حداقل ۱۰ نویسه، ترکیبی از حداقل دو نوع نویسه) را وارد کنید. پس از ساخت حساب، توکن حذف می‌شود. این کار مانع می‌شود کسی که زودتر از شما به پنل برسد، حساب مدیر را تصاحب کند.

> مهم: از پوشهٔ `data/` (به‌خصوص `secret.key`) نسخهٔ پشتیبان نگه دارید. بدون این فایل، کلیدهای Provider ذخیره‌شده قابل رمزگشایی نیستند.

---

## افزودن Provider

1. پنل → **Providerها** → **افزودن Provider**
2. یک **الگوی آماده** انتخاب کنید (OpenAI، Anthropic، OpenRouter، Groq، DeepSeek، Ollama و …) یا «سفارشی».
3. **نام اختصاصی** را وارد کنید (حروف انگلیسی، عدد و `. _ -`؛ مثلاً `openai`). این نام در نام مدل‌ها استفاده می‌شود: `openai/gpt-4o-mini`.
4. **Base URL** را بررسی کنید (معمولاً به `/v1` ختم می‌شود) و **API Key** را وارد کنید.
5. **تست اتصال** را بزنید، سپس **افزودن**.
6. روی کارت Provider دکمهٔ **دریافت مدل‌ها** را بزنید.

- برای چند کلید روی یک Provider از «افزودن کلید» استفاده کنید؛ Router بینشان Failover و پخش بار انجام می‌دهد.
- برای Ollama/LM Studio روی همان سرور، ابتدا در **تنظیمات** گزینهٔ «اجازهٔ آدرس‌های محلی/خصوصی» را روشن کنید. Ollama بدون کلید کار می‌کند.
- برای OpenRouter می‌توانید هدرهای `HTTP-Referer` و `X-Title` را در «هدرهای اختصاصی» اضافه کنید.

### افزودن Adapter جدید (توسعه‌دهندگان)

برای سرویسی که با OpenAI سازگار نیست، یک فایل در `server/src/adapters/` بسازید که رابط `ProviderAdapter` (`server/src/adapters/types.ts`) را پیاده‌سازی کند (ساخت درخواست، تبدیل پاسخ، مترجم Stream، دریافت مدل‌ها) و آن را در `server/src/adapters/registry.ts` ثبت کنید. `anthropic.ts` یک نمونهٔ کامل است.

---

## افزودن مدل و Alias

**مدل‌ها** (پنل → مدل‌ها):
- مدل‌های دریافت‌شده با برچسب «خودکار» و مدل‌های دستی با «دستی» مشخص می‌شوند.
- هر مدل با سه نام قابل استفاده است: `provider/model-id` (فقط همان Provider)، `model-id` (همهٔ Providerهایی که این مدل را دارند) و نام نمایشی (در صورت تعیین).
- قابلیت‌ها سه حالت دارند: نامشخص / دارد / ندارد. اگر «ندارد» باشد، درخواست‌هایی که به آن قابلیت نیاز دارند (مثلاً Tools) به این مدل نمی‌روند.
- قیمت (دلار به ازای یک میلیون توکن) فقط برای محاسبهٔ هزینهٔ تخمینی و استراتژی «کمترین هزینه» است؛ فقط اطلاعات معتبر وارد کنید.
- **مدل جایگزین**: اگر همهٔ مسیرهای این مدل شکست بخورند، درخواست به این مدل/Alias می‌رود.

**Aliasها** (پنل → مدل‌ها → Aliasها):

```
gpt-6  →  provider-a/model-x  →  provider-b/model-y
```

مقصد اول ابتدا امتحان می‌شود و بقیه به ترتیب Fallback هستند. هر مقصد می‌تواند `provider/model`، نام مدل یا Alias دیگری باشد. برای هر Alias می‌توان استراتژی اختصاصی تعیین کرد.

---

## ساخت API Key

پنل → **کلیدهای API** → **ساخت کلید**. محدودیت‌ها (همه اختیاری؛ صفر = نامحدود):

- درخواست در دقیقه، درخواست در روز (روز UTC)، سقف مصرف توکن
- تاریخ انقضا
- مدل‌های مجاز: هر خط یک نام؛ `*` یعنی همه، `openai/*` یعنی همهٔ مدل‌های آن Provider

کلید (با پیشوند `ar-`) **فقط یک‌بار** نمایش داده می‌شود. اگر گم شد، «ساخت مجدد» بزنید.

---

## نحوهٔ استفاده از API

Base URL: `http://SERVER:PORT/v1` — احراز هویت: `Authorization: Bearer ar-...` (یا هدر `x-api-key`).

**curl (عادی):**

```bash
curl http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer ar-YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-6","messages":[{"role":"user","content":"سلام"}]}'
```

**curl (Streaming):**

```bash
curl -N http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer ar-YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"openai/gpt-4o-mini","stream":true,"messages":[{"role":"user","content":"سلام"}]}'
```

**Python (کتابخانهٔ رسمی openai):**

```python
from openai import OpenAI
client = OpenAI(base_url="http://localhost:3000/v1", api_key="ar-YOUR_KEY")
for chunk in client.chat.completions.create(model="gpt-6", stream=True,
        messages=[{"role": "user", "content": "سلام"}]):
    print(chunk.choices[0].delta.content or "", end="") if chunk.choices else None
```

**Node.js:**

```js
import OpenAI from 'openai';
const client = new OpenAI({ baseURL: 'http://localhost:3000/v1', apiKey: 'ar-YOUR_KEY' });
const r = await client.chat.completions.create({ model: 'gpt-6', messages: [{ role: 'user', content: 'سلام' }] });
console.log(r.choices[0].message.content);
```

ابزارهایی که «OpenAI-compatible base URL» می‌پذیرند (Cursor، Continue، Cline، Open WebUI، LibreChat و …) با همین آدرس و کلید کار می‌کنند.

**هدرهای پاسخ:** `x-arshiarouter-provider`، `x-arshiarouter-model`، `x-arshiarouter-attempts`.

**کدهای خطای رایج:**

| HTTP | code | معنی |
|---|---|---|
| 401 | `missing_api_key` / `invalid_api_key` / `api_key_revoked` / `api_key_expired` | مشکل کلید |
| 403 | `model_not_allowed` | مدل برای این کلید مجاز نیست |
| 404 | `model_not_found` | مدل یا Alias تعریف نشده |
| 429 | `rate_limit_exceeded` / `daily_limit_exceeded` / `usage_limit_exceeded` | محدودیت کلید |
| 400 | `upstream_invalid_request` | درخواست نامعتبر از نظر Provider (بدون Failover) |
| 502/503/504 | `all_providers_failed` / `no_available_provider` | همهٔ مسیرها ناموفق یا در دسترس نیستند |

---

## مسیریابی و Failover

برای هر درخواست:

1. **Resolve:** Alias → `provider/model` → نام مدل در همهٔ Providerها → عبور مستقیم به `provider/هر-مدلی` (اگر Provider وجود داشته باشد) → زنجیرهٔ مدل‌های جایگزین.
2. **Plan:** حذف کاندیداهای غیرفعال، دارای Circuit باز، در حال استراحت (429/quota)، با سقف RPM پر یا ناسازگار؛ مرتب‌سازی بر اساس استراتژی.
3. **Execute:** امتحان کاندیداها به ترتیب، Retry روی خطاهای موقت، Failover روی خطاهای قابل جابه‌جایی.

| خطا | رفتار |
|---|---|
| Timeout، خطای شبکه، 5xx | Retry روی همان کاندیدا، سپس بعدی؛ شمارش در Circuit Breaker |
| 429 | استراحت کلید (`Retry-After` یا مقدار تنظیم‌شده)، رفتن به بعدی |
| 402 یا 429 با پیام quota | استراحت طولانی، رفتن به بعدی |
| 401/403 | باز شدن Circuit آن کلید، رفتن به کلید بعدی |
| 404 | رفتن به بعدی |
| 400/413/422 | بازگرداندن مستقیم به کلاینت |

- مدل با پیشوند `provider/` به Provider دیگری منتقل نمی‌شود (ولی بین کلیدهای همان Provider و مدل جایگزین Failover دارد).
- در Streaming، Failover فقط تا پیش از ارسال اولین بایت ممکن است؛ اگر Stream وسط کار قطع شود، یک رویداد خطای SSE با کد `stream_interrupted` ارسال می‌شود.
- همهٔ پارامترها در پنل → **مسیریابی** قابل تنظیم‌اند. «پیش‌نمایش مسیر» ترتیب دقیق کاندیداها و دلیل کنار گذاشتن هرکدام را نشان می‌دهد.

---

## تنظیمات

پنل → **تنظیمات**:

- **عمومی:** نام نمونه، الزام کلید API، اجازهٔ آدرس‌های محلی، مدت نگهداری تاریخچه و گزارش‌ها، مدت اعتبار نشست، محدودیت درخواست پنل و `/v1` به ازای IP، حداکثر حجم درخواست (پس از راه‌اندازی مجدد)، Originهای مجاز CORS
- **امنیت حساب:** تغییر رمز (سایر نشست‌ها بسته می‌شوند)، مشاهده و بستن نشست‌ها
- **اطلاعات سیستم:** نسخه، حافظه، حجم دیتابیس، پاک‌سازی دستی داده‌های قدیمی
- **پشتیبان‌گیری و بازیابی**

پنل → **مسیریابی**: استراتژی، Retry، Timeout، Circuit Breaker، زمان‌های استراحت، فاصلهٔ بررسی سلامت.

---

## Backup و Restore

**از پنل** (تنظیمات → پشتیبان‌گیری و بازیابی):

- فایل JSON شامل Providerها، مدل‌ها، Aliasها، کلیدهای API (hash) و تنظیمات.
- اگر **رمز فایل** تعیین کنید، کلیدهای Provider و هدرهای اختصاصی با کلیدی مشتق از آن رمز (scrypt + AES-256-GCM) رمزنگاری و در فایل قرار می‌گیرند؛ بنابراین فایل روی سرور دیگری هم قابل بازیابی است. بدون رمز، کلیدهای Provider در فایل نیستند.
- بازیابی ابتدا **پیش‌نمایش** (تعداد، موارد تکراری، صحت رمز) نشان می‌دهد؛ حالت **ادغام** موارد موجود را حفظ می‌کند و حالت **جایگزینی کامل** همه را با فایل جایگزین می‌کند.
- کلیدهای API کاربران پس از بازیابی همچنان کار می‌کنند.
- تاریخچهٔ درخواست‌ها در فایل پشتیبان نیست.

**پشتیبان کامل در سطح فایل:** سرویس را متوقف کنید و کل پوشهٔ `data/` را کپی کنید (`arshiarouter.db`، `secret.key`). برای بازگردانی همان پوشه را برگردانید.

---

## امنیت

- رمز مدیر با **scrypt** و salt تصادفی؛ قفل تصاعدی در برابر Brute Force (بر اساس IP و نام کاربری)
- نشست‌ها: توکن تصادفی ۲۵۶ بیتی، کوکی `HttpOnly` + `SameSite=Strict` (+ `Secure` روی HTTPS)، فقط hash در دیتابیس
- محافظت CSRF: درخواست‌های تغییردهنده نیاز به هدر اختصاصی و Origin یکسان دارند
- کلیدهای Provider و هدرهای اختصاصی با **AES-256-GCM** رمزنگاری می‌شوند؛ کلیدهای API کاربران با SHA-256 hash می‌شوند
- اعتبارسنجی همهٔ ورودی‌ها با zod؛ همهٔ کوئری‌ها پارامتری (prepared statements)
- **SSRF:** فقط http/https، رد آدرس‌های خصوصی/loopback/link-local/metadata (مگر با اجازهٔ صریح)، بررسی IP مقصد در لحظهٔ اتصال (مقاوم در برابر DNS rebinding)، عدم دنبال کردن redirect
- محدودیت نرخ برای پنل و (اختیاری) برای `/v1`؛ CORS پیش‌فرض بسته
- هدرهای امنیتی (CSP، `X-Frame-Options`، `nosniff`، `Referrer-Policy`)؛ حذف خودکار رشته‌های شبیه کلید از لاگ‌ها

---

## عیب‌یابی

| مشکل | راه‌حل |
|---|---|
| `npm install` در `better-sqlite3` خطا می‌دهد | Node 20+ نصب کنید؛ در صورت نیاز `build-essential` و `python3` را نصب کنید |
| صفحه «Panel is not built» نشان می‌دهد | `npm run build` را اجرا کنید |
| توکن راه‌اندازی را ندارم | خروجی کنسول یا فایل `data/setup-token.txt`؛ یا با `ADMIN_USERNAME`/`ADMIN_PASSWORD` اجرا کنید |
| رمز مدیر را فراموش کرده‌ام | سرویس را متوقف کنید، با `sqlite3 data/arshiarouter.db "DELETE FROM admins; DELETE FROM sessions;"` حساب را حذف و دوباره راه‌اندازی کنید (سایر داده‌ها حفظ می‌شوند) |
| «دسترسی به آدرس‌های داخلی/خصوصی غیرفعال است» | برای Providerهای محلی، در تنظیمات «اجازهٔ آدرس‌های محلی» را روشن کنید |
| `model_not_found` | در صفحهٔ مدل‌ها «دریافت مدل‌ها» را بزنید یا مدل/Alias را تعریف کنید؛ یا از `provider/model` استفاده کنید |
| `no_available_provider` | Provider/کلید غیرفعال، Circuit باز یا در حال استراحت است؛ «پیش‌نمایش مسیر» دلیل را نشان می‌دهد؛ «بازنشانی سلامت» را امتحان کنید |
| Stream یکجا می‌رسد | در reverse proxy بافر را خاموش کنید (`proxy_buffering off;`) |
| توکن‌ها «≈» (تخمینی) نمایش داده می‌شوند | Provider در Stream اطلاعات usage نفرستاده؛ گزینهٔ «درخواست usage در Stream» را روشن نگه دارید |
| کلیدهای Provider پس از انتقال کار نمی‌کنند | `secret.key` (یا همان `ARSHIA_SECRET_KEY`) را هم منتقل کنید، یا از Backup با رمز استفاده کنید |
| جزئیات خطا | پنل → گزارش‌ها و درخواست‌ها، یا خروجی کنسول سرویس |

---

## توسعه و تست

```bash
npm run typecheck   # بررسی نوع سرور و پنل
npm test            # تست‌های واحد و یکپارچه (vitest)
npm run dev:web     # اجرای پنل در حالت توسعه (proxy به سرور روی پورت 3000)
```

تست‌ها یک سرور upstream شبیه‌سازی‌شدهٔ سازگار با OpenAI/Anthropic راه می‌اندازند و Streaming، Failover، Retry، Circuit Breaker، Timeout، کلیدهای API و محدودیت‌ها، هم‌زمانی، ماندگاری پس از Restart، Backup/Restore، امنیت (CSRF، Brute Force، SSRF، SQL Injection) و Adapter Anthropic را بررسی می‌کنند.

ساختار پروژه:

```
server/src/   بک‌اند (Fastify)، موتور مسیریابی، Adapterها، دیتابیس
web/src/      پنل React + Tailwind
tests/        تست‌های unit و integration
docs/         مستندات معماری
```

---

## مجوز و قدردانی

این پروژه با مجوز [MIT](LICENSE) منتشر شده است.

ایده‌ها و الگوهای ساختاری از پروژه‌های زیر الهام گرفته شده‌اند (همگی با مجوز MIT). هیچ کدی از آن‌ها کپی نشده است؛ جزئیات در [`NOTICE.md`](NOTICE.md):

- [Amyrax Panel](https://github.com/AmyraxVPN-Main/Amyrax-Panel) — ساختار پنل و تجربهٔ کاربری
- [9Router](https://github.com/decolua/9router) — ایده‌های مسیریابی و Failover
- [OmniRoute](https://github.com/OmniRoute/OmniRoute) — سیاست Failover، Circuit Breaker و پیش‌نمایش مسیر

</div>
