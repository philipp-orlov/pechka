// The memory soak of large temporary buffers: gzip and zstd outputs of 1 to 30 MB and reads of a 20 MB file, with
// small values kept between them. The buffers are freed at once, so the resident size after the rounds must be near
// the resident size before them: no allocator may keep the freed memory.
// usage: pechka tests/soak/soak_large_buffers.mjs [rounds]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const rounds = Number(process.argv[2] || 6);
const mb = (n) => (n / 1048576).toFixed(1).padStart(7);
const sample = (what) => {
    Bun.gc(true);
    const m = process.memoryUsage();
    console.log(what.padEnd(28), 'rss', mb(m.rss), 'MB  heap', mb(m.heapUsed), 'MB  c++ in use', mb(m.external), 'MB');
    return m;
};
const texts = [1, 3, 7, 12, 20, 30].map((n) => Buffer.from('The quick brown fox jumps over the lazy dog. '.repeat(n * 23000)));
const packed = texts.map((t) => [Bun.gzipSync(t), Bun.zstdCompressSync(t)]);
texts.length = 0;
const file = path.join(os.tmpdir(), `pechka-soak-${process.pid}.bin`);
fs.writeFileSync(file, Buffer.alloc(20 << 20, 66));
const before = sample('before the rounds');
const keep = [];
for (let round = 1; round <= rounds; round++) {
    let n = 0;
    for (let i = 0; i < 40; i++) {
        const [gz, zs] = packed[(i * 5 + round) % packed.length];
        n += Bun.gunzipSync(gz).length + Bun.zstdDecompressSync(zs).length;
        keep.push(Buffer.from('k'.repeat(100 + i)).toString('hex'), new Uint8Array(3000 + i));
    }
    for (let i = 0; i < 6; i++) n += fs.readFileSync(file, i & 1 ? 'utf8' : undefined).length;
    sample(`round ${round} (${(n / 1e6).toFixed(0)} MB made and freed)`);
}
fs.unlinkSync(file);
await new Promise((r) => setTimeout(r, 600));  // idle blocks of the engine's pool give their pages back
const after = sample('after the rounds');
const kept = after.rss - before.rss;
console.log(`kept after the rounds: ${mb(kept).trim()} MB`);
const ok = kept <= 16 << 20;
console.log(ok ? 'PASS' : 'FAIL: more than 16 MB of freed memory is still resident');
process.exit(ok ? 0 : 1);
