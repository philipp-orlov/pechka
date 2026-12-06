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
// Runs of characters of three bytes (CJK text), which the wide steps hand to a step of their own once a run is long:
// of lengths on both sides of what it takes to begin one, begun at every place of a step behind characters of one,
// two and four bytes, ended by each of those and by the end of the text, then cut short and damaged.
const cjk = '這是一段很長的中文文字用來測試三個位元組的字元，。日本語のテキスト한국어';
const between = ['', 'a', 'é', '😀', 'ab ', 'é!', '\u{10ffff}', 'ß中', '😀😀'];
const lead = 'The text before. é中😀 '.repeat(48);  // (past what is decoded in one pass)
let runs = 0;
for (let at = 0; at < 48; at++) {
    for (let len = 0; len < 420; len += 1 + (len > 40 ? rnd(40) : rnd(3))) {
        let run = '';
        for (let i = 0; i < len; i++) run += cjk[rnd(cjk.length)];
        const s = lead + 'x'.repeat(at) + between[rnd(between.length)] + run + between[rnd(between.length)] + run.slice(0, rnd(60)) +
                  between[rnd(between.length)];
        const b = enc.encode(s);
        if (dec.decode(b) !== s || Buffer.from(b.buffer, b.byteOffset, b.length).toString() !== s) runs++;
        const cut = b.subarray(0, b.length - 1 - rnd(3)), bad = b.slice();
        bad[lead.length + rnd(bad.length - lead.length)] = rnd(2) ? edge[rnd(edge.length)] : rnd(256);
        for (const c of [cut, bad]) {
            const t = dec.decode(c);
            if (Buffer.from(c.buffer, c.byteOffset, c.length).toString() !== t) runs++;
            mix(t.slice(-200));
        }
    }
}
console.log('runs', runs, 'hash', h.toString(16));
