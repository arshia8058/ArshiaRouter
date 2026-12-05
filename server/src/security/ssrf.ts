import dns from 'node:dns';
import net from 'node:net';

/** Expand an IPv6 literal to 8 hextets (null when it is not IPv6). */
function ipv6Hextets(ip: string): number[] | null {
  if (!net.isIPv6(ip)) return null;
  let s = ip.toLowerCase().split('%')[0];
  // trailing dotted IPv4 (::ffff:1.2.3.4)
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const [a, b, c, d] = v4[1].split('.').map(Number);
    s = s.slice(0, -v4[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : [];
  const fill = tail !== undefined ? 8 - h.length - t.length : 0;
  const all = [...h, ...Array(Math.max(0, fill)).fill('0'), ...t].map((x) => parseInt(x || '0', 16));
  return all.length === 8 ? all : null;
}

/**
 * IPv4 embedded in an IPv6 literal: IPv4-mapped (::ffff:a.b.c.d, also written ::ffff:7f00:1),
 * IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::a.b.c.d). URL parsing normalises
 * [::ffff:127.0.0.1] to [::ffff:7f00:1], so the hex form must be recognised too.
 */
export function embeddedIPv4(ip: string): string | null {
  const x = ipv6Hextets(ip.replace(/^\[|\]$/g, ''));
  if (!x) return null;
  const zero5 = x.slice(0, 5).every((n) => n === 0);
  const mapped = zero5 && (x[5] === 0xffff || (x[5] === 0 && (x[6] !== 0 || x[7] > 1)));
  const nat64 = x[0] === 0x64 && x[1] === 0xff9b && x.slice(2, 6).every((n) => n === 0);
  if (!mapped && !nat64) return null;
  return `${x[6] >> 8}.${x[6] & 255}.${x[7] >> 8}.${x[7] & 255}`;
}

/** Returns true when the address is private, loopback, link-local, multicast, reserved or metadata. */
export function isPrivateAddress(address: string): boolean {
  let ip = address;
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const v4 = embeddedIPv4(ip);
  if (v4) return isPrivateAddress(v4);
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

/**
 * Addresses that are blocked even when "allow local network providers" is on: link-local
 * (169.254.0.0/16, fe80::/10) — which includes the cloud metadata services (169.254.169.254,
 * 169.254.170.2) — plus the Alibaba metadata IP and AWS' IPv6 metadata endpoint. A self-hosted
 * Ollama / LM Studio / vLLM never lives there, a credential-stealing SSRF target does.
 */
export function isAlwaysBlockedAddress(address: string): boolean {
  let ip = address.replace(/^\[|\]$/g, '').toLowerCase();
  ip = embeddedIPv4(ip) ?? ip;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (a === 169 && b === 254) || ip === '100.100.100.200';
  }
  if (net.isIPv6(ip)) return /^fe[89ab]/.test(ip) || ip === 'fd00:ec2::254';
  return false;
}

const METADATA_HOSTS = new Set(['metadata.google.internal', 'metadata.goog', 'metadata', 'instance-data', 'instance-data.ec2.internal', 'metadata.azure.com']);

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
  if ((net.isIP(host) && isAlwaysBlockedAddress(host)) || METADATA_HOSTS.has(host.toLowerCase().replace(/\.$/, ''))) {
    throw new SsrfError('آدرس link-local / سرویس metadata ابری همیشه مسدود است');
  }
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
      const meta = list.find((a) => isAlwaysBlockedAddress(a.address));
      if (meta || METADATA_HOSTS.has(hostname.toLowerCase().replace(/\.$/, ''))) {
        const e = new SsrfError(`Blocked connection to link-local/metadata address for host ${hostname}`) as unknown as NodeJS.ErrnoException;
        e.code = 'ESSRF';
        return callback(e, '', 0);
      }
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
