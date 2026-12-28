// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Writes src/native/encoding_tables.inc: the indexes of the WHATWG encodings (https://encoding.spec.whatwg.org/#indexes), read from
// a runtime whose TextDecoder has them all. usage: bun tools/gen_encodings.mjs > src/native/encoding_tables.inc
import { deflateRawSync } from 'node:zlib';

const singles = ['ibm866', 'iso-8859-2', 'iso-8859-3', 'iso-8859-4', 'iso-8859-5', 'iso-8859-6', 'iso-8859-7', 'iso-8859-8', 'iso-8859-10',
    'iso-8859-13', 'iso-8859-14', 'iso-8859-15', 'iso-8859-16', 'koi8-r', 'koi8-u', 'macintosh', 'windows-874', 'windows-1250', 'windows-1251',
    'windows-1253', 'windows-1254', 'windows-1255', 'windows-1256', 'windows-1257', 'windows-1258', 'x-mac-cyrillic'];
const table = [];
/// The code point of the bytes, or 0 when they have none.
const one = (decoder, bytes) => {
    const s = decoder.decode(new Uint8Array(bytes));
    const c = s.codePointAt(0);
    return c === 0xfffd || s.length > (c > 0xffff ? 2 : 1) ? 0 : c;
};
for (const name of singles) {
    const d = new TextDecoder(name);
    for (let b = 128; b < 256; b++) table.push(one(d, [b]));
}
/// Rows of lead bytes; `trail` gives the second byte of a column.
const rows = (name, leads, columns, trail, before = []) => {
    const d = new TextDecoder(name);
    for (const lead of leads) for (let c = 0; c < columns; c++) table.push(one(d, [...before, lead, trail(c)]));
};
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
rows('gbk', range(0x81, 0xfe), 190, (c) => c + (c < 0x3f ? 0x40 : 0x41));
rows('euc-kr', range(0x81, 0xfe), 190, (c) => c + 0x41);
rows('shift_jis', [...range(0x81, 0x9f), ...range(0xe0, 0xfc)], 188, (c) => c + (c < 0x3f ? 0x40 : 0x41));
rows('euc-jp', range(0xa1, 0xfe), 94, (c) => c + 0xa1, [0x8f]);
rows('big5', range(0x81, 0xfe), 157, (c) => c + (c < 0x3f ? 0x40 : 0x62));
// The code points above U+FFFF are all in plane 2, and all in Big5: their places.
const high = [];
table.forEach((c, i) => { if (c > 0xffff) high.push(i); });
// The ranges of the four bytes of GB 18030: where one starts, and its first code point.
const ranges = [], four = new TextDecoder('gb18030');
let last = -1;
for (let p = 0; p < 39420; p++) {
    const c = one(four, [0x81 + Math.trunc(p / 12600), 0x30 + Math.trunc(p / 1260) % 10, 0x81 + Math.trunc(p / 10) % 126, 0x30 + p % 10]);
    if (c - p !== last && p !== 7457) { ranges.push(p, c); last = c - p; }
}
table.push(high.length, ...high.flatMap((i) => [i & 0xffff, i >> 16]), ranges.length, ...ranges);
// The low bytes, then the high ones: it packs better.
const bytes = new Uint8Array(table.length * 2);
table.forEach((c, i) => { bytes[i] = c; bytes[table.length + i] = c >> 8; });
const packed = deflateRawSync(bytes, { level: 9 });
let out = `// Written by tools/gen_encodings.mjs. ${singles.length} encodings of one byte: ${singles.join(' ')}.\nconstexpr std::size_t kUnits = ${table.length};\nconstexpr unsigned char kPacked[] = {`;
packed.forEach((b, i) => { out += (i % 32 ? '' : '\n') + b + ','; });
console.log(out + '\n};');
