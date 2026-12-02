// Reminder alarm window: shows the text and plays a beeping alarm until Stop or Snooze.
// `alarm` is the bridge from src/preload/alarm.ts.
const q = new URLSearchParams(location.search);
document.getElementById('text').textContent = q.get('text') || '';
document.getElementById('time').textContent = q.get('time') || '';

// A simple two-tone alarm made with Web Audio, repeated every 1.2 s (no sound file needed).
const ctx = new AudioContext();
function beep(at, freq) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = 'sine';
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(0.35, at + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, at + 0.22);
  o.connect(g).connect(ctx.destination);
  o.start(at);
  o.stop(at + 0.25);
}
function pattern() {
  const t = ctx.currentTime + 0.05;
  beep(t, 880);
  beep(t + 0.28, 1175);
  beep(t + 0.56, 880);
}
pattern();
const loop = setInterval(pattern, 1200);
// Stop ringing after 3 minutes on its own; the window stays until it's closed.
setTimeout(() => clearInterval(loop), 180_000);

document.getElementById('stop').onclick = () => {
  clearInterval(loop);
  alarm.stop();
};
document.getElementById('snooze').onclick = () => {
  clearInterval(loop);
  alarm.snooze();
};
