const nf = new Intl.NumberFormat('fa-IR');
const nf1 = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 1 });
const nf4 = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 4 });

export const fa = (n: number | null | undefined) => (n == null || Number.isNaN(n) ? '—' : nf.format(Math.round(n)));
export const fa1 = (n: number | null | undefined) => (n == null || Number.isNaN(n) ? '—' : nf1.format(n));

export function compact(n: number | null | undefined): string {
  if (n == null) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${nf1.format(n / 1e9)}B`;
  if (abs >= 1e6) return `${nf1.format(n / 1e6)}M`;
  if (abs >= 1e4) return `${nf1.format(n / 1e3)}K`;
  return nf.format(Math.round(n));
}

export function usd(n: number | null | undefined): string {
  if (n == null) return '—';
  if (n === 0) return '$۰';
  return `$${nf4.format(n)}`;
}

export function ms(n: number | null | undefined): string {
  if (n == null) return '—';
  if (n >= 10_000) return `${nf1.format(n / 1000)} ث`;
  return `${nf.format(Math.round(n))} ms`;
}

export function bytes(n: number | null | undefined): string {
  if (n == null) return '—';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${nf1.format(v)} ${u[i]}`;
}

const dtf = new Intl.DateTimeFormat('fa-IR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const tf = new Intl.DateTimeFormat('fa-IR', { hour: '2-digit', minute: '2-digit' });
const df = new Intl.DateTimeFormat('fa-IR', { month: 'short', day: 'numeric' });

export const dateTime = (t: number | null | undefined) => (t ? dtf.format(new Date(t)) : '—');
export const timeOnly = (t: number) => tf.format(new Date(t));
export const dayOnly = (t: number) => df.format(new Date(t));

export function ago(t: number | null | undefined): string {
  if (!t) return '—';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 0) return `${fa(-s)} ثانیه دیگر`;
  if (s < 60) return `${fa(s)} ثانیه پیش`;
  if (s < 3600) return `${fa(Math.floor(s / 60))} دقیقه پیش`;
  if (s < 86400) return `${fa(Math.floor(s / 3600))} ساعت پیش`;
  return `${fa(Math.floor(s / 86400))} روز پیش`;
}

export function duration(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d) return `${fa(d)} روز و ${fa(h)} ساعت`;
  if (h) return `${fa(h)} ساعت و ${fa(m)} دقیقه`;
  return `${fa(m)} دقیقه`;
}

export function pct(a: number, b: number): string {
  if (!b) return '—';
  return `${nf1.format((a / b) * 100)}٪`;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}
