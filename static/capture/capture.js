// Hidden capture window: grabs a monitor and sends it to the phone,
// either as a WebRTC video track or as JPEG frames on request.
// `cap` is the bridge from src/preload/capture.ts (a global, so no declaration here).

let opts = null;
let stream = null;
let pc = null;
let pendingIce = [];
let video = null;
let wanted = 0;
let busy = false;
let quality = 0.6;
let lastSent = 0;
let lastHash = -1;

function stopAll() {
  if (pc) pc.close();
  pc = null;
  pendingIce = [];
  if (stream) for (const t of stream.getTracks()) t.stop();
  stream = null;
  if (video) video.srcObject = null;
  video = null;
  wanted = 0;
  lastHash = -1;
}

cap.on('cap:start', async (o) => {
  stopAll();
  opts = o;
  let s;
  try {
    s = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: o.sourceId,
          maxWidth: o.w,
          maxHeight: o.h,
          maxFrameRate: 30,
        },
      },
    });
  } catch (e) {
    cap.error(`Could not capture the screen: ${e && e.message ? e.message : e}`);
    return;
  }
  if (opts !== o) {
    for (const t of s.getTracks()) t.stop();
    return;
  }
  stream = s;
  const track = s.getVideoTracks()[0];
  track.contentHint = 'detail'; // favour sharp text over smooth motion
  if (o.mode === 'rtc') startRtc(track).catch((e) => cap.error(`WebRTC failed: ${e && e.message ? e.message : e}`));
  else startJpeg();
});

// ------------------------------------------------------------------ WebRTC
async function startRtc(track) {
  const conn = new RTCPeerConnection({ iceServers: opts.ice });
  pc = conn;
  const sender = conn.addTrack(track, stream);
  conn.onicecandidate = (e) => {
    if (e.candidate && pc === conn) cap.signal({ t: 'scr.ice', cand: e.candidate.toJSON() });
  };
  const offer = await conn.createOffer();
  await conn.setLocalDescription(offer);
  try {
    const p = sender.getParameters();
    if (!p.encodings || !p.encodings.length) p.encodings = [{}];
    p.encodings[0].maxBitrate = opts.bitrate;
    p.encodings[0].maxFramerate = 30;
    p.degradationPreference = 'maintain-resolution';
    await sender.setParameters(p);
  } catch {
    /* older engines: keep the defaults */
  }
  if (pc === conn) cap.signal({ t: 'scr.offer', sdp: conn.localDescription.sdp });
}

cap.on('cap:remote', async (m) => {
  const conn = pc;
  if (!conn) return;
  try {
    if (m.t === 'scr.answer') {
      await conn.setRemoteDescription({ type: 'answer', sdp: m.sdp });
      for (const c of pendingIce.splice(0)) await conn.addIceCandidate(c).catch(() => {});
    } else if (m.t === 'scr.ice') {
      if (conn.remoteDescription) await conn.addIceCandidate(m.cand).catch(() => {});
      else pendingIce.push(m.cand);
    }
  } catch (e) {
    cap.error(`WebRTC failed: ${e && e.message ? e.message : e}`);
  }
});

// ------------------------------------------------------------------ JPEG frames
const small = new OffscreenCanvas(48, 27);
const smallCtx = small.getContext('2d', { willReadFrequently: true });

function startJpeg() {
  video = document.createElement('video');
  video.muted = true;
  video.srcObject = stream;
  video.onloadeddata = () => pump();
  video.play().catch(() => {});
}

cap.on('cap:want', () => {
  wanted++;
  pump();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A tiny fingerprint of the picture, to skip frames when nothing on screen changed. */
function fingerprint(v) {
  smallCtx.drawImage(v, 0, 0, 48, 27);
  const d = smallCtx.getImageData(0, 0, 48, 27).data;
  let h = 0;
  for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i] + (d[i + 1] << 1) + (d[i + 2] << 2)) | 0;
  return h;
}

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (wanted > 0 && video && video.readyState >= 2) {
      const v = video;
      const gap = lastSent + opts.minGap - performance.now();
      if (gap > 0) await sleep(gap);
      if (v !== video) break;
      // Unchanged screen: wait instead of resending the same picture (send one every 2 s anyway).
      const h = fingerprint(v);
      if (h === lastHash && performance.now() - lastSent < 2000) {
        await sleep(100);
        continue;
      }
      const k = Math.min(1, opts.jpegMax / Math.max(v.videoWidth, v.videoHeight));
      const w = Math.round(v.videoWidth * k);
      const hh = Math.round(v.videoHeight * k);
      const canvas = new OffscreenCanvas(w, hh);
      canvas.getContext('2d').drawImage(v, 0, 0, w, hh);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      if (v !== video) break;
      // Keep frames small enough for the relay and quick on mobile data.
      if (blob.size > 300_000) quality = Math.max(0.3, quality - 0.08);
      else if (blob.size < 120_000) quality = Math.min(0.8, quality + 0.04);
      cap.frame(new Uint8Array(await blob.arrayBuffer()), w, hh);
      lastHash = h;
      lastSent = performance.now();
      wanted--;
    }
  } finally {
    busy = false;
  }
}
