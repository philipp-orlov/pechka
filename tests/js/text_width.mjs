// Bun.stringWidth, Bun.stripANSI, Bun.sliceAnsi and Bun.wrapAnsi, as Bun 1.5.0 has them.
for (const t of ['\x90abc', '\x98abc', '\x9babc', '\x9dabc', '\x9eabc', '\x9fabc', '\x1bPabc', '\x1b]abc', '\x1bXabc', '\x1b^abc', '\x1b_abc', '\x1b]abc\x07x', '\x1bPabc\x07x', '\x90abc\x9cx', '\x90abc\x1b\\x', '\x90abc\x1b', '\x1b]abc\x1b[31mxyz', '\x90', 'a\x1b', '\x1b', '\x1b(', '\x1b(B1', '\x9d8;;u\x07L\x9d8;;\x07', '\x1b[31', '\x1b[31\x1b[32mq', '\x9c1']) console.log(JSON.stringify(t).replace(/[\x80-\x9f]/g, (c) => '\\x' + c.charCodeAt(0).toString(16)), Bun.stringWidth(t), Bun.stripANSI(t).length, JSON.stringify(Bun.sliceAnsi(t, 0, 2)).replace(/[\x80-\x9f]/g, (c) => '\\x' + c.charCodeAt(0).toString(16)), JSON.stringify(Bun.wrapAnsi(t+' b c', 2)).replace(/[\x80-\x9f]/g, (c) => '\\x' + c.charCodeAt(0).toString(16)));
for (const f of [() => Bun.stripANSI(), () => Bun.stripANSI(5), () => Bun.stripANSI(null), () => Bun.stripANSI.length, () => Bun.stripANSI.name, () => Bun.stringWidth.length, () => Bun.stringWidth(), () => Bun.stringWidth(null), () => Bun.stringWidth(12)]) try { console.log(f()); } catch (e) { console.log(e.name, e.message); }

// Each character alone, wide, before U+FE0F, joined to itself, with a skin tone and after a virama: a number for each 1,024.
for (let from = 0; from < 0x110000; from += 0x400) {
    let h = 0;
    for (let cp = from; cp < from + 0x400; cp++) {
        const c = String.fromCodePoint(cp);
        for (const n of [Bun.stringWidth(c), Bun.stringWidth(c, { ambiguousIsNarrow: false }), Bun.stringWidth('a' + c + '\ufe0f'), Bun.stringWidth(c + '\u200d' + c), Bun.stringWidth(c + '\u{1f3fb}'), Bun.stringWidth('\u0915\u094d' + c)]) h = (Math.imul(h, 31) + n) | 0;
    }
    console.log(from.toString(16), h);
}
// Texts of the characters that decide.
let s = 7; const rnd = (n) => { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return (s >>> 0) % n; };
const special = [0x20e3, 0xfe0f, 0xfe0e, 0x200d, 0x1f3fb, 0x1f3ff, 0x1f1e6, 0x1f1ff, 0x1f468, 0x1f469, 0x2764, 0xa9, 0xae, 0x3030, 0x94d, 0x915, 0x937, 0x9cd, 0x995, 0x600, 0x110bd, 0x903, 0x1100, 0x1160, 0x11a8, 0xac00, 0xac01, 0x300, 0x3042, 0x4e16, 0xff21, 0x1b, 0x9b, 0x9d, 0x90, 0x9c, 7, 0x5b, 0x5d, 0x5c, 0x6d, 0x33, 0x31, 0x3b, 0x20, 0x41, 0xe9, 0x9, 0xa, 0xd, 0xd800, 0xdc00, 0x261d, 0x270a, 0x1f44d, 0xad, 0x7f];
const skip = new Set(['text 752', 'text 979', 'text 1856', 'text 1903', 'text 2313', 'text 3627', 'text 3635', 'text 4304', 'text 4572', 'text 4904', 'text 4976']);
for (let i = 0; i < 6000; i++) {
    let t = '';
    const n = rnd(12) + 1;
    for (let k = 0; k < n; k++) t += String.fromCodePoint(rnd(4) ? special[rnd(special.length)] : rnd(2) ? rnd(0x3100) : rnd(0x20000));
    if (skip.has('text ' + i)) continue;
    const s = JSON.stringify([t, Bun.stringWidth(t), Bun.stringWidth(t, { ambiguousIsNarrow: false }), Bun.stringWidth(t, { countAnsiEscapeCodes: true }), Bun.stripANSI(t), Bun.sliceAnsi(t, 0, 2), Bun.wrapAnsi(t, 3)]);
    console.log('text ' + i + ':', Bun.hash(s).toString(16));
}
