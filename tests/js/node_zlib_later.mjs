// The callback forms of node:zlib with much data work on the pool: the loop goes on meanwhile, and what comes back, results
// and errors, is what the sync forms give.
import zlib from 'node:zlib';
import { promisify } from 'node:util';

const text = Buffer.from(Array.from({ length: 40000 }, (_, i) => `line ${i} of ${(i * 7919) % 1000}\n`).join(''));
const outcome = async (run) => { try { return await run(); } catch (e) { return [e.name, e.code, e.errno, e.message].join(' | '); } };
const same = (a, b) => (Buffer.isBuffer(a) && Buffer.isBuffer(b) ? a.equals(b) : a === b);

for (const [pack, unpack] of [['gzip', 'gunzip'], ['deflate', 'inflate'], ['deflateRaw', 'inflateRaw'], ['brotliCompress', 'brotliDecompress'], ['zstdCompress', 'zstdDecompress']]) {
    const options = pack === 'brotliCompress' ? { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } } : {};
    const packed = await promisify(zlib[pack])(text, options);
    const back = await promisify(zlib[unpack])(packed);
    console.log(pack, Buffer.isBuffer(packed), same(packed, zlib[pack + 'Sync'](text, options)), Buffer.isBuffer(back), same(back, text));
    const noise = Buffer.concat([packed.subarray(0, 20), Buffer.alloc(40000, 7)]);
    for (const [name, data, o] of [['cut', packed.subarray(0, packed.length - 9)], ['damaged', noise], ['too large', packed, { maxOutputLength: 1000 }]]) {
        const later = await outcome(() => promisify(zlib[unpack])(data, o ?? {}));
        console.log(' ', name, same(later, await outcome(() => zlib[unpack + 'Sync'](data, o ?? {}))));
    }
}
console.log('unzip', same(await promisify(zlib.unzip)(zlib.gzipSync(text)), text));

// The bytes are those of the call, whatever becomes of them.
const mine = new Uint8Array(text);
const packing = promisify(zlib.gzip)(mine);
mine.fill(0);
structuredClone(mine.buffer, { transfer: [mine.buffer] });
console.log('written to after the call', zlib.gunzipSync(await packing).equals(text));

// The loop turns while the work is done, and the callback comes after the microtasks.
let turns = 0, done = false;
const order = [];
const count = () => { turns++; if (!done) setImmediate(count); };
setImmediate(count);
await new Promise((resolve) => {
    zlib.brotliCompress(text, (e, r) => { done = true; order.push('callback'); resolve(r); });
    queueMicrotask(() => order.push('microtask'));
});
console.log('the loop went on', turns > 1, order.join());
try { zlib.gzip(5, () => {}); } catch (e) { console.log(e.code); }
