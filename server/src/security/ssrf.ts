import dns from 'node:dns';
import net from 'node:net';

/** Returns true when the address is private, loopback, link-local, multicast, reserved or metadata. */
export function isPrivateAddress(address: string): boolean {
  let ip = address;
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  if (ip.toLowerCase().startsWith('::ffff:')) {
    const v4 = ip.slice(7);
    if (net.isIPv4(v4)) return isPrivateAddress(v4);
  }
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local + cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 192 && b === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true; // multicast + reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
    if (lower.startsWith('ff')) return true;
    if (lower.startsWith('64:ff9b:')) return true;
    return false;
  }
  return true; // not an IP: treat as unsafe
}

export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfError';
  }
}

/** Static validation of a provider base URL (scheme, credentials, literal IPs). */
export function validateBaseUrl(raw: string, allowPrivate: boolean): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SsrfError('آدرس Base URL معتبر نیست');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new SsrfError('فقط پروتکل‌های http و https مجاز هستند');
  if (url.username || url.password) throw new SsrfError('قرار دادن نام کاربری/رمز در آدرس مجاز نیست');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate) {
    if (net.isIP(host) && isPrivateAddress(host)) throw new SsrfError('دسترسی به آدرس‌های داخلی/خصوصی غیرفعال است (در تنظیمات قابل فعال‌سازی است)');
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
      throw new SsrfError('دسترسی به میزبان‌های محلی غیرفعال است (در تنظیمات قابل فعال‌سازی است)');
    }
  }
  return url;
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

/**
 * DNS lookup used by the outbound HTTP agent. Re-checks the resolved address at connect time,
 * which defeats DNS-rebinding attacks against the static URL validation.
 */
export function createSafeLookup(isPrivateAllowed: () => boolean) {
  return (hostname: string, options: dns.LookupOptions, callback: LookupCb) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, '', 0);
      const list = (Array.isArray(addresses) ? addresses : [addresses]) as dns.LookupAddress[];
      if (!isPrivateAllowed()) {
        const bad = list.find((a) => isPrivateAddress(a.address));
        if (bad) {
          const e = new SsrfError(`Blocked connection to private address for host ${hostname}`) as unknown as NodeJS.ErrnoException;
          e.code = 'ESSRF';
          return callback(e, '', 0);
        }
      }
      if (options.all) return callback(null, list);
      const first = list[0];
      return callback(null, first.address, first.family);
    });
  };
}
