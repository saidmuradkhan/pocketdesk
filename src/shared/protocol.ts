// Messages exchanged between the phone (web app) and the desktop app over WebSocket.
// Imported by both sides, so keep it free of Node or DOM APIs.

export type MouseButton = 'left' | 'right' | 'middle';
export type MediaAction = 'play' | 'next' | 'prev' | 'mute' | 'vol_up' | 'vol_down';

export type DeckAction =
  | { kind: 'hotkey'; keys: string } // e.g. "mod+shift+s" — "mod" is Cmd on macOS, Ctrl elsewhere
  | { kind: 'text'; text: string }
  | { kind: 'url'; url: string }
  | { kind: 'open'; target: string } // app name, path or URI
  | { kind: 'media'; action: MediaAction }
  // One step per line: "key mod+c", "text hello", "wait 500", "open notepad", "url https://…", "media play"
  | { kind: 'macro'; steps: string }
  // Home Assistant service call, e.g. service "light.toggle" on entity "light.desk"
  | { kind: 'ha'; service: string; entity: string };

export interface DeckButton {
  id: string;
  label: string;
  icon: string; // an emoji
  color?: string;
  action: DeckAction;
}

export interface Stats {
  cpu: number; // %
  cpuModel: string;
  mem: { used: number; total: number }; // bytes
  gpu: { load: number | null; name: string } | null;
  temp: number | null; // °C
  disk: { used: number; total: number } | null;
  net: { rx: number; tx: number }; // bytes/s
  battery: { percent: number; charging: boolean } | null;
  uptime: number; // s
}

export interface Audio {
  vol: number | null; // 0..1, null when unsupported
  muted: boolean;
  mic: number | null;
  micMuted: boolean;
}

export interface NowPlaying {
  title: string;
  artist: string;
  album: string;
  app: string;
  playing: boolean;
  position: number | null; // s
  duration: number | null; // s
}

export interface Proc {
  pid: number;
  name: string;
  cpu: number; // %
  mem: number; // bytes
}

/** A value pushed to the PC by a webhook, shown by "Webhook" widgets. */
export interface HookValue {
  id: string;
  title: string;
  value: string;
  unit: string;
  at: number; // ms epoch
}

export interface HaState {
  state: string;
  name: string;
  unit: string;
}

// ---- AI coding sessions (Claude Code, Codex)
/** 'claude', 'codex', 'gemini', or any name a script sends to the PocketDesk API. */
export type AiAgent = string;
/** A button on the phone for an AI prompt. */
export interface AiChoice {
  id: string;
  label: string;
  style?: 'allow' | 'deny'; // colours the button
  detail?: string;
}
/** A multiple-choice question an agent asks (Claude Code's AskUserQuestion). */
export interface AiQuestion {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}
export interface AiSession {
  id: string;
  agent: AiAgent;
  project: string; // folder name
  cwd: string;
  state: 'working' | 'waiting' | 'idle';
  detail: string; // last prompt or tool, shortened
  updated: number; // ms epoch
}
export interface AiPrompt {
  id: string;
  sessionId: string;
  agent: AiAgent;
  project: string;
  tool: string;
  detail: string; // the command, file path or other input, shortened
  kind?: 'permission' | 'question'; // missing from PCs older than 0.5
  choices?: AiChoice[];
  questions?: AiQuestion[];
  created: number;
  expires: number;
}

// ---- Desk panel layout (stored on the PC so every phone shows the same pages)
export type WidgetType =
  | 'clock'
  | 'weather'
  | 'cpu'
  | 'ram'
  | 'gpu'
  | 'net'
  | 'disk'
  | 'battery'
  | 'nowplaying'
  | 'volume'
  | 'ai'
  | 'pomodoro'
  | 'timer'
  | 'hook'
  | 'ha'
  | 'buttons'
  | 'procs'
  | 'links';
/** s = 1×1, w = 2×1, m = 2×2, l = full width × 2 */
export type WidgetSize = 's' | 'w' | 'm' | 'l';
export interface Widget {
  id: string;
  type: WidgetType;
  size: WidgetSize;
  opts?: Record<string, string>;
}
export interface PanelPage {
  id: string;
  name: string;
  widgets: Widget[];
}

/** A monitor the phone can view. */
export interface ScreenInfo {
  id: string;
  label: string;
  primary: boolean;
}
/** A WebRTC ICE candidate in plain JSON form. */
export interface IceCand {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
}
/** Pointer actions on the viewed screen. x / y are 0..1 across the monitor. */
export type PtrAction = 'move' | 'down' | 'up' | 'click' | 'right' | 'double';

export interface SharedFile {
  id: string;
  name: string;
  size: number;
}

export type ClientMsg =
  | { t: 'move'; dx: number; dy: number }
  | { t: 'click'; button: MouseButton; double?: boolean }
  | { t: 'button'; button: MouseButton; down: boolean }
  | { t: 'scroll'; dx: number; dy: number }
  | { t: 'type'; text: string }
  | { t: 'key'; key: string; times?: number }
  | { t: 'media'; action: MediaAction }
  | { t: 'deck.run'; id: string }
  | { t: 'deck.save'; buttons: DeckButton[] }
  | { t: 'deck.reset' }
  | { t: 'clip.set'; text: string }
  | { t: 'stats'; on: boolean }
  | { t: 'live'; on: boolean } // audio levels and now playing (deck media bar, panel)
  | { t: 'audio.set'; what: 'vol' | 'mic'; value?: number; mute?: boolean | 'toggle' }
  | { t: 'procs' }
  | { t: 'proc.kill'; pid: number }
  | { t: 'panel.save'; pages: PanelPage[] }
  // choice: an AiChoice id; answers: question → chosen label(s) for 'question' prompts.
  // allow is kept for PCs older than 0.5.
  | { t: 'ai.answer'; id: string; allow: boolean; choice?: string; answers?: Record<string, string> }
  | { t: 'ha.call'; service: string; entity: string }
  | { t: 'open.url'; url: string } // a Links widget: open a site / video / song on the PC
  // The phone's upcoming reminders (the Android app owns them); the PC rings its own alarm too.
  | { t: 'reminders'; items: { id: string; at: number; text: string }[] }
  // Screen view: video over WebRTC, or JPEG frames when a direct connection isn't possible.
  | { t: 'scr.start'; display?: string; mode: 'rtc' | 'jpeg' }
  | { t: 'scr.stop' }
  | { t: 'scr.answer'; sdp: string }
  | { t: 'scr.ice'; cand: IceCand }
  | { t: 'scr.ack' } // a JPEG frame arrived; the PC may send the next one
  | { t: 'scr.ptr'; x: number; y: number; act: PtrAction }
  // File transfer over the internet relay (on Wi-Fi the phone uses plain HTTP instead).
  | { t: 'up.start'; id: string; name: string; size: number }
  | { t: 'up.chunk'; id: string; seq: number; data: string } // base64url
  | { t: 'up.end'; id: string }
  | { t: 'up.abort'; id: string }
  | { t: 'dl.get'; req: string; file: string }
  | { t: 'dl.ack'; req: string; seq: number }
  | { t: 'dl.abort'; req: string };

export type ServerMsg =
  | {
      t: 'hello';
      host: string;
      platform: string;
      version: string;
      deck: DeckButton[];
      files: SharedFile[];
      clip: string | null;
      panel: PanelPage[];
      hooks: HookValue[];
      ai: { sessions: AiSession[]; prompts: AiPrompt[] };
      ha: boolean; // Home Assistant is set up on the PC
      screen: boolean; // the PC allows viewing its screen
    }
  | { t: 'deck'; buttons: DeckButton[] }
  | { t: 'stats'; stats: Stats }
  | { t: 'clip'; text: string }
  | { t: 'files'; files: SharedFile[] }
  | { t: 'toast'; text: string }
  | { t: 'error'; text: string }
  | { t: 'audio'; audio: Audio }
  | { t: 'np'; np: NowPlaying | null }
  | { t: 'procs'; procs: Proc[] }
  | { t: 'panel'; pages: PanelPage[] }
  | { t: 'hooks'; hooks: HookValue[] }
  | { t: 'notify'; title: string; text: string }
  | { t: 'ha'; states: Record<string, HaState> }
  | { t: 'ai'; sessions: AiSession[]; prompts: AiPrompt[] }
  | { t: 'scr.ready'; display: string; displays: ScreenInfo[]; mode: 'rtc' | 'jpeg' }
  | { t: 'scr.offer'; sdp: string }
  | { t: 'scr.ice'; cand: IceCand }
  | { t: 'scr.frame'; data: string; w: number; h: number } // base64 JPEG
  | { t: 'scr.end'; text: string }
  | { t: 'revoked' } // the pairing code changed: the phone must scan again
  | { t: 'up.ack'; id: string; seq: number }
  | { t: 'up.done'; id: string; name: string }
  | { t: 'up.err'; id: string; text: string }
  | { t: 'dl.start'; req: string; name: string; size: number }
  | { t: 'dl.chunk'; req: string; seq: number; data: string }
  | { t: 'dl.end'; req: string }
  | { t: 'dl.err'; req: string; text: string };

export const DEFAULT_PORT = 7420;

/** Public relay used for 'Anywhere' mode. Self-hosters can change it in the desktop app. */
export const DEFAULT_RELAY = 'https://pocketdesk-relay.saidmuradkhan414.workers.dev';

// Chunked transfer over the relay: chunk size in bytes and how many chunks may be unacknowledged.
export const CHUNK_SIZE = 128 * 1024;
export const CHUNK_WINDOW = 6;
export const MAX_RELAY_UPLOAD = 2 * 1024 ** 3;
export const MAX_RELAY_DOWNLOAD = 512 * 1024 ** 2; // the phone keeps downloads in memory

/** Public STUN servers used to find a direct path between the phone and the PC. */
export const ICE_SERVERS = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
