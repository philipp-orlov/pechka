// Buffer.concat of long lists (copied in one native call) against the same list joined a byte at a time: with and
// without a length, a length that cuts a piece, one past the end (zeros), empty pieces, views of other arrays and of
// the result's own kind, and what is no Uint8Array. Then UTF-8 text of characters of three bytes decoded in long steps,
// with characters of one, two and four bytes at every place around the steps.
const out = [];
function hash(b) { let h = 2166136261; for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619) >>> 0; return h.toString(16) + ':' + b.length; }
function slow(list, total) {
    const all = [];
    for (const p of list) for (const x of p) all.push(x);
    if (total === undefined) total = all.length;
    const r = new Uint8Array(total);
    for (let i = 0; i < total && i < all.length; i++) r[i] = all[i];
    return r;
}
let seed = 12345;
const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
for (const count of [0, 1, 4, 5, 6, 63, 64, 65, 129, 1000]) {
    const list = [];
    for (let i = 0; i < count; i++) {
        const n = rnd(4) === 0 ? 0 : rnd(40);
        const p = rnd(3) === 0 ? new Uint8Array(n) : Buffer.allocUnsafe(n);
        for (let k = 0; k < n; k++) p[k] = rnd(256);
        list.push(rnd(5) === 0 ? p.subarray(rnd(n + 1)) : p);
    }
    const whole = slow(list).length;
    for (const total of [undefined, 0, 1, whole >> 1, whole - 1, whole, whole + 1, whole + 100]) {
        if (total !== undefined && total < 0) continue;
        const a = Buffer.concat(list, total), b = slow(list, total);
        out.push(count + ' ' + total + ' ' + (hash(a) === hash(b)) + ' ' + Buffer.isBuffer(a) + ' ' + hash(a));
    }
}
// Many small pieces, and pieces that are views of one buffer.
const base = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
const views = [];
for (let i = 0; i < 5000; i++) views.push(base.subarray(i % 30, i % 30 + 1 + (i % 7)));
out.push(hash(Buffer.concat(views)) + ' ' + (hash(Buffer.concat(views)) === hash(slow(views))));
out.push(hash(Buffer.concat(views, 777)) + ' ' + (hash(Buffer.concat(views, 777)) === hash(slow(views, 777))));
// What is no Uint8Array: where it is found, and not looked for past a full result.
const bad = [base, base, base, base, base, 'text', base];
for (const [list, total] of [[bad, undefined], [bad, 36 * 5], [bad, 36 * 5 + 1], [bad, 10], [[base, base, base, base, base, new Uint16Array(2)], undefined],
    [[base, base, base, base, base, null], 5], [[base, base, base, base, base, base, {}], 36 * 6], ['abc', undefined]]) {
    try { out.push('ok ' + hash(Buffer.concat(list, total))); } catch (e) { out.push(e.name + ' ' + (e.code || '')); }
}
// Text: every mix of lengths at every offset near a step.
const parts = ['a', 'é', '中', '😀', 'z', 'ß', '語', '€', 'ab', '日本語のテキスト'];
const dec = new TextDecoder(), enc = new TextEncoder();
let ok = 0, total = 0;
for (let lead = 0; lead < 40; lead++) {
    let s = 'x'.repeat(lead);
    for (let k = 0; k < 60; k++) s += parts[(k * 7 + lead) % parts.length];
    s += '中'.repeat(40) + 'é'.repeat(19) + '語語' + 'q'.repeat(lead % 5);
    const bytes = enc.encode(s);
    total++;
    if (dec.decode(bytes) === s && Buffer.from(bytes).toString('utf8') === s && Buffer.from(s).equals(Buffer.from(bytes))) ok++;
}
out.push('text ' + ok + '/' + total);
const cjk = '這是一段很長的中文文字，用來測試三個位元組的字元。'.repeat(400);
out.push('cjk ' + (dec.decode(enc.encode(cjk)) === cjk) + ' ' + cjk.length + ' ' + enc.encode(cjk).length);
for (let cut = 0; cut < 20; cut++) {
    const b = enc.encode('ab' + cjk.slice(0, 200)).subarray(0, 300 + cut);
    out.push('cut ' + cut + ' ' + hash(Buffer.from(dec.decode(b), 'utf16le')));
}
// Text with no character from U+0100 on (kept one byte a character where the machine has the wide steps): characters
// of two bytes at every place around the 16-byte steps, at the ends, in runs, and cut in the middle of one.
const low = ['a', 'é', 'ß', 'ÿ', '\u0080', 'ab', 'Größe ', 'ÄÖÜ', 'zzzzzzzzzzzzzzzz', 'ñ'];
let lok = 0, ltotal = 0, lhash = 0;
for (let lead = 0; lead < 70; lead++) {
    let s = (lead & 1 ? 'é' : '') + 'x'.repeat(lead);
    for (let k = 0; k < 40 + lead; k++) s += low[(k * 3 + lead) % low.length];
    s += 'ü'.repeat(lead % 37) + (lead % 3 ? 'q' : 'ö');
    const bytes = enc.encode(s);
    const t = dec.decode(bytes), u = Buffer.from(bytes).toString('utf8');
    ltotal++;
    if (t === s && u === s && t.length === s.length && Buffer.from(t, 'latin1').equals(Buffer.from(s, 'latin1')) && Buffer.from(t).equals(Buffer.from(bytes))) lok++;
    for (let i = 0; i < t.length; i += 7) lhash = (Math.imul(lhash, 31) + t.charCodeAt(i)) >>> 0;
}
out.push('latin ' + lok + '/' + ltotal + ' ' + lhash.toString(16));
const umlauts = 'Größe müßte für später über Äpfel. '.repeat(3000);
const ub = enc.encode(umlauts);
out.push('umlauts ' + (dec.decode(ub) === umlauts) + ' ' + umlauts.length + ' ' + ub.length + ' ' + (dec.decode(ub).toUpperCase() === umlauts.toUpperCase()) + ' ' + dec.decode(ub).indexOf('Äpfel', 100000));
for (let cut = 0; cut < 40; cut++) {
    const b = ub.subarray(1, 130 + cut);
    out.push('lcut ' + cut + ' ' + hash(Buffer.from(dec.decode(b), 'utf16le')) + ' ' + hash(Buffer.from(Buffer.from(b).toString(), 'utf16le')));
}
// A character from U+0100 on after a long run without one: the text is not kept as bytes.
const late = 'é'.repeat(500) + 'Ā' + 'ÿ'.repeat(100);
out.push('late ' + (dec.decode(enc.encode(late)) === late) + ' ' + dec.decode(enc.encode(late)).charCodeAt(500));
// Characters of four bytes in every place of a 16-byte step, alone and in runs, between padding of each width: both
// surrogates of each, whichever step its lead and its last bytes fall in. Compared with the units put together here.
{
    const fours = ['😀', '\u{10000}', '\u{10ffff}', '🎉', '\u{1f9d1}'];
    const pads = ['x', 'é', '中'];
    let good = 0, n = 0;
    const sum = [];
    for (const pad of pads) {
        for (let at = 0; at < 40; at++) {
            for (let run = 1; run <= 5; run++) {
                let s = pad.repeat(at);
                for (let k = 0; k < run; k++) s += fours[(at + k) % fours.length];
                s += (pad + 'y').repeat(40) + fours[at % fours.length];   // (and one as the text's last character)
                const bytes = enc.encode(s);
                const t = dec.decode(bytes), u = Buffer.from(bytes).toString('utf8');
                n++;
                if (t === s && u === s && t.length === s.length) good++;
                if (run === 3 && at % 13 === 0) sum.push(hash(Buffer.from(t, 'utf16le')));
            }
        }
    }
    out.push('four ' + good + '/' + n + ' ' + sum.join(' '));
    const dense = '😀🎉🚀👍🏽❤️'.repeat(3000), mixed = 'ab😀cd🎉 text 中 '.repeat(3000);
    out.push('dense ' + (dec.decode(enc.encode(dense)) === dense) + ' ' + dense.length + ' ' + enc.encode(dense).length + ' ' +
        (Buffer.from(mixed).toString() === mixed) + ' ' + mixed.length + ' ' + hash(Buffer.from(Buffer.from(mixed).toString(), 'utf16le')));
}
console.log(out.join('\n'));
