# PocketDesk — spec (v0.1)

**One line:** turn a spare phone into a control deck for your computer — no app store install on the phone.

**User:** anyone with an old phone in a drawer and a Windows/macOS computer.
**Job to be done:** "give me shortcut buttons, a touchpad, live PC stats and an easy way to move text/files between phone and PC."

## Architecture

```
 Phone (any browser, PWA)  ──Wi-Fi/LAN──►  Desktop app (Electron, tray)
  Deck · Touchpad · Stats · Transfer        HTTP + WebSocket server :7420
                                            ├─ robotjs  → mouse / keyboard / media keys
                                            ├─ systeminformation → stats
                                            ├─ Electron clipboard / shell
                                            └─ file store (Downloads/PocketDesk)
```

- Pairing: desktop shows a QR code `http://<lan-ip>:7420/#t=<token>`. The phone stores the token
  (localStorage) and removes it from the address bar. Every API/WebSocket call needs the token.
  "New pairing code" on the desktop revokes all phones.
- The desktop app serves the phone UI itself, so there is nothing to install on the phone.

## MVP (Must)

1. **Deck** — grid of buttons (hotkey, type text, open URL, open app/file, media key), media bar,
   edit mode on the phone (add / edit / reorder / delete / reset), per-OS defaults.
2. **Touchpad** — move, tap = left click, two-finger tap = right click, two-finger scroll,
   left/right buttons (hold for drag), keyboard with special keys row, sensitivity setting.
3. **Stats** — CPU, RAM, GPU, temperature, disk, network, battery, uptime (live, ~1.5 s).
4. **Transfer** — PC clipboard → phone, phone text → PC clipboard, phone files → PC with progress,
   PC files (pick or drag-and-drop on desktop window) → phone download.
5. **Desktop app** — tray icon, QR window, connected phone count, start at login, Windows + macOS
   installers built by GitHub Actions.

## Later
- HTTPS (self-signed) for service worker / clipboard API / wake lock
- AI assistant: natural-language commands ("open Spotify and set volume to 30%")
- Per-app deck profiles, multiple pages, deck import/export
- Screen preview / second display
