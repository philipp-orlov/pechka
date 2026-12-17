// Buffer.compare, equals, indexOf, lastIndexOf, includes and fill on short and long buffers (the long ones go through
// the natives), hex with digits of both cases, and UTF-8 text decoded in long steps: characters of one to four bytes at
// every place around the steps, and bytes that are not UTF-8.
const out = [];
const b = Buffer.from('abcabcabcabc'.repeat(8));
const n = Buffer.from('abc'), e = Buffer.alloc(0);
for (const from of [undefined, 0, 1, 2, 3, -1, -2, -3, -93, -94, -95, -96, -97, 95, 96, 97, 200, -200, Infinity, -Infinity, NaN, 3.7, -3.7, null, {}, true])
    out.push([String(from), b.lastIndexOf(n, from), b.lastIndexOf(e, from), b.lastIndexOf(97, from), b.indexOf(n, from), b.indexOf(e, from),
        b.indexOf(97, from), b.lastIndexOf('abc', from), b.lastIndexOf('', from), b.includes('cab', from), b.includes(98, from)].join(' '));
out.push([Buffer.from('zz').lastIndexOf('abc'), Buffer.from('').lastIndexOf('a'), Buffer.from('').indexOf(''), Buffer.from('abc').lastIndexOf('abc', -3),
    Buffer.from('abc').lastIndexOf('abcd'), b.indexOf('cabd'), b.indexOf('bca', 90), b.lastIndexOf('616263', 'hex'), b.indexOf('YWJj', 5, 'base64')].join(' '));
// A needle that begins often and ends once, and one found at the last place.
const hay = Buffer.concat([Buffer.alloc(5000, 'ab'), Buffer.from('abX'), Buffer.alloc(3000, 'ab')]);
out.push([hay.indexOf('abX'), hay.lastIndexOf('abX'), hay.indexOf('bXa'), hay.indexOf(88), hay.lastIndexOf(88), hay.indexOf(89), hay.lastIndexOf(89),
    hay.indexOf('abab', 7999), hay.lastIndexOf('ba', 1), hay.lastIndexOf('ab', 0), hay.indexOf(hay.subarray(4990, 5010)), hay.includes(hay.subarray(4000, 4100), 4001)].join(' '));
// Order and equality.
const big = Buffer.alloc(100000, 'xyz'), same = Buffer.from(big), less = Buffer.from(big), more = Buffer.from(big);
less[99999]--; more[40]++;
out.push([Buffer.compare(big, same), Buffer.compare(big, less), Buffer.compare(big, more), big.equals(same), big.equals(less), big.equals(big.subarray(0, 99999)),
    Buffer.compare(big, big.subarray(0, 99999)), Buffer.compare(big.subarray(0, 50), big), big.compare(more, 41, 1000, 41, 1000), big.compare(more, 40, 1000, 40, 1000),
    big.compare(same, 3, 90003, 0, 90000), big.compare(same, 1, 90001, 0, 90000), Buffer.compare(e, e), Buffer.compare(e, n), big.equals(new Uint8Array(same))].join(' '));
try { big.equals('x'); } catch (err) { out.push(err.code); }
// A pattern repeated to the end, begun and ended anywhere.
for (const [size, from, to, what] of [[10, 0, 10, 'abc'], [10, 3, 9, 'abcd'], [7, 0, 7, Buffer.from([1, 2])], [5, 1, 4, 'é'], [100, 7, 93, 'xyz😀'], [3, 0, 3, 'abcdefgh'], [6, 2, 2, 'ab'],
    [9, 0, 9, 'c0ffee']]) {
    const f = Buffer.alloc(size, 46);
    f.fill(what, from, to, what === 'c0ffee' ? 'hex' : undefined);
    out.push(f.toString('hex'));
}
// Hex.
for (const hx of ['abc', 'abcx', 'a', 'ABCDEF', 'ab cd', '0x12', 'é1', '1é', '12g456', '1g3456', 'g23456', '1/', ':1', '@A', 'A@', '`a', 'a`', 'Gf', 'fG', 'ı12',
    '00112233445566778899aabbccddeeff00112233445566778899aabbccddeefg', '00112233445566778899aabbccddeeff00112233445566778899aabbccddeef', 'x'.repeat(70),
    'ab'.repeat(40) + 'x' + 'ab'.repeat(40), 'AbCdEf0123456789'.repeat(9) + 'xy'])
    out.push(JSON.stringify(hx.slice(0, 12)) + ':' + Buffer.from(hx, 'hex').toString('hex'));
const bytes = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 37) & 255));
out.push(bytes.toString('hex') === Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join(''), Buffer.from(bytes.toString('hex').toUpperCase(), 'hex').equals(bytes));
// UTF-8.
const fatal = new TextDecoder('utf-8', { fatal: true }), loose = new TextDecoder();
const texts = ['héllo wörld ', 'Привет, мир! ', 'ascii only, and long enough ', '日本語のテキスト ', 'a😀b€cяd ', '\u{10ffff}퟿￿\u0080߿ࠀ'];
for (const t of texts) {
    for (const pad of [0, 1, 2, 3, 15, 16, 17, 31, 33]) {
        const s = 'x'.repeat(pad) + t.repeat(12);
        const u = new TextEncoder().encode(s);
        out.push([u.length, fatal.decode(u) === s, loose.decode(u) === s, Buffer.from(u).toString() === s, Buffer.from(s).equals(u), Buffer.byteLength(s) === u.length].join(' '));
    }
}
let h = 0, valid = 0;
const block = new Uint8Array(100);
for (const seq of [[0xc3, 0xa9], [0xc3], [0x80], [0xc0, 0x80], [0xe2, 0x82, 0xac], [0xe2, 0x82], [0xe0, 0x9f, 0xbf], [0xed, 0xa0, 0x80], [0xf0, 0x9f, 0x98, 0x80], [0xf0, 0x9f, 0x98],
    [0xf0, 0x8f, 0xbf, 0xbf], [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80], [0xff], [0xe2, 0x82, 0xac, 0x80]]) {
    for (let at = 0; at + seq.length <= 100; at++) {
        block.fill(0x61);
        block.set(seq, at);
        let good = 1;
        try { fatal.decode(block); } catch (err) { good = 0; }
        valid += good;
        const s = loose.decode(block);
        for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
    }
}
out.push(valid + ' ' + h);
console.log(out.join('\n'));
