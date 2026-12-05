import { useCallback, useEffect, useState } from 'react';
import { get, post, onUnauthorized } from './lib/api';
import { useHashRoute } from './lib/hooks';
import { Layout, NAV, ROUTE_ALIASES } from './components/Layout';
import { ConfirmProvider, Loading, ToastProvider } from './components/ui';
import { LoginPage } from './pages/Login';
import { DashboardPage } from './pages/Dashboard';
import { ProvidersPage } from './pages/Providers';
import { ModelsPage } from './pages/Models';
import { CombosPage } from './pages/Combos';
import { ModelTestingPage } from './pages/ModelTesting';
import { ApiKeysPage } from './pages/ApiKeys';
import { AnalyticsPage } from './pages/Analytics';
import { LogsPage } from './pages/Logs';
import { SettingsPage } from './pages/Settings';

interface AuthStatus {
  setupRequired: boolean;
  authenticated: boolean;
  username: string | null;
  instanceName: string;
  version: string;
}

export function App() {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [online, setOnline] = useState(true);
  const [rawRoute, navigate] = useHashRoute();
  const route = ROUTE_ALIASES[rawRoute] ?? rawRoute;

  const refresh = useCallback(async () => {
    try {
      setStatus(await get<AuthStatus>('/api/auth/status'));
      setOnline(true);
    } catch {
      setOnline(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const off = onUnauthorized(() => refresh());
    const t = setInterval(async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        await get('/healthz');
        setOnline(true);
      } catch {
        setOnline(false);
      }
    }, 20_000);
    return () => {
      off();
      clearInterval(t);
    };
  }, [refresh]);

  useEffect(() => {
    if (status?.instanceName) document.title = `${NAV.find((n) => n.id === route)?.label ?? ''} · ${status.instanceName}`;
  }, [route, status?.instanceName]);

  if (!status) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        {online ? <Loading /> : <div className="text-sm text-bad">ارتباط با سرور برقرار نشد. در حال تلاش دوباره…</div>}
      </div>
    );
  }

  return (
    <ToastProvider>
      <ConfirmProvider>
        {!status.authenticated ? (
          <LoginPage setup={status.setupRequired} instanceName={status.instanceName} onDone={refresh} />
        ) : (
          <Layout
            route={route}
            onNavigate={navigate}
            username={status.username ?? ''}
            instanceName={status.instanceName}
            online={online}
            version={status.version}
            onLogout={async () => {
              try {
                await post('/api/auth/logout');
              } finally {
                refresh();
              }
            }}
          >
            <Page route={route} navigate={navigate} onSettingsChanged={refresh} />
          </Layout>
        )}
      </ConfirmProvider>
    </ToastProvider>
  );
}

function Page({ route, navigate, onSettingsChanged }: { route: string; navigate: (r: string) => void; onSettingsChanged: () => void }) {
  switch (route) {
    case 'providers':
      return <ProvidersPage />;
    case 'models':
      return <ModelsPage />;
    case 'combos':
      return <CombosPage />;
    case 'testing':
      return <ModelTestingPage />;
    case 'keys':
      return <ApiKeysPage />;
    case 'analytics':
      return <AnalyticsPage />;
    case 'logs':
      return <LogsPage />;
    case 'settings':
      return <SettingsPage onChanged={onSettingsChanged} initialTab={window.location.hash.includes('router') ? 'router' : window.location.hash.includes('update') ? 'system' : undefined} />;
    default:
      return <DashboardPage navigate={navigate} />;
  }
}
