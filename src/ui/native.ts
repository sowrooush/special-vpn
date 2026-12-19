import type { Json, Server } from '../core/types.ts';

/** What each platform shell provides to the shared interface. */
export interface Native {
  platform: 'windows' | 'android';
  load(): Promise<string | null>;
  save(json: string): Promise<void>;
  /** Starts the core. Rejects with a short machine-readable code in `message`. */
  start(req: StartRequest): Promise<void>;
  stop(): Promise<void>;
  status(): Promise<Events['status']>;
  /** Off: lets the internet through again at once. On: noted for the running and the next connection. */
  setKillSwitch(on: boolean): Promise<void>;
  /** Android: the system page with "always-on VPN". */
  openVpnSettings?(): Promise<void>;
  /** Results arrive one by one as `ping` events; null means no answer. */
  ping(servers: Server[]): Promise<void>;
  /** Round trip through the running tunnel, or null. */
  check(): Promise<number | null>;
  fetchSub(url: string): Promise<{ body: string; userInfo: string | null; title: string | null }>;
  readClipboard(): Promise<string>;
  writeClipboard(text: string): Promise<void>;
  /** Windows: the clipboard's image as a data URL, for QR codes. */
  clipboardImage?(): Promise<string | null>;
  setAutoStart?(on: boolean): Promise<void>;
  isAdmin?(): Promise<boolean>;
  restartAsAdmin?(): Promise<void>;
  /** Windows: true after a restart as administrator that was meant to connect. */
  wantsConnect?(): Promise<boolean>;
  listApps?(): Promise<AppInfo[]>;
  on<K extends keyof Events>(event: K, cb: (data: Events[K]) => void): void;
}

export interface AppInfo {
  id: string;
  name: string;
  icon: string;
  iranian: boolean;
}

export interface StartRequest {
  server: Server;
  mode: 'proxy' | 'tun';
  stateJson: string;
  /** Android: the finished core config, with a DNS placeholder (`@dns@`) for the platform to fill. */
  config?: Json;
  excludedApps?: string[];
  excludeIranApps?: boolean;
  killSwitch?: boolean;
}

export interface Events {
  status: {
    running: boolean;
    error?: string;
    serverId?: string;
    since?: number;
    /** The kill switch is holding the internet shut. */
    blocked?: boolean;
    /** Android: "block connections without VPN" is on for this app. Absent when unknown. */
    lockdown?: boolean;
  };
  traffic: { proxy: Rate; direct: Rate };
  access: { host: string; route: 'proxy' | 'direct' | 'block' }[];
  ping: { id: string; ms: number | null };
  /** A request from outside the window, such as the tray menu. */
  command: { type: 'toggle' };
}

/** Bytes per second now, and bytes since connecting. */
export interface Rate {
  up: number;
  down: number;
  total: number;
}
