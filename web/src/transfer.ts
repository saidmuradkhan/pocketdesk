import type { SharedFile } from '../../src/shared/protocol';
import type { Conn } from './conn';
import { $, copyText, fmtBytes, toast } from './ui';

let conn: Conn;
let pcClip = '';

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
      a.href = `/dl/${encodeURIComponent(f.id)}`;
      a.download = f.name;
      a.textContent = `⬇️ ${f.name}`;
      const size = document.createElement('span');
      size.className = 'muted small';
      size.textContent = fmtBytes(f.size);
      li.append(a, size);
      return li;
    }),
  );
}

function upload(file: File): void {
  const li = document.createElement('li');
  const name = document.createElement('span');
  name.textContent = file.name;
  const prog = document.createElement('progress');
  prog.max = 100;
  prog.value = 0;
  li.append(name, prog);
  $('uploads').prepend(li);

  const xhr = new XMLHttpRequest();
  xhr.open('POST', `/api/upload?name=${encodeURIComponent(file.name)}`);
  xhr.setRequestHeader('X-Token', conn.token);
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) prog.value = (e.loaded / e.total) * 100;
  };
  xhr.onload = () => {
    const ok = xhr.status === 200;
    const s = document.createElement('span');
    s.className = ok ? 'ok small' : 'err small';
    s.textContent = ok ? '✓ Saved' : `Failed (${xhr.status})`;
    prog.replaceWith(s);
    if (ok) toast(`${file.name} saved to Downloads/PocketDesk`);
  };
  xhr.onerror = () => {
    const s = document.createElement('span');
    s.className = 'err small';
    s.textContent = 'Failed';
    prog.replaceWith(s);
  };
  xhr.send(file);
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
