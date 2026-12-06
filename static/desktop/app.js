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
  renderUpdate(s);
  renderRemote(s.remote);
  renderBluetooth(s.bluetooth);
  renderPairing(s.bluetooth.pair);
  renderIntegrations(s.integrations);

  const rec = $('received');
  rec.replaceChildren(...(s.received.length ? s.received.map((n) => li(n)) : [li('Nothing yet')]));
  if (!s.received.length) rec.firstChild.classList.add('muted');
}

// ---- "Same Wi-Fi" / "Anywhere" tabs
let tab = 'lan';
try {
  const t = localStorage.getItem('pocketdesk.tab');
  if (t === 'net' || t === 'bt') tab = t;
} catch {}
function showTab(t) {
  tab = t;
  $('tab-lan').classList.toggle('on', t === 'lan');
  $('tab-net').classList.toggle('on', t === 'net');
  $('tab-bt').classList.toggle('on', t === 'bt');
  $('pane-lan').hidden = t !== 'lan';
  $('pane-net').hidden = t !== 'net';
  $('pane-bt').hidden = t !== 'bt';
  try {
    localStorage.setItem('pocketdesk.tab', t);
  } catch {}
}
showTab(tab);
$('tab-lan').onclick = () => showTab('lan');
$('tab-net').onclick = () => showTab('net');
$('tab-bt').onclick = () => showTab('bt');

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

// ---- updates
function renderUpdate(s) {
  const u = s.update;
  $('ver').textContent = `Version ${s.version}`;
  $('upd').hidden = u.status !== 'ready' && u.status !== 'available';
  $('upd-text').textContent =
    u.status === 'ready' ? `PocketDesk ${u.version} is ready to install` : `PocketDesk ${u.version} is available`;
  $('upd-btn').textContent = u.status === 'ready' ? 'Restart now' : 'Download';
  $('upd-check').hidden = u.status === 'off';
  $('upd-status').textContent =
    {
      checking: '· checking…',
      latest: '· up to date',
      downloading: `· downloading ${u.version} (${u.percent}%)`,
      error: '· could not check',
    }[u.status] ?? '';
}
$('upd-btn').onclick = () => api.installUpdate();
$('upd-check').onclick = (e) => {
  e.preventDefault();
  api.checkUpdate();
};

// ---- Bluetooth
function renderBluetooth(b) {
  $('bt-toggle').textContent = b.enabled ? 'Turn off Bluetooth' : 'Turn on Bluetooth';
  $('bt-toggle').className = b.enabled ? 'ghost' : '';
  const st = $('bt-status');
  st.textContent = !b.enabled
    ? ''
    : b.status === 'connected'
      ? '● Phone connected over Bluetooth'
      : 'Looking for your phone… open the Android app and choose Connect over Bluetooth.';
  st.className = 'small ' + (b.status === 'connected' ? 'ok' : 'muted');
  $('bt-detail').hidden = !b.enabled || !b.detail;
  $('bt-detail').textContent = b.detail ? 'Last step: ' + b.detail : '';
}
$('bt-toggle').onclick = () => api.setBluetooth($('bt-toggle').textContent.startsWith('Turn on'));

function renderPairing(p) {
  const busy = p.status === 'searching' || p.status === 'code' || p.status === 'sending';
  $('bt-pair-start').hidden = busy;
  $('bt-pair-start').textContent = p.status === 'done' || p.status === 'error' ? 'Pair another phone' : 'Pair a phone over Bluetooth';
  $('bt-pair-code').hidden = p.status !== 'code';
  $('bt-pair-code').textContent = p.code ? p.code.slice(0, 3) + ' ' + p.code.slice(3) : '';
  $('bt-pair-actions').hidden = !busy;
  $('bt-pair-detail').hidden = !busy || !p.detail;
  $('bt-pair-detail').textContent = p.detail ? 'Last step: ' + p.detail : '';
  $('bt-pair-ok').hidden = p.status !== 'code';
  $('bt-pair-text').innerHTML =
    {
      searching: 'Looking for the phone… In the PocketDesk app tap <b>Pair over Bluetooth</b>.',
      code: 'Does <b>' + esc(p.phone) + '</b> show the same code?',
      sending: 'Pairing…',
      done: '✓ Paired. The phone is now connecting over Bluetooth.',
      error: esc(p.error),
    }[p.status] ?? 'On the phone: open the PocketDesk app and tap <b>Pair over Bluetooth</b>.';
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
$('bt-pair-start').onclick = () => api.btPair('start');
$('bt-pair-cancel').onclick = () => api.btPair('cancel');
$('bt-pair-ok').onclick = () => api.btPair('confirm');

// ---- integrations
let lastPushUrl = '';
let aiExample = '';
function renderIntegrations(i) {
  const a = i.ai;
  const any = a.claude || a.codex || a.gemini;
  $('ai-state').textContent = any ? (a.sessions ? `${a.sessions} session${a.sessions > 1 ? 's' : ''}` : 'Connected') : 'Off';
  $('ai-state').classList.toggle('on', any);
  document.querySelectorAll('[data-agent]').forEach((b) => {
    const on = !!a[b.dataset.agent];
    b.textContent = on ? 'Disconnect' : 'Connect';
    b.className = on ? 'ghost' : '';
  });
  aiExample =
    `curl -s -X POST "${a.apiUrl}" -H "X-PocketDesk-Key: ${a.apiKey}" -H "Content-Type: application/json" ` +
    `-d '{"agent":"my-script","title":"Deploy to production?","options":["Deploy","Cancel"]}'\n` +
    `→ {"answer":"Deploy"}  (null if nobody answered)`;
  $('ai-example').textContent = aiExample.replace(a.apiKey, '•••••••• (Copy example includes the key)');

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
document.querySelectorAll('[data-agent]').forEach((b) => {
  b.onclick = () => api.aiAgent(b.dataset.agent, b.textContent === 'Connect');
});
$('ai-copy').onclick = () => {
  api.copyText(aiExample.split('\n')[0]);
  $('ai-copy').textContent = 'Copied';
  setTimeout(() => ($('ai-copy').textContent = 'Copy example'), 1200);
};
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
