// The encodings of the Encoding Standard: their names, what each byte and pair of bytes is, bad input, and input that comes in pieces.
const hash = (s) => Bun.hash.crc32(Buffer.from(s, 'utf16le')).toString(16);
const pairs = new Uint8Array(3 * 65536);
for (let i = 0, at = 0; i < 65536; i++) { pairs[at++] = i >> 8; pairs[at++] = i & 255; pairs[at++] = 10; }
const singles = Uint8Array.from({ length: 256 }, (_, i) => i);
for (const label of ['latin1', 'ascii', 'cp866', 'latin2', 'l3', 'iso88594', 'cyrillic', 'arabic', 'greek', 'hebrew', 'logical', 'l6', 'iso-8859-13', 'iso8859-14', 'l9', 'iso-8859-16',
    'koi8', 'koi8-ru', 'mac', 'tis-620', 'cp1250', 'x-cp1251', 'windows-1253', 'cp1254', 'cp1255', 'cp1256', 'cp1257', 'cp1258', 'x-mac-ukrainian',
    'chinese', 'gb18030', 'big5-hkscs', 'x-euc-jp', 'csiso2022jp', 'ms_kanji', 'korean', 'unicodefffe', 'ucs-2', 'x-user-defined', ' UTF8\t']) {
    const d = new TextDecoder(label);
    let bad = 0;
    for (let i = 0; i < 256; i++) try { new TextDecoder(label, { fatal: true }).decode(new Uint8Array([i])); } catch (e) { bad += e instanceof TypeError && e.code === 'ERR_ENCODING_INVALID_ENCODED_DATA' ? 1 : 1000; }
    const whole = d.decode(pairs);
    let pieces = '';
    for (let at = 0, size = 1; at < pairs.length; at += size, size = size % 4001 + 7) pieces += d.decode(pairs.subarray(at, at + size), { stream: true });
    pieces += d.decode();
    console.log(d.encoding, d.fatal, d.ignoreBOM, hash(d.decode(singles)), whole.length, hash(whole), bad, pieces === whole);
}
// gb18030 in four bytes, and the three bytes of euc-jp.
const four = [], three = [];
for (let a = 0x81; a <= 0xfe; a++) for (let b = 0x30; b <= 0x39; b++) for (let c = 0x81; c <= 0xfe; c += 5) four.push(a, b, c, 0x30 + (a + c) % 10);
for (let a = 0xa1; a <= 0xfe; a++) for (let b = 0xa1; b <= 0xfe; b++) three.push(0x8f, a, b);
console.log(hash(new TextDecoder('gb18030').decode(new Uint8Array(four))), hash(new TextDecoder('euc-jp').decode(new Uint8Array(three))));
const show = (s) => JSON.stringify(s).replace(/[\u0080-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16));
const steps = (label, options, ...pieces) => {
    const d = new TextDecoder(label, options);
    console.log(label, JSON.stringify(options), ...pieces.map((p, i) => {
        try { return show(d.decode(new Uint8Array(p), i < pieces.length - 1 ? { stream: true } : undefined)); } catch (e) { return `${e.name} ${e.code}`; }
    }));
};
for (const options of [{}, { fatal: true }, { ignoreBOM: true }]) {
    steps('utf-16le', options, [0xff, 0xfe, 0x41, 0]);
    steps('utf-16le', options, [0, 0xd8, 0x41, 0]);
    steps('utf-16le', options, [0x41], [0, 0x42], [0]);
    steps('utf-16le', options, [0, 0xd8], [0, 0xdc]);
    steps('utf-16be', options, [0xfe, 0xff, 0, 0x41, 0xd8, 0]);
    steps('gbk', options, [0x81], [0x40]);
    steps('gbk', options, [0x41, 0xff, 0x80]);
    steps('iso-2022-jp', options, [0x1b, 0x24, 0x42, 0x21], [0x21, 0x1b, 0x28, 0x42, 0x41]);
    steps('utf-8', options, [0xef, 0xbb], [0xbf, 0x41]);
}
for (const label of ['x', 'utf-7', 'replacement', '\u00a0utf-8', '']) try { console.log(new TextDecoder(label).encoding); } catch (e) { console.log(e.name, e.code, e.message); }
