import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Icon } from './icons';
import { cx, IconButton } from './ui';

export const NAV = [
  { id: 'dashboard', label: 'داشبورد', icon: 'dashboard' },
  { id: 'providers', label: 'Providerها', icon: 'providers' },
  { id: 'models', label: 'مدل‌ها', icon: 'models' },
  { id: 'router', label: 'مسیریابی', icon: 'router' },
  { id: 'keys', label: 'کلیدهای API', icon: 'keys' },
  { id: 'requests', label: 'درخواست‌ها', icon: 'requests' },
  { id: 'analytics', label: 'آمار', icon: 'analytics' },
  { id: 'logs', label: 'گزارش‌ها', icon: 'logs' },
  { id: 'settings', label: 'تنظیمات', icon: 'settings' }
];

const MOBILE_NAV = ['dashboard', 'providers', 'models', 'requests'];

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
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0b1018' : '#f4f6fa');
    try {
      localStorage.setItem('arshia-theme', theme);
    } catch {
      /* ignore */
    }
  }, [theme]);
  return [theme, () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))];
}

function Logo({ name }: { name: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <img src="/favicon.svg" alt="" className="h-9 w-9 rounded-xl" />
      <div className="leading-tight">
        <div className="ltr text-sm font-bold">{name}</div>
        <div className="text-[10px] text-muted">AI API Router</div>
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
  onLogout
}: {
  route: string;
  onNavigate: (r: string) => void;
  children: ReactNode;
  username: string;
  instanceName: string;
  online: boolean;
  onLogout: () => void;
}) {
  const [drawer, setDrawer] = useState(false);
  const [theme, toggleTheme] = useTheme();
  const current = NAV.find((n) => n.id === route) ?? NAV[0];

  useEffect(() => setDrawer(false), [route]);

  const navList = (
    <nav className="flex flex-col gap-0.5 px-3" aria-label="منوی اصلی">
      {NAV.map((n) => (
        <a
          key={n.id}
          href={`#/${n.id}`}
          onClick={(e) => {
            e.preventDefault();
            onNavigate(n.id);
          }}
          aria-current={route === n.id ? 'page' : undefined}
          className={cx(
            'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition',
            route === n.id ? 'bg-accent/10 font-semibold text-accent' : 'text-muted hover:bg-panel2 hover:text-fg'
          )}
        >
          <Icon name={n.icon} className="h-[18px] w-[18px]" />
          {n.label}
        </a>
      ))}
    </nav>
  );

  return (
    <div className="min-h-screen lg:pr-64">
      {/* desktop sidebar (right side in RTL) */}
      <aside className="fixed inset-y-0 right-0 z-30 hidden w-64 flex-col border-l border-line bg-side lg:flex">
        <div className="px-5 py-5">
          <Logo name={instanceName} />
        </div>
        {navList}
        <div className="mt-auto border-t border-line p-3">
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
            <Logo name={instanceName} />
            <IconButton icon="close" label="بستن منو" onClick={() => setDrawer(false)} />
          </div>
          {navList}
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
        <div className="mx-auto flex h-14 max-w-[1400px] items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex items-center gap-2">
            <IconButton icon="menu" label="باز کردن منو" className="lg:hidden" onClick={() => setDrawer(true)} />
            <div className="text-sm">
              <span className="text-muted">{instanceName}</span>
              <span className="mx-1.5 text-muted">/</span>
              <span className="font-semibold">{current.label}</span>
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
            <Icon name="dots" className="h-5 w-5" />
            بیشتر
          </button>
        </div>
      </nav>
    </div>
  );
}
