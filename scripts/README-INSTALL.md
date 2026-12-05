# نصب ArshiaRouter

این پوشه نسخهٔ آمادهٔ اجراست: نه `npm install` لازم است، نه build، نه Docker. فقط Node.js نسخهٔ ۲۰ یا جدیدتر.

## هاست اشتراکی (cPanel / DirectAdmin — «Setup Node.js App»)
1. در پنل هاست یک Node.js App بسازید (Node 20 یا بالاتر؛ ۲۲ پیشنهاد می‌شود). Application root را یک پوشه مثل `arshiarouter` بگذارید و Application URL را دامنه یا زیرمسیر دلخواه.
2. فایل ZIP را در همان پوشه آپلود و Extract کنید (فایل `index.js` باید مستقیم داخل پوشه باشد).
3. Application startup file را `index.js` بگذارید.
4. اگر برنامه روی زیرمسیر است (مثلاً `example.com/router`) متغیر محیطی `BASE_PATH=/router` را اضافه کنید.
5. Start / Restart را بزنید. زدن «Run NPM Install» لازم نیست (اگر بزنید هم مشکلی ندارد).
6. توکن راه‌اندازی اولیه در فایل `data/setup-token.txt` ذخیره می‌شود؛ آن را با File Manager باز کنید و در پنل وارد کنید.

## Pterodactyl / Bot-Hosting (هاست‌های بات و Node)
1. ZIP را در File Manager آپلود و Extract کنید تا `index.js` در پوشهٔ اصلی باشد. Main/Startup file را `index.js` بگذارید.
2. Start را بزنید. **پورت خودکار است** (از `SERVER_PORT` هاست)؛ `PORT` را تنظیم نکنید.
3. چند ثانیه بعد کنسول «آدرس پنل:» (مثلاً `http://185.244.12.34:25087/`) و «توکن راه‌اندازی» را چاپ می‌کند. آن آدرس را باز کنید و با توکن حساب مدیر را بسازید.
4. اگر دامنه دارید `DOMAIN=example.com` یا `PUBLIC_BASE_URL=https://example.com` را در Variables/Startup یا فایل `.env` بگذارید. اگر کنسول `127.0.0.1` نشان داد، یعنی IP عمومی پیدا نشد و باید یکی از این دو را تنظیم کنید.

## سرور مجازی (VPS)
```bash
unzip ArshiaRouter-v*.zip -d arshiarouter && cd arshiarouter
node index.js            # یا: PORT=8080 node index.js
```
آدرس کامل پنل و API چند ثانیه بعد در کنسول چاپ می‌شود. برای اجرای دائمی: `pm2 start index.js --name arshiarouter` یا یک سرویس systemd.

## به‌روزرسانی
از نسخهٔ 1.3.0: پنل → **تنظیمات ← سیستم و به‌روزرسانی** ← «بررسی به‌روزرسانی» ← «نصب». پشتیبان‌گیری (`data/backups/`)، جایگزینی فایل‌ها و راه‌اندازی مجدد خودکار است و `data/` و `.env` دست نمی‌خورند. مخزن عمومی است و **توکن لازم نیست**؛ توکن GitHub (Fine-grained فقط‌خواندنی، در همان بخش یا متغیر `UPDATE_GITHUB_TOKEN`) اختیاری است و فقط برای فورک خصوصی یا بالا بردن سقف ۶۰ درخواست در ساعتِ بدون توکن لازم می‌شود. بدون دسترسی به GitHub، فایل ZIP را در همان کارت بارگذاری کنید.
بازگشت: دکمهٔ «بازگشت» در همان کارت، یا `node index.js --rollback` (وقتی برنامه بالا نمی‌آید).
روش دستی (نسخه‌های قدیمی‌تر از 1.3.0): ZIP نسخهٔ جدید را روی همان پوشه Extract کنید (Overwrite) و برنامه را Restart کنید. پوشهٔ `data/` داخل ZIP نیست و دست نمی‌خورد.

## متغیرهای مهم
| متغیر | توضیح |
|---|---|
| `PORT` | پورت (اولویت اول)؛ روی cPanel/Passenger خود هاست می‌دهد |
| `SERVER_PORT` | پورت Pterodactyl/Bot-Hosting؛ اگر `PORT` نباشد استفاده می‌شود (پیش‌فرض نهایی 3000) |
| `HOST` | آدرس گوش دادن، پیش‌فرض `0.0.0.0` |
| `DOMAIN` / `PUBLIC_BASE_URL` / `FORCE_HOST` | آدرس عمومی که در کنسول و پنل نشان داده می‌شود |
| `PUBLIC_IP_DISCOVERY=false` | غیرفعال کردن تشخیص خودکار IP عمومی |
| `BASE_PATH` | زیرمسیر، مثل `/router` |

## نکته‌ها
- آدرس پنل و Base URL برای کلاینت‌ها (`…/v1`) در داشبورد پنل («آدرس اتصال») با دکمهٔ کپی هم هست.
- تنظیمات اختیاری در `.env.example` توضیح داده شده‌اند (می‌توانید آن را به `.env` تغییر نام دهید).
- روی Node 22.13 به بعد از SQLite داخلی Node استفاده می‌شود؛ روی Node 20 از sql.js (WebAssembly). فایل دیتابیس در هر دو یکی است.
- فقط یک نمونه (instance) از برنامه اجرا کنید.
