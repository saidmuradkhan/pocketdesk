// Full screen + orientation switching.
// Browsers only allow full screen after a user gesture, so "auto" means: on the first tap.
// Orientation lock works on Android (Chrome, Samsung Internet) while in full screen;
// iPhone Safari supports neither, so we fall back to friendly hints there.
import { nativeApp } from './native';
import { $, settings, toast } from './ui';

type FsDoc = Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => Promise<void> };
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };
type Orient = ScreenOrientation & { lock?: (o: 'portrait' | 'landscape') => Promise<void>; unlock?: () => void };

const doc = document as FsDoc;
const root = document.documentElement as FsEl;

const fsSupported = () => !!(root.requestFullscreen || root.webkitRequestFullscreen);
const isFull = () => !!(doc.fullscreenElement || doc.webkitFullscreenElement);
const standalone = () =>
  matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;
const isLandscape = () => matchMedia('(orientation: landscape)').matches;

async function enterFull(): Promise<boolean> {
  if (isFull()) return true;
  try {
    if (root.requestFullscreen) await root.requestFullscreen({ navigationUI: 'hide' });
    else if (root.webkitRequestFullscreen) await root.webkitRequestFullscreen();
    return isFull();
  } catch {
    return false;
  }
}

async function exitFull(): Promise<void> {
  try {
    if (document.exitFullscreen) await document.exitFullscreen();
    else await doc.webkitExitFullscreen?.();
  } catch {
    /* ignore */
  }
}

async function rotate(): Promise<void> {
  const target = isLandscape() ? 'portrait' : 'landscape';
  if (nativeApp) return nativeApp.setOrientation(target);
  const o = screen.orientation as Orient | undefined;
  if (o?.lock) {
    await enterFull(); // lock() requires full screen on Android
    try {
      await o.lock(target);
      return;
    } catch {
      /* fall through to hint */
    }
  }
  toast(
    target === 'landscape'
      ? 'Turn your phone sideways (switch off rotation lock)'
      : 'Turn your phone upright (switch off rotation lock)',
  );
}

function updateButtons(): void {
  const fsBtn = $('fs-btn');
  fsBtn.hidden = !fsSupported() || standalone() || !!nativeApp; // the app is always full screen
  fsBtn.classList.toggle('on', isFull());
  fsBtn.setAttribute('aria-label', isFull() ? 'Exit full screen' : 'Full screen');
}

export function initScreen(): void {
  // Auto full screen: first tap anywhere (pointerup counts as a user gesture on touch screens).
  document.addEventListener(
    'pointerup',
    (e) => {
      if (!settings.autoFs || isFull() || !fsSupported() || standalone() || nativeApp) return;
      if ((e.target as Element).closest('#fs-btn, dialog')) return;
      void enterFull();
    },
    true,
  );

  $('fs-btn').onclick = async () => {
    if (isFull()) {
      // Remember the choice so the next tap doesn't jump straight back in.
      settings.set('autoFs', '0');
      await exitFull();
      toast('Auto full screen turned off — change it in Settings');
    } else if (!(await enterFull())) {
      toast('On iPhone: Share → Add to Home Screen for full screen');
    }
  };
  $('rotate-btn').onclick = () => void rotate();

  document.addEventListener('fullscreenchange', updateButtons);
  document.addEventListener('webkitfullscreenchange', updateButtons);
  updateButtons();
}
