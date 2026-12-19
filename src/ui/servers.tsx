import { Camera, Check, ClipboardPaste, Copy, Ellipsis, Gauge, Image as ImageIcon, Plus, QrCode, RefreshCw, Trash2, X } from 'lucide-preact';
import jsQR from 'jsqr';
import { useEffect, useRef, useState } from 'preact/hooks';
import qrcode from 'qrcode-generator';
import type { Server, Subscription } from '../core/types.ts';
import { Bytes } from './parts.tsx';
import { native } from './platform.ts';
import {
  activeId, addText, choose, fa, pingAll, pings, refreshing, refreshSub, removeServer, removeSub, say, selected, state, usable,
} from './store.ts';

// ---- QR -------------------------------------------------------------------------

function readQr(source: CanvasImageSource, w: number, h: number): string | null {
  const scale = Math.min(1, 1400 / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale);
  c.height = Math.round(h * scale);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(source, 0, 0, c.width, c.height);
  return jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height)?.data || null;
}

async function readQrUrl(url: string): Promise<string | null> {
  const img = new Image();
  img.src = url;
  await img.decode();
  return readQr(img, img.naturalWidth, img.naturalHeight);
}

function Scanner({ onText, onClose }: { onText: (t: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setInterval>;
    let gone = false;
    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } })
      .then(async (s) => {
        stream = s;
        if (gone) return s.getTracks().forEach((t) => t.stop());
        const v = video.current!;
        v.srcObject = s;
        await v.play();
        timer = setInterval(() => {
          const t = v.videoWidth ? readQr(v, v.videoWidth, v.videoHeight) : null;
          if (t) {
            clearInterval(timer);
            onText(t);
          }
        }, 250);
      })
      .catch(() => setError('دوربین باز نشد. در تنظیمات گوشی اجازه‌ی دوربین را به برنامه بدهید.'));
    return () => {
      gone = true;
      clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  return (
    <div class="scanner">
      {error ? <p class="error">{error}</p> : <video ref={video} playsInline muted />}
      <button class="btn" onClick={onClose}>بستن دوربین</button>
    </div>
  );
}

function QrDialog({ server, onClose }: { server: Server; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const qr = qrcode(0, 'L');
  qr.addData(unescape(encodeURIComponent(server.link!)), 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  return (
    <dialog ref={ref} class="dialog" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()} aria-labelledby="qr-title">
      <div class="dialog-body">
        <h2 id="qr-title">{server.name}</h2>
        <svg class="qr" viewBox={`-3 -3 ${n + 6} ${n + 6}`} role="img" aria-label="کد QR کانفیگ"><path d={d} /></svg>
        <p class="row-hint">با دوربین برنامه روی گوشی دیگر اسکنش کنید.</p>
        <button class="btn" onClick={() => ref.current?.close()}>بستن</button>
      </div>
    </dialog>
  );
}

// ---- adding ------------------------------------------------------------------------

function AddPanel({ onDone, closable }: { onDone: () => void; closable: boolean }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [scan, setScan] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  async function add(t: string) {
    setBusy(true);
    const ok = await addText(t);
    setBusy(false);
    if (ok) {
      setText('');
      onDone();
    }
  }
  async function paste() {
    const t = await native.readClipboard().catch(() => '');
    if (t.trim()) return add(t);
    const img = await native.clipboardImage?.().catch(() => null);
    const qr = img && (await readQrUrl(img).catch(() => null));
    if (qr) return add(qr);
    say(img ? 'در تصویر کلیپ‌بورد کد QR پیدا نشد.' : 'کلیپ‌بورد خالی است. اول کانفیگ یا لینک ساب را کپی کنید.', true);
  }
  async function pick(f?: File) {
    if (!f) return;
    const url = URL.createObjectURL(f);
    const qr = await readQrUrl(url).catch(() => null);
    URL.revokeObjectURL(url);
    if (qr) add(qr);
    else say('در این تصویر کد QR پیدا نشد.', true);
  }

  return (
    <div class="add">
      <label class="add-label" for="add-text">لینک ساب یا کانفیگ</label>
      <textarea
        id="add-text" dir="ltr" rows={3} value={text} spellcheck={false}
        placeholder="https://…   vless://…   vmess://…"
        onInput={(e) => setText(e.currentTarget.value)}
      />
      {scan && <Scanner onText={(t) => { setScan(false); add(t); }} onClose={() => setScan(false)} />}
      <div class="actions">
        {text.trim() ? (
          <button class="btn btn-main" disabled={busy} onClick={() => add(text)}>{busy ? 'در حال افزودن…' : 'افزودن'}</button>
        ) : (
          <button class="btn btn-main" disabled={busy} onClick={paste}>
            <ClipboardPaste size={18} aria-hidden="true" />{busy ? 'در حال افزودن…' : 'چسباندن از کلیپ‌بورد'}
          </button>
        )}
        {native.platform === 'android' && !scan && (
          <button class="btn" onClick={() => setScan(true)}><Camera size={18} aria-hidden="true" />اسکن QR</button>
        )}
        <button class="btn" onClick={() => file.current?.click()}><ImageIcon size={18} aria-hidden="true" />QR از تصویر</button>
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { pick(e.currentTarget.files?.[0]); e.currentTarget.value = ''; }} />
        {closable && <button class="btn btn-quiet" onClick={onDone}>بستن</button>}
      </div>
    </div>
  );
}

// ---- the list -------------------------------------------------------------------------

function Ping({ id }: { id: string }) {
  const p = pings.value[id];
  if (p === undefined) return null;
  if (p === 'wait') return <span class="ping" data-wait aria-label="در حال اندازه‌گیری" />;
  if (p === null) return <span class="ping" data-level="dead">بی‌پاسخ</span>;
  return <span class="ping num" data-level={p < 250 ? 'good' : p < 600 ? 'fair' : 'slow'}>{fa(p)}</span>;
}

function Row({ server, onQr }: { server: Server; onQr: (s: Server) => void }) {
  const [open, setOpen] = useState(false);
  const picked = selected.value?.id === server.id;
  const copy = () => native.writeClipboard(server.link!).then(() => say('لینک کپی شد.'), () => say('کپی نشد.', true));
  return (
    <li class="server" data-picked={picked || undefined} data-plain={!usable(server) || undefined}>
      <div class="server-line">
        <button class="server-main" aria-pressed={picked} onClick={() => choose(server)}>
          <span class="mark" aria-hidden="true">{picked && <Check size={16} strokeWidth={2.5} />}</span>
          <span class="row-text">
            <span class="row-title">{server.name}{activeId.value === server.id && <span class="live">وصل</span>}</span>
            <span class="row-hint">
              {server.warning === 'plain' ? 'بدون رمزنگاری؛ قابل استفاده نیست' : <bdi dir="ltr">{[server.proto, server.transport].filter(Boolean).join(' · ')}</bdi>}
            </span>
            {server.warning === 'insecure' && <span class="row-hint warn">این کانفیگ بررسی گواهی را خاموش خواسته؛ اگر گواهی سرور معتبر نباشد وصل نمی‌شود.</span>}
          </span>
          <Ping id={server.id} />
        </button>
        <button class="icon-btn" aria-expanded={open} aria-label={`گزینه‌های ${server.name}`} onClick={() => setOpen(!open)}><Ellipsis size={20} /></button>
      </div>
      {open && (
        <div class="actions server-actions">
          {usable(server) && <button class="btn" onClick={() => pingAll([server])}><Gauge size={18} aria-hidden="true" />پینگ</button>}
          {server.link && <button class="btn" onClick={copy}><Copy size={18} aria-hidden="true" />کپی لینک</button>}
          {server.link && <button class="btn" onClick={() => onQr(server)}><QrCode size={18} aria-hidden="true" />نمایش QR</button>}
          {!server.subId && <button class="btn btn-bad" onClick={() => removeServer(server.id)}><Trash2 size={18} aria-hidden="true" />حذف</button>}
        </div>
      )}
    </li>
  );
}

function SubHead({ sub }: { sub: Subscription }) {
  const [sure, setSure] = useState(false);
  const busy = refreshing.value.includes(sub.id);
  const days = sub.expire ? Math.ceil((sub.expire * 1000 - Date.now()) / 864e5) : null;
  return (
    <header class="group-head">
      <div class="row-text">
        <h2>{sub.name}</h2>
        {(sub.used != null || days != null) && (
          <p class="row-hint">
            {sub.used != null && <><Bytes n={sub.used} />{sub.total ? <> از <Bytes n={sub.total} /></> : ' مصرف'}</>}
            {sub.used != null && days != null && '، '}
            {days != null && (days > 0 ? `${fa(days)} روز مانده` : 'منقضی شده')}
          </p>
        )}
        {sub.error && <p class="row-hint error">به‌روز نشد: {sub.error}</p>}
      </div>
      {sure ? (
        <>
          <button class="btn btn-bad" onClick={() => removeSub(sub.id)}>حذف ساب و سرورهایش</button>
          <button class="icon-btn" aria-label="انصراف" onClick={() => setSure(false)}><X size={20} /></button>
        </>
      ) : (
        <>
          <button class="icon-btn" data-spin={busy || undefined} disabled={busy} aria-label={`به‌روزرسانی ${sub.name}`} title="به‌روزرسانی" onClick={() => refreshSub(sub).then((ok) => ok && say('ساب به‌روز شد.'))}><RefreshCw size={19} /></button>
          <button class="icon-btn" aria-label={`حذف ${sub.name}`} title="حذف" onClick={() => setSure(true)}><Trash2 size={19} /></button>
        </>
      )}
    </header>
  );
}

export function Servers() {
  const [adding, setAdding] = useState(false);
  const [qr, setQr] = useState<Server | null>(null);
  const { servers, subs } = state.value;
  const empty = !servers.length && !subs.length;
  const own = servers.filter((s) => !s.subId);
  const measuring = Object.values(pings.value).includes('wait');
  const rows = (list: Server[]) => <ul class="list">{list.map((s) => <Row key={s.id} server={s} onQr={setQr} />)}</ul>;
  return (
    <section class="page">
      <header class="page-head">
        <h1>سرورها</h1>
        {!empty && (
          <div class="actions">
            <button class="btn" disabled={measuring} onClick={() => pingAll()}><Gauge size={18} aria-hidden="true" />{measuring ? 'در حال اندازه‌گیری…' : 'پینگ همه'}</button>
            {!adding && <button class="btn btn-main" onClick={() => setAdding(true)}><Plus size={18} aria-hidden="true" />افزودن</button>}
          </div>
        )}
      </header>
      {empty && <p class="lead">لینک ساب پنل یا هر کانفیگی را که دارید کپی کنید و اینجا بچسبانید. ساب‌ها هر چند ساعت خودکار به‌روز می‌شوند.</p>}
      {(empty || adding) && <AddPanel closable={!empty} onDone={() => setAdding(false)} />}
      {subs.map((sub) => (
        <section class="group" key={sub.id}>
          <SubHead sub={sub} />
          {rows(servers.filter((s) => s.subId === sub.id))}
        </section>
      ))}
      {!!own.length && (
        <section class="group">
          {!!subs.length && <header class="group-head"><h2>کانفیگ‌های تکی</h2></header>}
          {rows(own)}
        </section>
      )}
      {qr && <QrDialog server={qr} onClose={() => setQr(null)} />}
    </section>
  );
}
