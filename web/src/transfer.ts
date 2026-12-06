import { fromB64, toB64 } from '../../src/shared/e2e';
import {
  CHUNK_SIZE,
  CHUNK_WINDOW,
  MAX_RELAY_DOWNLOAD,
  MAX_RELAY_UPLOAD,
  type ServerMsg,
  type SharedFile,
} from '../../src/shared/protocol';
import type { Conn } from './conn';
import { nativeSave } from './native';
import { $, copyText, fmtBytes, toast } from './ui';

let conn: Conn;
let pcClip = '';
const BT_MAX = 20 * 1024 ** 2; // Bluetooth LE moves roughly 10-50 KB a second

export function setPcClip(text: string): void {
  pcClip = text;
  const el = $('clip-pc');
  el.textContent = text || 'Nothing copied on the PC yet';
  el.classList.toggle('muted', !text);
}

export function setFiles(files: SharedFile[]): void {
  const ul = $('downloads');
  if (!files.length) {
    ul.innerHTML = '<li class="muted">Drop files on the PocketDesk window to see them here</li>';
    return;
  }
  ul.replaceChildren(
    ...files.map((f) => {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.textContent = `⬇️ ${f.name}`;
      const size = document.createElement('span');
      size.className = 'muted small';
      size.textContent = fmtBytes(f.size);
      if (conn.mode === 'lan') {
        a.href = `/dl/${encodeURIComponent(f.id)}`;
        a.download = f.name;
      } else {
        // Through the relay there is no direct link: the file comes in over the encrypted channel.
        a.href = '#';
        a.onclick = (e) => {
          e.preventDefault();
          downloadRemote(f, size);
        };
      }
      li.append(a, size);
      return li;
    }),
  );
}

// ---------------------------------------------------------------- upload rows
interface Row {
  progress(p: number): void;
  finish(ok: boolean, text: string): void;
}

function uploadRow(name: string): Row {
  const li = document.createElement('li');
  const label = document.createElement('span');
  label.textContent = name;
  const prog = document.createElement('progress');
  prog.max = 100;
  prog.value = 0;
  li.append(label, prog);
  $('uploads').prepend(li);
  return {
    progress: (p) => (prog.value = p),
    finish: (ok, text) => {
      const s = document.createElement('span');
      s.className = ok ? 'ok small' : 'err small';
      s.textContent = text;
      prog.replaceWith(s);
    },
  };
}

function upload(file: File): void {
  if (conn.mode !== 'lan') return uploadRemote(file);
  const row = uploadRow(file.name);
  const xhr = new XMLHttpRequest();
  xhr.open('POST', `/api/upload?name=${encodeURIComponent(file.name)}`);
  xhr.setRequestHeader('X-Token', conn.token);
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) row.progress((e.loaded / e.total) * 100);
  };
  xhr.onload = () => {
    const ok = xhr.status === 200;
    row.finish(ok, ok ? '✓ Saved' : `Failed (${xhr.status})`);
    if (ok) toast(`${file.name} saved to Downloads/PocketDesk`);
  };
  xhr.onerror = () => row.finish(false, 'Failed');
  xhr.send(file);
}

// ---------------------------------------------------------------- relay transfers
const rid = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');

interface RemoteUp {
  id: string;
  file: File;
  row: Row;
  offset: number;
  seq: number;
  acked: number;
  sending: boolean;
  ended: boolean;
}
interface RemoteDown {
  name: string;
  size: number;
  parts: Uint8Array<ArrayBuffer>[];
  got: number;
  label: HTMLElement;
  text: string;
}
const ups = new Map<string, RemoteUp>();
const downs = new Map<string, RemoteDown>();

function uploadRemote(file: File): void {
  const row = uploadRow(file.name);
  if (conn.mode === 'bt' && file.size > BT_MAX) return row.finish(false, 'Too big for Bluetooth (max 20 MB) — use Wi-Fi');
  if (file.size > MAX_RELAY_UPLOAD) return row.finish(false, 'Too big (max 2 GB over the internet)');
  const id = rid();
  if (!conn.send({ t: 'up.start', id, name: file.name, size: file.size })) return row.finish(false, 'Not connected');
  const up: RemoteUp = { id, file, row, offset: 0, seq: 0, acked: 0, sending: false, ended: false };
  ups.set(id, up);
  void pumpUp(up);
}

/** Send chunks while fewer than CHUNK_WINDOW wait for the PC to confirm them. */
async function pumpUp(up: RemoteUp): Promise<void> {
  if (up.sending) return;
  up.sending = true;
  try {
    while (ups.get(up.id) === up && up.offset < up.file.size && up.seq - up.acked < CHUNK_WINDOW) {
      const end = Math.min(up.offset + CHUNK_SIZE, up.file.size);
      const bytes = new Uint8Array(await up.file.slice(up.offset, end).arrayBuffer());
      if (!conn.send({ t: 'up.chunk', id: up.id, seq: up.seq++, data: toB64(bytes) })) throw new Error();
      up.offset = end;
    }
    if (ups.get(up.id) === up && up.offset >= up.file.size && !up.ended) {
      up.ended = true;
      conn.send({ t: 'up.end', id: up.id });
    }
  } catch {
    ups.delete(up.id);
    up.row.finish(false, 'Connection lost');
  } finally {
    up.sending = false;
  }
}

function downloadRemote(f: SharedFile, label: HTMLElement): void {
  if (conn.mode === 'bt' && f.size > BT_MAX) return toast('Too big for Bluetooth (max 20 MB) — use Wi-Fi', 'error');
  if (f.size > MAX_RELAY_DOWNLOAD) return toast('Too big to download over the internet (max 512 MB)', 'error');
  if ([...downs.values()].some((d) => d.label === label)) return;
  const req = rid();
  if (!conn.send({ t: 'dl.get', req, file: f.id })) return toast('Not connected', 'error');
  downs.set(req, { name: f.name, size: f.size, parts: [], got: 0, label, text: label.textContent ?? '' });
  label.textContent = '0%';
}

function saveBlob(name: string, parts: BlobPart[]): void {
  const blob = new Blob(parts);
  // In the Android app, blob links can't be downloaded; the app saves the bytes itself.
  void nativeSave(name, blob).then((done) => {
    if (!done) saveBlobInBrowser(name, blob);
  });
}

function saveBlobInBrowser(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** File-transfer replies from the PC (only used through the relay). */
export function handleTransferMsg(m: ServerMsg): void {
  switch (m.t) {
    case 'up.ack': {
      const up = ups.get(m.id);
      if (!up) return;
      up.acked = Math.max(up.acked, m.seq + 1);
      up.row.progress((Math.min(up.acked * CHUNK_SIZE, up.file.size) / Math.max(1, up.file.size)) * 100);
      void pumpUp(up);
      return;
    }
    case 'up.done': {
      const up = ups.get(m.id);
      if (!up) return;
      ups.delete(m.id);
      up.row.finish(true, '✓ Saved');
      toast(`${m.name} saved to Downloads/PocketDesk`);
      return;
    }
    case 'up.err': {
      const up = ups.get(m.id);
      if (!up) return;
      ups.delete(m.id);
      up.row.finish(false, m.text);
      return;
    }
    case 'dl.start': {
      const d = downs.get(m.req);
      if (d) d.size = m.size;
      return;
    }
    case 'dl.chunk': {
      const d = downs.get(m.req);
      if (!d) return;
      const bytes = fromB64(m.data);
      d.parts.push(bytes);
      d.got += bytes.length;
      d.label.textContent = `${Math.floor((d.got / Math.max(1, d.size)) * 100)}%`;
      conn.send({ t: 'dl.ack', req: m.req, seq: m.seq });
      return;
    }
    case 'dl.end': {
      const d = downs.get(m.req);
      if (!d) return;
      downs.delete(m.req);
      d.label.textContent = d.text;
      saveBlob(d.name, d.parts);
      return;
    }
    case 'dl.err': {
      const d = downs.get(m.req);
      if (d) {
        downs.delete(m.req);
        d.label.textContent = d.text;
      }
      toast(m.text, 'error');
      return;
    }
  }
}

/** The connection dropped: transfers can't resume, so mark them failed. */
export function abortTransfers(): void {
  for (const up of ups.values()) up.row.finish(false, 'Connection lost');
  ups.clear();
  for (const d of downs.values()) d.label.textContent = d.text;
  if (downs.size) toast('Download interrupted', 'error');
  downs.clear();
}

export function initTransfer(c: Conn): void {
  conn = c;
  $('clip-copy').onclick = async () => {
    if (!pcClip) return toast('PC clipboard is empty');
    toast((await copyText(pcClip)) ? 'Copied to phone' : 'Long-press the text to copy it', 'info');
  };
  const ta = $<HTMLTextAreaElement>('clip-text');
  $('clip-send').onclick = () => {
    if (!ta.value) return toast('Type something first');
    if (!conn.send({ t: 'clip.set', text: ta.value })) toast('Not connected', 'error');
  };
  $('clip-type').onclick = () => {
    if (!ta.value) return toast('Type something first');
    if (conn.send({ t: 'type', text: ta.value })) toast('Typed on PC');
    else toast('Not connected', 'error');
  };
  const paste = $('clip-paste');
  // Reading the phone clipboard needs HTTPS; hide the button where it can't work.
  paste.hidden = !(window.isSecureContext && 'clipboard' in navigator);
  paste.onclick = async () => {
    try {
      ta.value = await navigator.clipboard.readText();
    } catch {
      toast('Clipboard access was blocked', 'error');
    }
  };
  const input = $<HTMLInputElement>('file-input');
  input.onchange = () => {
    for (const f of input.files ?? []) upload(f);
    input.value = '';
  };
}
