// The kill switch: filters in the Windows Filtering Platform that let only the core reach the internet.
// They belong to Windows, not to this process, so they hold when the app or the core crashes or is closed.
// They are not stored on disk: restarting Windows always removes them, so nobody can be locked out for good.
import koffi from 'koffi';

const fwp = koffi.load('fwpuclnt.dll');
const FwpmEngineOpen0 = fwp.func('uint32_t __stdcall FwpmEngineOpen0(void *server, uint32_t authn, void *identity, void *session, _Out_ void **engine)');
const FwpmEngineClose0 = fwp.func('uint32_t __stdcall FwpmEngineClose0(void *engine)');
const FwpmTransactionBegin0 = fwp.func('uint32_t __stdcall FwpmTransactionBegin0(void *engine, uint32_t flags)');
const FwpmTransactionCommit0 = fwp.func('uint32_t __stdcall FwpmTransactionCommit0(void *engine)');
const FwpmTransactionAbort0 = fwp.func('uint32_t __stdcall FwpmTransactionAbort0(void *engine)');
const FwpmSubLayerAdd0 = fwp.func('uint32_t __stdcall FwpmSubLayerAdd0(void *engine, void *sublayer, void *sd)');
const FwpmSubLayerDeleteByKey0 = fwp.func('uint32_t __stdcall FwpmSubLayerDeleteByKey0(void *engine, void *key)');
const FwpmSubLayerGetByKey0 = fwp.func('uint32_t __stdcall FwpmSubLayerGetByKey0(void *engine, void *key, _Out_ void **sublayer)');
const FwpmFilterAdd0 = fwp.func('uint32_t __stdcall FwpmFilterAdd0(void *engine, void *filter, void *sd, void *id)');
const FwpmFilterDeleteByKey0 = fwp.func('uint32_t __stdcall FwpmFilterDeleteByKey0(void *engine, void *key)');
const FwpmGetAppIdFromFileName0 = fwp.func('uint32_t __stdcall FwpmGetAppIdFromFileName0(str16 file, _Out_ void **id)');
const FwpmFreeMemory0 = fwp.func('void __stdcall FwpmFreeMemory0(_Inout_ void **p)');

const NOT_FOUND = [0x80320003, 0x80320007]; // filter, sublayer
const BLOCK = 0x1001;
const PERMIT = 0x1002;
const T = { u8: 1, u16: 2, u32: 3, bytes16: 11, blob: 12, v4mask: 0x100, v6mask: 0x101 };
const EQUAL = 0;
const FLAGS_ALL_SET = 6;

function guid(s: string): Buffer {
  const h = Buffer.from(s.replace(/-/g, ''), 'hex');
  return Buffer.concat([h.subarray(0, 4).reverse(), h.subarray(4, 6).reverse(), h.subarray(6, 8).reverse(), h.subarray(8)]);
}

const LAYERS = {
  v4: ['c38d57d1-05a7-4c33-904f-7fbceee60e82', 'e1cd9fe7-f4b5-4273-96c0-592e487b8650'].map(guid), // connect, accept
  v6: ['4a72393b-319f-44bc-84c3-ba54dcb3b6b4', 'a3b42c97-9f04-4672-b87e-cee9c483257f'].map(guid),
};
const FIELD = {
  flags: guid('632ce23b-5167-435c-86d7-e903684aa80c'),
  app: guid('d78e1e87-8644-4ea5-9437-d809ecefc971'),
  local: guid('d9ee00de-c1ef-4617-bfe3-ffd8f5a08957'),
  remote: guid('b235ae9a-1d64-49b8-a44c-5ff3d9095045'),
  remotePort: guid('c35a604d-d22b-4e1a-91b4-68f674ee674b'),
};
const SUBLAYER = guid('6b1f7c52-93d4-4e0e-a5c8-5d0b7e3a9f10');
/** Filter keys are fixed, so any later run can remove what an earlier one left. */
const MAX_FILTERS = 100;
const filterKey = (i: number) => guid('6b1f7c52-93d4-4e0e-a5c8-5d0b7e3aa0' + i.toString(16).padStart(2, '0'));

interface Condition {
  field: Buffer;
  match: number;
  type: number;
  /** A number is stored in place; anything else is pointed at. */
  value: number | Buffer | bigint;
}

const v4 = (s: string) => s.split('.').reduce((n, x) => n * 256 + Number(x), 0);

function net4(cidr: string): Condition {
  const [ip, bits] = cidr.split('/');
  const b = Buffer.alloc(8);
  b.writeUInt32LE(v4(ip), 0);
  b.writeUInt32LE((0xffffffff << (32 - Number(bits))) >>> 0, 4);
  return { field: FIELD.remote, match: EQUAL, type: T.v4mask, value: b };
}

function net6(prefix: number[], bits: number): Condition {
  const b = Buffer.alloc(20);
  Buffer.from(prefix).copy(b);
  b[16] = bits;
  return { field: FIELD.remote, match: EQUAL, type: T.v6mask, value: b };
}

const LAN = {
  v4: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '224.0.0.0/4', '255.255.255.255/32'].map(net4),
  v6: [net6([0xfe, 0x80], 10), net6([0xfc], 7), net6([0xff], 8)],
};
// The tunnel's own addresses (see buildConfig). Traffic that leaves from them goes into the core, never out directly.
const TUN_LOCAL = {
  v4: { field: FIELD.local, match: EQUAL, type: T.u32, value: v4('10.77.0.1') },
  v6: { field: FIELD.local, match: EQUAL, type: T.bytes16, value: Buffer.from('fd770000000000000000000000000001', 'hex') },
};

const ok = (what: string, rc: number) => {
  if (rc !== 0) throw new Error(`block-failed: ${what} 0x${rc.toString(16)}`);
};

function withEngine<R>(work: (engine: unknown) => R): R {
  const out = [null];
  ok('open', FwpmEngineOpen0(null, 10, null, null, out));
  try {
    return work(out[0]);
  } finally {
    FwpmEngineClose0(out[0]);
  }
}

function inTransaction(work: (engine: unknown) => void) {
  withEngine((engine) => {
    ok('begin', FwpmTransactionBegin0(engine, 0));
    try {
      work(engine);
      ok('commit', FwpmTransactionCommit0(engine));
    } catch (e) {
      FwpmTransactionAbort0(engine);
      throw e;
    }
  });
}

function clear(engine: unknown) {
  for (let i = 0; i < MAX_FILTERS; i++) {
    const rc = FwpmFilterDeleteByKey0(engine, filterKey(i));
    if (rc !== 0 && !NOT_FOUND.includes(rc)) ok('delete filter', rc);
  }
  const rc = FwpmSubLayerDeleteByKey0(engine, SUBLAYER);
  if (rc !== 0 && !NOT_FOUND.includes(rc)) ok('delete sublayer', rc);
}

/** Needs administrator rights. Replaces its own earlier filters in one step, without a gap. */
export function blockOn(corePath: string) {
  const appId = [null];
  ok('app id', FwpmGetAppIdFromFileName0(corePath, appId));
  // Everything the structures point at must stay alive until the call returns.
  const keep: Buffer[] = [];
  const at = (b: Buffer) => (keep.push(b), koffi.address(b) as bigint);
  const name = at(Buffer.from('Special VPN kill switch\0', 'utf16le'));

  try {
    inTransaction((engine) => {
      clear(engine);

      // FWPM_SUBLAYER0
      const sub = Buffer.alloc(72);
      SUBLAYER.copy(sub, 0);
      sub.writeBigUInt64LE(name, 16);
      sub.writeUInt16LE(0xffff, 64);
      ok('sublayer', FwpmSubLayerAdd0(engine, sub, null));

      let n = 0;
      const add = (layer: Buffer, weight: number, action: number, conditions: Condition[]) => {
        // FWPM_FILTER_CONDITION0[]
        const list = Buffer.alloc(Math.max(1, conditions.length) * 40);
        conditions.forEach((c, i) => {
          c.field.copy(list, i * 40);
          list.writeUInt32LE(c.match, i * 40 + 16);
          list.writeUInt32LE(c.type, i * 40 + 24);
          if (typeof c.value === 'number') list.writeUInt32LE(c.value, i * 40 + 32);
          else list.writeBigUInt64LE(typeof c.value === 'bigint' ? c.value : at(c.value), i * 40 + 32);
        });
        // FWPM_FILTER0
        const f = Buffer.alloc(200);
        filterKey(n).copy(f, 0);
        f.writeBigUInt64LE(name, 16);
        layer.copy(f, 64);
        SUBLAYER.copy(f, 80);
        f.writeUInt32LE(T.u8, 96);
        f.writeUInt8(weight, 104);
        f.writeUInt32LE(conditions.length, 112);
        if (conditions.length) f.writeBigUInt64LE(at(list), 120);
        f.writeUInt32LE(action, 128);
        ok(`filter ${n}`, FwpmFilterAdd0(engine, f, null, null));
        n++;
      };

      const loopback: Condition = { field: FIELD.flags, match: FLAGS_ALL_SET, type: T.u32, value: 1 };
      const core: Condition = { field: FIELD.app, match: EQUAL, type: T.blob, value: koffi.address(appId[0]) as bigint };
      const dns: Condition = { field: FIELD.remotePort, match: EQUAL, type: T.u16, value: 53 };
      for (const family of ['v4', 'v6'] as const) {
        for (const layer of LAYERS[family]) {
          add(layer, 15, PERMIT, [loopback]);
          add(layer, 15, PERMIT, [core]);
          add(layer, 15, PERMIT, [TUN_LOCAL[family]]);
          // A home router answers DNS by asking the provider, so lookups may not use the "local network" exception.
          add(layer, 14, BLOCK, [dns]);
          for (const net of LAN[family]) add(layer, 13, PERMIT, [net]);
          add(layer, 0, BLOCK, []);
        }
      }
    });
  } finally {
    FwpmFreeMemory0(appId);
  }
}

/** Needs administrator rights. */
export const blockOff = () => inTransaction(clear);

/** Whether the filters are in place, or null when Windows does not let this user look. */
export function isBlocking(): boolean | null {
  try {
    return withEngine((engine) => {
      const out = [null];
      const rc = FwpmSubLayerGetByKey0(engine, SUBLAYER, out);
      if (rc === 0) FwpmFreeMemory0(out);
      return rc === 0 ? true : NOT_FOUND.includes(rc) ? false : null;
    });
  } catch {
    return null;
  }
}
