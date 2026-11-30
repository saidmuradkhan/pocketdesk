// System volume, microphone and "now playing" for each desktop OS.
//  - Windows: one long-lived PowerShell helper (Core Audio through COM, media through WinRT), so
//    each request costs milliseconds instead of starting PowerShell again.
//  - macOS: osascript; now playing via `nowplaying-cli` when installed, else Spotify / Music.
//  - Linux: wpctl (PipeWire) or pactl (PulseAudio); now playing via playerctl.
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promisify } from 'node:util';
import type { Audio, NowPlaying } from '../shared/protocol';

const run = promisify(execFile);
const sh = async (cmd: string, args: string[]) => (await run(cmd, args, { timeout: 4000 })).stdout.trim();

// ---------------------------------------------------------------- Windows helper
const PS_HELPER = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float level, Guid ctx);
  int j();
  int GetMasterVolumeLevelScalar(out float level);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid ctx);
  int GetMute(out bool mute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice d); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}
public static class PdAudio {
  static IAudioEndpointVolume Ep(int flow) {
    var en = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
    IMMDevice d; Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(flow, 1, out d));
    var id = typeof(IAudioEndpointVolume).GUID; object o;
    Marshal.ThrowExceptionForHR(d.Activate(ref id, 23, IntPtr.Zero, out o));
    return (IAudioEndpointVolume)o;
  }
  public static string Get(int flow) {
    try { var e = Ep(flow); float v; bool m; e.GetMasterVolumeLevelScalar(out v); e.GetMute(out m);
      return v.ToString(System.Globalization.CultureInfo.InvariantCulture) + "|" + (m ? "1" : "0"); }
    catch { return "|0"; }
  }
  public static void Set(int flow, float v) { Ep(flow).SetMasterVolumeLevelScalar(Math.Max(0f, Math.Min(1f, v)), Guid.Empty); }
  public static void Mute(int flow, int how) { var e = Ep(flow); bool m; e.GetMute(out m); e.SetMute(how == 2 ? !m : how == 1, Guid.Empty); }
}
"@
$np = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`' + String.raw`1' })[0]
  function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(3000) | Out-Null; $t.Result }
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
  $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  $np = $mgr
} catch {}
function NowPlaying {
  if (-not $np) { return '{}' }
  $s = $np.GetCurrentSession(); if (-not $s) { return '{}' }
  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $i = $s.GetPlaybackInfo(); $tl = $s.GetTimelineProperties()
  $pos = $tl.Position.TotalSeconds
  if ($i.PlaybackStatus -eq 'Playing') { $pos += ([DateTimeOffset]::Now - $tl.LastUpdatedTime).TotalSeconds }
  @{ title = $p.Title; artist = $p.Artist; album = $p.AlbumTitle; app = $s.SourceAppUserModelId;
     playing = ($i.PlaybackStatus -eq 'Playing'); position = $pos; duration = $tl.EndTime.TotalSeconds } | ConvertTo-Json -Compress
}
[Console]::Out.WriteLine('ready')
while ($true) {
  $line = [Console]::In.ReadLine(); if ($line -eq $null) { break }
  $a = $line.Split(' ')
  try {
    switch ($a[0]) {
      'get'  { [Console]::Out.WriteLine([PdAudio]::Get(0) + '|' + [PdAudio]::Get(1)) }
      'set'  { [PdAudio]::Set([int]$a[1], [float]::Parse($a[2], [Globalization.CultureInfo]::InvariantCulture)); [Console]::Out.WriteLine('ok') }
      'mute' { [PdAudio]::Mute([int]$a[1], [int]$a[2]); [Console]::Out.WriteLine('ok') }
      'np'   { [Console]::Out.WriteLine((NowPlaying)) }
      default { [Console]::Out.WriteLine('err') }
    }
  } catch { [Console]::Out.WriteLine('err') }
}
`;

class PsHelper {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buf = '';
  private queue: { cmd: string; resolve: (s: string) => void }[] = [];
  private current: { cmd: string; resolve: (s: string) => void } | null = null;
  private ready = false;
  private failures = 0;

  ask(cmd: string): Promise<string> {
    return new Promise((resolve) => {
      if (this.failures > 3) return resolve('err');
      this.queue.push({ cmd, resolve });
      this.ensure();
      this.next();
    });
  }

  private ensure(): void {
    if (this.proc) return;
    const script = Buffer.from(PS_HELPER, 'utf16le').toString('base64');
    const p = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', script],
      { windowsHide: true },
    );
    this.proc = p;
    this.ready = false;
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d: string) => {
      this.buf += d;
      let nl: number;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!this.ready) {
          if (line === 'ready') {
            this.ready = true;
            this.failures = 0;
            this.next();
          }
          continue;
        }
        const c = this.current;
        this.current = null;
        c?.resolve(line);
        this.next();
      }
    });
    p.on('exit', () => {
      this.proc = null;
      this.failures++;
      this.current?.resolve('err');
      this.current = null;
      for (const q of this.queue.splice(0)) q.resolve('err');
    });
    p.stderr.resume(); // errors are answered with "err" on stdout; don't let stderr fill up
  }

  private next(): void {
    if (!this.ready || this.current || !this.proc) return;
    const c = this.queue.shift();
    if (!c) return;
    this.current = c;
    this.proc.stdin.write(c.cmd + '\n');
    // Never let one stuck request block the rest.
    setTimeout(() => {
      if (this.current === c) {
        this.current = null;
        c.resolve('err');
        this.proc?.kill();
      }
    }, 6000).unref();
  }

  stop(): void {
    this.proc?.kill();
  }
}

let ps: PsHelper | null = null;
const win = () => (ps ??= new PsHelper());

export function stopMediaHelper(): void {
  ps?.stop();
}

// ---------------------------------------------------------------- audio
const num = (s: string | undefined) => (s && !isNaN(+s) ? +s : null);

export async function getAudio(): Promise<Audio> {
  try {
    if (process.platform === 'win32') {
      const [v, m, mic, mm] = (await win().ask('get')).split('|');
      return { vol: num(v), muted: m === '1', mic: num(mic), micMuted: mm === '1' };
    }
    if (process.platform === 'darwin') {
      const out = await sh('osascript', ['-e', 'get volume settings']);
      const field = (k: string) => out.match(new RegExp(`${k}:(\\w+)`))?.[1];
      const vol = num(field('output volume'));
      const mic = num(field('input volume'));
      return {
        vol: vol == null ? null : vol / 100,
        muted: field('output muted') === 'true',
        mic: mic == null ? null : mic / 100,
        micMuted: mic === 0,
      };
    }
    const [out, inp] = await Promise.all([linuxGet('sink'), linuxGet('source')]);
    return { vol: out.v, muted: out.m, mic: inp.v, micMuted: inp.m };
  } catch {
    return { vol: null, muted: false, mic: null, micMuted: false };
  }
}

async function linuxGet(kind: 'sink' | 'source'): Promise<{ v: number | null; m: boolean }> {
  const node = kind === 'sink' ? '@DEFAULT_AUDIO_SINK@' : '@DEFAULT_AUDIO_SOURCE@';
  try {
    const out = await sh('wpctl', ['get-volume', node]); // "Volume: 0.40 [MUTED]"
    return { v: num(out.match(/([\d.]+)/)?.[1]), m: out.includes('MUTED') };
  } catch {
    const dev = kind === 'sink' ? '@DEFAULT_SINK@' : '@DEFAULT_SOURCE@';
    const vol = await sh('pactl', [`get-${kind}-volume`, dev]);
    const mute = await sh('pactl', [`get-${kind}-mute`, dev]);
    return { v: num(vol.match(/(\d+)%/)?.[1]) != null ? +vol.match(/(\d+)%/)![1] / 100 : null, m: /yes/.test(mute) };
  }
}

let macMicBefore = 70;

export async function setAudio(what: 'vol' | 'mic', value?: number, mute?: boolean | 'toggle'): Promise<void> {
  const flow = what === 'vol' ? 0 : 1;
  const v = value == null ? null : Math.max(0, Math.min(1, value));
  if (process.platform === 'win32') {
    if (v != null) await win().ask(`set ${flow} ${v.toFixed(3)}`);
    if (mute != null) await win().ask(`mute ${flow} ${mute === 'toggle' ? 2 : mute ? 1 : 0}`);
    return;
  }
  if (process.platform === 'darwin') {
    if (what === 'vol') {
      if (v != null) await sh('osascript', ['-e', `set volume output volume ${Math.round(v * 100)}`]);
      if (mute != null) {
        const now = mute === 'toggle' ? !(await getAudio()).muted : mute;
        await sh('osascript', ['-e', `set volume output muted ${now}`]);
      }
    } else {
      if (v != null) await sh('osascript', ['-e', `set volume input volume ${Math.round(v * 100)}`]);
      if (mute != null) {
        // macOS has no input mute: remember the level and set it to zero.
        const a = await getAudio();
        const muteNow = mute === 'toggle' ? !a.micMuted : mute;
        if (muteNow && a.mic) macMicBefore = Math.round(a.mic * 100);
        await sh('osascript', ['-e', `set volume input volume ${muteNow ? 0 : macMicBefore}`]);
      }
    }
    return;
  }
  const node = what === 'vol' ? '@DEFAULT_AUDIO_SINK@' : '@DEFAULT_AUDIO_SOURCE@';
  try {
    if (v != null) await sh('wpctl', ['set-volume', node, v.toFixed(2)]);
    if (mute != null) await sh('wpctl', ['set-mute', node, mute === 'toggle' ? 'toggle' : mute ? '1' : '0']);
  } catch {
    const dev = what === 'vol' ? '@DEFAULT_SINK@' : '@DEFAULT_SOURCE@';
    const kind = what === 'vol' ? 'sink' : 'source';
    if (v != null) await sh('pactl', [`set-${kind}-volume`, dev, `${Math.round(v * 100)}%`]);
    if (mute != null) await sh('pactl', [`set-${kind}-mute`, dev, mute === 'toggle' ? 'toggle' : mute ? '1' : '0']);
  }
}

// ---------------------------------------------------------------- now playing
export async function getNowPlaying(): Promise<NowPlaying | null> {
  try {
    if (process.platform === 'win32') {
      const j = JSON.parse(await win().ask('np'));
      if (!j.title) return null;
      return {
        title: j.title,
        artist: j.artist ?? '',
        album: j.album ?? '',
        app: prettyApp(j.app ?? ''),
        playing: !!j.playing,
        position: j.duration > 0 ? j.position : null,
        duration: j.duration > 0 ? j.duration : null,
      };
    }
    if (process.platform === 'darwin') return await macNowPlaying();
    const out = await sh('playerctl', [
      'metadata',
      '--format',
      '{{status}}\t{{artist}}\t{{title}}\t{{album}}\t{{playerName}}\t{{position}}\t{{mpris:length}}',
    ]);
    const [status, artist, title, album, app, pos, len] = out.split('\t');
    if (!title) return null;
    return {
      title,
      artist,
      album,
      app,
      playing: status === 'Playing',
      position: num(pos) != null ? +pos / 1e6 : null,
      duration: num(len) != null ? +len / 1e6 : null,
    };
  } catch {
    return null;
  }
}

async function macNowPlaying(): Promise<NowPlaying | null> {
  try {
    const out = await sh('nowplaying-cli', ['get', 'title', 'artist', 'album', 'playbackRate', 'elapsedTime', 'duration']);
    const [title, artist, album, rate, pos, dur] = out.split('\n');
    if (title && title !== 'null') {
      return {
        title,
        artist: artist === 'null' ? '' : artist,
        album: album === 'null' ? '' : album,
        app: '',
        playing: +rate > 0,
        position: num(pos),
        duration: num(dur),
      };
    }
  } catch {
    /* not installed: try the apps directly */
  }
  for (const app of ['Spotify', 'Music']) {
    const script = `if application "${app}" is running then tell application "${app}" to if player state is not stopped then return (name of current track) & "\t" & (artist of current track) & "\t" & (album of current track) & "\t" & (player state as text) & "\t" & (player position as text) & "\t" & ((duration of current track) as text)`;
    try {
      const out = await sh('osascript', ['-e', script]);
      if (!out) continue;
      const [title, artist, album, state, pos, dur] = out.split('\t');
      const d = num(dur);
      return {
        title,
        artist,
        album,
        app,
        playing: state === 'playing',
        position: num(pos),
        // Spotify reports milliseconds, Music seconds.
        duration: d == null ? null : app === 'Spotify' ? d / 1000 : d,
      };
    } catch {
      /* app not available */
    }
  }
  return null;
}

function prettyApp(id: string): string {
  const s = id.toLowerCase();
  if (s.includes('spotify')) return 'Spotify';
  if (s.includes('chrome')) return 'Chrome';
  if (s.includes('msedge') || s.includes('edge')) return 'Edge';
  if (s.includes('firefox')) return 'Firefox';
  if (s.includes('zune') || s.includes('media')) return 'Media Player';
  // Store apps look like "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App"; desktop apps are exe paths.
  const pkg = id.split('!')[0];
  const base = pkg.split(/[\\/]/).pop() ?? pkg;
  const name = base
    .replace(/\.exe$/i, '')
    .replace(/_[a-z0-9]{13}$/i, '')
    .replace(/^[0-9A-F]{6,}\./i, '')
    .replace(/Desktop$/, '');
  return name;
}
