// Brotli at once is by the encoder and the decoder of our own, as a stream by the library: each reads what the other wrote.
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';

const { BROTLI_PARAM_QUALITY: Q, BROTLI_PARAM_LGWIN: W, BROTLI_PARAM_MODE: M } = zlib.constants;
async function through(stream, data) {
    const parts = [];
    for await (const part of Readable.from([data]).pipe(stream)) parts.push(part);
    return Buffer.concat(parts);
}
let seed = 7;
const next = (n) => (seed = (seed * 1103515245 + 12345) >>> 0) % n;
const words = 'the of and Function return const value export time people about string Number world  \n{}();,.= <div class="'.split(' ');
const text = (n) => { let s = ''; while (s.length < n) s += words[next(words.length)] + (next(5) ? ' ' : next(1000)); return Buffer.from(s.slice(0, n)); };
const bytes = (n) => Buffer.from(Uint8Array.from({ length: n }, () => next(256)));
const records = (n) => { const b = Buffer.alloc(n); for (let i = 0; i + 8 <= n; i += 8) { b.writeUInt32LE(i * 3, i); b[i + 5] = next(4); } return b; };
const kinds = { text, bytes, records, zeros: (n) => Buffer.alloc(n), odd: (n) => Buffer.from('äöü€😀'.repeat(n / 16 + 1)).subarray(0, n), mixed: (n) => Buffer.concat([text(n >> 1), bytes(n - (n >> 1))]) };

let count = 0;
for (const [name, make] of Object.entries(kinds)) {
    for (const size of [0, 1, 2, 3, 5, 8, 31, 32, 33, 100, 1000, 4096, 4097, 5000, 32769, 70000, 300000]) {
        const data = make(size);
        for (let q = size > 70000 ? 4 : 0; q <= 11; q += size > 70000 ? 5 : 1) {
            const packed = zlib.brotliCompressSync(data, { params: { [Q]: q } });
            if (packed.length > size + 16) console.log(name, size, q, 'is large:', packed.length);
            if (!zlib.brotliDecompressSync(packed).equals(data)) console.log(name, size, q, 'comes back wrong');
            if ((q % 3 === 1 || q === 11) && !(await through(zlib.createBrotliDecompress(), packed)).equals(data)) console.log(name, size, q, 'is wrong for a stream');
            ++count;
        }
        for (const params of [{ [Q]: 5, [W]: 10 + next(15) }, { [Q]: 9, [M]: next(3) }, { [Q]: 11 }]) {
            if (!zlib.brotliDecompressSync(await through(zlib.createBrotliCompress({ params }), data)).equals(data)) console.log(name, size, params, 'of a stream comes back wrong');
        }
    }
}
console.log(count, 'texts there and back');

// Few bytes that do not pack end in the last bytes of the stream as they are.
{
    let wrong = 0;
    for (let size = 0; size < 200; ++size) {
        const data = bytes(size);
        for (const q of [0, 5, 11]) {
            const flushed = zlib.createBrotliCompress({ params: { [Q]: q } }), parts = [];
            flushed.on('data', (d) => parts.push(d));
            flushed.write(data);
            await new Promise((done) => flushed.flush(done));
            flushed.end(data);
            await new Promise((done) => flushed.on('end', done));
            wrong += !zlib.brotliDecompressSync(Buffer.concat(parts)).equals(Buffer.concat([data, data]));
        }
    }
    console.log(wrong);
}

// More than one part, and matches from far away.
{
    const some = text(200000), data = Buffer.concat([some, bytes(1500000), some, text(1500000), some]);
    for (const q of [1, 5, 9]) {
        const packed = zlib.brotliCompressSync(data, { params: { [Q]: q } });
        console.log(q, zlib.brotliDecompressSync(packed).equals(data), (await through(zlib.createBrotliDecompress(), packed)).equals(data), packed.length < 2200000);
    }
}

// Sizes: data with rows, whose numbers get longer, has no more than a fifth over what the library makes.
{
    const data = Buffer.from(Array.from({ length: 900 }, (_, i) => `{"id":${i * 7919},"name":"user${i}","tags":["${words[next(8)]}","${words[next(8)]}"],"ok":${i % 3 === 0}}`).join(',\n'));
    for (const q of [2, 5, 9, 11]) {
        const params = { [Q]: q }, own = zlib.brotliCompressSync(data, { params }).length, library = (await through(zlib.createBrotliCompress({ params }), data)).length;
        console.log(q, own <= library * 1.2);
    }
}

// Parameters that only the library knows, and the usual ones.
{
    const data = text(20000);
    for (const params of [undefined, {}, { [Q]: 11 }, { [W]: 10 }, { [Q]: 4, [W]: 24 }, { [M]: 1 }, { [zlib.constants.BROTLI_PARAM_SIZE_HINT]: 20000 }, { [zlib.constants.BROTLI_PARAM_LARGE_WINDOW]: true, [W]: 26 }]) {
        const packed = zlib.brotliCompressSync(data, { params });
        const large = params?.[W] === 26;
        console.log(zlib.brotliDecompressSync(packed, large ? { params: { [zlib.constants.BROTLI_DECODER_PARAM_LARGE_WINDOW]: true } } : {}).equals(data));
        if (large) try { zlib.brotliDecompressSync(packed); } catch (e) { console.log(e.code); }
    }
}

// Faults: what is cut short, what is changed, what comes after the end, and too much.
{
    const data = text(3000), packed = zlib.brotliCompressSync(data);
    const codes = new Map();
    const add = (f) => { let r; try { r = f().equals(data) ? 'the data' : 'other data'; } catch (e) { r = `${e.name} ${e.code}`; } codes.set(r, (codes.get(r) ?? 0) + 1); };
    for (let i = 0; i < packed.length; i += 7) add(() => zlib.brotliDecompressSync(packed.subarray(0, i)));
    console.log([...codes].join(' | '));
    let same = 0, others = 0;
    for (let i = 0; i < 300; ++i) {
        const bad = Buffer.from(packed);
        bad[next(bad.length)] ^= 1 << next(8);
        let own, library;
        try { own = createHash('md5').update(zlib.brotliDecompressSync(bad)).digest('hex'); } catch (e) { own = e.code; }
        try { library = createHash('md5').update(await through(zlib.createBrotliDecompress(), bad)).digest('hex'); } catch (e) { library = e.code; }
        if (own === library) ++same; else { ++others; console.log(own, library); }
    }
    console.log(same, others);
    for (const maxOutputLength of [2999, 3000, 1]) try { console.log(zlib.brotliDecompressSync(packed, { maxOutputLength }).length); } catch (e) { console.log(e.name, e.code, e.message); }
    try { console.log(zlib.brotliDecompressSync(Buffer.concat([packed, Buffer.from('more')])).equals(data)); } catch (e) { console.log(e.name, e.code); }
    try { console.log(zlib.brotliDecompressSync(Buffer.alloc(0)).length); } catch (e) { console.log(e.name, e.code); }
}

// Words of the format's dictionary, but not all of their first letters are capital ones.
{
    const words = ['AUthor', 'AUTHOR', 'author', 'Author', 'aUTHor', 'COmment', 'COMMent', 'IMportant', 'WHich', 'THEir', 'THEIR', 'DOwnload', 'INformation'];
    let wrong = 0;
    for (const quality of [1, 4, 5, 9, 10, 11]) {
        for (const a of words) {
            for (const b of words) {
                const data = Buffer.from(`${a} ${b} ${a}ing, "${b}"`);
                if (!zlib.brotliDecompressSync(zlib.brotliCompressSync(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality } })).equals(data)) ++wrong;
            }
        }
    }
    console.log(wrong);
}
