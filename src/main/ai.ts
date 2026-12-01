// AI coding agents on the phone: sessions, permission prompts and multiple-choice questions.
//
// - Claude Code: HTTP hooks in ~/.claude/settings.json post straight to the local server.
// - Codex CLI and Gemini CLI: command hooks run a small script (~/.pocketdesk/pocketdesk-hook.js)
//   that forwards the hook's JSON to the local server and prints the reply.
// - Anything else: scripts can call POST /api/ai/ask and /api/ai/status (see README).
//
// Every call is loopback-only and carries a secret key. A prompt is held until a phone answers. If
// nobody answers in time, or no phone is connected, the hook gets no decision and the agent asks in
// its own terminal as usual.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AiChoice, AiPrompt, AiQuestion, AiSession } from '../shared/protocol';

const ANSWER_TIMEOUT_MS = 110_000; // hooks are registered with a 120-130 s timeout
const STALE_MS = 6 * 3600_000;
const HOOK_PATH = '/api/ai/claude';
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'Notification', 'Stop', 'SessionEnd'];

export const AGENT_NAMES: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' };

type HookInput = {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  prompt?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  message?: string;
  notification_type?: string;
  permission_suggestions?: unknown[];
};

interface Pending {
  prompt: AiPrompt;
  /** Builds the hook's reply from the phone's answer; null = no decision. */
  reply: (choice: string, answers?: Record<string, string>) => object | null;
  resolve: (out: object | null) => void;
}

const short = (s: string, n = 140) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const str = (v: unknown, n = 300) => (typeof v === 'string' ? v.slice(0, n) : '');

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

/** Claude Code's AskUserQuestion input → a clean list of questions (or null if it doesn't look right). */
function readQuestions(input: Record<string, unknown> | undefined): AiQuestion[] | null {
  const raw = input?.questions;
  if (!Array.isArray(raw) || !raw.length) return null;
  const out: AiQuestion[] = [];
  for (const q of raw.slice(0, 6)) {
    if (!q || typeof q !== 'object') return null;
    const o = q as Record<string, unknown>;
    const options = Array.isArray(o.options)
      ? o.options
          .slice(0, 8)
          .map((x) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {}))
          .map((x) => ({ label: str(x.label, 120), description: str(x.description, 300) }))
          .filter((x) => x.label)
      : [];
    const question = str(o.question, 500);
    if (!question || !options.length) return null;
    out.push({ question, header: str(o.header, 40), options, multiSelect: o.multiSelect === true });
  }
  return out;
}

/** Emits 'change' when sessions or prompts change and 'notify' (title, text) for phone notifications. */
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

  private session(agent: string, sid: string, cwd: string, project?: string): AiSession {
    const key = `${agent}:${sid}`;
    let s = this.sessions.get(key);
    if (!s) {
      // Split on both separators: agents may run in WSL or Git Bash and report either style.
      const name = project || cwd.split(/[\\/]/).filter(Boolean).pop() || AGENT_NAMES[agent] || agent;
      s = { id: key, agent, project: short(name, 60), cwd, state: 'idle', detail: '', updated: Date.now() };
      this.sessions.set(key, s);
    }
    return s;
  }

  /**
   * One hook call from an agent. `ask` marks Claude Code's separate AskUserQuestion hook.
   * Resolves with the JSON to send back, or null for "no decision".
   */
  async handle(input: HookInput, agent = 'claude', ask = false): Promise<object | null> {
    const event = input.hook_event_name ?? '';
    const sid = String(input.session_id ?? '').slice(0, 80);
    if (!sid) return null;
    const cwd = String(input.cwd ?? '');
    const key = `${agent}:${sid}`;
    if (event === 'SessionEnd') {
      this.sessions.delete(key);
      this.dropPrompts(key);
      this.emit('change');
      return null;
    }
    const s = this.session(agent, sid, cwd);
    const touch = (state: AiSession['state'], detail?: string) => {
      s.state = state;
      if (detail != null) s.detail = short(detail);
      s.updated = Date.now();
      if (cwd) s.cwd = cwd;
    };
    const tool = String(input.tool_name ?? 'tool');

    // Claude Code asks a multiple-choice question: let the phone pick the answers.
    if (ask) {
      const questions = tool === 'AskUserQuestion' ? readQuestions(input.tool_input) : null;
      if (!questions) return null;
      touch('waiting', questions[0].question);
      return this.ask(s, {
        tool: 'Question',
        detail: questions.map((q) => q.question).join('\n'),
        kind: 'question',
        questions,
        reply: (choice, answers) => {
          if (choice !== 'answer' || !answers) return null;
          return {
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'allow',
              updatedInput: { ...input.tool_input, answers },
            },
          };
        },
      });
    }

    switch (event) {
      case 'SessionStart':
        touch('idle', 'Session started');
        break;
      case 'UserPromptSubmit':
      case 'BeforeAgent': // Gemini
        touch('working', String(input.prompt ?? ''));
        break;
      case 'PreToolUse':
      case 'BeforeTool': // Gemini
        touch('working', `${tool}: ${describeTool(tool, input.tool_input)}`);
        break;
      case 'Notification':
        if (input.notification_type === 'permission_prompt') break; // shown as a prompt instead
        touch('waiting', String(input.message ?? 'Waiting for you'));
        // Gemini only tells us it is waiting for permission; it can't be answered from here.
        if (agent === 'gemini') this.emit('notify', AGENT_NAMES.gemini, short(String(input.message ?? 'Needs your answer'), 200));
        break;
      case 'Stop':
      case 'AfterAgent': // Gemini
        touch('idle', s.detail);
        this.dropPrompts(key);
        break;
      case 'PermissionRequest': {
        touch('waiting', `Wants to use ${tool}`);
        // "Always allow" is Claude Code only: it passes Claude's own suggested rule back.
        const always =
          agent === 'claude' && Array.isArray(input.permission_suggestions) && input.permission_suggestions.length
            ? input.permission_suggestions
            : null;
        const choices: AiChoice[] = [
          { id: 'deny', label: 'Deny', style: 'deny' },
          ...(always ? [{ id: 'always', label: 'Always allow', detail: "Don't ask again for this" }] : []),
          { id: 'allow', label: 'Allow', style: 'allow' as const },
        ];
        this.emit('change');
        return this.ask(s, {
          tool,
          detail: describeTool(tool, input.tool_input),
          kind: 'permission',
          choices,
          reply: (choice) => {
            let decision: object;
            if (choice === 'allow') decision = { behavior: 'allow' };
            else if (choice === 'always' && always) decision = { behavior: 'allow', updatedPermissions: always };
            else if (choice === 'deny') decision = { behavior: 'deny', message: 'Denied from PocketDesk on the phone' };
            else return null;
            return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
          },
        });
      }
    }
    this.emit('change');
    return null;
  }

  /** POST /api/ai/ask from any tool or script: a question with buttons. Resolves with the chosen label. */
  async askApi(body: Record<string, unknown>): Promise<string | null> {
    const agent = str(body.agent, 40).trim() || 'other';
    const title = str(body.title, 200).trim();
    if (!title) throw new Error('"title" is required');
    const labels = (Array.isArray(body.options) ? body.options : ['Allow', 'Deny'])
      .map((o) => str(o, 80).trim())
      .filter(Boolean)
      .slice(0, 6);
    if (!labels.length) throw new Error('"options" must contain at least one label');
    const project = str(body.project, 60).trim();
    const s = this.session(agent, str(body.session, 80) || project || 'api', '', project || undefined);
    s.state = 'waiting';
    s.detail = short(title);
    s.updated = Date.now();
    const choices = labels.map((label, i) => ({ id: `o${i}`, label }));
    const timeout = Math.min(280, Math.max(10, Number(body.timeout) || 110)) * 1000;
    const out = await this.ask(
      s,
      {
        tool: title,
        detail: str(body.detail, 2000),
        kind: 'permission',
        choices,
        reply: (choice) => {
          const c = choices.find((x) => x.id === choice);
          return c ? { answer: c.label } : null;
        },
      },
      timeout,
    );
    return out ? (out as { answer: string }).answer : null;
  }

  /** POST /api/ai/status: show what a tool is doing in the AI widget. */
  statusApi(body: Record<string, unknown>): void {
    const agent = str(body.agent, 40).trim() || 'other';
    const project = str(body.project, 60).trim();
    const sid = str(body.session, 80) || project || 'api';
    const state = str(body.state, 10);
    if (state === 'done') {
      this.sessions.delete(`${agent}:${sid}`);
      this.dropPrompts(`${agent}:${sid}`);
    } else {
      const s = this.session(agent, sid, '', project || undefined);
      s.state = state === 'working' || state === 'waiting' ? state : 'idle';
      s.detail = short(str(body.detail, 300));
      s.updated = Date.now();
    }
    this.emit('change');
  }

  private ask(
    s: AiSession,
    p: Pick<AiPrompt, 'tool' | 'detail' | 'kind' | 'choices' | 'questions'> & { reply: Pending['reply'] },
    timeout = ANSWER_TIMEOUT_MS,
  ): Promise<object | null> {
    if (!this.hasPhones()) return Promise.resolve(null); // nobody to ask: use the normal prompt
    const now = Date.now();
    const prompt: AiPrompt = {
      id: crypto.randomBytes(8).toString('hex'),
      sessionId: s.id,
      agent: s.agent,
      project: s.project,
      tool: p.tool,
      detail: p.detail,
      kind: p.kind,
      choices: p.choices,
      questions: p.questions,
      created: now,
      expires: now + timeout,
    };
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.finish(prompt.id, null), timeout);
      this.pending.set(prompt.id, {
        prompt,
        reply: p.reply,
        resolve: (out) => {
          clearTimeout(timer);
          resolve(out);
        },
      });
      this.emit('change');
      this.emit('prompt', prompt);
    });
  }

  /**
   * The phone answered. `choice` is an AiChoice id, 'answer' (questions) or 'pc' (answer on the PC).
   * Returns false if the prompt is gone (answered elsewhere or expired).
   */
  answer(id: string, choice: string, answers?: Record<string, string>): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    let clean: Record<string, string> | undefined;
    if (answers && typeof answers === 'object') {
      clean = {};
      for (const q of p.prompt.questions ?? []) {
        const a = answers[q.question];
        if (typeof a === 'string' && a.trim()) clean[q.question] = a.slice(0, 1000);
      }
      if (!Object.keys(clean).length) clean = undefined;
    }
    return this.finish(id, choice === 'pc' ? null : p.reply(choice, clean));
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

// ---------------------------------------------------------------- Claude Code: ~/.claude/settings.json
const claudeFile = () => path.join(os.homedir(), '.claude', 'settings.json');

type HookEntry = { matcher?: string; hooks: { type: string; url?: string; command?: string; name?: string; [k: string]: unknown }[] };
type Settings = { hooks?: Record<string, HookEntry[]>; [k: string]: unknown };

function readJson(file: string): Settings {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as Settings;
  } catch {
    throw new Error(`${file} isn't valid JSON, so PocketDesk won't touch it`);
  }
}

/** Write atomically, keeping a one-time backup of the user's original file. */
function writeFileSafe(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const backup = file + '.pocketdesk-backup';
  if (fs.existsSync(file) && !fs.existsSync(backup)) fs.copyFileSync(file, backup);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

const isOursClaude = (h: { url?: string }) => typeof h.url === 'string' && h.url.includes(HOOK_PATH);
const isOursScript = (h: { command?: string; name?: string }) =>
  h.name === 'pocketdesk' || (typeof h.command === 'string' && h.command.includes('pocketdesk-hook.js'));

function withoutOurs(s: Settings, ours: (h: HookEntry['hooks'][number]) => boolean): Settings {
  if (!s.hooks) return s;
  for (const [event, entries] of Object.entries(s.hooks)) {
    if (!Array.isArray(entries)) continue;
    const kept = entries
      .map((e) => ({ ...e, hooks: (e.hooks ?? []).filter((h) => !ours(h)) }))
      .filter((e) => e.hooks.length > 0);
    if (kept.length) s.hooks[event] = kept;
    else delete s.hooks[event];
  }
  if (!Object.keys(s.hooks).length) delete s.hooks;
  return s;
}

const hasOurs = (s: Settings, ours: (h: HookEntry['hooks'][number]) => boolean) =>
  Object.values(s.hooks ?? {}).some((entries) => Array.isArray(entries) && entries.some((e) => (e.hooks ?? []).some(ours)));

export function claudeHooksInstalled(): boolean {
  try {
    return hasOurs(readJson(claudeFile()), isOursClaude);
  } catch {
    return false;
  }
}

/** Add (or refresh, e.g. after a port change) PocketDesk's hooks, keeping everything else. */
export function installClaudeHooks(port: number, key: string): void {
  const s = withoutOurs(readJson(claudeFile()), isOursClaude);
  s.hooks ??= {};
  const url = `http://127.0.0.1:${port}${HOOK_PATH}`;
  const headers = { 'X-PocketDesk-Key': key };
  for (const event of EVENTS) {
    (s.hooks[event] ??= []).push({
      hooks: [{ type: 'http', url, headers, timeout: event === 'PermissionRequest' ? 120 : 5 }],
    });
  }
  // Multiple-choice questions: held until the phone picks the answers.
  s.hooks.PreToolUse.push({ matcher: 'AskUserQuestion', hooks: [{ type: 'http', url: `${url}?ask=1`, headers, timeout: 120 }] });
  writeFileSafe(claudeFile(), JSON.stringify(s, null, 2) + '\n');
}

export function uninstallClaudeHooks(): void {
  if (!fs.existsSync(claudeFile())) return;
  writeFileSafe(claudeFile(), JSON.stringify(withoutOurs(readJson(claudeFile()), isOursClaude), null, 2) + '\n');
}

/** False for hooks installed by PocketDesk 0.4 or older (no multiple-choice question hook). */
export function claudeHasQuestionHook(): boolean {
  try {
    return (readJson(claudeFile()).hooks?.PreToolUse ?? []).some((e) => (e.hooks ?? []).some((h) => isOursClaude(h) && h.url!.includes('ask=1')));
  } catch {
    return true;
  }
}

export function claudeHookPort(): number | null {
  try {
    for (const entries of Object.values(readJson(claudeFile()).hooks ?? {})) {
      for (const e of entries) for (const h of e.hooks ?? []) if (isOursClaude(h)) return Number(new URL(h.url!).port);
    }
  } catch {
    /* unreadable */
  }
  return null;
}

// ---------------------------------------------------------------- the hook script for command-hook agents
const scriptFile = () => path.join(os.homedir(), '.pocketdesk', 'pocketdesk-hook.js');
const scriptCommand = (agent: string) => `node "${scriptFile()}" ${agent}`;

/** (Re)write the forwarding script with the current port and key. */
export function writeHookScript(port: number, key: string): void {
  const js = `// Written by PocketDesk: forwards an AI agent's hook event to the PocketDesk app and prints its reply.
// It is rewritten when PocketDesk starts; remove it with "Disconnect" in PocketDesk.
const PORT = ${port};
const KEY = ${JSON.stringify(key)};
const agent = process.argv[2] || 'other';
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', async () => {
  try {
    const r = await fetch('http://127.0.0.1:' + PORT + '/api/ai/hook?agent=' + encodeURIComponent(agent), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-pocketdesk-key': KEY },
      body: input || '{}',
      signal: AbortSignal.timeout(125000),
    });
    const out = await r.text();
    if (r.ok && out.trim()) process.stdout.write(out);
  } catch {
    // PocketDesk isn't running: let the agent carry on as usual.
  }
  process.exit(0);
});
`;
  fs.mkdirSync(path.dirname(scriptFile()), { recursive: true });
  fs.writeFileSync(scriptFile(), js, { mode: 0o600 });
}

// ---------------------------------------------------------------- Codex CLI: ~/.codex/config.toml
const codexFile = () => path.join(os.homedir(), '.codex', 'config.toml');
const CODEX_BEGIN = '# >>> PocketDesk hooks (managed by PocketDesk)';
const CODEX_END = '# <<< PocketDesk hooks';
const CODEX_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'Stop', 'SessionEnd'];

function codexWithout(text: string): string {
  const a = text.indexOf(CODEX_BEGIN);
  const b = text.indexOf(CODEX_END);
  if (a < 0 || b < a) return text;
  return (text.slice(0, a).replace(/\n+$/, '\n') + text.slice(b + CODEX_END.length).replace(/^\n+/, '')).replace(/^\n+$/, '');
}

export function codexHooksInstalled(): boolean {
  try {
    return fs.readFileSync(codexFile(), 'utf8').includes(CODEX_BEGIN);
  } catch {
    return false;
  }
}

export function installCodexHooks(): void {
  const old = fs.existsSync(codexFile()) ? fs.readFileSync(codexFile(), 'utf8') : '';
  // TOML literal strings ('…') keep Windows backslashes as they are.
  const cmd = `'${scriptCommand('codex')}'`;
  const blocks = CODEX_EVENTS.map(
    (e) => `[[hooks.${e}]]\n[[hooks.${e}.hooks]]\ntype = "command"\ncommand = ${cmd}\ntimeout = ${e === 'PermissionRequest' ? 130 : 5}\n`,
  );
  const base = codexWithout(old).replace(/\s*$/, '');
  writeFileSafe(codexFile(), `${base ? base + '\n\n' : ''}${CODEX_BEGIN}\n${blocks.join('\n')}${CODEX_END}\n`);
}

export function uninstallCodexHooks(): void {
  if (!fs.existsSync(codexFile())) return;
  const text = codexWithout(fs.readFileSync(codexFile(), 'utf8'));
  writeFileSafe(codexFile(), text.replace(/\s*$/, '\n'));
}

// ---------------------------------------------------------------- Gemini CLI: ~/.gemini/settings.json
const geminiFile = () => path.join(os.homedir(), '.gemini', 'settings.json');
const GEMINI_EVENTS = ['SessionStart', 'BeforeAgent', 'BeforeTool', 'AfterAgent', 'Notification', 'SessionEnd'];

export function geminiHooksInstalled(): boolean {
  try {
    return hasOurs(readJson(geminiFile()), isOursScript);
  } catch {
    return false;
  }
}

export function installGeminiHooks(): void {
  const s = withoutOurs(readJson(geminiFile()), isOursScript);
  s.hooks ??= {};
  for (const event of GEMINI_EVENTS) {
    (s.hooks[event] ??= []).push({ hooks: [{ type: 'command', name: 'pocketdesk', command: scriptCommand('gemini'), timeout: 5000 }] });
  }
  writeFileSafe(geminiFile(), JSON.stringify(s, null, 2) + '\n');
}

export function uninstallGeminiHooks(): void {
  if (!fs.existsSync(geminiFile())) return;
  writeFileSafe(geminiFile(), JSON.stringify(withoutOurs(readJson(geminiFile()), isOursScript), null, 2) + '\n');
}

export { HOOK_PATH };
