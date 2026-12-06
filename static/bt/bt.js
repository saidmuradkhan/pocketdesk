// Hidden Bluetooth window: finds the phone (a Bluetooth LE device advertising our service),
// connects with Web Bluetooth and moves encrypted messages both ways.
// `pdbt` is the bridge from src/preload/bt.ts.
//
// Wire format (both directions): each packet is one header byte (1 = more packets follow,
// 0 = last) plus a piece of the message. Messages are base64url text, so any split is safe.
const SVC = new URLSearchParams(location.search).get('svc');
const RX = 'b7a1c0de-0001-4d50-8000-706f636b6574'; // PC writes, phone reads
const TX = 'b7a1c0de-0002-4d50-8000-706f636b6574'; // phone notifies, PC reads
const PACKET = 500; // writes longer than the link's MTU are split by Bluetooth itself (long write)

const enc = new TextEncoder();
const dec = new TextDecoder();
let device = null;
let rx = null;
let busy = false;
let incoming = []; // pieces of the current message, decoded together (UTF-8 may span packets)
let sending = Promise.resolve();

window.pd = {
  async scan() {
    if (busy || (device && device.gatt.connected)) return;
    busy = true;
    try {
      device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SVC] }] });
      device.addEventListener('gattserverdisconnected', onDisconnect);
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(SVC);
      rx = await service.getCharacteristic(RX);
      const tx = await service.getCharacteristic(TX);
      tx.addEventListener('characteristicvaluechanged', (e) => {
        const v = e.target.value;
        onPacket(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
      });
      await tx.startNotifications();
      incoming = [];
      pdbt.state('connected');
    } catch {
      // Not found this round, or the connection failed: the PC asks again in a few seconds.
      rx = null;
      if (device && device.gatt.connected) device.gatt.disconnect();
    } finally {
      busy = false;
    }
  },
};

function onDisconnect() {
  rx = null;
  incoming = [];
  pdbt.state('searching');
}

function onPacket(bytes) {
  if (!bytes.length) return;
  incoming.push(bytes.slice(1));
  if (bytes[0] === 0) {
    const all = new Uint8Array(incoming.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of incoming) all.set(p, (o += p.length) - p.length);
    incoming = [];
    pdbt.recv(dec.decode(all));
  }
}

async function writeAll(payload) {
  const bytes = enc.encode(payload);
  for (let i = 0; i < bytes.length; i += PACKET) {
    const piece = bytes.subarray(i, i + PACKET);
    const pkt = new Uint8Array(piece.length + 1);
    pkt[0] = i + PACKET < bytes.length ? 1 : 0;
    pkt.set(piece, 1);
    if (!rx) throw new Error('not connected');
    await rx.writeValueWithResponse(pkt);
  }
}

pdbt.onSend((payload) => {
  // One message at a time, in order.
  sending = sending.then(() => writeAll(payload)).catch(() => {});
});
