# نصب ArshiaRouter

این پوشه نسخهٔ آمادهٔ اجراست: نه `npm install` لازم است، نه build، نه Docker. فقط Node.js نسخهٔ ۲۰ یا جدیدتر.

## هاست اشتراکی (cPanel / DirectAdmin — «Setup Node.js App»)
1. در پنل هاست یک Node.js App بسازید (Node 20 یا بالاتر؛ ۲۲ پیشنهاد می‌شود). Application root را یک پوشه مثل `arshiarouter` بگذارید و Application URL را دامنه یا زیرمسیر دلخواه.
2. فایل ZIP را در همان پوشه آپلود و Extract کنید (فایل `index.js` باید مستقیم داخل پوشه باشد).
3. Application startup file را `index.js` بگذارید.
4. اگر برنامه روی زیرمسیر است (مثلاً `example.com/router`) متغیر محیطی `BASE_PATH=/router` را اضافه کنید.
5. Start / Restart را بزنید. زدن «Run NPM Install» لازم نیست (اگر بزنید هم مشکلی ندارد).
6. توکن راه‌اندازی اولیه در فایل `data/setup-token.txt` ذخیره می‌شود؛ آن را با File Manager باز کنید و در پنل وارد کنید.

## سرور مجازی (VPS)
```bash
unzip ArshiaRouter-v*.zip -d arshiarouter && cd arshiarouter
node index.js            # یا: PORT=8080 node index.js
```
برای اجرای دائمی: `pm2 start index.js --name arshiarouter` یا یک سرویس systemd.

## به‌روزرسانی
ZIP نسخهٔ جدید را روی همان پوشه Extract کنید (Overwrite) و برنامه را Restart کنید. پوشهٔ `data/` داخل ZIP نیست و دست نمی‌خورد. قبل از به‌روزرسانی از `data/` نسخهٔ پشتیبان بگیرید.

## نکته‌ها
- تنظیمات اختیاری در `.env.example` توضیح داده شده‌اند (می‌توانید آن را به `.env` تغییر نام دهید).
- روی Node 22.13 به بعد از SQLite داخلی Node استفاده می‌شود؛ روی Node 20 از sql.js (WebAssembly). فایل دیتابیس در هر دو یکی است.
- فقط یک نمونه (instance) از برنامه اجرا کنید.
