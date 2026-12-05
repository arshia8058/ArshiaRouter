import zlib from 'node:zlib';

/**
 * Minimal, dependency-free ZIP reader for update packages (stored + deflate, no encryption, no ZIP64).
 * The central directory is authoritative (local headers written with data descriptors carry zero sizes).
 * Every entry name is checked against path traversal ("zip-slip"), absolute paths, drive letters,
 * backslashes, NUL bytes and symlinks; sizes and CRC-32 are verified while inflating.
 */

export class UpdateError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400
  ) {
    super(message);
  }
}

export interface ZipLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 5000,
  maxEntryBytes: 100 * 1024 * 1024,
  maxTotalBytes: 300 * 1024 * 1024
};

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Uint8Array): number {
  const native = (zlib as unknown as { crc32?: (d: Uint8Array) => number }).crc32;
  if (typeof native === 'function') return native(buf) >>> 0;
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const bad = (why: string) => new UpdateError('zip_invalid', `فایل ZIP معتبر نیست: ${why}`);

/** Returns a reason string when the entry name is unsafe to extract, otherwise null. */
export function unsafeEntryName(name: string): string | null {
  if (!name) return 'نام خالی';
  if (name.includes('\0')) return 'نویسهٔ NUL در نام';
  if (name.includes('\\')) return 'بک‌اسلش در نام';
  if (name.startsWith('/')) return 'مسیر مطلق';
  if (/^[A-Za-z]:/.test(name) || name.includes(':')) return 'نام درایو یا «:» در مسیر';
  const parts = name.replace(/\/$/, '').split('/');
  if (parts.some((p) => p === '..' || p === '.' || p === '')) return 'مسیر «..» یا جزء خالی (zip-slip)';
  return null;
}

export interface ZipEntry {
  name: string;
  data: Buffer;
}

/** Parses the whole archive in memory. Directory entries are dropped; file entries are returned in order. */
export function readZip(buf: Buffer, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Map<string, Buffer> {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw bad('فایل بسیار کوچک است');
  if (buf.readUInt32LE(0) !== 0x04034b50) throw bad('امضای ZIP پیدا نشد');
  // end of central directory: last 22 bytes + up to 64 KiB comment
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw bad('انتهای فهرست فایل‌ها پیدا نشد (فایل ناقص است؟)');
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0) throw bad('ZIP چندبخشی پشتیبانی نمی‌شود');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw bad('ZIP64 پشتیبانی نمی‌شود');
  if (count === 0) throw bad('فایل خالی است');
  if (count > limits.maxEntries) throw bad(`تعداد فایل‌ها بیش از ${limits.maxEntries} است`);
  if (cdOffset + cdSize > eocd) throw bad('فهرست فایل‌ها خراب است');

  const out = new Map<string, Buffer>();
  const seen = new Set<string>();
  let total = 0;
  let pos = cdOffset;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > eocd || buf.readUInt32LE(pos) !== 0x02014b50) throw bad('فهرست فایل‌ها خراب است');
    const madeBy = buf.readUInt16LE(pos + 4) >> 8;
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const csize = buf.readUInt32LE(pos + 20);
    const usize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const disk = buf.readUInt16LE(pos + 34);
    const extAttr = buf.readUInt32LE(pos + 38);
    const localOff = buf.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen + extraLen + commentLen > eocd) throw bad('فهرست فایل‌ها خراب است');
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    const why = unsafeEntryName(name);
    if (why) throw new UpdateError('zip_unsafe', `مسیر ناامن در ZIP: «${name.slice(0, 120)}» (${why})`);
    if (disk !== 0) throw bad('ZIP چندبخشی پشتیبانی نمی‌شود');
    if (flags & 0x1) throw bad('فایل رمزدار پشتیبانی نمی‌شود');
    if (csize === 0xffffffff || usize === 0xffffffff || localOff === 0xffffffff) throw bad('ZIP64 پشتیبانی نمی‌شود');
    if (madeBy === 3 && ((extAttr >>> 16) & 0xf000) === 0xa000) throw new UpdateError('zip_unsafe', `پیوند نمادین (symlink) در ZIP مجاز نیست: ${name}`);
    const key = name.toLowerCase();
    if (seen.has(key)) throw bad(`نام تکراری: ${name}`);
    seen.add(key);

    const isDir = name.endsWith('/');
    if (isDir) {
      if (usize !== 0) throw bad(`پوشهٔ دارای داده: ${name}`);
      continue;
    }
    if (method !== 0 && method !== 8) throw bad(`روش فشرده‌سازی ${method} پشتیبانی نمی‌شود`);
    if (usize > limits.maxEntryBytes) throw bad(`فایل ${name} بیش از حد بزرگ است`);
    total += usize;
    if (total > limits.maxTotalBytes) throw bad('حجم کل فایل‌های استخراج‌شده بیش از حد مجاز است');

    if (localOff + 30 > cdOffset || buf.readUInt32LE(localOff) !== 0x04034b50) throw bad(`سرآیند محلی ${name} خراب است`);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    if (buf.subarray(localOff + 30, localOff + 30 + lNameLen).toString('utf8') !== name) throw bad(`نام ${name} در سرآیند محلی متفاوت است`);
    const start = localOff + 30 + lNameLen + lExtraLen;
    if (start + csize > cdOffset) throw bad(`دادهٔ ${name} از محدوده بیرون است`);
    const raw = buf.subarray(start, start + csize);
    let data: Buffer;
    try {
      data = method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, usize) }) : Buffer.from(raw);
    } catch {
      throw bad(`باز کردن ${name} ممکن نشد`);
    }
    if (data.length !== usize) throw bad(`اندازهٔ ${name} نادرست است`);
    if (crc32(data) !== crc) throw bad(`CRC فایل ${name} نادرست است (فایل خراب است)`);
    out.set(name, data);
  }
  return out;
}
