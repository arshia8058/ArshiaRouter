#!/usr/bin/env node
/**
 * Prints the GitHub Release body for a tag: install steps + the matching CHANGELOG.md section.
 *   node scripts/release-notes.mjs v1.3.1 > release-notes.md
 * A version with no CHANGELOG section still gets the install steps (never fails the release).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tag = process.argv[2] || `v${JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version}`;
const version = tag.replace(/^v/, '');

let section = '';
try {
  const lines = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start >= 0) {
    let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
    if (end < 0) end = lines.length;
    section = lines.slice(start + 1, end).join('\n').trim();
  }
} catch {
  /* no changelog */
}

const out = [
  section ? `## تغییرات ${version}\n\n${section}\n` : '',
  '## نصب',
  '',
  'نسخهٔ آمادهٔ نصب ArshiaRouter — یک فایل ZIP، بدون `npm install`، بدون build و بدون Docker.',
  '',
  `1. فایل \`ArshiaRouter-${tag}.zip\` را دانلود و در پوشهٔ برنامه Extract کنید.`,
  '2. Startup file را `index.js` بگذارید (یا روی VPS: `node index.js`).',
  '3. Node.js نسخهٔ ۲۰ یا جدیدتر لازم است (۲۲.۱۳+ پیشنهاد می‌شود).',
  '',
  'به‌روزرسانی: از نسخهٔ 1.3.0 به بعد از داخل پنل (تنظیمات ← سیستم و به‌روزرسانی) انجام می‌شود و توکن GitHub لازم نیست؛ نسخه‌های قدیمی‌تر یک بار ZIP را دستی روی پوشهٔ برنامه Extract و Restart کنند (پوشهٔ data دست نمی‌خورد).',
  '',
  'راهنمای کامل در README-INSTALL.md داخل ZIP و README مخزن.',
  ''
].join('\n');
process.stdout.write(out);
