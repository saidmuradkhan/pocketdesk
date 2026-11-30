// Desktop window UI. Talks to the main process through the `pocketdesk` preload bridge.
const api = window.pocketdesk;
const $ = (id) => document.getElementById(id);

const fmtSize = (n) => {
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) (n /= 1024), i++;
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
};

function li(text, extra) {
  const el = document.createElement('li');
  const span = document.createElement('span');
  span.textContent = text;
  el.append(span);
  if (extra) el.append(extra);
  return el;
}

function render(s) {
  $('qr').src = s.qr;
  $('url').textContent = s.displayUrl;
  const st = $('status');
  st.textContent = s.clients === 0 ? 'Waiting for phone' : `${s.clients} phone${s.clients > 1 ? 's' : ''} connected`;
  st.classList.toggle('on', s.clients > 0);
  $('clip').checked = s.clipboardSync;
  $('autostart').checked = s.autoStart;
  $('mac-perm').hidden = !s.accessibilityNeeded;

  const sel = $('address');
  sel.replaceChildren(
    ...s.addresses.map((a) => {
      const o = document.createElement('option');
      o.value = a.address;
      o.textContent = `${a.address} (${a.name})`;
      o.selected = a.address === s.address;
      return o;
    }),
  );
  sel.hidden = s.addresses.length < 2;

  const shared = $('shared');
  shared.replaceChildren(
    ...s.shared.map((f) => {
      const x = document.createElement('button');
      x.className = 'icon';
      x.textContent = '✕';
      x.title = 'Stop sharing';
      x.onclick = () => api.unshare(f.id);
      return li(`${f.name} · ${fmtSize(f.size)}`, x);
    }),
  );

  const rec = $('received');
  rec.replaceChildren(...(s.received.length ? s.received.map((n) => li(n)) : [li('Nothing yet')]));
  if (!s.received.length) rec.firstChild.classList.add('muted');
}

api.onState(render);
api.state().then(render);

$('share').onclick = () => api.shareDialog();
$('open-received').onclick = () => api.openReceived();
$('clip').onchange = (e) => api.setClipboardSync(e.target.checked);
$('autostart').onchange = (e) => api.setAutoStart(e.target.checked);
$('address').onchange = (e) => api.setAddress(e.target.value);
$('ask-perm').onclick = () => api.askAccessibility();
$('regen').onclick = () => {
  if (confirm('Create a new pairing code? Every connected phone will need to scan again.')) api.regenToken();
};
$('gh').onclick = (e) => {
  e.preventDefault();
  api.openExternal(e.target.href);
};

const drop = $('drop');
['dragenter', 'dragover'].forEach((ev) =>
  document.addEventListener(ev, (e) => {
    e.preventDefault();
    drop.classList.add('over');
  }),
);
['dragleave', 'drop'].forEach((ev) =>
  document.addEventListener(ev, (e) => {
    e.preventDefault();
    drop.classList.remove('over');
  }),
);
document.addEventListener('drop', (e) => {
  const files = [...(e.dataTransfer?.files ?? [])];
  if (files.length) api.shareFiles(files);
});
