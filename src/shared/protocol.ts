// Messages exchanged between the phone (web app) and the desktop app over WebSocket.
// Imported by both sides, so keep it free of Node or DOM APIs.

export type MouseButton = 'left' | 'right' | 'middle';
export type MediaAction = 'play' | 'next' | 'prev' | 'mute' | 'vol_up' | 'vol_down';

export type DeckAction =
  | { kind: 'hotkey'; keys: string } // e.g. "mod+shift+s" — "mod" is Cmd on macOS, Ctrl elsewhere
  | { kind: 'text'; text: string }
  | { kind: 'url'; url: string }
  | { kind: 'open'; target: string } // app name, path or URI
  | { kind: 'media'; action: MediaAction };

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
    }
  | { t: 'deck'; buttons: DeckButton[] }
  | { t: 'stats'; stats: Stats }
  | { t: 'clip'; text: string }
  | { t: 'files'; files: SharedFile[] }
  | { t: 'toast'; text: string }
  | { t: 'error'; text: string }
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
