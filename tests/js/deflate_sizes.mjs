// Data of many sizes and kinds packed at every level, and read back: at once, and in parts that go by what was before them.
import zlib from 'node:zlib';
let seed = 11;
const rnd = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
const fill = (n, f) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = f(i); return b; };
const kinds = {
    numbers: (n) => fill(n, (i) => i % 4 ? 0 : i >> 2),
    letters: (n) => fill(n, () => 97 + rnd(4)),
    bytes: (n) => fill(n, () => rnd(65536) >> 4),
    one: (n) => Buffer.alloc(n, 'x'),
    // Runs of about 128 and 258 bytes, and long ones, with something between them.
    runs: (n) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i += [124, 126, 128, 130, 256, 259, 3000][rnd(7)] + rnd(4)) for (let k = rnd(12); k >= 0 && i + k < n; k--) b[i + k] = rnd(3); return b; },
    records: (n) => { let s = ''; for (let i = 0; s.length < n; i++) s += `{"id":${i},"name":"user ${rnd(500)}","ok":${i % 3 === 0}},`; return Buffer.from(s.slice(0, n)); },
    copies: (n) => { const b = kinds.bytes(n); for (let i = 40; i + 60 < n; i += 60) b.copyWithin(i, rnd(i - 8), rnd(i - 8) + 5 + rnd(50)); return b; },
};
const stream = (data, level) => new Promise((ok, no) => {
    const s = zlib.createDeflateRaw({ level }), got = [];
    s.on('data', (c) => got.push(c)).on('error', no).on('end', () => ok(Buffer.concat(got)));
    const next = (at) => { if (at >= data.length) return s.end(); const to = at + 1 + rnd(data.length); s.write(data.subarray(at, to)); s.flush(() => next(to)); };
    next(0);
});
const sizes = [...Array(40).keys()].map((i) => i + 1).concat([63, 64, 65, 127, 128, 255, 256, 257, 511, 1023, 1024, 4095, 4097, 16383, 16385, 32767, 32769, 65535, 65536, 65537, 131071, 131073, 262147, 2097153]);
let count = 0, large = 0;
for (const [name, make] of Object.entries(kinds))
    for (const n of sizes) {
        const data = make(n);
        for (const level of n > 1e6 ? [6] : [1, 3, 6, 9]) {
            const packed = zlib.deflateRawSync(data, { level });
            count++;
            if (packed.length > n + 11 + 5 * (n >> 13)) large++;
            if (!data.equals(zlib.inflateRawSync(packed))) console.log('BAD at once', name, n, level);
            if (!data.equals(zlib.inflateRawSync(await stream(data, level)))) console.log('BAD in parts', name, n, level);
        }
    }
console.log(count, 'read back,', large, 'larger than the data');
