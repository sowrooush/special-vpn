export type Json = any;

export interface Server {
  id: string;
  name: string;
  proto: string;
  address: string;
  port: number;
  /** Short transport label for the list, e.g. "xhttp · reality". */
  transport: string;
  /** Xray outbound object without a tag. */
  outbound: Json;
  /** Original share link, if it came from one. */
  link?: string;
  subId?: string;
  /** plain: no encryption, the core refuses it. insecure: the link asked to skip certificate checks. */
  warning?: 'insecure' | 'plain';
}

export interface Subscription {
  id: string;
  name: string;
  url: string;
  updatedAt?: number;
  error?: string;
  used?: number;
  total?: number;
  expire?: number;
}

export type Mode = 'proxy' | 'tun';

export interface Settings {
  mode: Mode;
  iranDirect: boolean;
  blockAds: boolean;
  autoConnect: boolean;
  autoStart: boolean;
  /** Pick the fastest server before connecting. */
  autoBest: boolean;
  /** Android: packages the user keeps out of the VPN. */
  excludedApps: string[];
  /** Android: keep every installed Iranian app out of the VPN. */
  excludeIranApps: boolean;
  /** No internet outside the VPN once it has been connected, until this is switched off. */
  killSwitch: boolean;
}

export interface State {
  version: 1;
  servers: Server[];
  subs: Subscription[];
  selectedId?: string;
  directDomains: string[];
  proxyDomains: string[];
  settings: Settings;
}

export const defaultState = (): State => ({
  version: 1,
  servers: [],
  subs: [],
  directDomains: [],
  proxyDomains: [],
  settings: {
    mode: 'proxy',
    iranDirect: true,
    blockAds: false,
    autoConnect: false,
    autoStart: false,
    autoBest: false,
    excludedApps: [],
    excludeIranApps: true,
    killSwitch: false,
  },
});

/** For plain JSON data. Old Android WebViews have no structuredClone. */
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
