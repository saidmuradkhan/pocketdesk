import { app } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PORT, type DeckButton } from '../shared/protocol';
import { defaultDeck } from './deck';

export interface Config {
  token: string;
  port: number;
  clipboardSync: boolean;
  /** Preferred LAN address for the QR code; empty = auto. */
  address: string;
  deck: DeckButton[];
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
  saveConfig(cfg);
  return cfg;
}

export function saveConfig(cfg: Config): void {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = file() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, file());
}
