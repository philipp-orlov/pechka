// TextEncoder, TextDecoder (utf-8, utf-16le, latin1), atob and btoa.
'use strict';

const text = native.text;
const few = native.few;  // functions of the engine for short ASCII text: undefined for any other
const bytesProto = Uint8Array.prototype;

class TextEncoder {
    get encoding() { return 'utf-8'; }
    encode(input = '') { return few.encode(input, bytesProto) ?? text.encodeUtf8(String(input)); }
    encodeInto(source, destination) {
        const s = String(source);
        const n = few.write(s, destination, 0, destination.length);
        if (n !== undefined) return { read: n, written: n };
        const r = text.encodeUtf8Into(s, destination, 0);
        return typeof r === 'number' ? { read: s.length, written: r } : { read: r[0], written: r[1] };
    }
    get [Symbol.toStringTag]() { return 'TextEncoder'; }
}

/// The encoding of a label, or undefined: the most common ones here, the others in a module of their own.
function encodingOf(label) {
    const l = label.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '').toLowerCase();
    return l === 'utf-8' || l === 'utf8' ? 'utf-8' : require('web/encoding_labels').encodingOf(l);
}

function rangeError(label) {
    const e = new RangeError(`Unsupported encoding label "${label}"`);
    e.code = 'ERR_ENCODING_NOT_SUPPORTED';
    return e;
}

function invalidData(encoding) {
    const e = new TypeError('The encoded data was not valid for encoding ' + encoding);
    e.code = 'ERR_ENCODING_INVALID_ENCODED_DATA';
    return e;
}

function bytesOf(input) {
    if (input === undefined) return new Uint8Array(0);
    if (input instanceof Uint8Array) return input;
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (input instanceof ArrayBuffer || Object.prototype.toString.call(input) === '[object SharedArrayBuffer]') return new Uint8Array(input);
    const e = new TypeError('TextDecoder.decode expects an ArrayBuffer or TypedArray');
    e.code = 'ERR_INVALID_ARG_TYPE';
    throw e;
}

class TextDecoder {
    constructor(label = 'utf-8', options = {}) {
        const enc = encodingOf(String(label));
        if (!enc) throw rangeError(label);
        if (options !== null && typeof options !== 'object') throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('options', 'object', options);
        this._encoding = enc;
        this._fatal = !!(options && options.fatal);
        this._ignoreBOM = !!(options && options.ignoreBOM);
        this._legacy = enc === 'utf-8' || enc === 'windows-1252' ? -1 : text.legacyEncoding(enc);
        this._state = this._legacy < 0 ? null : new Uint8Array(8);
        this._pending = null;
        this._bomSeen = false;
    }
    get encoding() { return this._encoding; }
    get fatal() { return this._fatal; }
    get ignoreBOM() { return this._ignoreBOM; }
    decode(input, options) {
        if (options === undefined && this._pending === null && this._encoding === 'utf-8' && input instanceof Uint8Array) {
            const s = few.text(input, 0, input.length);
            if (s !== undefined) { this._bomSeen = false; return s; }
        }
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
                if (!stream) this._bomSeen = false;
                throw invalidData('utf-8');
            }
            if (stream) {
                out = r[0];
                this._pending = r[1].length ? r[1] : null;
            } else {
                out = r;
            }
        } else if (this._legacy >= 0) {
            out = text.decodeLegacy(bytes, 0, bytes.length, this._legacy, this._fatal, !stream, this._state);
            if (!stream) this._state.fill(0);
            if (out === null) {
                if (!stream) this._bomSeen = false;
                throw invalidData(this._encoding);
            }
        } else {
            out = decodeWindows1252(bytes);
        }
        if (!this._ignoreBOM && !this._bomSeen && out.length) {
            // (Asked of the bytes first: reading a character of a long text that is kept as bytes widens all of it.)
            if ((this._encoding === 'utf-8' ? bytes[0] === 0xef : this._encoding === 'utf-16le' || this._encoding === 'utf-16be') && out.charCodeAt(0) === 0xfeff) out = out.slice(1);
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
    const r = text.btoa(String(data));
    if (r === null) throw invalidCharacter('The string contains invalid characters.');
    return r;
}

function atob(data) {
    if (arguments.length === 0) throw new TypeError('atob requires 1 argument');
    const r = text.atob(String(data));
    if (r === null) throw invalidCharacter('The string contains invalid characters.');
    return r;
}

module.exports = { TextEncoder, TextDecoder, atob, btoa };
