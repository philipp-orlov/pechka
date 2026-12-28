// What Bun.hash and its members take as data and as a seed, and what they are.
const t = (f) => { try { return f(); } catch (e) { return [e.name, e.code, e.message].join('|'); } };
const kinds = Object.keys(Bun.hash);
console.log(Bun.hash.name, Bun.hash.length, kinds.map((k) => [k, Bun.hash[k].name, Bun.hash[k].length, Object.getOwnPropertyNames(Bun.hash[k])].join('/')).join(' '));
for (const v of [undefined, null, 1, true, 1n, {}, [1], 'a', { toString() { return 'a'; } }, { toString() { throw new RangeError('x'); } }, new Blob(['ab']), new File(['ab'], 'x'),
    Bun.file('/none'), new ArrayBuffer(3), new SharedArrayBuffer(2), new DataView(new ArrayBuffer(4), 1), new Uint16Array(4), Buffer.from('ab')]) {
    console.log(typeof v, t(() => Bun.hash(v)), t(() => Bun.hash.crc32(v)), t(() => Bun.hash.adler32(v)));
}
for (const seed of [undefined, NaN, -1, 1.9, -1.5, 2 ** 32 + 3, 2 ** 53, 2 ** 63, 2 ** 64, -(2 ** 63), -(2 ** 64), 1e300, -1e300, Infinity, -Infinity, 5n, -5n, 2n ** 64n + 3n, -(2n ** 70n) - 9n, '5', null, true, {}]) {
    console.log(String(seed), kinds.map((k) => t(() => Bun.hash[k]('seeded text of some length', seed))).join(' '));
}
for (const s of ['', 'é', 'éa'.repeat(200), 'a'.repeat(5000) + 'é', '€uro', '\ud800x', 'x\udc00', '😀'.repeat(300), 'ab' + 'c'.repeat(9000), ('é' + 'q'.repeat(70)).slice(1), '\u0100'.repeat(2000) + '\ud800']) {
    console.log(s.length, kinds.map((k) => Bun.hash[k](s)).join(' '), Bun.hash.adler32(Buffer.from(s)));
}
