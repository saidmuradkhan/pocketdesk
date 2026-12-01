export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let toastTimer = 0;
export function toast(text: string, kind: 'info' | 'error' = 'info'): void {
  const el = $('toast');
  el.textContent = text;
  el.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.className = 'toast'), 2600);
}

export const settings = {
  get sens(): number {
    return num('sens', 1.6);
  },
  get scrollSens(): number {
    return num('scrollSens', 1);
  },
  get haptics(): boolean {
    return read('haptics') !== '0';
  },
  get autoFs(): boolean {
    return read('autoFs') !== '0';
  },
  set(key: 'sens' | 'scrollSens' | 'haptics' | 'autoFs', value: string) {
    try {
      localStorage.setItem('pocketdesk.' + key, value);
    } catch {
      /* ignore */
    }
  },
};
function read(key: string): string | null {
  try {
    return localStorage.getItem('pocketdesk.' + key);
  } catch {
    return null;
  }
}
function num(key: string, def: number): number {
  const v = parseFloat(read(key) ?? '');
  return Number.isFinite(v) ? v : def;
}

/** Light / dark / '' (follow the phone). Applied before the first paint by main.ts. */
export function applyTheme(t?: string): void {
  let theme = t;
  if (theme === undefined) {
    try {
      theme = localStorage.getItem('pocketdesk.theme') ?? '';
    } catch {
      theme = '';
    }
  } else {
    try {
      localStorage.setItem('pocketdesk.theme', theme);
    } catch {
      /* ignore */
    }
  }
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  const light = theme === 'light' || (!theme && matchMedia('(prefers-color-scheme: light)').matches);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? '#f3f4f8' : '#0b0d12');
}

export function buzz(ms = 8): void {
  if (!settings.haptics) return;
  // The Android app vibrates natively (WebView has no navigator.vibrate).
  const app = (window as Window & { PocketDeskApp?: { vibrate(ms: number): void } }).PocketDeskApp;
  if (app) app.vibrate(Math.max(10, ms));
  else if ('vibrate' in navigator) navigator.vibrate(ms);
}

export function fmtBytes(n: number): string {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(n < 10 && i ? 1 : 0)} ${u[i]}`;
}

/** Copy text to the phone clipboard; falls back to execCommand on plain-HTTP pages. */
export async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through */
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
  document.body.append(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}
