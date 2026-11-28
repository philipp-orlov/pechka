// Bun.write and Bun.file of 64 MB, then 2,000 small files written and read back with node:fs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-io-'));
const big = new Uint8Array(64 << 20).fill(7);
await Bun.write(path.join(dir, 'big'), big);
const back = await Bun.file(path.join(dir, 'big')).arrayBuffer();
if (back.byteLength !== big.length) throw new Error('size');
for (let i = 0; i < 2000; i++) fs.writeFileSync(path.join(dir, `f${i}`), `file ${i}\n`);
let n = 0;
for (let i = 0; i < 2000; i++) n += fs.readFileSync(path.join(dir, `f${i}`), 'utf8').length;
fs.rmSync(dir, { recursive: true });
console.log(n);
