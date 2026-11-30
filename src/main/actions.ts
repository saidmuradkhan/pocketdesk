import { shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type { DeckAction } from '../shared/protocol';
import { media, pressCombo, typeText } from './input';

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

export function runAction(action: DeckAction): void {
  switch (action.kind) {
    case 'hotkey':
      pressCombo(action.keys);
      break;
    case 'text':
      typeText(action.text);
      break;
    case 'url': {
      const url = /^[a-z][a-z0-9+.-]*:/i.test(action.url) ? action.url : `https://${action.url}`;
      if (!/^(https?|mailto|tel|spotify|steam|discord|zoommtg|ms-[a-z-]+):/i.test(url)) {
        throw new Error('Only web and app links are allowed here — use "Open app/file" for others');
      }
      void shell.openExternal(url);
      break;
    }
    case 'open':
      openTarget(action.target);
      break;
    case 'media':
      media(action.action);
      break;
  }
}
