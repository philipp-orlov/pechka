// Data of all sizes and kinds, packed at once and as a stream, and read back by both decoders: a dictionary makes it zlib's.
import zlib from 'node:zlib';
let seed = 7;
const rnd = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
const words = Array.from({ length: 3000 }, () => Math.floor(rnd(1e9)).toString(36) + ' ');
const kinds = {
    text: (n) => { let s = ''; while (s.length < n) s += words[rnd(one() ? 30 : 3000)]; return Buffer.from(s.slice(0, n)); },
    random: (n) => Buffer.from({ length: n, ...Array.from({ length: Math.min(n, 5000) }, () => rnd(256)) }).map((b, i) => b ^ (i * 2654435761 >>> 13)),
    line: (n) => Buffer.alloc(n, 'a line that comes again and again\n'),
    zeros: (n) => Buffer.alloc(n),
    mixed: (n) => Buffer.concat([kinds.text(n >> 2), kinds.random(n >> 2), kinds.line(n >> 2), kinds.text(n - 3 * (n >> 2))]),
};
const one = () => rnd(2) === 0;
const stream = (make, data, step) => new Promise((ok, no) => {
    const s = make(), got = [];
    s.on('data', (c) => got.push(c)).on('error', no).on('end', () => ok(Buffer.concat(got)));
    for (let i = 0; i < data.length; i += step) s.write(data.subarray(i, i + step));
    s.end();
});
const dictionary = Buffer.from('x');
let count = 0;
for (const [name, make] of Object.entries(kinds))
    for (const n of [0, 1, 7, 63, 64, 4096, 65535, 65536, 65537, 131071, 131072, 131073, 300000, 700001]) {
        const data = make(n);
        const check = (what, back) => { count++; if (!data.equals(back)) console.log('BAD', name, n, what, back.length); };
        const packed = zlib.deflateRawSync(data), gz = zlib.gzipSync(data), z = zlib.deflateSync(data, { level: 1 });
        check('ours', zlib.inflateRawSync(packed));
        check('zlib', zlib.inflateRawSync(packed, { dictionary }));
        check('gzip', zlib.gunzipSync(gz));
        check('deflate', zlib.inflateSync(z));
        for (const step of [n + 1, 100000, 1000]) {
            const parts = await stream(zlib.createDeflateRaw, data, step);
            check('stream', zlib.inflateRawSync(parts));
            check('stream by zlib', zlib.inflateRawSync(parts, { dictionary }));
            check('streams', await stream(zlib.createGunzip, gz, step));
            if (n < 5000 && parts.length > packed.length + 20) console.log('LARGE', name, n, step, packed.length, parts.length);
        }
    }
console.log(count);
