// What is compressed at once and is small: every size and kind comes back, and what other settings ask for is kept.
import zlib from 'node:zlib';

let seed = 7;
const random = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
const kinds = {
    same: (b) => b.fill(97),
    noise: (b) => { for (let i = 0; i < b.length; i++) b[i] = random(65536) >> 8; },
    two: (b) => { for (let i = 0; i < b.length; i++) b[i] = 65 + random(65536) % 2; },
    words: (b) => { for (let i = 0; i < b.length; i++) b[i] = 97 + (random(65536) >> 6) % (i % 7 + 1); },
    lines: (b) => { const line = Buffer.from(`{"id": 1, "name": "abc", "flag": true},\n`); for (let i = 0; i < b.length; i++) b[i] = i % 97 < 90 ? line[i % line.length] : random(65536) >> 8; },
    far: (b) => { for (let i = 0; i < b.length; i++) b[i] = i < 32768 ? random(65536) >> 8 : b[i - 32768]; },
};
const sizes = [0, 1, 63, 64, 65, 79, 80, 81, 100, 255, 258, 259, 1000, 4095, 4096, 4097, 8191, 20000, 32768, 32769, 40001, 65535, 65536, 65537];
const pairs = [[zlib.gzipSync, zlib.gunzipSync], [zlib.deflateSync, zlib.inflateSync], [zlib.deflateRawSync, zlib.inflateRawSync],
    [Bun.gzipSync, Bun.gunzipSync], [Bun.deflateSync, Bun.inflateSync]];
let bad = 0, count = 0;
for (const [name, fill] of Object.entries(kinds))
    for (const size of sizes) {
        const data = Buffer.alloc(size);
        fill(data);
        for (const [pack, unpack] of pairs) {
            const packed = pack(data);
            count++;
            if (!data.equals(unpack(packed)) || packed.length > size + 30) {
                bad++;
                console.log('bad', name, size, pack.name, packed.length);
            }
        }
        // (The stream has another decoder than what unpacks at once.)
        if (size % 5 === 0 && size) {
            const inflate = zlib.createInflate(), parts = [];
            inflate.on('data', (d) => parts.push(d)).end(zlib.deflateSync(data));
            await new Promise((done, fail) => inflate.on('end', done).on('error', fail));
            if (!data.equals(Buffer.concat(parts)))
                console.log('bad stream', name, size);
        }
    }
console.log(count, bad);
const text = Buffer.from('small is what most responses are; '.repeat(200));
const gz = zlib.gzipSync(text);
console.log(gz.subarray(0, 8).toString('hex'), zlib.crc32(text) === gz.readUInt32LE(gz.length - 8), gz.readUInt32LE(gz.length - 4) === text.length);
console.log(zlib.deflateSync(text).subarray(0, 2).toString('hex'), zlib.deflateSync(text, { level: 6 }).subarray(0, 2).toString('hex'),
    zlib.deflateSync(text, { level: 9 }).subarray(0, 2).toString('hex'));
console.log(zlib.gzipSync(text, { level: 0 }).length > text.length, gz.length < 200);
console.log(zlib.inflateSync(zlib.deflateSync(text, { windowBits: 9 }), { windowBits: 9 }).equals(text));
// A view in the middle of a buffer, a string, and what comes from several at once.
console.log(zlib.gunzipSync(zlib.gzipSync(new Uint8Array(text.buffer, text.byteOffset + 3, 501))).equals(text.subarray(3, 504)));
console.log(zlib.gunzipSync(zlib.gzipSync('h\u00e9llo '.repeat(50))).toString() === 'h\u00e9llo '.repeat(50));
const all = await Promise.all([1, 2, 3].map((k) => new Promise((done) => zlib.gzip(text.subarray(k), (e, b) => done(zlib.gunzipSync(b).equals(text.subarray(k)))))));
console.log(all);
{
    // What unpacks at once: each level and strategy, heads with more in them, and files that are not whole.
    const body = Buffer.alloc(30000);
    kinds.lines(body);
    let good = 0;
    for (let level = 0; level <= 9; level++)
        for (const strategy of [0, 1, 2, 3, 4])
            for (const size of [5, 300, 9000, 30000]) {
                const part = body.subarray(0, size), o = { level, strategy, memLevel: 1 + (level + strategy) % 9 };
                good += zlib.gunzipSync(zlib.gzipSync(part, o)).equals(part) + zlib.inflateRawSync(zlib.deflateRawSync(part, o)).equals(part) + zlib.inflateSync(zlib.deflateSync(part, o)).equals(part);
            }
    console.log(good);
    const plain = zlib.gzipSync(body), rest = plain.subarray(10);
    const head = (flags, ...more) => Buffer.concat([Buffer.from([0x1f, 0x8b, 8, flags, 1, 2, 3, 4, 0, 3]), ...more, rest]);
    const extra = Buffer.from([3, 0, 7, 0, 9]), name = Buffer.from('a.txt\0'), comment = Buffer.from('\0');
    for (const file of [head(0), head(8, name), head(16, comment), head(4, extra), head(28, extra, name, comment), head(1)])
        console.log(zlib.gunzipSync(file).equals(body));
    const tries = (what, f) => { try { const r = f(); console.log(what, r.length); } catch (e) { console.log(what, e.code ?? e.name); } };
    const changed = (at) => { const c = Buffer.from(plain); c[at < 0 ? c.length + at : at] ^= 0x10; return c; };
    tries('two members', () => zlib.gunzipSync(Buffer.concat([plain, plain])));
    tries('zeros after', () => zlib.gunzipSync(Buffer.concat([plain, Buffer.alloc(9)])));
    tries('checksum', () => zlib.gunzipSync(changed(-7)));
    tries('size', () => zlib.gunzipSync(changed(-2)));
    tries('cut', () => zlib.gunzipSync(plain.subarray(0, 500)));
    tries('no end', () => zlib.gunzipSync(plain.subarray(0, -8)));
    tries('magic', () => zlib.gunzipSync(changed(1)));
    tries('most', () => zlib.gunzipSync(plain, { maxOutputLength: 29999 }));
    tries('most fits', () => zlib.gunzipSync(plain, { maxOutputLength: 30000 }));
    const sum = zlib.deflateSync(body);
    sum[sum.length - 1] ^= 1;
    tries('adler', () => zlib.inflateSync(sum));
    tries('raw most', () => zlib.inflateRawSync(zlib.deflateRawSync(body), { maxOutputLength: 100 }));
    tries('raw cut', () => zlib.inflateRawSync(zlib.deflateRawSync(body).subarray(0, 700)));
}
