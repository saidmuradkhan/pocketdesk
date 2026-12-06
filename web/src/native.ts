// When the page runs inside the PocketDesk Android app, the app adds `window.PocketDeskApp`.
// It does natively what a browser tab can't do reliably over plain HTTP: vibrate, lock the
// orientation without full screen, keep the screen on, save downloaded files.
export interface NativeApp {
  version(): string;
  vibrate(ms: number): void;
  setOrientation(mode: 'portrait' | 'landscape' | 'auto'): void;
  forget(): void;
  saveFile(name: string, base64: string): boolean;
  openExternal(url: string): void;
  // Reminders (app 0.6+). Results of async calls arrive as 'pd-voice' / 'pd-mail' window events.
  listen?(lang: string): void;
  reminders?(): string;
  saveReminder?(json: string): string; // '' or an error message
  deleteReminder?(id: string): void;
  mailSettings?(): string;
  setMailSettings?(json: string): string;
  testMail?(): void;
  alarmStatus?(): string;
  fixAlarm?(what: string): void;
  // Bluetooth (app 0.7+): see conn.ts.
  useBluetooth?(on: boolean): void;
  hasBluetooth?(): boolean;
  btSend?(payload: string): void;
  btState?(): string;
}

export const nativeApp: NativeApp | null = (window as Window & { PocketDeskApp?: NativeApp }).PocketDeskApp ?? null;

export const APK_URL = 'https://github.com/saidmuradkhan/pocketdesk/releases/latest';

/** An Android phone using a browser tab, so offering the app makes sense. */
export const androidBrowser = !nativeApp && /Android/i.test(navigator.userAgent);

/** Save a Blob through the app (base64 over the bridge). Returns false when not in the app. */
export async function nativeSave(name: string, blob: Blob): Promise<boolean> {
  if (!nativeApp) return false;
  const data = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
  return nativeApp.saveFile(name, data);
}
