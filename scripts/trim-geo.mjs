// Keeps only the lists the app uses, so the phone does not carry 25 MB of rules.
// usage: node trim-geo.mjs <in-dir> <out-dir>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const KEEP = { 'geosite.dat': ['IR', 'CATEGORY-ADS-ALL'], 'geoip.dat': ['IR'] };
const [, , src, out] = process.argv;
mkdirSync(out, { recursive: true });

function varint(b, i) {
  let r = 0;
  let m = 1;
  let c;
  do {
    c = b[i++];
    r += (c & 127) * m;
    m *= 128;
  } while (c > 127);
  return [r, i];
}

for (const [file, keep] of Object.entries(KEEP)) {
  const b = readFileSync(join(src, file));
  const parts = [];
  const found = [];
  for (let i = 0; i < b.length; ) {
    const start = i;
    let key;
    let len;
    [key, i] = varint(b, i);
    if (key !== 10) throw new Error(`${file}: unexpected field ${key}`);
    [len, i] = varint(b, i);
    const [klen] = varint(b, i + 1);
    const code = b.subarray(i + 2, i + 2 + klen).toString().toUpperCase();
    i += len;
    if (keep.includes(code)) {
      parts.push(b.subarray(start, i));
      found.push(code);
    }
  }
  const missing = keep.filter((k) => !found.includes(k));
  if (missing.length) throw new Error(`${file}: missing ${missing}`);
  const data = Buffer.concat(parts);
  writeFileSync(join(out, file), data);
  console.log(file, (b.length / 1e6).toFixed(1), 'MB ->', (data.length / 1e6).toFixed(2), 'MB', found.join(','));
}
