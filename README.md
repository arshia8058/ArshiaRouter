<div dir="rtl">

# ArshiaRouter

**ArshiaRouter** یک AI API Router مستقل و خودمیزبان (Self-hosted) با Node.js است. همهٔ درخواست‌های هوش مصنوعی را از یک API واحد و **سازگار با OpenAI** دریافت می‌کند و بر اساس سیاست‌های قابل تنظیم، آن‌ها را به Provider و کلید مناسب هدایت می‌کند؛ با Failover خودکار، Retry هوشمند، Circuit Breaker، محدودیت نرخ، آمار کامل و یک پنل مدیریت فارسی، راست‌به‌چپ و موبایل‌پسند.

- قابلیت‌ها با الهام از [9Router](https://github.com/decolua/9router) و [OmniRoute](https://github.com/OmniRoute/OmniRoute)
- ساختار پنل و تجربهٔ کاربری با الهام از [Amyrax Panel](https://amyraxvpn-main.github.io/Amyrax-Panel/)
- همهٔ کدها از ابتدا نوشته شده‌اند. جزئیات بررسی و معماری: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)

> **تازه‌های 1.3.1:** رفع ۴ باگ (قفل دیتابیس node:sqlite هنگام `--rollback --with-data`، خطای وسط Stream در Custom HTTP، شناسهٔ مدل دارای `%` در `/v1/models/{id}`، تغییر نام Alias به نام Combo)، به‌روزرسانی امنیتی `@fastify/static` 11 و `zod` 4، و اختیاری شدن توکن GitHub برای به‌روزرسانی. جزئیات در [CHANGELOG.md](CHANGELOG.md).

---

## فهرست

- [قابلیت‌ها](#قابلیتها)
- [پیش‌نیازها](#پیشنیازها)
- [نصب](#نصب)
- [به‌روزرسانی از داخل پنل](#بهروزرسانی-از-داخل-پنل)
- [راه‌اندازی اولیه](#راهاندازی-اولیه)
- [افزودن Provider](#افزودن-provider)
  - [Custom Provider](#custom-provider-ارائهدهندهٔ-سفارشی)
  - [Google Gemini (Native API)](#google-gemini-native-api)
  - [تشخیص پروتکل و تست کامل Provider](#تشخیص-پروتکل-و-تست-کامل-provider)
  - [استفاده در Hermes Agent](#استفاده-در-hermes-agent)
- [افزودن مدل و Alias](#افزودن-مدل-و-alias)
- [تست مدل‌ها (Model Testing)](#تست-مدلها-model-testing)
- [Combo Models](#combo-models)
- [ساخت API Key](#ساخت-api-key)
- [نحوهٔ استفاده از API](#نحوهٔ-استفاده-از-api)
- [مسیریابی و Failover](#مسیریابی-و-failover)
- [تنظیمات](#تنظیمات)
- [Backup و Restore](#backup-و-restore)
- [امنیت](#امنیت)
- [عیب‌یابی](#عیبیابی)
- [توسعه و تست](#توسعه-و-تست)
- [مجوز و قدردانی](#مجوز-و-قدردانی)
- [تغییرات نسخه‌ها (CHANGELOG)](CHANGELOG.md)

---

## قابلیت‌ها

**به‌روزرسانی از داخل پنل (از 1.3.0)**
- بررسی GitHub Releases (بدون نیاز به توکن؛ توکن فقط برای فورک خصوصی یا سقف درخواست بیشتر)، توضیحات ریلیز، نصب با یک کلیک و نوار پیشرفت، یا بارگذاری ZIP
- اعتبارسنجی کامل بسته، پشتیبان خودکار دیتابیس و فایل‌ها، جایگزینی اتمیک، ناظر داخلی برای راه‌اندازی مجدد و بازگشت خودکار در صورت شکست، دکمهٔ بازگشت و `node index.js --rollback`

**API Gateway سازگار با OpenAI**
- `POST /v1/chat/completions` با **Streaming واقعی (SSE)** بدون بافر؛ chunkها به محض رسیدن ارسال می‌شوند
- `POST /v1/completions`، `/v1/embeddings`، `/v1/responses`، `/v1/images/generations`، `/v1/audio/speech`، `/v1/audio/transcriptions`، `/v1/audio/translations` (برای Adapterهایی که پشتیبانی می‌کنند)
- `GET /v1/models` (مدل‌ها، Aliasها و Comboها)، `GET /v1/models/{id}`، `GET /health` و `GET /v1/health`
- از 1.4.0 همهٔ این مسیرها **بدون `/v1` هم** در دسترس‌اند (`/models`، `/chat/completions` …)؛ کلاینت‌هایی مثل Hermes Agent که Base URL را بدون `/v1` ذخیره می‌کنند مستقیم کار می‌کنند
- Tool Calling کامل (tool_calls، نتیجهٔ ابزار، حلقه‌های چندمرحله‌ای، Stream با deltaهای tool_call، usage و finish_reason) در همهٔ Adapterها
- خطاها در فرمت استاندارد OpenAI؛ کلید اصلی Provider هرگز به کلاینت نمی‌رسد

**Providerها (معماری Adapter)**
- Adapter عمومی **OpenAI Compatible** (OpenAI، OpenRouter، Groq، DeepSeek، Together، Mistral، xAI، Gemini (OpenAI-compat)، Ollama، LM Studio، vLLM و …)
- Adapter اختصاصی **Anthropic** با تبدیل کامل پیام‌ها، Tools، تصویر و Streaming به فرمت OpenAI
- Adapter اختصاصی **Google Gemini (Native API)** از 1.4.0 — `generateContent`، Stream، Function Calling، تصویر و Embedding
- چند کلید برای هر Provider، اولویت، وزن، سقف درخواست در دقیقه، Timeout اختصاصی، هدرهای سفارشی
- تست اتصال (حتی پیش از ذخیره)، دریافت خودکار مدل‌ها، نمایش وضعیت و خطاهای اخیر
- **تست کامل** هر Provider (اتصال، فهرست مدل، چت، Stream، Tool Calling) با زمان پاسخ، متن واقعی خطا و دستهٔ خطا؛ **تشخیص خودکار پروتکل** (اختیاری)

**مدل‌ها**
- دریافت خودکار و افزودن دستی، ویرایش، حذف، عملیات گروهی
- نام یکسان در چند Provider (Router بینشان انتخاب می‌کند)، نام نمایشی دوم
- دسته‌بندی، اولویت، وزن، قیمت ورودی/خروجی، طول Context، قابلیت‌ها (Streaming، Tools، Vision، JSON، Reasoning)
- مدل جایگزین (Fallback Model) و **Alias** مثل `gpt-6 → provider-a/model-x` با زنجیرهٔ چندمرحله‌ای
- فقط مدل‌هایی که خود Provider در `/v1/models` (یا معادل Adapter) گزارش می‌کند + افزودن دستی؛ هیچ مدل ساختگی نمایش داده نمی‌شود
- Refresh فهرست مدل‌ها و «همگام‌سازی کامل» (حذف مدل‌های خودکاری که Provider دیگر گزارش نمی‌کند)
- وضعیت **دسترسی واقعی** هر مدل (در دسترس / پاسخ نامعتبر / خطا / تست‌نشده) بر اساس آخرین تست واقعی

**Model Testing (صفحهٔ اختصاصی)**
- ارسال درخواست واقعی مستقیم به Provider هر مدل (بدون Fallback)، تکی یا گروهی (تا ۲۰۰ مدل، ۳ هم‌زمان)
- حالت‌های چت، چت Stream (بررسی SSE) و Embedding؛ متن و حداکثر توکن دلخواه
- بررسی صحت پاسخ، زمان پاسخ و اولین بایت، وضعیت HTTP، متن خطای API (پاک‌شده از اطلاعات حساس)، Token Usage و مدل پاسخ‌دهنده
- تاریخچهٔ ماندگار تست‌ها با فیلتر نتیجه، Provider و جست‌وجو

**Combo Models (صفحهٔ اختصاصی)**
- یک نام واحد برای فهرست مرتب مدل‌ها از Providerهای مختلف: مدل اصلی + مدل‌های جایگزین
- Retry و Timeout اختصاصی هر Combo و سه سیاست Failover (استاندارد / هر خطا / بدون Failover)
- قابل فراخوانی با `model: "<نام Combo>"` در `/v1/chat/completions` (و سایر Endpointها)، نمایش در `/v1/models`
- تست Combo از پنل با نمایش مدل نهایی و مسیر کامل تلاش‌ها؛ تاریخچهٔ ماندگار اجرای هر Combo (API و تست)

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
- آمار مصرف هر کلید (درخواست، موفقیت، توکن، تأخیر، نمودار و مدل‌ها) از روی درخواست‌های واقعی
- ذخیرهٔ hash شده؛ کلید فقط یک‌بار هنگام ساخت نمایش داده می‌شود

**پنل مدیریت**
- فارسی، RTL، تم تیره و روشن، موبایل و دسکتاپ
- طراحی تیره و مینیمال با الهام از 9Router (Sidebar گروه‌بندی‌شده، کارت‌ها، جدول‌ها، نمودارها) با هویت مستقل ArshiaRouter
- صفحات: داشبورد، Providerها، مدل‌ها (+ Aliasها)، Combo Models، تست مدل‌ها، کلیدهای API، مصرف و آمار، گزارش‌ها (درخواست‌ها + رخدادها)، تنظیمات (عمومی، Router، امنیت، سیستم و پشتیبان)
- وضعیت زندهٔ Router در Sidebar (به‌روزرسانی دوره‌ای فقط وقتی تب دیده می‌شود)
- نمودارهای سبک SVG، جداول قابل فیلتر و جست‌وجو، Modalهای استاندارد

**آمار و Logging** — زمان، مدل درخواستی و نهایی، Combo، Provider و کلید، توکن ورودی/خروجی، زمان پاسخ و اولین بایت، وضعیت، Retry، Fallback، کلید API، خطا و هزینهٔ تخمینی. **محتوای پیام‌ها ذخیره نمی‌شود.**

**پایداری** — مصرف حافظهٔ کم، Connection Pool با keep-alive، نوشتن دسته‌ای لاگ‌ها، Graceful Shutdown، پاک‌سازی خودکار داده‌های قدیمی، Backup/Restore.

---

## پیش‌نیازها

- **Node.js 20 یا جدیدتر** (`node -v`) — نسخهٔ **22.13 به بعد** پیشنهاد می‌شود
- حدود ۵ مگابایت فضای دیسک برای برنامه (بدون `node_modules`)؛ در حالت عادی حدود ۵۰ تا ۱۰۰ مگابایت RAM
- **نه `npm install`، نه build، نه Docker** — نسخهٔ Release یک ZIP آمادهٔ اجراست
- هیچ وابستگی Native ندارد؛ روی هاست‌های اشتراکی (cPanel / DirectAdmin / Plesk با Passenger) هم اجرا می‌شود

| نسخهٔ Node.js | درایور دیتابیس |
|---|---|
| 22.13+ ، 23.4+ ، 24+ | `node:sqlite` (SQLite داخلی خود Node، روی دیسک با WAL) |
| 20.x ، 21.x و 22.0 تا 22.12 | `sql.js` (SQLite کامپایل‌شده به WebAssembly؛ فایل `sql-wasm.wasm` داخل ZIP است) |

هر دو درایور **همان فایل دیتابیس** (`data/arshiarouter.db`) را می‌خوانند و می‌نویسند؛ پس با ارتقای نسخهٔ Node داده‌ها سر جایشان می‌مانند. انتخاب دستی با `DB_DRIVER=node` یا `DB_DRIVER=sqljs`.

---

## نصب

آخرین نسخه را از صفحهٔ [Releases](https://github.com/arshia8058/ArshiaRouter/releases) دانلود کنید: فایل `ArshiaRouter-vX.Y.Z.zip`.
داخل ZIP:

```
index.js          کل سرور در یک فایل (همهٔ وابستگی‌ها داخلش است)
sql-wasm.wasm     SQLite برای Node 20
public/           پنل مدیریت (از قبل build شده)
package.json      main = index.js ، بدون dependency
.env.example      نمونهٔ تنظیمات
README-INSTALL.md راهنمای کوتاه نصب
```

### هاست اشتراکی (cPanel / DirectAdmin — «Setup Node.js App»)

1. وارد پنل هاست شوید و بخش **Setup Node.js App** (در DirectAdmin: «Node.js Selector» / در Plesk: «Node.js») را باز کنید و **Create Application** را بزنید.
2. تنظیمات برنامه:
   - **Node.js version**: 20 یا بالاتر (22 اگر موجود است)
   - **Application mode**: Production
   - **Application root**: یک پوشه، مثلاً `arshiarouter` (بیرون از `public_html` بهتر است)
   - **Application URL**: دامنه/ساب‌دامین، یا یک زیرمسیر مثل `example.com/router`
   - **Application startup file**: `index.js`
3. **Create** را بزنید تا پوشه ساخته شود.
4. با **File Manager** فایل ZIP را داخل همان Application root آپلود کنید و **Extract** کنید. فایل `index.js` باید مستقیم داخل پوشه باشد (نه داخل زیرپوشه).
5. در بخش **Environment variables** برنامه (اختیاری):
   - اگر Application URL یک زیرمسیر است (مثلاً `/router`): `BASE_PATH=/router`
   - برای ساخت مدیر بدون توکن: `ADMIN_USERNAME` و `ADMIN_PASSWORD`
   - `PORT` را تنظیم نکنید؛ هاست خودش آن را می‌دهد (حتی اگر مسیر سوکت باشد پشتیبانی می‌شود).
6. **Run NPM Install لازم نیست** (اگر بزنید هم چون وابستگی ندارد بی‌اثر است). دکمهٔ **Start** یا **Restart** را بزنید.
7. آدرس برنامه را باز کنید. توکن راه‌اندازی اولیه در فایل `data/setup-token.txt` (داخل Application root) ذخیره شده؛ آن را با File Manager باز کنید و در پنل وارد کنید.

> اگر برنامه بالا نیامد، فایل لاگ برنامه (معمولاً `stderr.log` در Application root یا لاگ Passenger) را ببینید؛ پیام‌های خطای راه‌اندازی (مثلاً پوشهٔ دادهٔ غیرقابل نوشتن) به فارسی هستند.
>
> فقط **یک نمونه** از برنامه اجرا شود. در حالت `sql.js` (Node 20) اگر هاست چند پروسه هم‌زمان بالا بیاورد، پروسهٔ دوم با پیام «پایگاه داده در حال استفاده…» متوقف می‌شود؛ در این حالت تعداد پروسه‌های Passenger را ۱ بگذارید (مثلاً `PassengerMaxPoolSize 1` در صورت دسترسی) یا Node 22.13+ را انتخاب کنید.

### هاست‌های Pterodactyl (Bot-Hosting و هاست‌های مشابه بات/Node)

هاست‌هایی که پنلشان Pterodactyl است (مثل **Bot-Hosting**) به هر سرور یک IP و یک پورت اختصاص می‌دهند و آن را با متغیرهای `SERVER_IP` و `SERVER_PORT` به برنامه می‌دهند. ArshiaRouter هر دو را خودش می‌خواند؛ **لازم نیست پورت را دستی تنظیم کنید.**

1. یک سرور Node.js بسازید (Node 20 یا بالاتر؛ ۲۲ بهتر است).
2. در **File Manager** فایل ZIP را آپلود و **Unarchive/Extract** کنید تا `index.js` مستقیم در پوشهٔ اصلی (`/home/container`) باشد.
3. اگر Egg فیلدی مثل **Main file / Startup file** دارد، آن را `index.js` بگذارید. نصب پکیج‌ها (`npm install`) لازم نیست؛ `package.json` هیچ وابستگی ندارد.
4. **Start** را بزنید. چند ثانیه بعد کنسول چیزی شبیه این نشان می‌دهد:

```
[startup] پلتفرم / Platform: Pterodactyl (Bot-Hosting و هاست‌های مشابه)
[startup] پورت / Port: 25087 (از متغیر SERVER_PORT / from SERVER_PORT)
  ✅ ArshiaRouter آماده است / READY
  آدرس پنل:              http://203.0.113.10:25087/
  آدرس API (Base URL):   http://203.0.113.10:25087/v1
     توکن راه‌اندازی / Setup token: …
```

5. «آدرس پنل» را در مرورگر باز کنید و با «توکن راه‌اندازی» حساب مدیر را بسازید.

نکته‌ها:
- اگر هاست IP داخلی (مثلاً `0.0.0.0` یا `172.x`) بدهد، برنامه IP عمومی را خودکار از اینترنت پیدا می‌کند. اگر این هم نشد، آدرس `127.0.0.1` با هشدار چاپ می‌شود؛ در این حالت متغیر `DOMAIN` (یا `PUBLIC_BASE_URL`) را تنظیم کنید.
- اگر دامنه دارید و به همین سرور اشاره می‌کند: `DOMAIN=example.com` (آدرس می‌شود `http://example.com:PORT/`) یا اگر پشت Cloudflare/HTTPS است `PUBLIC_BASE_URL=https://example.com`.
- متغیر `PORT` را در این هاست‌ها تنظیم نکنید و `PORT=` را در فایل `.env` ننویسید؛ پورت باید همان `SERVER_PORT` هاست باشد. (اگر `PORT` فقط در `.env` باشد و هاست `SERVER_PORT` بدهد، مقدار `.env` نادیده گرفته می‌شود و در کنسول گفته می‌شود.)
- وقتی یک‌بار با آدرس درست وارد پنل شوید، برنامه همان آدرس را به خاطر می‌سپارد و در اجراهای بعدی از آن استفاده می‌کند. آدرس پنل و Base URL برای کلاینت‌ها همیشه در **داشبورد → «آدرس اتصال»** با دکمهٔ کپی نمایش داده می‌شود.

### سرور مجازی (VPS)

```bash
mkdir -p /opt/arshiarouter && cd /opt/arshiarouter
# فایل ZIP را از صفحهٔ Releases دانلود کنید، سپس:
unzip ArshiaRouter-v1.3.1.zip
node index.js                 # پورت پیش‌فرض 3000
PORT=8080 node index.js       # پورت دلخواه
```

آدرس کامل پنل و API چند ثانیه بعد از اجرا در کنسول چاپ می‌شود («آدرس پنل»). به‌طور معمول:
پنل: `http://SERVER_IP:PORT/` — API: `http://SERVER_IP:PORT/v1`
(با `BASE_PATH=/router`: پنل `http://SERVER_IP:PORT/router/` و API `http://SERVER_IP:PORT/router/v1`)

می‌توانید `.env.example` را به `.env` تغییر نام دهید و مقادیر را آنجا بنویسید؛ متغیرهای محیطی سرویس همیشه بر `.env` اولویت دارند.

**pm2:**

```bash
pm2 start /opt/arshiarouter/index.js --name arshiarouter
pm2 save && pm2 startup
```

**systemd** (`/etc/systemd/system/arshiarouter.service`):

```ini
[Unit]
Description=ArshiaRouter
After=network.target

[Service]
WorkingDirectory=/opt/arshiarouter
ExecStart=/usr/bin/node /opt/arshiarouter/index.js
Environment=PORT=3000
Restart=always
User=arshia

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now arshiarouter
```

برای HTTPS، ArshiaRouter را پشت Nginx/Caddy قرار دهید. مقدار پیش‌فرض `TRUST_PROXY=loopback` برای proxy روی همان سرور کافی است. در Nginx برای Streaming، `proxy_buffering off;` را فعال کنید (Router هدر `X-Accel-Buffering: no` را هم می‌فرستد).

### به‌روزرسانی

از نسخهٔ **1.3.0** به‌روزرسانی از داخل پنل انجام می‌شود: **تنظیمات ← سیستم و به‌روزرسانی ← بررسی به‌روزرسانی ← نصب**. راهنمای کامل، توکن اختیاری و بازگشت نسخه در بخش [به‌روزرسانی از داخل پنل](#بهروزرسانی-از-داخل-پنل).

روش دستی (برای نسخه‌های قدیمی‌تر از 1.3.0 یا وقتی پنل در دسترس نیست):

1. از پوشهٔ `data/` نسخهٔ پشتیبان بگیرید (یا از پنل → تنظیمات → Backup).
2. ZIP نسخهٔ جدید را روی همان پوشه **Extract و Overwrite** کنید.
3. برنامه را Restart کنید.

پوشهٔ `data/` (دیتابیس، کلید رمزنگاری) **هرگز داخل ZIP نیست**، پس با Extract کردن نسخهٔ جدید دست نمی‌خورد. Migrationهای دیتابیس خودکار اجرا می‌شوند.

### اجرا از سورس (توسعه‌دهندگان)

```bash
git clone https://github.com/arshia8058/ArshiaRouter.git
cd ArshiaRouter
npm install
npm run build && npm start      # یا: npm run package  ← ساخت ZIP در release/
```

### متغیرهای محیطی

| متغیر | پیش‌فرض | توضیح |
|---|---|---|
| `PORT` | — | پورت HTTP (اولویت اول). اگر عدد نباشد (مسیر Unix socket / named pipe که Passenger یا iisnode می‌دهند) روی همان سوکت گوش می‌دهد |
| `SERVER_PORT` | — | پورتی که Pterodactyl/Bot-Hosting اختصاص می‌دهد؛ اگر `PORT` نباشد استفاده می‌شود. اگر هیچ‌کدام نباشد: `3000` |
| `HOST` | `0.0.0.0` | آدرس گوش دادن (روی همهٔ کارت‌های شبکه). این آدرسِ باز کردن پنل نیست |
| `PUBLIC_BASE_URL` | — | آدرس کامل عمومی، مثلاً `https://ai.example.com` یا `https://example.com/router`؛ همین در کنسول و پنل نمایش داده می‌شود |
| `DOMAIN` | — | دامنهٔ شما: `example.com` (→ `http://example.com:PORT/`)، `example.com:8443`، یا با scheme مثل `https://example.com` |
| `FORCE_HOST` | — | مثل `DOMAIN` ولی بر همه‌چیز اولویت دارد (برای وقتی تشخیص خودکار اشتباه است) |
| `SERVER_IP` / `P_SERVER_IP` | (هاست می‌دهد) | IP سرور در Pterodactyl؛ اگر عمومی باشد در آدرس پنل استفاده می‌شود |
| `PUBLIC_IP_DISCOVERY` | `true` | با `false` برنامه برای پیدا کردن IP عمومی به ipify / ifconfig.me / 1.1.1.1 درخواست نمی‌زند |
| `BASE_PATH` | — | زیرمسیری که برنامه زیر آن نصب شده (مثلاً `/router`). پنل، API مدیریت و `/v1` همه زیر همین مسیر کار می‌کنند |
| `DATA_DIR` | `./data` کنار `index.js` | پوشهٔ ماندگار (دیتابیس، کلید رمزنگاری، توکن راه‌اندازی). اگر نباشد ساخته می‌شود و قابل‌نوشتن بودنش بررسی می‌شود |
| `DB_DRIVER` | `auto` | `auto` / `node` (node:sqlite) / `sqljs` (WebAssembly) |
| `TRUST_PROXY` | `loopback` | چه کسی می‌تواند `X-Forwarded-*` بفرستد: `loopback` (فقط proxy روی همین سرور — امن)، `false`، `true` (همه؛ فقط اگر برنامه مستقیم در دسترس نیست)، `hops:1` یا فهرست IP/CIDR مثل `127.0.0.1,10.0.0.0/8` |
| `ARSHIA_SECRET_KEY` | — | کلید اصلی رمزنگاری (حداقل ۳۲ نویسه). اگر تعیین نشود، فایل `data/secret.key` ساخته می‌شود |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | — | ساخت خودکار حساب مدیر در اولین اجرا (بدون نیاز به توکن) |
| `WEB_DIR` | `./public` (Release) / `./dist/web` (سورس) | مسیر فایل‌های پنل |
| `UPDATE_REPO` | `arshia8058/ArshiaRouter` | مخزن GitHub که به‌روزرسانی از Releases آن خوانده می‌شود (`owner/repo`)؛ بر مقدار پنل اولویت دارد |
| `UPDATE_GITHUB_TOKEN` | — | **اختیاری.** توکن فقط‌خواندنی GitHub، فقط برای فورک خصوصی یا سقف درخواست بیشتر (مخزن اصلی عمومی است)؛ بر توکن ذخیره‌شده در پنل اولویت دارد و هرگز نمایش داده نمی‌شود |
| `ARSHIA_SUPERVISOR` | روشن (در نسخهٔ ZIP) | `0` = بدون ناظر داخلی؛ برنامه مستقیم در همین پروسه اجرا می‌شود و بعد از به‌روزرسانی فقط بسته می‌شود تا هاست/PM2/systemd آن را دوباره اجرا کند |

ترتیب پیدا کردن آدرس عمومی برای نمایش در کنسول و پنل: `FORCE_HOST` ← `PUBLIC_BASE_URL` ← `DOMAIN` ← دامنهٔ Railway/Render/Replit ← `SERVER_IP`/`P_SERVER_IP` (اگر عمومی باشد) ← آدرسی که مدیر آخرین بار با آن وارد پنل شده ← تشخیص خودکار IP عمومی (حداکثر ۳٫۵ ثانیه، بعد از شروع به گوش دادن) ← `127.0.0.1` با هشدار.

نمونهٔ کامل در [`.env.example`](.env.example).

---

## به‌روزرسانی از داخل پنل

از نسخهٔ **1.3.0** دیگر لازم نیست ZIP جدید را دستی آپلود و Extract کنید. پنل نسخهٔ جدید را از **GitHub Releases** همین مخزن پیدا می‌کند، دانلود و بررسی می‌کند، پشتیبان می‌گیرد، فایل‌ها را جایگزین می‌کند و برنامه را دوباره راه‌اندازی می‌کند.

> **فقط یک بار دستی:** نسخه‌های 1.2.x و قبل‌تر به‌روزرسان ندارند؛ برای رفتن به 1.3.0 یک بار به [روش دستی](#بهروزرسانی) (Extract و Overwrite و Restart) عمل کنید. از 1.3.0 به بعد همه‌چیز از داخل پنل است.

### استفاده

1. **تنظیمات ← سیستم و به‌روزرسانی**. کارت «به‌روزرسانی» نسخهٔ فعلی، آخرین نسخهٔ منتشرشده، زمان آخرین بررسی و توضیحات ریلیز را نشان می‌دهد.
2. **بررسی به‌روزرسانی** را بزنید (بررسی خودکار هم هر ۶ ساعت انجام می‌شود و قابل خاموش کردن است؛ بررسی خودکار فقط اعلان می‌دهد — وقتی نسخهٔ جدید باشد برچسب «جدید» کنار «تنظیمات» و یک اعلان در Sidebar ظاهر می‌شود — و **بدون تأیید شما چیزی نصب نمی‌شود**).
3. **نصب نسخهٔ X.Y.Z** را بزنید و تأیید کنید. مراحل با نوار پیشرفت نمایش داده می‌شوند:
   - **دریافت** فایل `ArshiaRouter-vX.Y.Z.zip` (حداکثر ۱۰۰MB؛ اگر GitHub هش SHA-256 بدهد بررسی می‌شود)
   - **بررسی اعتبار**: ZIP سالم، بدون مسیر ناامن (zip-slip، مسیر مطلق، symlink)، شامل `index.js`، `package.json` با نام `arshiarouter`، `public/index.html` و `sql-wasm.wasm`، نسخهٔ داخل فایل برابر نسخهٔ ریلیز و **جدیدتر** از نسخهٔ فعلی، و هرگز شامل `data/` یا `.env`
   - **پشتیبان‌گیری** در `data/backups/update-<نسخهٔ فعلی>-<زمان>/`: کپی سالم دیتابیس SQLite (پس از ذخیرهٔ لاگ‌های در صف) + فایل‌های فعلی برنامه. سه پشتیبان آخر نگه داشته می‌شود.
   - **جایگزینی**: فایل‌های جدید اول در یک پوشهٔ موقت کنار برنامه نوشته و بعد با rename جایگزین می‌شوند (پوشهٔ `public/` یکجا عوض می‌شود). `data/`، `.env` و هر فایل دیگری که خودتان کنار برنامه گذاشته‌اید دست نمی‌خورد. اگر در این مرحله خطایی رخ دهد، فایل‌های قبلی از پشتیبان برگردانده می‌شوند.
   - **راه‌اندازی مجدد**: سرور درخواست‌های جاری را تمام می‌کند، دیتابیس را می‌بندد و نسخهٔ جدید اجرا می‌شود. پنل خودش منتظر می‌ماند و بعد از بالا آمدن نسخهٔ جدید صفحه را دوباره بارگذاری می‌کند.
4. **نصب از فایل ZIP (روش جایگزین):** اگر سرور به GitHub دسترسی ندارد (فیلتر/فایروال)، فایل ZIP را از صفحهٔ Releases دانلود و در همان کارت بارگذاری کنید؛ همان بررسی‌ها، پشتیبان‌گیری و راه‌اندازی مجدد انجام می‌شود. نصب دوبارهٔ همین نسخه یا نسخهٔ قدیمی‌تر فقط با تیک «اجازهٔ نصب دوباره/نسخهٔ قدیمی‌تر» ممکن است.

همهٔ این عملیات فقط برای مدیر واردشده، با محافظت CSRF، محدودیت تعداد درخواست و ثبت در «گزارش‌ها ← رخدادهای سیستم» (دسته `update`) انجام می‌شود؛ توکن هرگز در لاگ نوشته نمی‌شود.

### توکن GitHub (اختیاری)

مخزن ArshiaRouter **عمومی** است؛ بررسی و دانلود به‌روزرسانی **بدون هیچ توکنی** کار می‌کند و لازم نیست چیزی تنظیم کنید. GitHub بدون توکن **۶۰ درخواست در ساعت برای هر IP** اجازه می‌دهد؛ هر بررسی یک درخواست و هر نصب حدود دو درخواست مصرف می‌کند، پس برای استفادهٔ معمول (بررسی خودکار هر ۶ ساعت) کاملاً کافی است.

توکن فقط در این دو حالت لازم است:
- از یک **فورک خصوصی** به‌روزرسانی می‌کنید (GitHub برای مخزن خصوصی بدون توکن پاسخ **404** می‌دهد)؛
- چند سرور پشت یک IP مشترک دارید و به سقف ۶۰ درخواست در ساعت می‌خورید.

ساخت توکن فقط‌خواندنی (Fine-grained):

1. در GitHub: عکس پروفایل ← **Settings** ← **Developer settings** ← **Personal access tokens** ← **Fine-grained tokens** ← **Generate new token**.
2. **Token name**: مثلاً `ArshiaRouter updater`. **Expiration**: مدت دلخواه (مثلاً یک سال؛ بعد از انقضا یک توکن جدید بسازید و در پنل جایگزین کنید).
3. **Resource owner**: حساب صاحب مخزن (برای فورک خصوصی، حساب خودتان).
4. **Repository access**: گزینهٔ **Only select repositories** و فقط همان مخزن. (اگر توکن را فقط برای سقف درخواست بیشتر می‌خواهید، **Public repositories (read-only)** کافی است.)
5. **Permissions ← Repository permissions ← Contents: Read-only** (دسترسی `Metadata: Read-only` خودکار اضافه می‌شود). هیچ دسترسی دیگری لازم نیست.
6. **Generate token** و توکن (`github_pat_…`) را کپی کنید.
7. در پنل: **تنظیمات ← سیستم و به‌روزرسانی ← منبع به‌روزرسانی ← توکن GitHub** را وارد و **ذخیره** کنید، سپس **بررسی به‌روزرسانی**.

توکن با کلید اصلی برنامه (`data/secret.key` یا `ARSHIA_SECRET_KEY`) به‌صورت AES-256-GCM رمزنگاری و در دیتابیس ذخیره می‌شود، فقط ۴ نویسهٔ آخرش نمایش داده می‌شود و API هرگز آن را برنمی‌گرداند. به‌جای پنل می‌توانید متغیر محیطی `UPDATE_GITHUB_TOKEN` (و در صورت نیاز `UPDATE_REPO=owner/repo`) را تنظیم کنید. دانلود فایل از طریق API (`Accept: application/octet-stream`) انجام می‌شود و توکن فقط به `api.github.com` فرستاده می‌شود، نه به آدرس ذخیره‌سازی‌ای که GitHub به آن هدایت می‌کند.

پیام‌های خطای رایج: «مخزن یا ریلیز پیدا نشد» (404؛ نام مخزن را بررسی کنید، یا فورک خصوصی بدون توکن) · «توکن نامعتبر یا منقضی» (401) · «مخزن یا ریلیز پیدا نشد» با توکن (توکن به این مخزن دسترسی ندارد یا هنوز Release منتشر نشده) · «سقف درخواست GitHub» (کمی بعد) · «اتصال سرور به GitHub برقرار نشد» (از بارگذاری ZIP استفاده کنید).

### راه‌اندازی مجدد و ناظر داخلی (Supervisor)

در نسخهٔ ZIP، دستور `node index.js` یک **ناظر داخلی بسیار سبک** (حدود ۲۰MB حافظه) اجرا می‌کند که خود سرور را به‌عنوان پروسهٔ فرزند بالا می‌آورد:

- بعد از نصب، فقط پروسهٔ فرزند بسته و با فایل‌های جدید دوباره اجرا می‌شود؛ **به Auto-restart هاست نیازی نیست** (روی Pterodactyl/Bot-Hosting، VPS، PM2 و systemd یکسان کار می‌کند).
- اگر نسخهٔ جدید اجرا نشود (قبل از آماده شدن بسته شود یا در ۱۲۰ ثانیه آماده نشود)، ناظر **خودکار فایل‌های نسخهٔ قبلی را از پشتیبان برمی‌گرداند** و آن را اجرا می‌کند؛ پیام آن در کارت به‌روزرسانی نمایش داده می‌شود.
- توقف از پنل هاست / `Ctrl+C` / `SIGTERM` به سرور منتقل می‌شود و هر دو پروسه با هم بسته می‌شوند. اگر سرور به هر دلیل دیگری (مثلاً خطا) بسته شود، ناظر هم با همان کد خارج می‌شود تا رفتار Restart هاست مثل قبل باشد.
- روی **Passenger (cPanel «Setup Node.js App»)** یا وقتی `PORT` مسیر سوکت است، ناظر خودکار خاموش است: بعد از نصب پروسه بسته می‌شود و Passenger با درخواست بعدی نسخهٔ جدید را اجرا می‌کند (اگر بالا نیامد در cPanel روی **Restart** بزنید).
- با `ARSHIA_SUPERVISOR=0` ناظر خاموش می‌شود؛ در این حالت بعد از نصب، پروسه با کد 0 بسته می‌شود و **هاست باید آن را دوباره اجرا کند** (PM2 و systemd با `Restart=always` این کار را می‌کنند؛ روی هاستی که Auto-restart ندارد دکمهٔ **Start** را بزنید). بازگشت خودکار در این حالت وجود ندارد.

### بازگشت به نسخهٔ قبلی (Rollback)

- **از پنل:** در فهرست «پشتیبان‌های به‌روزرسانی و بازگشت» روی **بازگشت به X.Y.Z** بزنید. فایل‌های برنامه از پشتیبان برمی‌گردند (پیش از آن از نسخهٔ فعلی هم پشتیبان گرفته می‌شود تا بشود دوباره برگشت) و برنامه دوباره راه‌اندازی می‌شود. **دیتابیس فعلی حفظ می‌شود.**
- **از خط فرمان** (وقتی برنامه اصلاً بالا نمی‌آید):

```bash
node index.js --rollback --list          # فهرست پشتیبان‌ها
node index.js --rollback                 # برگرداندن فایل‌های جدیدترین پشتیبان (دیتابیس دست نمی‌خورد)
node index.js --rollback <backup-id>     # یک پشتیبان مشخص
node index.js --rollback --with-data     # + برگرداندن دیتابیس به لحظهٔ قبل از به‌روزرسانی (اول برنامه را متوقف کنید؛ تغییرات بعد از آن از بین می‌رود)
```

  بعد از آن برنامه را دوباره اجرا کنید. روی Pterodactyl که خط فرمان ندارید، Startup command را موقتاً به `node index.js --rollback` تغییر دهید، یک بار Start کنید و سپس به حالت قبل برگردانید.
- پشتیبان‌ها در `data/backups/` هستند (شامل دیتابیس و در نتیجه اطلاعات حساس؛ جایی منتشرشان نکنید).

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
2. یک **الگوی آماده** انتخاب کنید (OpenAI، Anthropic، OpenRouter، Groq، DeepSeek، Ollama، Pollinations و …) یا یکی از گزینه‌های «سفارشی».
3. **نام Provider** را وارد کنید — هر نامی مجاز است (فارسی، فاصله، علامت‌ها؛ حداکثر ۱۲۸ نویسه)، فقط `/` نه، چون نام مدل‌ها به شکل `نام/مدل` است (مثلاً `openai/gpt-4o-mini`). نام‌ها بدون حساسیت به حروف بزرگ/کوچک یکتا هستند.
4. **پروتکل API**، **Base URL** (هر دامنه‌ای؛ لیست سفید ندارد) و **API Key** را وارد کنید.
5. **تست اتصال** را بزنید، سپس **افزودن** — اگر سرویس لیست مدل داشته باشد، مدل‌ها خودکار دریافت می‌شوند.

- برای چند کلید روی یک Provider از «افزودن کلید» استفاده کنید؛ Router بینشان Failover و پخش بار انجام می‌دهد.
- برای Ollama/LM Studio/سرور شخصی روی همان سرور یا شبکهٔ داخلی (LAN)، ابتدا در **تنظیمات** گزینهٔ «اجازهٔ آدرس‌های محلی/خصوصی برای Providerها» را روشن کنید. این گزینه به‌صورت پیش‌فرض خاموش است تا جلوی SSRF (دسترسی به `127.0.0.1`، `10.x`، `172.16–31.x`، `192.168.x`، `::1` و …) گرفته شود؛ آدرس‌ها هنگام اتصال هم دوباره بررسی می‌شوند (ضد DNS-rebinding) و شکل‌های IPv6 نگاشت‌شده (مثل `[::ffff:7f00:1]`) هم تشخیص داده می‌شوند. فقط اگر به پنل اعتماد دارید و سرویس محلی دارید روشنش کنید.
- **همیشه مسدود (حتی با روشن بودن این گزینه):** آدرس‌های link-local (`169.254.0.0/16`، `fe80::/10`) و سرویس‌های Metadata ابری (`169.254.169.254`، `169.254.170.2`، `100.100.100.200`، `fd00:ec2::254`، `metadata.google.internal` …).
- اگر Base URL یک Provider دارای کلید را به دامنهٔ دیگری تغییر دهید، پنل پیش از ذخیره تأیید می‌گیرد که کلیدهای ذخیره‌شده به آدرس جدید فرستاده شوند (جلوگیری از نشت کلید).
- برای OpenRouter می‌توانید هدرهای `HTTP-Referer` و `X-Title` را در «هدرهای اختصاصی» اضافه کنید.

### Custom Provider (ارائه‌دهندهٔ سفارشی)

هر API دلخواهی را می‌توان بدون تغییر کد اضافه کرد. فرم Provider سه زبانه دارد (+ زبانهٔ Custom HTTP):

| زبانه | تنظیم | توضیح |
|---|---|---|
| عمومی | پروتکل | `OpenAI Compatible`، `Anthropic` (سازگار با Messages API)، `Gemini (Native)` یا `Custom HTTP` — انتخاب دستی است؛ دکمهٔ «تشخیص» اختیاری است |
| عمومی | یادداشت / توضیحات | متن آزاد؛ روی کارت Provider نمایش داده می‌شود |
| عمومی | مدل پیش‌فرض | با درخواست مدل به نام خود Provider (مثلاً `"model": "MyProvider"`) استفاده می‌شود؛ همچنین در تست اتصال و «پیام تست» |
| عمومی | Model IDهای دستی | هر خط یک مدل؛ برای سرویس‌هایی که لیست مدل ندارند |
| احراز هویت | روش ارسال کلید | `Bearer` / هدر سفارشی (نام + پیشوند اختیاری، مثل `api-key` یا `Token `) / پارامتر Query (مثل `?key=`) / بدون کلید |
| احراز هویت | هدرهای اختصاصی | همه رمزنگاری‌شده (AES-256-GCM) ذخیره می‌شوند؛ مقادیری که شبیه کلید/توکن هستند پس از ذخیره فقط ماسک‌شده (`••••abcd`) به پنل برمی‌گردند و با ذخیرهٔ دوباره عوض نمی‌شوند |
| مسیرها | مسیر Chat / Models / Embeddings | نسبت به Base URL (مثل `/v2/generate`)؛ `{{model}}` با شناسهٔ مدل جایگزین می‌شود. آدرس کامل، `//` و `..` پذیرفته نمی‌شوند |
| مسیرها | پارامترهای پیش‌فرض بدنه (JSON) | به همهٔ درخواست‌ها اضافه می‌شود (مقدار ارسالی کلاینت اولویت دارد)؛ مثل `{"top_k": 40}` |

**Custom HTTP** برای APIهایی که نه OpenAI‌اند نه Anthropic:

- **قالب درخواست**: یک JSON با Placeholderهای `{{model}}`، `{{messages}}`، `{{prompt}}` (آخرین پیام کاربر)، `{{system}}`، `{{conversation}}` (متن کل گفتگو)، `{{max_tokens}}`، `{{temperature}}`، `{{top_p}}`، `{{stream}}`، `{{stop}}`، `{{user}}`. اگر کل مقدار یک Placeholder باشد (`"max_len": "{{max_tokens}}"`) نوع واقعی (عدد/آرایه/Boolean) قرار می‌گیرد و اگر مقدار نداشته باشد آن کلید حذف می‌شود؛ داخل متن (`"Q: {{prompt}}"`) به‌صورت رشته درج می‌شود. Placeholder ناشناخته یا JSON نامعتبر هنگام ذخیره رد می‌شود.
- **نگاشت پاسخ** با مسیر JSON ساده (بدون اجرای کد): مسیر محتوا (الزامی، مثل `output.text` یا `choices[0].message.content`)، finish reason، توکن ورودی/خروجی، نام مدل، خطا؛ برای لیست مدل‌ها: مسیر آرایه + فیلد شناسه. `[*]` و `["کلید.نقطه‌دار"]` هم پشتیبانی می‌شوند.
- **Streaming**: `SSE` یا `NDJSON` با مسیر delta (و اختیاری finish/usage/مقدار پایان). اگر غیرفعال باشد، درخواست‌های `stream: true` کلاینت با پاسخ کامل جواب داده می‌شوند و ArshiaRouter آن را به SSE استاندارد OpenAI تبدیل می‌کند.
- اگر مسیر لیست مدل خالی باشد، «تست اتصال» یک درخواست واقعی کوچک به مدل پیش‌فرض (یا اولین مدل دستی) می‌فرستد.

نمونهٔ کامل (همان چیزی که تست پذیرش `tests/integration/customProvider.test.ts` از طریق Admin API می‌سازد):

```json
{
  "name": "آکمه Acme",
  "adapter": "custom-http",
  "baseUrl": "https://api.acme.example",
  "apiKey": "ACME_KEY",
  "options": {
    "authStyle": "header", "authHeaderName": "X-Acme-Token",
    "paths": { "chat": "/api/v2/engines/{{model}}/generate", "models": "/api/v2/catalog" },
    "defaultModel": "acme-small",
    "custom": {
      "requestTemplate": "{\"engine\":\"{{model}}\",\"input\":{\"conversation\":\"{{messages}}\",\"prompt\":\"{{prompt}}\"},\"params\":{\"max_len\":\"{{max_tokens}}\"},\"live\":\"{{stream}}\"}",
      "response": { "content": "output.text", "finishReason": "output.stop", "promptTokens": "meter.in", "completionTokens": "meter.out" },
      "models": { "listPath": "result.engines", "idField": "engine_id" },
      "stream": { "mode": "ndjson", "deltaPath": "piece", "finishReasonPath": "stop" }
    }
  }
}
```

پس از ذخیره، Custom Provider دقیقاً مثل بقیه کار می‌کند: `/v1/models`، `/v1/chat/completions` (Stream و غیر Stream)، Combo، Alias، Fallback، تست مدل، آمار، لاگ‌ها، Backup/Restore و ماندگاری پس از Restart. Custom HTTP فعلاً فقط `chat/completions` را پشتیبانی می‌کند (نه embeddings/تصویر/صوت).

**نمونهٔ واقعی بدون کلید — Pollinations:** الگوی «Pollinations» (پروتکل OpenAI Compatible، Base URL: `https://text.pollinations.ai/openai`، بدون API Key) را انتخاب کنید و مدل پیش‌فرض را `openai` بگذارید. سرویس رایگان است و محدودیت تقریباً یک درخواست در هر ۴۵ ثانیه دارد. اسکریپت `node tests/real/pollinations_check.mjs` همین مسیر را واقعی اجرا می‌کند.

### Google Gemini (Native API)

از 1.4.0، علاوه بر حالت OpenAI-compatible گوگل، Adapter اختصاصی **Gemini Native** وجود دارد:

- الگوی **«Google Gemini (Native API)»** — Base URL: `https://generativelanguage.googleapis.com/v1beta`، کلید از Google AI Studio. برای سرورهای واسط سازگار با Gemini از الگوی **«سفارشی (Gemini Native)»** استفاده کنید.
- کلید با هدر `x-goog-api-key` (یا در صورت انتخاب، پارامتر `?key=`) فرستاده می‌شود.
- فهرست مدل از `models.list` خوانده می‌شود (فقط مدل‌هایی که `generateContent` دارند؛ مدل‌های Embedding جدا دسته‌بندی می‌شوند). شناسهٔ مدل بدون پیشوند `models/` نمایش داده می‌شود.
- پشتیبانی: `generateContent` و `streamGenerateContent?alt=sse`، `systemInstruction`، تصویر (`inlineData`)، Function Calling (تبدیل JSON Schema ابزارها به Schema گوگل)، `tool_choice`، نتیجهٔ ابزار (`functionResponse`)، حفظ `thoughtSignature` در حلقه‌های ابزار، finish_reason و usage، و `/v1/embeddings` (batchEmbedContents).
- خطای `400 API_KEY_INVALID` گوگل به‌عنوان خطای احراز هویت شناخته می‌شود (Failover به کلید بعدی و Circuit Breaker).
- **توجه:** این Adapter بر اساس مستندات REST گوگل و با سرور شبیه‌ساز (`scripts/mock-llm.mjs`) و تست‌های خودکار بررسی شده است؛ با API واقعی گوگل (کلید واقعی) هنوز تست نشده است.

### تشخیص پروتکل و تست کامل Provider

**تشخیص پروتکل (اختیاری):** در فرم Provider کنار فهرست «پروتکل API» دکمهٔ **«تشخیص»** هست. ArshiaRouter با Base URL و کلیدی که وارد کرده‌اید، فهرست مدل هر پروتکل را واقعاً درخواست می‌کند (OpenAI با `Bearer`، Anthropic با `x-api-key` + `anthropic-version`، Gemini با `x-goog-api-key`)؛ هم روی آدرس همان‌طور که نوشته‌اید و هم با `/v1` یا `/v1beta`. پروتکل فقط وقتی تشخیص داده می‌شود که **شکل پاسخ** خودش برگردد — هرگز از روی نام Provider. انتخاب دستی همچنان پیش‌فرض است.

**تست کامل:** روی هر کارت Provider دکمهٔ **«تست کامل»** پنج بررسی واقعی انجام می‌دهد:

| بررسی | چه چیزی |
|---|---|
| اتصال + فهرست مدل | درخواست واقعی به مسیر مدل‌ها؛ پاسخ HTML یا JSON غیرفهرستی به‌عنوان خطا گزارش می‌شود (نه «موفق، ۰ مدل») |
| چت | یک درخواست کوچک واقعی به مدل پیش‌فرض/انتخابی |
| Stream | دریافت SSE و بررسی chunkها |
| Tool Calling | حلقهٔ دومرحله‌ای واقعی: فراخوانی ابزار ← ارسال نتیجه ← پاسخ نهایی |

برای هر بررسی زمان پاسخ، وضعیت HTTP، متن واقعی خطای سرویس، **دستهٔ خطا** و راهنمای فارسی نمایش داده می‌شود. نتیجهٔ آخرین تست کامل روی کارت Provider می‌ماند. تا پایان یک تست، تست دوم همان Provider پذیرفته نمی‌شود (409). در Admin API: `POST /api/admin/providers/:id/diagnose` و `POST /api/admin/providers/detect`.

**دسته‌های خطا** (در تست اتصال، تست کامل و تست مدل):

| دسته | معنی |
|---|---|
| `auth` | کلید نامعتبر/منقضی (401/403، یا 400 با پیام کلید نامعتبر مثل `API_KEY_INVALID`) |
| Hermes: «returned text/html instead of a JSON model list» یا 404 | به 1.4.0 به‌روزرسانی کنید (مسیرهای بدون `/v1`)، یا `/v1` را به Base URL اضافه کنید |
| Hermes با Pollinations یا سرویس کوچک: `HTTP 413` / «too large» | تعداد ابزارها را کم کنید: `hermes chat -t terminal` |
| تست کامل یک دستهٔ خطا نشان می‌دهد | جدول [دسته‌های خطا](#تشخیص-پروتکل-و-تست-کامل-provider) را ببینید |
| `model_not_found` | سرویس در دسترس است ولی این مدل را نمی‌شناسد |
| `base_url` | آدرس اشتباه (404، یا صفحهٔ HTML به‌جای API) |
| `protocol_mismatch` | پروتکل انتخاب‌شده با سرویس جور نیست (پاسخ غیر JSON، 405/415/501، فیلد ناشناخته) |
| `dns` / `connection_refused` / `timeout` / `tls` | نام دامنه پیدا نشد / پورت بسته / مهلت تمام شد / خطای گواهی |
| `ssrf_blocked` | آدرس داخلی/خصوصی یا Metadata مسدود شد (بخش امنیت) |
| `rate_limit` / `quota` | محدودیت نرخ (429) / اتمام اعتبار (402 یا 429 با پیام سهمیه) |
| `provider_down` | خطای 5xx یا قطع اتصال از سمت سرویس |
| `bad_request` / `unsupported` | درخواست نامعتبر / قابلیت (مثلاً Tool Calling) پشتیبانی نمی‌شود |

صفحهٔ مدل‌ها هم مدل‌های **«قابل اجرا در API»** را از مدل‌هایی که **«فقط فهرست»** هستند (گزارش‌شده ولی هنوز موفق تست نشده) جدا نشان می‌دهد.

### استفاده در Hermes Agent

[Hermes Agent](https://github.com/NousResearch/hermes-agent) (Nous Research) با هر Endpoint سازگار با OpenAI کار می‌کند. نسخهٔ 1.5.0 با **آخرین Hermes از شاخهٔ main (`vgit.990f92b`)** و مسیر واقعی کاربر — جادوگر تعاملی `hermes model` — آزموده شده است: دیدن فهرست مدل‌ها، انتخاب مدل، پیام ساده، گفتگوی چندنوبتی، Stream، فراخوانی واقعی ابزار (`terminal`)، تعویض مدل وسط گفتگو با `/model` و مدل دستی که در فهرست نیست.

#### راه‌اندازی با جادوگر (پیشنهادی)

۱. در پنل ArshiaRouter یک **کلید API** بسازید (صفحهٔ «کلیدهای API») و Providerهایتان را اضافه و «همگام‌سازی مدل‌ها» را بزنید.
۲. اجرا کنید:

```bash
hermes model
```

۳. در فهرست Providerها گزینهٔ **Custom endpoint (enter URL manually)** را انتخاب کنید (نزدیک انتهای فهرست).
۴. `API base URL`: آدرس ArshiaRouter با `/v1`، مثلاً `https://router.example.com/v1` (بدون `/v1` هم کار می‌کند؛ Hermes خودش امتحان می‌کند).
۵. `API key`: کلید `ar-…` ساخته‌شده در پنل.
۶. باید پیام `Verified endpoint via …/v1/models (N model(s) visible)` را ببینید.
۷. `Select API compatibility mode`: فقط Enter (Auto-detect) یا ۲ (Chat Completions).
۸. از فهرست `Available models` شماره یا نام مدل را وارد کنید. هر مدل با چند شناسه دیده می‌شود: `slug/model` (بدون فاصله، مثلاً `llms-relay/gpt-4o`)، `نام Provider/model` و شناسهٔ خام. شناسهٔ `slug/…` را انتخاب کنید.
۹. `Context length`: اگر Provider مقدار `context_length` را منتشر کند، ArshiaRouter آن را در `/v1/models` می‌گذارد و Hermes خودکار تشخیص می‌دهد؛ وگرنه عدد واقعی مدل را وارد کنید (یا در پنل روی مدل «Context» را تنظیم کنید). مقدار پیش‌فرض Hermes ۲۵۶K است و برای مدل‌های کوچک باعث خطای «context too large» می‌شود.
۱۰. نام نمایشی را Enter بزنید. منوی Reasoning effort را می‌توانید رد کنید (Esc).

نتیجه در `~/.hermes/config.yaml`:

```yaml
model:
  default: llms-relay/gpt-4o-mini       # یا نام یک Combo
  provider: custom
  base_url: https://router.example.com/v1
  api_key: ${HERMES_CUSTOM_…_API_KEY}   # خود کلید در ~/.hermes/.env ذخیره می‌شود
custom_providers:
  - name: Router.example.com
    base_url: https://router.example.com/v1
    key_env: HERMES_CUSTOM_…_API_KEY
```

#### مدل دستی (که در فهرست نیست)

از 1.5.0 شناسه‌ای که در هیچ Provider ثبت نشده رد نمی‌شود: بدون تغییر به Providerهای فعال به ترتیب اولویت فرستاده می‌شود و اگر یکی «مدل وجود ندارد» برگرداند (404 یا 400/422 با این مضمون) سراغ بعدی می‌رود. این رفتار در «مسیریابی ← مدل ناشناخته» قابل تغییر است: «همه»، «فقط یک Provider» یا «رد (404)». برای مشخص کردن Provider می‌توانید `نام‌Provider/شناسه` بفرستید (مثلاً `pollinations/openai`). در Hermes: `hermes -m my-model …` یا داخل گفتگو `/model my-model` (Hermes هشدار «not found in listing» می‌دهد ولی می‌پذیرد).

#### پارامترهایی که Providerها رد می‌کنند

Hermes به‌طور پیش‌فرض فیلدهایی مثل `reasoning_effort` و `stream_options` می‌فرستد. بسیاری از رله‌های سازگار با OpenAI (vLLM با `extra=forbid`، برخی رله‌های رایگان) به فیلد ناشناخته `400 Unrecognized request argument` یا `422 Extra inputs are not permitted` می‌دهند — همان Provider در Polydev کار می‌کند چون Polydev این فیلدها را نمی‌فرستد. ArshiaRouter از 1.5.0:
- فیلدی را که Provider با 400/422 نام ببرد حذف و درخواست را یک بار دیگر می‌فرستد و تا ۶ ساعت برای همان Provider/مدل به خاطر می‌سپارد (فیلدهای اصلی مثل `messages` و `tools` هرگز حذف نمی‌شوند)؛
- فیلدهای مخصوص OpenRouter (`provider`، `transforms`، `route`، `plugins`) را به سرورهای دیگر نمی‌فرستد؛
- در فرم Provider (تب پیشرفته): «پارامترهایی که هرگز ارسال نشوند»، «پارامترهای اجباری (JSON)»، Retry اختصاصی و مسیر Responses.

#### عیب‌یابی Hermes

| علامت | علت | راه‌حل |
|---|---|---|
| `could not verify this endpoint` در جادوگر | آدرس یا کلید اشتباه، یا Proxy | `curl -H "Authorization: Bearer ar-…" https://router.example.com/v1/models` را امتحان کنید؛ روی همان سیستم `NO_PROXY=127.0.0.1,localhost` |
| `0 model(s) visible` | مدل‌های Provider همگام نشده‌اند یا کلید API به مدل‌های خاصی محدود است | خطای «دریافت مدل‌ها» روی کارت Provider را ببینید و «دریافت مدل‌ها» را بزنید؛ «مدل‌های مجاز» کلید را بررسی کنید |
| `Model names cannot contain spaces` | نام Provider فاصله دارد | شناسهٔ `slug/…` (بدون فاصله) را از فهرست انتخاب کنید |
| `model_not_found` برای مدل دستی | تنظیم «مدل ناشناخته» روی «رد» است | آن را «همه» کنید یا `provider/model` بفرستید |
| `upstream_invalid_request: Unrecognized request argument …` | Provider فیلدی را نمی‌پذیرد که خودکار تشخیص داده نشد | نام فیلد را در «پارامترهایی که هرگز ارسال نشوند» بنویسید |
| `conversation has grown too large` / `HTTP 413` | سقف کوچک Provider (مثلاً Pollinations رایگان: ۱۶٬۰۰۰ نویسه) در برابر ده‌ها ابزار پیش‌فرض Hermes | `hermes -t terminal …` (فقط ابزارهای لازم) یا Provider بزرگ‌تر؛ Context درست مدل را تنظیم کنید |
| `Context length: not detected — using the default 256K` | Provider طول Context منتشر نمی‌کند | در جادوگر عدد واقعی را بدهید یا در پنل روی مدل تنظیم کنید |
| HTTP 404 با Base URL بدون `/v1` (نسخه‌های قبل از 1.4.0) | مسیرهای ریشه وجود نداشت | به آخرین نسخه به‌روزرسانی کنید |
| Provider تازه اضافه شده ولی مدل‌هایش در `/model` در Hermes نیست | Hermes فهرست مدل‌ها را تا **۱ ساعت** روی دیسک کش می‌کند (`~/.hermes/provider_models_cache.json`) | داخل گفتگو `/model --refresh` (پایین ↓) |
| `⚠ Model switch to … failed (model_resolution_failed); staying on …` هنگام تایپ `/model شناسه` | باگ Hermes: نام Provider سفارشی فاصله/پرانتز دارد (مثلاً `Local (127.0.0.1:3000)` که خود جادوگر می‌سازد) | مدل را از فهرست `/model` انتخاب کنید، یا در `~/.hermes/config.yaml` زیر `custom_providers` مقدار `name:` را بدون فاصله کنید (مثلاً `name: arshiarouter`) |

- شناسهٔ مدل دقیقاً همان‌طور که در `/v1/models` آمده به Provider می‌رسد (حتی با `/` و `:`، مثل `MyProvider/vendor/model:free`).
- Hermes به‌صورت پیش‌فرض Stream می‌کند؛ ArshiaRouter برای Providerهای بدون Stream هم SSE استاندارد برمی‌گرداند.
- اگر ArshiaRouter و Hermes روی یک سیستم هستند، `http://127.0.0.1:3000/v1` کافی است.

#### Provider جدید در Hermes دیده نمی‌شود

**علت (آزموده با Hermes `vgit.9efc376`):** ArshiaRouter مدل‌های Provider جدید را بلافاصله در `/v1/models` می‌گذارد (از 1.5.1 حتی بدون زدن «دریافت مدل‌ها»، در پس‌زمینه، و با `Cache-Control: no-store`). اما **خود Hermes** فهرست مدل‌های هر Endpoint را در فایل `~/.hermes/provider_models_cache.json` ذخیره می‌کند و تا **۱ ساعت** همان را نشان می‌دهد؛ بعد از ۱ ساعت هم اولین باز کردن `/model` هنوز فهرست قدیمی را نشان می‌دهد و فقط در پس‌زمینه تازه می‌کند (بار دوم فهرست جدید می‌آید). هیچ تنظیمی در Router این کش را دور نمی‌زند.

**راه‌حل — بعد از افزودن Provider در پنل:**
1. در پنل روی کارت Provider مطمئن شوید «دریافت مدل‌ها (خودکار): … جدید» سبز است (اگر قرمز است، خطا را رفع و «دریافت مدل‌ها» را بزنید).
2. داخل گفتگوی Hermes بنویسید:
   ```
   /model --refresh
   ```
   پیام `Cleared model picker cache. Refreshing...` می‌آید و فهرست با مدل‌های جدید باز می‌شود؛ Provider را با Enter و مدل را از فهرست انتخاب کنید.
3. بیرون از گفتگو هم می‌شود: `hermes model --refresh` (کش را پاک می‌کند و جادوگر را باز می‌کند؛ اگر فقط پاک کردن کش لازم است با Esc خارج شوید) یا پاک کردن فایل:
   ```bash
   rm ~/.hermes/provider_models_cache.json
   ```
   (اگر `HERMES_HOME` را عوض کرده‌اید، فایل در همان پوشه است.) طبق کد Hermes، در Telegram/Discord (gateway) و TUI هم `/model --refresh` پشتیبانی می‌شود (در این بررسی فقط CLI کلاسیک اجرا شد).
4. بدون Refresh هم می‌توانید مستقیم تایپ کنید: `/model شناسهٔ-مدل` (مثلاً `/model my-provider/model-x`)؛ Hermes شناسه‌ای را که در فهرست کش‌شده‌اش نیست با هشدار می‌پذیرد و ArshiaRouter آن را مسیریابی می‌کند.

> اگر تایپ `/model شناسه` با `model_resolution_failed` رد شد (معمولاً بعد از Refresh)، نام Provider سفارشی در Hermes فاصله یا پرانتز دارد — باگ خود Hermes است. از فهرست `/model` انتخاب کنید یا در `~/.hermes/config.yaml` بخش `custom_providers` مقدار `name:` را به نامی بدون فاصله مثل `arshiarouter` تغییر دهید. Default مدل (`model.default`، مثلاً Combo `Llm`) تغییری نمی‌کند.

### افزودن پروتکل/Adapter جدید (توسعه‌دهندگان)

هر پروتکل یک ماژول است: فایلی در `server/src/adapters/` که رابط `ProviderAdapter` (`server/src/adapters/types.ts`) را پیاده‌سازی کند (ساخت درخواست، تبدیل پاسخ، مترجم Stream، دریافت مدل‌ها) و **یک خط** در آرایهٔ `BUILTIN_ADAPTERS` در `server/src/adapters/registry.ts`. پنل، Admin API، Gateway، موتور مسیریابی، تست سلامت، تست مدل و Backup همه از همین رجیستری می‌خوانند. برای مسیرها/احراز هویت/پارامترهای سفارشی از توابع `server/src/adapters/common.ts` استفاده کنید. `anthropic.ts`، `gemini.ts` و `customHttp.ts` نمونه‌های کامل‌اند.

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

**Refresh مدل‌ها:** پنل → مدل‌ها → «Refresh مدل‌ها» فهرست را دوباره از `/v1/models` همهٔ Providerهای فعال می‌خواند و مدل‌های جدید را اضافه می‌کند. «همگام‌سازی کامل» علاوه بر آن مدل‌های **خودکاری** را که Provider دیگر گزارش نمی‌کند حذف می‌کند (مدل‌های دستی دست نمی‌خورند). ستون «دسترسی» نتیجهٔ آخرین تست واقعی هر مدل است.

---

## تست مدل‌ها (Model Testing)

پنل → **تست مدل‌ها**:

1. یک یا چند مدل را انتخاب کنید (یا در صفحهٔ مدل‌ها دکمهٔ ▶ کنار هر مدل یا «تست دسترسی» برای انتخاب‌شده‌ها).
2. نوع درخواست: خودکار، چت، چت Stream یا Embedding؛ در صورت نیاز متن آزمایشی و حداکثر توکن.
3. «تست» را بزنید. برای هر مدل یک **درخواست واقعی** مستقیماً به همان Provider (با اولین کلید فعال آن) ارسال می‌شود؛ مسیریابی و Fallback در تست دخالت ندارند.

نتیجه شامل این موارد است و در تاریخچه ذخیره می‌شود:

| فیلد | توضیح |
|---|---|
| نتیجه | موفق (HTTP 2xx و پاسخ معتبر) / پاسخ نامعتبر (مثلاً `choices` یا embedding خالی) / ناموفق |
| وضعیت HTTP | کد واقعی پاسخ Provider |
| زمان پاسخ / اولین بایت | میلی‌ثانیه |
| خطای API | پیام خطای Provider؛ کلید و هر رشتهٔ شبیه کلید پیش از نمایش/ذخیره حذف می‌شود |
| Token Usage | فقط اگر Provider گزارش کند |
| مدل پاسخ‌دهنده | فیلد `model` پاسخ |

تست‌ها اعتبار حساب Provider شما را مصرف می‌کنند. تاریخچهٔ تست‌ها طبق «مدت نگهداری تاریخچه» پاک‌سازی می‌شود.

---

## Combo Models

Combo یک نام است که پشت آن فهرستی **مرتب** از مدل‌ها قرار دارد؛ اولی مدل اصلی و بقیه جایگزین‌ها هستند:

```
Combo: smart
  1. openai/gpt-4o           (اصلی)
  2. openrouter/claude-3.5   (جایگزین ۱)
  3. groq/llama-3.1-70b      (جایگزین ۲)
```

**ساخت:** پنل → **Combo Models** → «Combo جدید» → نام (حروف انگلیسی، عدد، `. _ - :`)، مدل‌ها به ترتیب اولویت (از مدل‌های فعال یا Aliasها؛ با دکمه‌های بالا/پایین مرتب کنید)، و در صورت نیاز:

- **Retry روی هر مدل:** تعداد تلاش دوباره روی همان مدل برای خطاهای موقت (خالی = پیش‌فرض Router)
- **Timeout هر تلاش:** حداکثر انتظار تا دریافت هدر پاسخ (خالی = پیش‌فرض Provider/Router)
- **سیاست Failover:**
  - *استاندارد*: روی Timeout، 5xx، 429، اتمام اعتبار، خطای کلید و 404 به مدل بعدی می‌رود؛ خطای 4xx درخواست متوقف می‌شود
  - *هر خطا*: حتی روی 4xx (مثلاً context بیش از حد برای یک مدل) مدل بعدی امتحان می‌شود
  - *بدون Failover*: فقط مدل اصلی (با Retry و کلیدهای همان Provider)

**استفاده:** نام Combo را به‌جای نام مدل بفرستید:

```bash
curl http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer ar-YOUR_KEY" -H "Content-Type: application/json" \
  -d '{"model":"smart","messages":[{"role":"user","content":"سلام"}]}'
```

هدرهای `x-arshiarouter-combo`، `x-arshiarouter-provider` و `x-arshiarouter-model` مدل نهایی را نشان می‌دهند. Comboهای فعال در `GET /v1/models` با `owned_by: "arshiarouter-combo"` فهرست می‌شوند. محدودیت «مدل‌های مجاز» کلیدهای API روی نام Combo اعمال می‌شود.

**تست و تاریخچه:** دکمهٔ «تست» یک درخواست واقعی از همان مسیر `/v1/chat/completions` اجرا می‌کند و مدل نهایی، تعداد تلاش‌ها و مسیر کامل (هر Provider/مدل با کد و زمان) را نشان می‌دهد. همهٔ اجراها (API و تست) در «تاریخچهٔ اجرای Comboها» با فیلتر Combo، نتیجه و منبع ذخیره می‌شوند. در Streaming، تغییر مدل فقط تا پیش از ارسال اولین بایت ممکن است.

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

**هدرهای پاسخ:** `x-arshiarouter-provider`، `x-arshiarouter-model`، `x-arshiarouter-attempts` و برای Comboها `x-arshiarouter-combo`.

**سلامت سرویس:** `GET /health` (یا `/v1/health`) بدون کلید: `{"status":"ok|degraded|down|no_providers", ...}`.

**Embeddings:**

```bash
curl http://localhost:3000/v1/embeddings -H "Authorization: Bearer ar-YOUR_KEY" \
  -H "Content-Type: application/json" -d '{"model":"openai/text-embedding-3-small","input":"سلام"}'
```

**کدهای خطای رایج:**

| HTTP | code | معنی |
|---|---|---|
| 401 | `missing_api_key` / `invalid_api_key` / `api_key_revoked` / `api_key_expired` | مشکل کلید |
| 403 | `model_not_allowed` | مدل برای این کلید مجاز نیست |
| 404 | `model_not_found` | مدل، Alias یا Combo تعریف نشده (یا Combo غیرفعال است) |
| 400 | `streaming_disabled` | Streaming در تنظیمات Router خاموش است |
| 429 | `rate_limit_exceeded` / `daily_limit_exceeded` / `usage_limit_exceeded` | محدودیت کلید |
| 400 | `upstream_invalid_request` | درخواست نامعتبر از نظر Provider (بدون Failover) |
| 502/503/504 | `all_providers_failed` / `no_available_provider` | همهٔ مسیرها ناموفق یا در دسترس نیستند |

---

## مسیریابی و Failover

برای هر درخواست:

1. **Resolve:** Combo → Alias → `provider/model` → نام مدل در همهٔ Providerها → عبور مستقیم به `provider/هر-مدلی` (اگر Provider وجود داشته باشد) → زنجیرهٔ مدل‌های جایگزین.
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
- همهٔ پارامترها در پنل → **تنظیمات → Router و Routing** قابل تنظیم‌اند. «پیش‌نمایش مسیر» ترتیب دقیق کاندیداها و دلیل کنار گذاشتن هرکدام را نشان می‌دهد.

---

## تنظیمات

پنل → **تنظیمات**:

- **عمومی و دسترسی:** نام نمونه، الزام کلید API، اجازهٔ آدرس‌های محلی، مدت نگهداری تاریخچه (درخواست‌ها، اجرای Comboها و تست مدل‌ها؛ هر ساعت و بلافاصله پس از تغییر پاک‌سازی می‌شود) و گزارش‌ها، مدت اعتبار نشست، محدودیت درخواست پنل و `/v1` به ازای IP، حداکثر حجم درخواست (پس از راه‌اندازی مجدد)، Originهای مجاز CORS
- **Router و Routing:** استراتژی پیش‌فرض Routing، **مدل پیش‌فرض** (برای درخواست‌های بدون `model` یا با `default`/`auto`؛ می‌تواند Combo باشد)، روشن/خاموش کردن **Streaming**، Retry، Timeout (اتصال، پاسخ، سکوت Stream)، Circuit Breaker، زمان‌های استراحت، بررسی سلامت، پیش‌نمایش مسیر و وضعیت زندهٔ کاندیداها
- **امنیت حساب:** تغییر رمز (سایر نشست‌ها بسته می‌شوند)، مشاهده و بستن نشست‌ها
- **سیستم و پشتیبان — اطلاعات سیستم:** نسخه، حافظه، حجم دیتابیس، پاک‌سازی دستی داده‌های قدیمی
- **پشتیبان‌گیری و بازیابی**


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
- **SSRF:** فقط http/https، رد آدرس‌های خصوصی/loopback (مگر با گزینهٔ «اجازهٔ آدرس‌های محلی/خصوصی»)، رد **همیشگی** link-local و Metadata ابری (حتی با آن گزینه)، تشخیص شکل‌های IPv4 نگاشت‌شده در IPv6، بررسی IP مقصد در لحظهٔ اتصال (مقاوم در برابر DNS rebinding)، عدم دنبال کردن redirect
- جداسازی کلیدها: کلید هر Provider فقط به آدرس همان Provider فرستاده می‌شود؛ تغییر دامنهٔ Base URL نیاز به تأیید دارد؛ کلید خام و هدرهای مخفی در هیچ پاسخ Admin API و خروجی Backup برنمی‌گردند
- بیش از ۶۰ کلید API نامعتبر از یک IP در دقیقه ← `429 too_many_auth_failures`
- محدودیت نرخ برای پنل و (اختیاری) برای `/v1`؛ CORS پیش‌فرض بسته
- هدرهای امنیتی (CSP، `X-Frame-Options`، `nosniff`، `Referrer-Policy`)؛ حذف خودکار رشته‌های شبیه کلید از لاگ‌ها

---

## عیب‌یابی

| مشکل | راه‌حل |
|---|---|
| «پوشهٔ داده قابل نوشتن نیست» | به کاربر اجراکنندهٔ برنامه اجازهٔ نوشتن در پوشهٔ برنامه بدهید یا با `DATA_DIR` مسیر دیگری انتخاب کنید |
| «پایگاه داده در حال استفاده توسط پروسهٔ دیگری است» | فقط یک نمونه اجرا کنید؛ اگر پروسهٔ دیگری نیست فایل `data/arshiarouter.db.lock` را حذف کنید |
| «فایل …-wal وجود دارد» روی Node 20 | دیتابیس آخرین بار با Node 22 باز بوده و درست بسته نشده؛ یک بار با Node 22.13+ اجرا و متوقف کنید |
| پنل زیر زیرمسیر سفید است یا API خطای 404 می‌دهد | `BASE_PATH` را دقیقاً برابر زیرمسیر Application URL بگذارید و Restart کنید |
| صفحه «Panel is not built» نشان می‌دهد | پوشهٔ `public/` از ZIP کامل Extract نشده؛ دوباره Extract کنید (در اجرای سورس: `npm run build`) |
| کنسول فقط `0.0.0.0` نشان می‌دهد / آدرس پنل را نمی‌دانم (نسخهٔ 1.0.0) | به 1.0.1 یا بالاتر به‌روزرسانی کنید؛ خط «آدرس پنل:» در کنسول آدرس کامل را نشان می‌دهد |
| آدرس پنل در کنسول `127.0.0.1` است | IP عمومی پیدا نشد؛ `DOMAIN` یا `PUBLIC_BASE_URL` را تنظیم کنید |
| روی Bot-Hosting/Pterodactyl پنل باز نمی‌شود | متغیر `PORT` (و `PORT=` در `.env`) را حذف کنید تا `SERVER_PORT` هاست استفاده شود؛ در کنسول خط «Port: … (from SERVER_PORT)» را ببینید |
| توکن راه‌اندازی را ندارم | خروجی کنسول یا فایل `data/setup-token.txt`؛ یا با `ADMIN_USERNAME`/`ADMIN_PASSWORD` اجرا کنید |
| رمز مدیر را فراموش کرده‌ام | سرویس را متوقف کنید، با `sqlite3 data/arshiarouter.db "DELETE FROM admins; DELETE FROM sessions;"` حساب را حذف و دوباره راه‌اندازی کنید (سایر داده‌ها حفظ می‌شوند) |
| «دسترسی به آدرس‌های داخلی/خصوصی غیرفعال است» | برای Providerهای محلی، در تنظیمات «اجازهٔ آدرس‌های محلی» را روشن کنید |
| `model_not_found` | در صفحهٔ مدل‌ها «دریافت مدل‌ها» را بزنید یا مدل/Alias را تعریف کنید؛ یا از `provider/model` استفاده کنید |
| `no_available_provider` | Provider/کلید غیرفعال، Circuit باز یا در حال استراحت است؛ «پیش‌نمایش مسیر» دلیل را نشان می‌دهد؛ «بازنشانی سلامت» را امتحان کنید |
| Stream یکجا می‌رسد | در reverse proxy بافر را خاموش کنید (`proxy_buffering off;`) |
| توکن‌ها «≈» (تخمینی) نمایش داده می‌شوند | Provider در Stream اطلاعات usage نفرستاده؛ گزینهٔ «درخواست usage در Stream» را روشن نگه دارید |
| کلیدهای Provider پس از انتقال کار نمی‌کنند | `secret.key` (یا همان `ARSHIA_SECRET_KEY`) را هم منتقل کنید، یا از Backup با رمز استفاده کنید |
| به‌روزرسانی: «مخزن یا ریلیز پیدا نشد» / 404 | نام مخزن (`arshia8058/ArshiaRouter`) را بررسی کنید؛ مخزن اصلی عمومی است و توکن لازم ندارد. فقط برای فورک خصوصی [توکن اختیاری](#توکن-github-اختیاری) بسازید |
| به‌روزرسانی: «سقف درخواست GitHub» | بدون توکن ۶۰ درخواست در ساعت برای هر IP؛ کمی بعد دوباره تلاش کنید یا [توکن اختیاری](#توکن-github-اختیاری) ذخیره کنید |
| به‌روزرسانی: «اتصال سرور به GitHub برقرار نشد» | فایل ZIP را از Releases دانلود و در کارت به‌روزرسانی «نصب از فایل ZIP» بارگذاری کنید |
| بعد از نصب، برنامه بالا نیامد (ناظر خاموش یا Passenger) | برنامه را از پنل هاست Start/Restart کنید؛ اگر نسخهٔ جدید خطا می‌دهد `node index.js --rollback` |
| «پوشهٔ برنامه قابل نوشتن نیست» در کارت به‌روزرسانی | به کاربر اجراکننده اجازهٔ نوشتن در پوشهٔ برنامه بدهید یا ZIP را دستی Extract کنید |
| جزئیات خطا | پنل → گزارش‌ها و درخواست‌ها، یا خروجی کنسول سرویس |

---

## توسعه و تست

```bash
npm run typecheck   # بررسی نوع سرور و پنل
npm test            # تست‌های واحد و یکپارچه (vitest) با درایور پیش‌فرض
npm run test:all    # همهٔ تست‌ها یک بار با sql.js و یک بار با node:sqlite
npm run dev:web     # اجرای پنل در حالت توسعه (proxy به سرور روی پورت 3000)
npm run package     # ساخت release/ArshiaRouter-v<version>.zip
node scripts/smoke-release.mjs   # تست ZIP واقعی: Extract در پوشهٔ خالی، اجرا بدون node_modules، setup، چت، Restart
node scripts/e2e-update.mjs      # (پس از npm run package) تست کامل به‌روزرسان با ZIP و پروسهٔ واقعی و GitHub شبیه‌سازی‌شده
python3 tests/ui/mobile_forms.py # (پس از npm run build) شبیه‌سازی موبایل/لمسی: تایپ طولانی در همهٔ فیلدهای ۶ دیالوگ با باز شدن کیبورد و Pollهای دوره‌ای؛ فوکوس نباید از دست برود
node scripts/mock-llm.mjs        # سرور شبیه‌ساز OpenAI/Anthropic/Gemini با حلقهٔ ابزار واقعی برای تست دستی (مثلاً با Hermes)
python3 tests/ui/ui_check.py     # (پس از npm run build) همهٔ صفحات + دیالوگ Custom Provider در Chromium بی‌سر در عرض 390 و 1366: بدون خطای کنسول و اسکرول افقی + اسکرین‌شات
```

**انتشار نسخه:** نسخه را در `package.json` بالا ببرید، commit کنید و تگ `vX.Y.Z` را push کنید. GitHub Actions (`.github/workflows/release.yml`) تست‌ها را روی Node 20 و 22 اجرا می‌کند، ZIP را می‌سازد، آن را روی Node 20 (sql.js) و 22 (node:sqlite و sql.js) تست می‌کند و به Release همان تگ ضمیمه می‌کند.

تست‌ها یک سرور upstream شبیه‌سازی‌شدهٔ سازگار با OpenAI/Anthropic راه می‌اندازند و Combo (Failover، Retry، Timeout، سیاست‌ها، Stream، تاریخچه)، تست واقعی مدل‌ها، Streaming، Failover، Retry، Circuit Breaker، Timeout، کلیدهای API و محدودیت‌ها، هم‌زمانی، ماندگاری پس از Restart، Backup/Restore، امنیت (CSRF، Brute Force، SSRF، SQL Injection)، Adapter Anthropic و Custom Provider (یک API کاملاً جدید با شکل غیر OpenAI، مسیر و هدر احراز هویت سفارشی، از طریق Admin API تا `/v1/chat/completions` با کلید `ar-` و SDK رسمی `openai`) را بررسی می‌کنند.

ساختار پروژه:

```
server/src/   بک‌اند (Fastify)، موتور مسیریابی، Adapterها، دیتابیس (db/driver.ts: node:sqlite / sql.js)
scripts/      ساخت ZIP انتشار و تست دود آن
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
