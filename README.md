<p align="center">
  <img src="assets/icon.png" width="96" alt="PocketDesk icon" />
</p>

<h1 align="center">PocketDesk</h1>

<p align="center">
  <b>Turn the old phone in your drawer into a control deck for your computer.</b><br/>
  Desk panel · AI coding prompts · shortcut buttons · touchpad · screen view · live stats · file transfer · control from anywhere<br/>
  Windows · macOS · Linux &nbsp;|&nbsp; Android app or any phone browser (iPhone too)
</p>

<p align="center"><a href="README.az.md">🇦🇿 Azərbaycanca</a></p>

---

## Features

| | |
|---|---|
| 🪟 **Desk panel** | Swipeable pages of widgets for a phone that sits on your desk: clock, weather, CPU / GPU / RAM / network charts, now playing, volume & mic, AI sessions, links, pomodoro, timers, webhook values, Home Assistant and more. Edit pages and pick templates right on the phone. Widgets scale down to fit any screen size. |
| 🔗 **Links** | Put your favourite YouTube songs, sites or Google searches on the panel; one tap opens them on the PC. |
| 🤖 **AI coding** | See Claude Code, Codex and Gemini CLI sessions live and answer from the phone: **Allow** / **Always allow** / **Deny**, and pick answers when the agent asks a multiple-choice question. Any other tool or script can ask the phone too, through a small local API. |
| 🎛️ **Deck** | A Stream Deck-style grid of buttons: keyboard shortcuts, type text, open websites, launch apps/files, media keys. Add, edit and recolour them right on the phone; long-press and drag to reorder. Buttons resize to always fit the screen, and **buttons-only** mode hides everything else. |
| 📱 **Any orientation** | One-tap portrait ⇄ landscape switch and automatic full screen on first tap. |
| 🔊 **Control** | System volume and microphone mute, multi-step macros, a process list with "close app", Home Assistant buttons. |
| 🪝 **Automation** | Scripts, CI or a home server can push values and notifications to the phone with a single HTTP request. |
| 🖱️ **Touchpad** | Move with one finger, tap to click, two-finger tap for right-click, two-finger scroll, double-tap-and-hold to drag. Built-in keyboard with Esc/Tab/arrows/Win/⌘ keys. |
| 📈 **Stats** | Live CPU (with history), RAM, GPU, temperature, disk, network speed, battery and uptime. |
| 🔁 **Transfer** | See the PC clipboard and copy it to your phone, send text to the PC clipboard (or type it), upload photos/files to the PC, download files the PC shares. |
| 🖥️ **Screen** | See the PC's screen on the phone and use it by touch: tap to click, two quick taps to double-click, long-press for right-click, drag to drag, pinch to zoom, two fingers to scroll, or use the touchpad strip under the picture. Works on Wi-Fi and from anywhere. |
| ⏰ **Reminders** | Say "remind me tomorrow at 9 to call the doctor" (Azerbaijani, English or Russian). The Android app rings a real alarm and can email you at that time, even with the PC off; the PC rings too when it's on. |
| 🌓 **Light & dark** | Follows the phone's and the PC's theme, or pick one in Settings. |
| ⬆️ **Updates** | The desktop app updates itself (Windows, Linux) and the phone page updates with it. The Android app offers new versions in-app. |
| 🌍 **Anywhere** | Optional: control your PC from mobile data or another city through a relay. Messages are end-to-end encrypted, so the relay can't read them. |
| 🔵 **Bluetooth** | No Wi-Fi or internet? The Android app can talk to the PC over Bluetooth LE: deck, touchpad, panel, stats, clipboard and small files (screen view needs Wi-Fi or Anywhere). End-to-end encrypted with your pairing code. |
| 🔒 **Private** | On Wi-Fi nothing leaves your network. No account, no tracking. Each phone pairs with a secret code from a QR scan. |

## How it works

```
 Phone (browser / home-screen app)  ── same Wi-Fi ──►  PocketDesk desktop app (tray)
        │                                                    ▲
        └── anywhere: HTTPS ──► relay (Cloudflare) ──────────┘  end-to-end encrypted
  Deck · Touchpad · Screen · Stats                    local HTTP + WebSocket server
                                                        ├─ robotjs → mouse, keyboard, media keys
                                                        ├─ systeminformation → stats
                                                        └─ clipboard · files · app launcher
```

On Wi-Fi the desktop app serves the phone UI itself, so the phone only needs a browser.
In **Anywhere** mode the phone opens the UI from the relay instead, and both sides talk through it.

## Getting started

1. Download the installer for your computer from **[Releases](https://github.com/saidmuradkhan/pocketdesk/releases)** and run it.
2. PocketDesk opens a window with a QR code (it also lives in the system tray / menu bar).
3. Scan the QR code with your phone's camera. Done — the phone is paired.
4. Optional: on **Android**, install the app (`PocketDesk-x.y.z.apk` from [Releases](https://github.com/saidmuradkhan/pocketdesk/releases/latest)),
   open it and tap **Scan QR code**. It stays full screen, keeps the screen on and vibrates on taps.
   On iPhone (or without the app), choose **Add to Home screen** in the browser instead.
5. Away from home? Open the **Anywhere** tab in the desktop window, turn it on and scan that QR code once.

> **Windows:** allow PocketDesk through the firewall when asked (Private networks).
> **macOS:** grant **Accessibility** access when asked (System Settings → Privacy & Security), so it can control the mouse and keyboard, and **Screen Recording** access for the Screen tab. The app is not signed yet: right-click → **Open** the first time.

## Integrations

All of these are optional and set up in the **Integrations** section of the desktop window.

**AI coding agents.** *Connect* adds PocketDesk's hooks to the agent's settings (a backup is kept; *Disconnect* removes
only PocketDesk's entries). Restart running sessions after connecting. If no phone answers within ~110 s, or no phone is
connected, the agent simply asks in the terminal as usual.

| Agent | Settings file | On the phone |
|---|---|---|
| Claude Code | `~/.claude/settings.json` (HTTP hooks) | Allow / Always allow / Deny, multiple-choice questions |
| Codex CLI | `~/.codex/config.toml` (run `/hooks` in Codex once to trust them) | Allow / Deny |
| Gemini CLI | `~/.gemini/settings.json` | Sessions and "needs you" alerts |

Codex and Gemini use command hooks, so they run a small script (`~/.pocketdesk/pocketdesk-hook.js`, needs Node.js) that
forwards the event to PocketDesk.

**Any other tool.** Ask the phone a question and wait for the answer (the key is shown in the desktop window; only
programs on this PC can call it):

```bash
curl -s -X POST http://127.0.0.1:7420/api/ai/ask -H "X-PocketDesk-Key: <key>" -H "Content-Type: application/json" \
  -d '{"agent":"deploy-bot","title":"Deploy to production?","detail":"3 new commits","options":["Deploy","Cancel"]}'
# → {"answer":"Deploy"}   (null if nobody answered; "timeout" in seconds, up to 280)
```

`POST /api/ai/status` with `{"agent","project","state":"working|waiting|idle|done","detail"}` shows progress in the AI widget.

**Reminders (Android app).** Tap ⏰, then the microphone, and say something like *"sabah saat 9-da həkimə zəng etməyi
xatırlat"* or *"remind me in 20 minutes to check the oven"*. Check the time and text, then save. At that time the phone rings
an alarm over the lock screen (Stop / Snooze 10 min) and, if you chose it, emails you. Email goes straight from the phone
over SMTP: enter the address to send to, a Gmail address and a Google
[app password](https://myaccount.google.com/apppasswords) under *Email settings*; the password is encrypted with the
Android Keystore. Emails that can't go out (no internet) are sent when the phone is back online. The PC keeps a copy of
upcoming reminders and shows its own alarm window when it's running.

**Bluetooth.** Works with no Wi-Fi or internet at all, even for the first connection. In the desktop window open the
*Bluetooth* tab and click *Pair a phone over Bluetooth*; in the Android app tap *No Wi-Fi? Pair over Bluetooth*. Both
screens show the same 6-digit code (from an ECDH P-256 key exchange); confirm on the PC that they match, and only then
does the PC send its pairing code, encrypted with the exchanged key. A phone paired by QR code instead can switch with
*Settings → Connect over Bluetooth*. The phone acts
as a Bluetooth LE device whose service id is derived from the pairing code, and the PC finds and connects to it with
Electron's Web Bluetooth, so there is nothing to pair in the system Bluetooth settings. Messages are sealed with the same
AES-GCM key as Anywhere mode. Over Bluetooth the app shows its own bundled copy of the phone page. Bluetooth LE moves
roughly 10-50 KB/s: fine for everything except screen view (turned off) and big files (20 MB limit).

**Webhooks.** POST JSON to the address shown in the desktop window:

```bash
# a value for a "Webhook value" widget
curl -X POST "http://127.0.0.1:7420/api/push?key=<key>" -H "Content-Type: application/json" \
  -d '{"id":"build","title":"CI","value":"passing"}'
# a notification on every connected phone
curl -X POST "http://127.0.0.1:7420/api/push?key=<key>" -H "Content-Type: application/json" \
  -d '{"title":"NAS","notify":"Backup finished"}'
```

Only this PC may call it unless you allow other devices on your network.

**Home Assistant.** Enter your Home Assistant address and a long-lived access token. Deck buttons can then call any
service (`light.toggle`, `scene.turn_on`…) and panel widgets show entity states. The token never leaves the PC.

**Macros.** A deck button can run several steps, one per line:

```
key mod+l
text github.com
key enter
wait 500
media play
```

## Development

Requires Node.js 20+.

```bash
npm install
npm start          # build and run the desktop app
npm run dev:web    # hot-reload the phone UI (proxies to a running desktop app)
npm run typecheck
npm run dist       # build installers for the current OS into release/
npm run relay:dev  # run the relay locally on http://127.0.0.1:8787
```

### Android app

`android/` is a small Kotlin app with no AndroidX dependencies besides Google's code scanner. It
opens the page the PC serves, so the phone UI is shared with the browser version. GitHub Actions builds
it on every release tag; signing uses the `ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` repository secrets (without them it falls back to a debug key).

```bash
gradle -p android assembleDebug -PappVersion=0.3.0   # needs JDK 17+ and the Android SDK
```

### Run your own relay

The relay is a small [Cloudflare Worker](relay/src/index.ts) with one Durable Object per paired PC.
It fits in the Workers free plan for personal use.

```bash
npx wrangler login     # once, opens Cloudflare in the browser
npm run relay:deploy   # prints https://pocketdesk-relay.<your-subdomain>.workers.dev
```

Paste that address under **Anywhere → Relay server** in the desktop window.

Releases: push a tag like `v0.1.0` and GitHub Actions builds Windows, macOS and Linux installers into a draft release.

### Project layout

```
src/main/      Electron main process: server, input, stats, actions, tray
src/preload/   Bridge for the desktop window
src/shared/    Message types and end-to-end encryption shared by desktop and phone
relay/         Cloudflare Worker that relays encrypted messages for Anywhere mode
android/       Android app: a full-screen WebView shell with QR pairing (Kotlin)
static/desktop Desktop window (QR code, file sharing, settings)
web/           Phone app (Vite + TypeScript, no framework)
scripts/       Icon generator
```

## Security notes

- The server listens on your local network only while the app runs. Every API and WebSocket call
  needs the pairing token; **New pairing code** in the desktop window revokes all phones.
- Traffic is plain HTTP on your LAN — use it on networks you trust (home, not café Wi-Fi).
- **Anywhere mode** is off by default. The pairing code stays in the URL fragment, which browsers never send
  to a server. From it both sides derive a room id (SHA-256) and an AES-256-GCM key (HKDF), so the relay
  only routes ciphertext and can't read or forge messages. Because the relay also serves the phone page,
  you have to trust whoever runs it — for full control, deploy your own (see above).
- A paired phone can press keys and open apps on your computer, so treat the QR code like a password.
- PC clipboard sharing can be switched off in the desktop window.
- **Screen view** sends video straight from the PC to the phone over WebRTC (encrypted with DTLS-SRTP; the
  connection setup goes through the end-to-end encrypted channel, so the relay can't intercept it). Public STUN
  servers (Cloudflare, Google) help the two find each other. When no direct path exists, JPEG frames go through
  the same encrypted channel as everything else. Only one phone can watch at a time, the PC shows a notification
  and a Stop button while it does, and **Let paired phones view this screen** in the desktop window turns it off.
- The Claude Code and webhook endpoints have their own secrets (separate from the pairing code) and, by default, only
  accept requests from this PC. A paired phone can close processes on the PC (system processes are refused).
- The Weather widget asks [Open-Meteo](https://open-meteo.com) for the forecast, directly from the phone.

## Roadmap

- [x] Control from anywhere through an end-to-end encrypted relay
- [ ] HTTPS on the LAN (unlocks phone clipboard read, wake lock, offline app)
- [x] Desk panel with widgets, Claude Code prompts, volume, macros, webhooks, Home Assistant
- [x] Codex, Gemini CLI and any other tool through a local API
- [x] Automatic updates
- [ ] AI assistant: "open Spotify and set volume to 30%"
- [ ] Deck pages and per-app profiles, import/export
- [x] Screen view with touch control

## Thanks

The desk panel, AI prompts, Control Deck and automation ideas were inspired by
[PhoneBox](https://github.com/ersinkoc/phonebox) (MIT), a .NET + Android project with the same spirit.
PocketDesk is a separate implementation in TypeScript that needs no app on the phone.

## License

[MIT](LICENSE)
