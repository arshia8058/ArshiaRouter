import fs from 'node:fs';
import path from 'node:path';

/** Creates the data directory if missing and verifies it is writable. Throws an Error with a clear Persian message. */
export function ensureWritableDataDir(dir: string): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    throw new Error(
      `ساخت پوشهٔ داده ممکن نشد: ${dir}\n` +
        `علت: ${(e as Error).message}\n` +
        'راه‌حل: پوشه را دستی بسازید یا با متغیر DATA_DIR مسیر دیگری که اجازهٔ نوشتن دارد بدهید.'
    );
  }
  const probe = path.join(dir, `.write-test-${process.pid}`);
  try {
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
  } catch (e) {
    throw new Error(
      `پوشهٔ داده قابل نوشتن نیست: ${dir}\n` +
        `علت: ${(e as Error).message}\n` +
        'راه‌حل: دسترسی نوشتن (مثلاً chmod 755 یا 775) به کاربر اجراکنندهٔ برنامه بدهید، یا با DATA_DIR مسیر دیگری انتخاب کنید.'
    );
  }
}
