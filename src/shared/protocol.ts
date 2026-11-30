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
  | { t: 'stats'; on: boolean };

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
  | { t: 'error'; text: string };

export const DEFAULT_PORT = 7420;
