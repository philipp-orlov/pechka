// Calls that take the bytes of a string: ASCII, characters up to ÿ, others, and half a surrogate pair, which is U+FFFD.
import { timingSafeEqual } from 'node:crypto';
import { crc32 } from 'node:zlib';
const texts = ['', 'a', 'plain text of more than sixteen characters', 'caf\u00e9 \u00ff', '\u20ac 1 \u{1f49a}', 'half \ud83d end', '\udc9a', 'x'.repeat(1000) + '\u00e9'];
for (const s of texts) {
    const bytes = Buffer.from(s);
    console.log(crc32(s), crc32(s) === crc32(bytes), crc32(s, 7), Bun.hash.crc32(s), Bun.hash.crc32(s) === Bun.hash.crc32(bytes), Bun.hash.adler32(s), String(Bun.hash.wyhash(s)), String(Bun.hash(s, 5)));
}
const bytes = (...b) => new Uint8Array(b);
console.log(timingSafeEqual(bytes(1, 2, 3), bytes(1, 2, 3)), timingSafeEqual(bytes(1, 2, 3), bytes(1, 2, 4)), timingSafeEqual(bytes(), bytes()),
    timingSafeEqual(bytes(1, 0, 3, 0).buffer, new Uint16Array([1, 3])), timingSafeEqual(new DataView(bytes(9, 1, 2).buffer, 1), Buffer.from([1, 2])));
for (const [a, b] of [[bytes(1), bytes(1, 2)], ['a', 'a'], [bytes(1), 'a'], [bytes(1)], [null, bytes(1)]]) {
    try { console.log(timingSafeEqual(a, b)); } catch (e) { console.log(e.name, e.code, e.message); }
}
