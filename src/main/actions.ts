import { shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type { DeckAction, MediaAction } from '../shared/protocol';
import { media, pressCombo, typeText } from './input';

export interface ActionContext {
  /** Call a Home Assistant service (credentials stay on the PC). */
  haCall: (service: string, entity: string) => Promise<void>;
}

/** Open an app name, file path or URI the way the OS launcher would. */
function openTarget(target: string): void {
  const t = target.trim();
  if (!t) throw new Error('Nothing to open');
  if (fs.existsSync(t)) {
    void shell.openPath(t);
    return;
  }
  if (process.platform === 'win32') {
    // `start` resolves registered apps (calc, chrome, spotify:, ms-settings:) and accepts arguments.
    spawn('cmd.exe', ['/d', '/c', `start "" ${t}`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
    }).unref();
  } else if (process.platform === 'darwin') {
    const args = /^[a-z][a-z0-9+.-]*:/i.test(t) ? [t] : ['-a', t];
    spawn('open', args, { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [t], { detached: true, stdio: 'ignore' }).unref();
  }
}

export function openUrl(raw: string): void {
  const url = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  if (!/^(https?|mailto|tel|spotify|steam|discord|zoommtg|ms-[a-z-]+):/i.test(url)) {
    throw new Error('Only web and app links are allowed here — use "Open app/file" for others');
  }
  void shell.openExternal(url);
}

const MEDIA = new Set(['play', 'next', 'prev', 'mute', 'vol_up', 'vol_down']);
const MAX_STEPS = 50;
const MAX_WAIT_MS = 10_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Macro syntax, one step per line:
 *   key mod+shift+s · text Hello · wait 500 · open notepad · url github.com · media play
 * Blank lines and lines starting with # are ignored.
 */
export function parseMacro(steps: string): { op: string; arg: string }[] {
  const out: { op: string; arg: string }[] = [];
  for (const [i, raw] of steps.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const sp = line.indexOf(' ');
    const op = (sp < 0 ? line : line.slice(0, sp)).toLowerCase();
    const arg = sp < 0 ? '' : line.slice(sp + 1).trim();
    if (!['key', 'text', 'wait', 'open', 'url', 'media'].includes(op)) {
      throw new Error(`Line ${i + 1}: unknown step "${op}" (use key, text, wait, open, url or media)`);
    }
    if (op === 'media' && !MEDIA.has(arg)) throw new Error(`Line ${i + 1}: media needs play, next, prev, mute, vol_up or vol_down`);
    if (op === 'wait' && !(+arg >= 0)) throw new Error(`Line ${i + 1}: wait needs milliseconds, e.g. "wait 500"`);
    out.push({ op, arg });
  }
  if (out.length > MAX_STEPS) throw new Error(`A macro can have at most ${MAX_STEPS} steps`);
  return out;
}

let macroRunning = false;

async function runMacro(steps: string): Promise<void> {
  const parsed = parseMacro(steps);
  if (macroRunning) throw new Error('Another macro is still running');
  macroRunning = true;
  try {
    for (const { op, arg } of parsed) {
      switch (op) {
        case 'key':
          pressCombo(arg);
          break;
        case 'text':
          typeText(arg);
          break;
        case 'wait':
          await sleep(Math.min(MAX_WAIT_MS, +arg));
          break;
        case 'open':
          openTarget(arg);
          break;
        case 'url':
          openUrl(arg);
          break;
        case 'media':
          media(arg as MediaAction);
          break;
      }
      await sleep(30); // let the OS catch up between steps
    }
  } finally {
    macroRunning = false;
  }
}

export async function runAction(action: DeckAction, ctx: ActionContext): Promise<void> {
  switch (action.kind) {
    case 'hotkey':
      pressCombo(action.keys);
      break;
    case 'text':
      typeText(action.text);
      break;
    case 'url':
      openUrl(action.url);
      break;
    case 'open':
      openTarget(action.target);
      break;
    case 'media':
      media(action.action);
      break;
    case 'macro':
      await runMacro(action.steps);
      break;
    case 'ha':
      await ctx.haCall(action.service, action.entity);
      break;
  }
}
