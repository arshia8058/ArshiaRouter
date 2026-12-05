import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Icon } from './icons';
import { cx, IconButton } from './ui';
import { useApi } from '../lib/hooks';
import { fa } from '../lib/format';

export const NAV = [
  { id: 'dashboard', label: 'داشبورد', icon: 'dashboard', group: 'main', desc: 'وضعیت کلی Router، مصرف و آدرس اتصال' },
  { id: 'providers', label: 'Providerها', icon: 'providers', group: 'main', desc: 'اتصال به سرویس‌دهنده‌ها، کلیدها و تست اتصال' },
  { id: 'models', label: 'مدل‌ها', icon: 'models', group: 'main', desc: 'مدل‌های دریافت‌شده از Providerها، دسترسی و Aliasها' },
  { id: 'combos', label: 'Combo Models', icon: 'combo', group: 'main', desc: 'زنجیرهٔ مرتب مدل‌ها با Failover خودکار' },
  { id: 'testing', label: 'تست مدل‌ها', icon: 'flask', group: 'main', desc: 'ارسال درخواست واقعی به مدل‌ها و تاریخچهٔ تست' },
  { id: 'keys', label: 'کلیدهای API', icon: 'keys', group: 'usage', desc: 'کلیدهای اختصاصی ArshiaRouter و مصرف هر کلید' },
  { id: 'analytics', label: 'مصرف و آمار', icon: 'analytics', group: 'usage', desc: 'درخواست‌ها، توکن‌ها، تأخیر و هزینه' },
  { id: 'logs', label: 'گزارش‌ها', icon: 'logs', group: 'usage', desc: 'تاریخچهٔ درخواست‌ها و رخدادهای سیستم' },
  { id: 'settings', label: 'تنظیمات', icon: 'settings', group: 'system', desc: 'عمومی، Router، امنیت و پشتیبان' }
];

const GROUPS: Array<{ id: string; label: string }> = [
  { id: 'main', label: 'Router' },
  { id: 'usage', label: 'مصرف' },
  { id: 'system', label: 'سیستم' }
];

/** Old routes kept working after the v1.1 page reorganisation. */
export const ROUTE_ALIASES: Record<string, string> = { router: 'settings', requests: 'logs' };

const MOBILE_NAV = ['dashboard', 'providers', 'combos', 'testing'];

export function useTheme(): [string, () => void] {
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('arshia-theme') || 'dark';
    } catch {
      return 'dark';
    }
  });
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#111111' : '#f6f6f5');
    try {
      localStorage.setItem('arshia-theme', theme);
    } catch {
      /* ignore */
    }
  }, [theme]);
  return [theme, () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))];
}

function Logo({ name, version }: { name: string; version?: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <img src="favicon.svg" alt="" className="h-9 w-9 rounded-xl shadow-lg shadow-accent/10" />
      <div className="min-w-0 leading-tight">
        <div className="ltr truncate text-[15px] font-bold">{name}</div>
        <div className="ltr text-[10px] text-muted">AI Model Router{version ? ` · v${version}` : ''}</div>
      </div>
    </div>
  );
}

export function Layout({
  route,
  onNavigate,
  children,
  username,
  instanceName,
  online,
  onLogout,
  version
}: {
  route: string;
  onNavigate: (r: string) => void;
  children: ReactNode;
  username: string;
  instanceName: string;
  online: boolean;
  onLogout: () => void;
  version?: string;
}) {
  const [drawer, setDrawer] = useState(false);
  const [theme, toggleTheme] = useTheme();
  const overview = useApi<any>('/api/admin/overview', { interval: 10_000 }).data;
  const update = overview?.update as { available: boolean; latest: string | null } | undefined;
  const current = NAV.find((n) => n.id === route) ?? NAV[0];

  useEffect(() => setDrawer(false), [route]);

  const navList = (
    <nav className="flex flex-col gap-4 px-3" aria-label="منوی اصلی">
      {GROUPS.map((g) => (
        <div key={g.id}>
          <div className="mb-1 px-3 text-[10.5px] font-semibold uppercase tracking-wider text-muted/70">{g.label}</div>
          <div className="flex flex-col gap-0.5">
            {NAV.filter((n) => n.group === g.id).map((n) => (
              <a
                key={n.id}
                href={`#/${n.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(n.id);
                }}
                aria-current={route === n.id ? 'page' : undefined}
                className={cx(
                  'group relative flex items-center gap-3 rounded-lg px-3 py-2 text-[13.5px] transition',
                  route === n.id ? 'bg-accent/10 font-semibold text-accent' : 'text-muted hover:bg-panel2 hover:text-fg'
                )}
              >
                {route === n.id && <span className="absolute inset-y-1.5 right-0 w-[3px] rounded-full bg-accent" aria-hidden />}
                <Icon name={n.icon} className="h-[18px] w-[18px] shrink-0" />
                {n.label}
                {n.id === 'settings' && update?.available && (
                  <span className="mr-auto rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-bold leading-none text-white" title={`نسخهٔ جدید ${update.latest} موجود است`}>
                    جدید
                  </span>
                )}
              </a>
            ))}
          </div>
        </div>
      ))}
    </nav>
  );

  return (
    <div className="min-h-screen lg:pr-64">
      {/* desktop sidebar (right side in RTL) */}
      <aside className="fixed inset-y-0 right-0 z-30 hidden w-64 flex-col border-l border-line bg-side lg:flex">
        <div className="px-5 py-5">
          <Logo name={instanceName} version={version} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-3">{navList}</div>
        <div className="space-y-2 px-3 pb-3">
          <UpdateNotice update={update} onOpen={() => setDrawer(false)} />
          <LiveStatus online={online} data={overview} />
        </div>
        <div className="border-t border-line p-3">
          <div className="flex items-center justify-between rounded-lg px-2 py-1.5">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{username}</div>
              <div className="text-[11px] text-muted">مدیر سیستم</div>
            </div>
            <IconButton icon="logout" label="خروج" onClick={onLogout} />
          </div>
        </div>
      </aside>

      {/* mobile drawer */}
      <div className={cx('fixed inset-0 z-40 lg:hidden', drawer ? 'pointer-events-auto' : 'pointer-events-none')}>
        <button aria-label="بستن منو" tabIndex={-1} className={cx('absolute inset-0 bg-black/50 transition-opacity', drawer ? 'opacity-100' : 'opacity-0')} onClick={() => setDrawer(false)} />
        <aside className={cx('absolute inset-y-0 right-0 flex w-72 max-w-[85vw] flex-col border-l border-line bg-side shadow-2xl transition-transform', drawer ? 'translate-x-0' : 'translate-x-full')}>
          <div className="flex items-center justify-between px-5 py-4">
            <Logo name={instanceName} version={version} />
            <IconButton icon="close" label="بستن منو" onClick={() => setDrawer(false)} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{navList}</div>
          <div className="space-y-2 px-3 py-2">
            <UpdateNotice update={update} onOpen={() => setDrawer(false)} />
            <LiveStatus online={online} data={overview} />
          </div>
          <div className="mt-auto border-t border-line p-3">
            <button onClick={onLogout} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-bad hover:bg-bad/10">
              <Icon name="logout" className="h-[18px] w-[18px]" />
              خروج ({username})
            </button>
          </div>
        </aside>
      </div>

      {/* top bar */}
      <header className="sticky top-0 z-20 border-b border-line bg-bg/85 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-[1400px] items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex items-center gap-2">
            <IconButton icon="menu" label="باز کردن منو" className="lg:hidden" onClick={() => setDrawer(true)} />
            <div className="min-w-0 leading-tight">
              <div className="truncate text-[15px] font-bold">{current.label}</div>
              <div className="hidden truncate text-[11px] text-muted sm:block">{current.desc}</div>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <span className={cx('hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] sm:inline-flex', online ? 'border-ok/30 text-ok' : 'border-bad/30 text-bad')}>
              <span className={cx('h-1.5 w-1.5 rounded-full', online ? 'bg-ok' : 'bg-bad')} />
              {online ? 'متصل' : 'قطع ارتباط'}
            </span>
            <IconButton icon={theme === 'dark' ? 'sun' : 'moon'} label="تغییر تم" onClick={toggleTheme} />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] px-4 pb-28 pt-5 sm:px-6 lg:pb-10">{children}</main>

      {/* mobile bottom navigation */}
      <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-side/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden" aria-label="ناوبری سریع">
        <div className="grid grid-cols-5">
          {MOBILE_NAV.map((id) => {
            const n = NAV.find((x) => x.id === id)!;
            return (
              <a
                key={id}
                href={`#/${id}`}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(id);
                }}
                className={cx('flex flex-col items-center gap-1 py-2 text-[10px]', route === id ? 'text-accent' : 'text-muted')}
              >
                <Icon name={n.icon} className="h-5 w-5" />
                {n.label}
              </a>
            );
          })}
          <button onClick={() => setDrawer(true)} className={cx('flex flex-col items-center gap-1 py-2 text-[10px]', !MOBILE_NAV.includes(route) ? 'text-accent' : 'text-muted')}>
            <span className="relative">
              <Icon name="dots" className="h-5 w-5" />
              {update?.available && <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-accent" aria-label="نسخهٔ جدید" />}
            </span>
            بیشتر
          </button>
        </div>
      </nav>
    </div>
  );
}

function UpdateNotice({ update, onOpen }: { update?: { available: boolean; latest: string | null }; onOpen?: () => void }) {
  if (!update?.available) return null;
  return (
    <a
      href="#/settings?tab=update"
      onClick={(e) => {
        e.preventDefault();
        window.location.hash = '#/settings?tab=update';
        onOpen?.();
      }}
      className="flex items-center gap-2 rounded-xl border border-accent/40 bg-accent/10 p-3 text-[11.5px] font-medium text-accent hover:bg-accent/15"
    >
      <Icon name="download" className="h-4 w-4 shrink-0" />
      <span>
        نسخهٔ جدید <span className="ltr">v{update.latest}</span> منتشر شده است
        <span className="block text-[10.5px] font-normal opacity-80">برای نصب: تنظیمات ← سیستم</span>
      </span>
    </a>
  );
}

/** Real-time router status (polled from the overview endpoint while the tab is visible). */
function LiveStatus({ online, data }: { online: boolean; data: any }) {
  const st: string = !online ? 'offline' : data?.routerStatus ?? 'loading';
  const map: Record<string, { label: string; tone: string }> = {
    healthy: { label: 'Router سالم است', tone: 'ok' },
    degraded: { label: 'برخی Providerها مشکل دارند', tone: 'warn' },
    down: { label: 'هیچ Provider سالمی نیست', tone: 'bad' },
    no_providers: { label: 'Providerی تعریف نشده', tone: 'warn' },
    offline: { label: 'ارتباط با سرور قطع است', tone: 'bad' },
    loading: { label: 'در حال بررسی…', tone: 'muted' }
  };
  const m = map[st] ?? map.loading;
  const color = m.tone === 'ok' ? 'bg-ok' : m.tone === 'warn' ? 'bg-warn' : m.tone === 'bad' ? 'bg-bad' : 'bg-muted';
  return (
    <div className="rounded-xl border border-line bg-panel2/60 p-3 text-[11.5px]">
      <div className="flex items-center gap-2 font-medium">
        <span className="relative flex h-2.5 w-2.5">
          {m.tone === 'ok' && <span className={cx('absolute inline-flex h-full w-full animate-ping rounded-full opacity-60', color)} />}
          <span className={cx('relative inline-flex h-2.5 w-2.5 rounded-full', color)} />
        </span>
        {m.label}
      </div>
      {data && online && (
        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-muted">
          <span>Provider: {fa(data.providers.healthy)}/{fa(data.providers.enabled)}</span>
          <span>در جریان: {fa(data.inflight)}</span>
          <span>۲۴س: {fa(data.totals24h.requests)} درخواست</span>
        </div>
      )}
    </div>
  );
}
