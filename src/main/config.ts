import { app } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PORT, DEFAULT_RELAY, type DeckButton, type PanelPage } from '../shared/protocol';
import { defaultDeck } from './deck';
import type { HaConfig } from './integrations';
import { defaultPanel } from './panel';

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
  panel: PanelPage[];
  /** Secret Claude Code sends with its hook calls (separate from the pairing code). */
  aiKey: string;
  /** Secret for POST /api/push webhooks. */
  pushKey: string;
  /** Accept webhooks from other devices on the network, not just this PC. */
  pushFromLan: boolean;
  ha: HaConfig;
  /** Let paired phones view this screen. */
  screenShare: boolean;
  /** Copy of the phone's upcoming reminders, so the PC can ring too (the Android app owns them). */
  reminders: { id: string; at: number; text: string }[];
  /** Look for the paired phone over Bluetooth (Android app). Off until turned on. */
  bluetooth: boolean;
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
    panel: defaultPanel(),
    aiKey: newToken(),
    pushKey: newToken(),
    pushFromLan: false,
    ha: { url: '', token: '' },
    screenShare: true,
    reminders: [],
    bluetooth: false,
  };
}

export function loadConfig(): Config {
  let stored: Partial<Config> = {};
  try {
    // Strip a BOM: some editors (and PowerShell 5) add one, and it would make JSON.parse fail.
    stored = JSON.parse(fs.readFileSync(file(), 'utf8').replace(/^﻿/, ''));
  } catch {
    // first run or unreadable file: start from defaults
  }
  const cfg = { ...defaults(), ...stored };
  if (!Array.isArray(cfg.deck)) cfg.deck = defaultDeck(process.platform);
  if (!cfg.relayUrl) cfg.relayUrl = DEFAULT_RELAY;
  if (!Array.isArray(cfg.panel)) cfg.panel = defaultPanel();
  if (!cfg.ha || typeof cfg.ha !== 'object') cfg.ha = { url: '', token: '' };
  if (!Array.isArray(cfg.reminders)) cfg.reminders = [];
  saveConfig(cfg);
  return cfg;
}

export function saveConfig(cfg: Config): void {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = file() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, file());
}
