// TextEncoder, TextDecoder (utf-8, utf-16le, latin1), atob and btoa.
'use strict';

const text = native.text;

class TextEncoder {
    get encoding() { return 'utf-8'; }
    encode(input = '') { return text.encodeUtf8(String(input)); }
    encodeInto(source, destination) {
        const [read, written] = text.encodeUtf8Into(String(source), destination, 0);
        return { read, written };
    }
    get [Symbol.toStringTag]() { return 'TextEncoder'; }
}

const labels = new Map();
for (const l of ['unicode-1-1-utf-8', 'unicode11utf8', 'unicode20utf8', 'utf-8', 'utf8', 'x-unicode20utf8']) labels.set(l, 'utf-8');
for (const l of ['csunicode', 'iso-10646-ucs-2', 'ucs-2', 'unicode', 'unicodefeff', 'utf-16', 'utf-16le']) labels.set(l, 'utf-16le');
for (const l of ['ansi_x3.4-1968', 'ascii', 'cp1252', 'cp819', 'csisolatin1', 'ibm819', 'iso-8859-1', 'iso-ir-100', 'iso8859-1',
    'iso88591', 'iso_8859-1', 'iso_8859-1:1987', 'l1', 'latin1', 'us-ascii', 'windows-1252', 'x-cp1252']) labels.set(l, 'windows-1252');

function rangeError(label) {
    const e = new RangeError(`The "${label}" encoding is not supported`);
    e.code = 'ERR_ENCODING_NOT_SUPPORTED';
    return e;
}

function bytesOf(input) {
    if (input === undefined) return new Uint8Array(0);
    if (input instanceof Uint8Array) return input;
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (input instanceof ArrayBuffer || Object.prototype.toString.call(input) === '[object SharedArrayBuffer]') return new Uint8Array(input);
    const e = new TypeError('The "input" argument must be an instance of ArrayBuffer or ArrayBufferView');
    e.code = 'ERR_INVALID_ARG_TYPE';
    throw e;
}

class TextDecoder {
    constructor(label = 'utf-8', options = {}) {
        const enc = labels.get(String(label).trim().toLowerCase());
        if (!enc) throw rangeError(label);
        this._encoding = enc;
        this._fatal = !!(options && options.fatal);
        this._ignoreBOM = !!(options && options.ignoreBOM);
        this._pending = null;
        this._bomSeen = false;
    }
    get encoding() { return this._encoding; }
    get fatal() { return this._fatal; }
    get ignoreBOM() { return this._ignoreBOM; }
    decode(input, options) {
        const stream = !!(options && options.stream);
        let bytes = bytesOf(input);
        if (this._pending && this._pending.length) {
            const joined = new Uint8Array(this._pending.length + bytes.length);
            joined.set(this._pending, 0);
            joined.set(bytes, this._pending.length);
            bytes = joined;
            this._pending = null;
        }
        let out;
        if (this._encoding === 'utf-8') {
            const r = text.decodeUtf8(bytes, 0, bytes.length, this._fatal, stream);
            if (r === null) {
                const e = new TypeError('The encoded data was not valid for encoding utf-8');
                e.code = 'ERR_ENCODING_INVALID_ENCODED_DATA';
                throw e;
            }
            if (stream) {
                out = r[0];
                this._pending = r[1].length ? r[1] : null;
            } else {
                out = r;
            }
        } else if (this._encoding === 'utf-16le') {
            let n = bytes.length;
            if (stream && n % 2) {
                this._pending = bytes.slice(n - 1);
                n--;
            }
            out = text.decodeUtf16le(bytes, 0, n, true);
            if (!stream && bytes.length % 2) out += '�';
        } else {
            out = decodeWindows1252(bytes);
        }
        if (!this._ignoreBOM && !this._bomSeen && out.length) {
            if (out.charCodeAt(0) === 0xfeff) out = out.slice(1);
            this._bomSeen = true;
        }
        if (!stream) this._bomSeen = false;
        return out;
    }
    get [Symbol.toStringTag]() { return 'TextDecoder'; }
}

// windows-1252 is latin1 but for 0x80-0x9F.
const cp1252 = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
    0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178];
function decodeWindows1252(bytes) {
    let s = text.decodeLatin1(bytes, 0, bytes.length, false);
    if (/[\x80-\x9f]/.test(s)) s = s.replace(/[\x80-\x9f]/g, (c) => String.fromCharCode(cp1252[c.charCodeAt(0) - 0x80]));
    return s;
}

function invalidCharacter(what) {
    const DOMException = require('web/events').DOMException;
    return new DOMException(what, 'InvalidCharacterError');
}

function btoa(data) {
    if (arguments.length === 0) throw new TypeError('btoa requires 1 argument');
    const s = String(data);
    for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 255) throw invalidCharacter('Invalid character');
    const bytes = text.encodeLatin1(s);
    return text.encodeBase64(bytes, 0, bytes.length, false);
}

function atob(data) {
    if (arguments.length === 0) throw new TypeError('atob requires 1 argument');
    let s = String(data).replace(/[\t\n\f\r ]/g, '');
    if (s.length % 4 === 0) s = s.replace(/==?$/, '');
    if (s.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(s)) throw invalidCharacter('The string to be decoded is not correctly encoded.');
    const bytes = text.decodeBase64(s);
    return text.decodeLatin1(bytes, 0, bytes.length, false);
}

module.exports = { TextEncoder, TextDecoder, atob, btoa };
