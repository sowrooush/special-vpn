import type { ComponentChildren } from 'preact';
import { fa } from './store.ts';

export function Switch(p: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: ComponentChildren }) {
  return (
    <label class="row switch-row">
      <span class="row-text">
        <span class="row-title">{p.label}</span>
        {p.hint && <span class="row-hint">{p.hint}</span>}
      </span>
      <input type="checkbox" role="switch" class="switch" checked={p.checked} onChange={(e) => p.onChange(e.currentTarget.checked)} />
    </label>
  );
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** Number and unit stay in one left-to-right run, so the unit never jumps sides in Persian text. */
export function Bytes({ n, perSecond }: { n: number; perSecond?: boolean }) {
  let i = 0;
  let v = Math.max(0, n);
  while (v >= 1000 && i < UNITS.length - 1) {
    v /= 1000;
    i++;
  }
  return (
    <bdi dir="ltr" class="num">
      {fa(v, i >= 2 && v < 100 ? 1 : 0)} {UNITS[i]}
      {perSecond ? '/s' : ''}
    </bdi>
  );
}

export const ROUTE_NAME = { direct: 'مستقیم', proxy: 'از VPN', block: 'مسدود' } as const;
