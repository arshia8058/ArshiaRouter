import crypto from 'node:crypto';
import { UpdateError } from './zip.js';
import { normalizeVersion } from './version.js';

export const DEFAULT_REPO = 'arshia8058/ArshiaRouter';
export const DEFAULT_API_BASE = 'https://api.github.com';
export const MAX_PACKAGE_BYTES = 100 * 1024 * 1024;

export const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

export interface ReleaseAsset {
  name: string;
  size: number;
  /** API url (works for private repos with a token + Accept: application/octet-stream). */
  apiUrl: string;
  /** Public browser url (works without a token only for public repos). */
  browserUrl: string;
  /** "sha256:<hex>" when GitHub provides it. */
  digest: string | null;
}

export interface ReleaseInfo {
  version: string;
  tag: string;
  name: string;
  notes: string;
  publishedAt: string | null;
  htmlUrl: string;
  asset: ReleaseAsset | null;
}

export interface GithubOptions {
  repo: string;
  token?: string | null;
  apiBase?: string;
  userAgent?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export const assetNameFor = (version: string) => `ArshiaRouter-v${version}.zip`;

function headers(o: GithubOptions, accept: string): Record<string, string> {
  const h: Record<string, string> = {
    accept,
    'user-agent': o.userAgent || 'ArshiaRouter-Updater',
    'x-github-api-version': '2022-11-28'
  };
  if (o.token) h.authorization = `Bearer ${o.token}`;
  return h;
}

/** Turns a GitHub HTTP status into a clear Persian message (never includes the token). */
export function githubError(status: number, hasToken: boolean, repo: string, res?: { headers: Headers }): UpdateError {
  if (status === 404) {
    return hasToken
      ? new UpdateError('github_not_found', `مخزن «${repo}» یا ریلیز منتشرشده‌ای در آن پیدا نشد (404). نام مخزن (owner/repo) را بررسی کنید و مطمئن شوید حداقل یک Release (غیر Draft) منتشر شده است. اگر از یک فورک خصوصی به‌روزرسانی می‌کنید، توکن باید به همان مخزن دسترسی «Contents: Read-only» داشته باشد.`, 502)
      : new UpdateError('github_token_required', `مخزن «${repo}» یا ریلیز منتشرشده‌ای در آن پیدا نشد (404). نام مخزن (owner/repo) را بررسی کنید؛ مخزن اصلی ArshiaRouter عمومی است و توکن لازم ندارد. فقط اگر از یک فورک خصوصی به‌روزرسانی می‌کنید، GitHub بدون توکن پاسخ 404 می‌دهد: یک توکن Fine-grained فقط‌خواندنی (Contents: Read-only) برای همان مخزن بسازید و در بخش به‌روزرسانی ذخیره کنید.`, 502);
  }
  if (status === 401) return new UpdateError('github_unauthorized', 'توکن GitHub نامعتبر یا منقضی شده است (401). یک توکن جدید بسازید و دوباره ذخیره کنید.', 502);
  if (status === 403 || status === 429) {
    const remaining = res?.headers.get('x-ratelimit-remaining');
    if (status === 429 || remaining === '0') {
      const reset = Number(res?.headers.get('x-ratelimit-reset'));
      const when = reset ? new Date(reset * 1000).toISOString().slice(11, 16) + ' UTC' : 'کمی بعد';
      return new UpdateError('github_rate_limited', `سقف درخواست GitHub پر شده است؛ ${when} دوباره تلاش کنید${hasToken ? '' : ' (بدون توکن GitHub فقط ۶۰ درخواست در ساعت برای هر IP اجازه می‌دهد؛ با ذخیرهٔ یک توکن اختیاری این سقف بیشتر می‌شود)'}.`, 502);
    }
    return new UpdateError(
      'github_forbidden',
      hasToken ? 'GitHub اجازهٔ دسترسی نداد (403). دسترسی‌های توکن (Contents: Read-only روی همین مخزن) را بررسی کنید یا توکن را حذف کنید (مخزن اصلی بدون توکن کار می‌کند).' : 'GitHub اجازهٔ دسترسی نداد (403). کمی بعد دوباره تلاش کنید یا فایل ZIP را دستی بارگذاری کنید.',
      502
    );
  }
  return new UpdateError('github_error', `پاسخ نامعتبر از GitHub (HTTP ${status}).`, 502);
}

function networkError(e: unknown): UpdateError {
  const msg = (e as Error)?.name === 'AbortError' || (e as Error)?.name === 'TimeoutError' ? 'زمان انتظار تمام شد' : ((e as any)?.cause?.code ?? (e as Error)?.message ?? 'نامشخص');
  return new UpdateError('network', `اتصال سرور به GitHub برقرار نشد (${msg}). اتصال اینترنت سرور یا فایروال هاست را بررسی کنید، یا فایل ZIP را دستی بارگذاری کنید.`, 502);
}

/** GET /repos/{repo}/releases/latest (newest non-draft, non-prerelease release). */
export async function fetchLatestRelease(o: GithubOptions): Promise<ReleaseInfo> {
  if (!REPO_RE.test(o.repo)) throw new UpdateError('bad_repo', `نام مخزن نامعتبر است: «${o.repo}» (قالب درست: owner/repo)`);
  const f = o.fetchImpl ?? fetch;
  const base = (o.apiBase || DEFAULT_API_BASE).replace(/\/+$/, '');
  let res: Response;
  try {
    res = await f(`${base}/repos/${o.repo}/releases/latest`, { headers: headers(o, 'application/vnd.github+json'), signal: AbortSignal.timeout(o.timeoutMs ?? 15_000), redirect: 'follow' });
  } catch (e) {
    throw networkError(e);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw githubError(res.status, !!o.token, o.repo, res);
  }
  let raw: any;
  try {
    const text = await res.text();
    if (text.length > 2_000_000) throw new Error('too large');
    raw = JSON.parse(text);
  } catch {
    throw new UpdateError('github_error', 'پاسخ GitHub قابل خواندن نیست.', 502);
  }
  return parseRelease(raw, o.repo);
}

export function parseRelease(raw: any, repo: string): ReleaseInfo {
  const version = normalizeVersion(raw?.tag_name);
  if (!version || raw?.draft) throw new UpdateError('release_invalid', `آخرین ریلیز مخزن «${repo}» شمارهٔ نسخهٔ معتبری ندارد (${String(raw?.tag_name ?? '—')}).`, 502);
  const wanted = assetNameFor(version);
  const a = Array.isArray(raw.assets) ? raw.assets.find((x: any) => x?.name === wanted && (x.state === undefined || x.state === 'uploaded')) : null;
  const asset: ReleaseAsset | null =
    a && typeof a.url === 'string'
      ? {
          name: a.name,
          size: Number(a.size) || 0,
          apiUrl: a.url,
          browserUrl: typeof a.browser_download_url === 'string' ? a.browser_download_url : '',
          digest: typeof a.digest === 'string' && /^sha256:[a-f0-9]{64}$/.test(a.digest) ? a.digest : null
        }
      : null;
  return {
    version,
    tag: String(raw.tag_name),
    name: typeof raw.name === 'string' && raw.name ? raw.name.slice(0, 200) : `v${version}`,
    notes: typeof raw.body === 'string' ? raw.body.slice(0, 20_000) : '',
    publishedAt: typeof raw.published_at === 'string' ? raw.published_at : null,
    htmlUrl: typeof raw.html_url === 'string' ? raw.html_url : `https://github.com/${repo}/releases`,
    asset
  };
}

export interface DownloadProgress {
  received: number;
  total: number | null;
}

/**
 * Downloads a release asset through the API (`Accept: application/octet-stream`), which is the only way to
 * fetch assets of a private repo. GitHub answers with a redirect to a signed storage URL; redirects are
 * followed by hand so the Authorization header is only ever sent to the GitHub API host.
 */
export async function downloadAsset(o: GithubOptions, asset: ReleaseAsset, opts: { maxBytes?: number; onProgress?: (p: DownloadProgress) => void; signal?: AbortSignal } = {}): Promise<Buffer> {
  const f = o.fetchImpl ?? fetch;
  const max = opts.maxBytes ?? MAX_PACKAGE_BYTES;
  if (asset.size > max) throw new UpdateError('too_large', `حجم فایل ریلیز (${Math.round(asset.size / 1048576)}MB) بیش از سقف مجاز ${Math.round(max / 1048576)}MB است.`);
  const apiHost = new URL(asset.apiUrl).host;
  let url = asset.apiUrl;
  let res: Response | null = null;
  const timeout = AbortSignal.timeout(o.timeoutMs ?? 5 * 60_000);
  const anyFn = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  const signal = opts.signal && anyFn ? anyFn([timeout, opts.signal]) : timeout;
  for (let hop = 0; hop < 6; hop++) {
    const h = headers(o, 'application/octet-stream');
    if (new URL(url).host !== apiHost) delete h.authorization; // never leak the token to the storage host
    try {
      res = await f(url, { headers: h, redirect: 'manual', signal });
    } catch (e) {
      throw networkError(e);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      await res.body?.cancel().catch(() => undefined);
      url = new URL(res.headers.get('location')!, url).toString();
      if (!/^https?:$/.test(new URL(url).protocol)) throw new UpdateError('github_error', 'تغییر مسیر نامعتبر هنگام دانلود.', 502);
      continue;
    }
    break;
  }
  if (!res || !res.ok) {
    await res?.body?.cancel().catch(() => undefined);
    throw res ? githubError(res.status, !!o.token, o.repo, res) : new UpdateError('github_error', 'دانلود ناموفق بود.', 502);
  }
  const declared = Number(res.headers.get('content-length')) || null;
  if (declared && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    throw new UpdateError('too_large', 'فایل دانلودی بیش از حد مجاز بزرگ است.');
  }
  const total = declared ?? (asset.size || null);
  const chunks: Buffer[] = [];
  let received = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      received += chunk.length;
      if (received > max) throw new UpdateError('too_large', 'فایل دانلودی بیش از حد مجاز بزرگ است.');
      chunks.push(Buffer.from(chunk));
      opts.onProgress?.({ received, total });
    }
  } catch (e) {
    if (e instanceof UpdateError) throw e;
    throw networkError(e);
  }
  const buf = Buffer.concat(chunks);
  if (asset.size && buf.length !== asset.size) throw new UpdateError('download_incomplete', `دانلود ناقص است (${buf.length} از ${asset.size} بایت).`, 502);
  if (asset.digest) {
    const got = 'sha256:' + crypto.createHash('sha256').update(buf).digest('hex');
    if (got !== asset.digest) throw new UpdateError('digest_mismatch', 'هش SHA-256 فایل دانلودشده با مقدار اعلام‌شدهٔ GitHub یکی نیست؛ فایل نصب نشد.', 502);
  }
  return buf;
}
