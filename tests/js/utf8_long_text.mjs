// Long UTF-8 text is decoded and encoded in blocks: every kind of character at every place of a block, and text that breaks
// off or is wrong there, must come out as from a plain decoder.
function plainDecode(b) {
    let s = '';
    for (let i = 0; i < b.length;) {
        const c = b[i];
        let n = c < 0x80 ? 0 : c >= 0xC2 && c < 0xE0 ? 1 : c >= 0xE0 && c < 0xF0 ? 2 : c >= 0xF0 && c < 0xF5 ? 3 : -1;
        if (n < 0) { s += '\uFFFD'; i++; continue; }
        let cp = n === 0 ? c : c & (0x3F >> n), k = 1, low = c === 0xE0 ? 0xA0 : c === 0xF0 ? 0x90 : 0x80, high = c === 0xED ? 0x9F : c === 0xF4 ? 0x8F : 0xBF;
        for (; k <= n && b[i + k] >= low && b[i + k] <= high; k++) { cp = cp << 6 | b[i + k] & 0x3F; low = 0x80; high = 0xBF; }
        i += k;
        s += k > n ? String.fromCodePoint(cp) : '\uFFFD';
    }
    return s;
}
function plainEncode(s) {
    const out = [];
    for (const ch of s) {
        let cp = ch.codePointAt(0);
        if (cp >= 0xD800 && cp < 0xE000) cp = 0xFFFD;
        if (cp < 0x80) out.push(cp);
        else if (cp < 0x800) out.push(0xC0 | cp >> 6, 0x80 | cp & 63);
        else if (cp < 0x10000) out.push(0xE0 | cp >> 12, 0x80 | cp >> 6 & 63, 0x80 | cp & 63);
        else out.push(0xF0 | cp >> 18, 0x80 | cp >> 12 & 63, 0x80 | cp >> 6 & 63, 0x80 | cp & 63);
    }
    return out;
}
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
let seed = 12345;
const random = (n) => (seed = (seed * 1103515245 + 12345) & 0x7FFFFFFF, (seed >> 8) % n);
const decoder = new TextDecoder(), encoder = new TextEncoder();
let texts = 0, wrong = 0;
function checkText(s) {
    texts++;
    const bytes = encoder.encode(s), plain = plainEncode(s);
    if (!same(bytes, plain) || !same(Buffer.from(s), plain) || Buffer.byteLength(s) !== plain.length) wrong++;
    checkBytes(bytes);
}
function checkBytes(bytes) {
    texts++;
    const plain = plainDecode(bytes);
    if (decoder.decode(bytes) !== plain || Buffer.from(bytes).toString() !== plain) wrong++;
}
// One character of each length (and a lone surrogate) at each place, among text of each other kind.
const kinds = ['a', '\u00E9', '\u0416', '\u6771', '\u{1F642}'];
for (const around of kinds) for (const one of [...kinds, '\u0100', '\uFFFF', '\uD83D', '\uDE42']) for (let at = 0; at < 40; at++) checkText(around.repeat(at) + one + around.repeat(300 - at));
// Mixed text of many lengths, whole and with bytes that are wrong, missing or cut.
for (let k = 0; k < 600; k++) {
    let s = '';
    const some = 1 + random(5), n = 200 + random(500);
    while (s.length < n) s += kinds[random(some)].repeat(1 + random(k % 3 ? 4 : 40));
    checkText(s);
    const bytes = encoder.encode(s);
    for (let j = 0; j < 1 + random(3); j++) bytes[random(bytes.length)] = random(256);
    checkBytes(bytes);
    checkBytes(bytes.subarray(random(20), bytes.length - random(5)));
}
console.log(texts, 'texts,', wrong, 'wrong');
