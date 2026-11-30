import os from 'node:os';

export interface LanAddress {
  address: string;
  name: string;
}

const VIRTUAL = /vEthernet|VirtualBox|VMware|Hyper-V|WSL|docker|vbox|utun|bridge|tailscale|zerotier|Loopback/i;

function isPrivate(ip: string): boolean {
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

/** IPv4 addresses a phone on the same Wi-Fi could reach, best guess first. */
export function lanAddresses(): LanAddress[] {
  const list: (LanAddress & { score: number })[] = [];
  for (const [name, infos] of Object.entries(os.networkInterfaces())) {
    for (const i of infos ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      let score = 0;
      if (isPrivate(i.address)) score += 10;
      if (i.address.startsWith('192.168.')) score += 3;
      if (/wi-?fi|wlan|wireless|en0/i.test(name)) score += 5;
      if (/ethernet|^en\d|^eth/i.test(name)) score += 2;
      if (VIRTUAL.test(name)) score -= 20;
      if (i.address.startsWith('169.254.')) score -= 30;
      list.push({ address: i.address, name, score });
    }
  }
  return list.sort((a, b) => b.score - a.score).map(({ address, name }) => ({ address, name }));
}
