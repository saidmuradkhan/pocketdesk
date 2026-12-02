// Reminders: say "sabah saat 9-da həkimə zəng etməyi xatırlat" and the Android app sets an alarm
// and, if wanted, emails you at that time. Everything is stored and run by the app on the phone,
// so it works with the PC off. The PC gets a copy only to ring its own alarm too.
import type { Conn } from './conn';
import { nativeApp } from './native';
import { parseReminder, type Lang } from './remparse';
import { esc } from './store';
import { $, buzz, toast } from './ui';

export interface Reminder {
  id: string;
  at: number; // ms epoch
  text: string;
  email: boolean;
}

let conn: Conn;
let editing: Reminder | null = null;

const app = nativeApp;
const supported = !!app && typeof app.saveReminder === 'function';

function lang(): string {
  try {
    return localStorage.getItem('pocketdesk.voiceLang') || 'az-AZ';
  } catch {
    return 'az-AZ';
  }
}

function list(): Reminder[] {
  if (!supported) return [];
  try {
    return (JSON.parse(app!.reminders!()) as Reminder[]).sort((a, b) => a.at - b.at);
  } catch {
    return [];
  }
}

/** Send the upcoming reminders to the PC so it can ring too. */
export function syncReminders(): void {
  if (!supported) return;
  conn.send({ t: 'reminders', items: list().map(({ id, at, text }) => ({ id, at, text })) });
}

// ---------------------------------------------------------------- formatting
const pad = (n: number) => String(n).padStart(2, '0');
const toInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

function when(at: number): string {
  const d = new Date(at);
  const today = new Date();
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() -
    new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86_400_000);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const l = lang().slice(0, 2);
  const words: Record<string, [string, string]> = { az: ['Bu gün', 'Sabah'], ru: ['Сегодня', 'Завтра'], en: ['Today', 'Tomorrow'] };
  const [t0, t1] = words[l] ?? words.en;
  if (days === 0) return `${t0} ${time}`;
  if (days === 1) return `${t1} ${time}`;
  const locale = l === 'az' ? 'az-Latn-AZ' : l === 'ru' ? 'ru-RU' : 'en-GB';
  return `${d.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}

// ---------------------------------------------------------------- views
function render(): void {
  const items = list();
  const ul = $('rem-list');
  ul.innerHTML = items.length
    ? items
        .map(
          (r) => `<li><span><b>${esc(when(r.at))}</b> · ${esc(r.text)}${r.email ? ' <span title="Email">✉️</span>' : ''}</span>
            <button type="button" class="icon ghost" data-del="${esc(r.id)}" aria-label="Delete reminder">🗑</button></li>`,
        )
        .join('')
    : '<li class="muted">No reminders yet</li>';
  ul.querySelectorAll<HTMLButtonElement>('[data-del]').forEach((b) => {
    b.onclick = () => {
      app!.deleteReminder!(b.dataset.del!);
      buzz();
      render();
      syncReminders();
    };
  });
  checkAlarmAccess();
}

/** Tell the user when Android would stop the alarm from ringing properly. */
function checkAlarmAccess(): void {
  const el = $('rem-perm');
  let st: { notifications?: boolean; exact?: boolean; fullScreen?: boolean } = {};
  try {
    st = JSON.parse(app!.alarmStatus!());
  } catch {
    /* older app */
  }
  const missing = (
    [
      ['notifications', 'Allow notifications, or the alarm can’t ring'],
      ['exact', 'Allow “Alarms & reminders” so it rings on time'],
      ['fullScreen', 'Allow full-screen alerts so it shows over the lock screen'],
    ] as const
  ).filter(([k]) => st[k] === false);
  el.hidden = !missing.length;
  el.innerHTML = missing
    .map(([k, text]) => `<button type="button" class="ghost small" data-fix="${k}">⚠️ ${esc(text)}</button>`)
    .join('');
  el.querySelectorAll<HTMLButtonElement>('[data-fix]').forEach((b) => (b.onclick = () => app!.fixAlarm!(b.dataset.fix!)));
}

function mailReady(): boolean {
  try {
    const m = JSON.parse(app!.mailSettings!()) as { to?: string; hasPassword?: boolean };
    return !!(m.to && m.hasPassword);
  } catch {
    return false;
  }
}

function openEditor(r: Partial<Reminder>): void {
  editing = {
    id: r.id ?? Math.random().toString(36).slice(2, 10),
    at: r.at ?? Date.now() + 3_600_000,
    text: r.text ?? '',
    email: r.email ?? mailReady(),
  };
  $<HTMLInputElement>('rem-text').value = editing.text;
  const at = new Date(editing.at);
  at.setSeconds(0, 0);
  $<HTMLInputElement>('rem-at').value = toInput(at);
  $<HTMLInputElement>('rem-email').checked = editing.email;
  $('rem-edit').hidden = false;
  $('rem-mic').hidden = true;
  (editing.text ? $('rem-at') : $('rem-text')).focus();
}

function closeEditor(): void {
  editing = null;
  $('rem-edit').hidden = true;
  $('rem-mic').hidden = false;
}

function save(): void {
  if (!editing) return;
  const text = $<HTMLInputElement>('rem-text').value.trim();
  const at = new Date($<HTMLInputElement>('rem-at').value).getTime();
  if (!text) return toast('Write what to remind you about', 'error');
  if (!Number.isFinite(at)) return toast('Pick a date and time', 'error');
  if (at < Date.now() + 30_000) return toast('That time has already passed', 'error');
  const email = $<HTMLInputElement>('rem-email').checked;
  if (email && !mailReady()) return toast('Set up the email first (✉️ Email settings)', 'error');
  const err = app!.saveReminder!(JSON.stringify({ ...editing, text, at, email }));
  if (err) return toast(err, 'error');
  buzz(15);
  toast(`⏰ ${when(at)} · ${text}`);
  closeEditor();
  render();
  syncReminders();
}

// ---------------------------------------------------------------- voice
function listen(): void {
  $('rem-mic').classList.add('on');
  app!.listen!(lang());
}

function onVoice(e: Event): void {
  $('rem-mic').classList.remove('on');
  const d = (e as CustomEvent<{ text?: string; error?: string }>).detail ?? {};
  if (d.error) return toast(d.error, 'error');
  if (!d.text) return;
  const p = parseReminder(d.text, new Date(), lang().slice(0, 2) as Lang);
  openEditor({ text: p.text || d.text, at: p.at?.getTime() });
  if (!p.at) toast('Say or pick the time for it', 'info');
}

// ---------------------------------------------------------------- email settings
function showMail(on: boolean): void {
  $('rem-main').hidden = on;
  $('rem-mail').hidden = !on;
  if (!on) return;
  let m: { to?: string; from?: string; host?: string; port?: number; hasPassword?: boolean } = {};
  try {
    m = JSON.parse(app!.mailSettings!());
  } catch {
    /* none yet */
  }
  $<HTMLInputElement>('mail-to').value = m.to ?? '';
  $<HTMLInputElement>('mail-from').value = m.from ?? '';
  $<HTMLInputElement>('mail-pass').value = '';
  $<HTMLInputElement>('mail-pass').placeholder = m.hasPassword ? 'Saved (leave empty to keep it)' : '16-letter Google app password';
  $<HTMLInputElement>('mail-host').value = m.host && m.host !== 'smtp.gmail.com' ? m.host : '';
  $<HTMLInputElement>('mail-port').value = m.port && m.port !== 465 ? String(m.port) : '';
  $('mail-result').textContent = '';
}

function saveMail(): boolean {
  const cfg = {
    to: $<HTMLInputElement>('mail-to').value.trim(),
    from: $<HTMLInputElement>('mail-from').value.trim(),
    pass: $<HTMLInputElement>('mail-pass').value.replace(/\s+/g, ''),
    host: $<HTMLInputElement>('mail-host').value.trim() || 'smtp.gmail.com',
    port: Number($<HTMLInputElement>('mail-port').value) || 465,
  };
  const err = app!.setMailSettings!(JSON.stringify(cfg));
  $('mail-result').textContent = err || 'Saved';
  return !err;
}

// ---------------------------------------------------------------- init
export function initReminders(c: Conn): void {
  conn = c;
  const dlg = $<HTMLDialogElement>('rem-dlg');
  $('rem-btn').onclick = () => {
    $('rem-noapp').hidden = supported;
    $('rem-main').hidden = !supported;
    $('rem-mail').hidden = true;
    if (supported) {
      $<HTMLSelectElement>('rem-lang').value = lang();
      closeEditor();
      render();
    }
    dlg.showModal();
  };
  if (!supported) return;
  $('rem-mic').onclick = listen;
  window.addEventListener('pd-voice', onVoice);
  window.addEventListener('pd-mail', (e) => {
    const d = (e as CustomEvent<{ ok: boolean; text: string }>).detail;
    $('mail-result').textContent = d.ok ? '✓ Test email sent — check your inbox' : `✗ ${d.text}`;
  });
  $('rem-new').onclick = () => openEditor({});
  $('rem-cancel').onclick = closeEditor;
  $('rem-save').onclick = save;
  $<HTMLSelectElement>('rem-lang').onchange = (e) => {
    try {
      localStorage.setItem('pocketdesk.voiceLang', (e.target as HTMLSelectElement).value);
    } catch {
      /* ignore */
    }
  };
  $('rem-mail-btn').onclick = () => showMail(true);
  $('mail-back').onclick = () => showMail(false);
  $('mail-save').onclick = () => saveMail() && showMail(false);
  $('mail-test').onclick = () => {
    if (!saveMail()) return;
    $('mail-result').textContent = 'Sending…';
    app!.testMail!();
  };
  // Reminders that fired or were snoozed change the list while the app is in the background.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && dlg.open && !$('rem-main').hidden) render();
  });
}
