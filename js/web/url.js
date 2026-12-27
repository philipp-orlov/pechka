// URL and URLSearchParams per the WHATWG URL standard: the basic parser's state machine, special schemes, IPv4 and IPv6
// hosts, the percent-encode sets. Domain names are lower-cased; punycode (IDNA) is applied to non-ASCII labels.
'use strict';

const special = { 'ftp:': 21, 'file:': null, 'http:': 80, 'https:': 443, 'ws:': 80, 'wss:': 443 };
const isSpecialScheme = (s) => Object.prototype.hasOwnProperty.call(special, s);

const C0 = (c) => c <= 0x1f || c > 0x7e;
const fragmentSet = (c) => C0(c) || c === 0x20 || c === 0x22 || c === 0x3c || c === 0x3e || c === 0x60;
const querySet = (c) => C0(c) || c === 0x20 || c === 0x22 || c === 0x23 || c === 0x3c || c === 0x3e;
const specialQuerySet = (c) => querySet(c) || c === 0x27;
const pathSet = (c) => querySet(c) || c === 0x3f || c === 0x5e || c === 0x60 || c === 0x7b || c === 0x7d;
const userinfoSet = (c) => pathSet(c) || c === 0x2f || c === 0x3a || c === 0x3b || c === 0x3d || c === 0x40 || (c >= 0x5b && c <= 0x5d) || c === 0x7c;
const componentSet = (c) => userinfoSet(c) || (c >= 0x24 && c <= 0x26) || c === 0x2b || c === 0x2c;
const formSet = (c) => componentSet(c) || c === 0x21 || (c >= 0x27 && c <= 0x29) || c === 0x7e;

const encoder = { encode: (s) => native.text.encodeUtf8(s) };

function percentEncode(str, set, spaceAsPlus = false) {
    let out = '';
    for (const ch of str) {
        const c = ch.codePointAt(0);
        if (spaceAsPlus && c === 0x20) { out += '+'; continue; }
        if (c < 0x80 && !set(c)) { out += ch; continue; }
        for (const b of encoder.encode(ch)) out += '%' + (b < 16 ? '0' : '') + b.toString(16).toUpperCase();
    }
    return out;
}

function percentDecodeBytes(str) {
    const bytes = encoder.encode(str);
    const out = [];
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        if (b === 0x25 && i + 2 < bytes.length && isHex(bytes[i + 1]) && isHex(bytes[i + 2])) {
            out.push(parseInt(String.fromCharCode(bytes[i + 1], bytes[i + 2]), 16));
            i += 2;
        } else {
            out.push(b);
        }
    }
    return new Uint8Array(out);
}
const isHex = (b) => (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x46) || (b >= 0x61 && b <= 0x66);
function percentDecode(str) {
    const bytes = percentDecodeBytes(str);
    return native.text.decodeUtf8(bytes, 0, bytes.length, false, false);
}

const isAlpha = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
const isDigit = (c) => c >= '0' && c <= '9';
const isWindowsDriveLetter = (s, normalizedOnly) => s.length === 2 && isAlpha(s[0]) && (s[1] === ':' || (!normalizedOnly && s[1] === '|'));
const startsWithDriveLetter = (s, i) =>
    s.length - i >= 2 && isWindowsDriveLetter(s[i] + s[i + 1]) && (s.length - i === 2 || '/\\?#'.includes(s[i + 2]));

function failure(input) {
    const e = new TypeError(`Invalid URL: ${input}`);
    e.code = 'ERR_INVALID_URL';
    e.input = input;
    return e;
}

// ---- hosts ----
function parseIPv4Number(s) {
    if (s === '') return NaN;
    let radix = 10;
    if (s.length >= 2 && s[0] === '0' && (s[1] === 'x' || s[1] === 'X')) { s = s.slice(2); radix = 16; }
    else if (s.length >= 2 && s[0] === '0') { s = s.slice(1); radix = 8; }
    if (s === '') return 0;
    const re = radix === 10 ? /^[0-9]+$/ : radix === 16 ? /^[0-9a-fA-F]+$/ : /^[0-7]+$/;
    if (!re.test(s)) return NaN;
    return parseInt(s, radix);
}
function endsInNumber(host) {
    const parts = host.split('.');
    if (parts[parts.length - 1] === '') {
        if (parts.length === 1) return false;
        parts.pop();
    }
    const last = parts[parts.length - 1];
    if (last !== '' && /^[0-9]+$/.test(last)) return true;
    return !Number.isNaN(parseIPv4Number(last));
}
function parseIPv4(input) {
    const parts = input.split('.');
    if (parts[parts.length - 1] === '' && parts.length > 1) parts.pop();
    if (parts.length > 4) return null;
    const nums = [];
    for (const p of parts) {
        const n = parseIPv4Number(p);
        if (Number.isNaN(n)) return null;
        nums.push(n);
    }
    for (let i = 0; i < nums.length - 1; i++) if (nums[i] > 255) return null;
    if (nums[nums.length - 1] >= 256 ** (5 - nums.length)) return null;
    let ipv4 = nums[nums.length - 1];
    for (let i = 0; i < nums.length - 1; i++) ipv4 += nums[i] * 256 ** (3 - i);
    return ipv4;
}
function serializeIPv4(n) {
    const out = [];
    for (let i = 0; i < 4; i++) { out.unshift(String(n % 256)); n = Math.floor(n / 256); }
    return out.join('.');
}
function parseIPv6(input) {
    const address = [0, 0, 0, 0, 0, 0, 0, 0];
    let pieceIndex = 0, compress = null, pointer = 0;
    const c = () => input[pointer];
    if (c() === ':') {
        if (input[1] !== ':') return null;
        pointer += 2;
        compress = ++pieceIndex;
    }
    while (c() !== undefined) {
        if (pieceIndex === 8) return null;
        if (c() === ':') {
            if (compress !== null) return null;
            pointer++;
            compress = ++pieceIndex;
            continue;
        }
        let value = 0, length = 0;
        while (length < 4 && c() !== undefined && /[0-9a-fA-F]/.test(c())) {
            value = value * 16 + parseInt(c(), 16);
            pointer++;
            length++;
        }
        if (c() === '.') {
            if (length === 0) return null;
            pointer -= length;
            if (pieceIndex > 6) return null;
            let numbersSeen = 0;
            while (c() !== undefined) {
                let ipv4Piece = null;
                if (numbersSeen > 0) {
                    if (c() === '.' && numbersSeen < 4) pointer++;
                    else return null;
                }
                if (c() === undefined || !isDigit(c())) return null;
                while (c() !== undefined && isDigit(c())) {
                    const n = parseInt(c(), 10);
                    if (ipv4Piece === null) ipv4Piece = n;
                    else if (ipv4Piece === 0) return null;
                    else ipv4Piece = ipv4Piece * 10 + n;
                    if (ipv4Piece > 255) return null;
                    pointer++;
                }
                address[pieceIndex] = address[pieceIndex] * 256 + ipv4Piece;
                numbersSeen++;
                if (numbersSeen === 2 || numbersSeen === 4) pieceIndex++;
            }
            if (numbersSeen !== 4) return null;
            break;
        } else if (c() === ':') {
            pointer++;
            if (c() === undefined) return null;
        } else if (c() !== undefined) {
            return null;
        }
        address[pieceIndex++] = value;
    }
    if (compress !== null) {
        let swaps = pieceIndex - compress;
        pieceIndex = 7;
        while (pieceIndex !== 0 && swaps > 0) {
            const t = address[compress + swaps - 1];
            address[compress + swaps - 1] = address[pieceIndex];
            address[pieceIndex] = t;
            pieceIndex--;
            swaps--;
        }
    } else if (pieceIndex !== 8) {
        return null;
    }
    return address;
}
function serializeIPv6(a) {
    let best = -1, bestLen = 1;
    for (let i = 0; i < 8;) {
        if (a[i] !== 0) { i++; continue; }
        let j = i;
        while (j < 8 && a[j] === 0) j++;
        if (j - i > bestLen) { best = i; bestLen = j - i; }
        i = j;
    }
    let out = '';
    let ignore0 = false;
    for (let i = 0; i < 8; i++) {
        if (ignore0 && a[i] === 0) continue;
        ignore0 = false;
        if (best === i) {
            out += i === 0 ? '::' : ':';
            ignore0 = true;
            continue;
        }
        out += a[i].toString(16);
        if (i !== 7) out += ':';
    }
    return '[' + out + ']';
}
const forbiddenHost = /[\x00\t\n\r #/:<>?@[\\\]^|]/;
const forbiddenDomain = /[\x00-\x1f\t\n\r #%/:<>?@[\\\]^|\x7f]/;
function parseHost(input, isNotSpecial) {
    if (input.startsWith('[')) {
        if (!input.endsWith(']')) return null;
        const a = parseIPv6(input.slice(1, -1));
        return a ? serializeIPv6(a) : null;
    }
    if (isNotSpecial) {
        if (forbiddenHost.test(input)) return null;
        return percentEncode(input, C0);
    }
    const domain = percentDecode(input);
    let ascii = domainToASCII(domain);
    if (ascii === null || ascii === '' || forbiddenDomain.test(ascii)) return null;
    if (endsInNumber(ascii)) {
        const v4 = parseIPv4(ascii);
        return v4 === null ? null : serializeIPv4(v4);
    }
    return ascii;
}
function domainToASCII(domain) {
    const lower = domain.toLowerCase().replace(/[。．｡]/g, '.');
    if (/^[\x00-\x7f]*$/.test(lower)) return lower;
    try {
        return lower.split('.').map((l) => (/^[\x00-\x7f]*$/.test(l) ? l : 'xn--' + require('node/punycode').encode(l.normalize('NFC')))).join('.');
    } catch {
        return null;
    }
}

// ---- the basic parser ----
function parse(input, base, url, stateOverride) {
    if (!url) {
        url = { scheme: '', username: '', password: '', host: null, port: null, path: [], opaque: null, query: null, fragment: null };
        input = input.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '');
    }
    input = input.replace(/[\t\n\r]/g, '');
    let state = stateOverride || 'scheme start';
    let buffer = '';
    let atSign = false, insideBrackets = false, passwordToken = false;
    const chars = Array.from(input);
    for (let pointer = 0; pointer <= chars.length; pointer++) {
        const c = chars[pointer];  // undefined: end of input
        switch (state) {
            case 'scheme start':
                if (c !== undefined && isAlpha(c)) { buffer += c.toLowerCase(); state = 'scheme'; }
                else if (!stateOverride) { state = 'no scheme'; pointer--; }
                else return null;
                break;
            case 'scheme':
                if (c !== undefined && (isAlpha(c) || isDigit(c) || c === '+' || c === '-' || c === '.')) {
                    buffer += c.toLowerCase();
                } else if (c === ':') {
                    if (stateOverride) {
                        if (isSpecialScheme(url.scheme) !== isSpecialScheme(buffer + ':')) return url;
                        if ((url.username || url.password || url.port !== null) && buffer === 'file') return url;
                        if (url.scheme === 'file:' && (url.host === '' || url.host === null)) return url;
                    }
                    url.scheme = buffer + ':';
                    if (stateOverride) {
                        if (url.port === special[url.scheme]) url.port = null;
                        return url;
                    }
                    buffer = '';
                    if (url.scheme === 'file:') state = 'file';
                    else if (isSpecialScheme(url.scheme) && base && base.scheme === url.scheme) state = 'special relative or authority';
                    else if (isSpecialScheme(url.scheme)) state = 'special authority slashes';
                    else if (chars[pointer + 1] === '/') { state = 'path or authority'; pointer++; }
                    else { url.opaque = ''; state = 'opaque path'; }
                } else if (!stateOverride) {
                    buffer = ''; state = 'no scheme'; pointer = -1;
                } else return null;
                break;
            case 'no scheme':
                if (!base || (base.opaque !== null && c !== '#')) return null;
                if (base.opaque !== null && c === '#') {
                    url.scheme = base.scheme; url.path = base.path.slice(); url.opaque = base.opaque; url.query = base.query; url.fragment = ''; state = 'fragment';
                } else if (base.scheme !== 'file:') { state = 'relative'; pointer--; }
                else { state = 'file'; pointer--; }
                break;
            case 'special relative or authority':
                if (c === '/' && chars[pointer + 1] === '/') { state = 'special authority ignore slashes'; pointer++; }
                else { state = 'relative'; pointer--; }
                break;
            case 'path or authority':
                if (c === '/') state = 'authority';
                else { state = 'path'; pointer--; }
                break;
            case 'relative':
                url.scheme = base.scheme;
                if (c === '/') state = 'relative slash';
                else if (isSpecialScheme(url.scheme) && c === '\\') state = 'relative slash';
                else {
                    url.username = base.username; url.password = base.password; url.host = base.host; url.port = base.port;
                    url.path = base.path.slice(); url.query = base.query;
                    if (c === '?') { url.query = ''; state = 'query'; }
                    else if (c === '#') { url.fragment = ''; state = 'fragment'; }
                    else if (c !== undefined) { url.query = null; url.path.pop(); state = 'path'; pointer--; }
                }
                break;
            case 'relative slash':
                if (isSpecialScheme(url.scheme) && (c === '/' || c === '\\')) state = 'special authority ignore slashes';
                else if (c === '/') state = 'authority';
                else {
                    url.username = base.username; url.password = base.password; url.host = base.host; url.port = base.port;
                    state = 'path'; pointer--;
                }
                break;
            case 'special authority slashes':
                if (c === '/' && chars[pointer + 1] === '/') { state = 'special authority ignore slashes'; pointer++; }
                else { state = 'special authority ignore slashes'; pointer--; }
                break;
            case 'special authority ignore slashes':
                if (c !== '/' && c !== '\\') { state = 'authority'; pointer--; }
                break;
            case 'authority':
                if (c === '@') {
                    if (atSign) buffer = '%40' + buffer;
                    atSign = true;
                    for (const ch of buffer) {
                        if (ch === ':' && !passwordToken) { passwordToken = true; continue; }
                        const enc = percentEncode(ch, userinfoSet);
                        if (passwordToken) url.password += enc;
                        else url.username += enc;
                    }
                    buffer = '';
                } else if (c === undefined || c === '/' || c === '?' || c === '#' || (isSpecialScheme(url.scheme) && c === '\\')) {
                    if (atSign && buffer === '') return null;
                    pointer -= Array.from(buffer).length + 1;
                    buffer = '';
                    state = 'host';
                } else buffer += c;
                break;
            case 'host':
            case 'hostname':
                if (stateOverride && url.scheme === 'file:') { pointer--; state = 'file host'; }
                else if (c === ':' && !insideBrackets) {
                    if (buffer === '') return null;
                    if (stateOverride === 'hostname') return null;
                    const host = parseHost(buffer, !isSpecialScheme(url.scheme));
                    if (host === null) return null;
                    url.host = host; buffer = ''; state = 'port';
                } else if (c === undefined || c === '/' || c === '?' || c === '#' || (isSpecialScheme(url.scheme) && c === '\\')) {
                    pointer--;
                    if (isSpecialScheme(url.scheme) && buffer === '') return null;
                    if (stateOverride && buffer === '' && (url.username || url.password || url.port !== null)) return url;
                    const host = parseHost(buffer, !isSpecialScheme(url.scheme));
                    if (host === null) return null;
                    url.host = host; buffer = ''; state = 'path start';
                    if (stateOverride) return url;
                } else {
                    if (c === '[') insideBrackets = true;
                    if (c === ']') insideBrackets = false;
                    buffer += c;
                }
                break;
            case 'port':
                if (c !== undefined && isDigit(c)) buffer += c;
                else if (c === undefined || c === '/' || c === '?' || c === '#' || (isSpecialScheme(url.scheme) && c === '\\') || stateOverride) {
                    if (buffer !== '') {
                        const port = parseInt(buffer, 10);
                        if (port > 65535) return null;
                        url.port = port === special[url.scheme] ? null : port;
                        buffer = '';
                    }
                    if (stateOverride) return url;
                    state = 'path start'; pointer--;
                } else return null;
                break;
            case 'file':
                url.scheme = 'file:';
                url.host = '';
                if (c === '/' || c === '\\') state = 'file slash';
                else if (base && base.scheme === 'file:') {
                    url.host = base.host; url.path = base.path.slice(); url.query = base.query;
                    if (c === '?') { url.query = ''; state = 'query'; }
                    else if (c === '#') { url.fragment = ''; state = 'fragment'; }
                    else if (c !== undefined) {
                        url.query = null;
                        if (!startsWithDriveLetter(chars.join(''), pointer)) shortenPath(url);
                        else url.path = [];
                        state = 'path'; pointer--;
                    }
                } else { state = 'path'; pointer--; }
                break;
            case 'file slash':
                if (c === '/' || c === '\\') state = 'file host';
                else {
                    if (base && base.scheme === 'file:') {
                        url.host = base.host;
                        if (!startsWithDriveLetter(chars.join(''), pointer) && base.path[0] && isWindowsDriveLetter(base.path[0], true)) url.path.push(base.path[0]);
                    }
                    state = 'path'; pointer--;
                }
                break;
            case 'file host':
                if (c === undefined || c === '/' || c === '\\' || c === '?' || c === '#') {
                    pointer--;
                    if (!stateOverride && isWindowsDriveLetter(buffer)) state = 'path';
                    else if (buffer === '') {
                        url.host = '';
                        if (stateOverride) return url;
                        state = 'path start';
                    } else {
                        let host = parseHost(buffer, false);
                        if (host === null) return null;
                        if (host === 'localhost') host = '';
                        url.host = host;
                        if (stateOverride) return url;
                        buffer = ''; state = 'path start';
                    }
                } else buffer += c;
                break;
            case 'path start':
                if (isSpecialScheme(url.scheme)) {
                    state = 'path';
                    if (c !== '/' && c !== '\\') pointer--;
                } else if (!stateOverride && c === '?') { url.query = ''; state = 'query'; }
                else if (!stateOverride && c === '#') { url.fragment = ''; state = 'fragment'; }
                else if (c !== undefined) { state = 'path'; if (c !== '/') pointer--; }
                else if (stateOverride && url.host === null) url.path.push('');
                break;
            case 'path':
                if (c === undefined || c === '/' || (isSpecialScheme(url.scheme) && c === '\\') || (!stateOverride && (c === '?' || c === '#'))) {
                    const lower = buffer.toLowerCase();
                    if (lower === '..' || lower === '.%2e' || lower === '%2e.' || lower === '%2e%2e') {
                        shortenPath(url);
                        if (c !== '/' && !(isSpecialScheme(url.scheme) && c === '\\')) url.path.push('');
                    } else if ((lower === '.' || lower === '%2e') && c !== '/' && !(isSpecialScheme(url.scheme) && c === '\\')) {
                        url.path.push('');
                    } else if (lower !== '.' && lower !== '%2e') {
                        if (url.scheme === 'file:' && url.path.length === 0 && isWindowsDriveLetter(buffer)) buffer = buffer[0] + ':';
                        url.path.push(buffer);
                    }
                    buffer = '';
                    if (c === '?') { url.query = ''; state = 'query'; }
                    if (c === '#') { url.fragment = ''; state = 'fragment'; }
                } else buffer += percentEncode(c, pathSet);
                break;
            case 'opaque path':
                if (c === '?') { url.query = ''; state = 'query'; }
                else if (c === '#') { url.fragment = ''; state = 'fragment'; }
                else if (c !== undefined) url.opaque += percentEncode(c, C0);
                break;
            case 'query':
                if ((!stateOverride && c === '#') || c === undefined) {
                    url.query += percentEncode(buffer, isSpecialScheme(url.scheme) ? specialQuerySet : querySet);
                    buffer = '';
                    if (c === '#') { url.fragment = ''; state = 'fragment'; }
                } else buffer += c;
                break;
            case 'fragment':
                if (c !== undefined) url.fragment += percentEncode(c, fragmentSet);
                break;
        }
    }
    return url;
}
function shortenPath(url) {
    if (url.scheme === 'file:' && url.path.length === 1 && isWindowsDriveLetter(url.path[0], true)) return;
    url.path.pop();
}

function serializePath(u) {
    if (u.opaque !== null) return u.opaque;
    if (u.pathText) return u.pathText;  // the fast path's, while no setter has run
    let out = '';
    if (u.host === null && u.path.length > 1 && u.path[0] === '') out += '/.';
    for (const seg of u.path) out += '/' + seg;
    return out;
}
function serialize(u, excludeFragment) {
    let out = u.scheme;
    if (u.host !== null) {
        out += '//';
        if (u.username || u.password) {
            out += u.username;
            if (u.password) out += ':' + u.password;
            out += '@';
        }
        out += u.host;
        if (u.port !== null) out += ':' + u.port;
    }
    out += serializePath(u);
    if (u.query !== null) out += '?' + u.query;
    if (!excludeFragment && u.fragment !== null) out += '#' + u.fragment;
    return out;
}

const kUrl = Symbol('url');
const kSearchParams = Symbol('searchParams');

// The common absolute URL (http, https, ws, wss; a lower-case or upper-case ASCII host name or a plain IPv4 address; a
// path, query and fragment of characters none of the encode sets touch, without dot segments): the record the basic
// parser would make, made by one regular expression. Anything else goes to the parser.
const kDotSegment = /(^|\/)(\.|%2e){1,2}(\/|$)/i;
const kIPv4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
// Character classes of the fast path, as bits by code: 1 host label, 2 path, 4 query, 8 fragment.
// (Written out, as a loop would run at the start of every program with a URL.) Letters and digits have all four, `-` too,
// ._~!$&()*+,;=:@%/ 2, 4 and 8, ' 2 and 8, ? 4 and 8, # 8.
const kChars = Uint8Array.fromHex(
    '0000000000000000000000000000000000000000000000000000000000000000' +
    '000e00080e0e0e0a0e0e0e0e0e0f0e0e0f0f0f0f0f0f0f0f0f0f0e0e000e000c' +
    '0e0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f000000000e' +
    '000f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0000000e00');
const kSchemes = { http: 'http:', https: 'https:', ws: 'ws:', wss: 'wss:' };

/// A URL that needs none of the parser's rules: an http, https, ws or wss scheme in lower case, a host of letters,
/// digits and hyphens, an optional port, and a path, query and fragment of characters that stay as they are. Anything
/// else (null) goes to the parser.
function fastParse(input) {
    const n = input.length;
    let i = input.indexOf('://');
    if (i < 2 || i > 5) return null;
    const scheme = kSchemes[input.slice(0, i)];
    if (scheme === undefined) return null;
    i += 3;
    // The host: labels of [A-Za-z0-9-], one dot between.
    const hostStart = i;
    let lastLabel = i;
    for (; i < n; i++) {
        const c = input.charCodeAt(i);
        if (c < 128 && (kChars[c] & 1)) continue;
        if (c === 0x2e && i > lastLabel) { lastLabel = i + 1; continue; }
        break;
    }
    if (i === lastLabel) return null;  // an empty label (or no host)
    let host = input.slice(hostStart, i).toLowerCase();
    // A host that ends in a number is an IPv4 address: only the canonical dotted form is taken as it is.
    const last = host.slice(lastLabel - hostStart);
    const c0 = last.charCodeAt(0);
    if (c0 >= 0x30 && c0 <= 0x39 && /^(\d+|0x[0-9a-f]*)$/.test(last) && !kIPv4.test(host)) return null;
    if (host.includes('xn--') && /(^|\.)xn--/.test(host)) return null;  // punycode labels are checked by the parser
    let port = null;
    if (input.charCodeAt(i) === 0x3a) {
        const portStart = ++i;
        while (i < n && i - portStart < 6) {
            const c = input.charCodeAt(i);
            if (c < 0x30 || c > 0x39) break;
            i++;
        }
        if (i === portStart || i - portStart > 5) return null;
        const p = Number(input.slice(portStart, i));
        if (p > 65535) return null;
        port = p === special[scheme] ? null : p;
    }
    let pathText = '/';
    if (input.charCodeAt(i) === 0x2f) {
        const start = i;
        while (++i < n) {
            const c = input.charCodeAt(i);
            if (!(c < 128 && (kChars[c] & 2))) break;
        }
        pathText = input.slice(start, i);
        if ((pathText.includes('.') || pathText.includes('%')) && kDotSegment.test(pathText)) return null;
    }
    let query = null, fragment = null;
    if (input.charCodeAt(i) === 0x3f) {
        const start = i + 1;
        while (++i < n) {
            const c = input.charCodeAt(i);
            if (!(c < 128 && (kChars[c] & 4))) break;
        }
        query = input.slice(start, i);
    }
    if (input.charCodeAt(i) === 0x23) {
        const start = i + 1;
        while (++i < n) {
            const c = input.charCodeAt(i);
            if (!(c < 128 && (kChars[c] & 8))) break;
        }
        fragment = input.slice(start, i);
    }
    if (i !== n) return null;
    const rest = pathText.slice(1);
    return {
        scheme, username: '', password: '', host, port, path: rest.includes('/') ? rest.split('/') : [rest], opaque: null,
        query, fragment, pathText,
    };
}

// The last URL the fast path took, and what it made of it: a server parses the same text request after request.
let lastInput = null, lastRecord = null;
const copyRecord = (u) => ({
    scheme: u.scheme, username: '', password: '', host: u.host, port: u.port, path: u.path.slice(), opaque: null, query: u.query,
    fragment: u.fragment, pathText: u.pathText,
});
function fastParseCached(input) {
    if (input === lastInput) return copyRecord(lastRecord);
    const u = fastParse(input);
    if (u !== null) {
        lastInput = input;
        lastRecord = copyRecord(u);
    }
    return u;
}

class URL {
    constructor(input, base) {
        input = String(input);
        let b = null;
        if (base !== undefined) {
            b = parse(String(base), null);
            if (!b) throw failure(String(base));
        }
        const u = (b === null && fastParseCached(input)) || parse(input, b);
        if (!u) throw failure(input);
        this[kUrl] = u;
        this[kSearchParams] = null;
    }
    static canParse(input, base) {
        try { new URL(input, base); return true; } catch { return false; }
    }
    static parse(input, base) {
        try { return new URL(input, base); } catch { return null; }
    }
    static createObjectURL(blob) { return require('web/blob_urls').createObjectURL(blob); }
    static revokeObjectURL(url) { require('web/blob_urls').revokeObjectURL(url); }
    get href() { return serialize(this[kUrl]); }
    set href(v) {
        const u = parse(String(v), null);
        if (!u) throw failure(String(v));
        this[kUrl] = u;
        if (this[kSearchParams]) this[kSearchParams]._update(u.query || '');
    }
    get origin() {
        const u = this[kUrl];
        if (u.scheme === 'blob:') {
            try { return new URL(serializePath(u)).origin; } catch { return 'null'; }
        }
        if (u.scheme === 'file:' || !isSpecialScheme(u.scheme)) return 'null';
        return `${u.scheme}//${u.host}${u.port !== null ? ':' + u.port : ''}`;
    }
    get protocol() { return this[kUrl].scheme; }
    set protocol(v) {
        const u = this[kUrl];
        u.pathText = '';
        parse(String(v) + ':', null, u, 'scheme start');
    }
    get username() { return this[kUrl].username; }
    set username(v) {
        const u = this[kUrl];
        if (u.host === null || u.host === '' || u.scheme === 'file:') return;
        u.username = percentEncode(String(v), userinfoSet);
    }
    get password() { return this[kUrl].password; }
    set password(v) {
        const u = this[kUrl];
        if (u.host === null || u.host === '' || u.scheme === 'file:') return;
        u.password = percentEncode(String(v), userinfoSet);
    }
    get host() {
        const u = this[kUrl];
        if (u.host === null) return '';
        return u.port === null ? u.host : `${u.host}:${u.port}`;
    }
    set host(v) {
        const u = this[kUrl];
        u.pathText = '';  // the path may change
        if (u.opaque !== null) return;
        const copy = Object.assign({}, u, { path: u.path.slice() });
        if (parse(String(v), null, copy, 'host')) Object.assign(u, copy);
    }
    get hostname() { const h = this[kUrl].host; return h === null ? '' : h; }
    set hostname(v) {
        const u = this[kUrl];
        u.pathText = '';  // the path may change
        if (u.opaque !== null) return;
        const copy = Object.assign({}, u, { path: u.path.slice() });
        if (parse(String(v), null, copy, 'hostname')) Object.assign(u, copy);
    }
    get port() { const p = this[kUrl].port; return p === null ? '' : String(p); }
    set port(v) {
        const u = this[kUrl];
        u.pathText = '';  // the path may change
        if (u.host === null || u.host === '' || u.scheme === 'file:') return;
        v = String(v);
        if (v === '') { u.port = null; return; }
        parse(v, null, u, 'port');
    }
    get pathname() { return serializePath(this[kUrl]); }
    set pathname(v) {
        const u = this[kUrl];
        u.pathText = '';  // the path may change
        if (u.opaque !== null) return;
        u.path = [];
        parse(String(v), null, u, 'path start');
    }
    get search() { const q = this[kUrl].query; return q === null || q === '' ? '' : '?' + q; }
    set search(v) {
        const u = this[kUrl];
        u.pathText = '';  // the path may change
        v = String(v);
        if (v === '') { u.query = null; if (this[kSearchParams]) this[kSearchParams]._update(''); return; }
        if (v[0] === '?') v = v.slice(1);
        u.query = '';
        parse(v, null, u, 'query');
        if (this[kSearchParams]) this[kSearchParams]._update(u.query);
    }
    get searchParams() {
        if (!this[kSearchParams]) {
            this[kSearchParams] = new URLSearchParams(this[kUrl].query || '');
            this[kSearchParams]._url = this;
        }
        return this[kSearchParams];
    }
    get hash() { const f = this[kUrl].fragment; return f === null || f === '' ? '' : '#' + f; }
    set hash(v) {
        const u = this[kUrl];
        u.pathText = '';  // the path may change
        v = String(v);
        if (v === '') { u.fragment = null; return; }
        if (v[0] === '#') v = v.slice(1);
        u.fragment = '';
        parse(v, null, u, 'fragment');
    }
    toString() { return this.href; }
    toJSON() { return this.href; }
    get [Symbol.toStringTag]() { return 'URL'; }
    [Symbol.for('nodejs.util.inspect.custom')](depth, options, inspect) {
        const obj = { href: this.href, origin: this.origin, protocol: this.protocol, username: this.username, password: this.password,
            host: this.host, hostname: this.hostname, port: this.port, pathname: this.pathname, hash: this.hash, search: this.search,
            searchParams: this.searchParams };
        return 'URL ' + inspect(obj, options).replace(/^\{/, '{');
    }
}

// ---- URLSearchParams ----
function parseForm(input) {
    const out = [];
    for (const seq of input.split('&')) {
        if (!seq) continue;
        const i = seq.indexOf('=');
        const name = i >= 0 ? seq.slice(0, i) : seq;
        const value = i >= 0 ? seq.slice(i + 1) : '';
        out.push([percentDecode(name.replace(/\+/g, ' ')), percentDecode(value.replace(/\+/g, ' '))]);
    }
    return out;
}
function serializeForm(list) {
    return list.map(([k, v]) => percentEncode(k, formSet, true) + '=' + percentEncode(v, formSet, true)).join('&');
}

class URLSearchParams {
    constructor(init = '') {
        this._list = [];
        this._url = null;
        if (init instanceof URLSearchParams) {
            this._list = init._list.map((p) => p.slice());
        } else if (init !== null && typeof init === 'object') {
            if (typeof init[Symbol.iterator] === 'function') {
                for (const pair of init) {
                    const p = Array.from(pair);
                    if (p.length !== 2) throw new TypeError('Each query pair must be an iterable [name, value] tuple');
                    this._list.push([String(p[0]), String(p[1])]);
                }
            } else {
                for (const k of Object.keys(init)) this._list.push([k, String(init[k])]);
            }
        } else {
            init = String(init);
            if (init[0] === '?') init = init.slice(1);
            this._list = parseForm(init);
        }
    }
    _update(query) { this._list = parseForm(query); }
    _commit() {
        if (!this._url) return;
        const s = serializeForm(this._list);
        this._url[kUrl].query = s === '' ? null : s;
    }
    get size() { return this._list.length; }
    // Bun's two: the count again, and the pairs as an object (a name given twice has an array).
    get length() { return this._list.length; }
    toJSON() {
        const out = {};
        for (const [k, v] of this._list) out[k] = k in out ? [].concat(out[k], v) : v;
        return out;
    }
    append(name, value) { this._list.push([String(name), String(value)]); this._commit(); }
    delete(name, value) {
        name = String(name);
        this._list = this._list.filter(([k, v]) => !(k === name && (value === undefined || v === String(value))));
        this._commit();
    }
    get(name) { name = String(name); const p = this._list.find(([k]) => k === name); return p ? p[1] : null; }
    getAll(name) { name = String(name); return this._list.filter(([k]) => k === name).map((p) => p[1]); }
    has(name, value) { name = String(name); return this._list.some(([k, v]) => k === name && (value === undefined || v === String(value))); }
    set(name, value) {
        name = String(name); value = String(value);
        const i = this._list.findIndex(([k]) => k === name);
        if (i < 0) this._list.push([name, value]);
        else {
            this._list[i][1] = value;
            this._list = this._list.filter(([k], j) => j <= i || k !== name);
        }
        this._commit();
    }
    sort() {
        const codeUnits = (s) => s;
        this._list = this._list.map((p, i) => [p, i]).sort((a, b) => (codeUnits(a[0][0]) < codeUnits(b[0][0]) ? -1 : codeUnits(a[0][0]) > codeUnits(b[0][0]) ? 1 : a[1] - b[1])).map((x) => x[0]);
        this._commit();
    }
    forEach(cb, thisArg) { for (const [k, v] of this._list) cb.call(thisArg, v, k, this); }
    keys() { return this._list.map((p) => p[0])[Symbol.iterator](); }
    values() { return this._list.map((p) => p[1])[Symbol.iterator](); }
    entries() { return this._list.map((p) => p.slice())[Symbol.iterator](); }
    [Symbol.iterator]() { return this.entries(); }
    toString() { return serializeForm(this._list); }
    get [Symbol.toStringTag]() { return 'URLSearchParams'; }
    [Symbol.for('nodejs.util.inspect.custom')](depth, options, inspect) {
        if (this._list.length === 0) return 'URLSearchParams {}';
        return `URLSearchParams { ${this._list.map(([k, v]) => `${inspect(k)} => ${inspect(v)}`).join(', ')} }`;
    }
}

module.exports = { URL, URLSearchParams, domainToASCII, percentDecode, fastParse, parse };
