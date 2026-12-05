import type { AppConfig } from './config.js';
import { PLATFORM_LABEL, type Platform, type PublicUrl, type PublicUrlSource } from './services/publicurl.js';

/** Startup console text (Persian + English). Pure functions so tests can check the output. */

const LINE = '═'.repeat(62);

export function bannerLines(version: string): string[] {
  return [
    '',
    `╔${LINE}╗`,
    `   ArshiaRouter v${version}`,
    '   روتر API هوش مصنوعی سازگار با OpenAI — با پنل مدیریت فارسی',
    '   Self-hosted OpenAI-compatible AI API router',
    `╚${LINE}╝`
  ];
}

const SOURCE_LABEL: Record<PublicUrlSource, string> = {
  FORCE_HOST: 'متغیر FORCE_HOST',
  PUBLIC_BASE_URL: 'متغیر PUBLIC_BASE_URL',
  DOMAIN: 'متغیر DOMAIN',
  RAILWAY_PUBLIC_DOMAIN: 'دامنهٔ Railway (RAILWAY_PUBLIC_DOMAIN)',
  RENDER_EXTERNAL_URL: 'آدرس Render (RENDER_EXTERNAL_URL)',
  REPLIT_DEV_DOMAIN: 'دامنهٔ Replit (REPLIT_DEV_DOMAIN)',
  SERVER_IP: 'IP سرور از هاست (SERVER_IP)',
  P_SERVER_IP: 'IP سرور از هاست (P_SERVER_IP)',
  saved: 'آدرسی که قبلاً از پنل ذخیره شده / saved from an earlier panel visit',
  learned: 'آخرین بازدید از پنل / learned from a panel visit',
  discovered: 'تشخیص خودکار IP عمومی / auto-detected public IP',
  fallback: 'پیش‌فرض محلی / local fallback'
};

export function sourceLabel(s: PublicUrlSource): string {
  return SOURCE_LABEL[s] ?? s;
}

/** Lines printed right after listen(), before the public address is known. */
export function listeningLines(config: AppConfig, actualPort: number | null, platform: Platform): string[] {
  const out: string[] = [];
  if (platform) out.push(`[startup] پلتفرم / Platform: ${PLATFORM_LABEL[platform]}`);
  if (config.socketPath) {
    out.push(`[startup] در حال گوش دادن روی سوکت هاست / Listening on host socket: ${config.socketPath}`);
  } else {
    const src =
      config.portSource === 'default'
        ? `پیش‌فرض؛ PORT یا SERVER_PORT تنظیم نشده / default, no PORT or SERVER_PORT set`
        : `از متغیر ${config.portSource} / from ${config.portSource}`;
    out.push(`[startup] پورت / Port: ${actualPort} (${src})`);
    if (config.portConflict) {
      out.push(
        `[startup] ⚠ PORT=${config.portConflict.PORT} و SERVER_PORT=${config.portConflict.SERVER_PORT} با هم فرق دارند؛ PORT استفاده شد. اگر هاست شما پورت SERVER_PORT را باز کرده، PORT را پاک کنید.`,
        `[startup] ⚠ PORT and SERVER_PORT differ; using PORT. If your host opened SERVER_PORT, remove PORT.`
      );
    }
  }
  out.push('[startup] در حال تشخیص آدرس عمومی… / Detecting public address…');
  return out;
}

export interface ReadyInfo {
  config: AppConfig;
  publicUrl: PublicUrl | null;
  /** http://127.0.0.1:<port>/base/ — null in socket mode */
  localUrl: string | null;
  setupToken: string | null;
  setupTokenFile: string;
  dbLabel: string;
}

export function readyLines(i: ReadyInfo): string[] {
  const out: string[] = ['', `┌${'─'.repeat(62)}┐`, '  ✅ ArshiaRouter آماده است / READY', ''];
  if (i.publicUrl) {
    out.push(`  آدرس پنل:              ${i.publicUrl.panelUrl}`);
    out.push(`  Panel URL:             ${i.publicUrl.panelUrl}`);
    out.push(`  آدرس API (Base URL):   ${i.publicUrl.apiBaseUrl}`);
    out.push(`  منبع آدرس / Source:    ${sourceLabel(i.publicUrl.source)}`);
    if (i.publicUrl.warning) out.push(`  ⚠ ${i.publicUrl.warning}`);
  } else {
    out.push('  آدرس پنل: همان دامنه یا آدرسی که هاست برای این برنامه داده است.');
    out.push('  Panel URL: open the domain your host assigned to this app (behind the host web server).');
    out.push('  برای نمایش آدرس دقیق، DOMAIN یا PUBLIC_BASE_URL را تنظیم کنید. / Set DOMAIN or PUBLIC_BASE_URL to show it here.');
  }
  if (i.localUrl) out.push(`  آدرس محلی / Local:     ${i.localUrl}`);
  out.push(`  پوشهٔ داده / DATA:     ${i.config.dataDir}`);
  out.push(`  دیتابیس / DB:          ${i.dbLabel}`);
  if (i.setupToken) {
    const setupUrl = i.publicUrl?.panelUrl ?? i.localUrl ?? '(آدرس پنل)';
    out.push(
      '',
      '  🔑 راه‌اندازی اولیه / First-run setup',
      `     آدرس راه‌اندازی / Setup URL:   ${setupUrl}`,
      `     توکن راه‌اندازی / Setup token: ${i.setupToken}`,
      `     (در فایل ${i.setupTokenFile} هم ذخیره شده / also saved to that file)`,
      '     این آدرس را باز کنید، توکن را وارد کنید و حساب مدیر را بسازید.',
      '     Open the URL, paste the token and create the admin account.'
    );
  }
  out.push(`└${'─'.repeat(62)}┘`, '');
  return out;
}

/** Local URL for the console: loopback unless HOST pins a specific interface. */
export function localUrlFor(config: AppConfig, port: number): string {
  const h = config.host;
  const host = !h || h === '0.0.0.0' || h === '::' || h === '::0' ? '127.0.0.1' : h.includes(':') ? `[${h}]` : h;
  return `http://${host}:${port}${config.basePath}/`;
}
