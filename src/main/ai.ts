// Claude Code on the phone: sessions and permission prompts.
//
// PocketDesk adds HTTP hooks to ~/.claude/settings.json. Claude Code then POSTs its hook events to
// the local server (loopback only, with a secret header). Status events update the session list;
// a PermissionRequest is held until a phone answers Allow / Deny. If nobody answers in time, or no
// phone is connected, the hook returns nothing and Claude Code shows its normal prompt.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AiPrompt, AiSession } from '../shared/protocol';

const ANSWER_TIMEOUT_MS = 110_000; // the hook itself is registered with a 120 s timeout
const STALE_MS = 6 * 3600_000;
const HOOK_PATH = '/api/ai/claude';
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'Notification', 'Stop', 'SessionEnd'];

type HookInput = {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  prompt?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  message?: string;
  notification_type?: string;
};

interface Pending {
  prompt: AiPrompt;
  resolve: (out: object | null) => void;
}

const short = (s: string, n = 140) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** One readable line for what a tool is about to do. */
function describeTool(tool: string, input: Record<string, unknown> = {}): string {
  const pick = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  const v =
    pick('command') ||
    pick('file_path') ||
    pick('path') ||
    pick('url') ||
    pick('pattern') ||
    pick('query') ||
    pick('description') ||
    JSON.stringify(input);
  return short(v.replace(/\s+/g, ' ').trim(), 300);
}

/** Emits 'change' whenever sessions or prompts change. */
export class AiBridge extends EventEmitter {
  private sessions = new Map<string, AiSession>();
  private pending = new Map<string, Pending>();

  constructor(private hasPhones: () => boolean) {
    super();
    setInterval(() => {
      let changed = false;
      for (const [id, s] of this.sessions) {
        if (Date.now() - s.updated > STALE_MS) {
          this.sessions.delete(id);
          changed = true;
        }
      }
      if (changed) this.emit('change');
    }, 60_000).unref();
  }

  snapshot(): { sessions: AiSession[]; prompts: AiPrompt[] } {
    return {
      sessions: [...this.sessions.values()].sort((a, b) => b.updated - a.updated),
      prompts: [...this.pending.values()].map((p) => p.prompt),
    };
  }

  /** Handle one hook call. Resolves with the JSON body to send back, or null for "no decision". */
  async handle(input: HookInput): Promise<object | null> {
    const event = input.hook_event_name ?? '';
    const sid = String(input.session_id ?? '').slice(0, 80);
    if (!sid) return null;
    const cwd = String(input.cwd ?? '');
    let s = this.sessions.get(sid);
    if (!s && event !== 'SessionEnd') {
      // Split on both separators: Claude Code may run in WSL or Git Bash and report either style.
      const project = cwd.split(/[\\/]/).filter(Boolean).pop() || 'Claude Code';
      s = { id: sid, agent: 'claude', project, cwd, state: 'idle', detail: '', updated: Date.now() };
      this.sessions.set(sid, s);
    }
    const touch = (state: AiSession['state'], detail?: string) => {
      if (!s) return;
      s.state = state;
      if (detail != null) s.detail = short(detail);
      s.updated = Date.now();
      if (cwd) s.cwd = cwd;
    };

    switch (event) {
      case 'SessionStart':
        touch('idle', 'Session started');
        break;
      case 'UserPromptSubmit':
        touch('working', String(input.prompt ?? ''));
        break;
      case 'PreToolUse':
        touch('working', `${input.tool_name}: ${describeTool(String(input.tool_name), input.tool_input)}`);
        break;
      case 'Notification':
        if (input.notification_type !== 'permission_prompt') touch('waiting', String(input.message ?? 'Waiting for you'));
        break;
      case 'Stop':
        touch('idle', s?.detail);
        this.dropPrompts(sid);
        break;
      case 'SessionEnd':
        this.sessions.delete(sid);
        this.dropPrompts(sid);
        break;
      case 'PermissionRequest':
        touch('waiting', `Wants to use ${input.tool_name}`);
        this.emit('change');
        return this.ask(s!, String(input.tool_name ?? 'tool'), input.tool_input);
    }
    this.emit('change');
    return null;
  }

  private ask(s: AiSession, tool: string, toolInput?: Record<string, unknown>): Promise<object | null> {
    if (!this.hasPhones()) return Promise.resolve(null); // nobody to ask: use the normal prompt
    const now = Date.now();
    const prompt: AiPrompt = {
      id: crypto.randomBytes(8).toString('hex'),
      sessionId: s.id,
      agent: 'claude',
      project: s.project,
      tool,
      detail: describeTool(tool, toolInput),
      created: now,
      expires: now + ANSWER_TIMEOUT_MS,
    };
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.finish(prompt.id, null), ANSWER_TIMEOUT_MS);
      this.pending.set(prompt.id, {
        prompt,
        resolve: (out) => {
          clearTimeout(timer);
          resolve(out);
        },
      });
      this.emit('change');
      this.emit('prompt', prompt);
    });
  }

  /** The phone answered. Returns false if the prompt is gone (answered elsewhere or expired). */
  answer(id: string, allow: boolean): boolean {
    const decision = allow
      ? { behavior: 'allow' }
      : { behavior: 'deny', message: 'Denied from PocketDesk on the phone', interrupt: false };
    return this.finish(id, { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
  }

  private finish(id: string, out: object | null): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    this.pending.delete(id);
    const s = this.sessions.get(p.prompt.sessionId);
    if (s) {
      s.state = out ? 'working' : 'waiting';
      s.updated = Date.now();
    }
    p.resolve(out);
    this.emit('change');
    return true;
  }

  private dropPrompts(sid: string): void {
    for (const [id, p] of this.pending) if (p.prompt.sessionId === sid) this.finish(id, null);
  }
}

// ---------------------------------------------------------------- ~/.claude/settings.json
const settingsFile = () => path.join(os.homedir(), '.claude', 'settings.json');

type HookEntry = { matcher?: string; hooks: { type: string; url?: string; [k: string]: unknown }[] };
type Settings = { hooks?: Record<string, HookEntry[]>; [k: string]: unknown };

function readSettings(): Settings {
  const file = settingsFile();
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as Settings;
  } catch {
    throw new Error(`${file} isn't valid JSON, so PocketDesk won't touch it`);
  }
}

function writeSettings(s: Settings): void {
  const file = settingsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const backup = file + '.pocketdesk-backup';
  if (fs.existsSync(file) && !fs.existsSync(backup)) fs.copyFileSync(file, backup);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

const isOurs = (h: { url?: string }) => typeof h.url === 'string' && h.url.includes(HOOK_PATH);

function withoutOurs(s: Settings): Settings {
  if (!s.hooks) return s;
  for (const [event, entries] of Object.entries(s.hooks)) {
    const kept = entries
      .map((e) => ({ ...e, hooks: (e.hooks ?? []).filter((h) => !isOurs(h)) }))
      .filter((e) => e.hooks.length > 0);
    if (kept.length) s.hooks[event] = kept;
    else delete s.hooks[event];
  }
  if (!Object.keys(s.hooks).length) delete s.hooks;
  return s;
}

export function claudeHooksInstalled(): boolean {
  try {
    const s = readSettings();
    return Object.values(s.hooks ?? {}).some((entries) => entries.some((e) => (e.hooks ?? []).some(isOurs)));
  } catch {
    return false;
  }
}

/** Add (or refresh, e.g. after a port change) PocketDesk's hooks, keeping everything else. */
export function installClaudeHooks(port: number, key: string): void {
  const s = withoutOurs(readSettings());
  s.hooks ??= {};
  for (const event of EVENTS) {
    const hook = {
      type: 'http',
      url: `http://127.0.0.1:${port}${HOOK_PATH}`,
      headers: { 'X-PocketDesk-Key': key },
      timeout: event === 'PermissionRequest' ? 120 : 5,
    };
    (s.hooks[event] ??= []).push({ hooks: [hook] });
  }
  writeSettings(s);
}

export function uninstallClaudeHooks(): void {
  if (!fs.existsSync(settingsFile())) return;
  writeSettings(withoutOurs(readSettings()));
}

export function claudeHookPort(): number | null {
  try {
    for (const entries of Object.values(readSettings().hooks ?? {})) {
      for (const e of entries) for (const h of e.hooks ?? []) if (isOurs(h)) return Number(new URL(h.url!).port);
    }
  } catch {
    /* unreadable */
  }
  return null;
}

export { HOOK_PATH };
