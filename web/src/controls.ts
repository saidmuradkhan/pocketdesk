// Volume / mic controls, the process list, AI agent prompts and notifications.
import type { AiPrompt } from '../../src/shared/protocol';
import { fillPrompt, readAnswers } from './aiprompt';
import type { Conn } from './conn';
import { esc, on, store } from './store';
import { $, buzz, fmtBytes, toast } from './ui';

let conn: Conn;

// ---------------------------------------------------------------- volume (deck tab + panel widget)
/** Throttled volume changes while a slider is dragged: at most one message every 80 ms. */
let volTimer = 0;
let pendingVol: { what: 'vol' | 'mic'; value: number } | null = null;
export function setVolume(what: 'vol' | 'mic', value: number): void {
  pendingVol = { what, value };
  if (volTimer) return;
  volTimer = window.setTimeout(() => {
    volTimer = 0;
    if (pendingVol) conn.send({ t: 'audio.set', what: pendingVol.what, value: pendingVol.value });
    pendingVol = null;
  }, 80);
}
export function toggleMute(what: 'vol' | 'mic'): void {
  buzz();
  conn.send({ t: 'audio.set', what, mute: 'toggle' });
}

/** True while the user drags a volume slider, so updates from the PC don't make it jump. */
export let draggingVolume = false;

function renderVolRow(): void {
  const a = store.audio;
  const row = $('vol-row');
  row.hidden = !a || a.vol == null;
  if (!a || a.vol == null) return;
  const slider = $<HTMLInputElement>('vol-slider');
  if (!draggingVolume) slider.value = String(Math.round(a.vol * 100));
  $('vol-value').textContent = a.muted ? 'muted' : `${Math.round(a.vol * 100)}%`;
  $('vol-mute').textContent = a.muted ? '🔇' : '🔊';
  const mic = $('mic-mute');
  mic.hidden = a.mic == null;
  mic.classList.toggle('off', a.micMuted);
  mic.textContent = a.micMuted ? '🚫' : '🎙️';
  mic.setAttribute('aria-label', a.micMuted ? 'Unmute microphone' : 'Mute microphone');
}

export function bindSlider(el: HTMLInputElement, what: 'vol' | 'mic'): void {
  el.addEventListener('pointerdown', () => (draggingVolume = true));
  const end = () => setTimeout(() => (draggingVolume = false), 400);
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('input', () => setVolume(what, +el.value / 100));
}

// ---------------------------------------------------------------- processes (stats tab + panel widget)
function renderProcs(): void {
  const ul = $('procs');
  if (!store.procs.length) {
    ul.innerHTML = '';
    return;
  }
  ul.replaceChildren(
    ...store.procs.slice(0, 25).map((p) => {
      const li = document.createElement('li');
      li.innerHTML = `<span class="proc-name">${esc(p.name)}</span>
        <span class="muted small proc-num">${p.cpu.toFixed(1)}%</span>
        <span class="muted small proc-num">${fmtBytes(p.mem)}</span>`;
      const x = document.createElement('button');
      x.className = 'icon';
      x.textContent = '✕';
      x.setAttribute('aria-label', `Close ${p.name}`);
      x.onclick = () => killProc(p.pid, p.name);
      li.append(x);
      return li;
    }),
  );
}

export function killProc(pid: number, name: string): void {
  if (confirm(`Close ${name} on the PC? Unsaved work in it will be lost.`)) conn.send({ t: 'proc.kill', pid });
}

let procTimer = 0;
export function refreshProcs(): void {
  conn.send({ t: 'procs' });
}
function stopProcs(): void {
  clearInterval(procTimer);
  procTimer = 0;
  $('procs-load').textContent = 'Show';
}

// ---------------------------------------------------------------- Claude Code permission prompts
let shown: AiPrompt | null = null;
const dismissed = new Set<string>();
let countdown = 0;

function onAi(): void {
  const prompts = store.ai.prompts;
  // The prompt on screen was answered (here, on another phone, or in the terminal).
  if (shown && !prompts.some((p) => p.id === shown!.id)) closePrompt();
  if (shown) return;
  const next = prompts.find((p) => !dismissed.has(p.id));
  if (next) openPrompt(next);
}

function openPrompt(p: AiPrompt): void {
  shown = p;
  fillPrompt(p);
  const left = () => {
    const s = Math.max(0, Math.round((p.expires - Date.now()) / 1000));
    $('ai-left').textContent = s ? `If you don't answer in ${s}s, the PC asks in the terminal instead.` : 'Asking in the terminal now.';
  };
  left();
  clearInterval(countdown);
  countdown = window.setInterval(left, 1000);
  const dlg = $<HTMLDialogElement>('ai-dlg');
  dlg.returnValue = '';
  if (!dlg.open) dlg.showModal();
  if ('vibrate' in navigator) navigator.vibrate([60, 60, 60]);
}

function closePrompt(): void {
  shown = null;
  clearInterval(countdown);
  const dlg = $<HTMLDialogElement>('ai-dlg');
  if (dlg.open) dlg.close('gone');
}

export function answerPrompt(id: string, choice: string, answers?: Record<string, string>): void {
  buzz(15);
  dismissed.add(id);
  const allow = choice === 'allow' || choice === 'always';
  if (!conn.send({ t: 'ai.answer', id, allow, choice, answers })) toast('Not connected', 'error');
}

export function reopenPrompts(): void {
  dismissed.clear();
  onAi();
}

// ---------------------------------------------------------------- init
export function initControls(c: Conn): void {
  conn = c;
  on('audio', renderVolRow);
  bindSlider($<HTMLInputElement>('vol-slider'), 'vol');
  $('vol-mute').onclick = () => toggleMute('vol');
  $('mic-mute').onclick = () => toggleMute('mic');

  on('procs', renderProcs);
  $('procs-load').onclick = () => {
    if (procTimer) return stopProcs();
    refreshProcs();
    procTimer = window.setInterval(refreshProcs, 5000);
    $('procs-load').textContent = 'Hide';
  };
  // Leaving the Stats tab stops the refresh.
  new MutationObserver(() => {
    if ($('view-stats').hidden && procTimer) {
      stopProcs();
      store.procs = [];
      renderProcs();
    }
  }).observe($('view-stats'), { attributes: true, attributeFilter: ['hidden'] });

  on('ai', onAi);
  const dlg = $<HTMLDialogElement>('ai-dlg');
  // Questions need an answer before "Send answer" closes the sheet.
  dlg.querySelector('form')!.addEventListener('submit', (e) => {
    const btn = (e as SubmitEvent).submitter as HTMLButtonElement | null;
    if (btn?.value === 'answer' && shown && !readAnswers(shown)) e.preventDefault();
  });
  dlg.addEventListener('close', () => {
    const p = shown;
    shown = null;
    clearInterval(countdown);
    if (!p) return;
    const v = dlg.returnValue;
    if (v === 'answer') answerPrompt(p.id, 'answer', readAnswers(p) ?? undefined);
    else if (v && v !== 'later' && v !== 'gone') answerPrompt(p.id, v);
    else dismissed.add(p.id); // "Later" or back gesture: it stays in the AI widget
    setTimeout(onAi, 50); // show the next one, if any
  });
}

export function notify(title: string, text: string): void {
  toast(`${title}: ${text}`);
  if ('vibrate' in navigator) navigator.vibrate([30, 40, 30]);
}
