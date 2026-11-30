import { app } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PORT, DEFAULT_RELAY, type DeckButton } from '../shared/protocol';
import { defaultDeck } from './deck';

export interface Config {
  token: string;
  port: number;
  clipboardSync: boolean;
  /** Preferred LAN address for the QR code; empty = auto. */
  address: string;
  deck: DeckButton[];
  /** "Anywhere" mode: reach this PC through the internet relay. Off until the user turns it on. */
  remote: boolean;
  relayUrl: string;
}

const file = () => path.join(app.getPath('userData'), 'config.json');

export const newToken = () => crypto.randomBytes(24).toString('base64url');

function defaults(): Config {
  return {
    token: newToken(),
    port: DEFAULT_PORT,
    clipboardSync: true,
    address: '',
    deck: defaultDeck(process.platform),
    remote: false,
    relayUrl: DEFAULT_RELAY,
  };
}

export function loadConfig(): Config {
  let stored: Partial<Config> = {};
  try {
    stored = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    // first run or unreadable file: start from defaults
  }
  const cfg = { ...defaults(), ...stored };
  if (!Array.isArray(cfg.deck)) cfg.deck = defaultDeck(process.platform);
  if (!cfg.relayUrl) cfg.relayUrl = DEFAULT_RELAY;
  saveConfig(cfg);
  return cfg;
}

export function saveConfig(cfg: Config): void {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = file() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, file());
}
