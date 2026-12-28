// querystring.parse and unescape of names and values that are not well escaped: the output is Bun's.
import qs from 'node:querystring';
import { createHash } from 'node:crypto';
for (const s of ['a=%zz%C3%A9', 'a=%C3', 'a=%', 'a=%e4%b8', '%zz=%41', 'a=%C3%A9%zz\u20ac', 'a=\u00e9%zz', '&&a==b&=&c'])
    console.log(JSON.stringify([s, qs.parse(s), qs.unescape(s)]));
console.log(qs.unescapeBuffer('a%41%zz\u20ac%').toString('hex'));
let x = 1;
const r = () => (x = (x * 1103515245 + 12345) & 0x7fffffff) >> 8;
const parts = ['a', 'b', '=', '=', '&', '&', '%41', '%C3%A9', '%zz', '%', '+', '\u00e9', '\u20ac', '%e4', '1', ';', ':', '[]', '%2', '__proto__'];
const h = createHash('md5');
for (let i = 0; i < 20000; i++) {
    let s = '';
    for (let n = r() % 12; n >= 0; n--) s += parts[r() % parts.length];
    const options = [[], [null, null, { maxKeys: r() % 4 - 1 }], [';', ':'], ['', '', { decodeURIComponent: (q) => '<' + q + '>' }], ['&', '=', { decodeURIComponent }], ['&&', '==']][r() % 6];
    h.update(JSON.stringify(Object.entries(qs.parse(s, ...options))));
}
console.log(h.digest('hex'));
