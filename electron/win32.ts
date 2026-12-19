// The few Windows calls the app needs, without shelling out to PowerShell.
import koffi from 'koffi';

const HKCU = 0x80000001;
const KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const REG_SZ = 1;
const REG_DWORD = 4;

const advapi = koffi.load('advapi32.dll');
const wininet = koffi.load('wininet.dll');
const shell = koffi.load('shell32.dll');
const kernel = koffi.load('kernel32.dll');

const RegGetValueW = advapi.func('long __stdcall RegGetValueW(uintptr_t key, str16 sub, str16 name, uint32_t flags, void *type, void *data, _Inout_ uint32_t *size)');
const RegSetKeyValueW = advapi.func('long __stdcall RegSetKeyValueW(uintptr_t key, str16 sub, str16 name, uint32_t type, void *data, uint32_t size)');
const RegDeleteKeyValueW = advapi.func('long __stdcall RegDeleteKeyValueW(uintptr_t key, str16 sub, str16 name)');
const InternetSetOptionW = wininet.func('bool __stdcall InternetSetOptionW(void *h, uint32_t option, void *buf, uint32_t len)');
const IsUserAnAdmin = shell.func('bool __stdcall IsUserAnAdmin()');
const ShellExecuteW = shell.func('intptr_t __stdcall ShellExecuteW(void *hwnd, str16 op, str16 file, str16 args, str16 dir, int show)');
const AttachConsole = kernel.func('bool __stdcall AttachConsole(uint32_t pid)');
const FreeConsole = kernel.func('bool __stdcall FreeConsole()');
const SetConsoleCtrlHandler = kernel.func('bool __stdcall SetConsoleCtrlHandler(void *handler, bool add)');
const GenerateConsoleCtrlEvent = kernel.func('bool __stdcall GenerateConsoleCtrlEvent(uint32_t event, uint32_t group)');

function read(name: string, type: number): Buffer | null {
  const buf = Buffer.alloc(65536);
  const size = [buf.length];
  // 0x02 and 0x10 restrict the result to REG_SZ and REG_DWORD.
  const rc = RegGetValueW(HKCU, KEY, name, type === REG_SZ ? 0x02 : 0x10, null, buf, size);
  return rc === 0 ? buf.subarray(0, size[0]) : null;
}

function writeString(name: string, value: string | null) {
  if (value === null) {
    RegDeleteKeyValueW(HKCU, KEY, name);
    return;
  }
  const data = Buffer.from(value + '\0', 'utf16le');
  const rc = RegSetKeyValueW(HKCU, KEY, name, REG_SZ, data, data.length);
  if (rc !== 0) throw new Error('registry ' + rc);
}

export interface ProxySettings {
  enable: number;
  server: string | null;
  override: string | null;
}

export function getProxy(): ProxySettings {
  const str = (n: string) => read(n, REG_SZ)?.toString('utf16le').replace(/\0+$/, '') ?? null;
  return { enable: read('ProxyEnable', REG_DWORD)?.readUInt32LE(0) ?? 0, server: str('ProxyServer'), override: str('ProxyOverride') };
}

export function setProxy(p: ProxySettings) {
  writeString('ProxyServer', p.server);
  writeString('ProxyOverride', p.override);
  const enable = Buffer.alloc(4);
  enable.writeUInt32LE(p.enable);
  const rc = RegSetKeyValueW(HKCU, KEY, 'ProxyEnable', REG_DWORD, enable, 4);
  if (rc !== 0) throw new Error('registry ' + rc);
  // SETTINGS_CHANGED, then REFRESH: running browsers pick the change up at once.
  InternetSetOptionW(null, 39, null, 0);
  InternetSetOptionW(null, 37, null, 0);
}

export const isAdmin = (): boolean => IsUserAnAdmin();

/** Shows the UAC prompt. False when the user declines. */
export const runAsAdmin = (exe: string, args: string): boolean => ShellExecuteW(null, 'runas', exe, args, null, 1) > 32;

const ShellExecuteExW = shell.func('bool __stdcall ShellExecuteExW(void *info)');
const WaitForSingleObject = kernel.func('uint32_t __stdcall WaitForSingleObject(uintptr_t h, uint32_t ms)');
const GetExitCodeProcess = kernel.func('bool __stdcall GetExitCodeProcess(uintptr_t h, _Out_ uint32_t *code)');
const CloseHandle = kernel.func('bool __stdcall CloseHandle(uintptr_t h)');

/** Like runAsAdmin, but waits for the program. Its exit code, or null when the user declines. */
export async function runAsAdminAndWait(exe: string, args: string): Promise<number | null> {
  const [verb, file, params] = ['runas', exe, args].map((s) => Buffer.from(s + '\0', 'utf16le'));
  const info = Buffer.alloc(112); // SHELLEXECUTEINFOW
  info.writeUInt32LE(112, 0);
  info.writeUInt32LE(0x40 | 0x100, 4); // NOCLOSEPROCESS, NOASYNC
  info.writeBigUInt64LE(koffi.address(verb) as bigint, 16);
  info.writeBigUInt64LE(koffi.address(file) as bigint, 24);
  info.writeBigUInt64LE(koffi.address(params) as bigint, 32);
  if (!ShellExecuteExW(info)) return null;
  const h = info.readBigUInt64LE(104);
  while (WaitForSingleObject(h, 0) !== 0) await new Promise((r) => setTimeout(r, 100));
  const code = [0];
  GetExitCodeProcess(h, code);
  CloseHandle(h);
  return code[0];
}

/** Children inherit "ignore Ctrl+C", so it must be off whenever a core is started. */
export const allowCtrlC = () => void SetConsoleCtrlHandler(null, false);

/** Sends Ctrl+C to a console child, so the core can remove its adapter, routes and filters itself. */
export function sendCtrlC(pid: number): boolean {
  FreeConsole();
  if (!AttachConsole(pid)) return false;
  SetConsoleCtrlHandler(null, true);
  const ok = GenerateConsoleCtrlEvent(0, 0);
  FreeConsole();
  return ok;
}
