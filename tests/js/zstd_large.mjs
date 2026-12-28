// Much data packed with zstd at once, and read back at once and as a stream (which is another decoder).
import zlib from 'node:zlib';
let seed = 7;
const rnd = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
const words = Array.from({ length: 3000 }, () => Math.floor(rnd(1e9)).toString(36) + ' ');
const kinds = {
    text: (n) => { let s = ''; while (s.length < n) s += words[rnd(rnd(2) ? 30 : 3000)]; return Buffer.from(s.slice(0, n)); },
    random: (n) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = rnd(65536) >> 5; return b; },
    line: (n) => Buffer.alloc(n, 'a line that comes again and again\n'),
    far: (n) => { const b = kinds.random(n); b.copy(b, 300000, 0, n - 300000); return b; },
    zeros: (n) => Buffer.alloc(n),
};
const stream = (data) => new Promise((ok, no) => {
    const s = zlib.createZstdDecompress(), got = [];
    s.on('data', (c) => got.push(c)).on('error', no).on('end', () => ok(Buffer.concat(got)));
    s.end(data);
});
let count = 0;
for (const [name, make] of Object.entries(kinds))
    for (const n of [1048575, 1048576, 1572865, 2349483, 9000000]) {
        const data = make(n);
        for (const level of n > 2e6 ? [3] : [1, 3, 5, 6]) {
            const packed = zlib.zstdCompressSync(data, { params: { [zlib.constants.ZSTD_c_compressionLevel]: level } });
            for (const [what, back] of [['whole', zlib.zstdDecompressSync(packed)], ['bun', Bun.zstdDecompressSync(packed)], ['stream', await stream(packed)]]) {
                count++;
                if (!data.equals(back)) console.log('BAD', name, n, level, what, back.length);
            }
            if (Buffer.compare(packed, zlib.zstdCompressSync(data, { params: { [zlib.constants.ZSTD_c_compressionLevel]: level } }))) console.log('not the same twice', name, n);
        }
    }
console.log(count, 'read back');
