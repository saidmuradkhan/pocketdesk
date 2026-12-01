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

  $('scr-allow').checked = s.screen.enabled;
  $('scr-live').hidden = !s.screen.viewing;
  renderRemote(s.remote);
  renderIntegrations(s.integrations);

  const rec = $('received');
  rec.replaceChildren(...(s.received.length ? s.received.map((n) => li(n)) : [li('Nothing yet')]));
  if (!s.received.length) rec.firstChild.classList.add('muted');
}

// ---- "Same Wi-Fi" / "Anywhere" tabs
let tab = 'lan';
try {
  if (localStorage.getItem('pocketdesk.tab') === 'net') tab = 'net';
} catch {}
function showTab(t) {
  tab = t;
  $('tab-lan').classList.toggle('on', t === 'lan');
  $('tab-net').classList.toggle('on', t === 'net');
  $('pane-lan').hidden = t !== 'lan';
  $('pane-net').hidden = t !== 'net';
  try {
    localStorage.setItem('pocketdesk.tab', t);
  } catch {}
}
showTab(tab);
$('tab-lan').onclick = () => showTab('lan');
$('tab-net').onclick = () => showTab('net');

let relayEdited = false;
function renderRemote(r) {
  const on = r.enabled;
  $('net-off').hidden = on;
  $('net-on').hidden = !on;
  $('net-enable').disabled = !r.relayUrl;
  $('net-need-relay').hidden = !!r.relayUrl;
  if (!r.relayUrl) $('pane-net').querySelector('details').open = true;
  if (!relayEdited) $('relay-url').value = r.relayUrl;
  if (on) {
    if (r.qr) $('net-qr').src = r.qr;
    $('net-url').textContent = r.displayUrl;
    const st = $('net-status');
    const phones = r.clients === 0 ? 'no phone yet' : `${r.clients} phone${r.clients > 1 ? 's' : ''} connected`;
    st.textContent =
      r.status === 'online'
        ? `● Relay connected · ${phones}`
        : r.status === 'error'
          ? `Can't reach the relay (${r.error}). Retrying…`
          : 'Connecting to the relay…';
    st.className = 'small ' + (r.status === 'online' ? 'ok' : r.status === 'error' ? 'bad' : 'muted');
  }
}
$('net-enable').onclick = () => api.setRemote(true);
$('net-disable').onclick = () => api.setRemote(false);
$('relay-url').oninput = () => (relayEdited = true);
$('relay-save').onclick = async () => {
  const ok = await api.setRelayUrl($('relay-url').value);
  if (!ok) return alert('Enter an https:// address, for example https://pocketdesk-relay.you.workers.dev');
  relayEdited = false;
};

// ---- integrations
let lastPushUrl = '';
function renderIntegrations(i) {
  const c = i.claude;
  $('claude-state').textContent = c.installed ? (c.sessions ? `${c.sessions} session${c.sessions > 1 ? 's' : ''}` : 'Connected') : 'Off';
  $('claude-state').classList.toggle('on', c.installed);
  $('claude-toggle').textContent = c.installed ? 'Disconnect Claude Code' : 'Connect Claude Code';
  $('claude-toggle').className = c.installed ? 'ghost' : '';

  const url = i.push.fromLan ? i.push.lanUrl : i.push.url;
  lastPushUrl = url;
  $('push-url').textContent = url;
  $('push-lan').checked = i.push.fromLan;
  $('push-example').textContent =
    `curl -X POST "${url}" -H "Content-Type: application/json" -d '{"id":"build","title":"CI","value":"passing"}'\n` +
    `curl -X POST "${url}" -H "Content-Type: application/json" -d '{"title":"NAS","notify":"Backup finished"}'`;

  $('ha-state').textContent = i.ha.url && i.ha.hasToken ? 'Connected' : 'Off';
  $('ha-state').classList.toggle('on', !!(i.ha.url && i.ha.hasToken));
  if (document.activeElement !== $('ha-url')) $('ha-url').value = i.ha.url;
  $('ha-token').placeholder = i.ha.hasToken ? 'Token saved (leave empty to keep it)' : 'Long-lived access token';
}
$('claude-toggle').onclick = () => api.claudeHooks($('claude-toggle').textContent.startsWith('Connect'));
$('push-copy').onclick = () => {
  api.copyText(lastPushUrl);
  $('push-copy').textContent = 'Copied';
  setTimeout(() => ($('push-copy').textContent = 'Copy'), 1200);
};
$('push-lan').onchange = (e) => api.pushLan(e.target.checked);
$('push-regen').onclick = () => {
  if (confirm('Create a new webhook key? Scripts using the old address will stop working.')) api.pushRegen();
};
$('ha-save').onclick = async () => {
  $('ha-result').textContent = 'Testing…';
  $('ha-result').textContent = await api.setHa($('ha-url').value, $('ha-token').value);
  $('ha-token').value = '';
};
$('ha-remove').onclick = async () => {
  $('ha-result').textContent = await api.setHa('', '');
};

api.onState(render);
api.state().then(render);

$('share').onclick = () => api.shareDialog();
$('open-received').onclick = () => api.openReceived();
$('clip').onchange = (e) => api.setClipboardSync(e.target.checked);
$('autostart').onchange = (e) => api.setAutoStart(e.target.checked);
$('address').onchange = (e) => api.setAddress(e.target.value);
$('ask-perm').onclick = () => api.askAccessibility();
$('scr-allow').onchange = (e) => api.setScreenShare(e.target.checked);
$('scr-stop').onclick = () => api.stopScreen();
$('regen').onclick = () => {
  if (confirm('Create a new pairing code? Every connected phone will need to scan again.')) api.regenToken();
};
for (const id of ['gh', 'apk']) {
  $(id).onclick = (e) => {
    e.preventDefault();
    api.openExternal(e.target.href);
  };
}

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
