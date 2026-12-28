// Deflate streams made by hand whose codes are nearly all longer than a decoder's table: the ends of the input and of the
// output hold for them too. (A length after a length wrote past the array.)
import z from 'node:zlib';
function stream(symbols, end = true) {
    const bytes = []; let held = 0, count = 0;
    const put = (value, n) => { for (let i = 0; i < n; i++) { held |= (value >> i & 1) << count; if (++count === 8) { bytes.push(held); held = count = 0; } } };
    // The lengths: 1 to 14 bits for literals nobody uses, 15 for `a` and 285 (258 bytes); the end of the block has 14.
    const length = new Array(286).fill(0);
    for (let i = 0; i < 13; i++) length[i] = i + 1;
    length[256] = 14; length[97] = length[285] = 15;
    const all = [...length, 1, 1], used = [...new Set(all)].sort((a, b) => a - b), order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
    put(1, 1); put(2, 2); put(286 - 257, 5); put(1, 5); put(15, 4);
    for (const k of order) put(k < 16 ? 4 : 0, 3);  // (sixteen codes of four bits)
    const reversed = (v, n) => { let r = 0; for (let i = 0; i < n; i++) r |= (v >> i & 1) << (n - 1 - i); return r; };
    for (const l of all) put(reversed(l, 4), 4);
    const code = {}; let next = 0;
    for (let l = 1; l < 16; l++) { next <<= 1; for (let s = 0; s < 286; s++) if (length[s] === l) code[s] = [reversed(next++, l), l]; }
    for (const s of symbols) { put(...code[s]); if (s === 285) put(0, 1); }
    if (end) put(...code[256]);
    if (count) bytes.push(held);
    return Buffer.from(bytes);
}
function gzip(raw, size, sum) {
    const tail = Buffer.alloc(8);
    tail.writeUInt32LE(sum, 0); tail.writeUInt32LE(size, 4);
    return Buffer.concat([Buffer.from([31, 139, 8, 0, 0, 0, 0, 0, 0, 3]), raw, tail]);
}
const read = (f, data) => { try { return f(data).length; } catch (e) { return e.message; } };
const letters = new Array(20000).fill(97), lengths = [97, ...new Array(5000).fill(285)];
for (const [symbols, size] of [[letters, 20000], [lengths, 1 + 5000 * 258]]) {
    const raw = stream(symbols), sum = z.crc32(Buffer.alloc(size, 'a'));
    console.log(z.inflateRawSync(raw).length === size, z.gunzipSync(gzip(raw, size, sum)).equals(Buffer.alloc(size, 'a')));
    // A size that is too small, or too large; a stream that ends too soon, with and without room for what it makes.
    for (const wrong of [1, 100, 5000, 9000, 19999, size - 1, size + 1, size + 5000]) console.log(wrong, read(z.gunzipSync, gzip(raw, wrong, sum)));
    for (let cut = 1; cut < raw.length; cut += 777) if (typeof read(z.gunzipSync, gzip(raw.subarray(0, -cut), size, sum)) === 'number') console.log('taken', cut);
    for (let cut = 1; cut < raw.length; cut += 777) if (typeof read(z.inflateRawSync, raw.subarray(0, -cut)) === 'number') console.log('taken', cut);
    console.log(read(z.inflateRawSync, stream(symbols, false)));
}
