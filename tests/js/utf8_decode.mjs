// UTF-8 to a string, valid and not, at every length the decoder's steps care about (a short text in one pass, the wide
// steps of 16, 32 and 64 bytes and what is left behind them): the same as Node, which the expected output is from.
let seed = 424242;
const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
const pool = ['a', 'b', ' ', 'é', 'ÿ', '中', '€', '😀', '\u{10ffff}', 'ࠀ', '￿', '\u007f', '\u0080', '\u{10000}', 'x', 'y'];
const narrow = ['a', 'é', 'ÿ', '\u0080', 'ß', ' ', 'z'];
const dec = new TextDecoder(), fatal = new TextDecoder('utf-8', { fatal: true }), enc = new TextEncoder();
const edge = [0x80, 0xBF, 0xC0, 0xC1, 0xC2, 0xDF, 0xE0, 0xED, 0xEF, 0xF0, 0xF4, 0xF5, 0xFF, 0x9F, 0xA0, 0x8F, 0x90, 0x7F];
let h = 0, threw = 0, total = 0, wrong = 0;
const mix = (t) => { h = (Math.imul(h, 31) + t.length) >>> 0; for (let i = 0; i < t.length; i += 1 + (t.length >> 5)) h = (Math.imul(h, 33) + t.charCodeAt(i)) >>> 0; };
for (let r = 0; r < 30000; r++) {
    const len = 1 + rnd(r % 40 === 0 ? 5000 : r % 3 === 0 ? 300 : 70);
    const from = r % 7 === 0 ? narrow : pool;
    let s = '';
    const dense = rnd(3);
    for (let i = 0; i < len; i++) s += dense === 0 || !rnd(6) ? from[rnd(from.length)] : 'q';
    const b = enc.encode(s);
    if (dec.decode(b) !== s || Buffer.from(b.buffer, b.byteOffset, b.length).toString() !== s) wrong++;
    const kind = rnd(6);
    let c = b;
    if (kind === 1) c = b.subarray(0, b.length - 1 - rnd(3));                 // cut inside the last character
    else if (kind === 2) c = b.subarray(1 + rnd(3));                          // begins inside one
    else if (kind >= 3) { c = b.slice(); for (let k = 0; k <= rnd(3); k++) c[rnd(c.length)] = rnd(2) ? edge[rnd(edge.length)] : rnd(256); }
    mix(dec.decode(c));
    mix(Buffer.from(c.buffer, c.byteOffset, c.length).toString('utf8'));
    try { mix(fatal.decode(c)); } catch { threw++; }
    total += c.length;
}
console.log('bytes', total, 'wrong', wrong, 'threw', threw, 'hash', h.toString(16));
// A character of four bytes across every place of a step, and a text that ends inside one.
let across = 0;
for (let at = 0; at < 140; at++) {
    const s = 'x'.repeat(at) + '😀' + 'é中'.repeat(40) + '\u{10ffff}';
    const b = Buffer.from(s);
    if (b.toString() !== s || dec.decode(b) !== s) across++;
    for (let cut = 1; cut <= 3; cut++) if (b.subarray(0, b.length - cut).toString() !== s.slice(0, -2) + '�') across++;
}
console.log('across', across);
