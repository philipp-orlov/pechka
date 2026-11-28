// node:punycode (deprecated in node, still used): RFC 3492 Punycode and IDNA's toASCII/toUnicode for domain names.
'use strict';

const base = 36, tMin = 1, tMax = 26, skew = 38, damp = 700, initialBias = 72, initialN = 128;

function adapt(delta, numPoints, firstTime) {
    let k = 0;
    delta = firstTime ? Math.floor(delta / damp) : delta >> 1;
    delta += Math.floor(delta / numPoints);
    for (; delta > ((base - tMin) * tMax) >> 1; k += base) delta = Math.floor(delta / (base - tMin));
    return Math.floor(k + ((base - tMin + 1) * delta) / (delta + skew));
}
const digit = (d) => d + 22 + 75 * (d < 26);
function basicOf(cp) {
    if (cp >= 0x30 && cp < 0x3a) return 26 + (cp - 0x30);
    if (cp >= 0x41 && cp < 0x5b) return cp - 0x41;
    if (cp >= 0x61 && cp < 0x7b) return cp - 0x61;
    return base;
}
function overflow() { throw new RangeError('Overflow: input needs wider integers to process'); }

const ucs2 = {
    decode(s) {
        const out = [];
        for (let i = 0; i < s.length; i++) {
            const c = s.charCodeAt(i);
            if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
                const d = s.charCodeAt(i + 1);
                if ((d & 0xfc00) === 0xdc00) { out.push(((c & 0x3ff) << 10) + (d & 0x3ff) + 0x10000); i++; continue; }
            }
            out.push(c);
        }
        return out;
    },
    encode: (cps) => String.fromCodePoint(...cps),
};

function decode(input) {
    const out = [];
    let basic = input.lastIndexOf('-');
    if (basic < 0) basic = 0;
    for (let j = 0; j < basic; j++) {
        if (input.charCodeAt(j) >= 0x80) throw new RangeError('Illegal input >= 0x80 (not a basic code point)');
        out.push(input.charCodeAt(j));
    }
    let n = initialN, bias = initialBias, i = 0;
    for (let index = basic > 0 ? basic + 1 : 0; index < input.length;) {
        const oldi = i;
        for (let w = 1, k = base; ; k += base) {
            if (index >= input.length) throw new RangeError('Invalid input');
            const d = basicOf(input.charCodeAt(index++));
            if (d >= base) throw new RangeError('Invalid input');
            if (d > Math.floor((0x7fffffff - i) / w)) overflow();
            i += d * w;
            const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
            if (d < t) break;
            if (w > Math.floor(0x7fffffff / (base - t))) overflow();
            w *= base - t;
        }
        const len = out.length + 1;
        bias = adapt(i - oldi, len, oldi === 0);
        if (Math.floor(i / len) > 0x7fffffff - n) overflow();
        n += Math.floor(i / len);
        i %= len;
        out.splice(i++, 0, n);
    }
    return String.fromCodePoint(...out);
}

function encode(input) {
    const cps = ucs2.decode(input);
    const out = [];
    for (const c of cps) if (c < 0x80) out.push(String.fromCharCode(c));
    const basicLength = out.length;
    let handled = basicLength;
    if (basicLength) out.push('-');
    let n = initialN, delta = 0, bias = initialBias;
    while (handled < cps.length) {
        let m = 0x7fffffff;
        for (const c of cps) if (c >= n && c < m) m = c;
        if (m - n > Math.floor((0x7fffffff - delta) / (handled + 1))) overflow();
        delta += (m - n) * (handled + 1);
        n = m;
        for (const c of cps) {
            if (c < n && ++delta > 0x7fffffff) overflow();
            if (c === n) {
                let q = delta;
                for (let k = base; ; k += base) {
                    const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
                    if (q < t) break;
                    out.push(String.fromCharCode(digit(t + ((q - t) % (base - t)))));
                    q = Math.floor((q - t) / (base - t));
                }
                out.push(String.fromCharCode(digit(q)));
                bias = adapt(delta, handled + 1, handled === basicLength);
                delta = 0;
                handled++;
            }
        }
        delta++;
        n++;
    }
    return out.join('');
}

const mapDomain = (domain, fn) => {
    const at = domain.lastIndexOf('@');
    const head = at >= 0 ? domain.slice(0, at + 1) : '';
    return head + (at >= 0 ? domain.slice(at + 1) : domain).replace(/[\x2E。．｡]/g, '.').split('.').map(fn).join('.');
};
const toUnicode = (input) => mapDomain(input, (l) => (/^xn--/.test(l) ? decode(l.slice(4).toLowerCase()) : l));
const toASCII = (input) => mapDomain(input, (l) => (/[^\0-\x7F]/.test(l) ? 'xn--' + encode(l) : l));

module.exports = { version: '2.1.0', ucs2, decode, encode, toASCII, toUnicode };
