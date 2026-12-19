import { type ChildProcess, spawn } from 'node:child_process';
import { Resolver } from 'node:dns';
import { EventEmitter } from 'node:events';
import { Agent, request } from 'node:http';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { buildConfig, buildProbeConfig, accessReader, TEST_URL, type Access } from '../src/core/config.ts';
import type { Json, Mode, Server, State } from '../src/core/types.ts';
import { allowCtrlC, sendCtrlC } from './win32.ts';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Ports are taken together, so one call never returns the same port twice. */
async function freePorts(n: number, preferred?: number): Promise<number[]> {
  const servers = [];
  const ports: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = createServer();
    const listen = (port: number) =>
      new Promise<boolean>((ok) => {
        s.once('error', () => ok(false));
        s.listen(port, '127.0.0.1', () => ok(true));
      });
    if (!(i === 0 && preferred && (await listen(preferred)))) {
      s.removeAllListeners('error');
      if (!(await listen(0))) throw new Error('no-port');
    }
    servers.push(s);
    ports.push((s.address() as { port: number }).port);
  }
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  return ports;
}

/** The real network's DNS servers. Windows' own resolver would send the core's lookups back into the tunnel. */
function networkDns(): string[] {
  const found = new Resolver().getServers().filter((a) => /^[\d.]+$/.test(a) && !a.startsWith('10.77.0.') && !a.startsWith('127.'));
  return [...new Set([...found.slice(0, 2), '8.8.8.8'])];
}

/** Time of a small request in ms, or null. With `proxyPort` it goes through that local port. */
export function timeRequest(proxyPort: number | null, timeout: number, agent?: Agent): Promise<number | null> {
  return new Promise((done) => {
    const t = performance.now();
    const u = new URL(TEST_URL);
    const r = request(
      proxyPort
        ? { host: '127.0.0.1', port: proxyPort, path: TEST_URL, headers: { Host: u.host }, agent, timeout }
        : { host: u.host, path: u.pathname, agent, timeout },
      (res) => {
        res.resume();
        res.on('end', () => done(res.statusCode === 204 ? Math.round(performance.now() - t) : null));
        res.on('error', () => done(null));
      },
    );
    r.on('timeout', () => r.destroy());
    r.on('error', () => done(null));
    r.end();
  });
}

export class Core extends EventEmitter {
  private child?: ChildProcess;
  private timer?: NodeJS.Timeout;
  private accessed: Access[] = [];
  port = 0;
  mode: Mode = 'proxy';
  serverId?: string;
  since?: number;

  constructor(private readonly dir: string) {
    super();
  }

  get running() {
    return !!this.since;
  }

  /** The config goes in over stdin, so server secrets are never written to disk in clear text. */
  private launch(config: Json): ChildProcess {
    allowCtrlC();
    const child = spawn(`${this.dir}\\xray.exe`, ['run', '-c', 'stdin:'], {
      cwd: this.dir,
      windowsHide: true,
      env: { ...process.env, XRAY_LOCATION_ASSET: this.dir },
    });
    child.stdin!.on('error', () => {});
    child.stdin!.end(JSON.stringify(config));
    return child;
  }

  async start(server: Server, state: State, mode: Mode) {
    await this.stop();
    const [port, metricsPort] = await freePorts(2, 20808);
    const child = this.launch(buildConfig(server, state, { platform: 'windows', mode, port, metricsPort, directDns: mode === 'tun' ? networkDns() : undefined }));
    this.child = child;
    this.port = port;
    this.mode = mode;

    const tail: string[] = [];
    const read = accessReader();
    await new Promise<void>((ok, fail) => {
      const t = setTimeout(() => {
        child.kill();
        fail(new Error('core-timeout'));
      }, 20000);
      const onLine = (line: string) => {
        const a = read(line);
        if (a) {
          if (process.env.SVPN_DEBUG) console.error(line);
          this.accessed.push(a);
          return;
        }
        if (process.env.SVPN_DEBUG) console.error(line);
        tail.push(line);
        if (tail.length > 30) tail.shift();
        if (/core: Xray .* started/.test(line)) {
          clearTimeout(t);
          ok();
        }
      };
      createInterface(child.stdout!).on('line', onLine);
      createInterface(child.stderr!).on('line', onLine);
      child.once('error', () => {
        clearTimeout(t);
        fail(new Error('core-missing'));
      });
      child.once('exit', () => {
        clearTimeout(t);
        const why = tail.filter((l) => /Failed|Error/i.test(l)).pop() ?? '';
        console.error('core exited:', why);
        if (this.child === child) {
          const wasRunning = this.running;
          this.reset();
          if (wasRunning) this.emit('lost');
        }
        fail(new Error('core-failed'));
      });
    });
    this.serverId = server.id;
    this.since = Date.now();
    this.poll(metricsPort);
  }

  private reset() {
    clearInterval(this.timer);
    this.child = undefined;
    this.since = undefined;
    this.serverId = undefined;
    this.accessed = [];
  }

  private poll(metricsPort: number) {
    type Counter = { uplink: number; downlink: number };
    let last: Record<string, Counter> | undefined;
    let at = performance.now();
    this.timer = setInterval(async () => {
      if (this.accessed.length) this.emit('access', this.accessed.splice(0).slice(-60));
      try {
        const res = await fetch(`http://127.0.0.1:${metricsPort}/debug/vars`, { signal: AbortSignal.timeout(900) });
        const now: Record<string, Counter> = ((await res.json()) as Json).stats?.outbound ?? {};
        const t = performance.now();
        const sec = (t - at) / 1000;
        const rate = (tag: string) => {
          const n = now[tag] ?? { uplink: 0, downlink: 0 };
          const l = last?.[tag] ?? n;
          return { up: (n.uplink - l.uplink) / sec, down: (n.downlink - l.downlink) / sec, total: n.uplink + n.downlink };
        };
        if (this.running) this.emit('traffic', { proxy: rate('proxy'), direct: rate('direct') });
        last = now;
        at = t;
      } catch {
        // A missed sample only skips one second of the speed display.
      }
    }, 1000);
  }

  async stop() {
    const child = this.child;
    if (!child) return;
    const graceful = this.mode === 'tun';
    this.reset();
    if (child.exitCode !== null) return;
    const exited = new Promise<void>((r) => child.once('exit', () => r()));
    if (graceful && child.pid && sendCtrlC(child.pid)) await Promise.race([exited, sleep(4000)]);
    if (child.exitCode === null) child.kill();
    await Promise.race([exited, sleep(2000)]);
  }

  /** For app exit, where nothing can be awaited. */
  killNow() {
    this.child?.kill();
    this.reset();
  }

  async check() {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const port = this.mode === 'proxy' ? this.port : null;
    const first = await timeRequest(port, 12000, agent);
    const second = first === null ? null : await timeRequest(port, 6000, agent);
    agent.destroy();
    return second ?? first;
  }

  /** Measures many servers with one helper core. A config the core rejects is isolated by halving the group. */
  async ping(servers: Server[], report: (id: string, ms: number | null) => void): Promise<void> {
    if (servers.length > 40) {
      for (let i = 0; i < servers.length; i += 40) await this.ping(servers.slice(i, i + 40), report);
      return;
    }
    if (!servers.length) return;
    const ports = await freePorts(servers.length);
    const child = this.launch(buildProbeConfig(servers, ports));
    let dead = false;
    child.once('exit', () => (dead = true));
    child.once('error', () => (dead = true));
    child.stdout!.resume();
    child.stderr!.resume();
    try {
      for (let i = 0; i < 60 && !dead && !(await this.isOpen(ports[ports.length - 1])); i++) await sleep(100);
      if (dead) {
        if (servers.length === 1) report(servers[0].id, null);
        else {
          const mid = servers.length >> 1;
          await this.ping(servers.slice(0, mid), report);
          await this.ping(servers.slice(mid), report);
        }
        return;
      }
      await Promise.all(
        servers.map(async (s, i) => {
          const agent = new Agent({ keepAlive: true, maxSockets: 1 });
          const first = await timeRequest(ports[i], 9000, agent);
          // The first request pays for the handshake; the second is the delay one feels.
          const second = first === null ? null : await timeRequest(ports[i], 6000, agent);
          agent.destroy();
          report(s.id, second ?? first);
        }),
      );
    } finally {
      child.kill();
    }
  }

  private isOpen(port: number): Promise<boolean> {
    return new Promise((ok) => {
      const r = request({ host: '127.0.0.1', port, path: '/', timeout: 400 });
      r.on('socket', (s) => s.on('connect', () => { ok(true); r.destroy(); }));
      r.on('error', () => ok(false));
      r.on('timeout', () => { ok(false); r.destroy(); });
    });
  }
}
