import { accessReader } from '../core/config.ts';
import { parseText } from '../core/links.ts';
import type { Events, Native } from './native.ts';

type Listeners = { [K in keyof Events]?: ((d: Events[K]) => void)[] };

declare global {
  interface Window {
    shell?: { call(name: string, ...args: unknown[]): Promise<any>; on(cb: (e: string, d: unknown) => void): void };
    /** Android bridge: requests carry an id and are answered through `__reply`. */
    android?: { call(id: number, name: string, args: string): void };
    __reply?: (id: number, ok: unknown, error?: string) => void;
    __event?: (event: string, data: unknown) => void;
    __back?: () => boolean;
  }
}

const listeners: Listeners = {};
const emit = (event: string, data: unknown) => (listeners as any)[event]?.forEach((cb: any) => cb(data));
const on: Native['on'] = (event, cb) => void ((listeners[event] as any) ??= []).push(cb);

function fromCall(platform: 'windows' | 'android', call: (name: string, ...a: unknown[]) => Promise<any>): Native {
  const names = ['load', 'save', 'start', 'stop', 'status', 'ping', 'check', 'fetchSub', 'readClipboard', 'writeClipboard', 'setKillSwitch'];
  if (platform === 'windows') names.push('clipboardImage', 'setAutoStart', 'isAdmin', 'restartAsAdmin', 'wantsConnect');
  else names.push('listApps', 'openVpnSettings');
  const n: any = { platform, on };
  for (const name of names) n[name] = (...a: unknown[]) => call(name, ...a);
  return n;
}

function android(): Native {
  let next = 1;
  const waiting = new Map<number, [(v: any) => void, (e: Error) => void]>();
  window.__reply = (id, ok, error) => {
    const w = waiting.get(id);
    waiting.delete(id);
    if (error) w?.[1](new Error(error));
    else w?.[0](ok);
  };
  const read = accessReader();
  window.__event = (event, data) => {
    if (event !== 'log') return emit(event, data);
    const seen = (data as string[]).map(read).filter((a) => a !== null);
    if (seen.length) emit('access', seen);
  };
  return fromCall('android', (name, ...args) =>
    new Promise((ok, fail) => {
      const id = next++;
      waiting.set(id, [ok, fail]);
      window.android!.call(id, name, JSON.stringify(args));
    }),
  );
}

/** A stand-in with sample data, for working on the interface in a plain browser. */
function demo(): Native {
  const params = new URLSearchParams(location.search);
  const id = '11111111-2222-3333-4444-555555555555';
  const sample = parseText(
    [
      `vless://${id}@de1.example.com:443?type=xhttp&security=reality&pbk=x&sni=a.com#آلمان ۱`,
      `vless://${id}@nl.example.com:443?type=ws&security=tls#هلند · گیم`,
      `trojan://pw@fi.example.com:443#فنلاند`,
      `hy2://pw@tr.example.com:443#ترکیه پشتیبان`,
      `vless://${id}@old.example.com:80?type=ws#سرور قدیمی`,
    ].join('\n'),
  ).servers.map((s, i) => (i < 4 ? { ...s, subId: 'demo' } : s));
  const state = {
    version: 1,
    servers: sample,
    subs: [{ id: 'demo', name: 'سرورهای مشترک', url: 'https://panel.example.com/sub/x', updatedAt: Date.now() - 36e5, used: 18.4e9, total: 60e9, expire: Date.now() / 1000 + 86400 * 12 }],
    selectedId: sample[0].id,
    directDomains: ['example.org'],
    proxyDomains: ['foo.ir'],
  };
  let running = false;
  let blocked = params.has('blocked');
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  setInterval(() => {
    if (!running) return;
    const r = (k: number) => ({ up: k * 1e5 * Math.random(), down: k * 2e6 * Math.random(), total: k * 4e8 });
    emit('traffic', { proxy: r(1), direct: r(0.4) });
    const hosts = [['www.google.com', 'proxy'], ['digikala.com', 'direct'], ['api.telegram.org', 'proxy'], ['aparat.com', 'direct'], ['github.com', 'proxy'], ['static.cdn.asset.ir', 'direct'], ['ads.example.net', 'block']];
    const [host, route] = hosts[Math.floor(Math.random() * hosts.length)];
    emit('access', [{ host, route }]);
  }, 1000);
  return {
    platform: params.get('as') === 'android' ? 'android' : 'windows',
    on,
    load: async () => (params.has('empty') ? null : JSON.stringify(state)),
    save: async () => {},
    async start(req) {
      await wait(1300);
      if (params.has('fail')) throw new Error('core-failed');
      running = true;
      emit('status', { running, serverId: req.server.id, since: Date.now() });
    },
    async stop() {
      running = false;
      blocked = JSON.parse(localStorage.kill ?? 'false');
      emit('status', { running, blocked });
    },
    status: async () => ({ running, blocked }),
    async setKillSwitch(on) {
      localStorage.kill = on;
      if (!on) blocked = false;
      emit('status', { running, blocked, serverId: running ? sample[0].id : undefined, since: Date.now() });
    },
    openVpnSettings: async () => {},
    async ping(servers) {
      await Promise.all(servers.map(async (s, i) => {
        await wait(400 + i * 300);
        emit('ping', { id: s.id, ms: i === 2 ? null : 60 + i * 130 });
      }));
    },
    check: async () => (await wait(500), 92),
    fetchSub: async () => { await wait(600); throw new Error('http-404'); },
    readClipboard: async () => '',
    writeClipboard: async () => {},
    clipboardImage: async () => null,
    setAutoStart: async () => {},
    isAdmin: async () => false,
    restartAsAdmin: async () => { throw new Error('admin-declined'); },
    wantsConnect: async () => false,
    listApps: async () => [
      { id: 'ir.divar', name: 'دیوار', icon: '', iranian: true },
      { id: 'com.android.chrome', name: 'Chrome', icon: '', iranian: false },
    ],
  };
}

export const native: Native = window.shell
  ? (window.shell.on(emit), fromCall('windows', window.shell.call))
  : window.android
    ? android()
    : demo();
