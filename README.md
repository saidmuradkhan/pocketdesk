<p align="center">
  <img src="assets/icon.png" width="96" alt="PocketDesk icon" />
</p>

<h1 align="center">PocketDesk</h1>

<p align="center">
  <b>Turn the old phone in your drawer into a control deck for your computer.</b><br/>
  Shortcut buttons · touchpad & keyboard · live PC stats · clipboard & file transfer<br/>
  Windows · macOS · Linux &nbsp;|&nbsp; Android · iPhone — nothing to install on the phone.
</p>

<p align="center"><a href="README.az.md">🇦🇿 Azərbaycanca</a></p>

---

## Features

| | |
|---|---|
| 🎛️ **Deck** | A Stream Deck-style grid of buttons: keyboard shortcuts, type text, open websites, launch apps/files, media keys. Add, edit, recolour and reorder them right on the phone. Buttons resize to always fit the screen. |
| 📱 **Any orientation** | One-tap portrait ⇄ landscape switch and automatic full screen on first tap. |
| 🖱️ **Touchpad** | Move with one finger, tap to click, two-finger tap for right-click, two-finger scroll, double-tap-and-hold to drag. Built-in keyboard with Esc/Tab/arrows/Win/⌘ keys. |
| 📈 **Stats** | Live CPU (with history), RAM, GPU, temperature, disk, network speed, battery and uptime. |
| 🔁 **Transfer** | See the PC clipboard and copy it to your phone, send text to the PC clipboard (or type it), upload photos/files to the PC, download files the PC shares. |
| 🌍 **Anywhere** | Optional: control your PC from mobile data or another city through a relay. Messages are end-to-end encrypted, so the relay can't read them. |
| 🔒 **Private** | On Wi-Fi nothing leaves your network. No account, no tracking. Each phone pairs with a secret code from a QR scan. |

## How it works

```
 Phone (browser / home-screen app)  ── same Wi-Fi ──►  PocketDesk desktop app (tray)
        │                                                    ▲
        └── anywhere: HTTPS ──► relay (Cloudflare) ──────────┘  end-to-end encrypted
  Deck · Touchpad · Stats · Transfer                    local HTTP + WebSocket server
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
4. Optional: in the phone browser choose **Add to Home screen** to open it like an app.
5. Away from home? Open the **Anywhere** tab in the desktop window, turn it on and scan that QR code once.

> **Windows:** allow PocketDesk through the firewall when asked (Private networks).
> **macOS:** grant **Accessibility** access when asked (System Settings → Privacy & Security), so it can control the mouse and keyboard. The app is not signed yet: right-click → **Open** the first time.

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

## Roadmap

- [x] Control from anywhere through an end-to-end encrypted relay
- [ ] HTTPS on the LAN (unlocks phone clipboard read, wake lock, offline app)
- [ ] AI assistant: "open Spotify and set volume to 30%"
- [ ] Deck pages and per-app profiles, import/export
- [ ] Screen preview

## License

[MIT](LICENSE)
