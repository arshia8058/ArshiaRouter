import { useState } from 'react';
import type { FormEvent } from 'react';
import { post } from '../lib/api';
import { Button, Field, Input } from '../components/ui';
import { useTheme } from '../components/Layout';

export function LoginPage({ setup, instanceName, onDone }: { setup: boolean; instanceName: string; onDone: () => void }) {
  useTheme();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (setup && password !== password2) {
      setError('تکرار رمز عبور یکسان نیست');
      return;
    }
    setBusy(true);
    try {
      if (setup) await post('/api/auth/setup', { username, password, setupToken: token });
      else await post('/api/auth/login', { username, password });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm animate-pop">
        <div className="mb-6 flex flex-col items-center text-center">
          <img src="/favicon.svg" alt="" className="mb-3 h-14 w-14 rounded-2xl" />
          <div className="ltr text-lg font-bold">{instanceName}</div>
          <div className="text-xs text-muted">مدیریت AI API Router</div>
        </div>
        <form onSubmit={submit} className="card space-y-4 p-5">
          <div>
            <h1 className="font-semibold">{setup ? 'راه‌اندازی اولیه' : 'ورود به پنل'}</h1>
            <p className="mt-1 text-xs leading-6 text-muted">
              {setup
                ? 'حساب مدیر را بسازید. توکن راه‌اندازی هنگام اجرای سرور در کنسول چاپ شده و در فایل data/setup-token.txt ذخیره شده است.'
                : 'نام کاربری و رمز عبور مدیر را وارد کنید.'}
            </p>
          </div>
          {setup && (
            <Field label="توکن راه‌اندازی">
              <Input className="ltr" value={token} onChange={(e) => setToken(e.target.value)} required autoComplete="off" />
            </Field>
          )}
          <Field label="نام کاربری" hint={setup ? 'حروف انگلیسی، عدد و . _ @ -' : undefined}>
            <Input className="ltr" value={username} onChange={(e) => setUsername(e.target.value)} required autoComplete="username" autoFocus />
          </Field>
          <Field label="رمز عبور" hint={setup ? 'حداقل ۱۰ نویسه، ترکیبی از حداقل دو نوع نویسه' : undefined}>
            <Input className="ltr" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete={setup ? 'new-password' : 'current-password'} />
          </Field>
          {setup && (
            <Field label="تکرار رمز عبور">
              <Input className="ltr" type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} required autoComplete="new-password" />
            </Field>
          )}
          {error && <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">{error}</div>}
          <Button type="submit" variant="primary" className="w-full" loading={busy}>
            {setup ? 'ساخت حساب و ورود' : 'ورود'}
          </Button>
        </form>
      </div>
    </div>
  );
}
