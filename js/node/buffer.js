// node:buffer: Buffer is a Uint8Array with Node's methods. Text conversions are natives (native.text).
'use strict';

const text = native.text;
// Functions of the engine for few bytes and short ASCII text: compiled code calls them with nothing around it. They give
// undefined for anything else.
const few = native.few;
const { codes } = require('internal/errors');

const kMaxLength = 2 ** 32;
const kStringMaxLength = 2 ** 29 - 24;
const encodings = new Set(['utf8', 'utf-8', 'hex', 'base64', 'base64url', 'ascii', 'latin1', 'binary', 'ucs2', 'ucs-2', 'utf16le', 'utf-16le']);

function normalizeEncoding(enc) {
    // The usual spellings first, with no text made.
    switch (enc) {
        case undefined: case null: case '': case 'utf8': case 'utf-8': return 'utf8';
        case 'hex': return 'hex';
        case 'base64': return 'base64';
        case 'latin1': case 'binary': return 'latin1';
        case 'ascii': return 'ascii';
    }
    const e = String(enc).toLowerCase();
    switch (e) {
        case 'utf8': case 'utf-8': return 'utf8';
        case 'hex': return 'hex';
        case 'base64': return 'base64';
        case 'base64url': return 'base64url';
        case 'ascii': return 'ascii';
        case 'latin1': case 'binary': return 'latin1';
        case 'ucs2': case 'ucs-2': case 'utf16le': case 'utf-16le': return 'utf16le';
    }
    return undefined;
}
function encodingOrThrow(enc) {
    const e = normalizeEncoding(enc);
    if (e === undefined) throw codes.ERR_UNKNOWN_ENCODING(enc);
    return e;
}

class FastBuffer extends Uint8Array {}
const bufferProto = FastBuffer.prototype;
const make = (size) => few.make(size, bufferProto) ?? new FastBuffer(size);

// The bytes of a string, as a Buffer that the native makes: one object, with its bytes to itself.
function encodeString(string, enc) {
    switch (enc) {
        case 'utf8': return text.encodeUtf8(string, FastBuffer.prototype);
        case 'hex': return text.decodeHex(string, FastBuffer.prototype);
        case 'base64': case 'base64url': return text.decodeBase64(string, FastBuffer.prototype);
        case 'ascii': case 'latin1': return few.encode(string, bufferProto) ?? text.encodeLatin1(string, FastBuffer.prototype);
        case 'utf16le': return text.encodeUtf16le(string, FastBuffer.prototype);
    }
    throw codes.ERR_UNKNOWN_ENCODING(enc);
}

function Buffer(arg, encodingOrOffset, length) {
    if (typeof arg === 'number') {
        if (typeof encodingOrOffset === 'string') throw codes.ERR_INVALID_ARG_TYPE('string', 'string', arg);
        return Buffer.alloc(arg);
    }
    return Buffer.from(arg, encodingOrOffset, length);
}
Object.setPrototypeOf(Buffer, Uint8Array);
// What a method of Uint8Array makes for a Buffer (`slice`, `map`, `filter` called on one): the class, which makes the
// typed array at once, where `Buffer(n)` would go through `Buffer.alloc`. (A getter in Node; the value is the same.)
Object.defineProperty(Buffer, Symbol.species, { value: FastBuffer, configurable: true });
Buffer.prototype = FastBuffer.prototype;
Object.defineProperty(FastBuffer.prototype, 'constructor', { value: Buffer, writable: true, configurable: true });
Buffer.poolSize = 8192;

function checkSize(size) {
    if (typeof size !== 'number') throw codes.ERR_INVALID_ARG_TYPE('size', 'number', size);
    if (!(size >= 0 && size <= kMaxLength)) throw codes.ERR_OUT_OF_RANGE('size', `>= 0 && <= ${kMaxLength}`, size);
}

Buffer.alloc = function alloc(size, fill, encoding) {
    checkSize(size);
    const b = make(size);
    if (fill !== undefined && fill !== 0 && size > 0) b.fill(fill, 0, b.length, encoding);
    return b;
};
// Each buffer has its bytes to itself, as in Bun: no slab that small buffers share (Node's pool). A view over a slab
// costs more to make here than a buffer of its own, and keeps the slab alive.
Buffer.allocUnsafe = function allocUnsafe(size) { checkSize(size); return make(size); };
Buffer.allocUnsafeSlow = function allocUnsafeSlow(size) { checkSize(size); return make(size); };

Buffer.from = function from(value, encodingOrOffset, length) {
    if (typeof value === 'string') {
        if (encodingOrOffset === undefined || encodingOrOffset === 'utf8') return few.encode(value, bufferProto) ?? text.encodeUtf8(value, bufferProto);
        return encodeString(value, encodingOrThrow(encodingOrOffset));
    }
    if (typeof value === 'object' && value !== null) {
        // The two usual kinds first: bytes, and an array as it is made.
        if (value instanceof Uint8Array) {
            const b = make(value.length);
            b.set(value);
            return b;
        }
        if (Array.isArray(value) && value.valueOf === objectValueOf) return fromArrayLike(value);
        if (value instanceof ArrayBuffer || Object.prototype.toString.call(value) === '[object SharedArrayBuffer]') {
            const offset = encodingOrOffset === undefined ? 0 : +encodingOrOffset || 0, room = value.byteLength - offset;
            if (offset < 0 || room < 0) throw outside('offset');
            let len = room;
            if (length !== undefined) {
                len = +length;
                if (!(len > 0)) len = 0;
                else if (len > room) throw outside('length');
            }
            return few.view(value, offset, len, bufferProto) ?? new FastBuffer(value, offset, len);
        }
        if (ArrayBuffer.isView(value)) {
            const b = new FastBuffer(value.length);
            for (let i = 0; i < value.length; i++) b[i] = Number(value[i]) & 255;
            return b;
        }
        const prim = typeof value.valueOf === 'function' ? value.valueOf() : value;
        if (prim !== value && prim !== null && (typeof prim === 'string' || typeof prim === 'object')) return Buffer.from(prim, encodingOrOffset, length);
        if (value.type === 'Buffer' && Array.isArray(value.data)) return fromArrayLike(value.data);
        if (typeof value.length === 'number' || Array.isArray(value)) return fromArrayLike(value);
        if (typeof value[Symbol.toPrimitive] === 'function') {
            const p = value[Symbol.toPrimitive]('string');
            if (typeof p === 'string') return Buffer.from(p, encodingOrOffset);
        }
    }
    throw codes.ERR_INVALID_ARG_TYPE('first argument', 'string or an instance of Buffer, ArrayBuffer, or Array or an Array-like Object', value);
};
function outside(name) {
    const e = new RangeError(`"${name}" is outside of buffer bounds`);
    e.code = 'ERR_BUFFER_OUT_OF_BOUNDS';
    return e;
}
const objectValueOf = Object.prototype.valueOf;
function fromArrayLike(a) {
    const n = a.length >>> 0;
    const b = make(n);
    for (let i = 0; i < n; i++) b[i] = a[i] & 255;
    return b;
}
Buffer.of = function of(...items) { return fromArrayLike(items); };
Buffer.isBuffer = function isBuffer(b) { return b instanceof Buffer; };
Buffer.isEncoding = function isEncoding(e) { return typeof e === 'string' && e.length > 0 && normalizeEncoding(e) !== undefined; };
Buffer.byteLength = function byteLength(string, encoding) {
    if (typeof string !== 'string') {
        if (ArrayBuffer.isView(string) || string instanceof ArrayBuffer) return string.byteLength;
        throw codes.ERR_INVALID_ARG_TYPE('string', 'string or an instance of Buffer or ArrayBuffer', string);
    }
    const enc = encoding === undefined ? 'utf8' : normalizeEncoding(encoding) || 'utf8';
    switch (enc) {
        case 'utf8': return few.size(string) ?? text.byteLengthUtf8(string);
        case 'ascii': case 'latin1': return string.length;
        case 'utf16le': return string.length * 2;
        case 'hex': return string.length >>> 1;
        default: {
            // As Node and Bun count it: from the length, without a look at the characters before the end.
            let n = string.length;
            if (n && string.charCodeAt(n - 1) === 61) n--;
            if (n > 1 && string.charCodeAt(n - 1) === 61) n--;
            return Math.floor(n * 3 / 4);
        }
    }
};
Buffer.compare = function compare(a, b) {
    if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) throw codes.ERR_INVALID_ARG_TYPE('buf1', 'Buffer or Uint8Array', a);
    return few.order(a, b) ?? compareBytes(a, 0, a.length, b, 0, b.length);
};
function compareBytes(a, aStart, aEnd, b, bStart, bEnd) {
    // Whole ranges inside two byte arrays are compared by the native at once; short ones, and anything else, here.
    if (aEnd - aStart >= 32 && bEnd - bStart >= 32 && aStart >>> 0 === aStart && aEnd >>> 0 === aEnd && bStart >>> 0 === bStart &&
        bEnd >>> 0 === bEnd && a instanceof Uint8Array && b instanceof Uint8Array && aEnd <= a.length && bEnd <= b.length) {
        return text.compareBytes(a, aStart, aEnd, b, bStart, bEnd);
    }
    const n = Math.min(aEnd - aStart, bEnd - bStart);
    for (let i = 0; i < n; i++) {
        const x = a[aStart + i], y = b[bStart + i];
        if (x !== y) return x < y ? -1 : 1;
    }
    const la = aEnd - aStart, lb = bEnd - bStart;
    return la < lb ? -1 : la > lb ? 1 : 0;
}
Buffer.concat = function concat(list, totalLength) {
    if (!Array.isArray(list)) throw codes.ERR_INVALID_ARG_TYPE('list', 'Array', list);
    const count = list.length;
    if (count === 0) return new FastBuffer(0);
    // Every piece is looked at, also those past a full result (Node's rule). A plain array is measured and joined by the
    // native in one call, with no piece read here.
    if (totalLength === undefined || ((totalLength | 0) === totalLength && totalLength >= 0)) {
        if (count <= 8 && totalLength === undefined) {
            // A few short pieces: joined here in compiled code, with no call out. (Long ones go on to the native, which
            // writes the bytes once.)
            let size = 0, i = 0;
            for (; i < count; i++) {
                const b = list[i];
                if (!(b instanceof Uint8Array)) break;
                size += b.length;
            }
            if (i === count && size > 0 && size <= 4096) {
                const all = make(size);
                let at = 0;
                for (i = 0; i < count; i++) {
                    const b = list[i];
                    all.set(b, at);
                    at += b.length;
                }
                return all;
            }
        }
        const out = text.concat(list, count, totalLength, FastBuffer.prototype);
        if (typeof out === 'object') return out;
        if (out < 0) throw codes.ERR_INVALID_ARG_TYPE(`list[${-out - 1}]`, 'Buffer or Uint8Array', list[-out - 1]);
    }
    if (totalLength === undefined) {
        totalLength = 0;
        for (let i = 0; i < count; i++) totalLength += list[i].length;
    }
    const out = Buffer.allocUnsafe(totalLength);
    let pos = 0;
    for (let i = 0; i < list.length; i++)
        if (!(list[i] instanceof Uint8Array)) throw codes.ERR_INVALID_ARG_TYPE(`list[${i}]`, 'Buffer or Uint8Array', list[i]);
    for (let i = 0; i < list.length && pos < totalLength; i++) {
        const b = list[i];
        if (pos + b.length > totalLength) {
            out.set(b.subarray(0, totalLength - pos), pos);
            pos = totalLength;
            break;
        }
        out.set(b, pos);
        pos += b.length;
    }
    if (pos < totalLength) out.fill(0, pos);
    return out;
};
Buffer.copyBytesFrom = function copyBytesFrom(view, offset = 0, length) {
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    const size = view.BYTES_PER_ELEMENT || 1;
    const end = length === undefined ? view.length : offset + length;
    return Buffer.from(bytes.slice(offset * size, end * size));
};

const proto = FastBuffer.prototype;

const decode = (b, start, end) => few.text(b, start, end) ?? text.decodeUtf8(b, start, end, false, false);
proto.toString = function toString(encoding, start, end) {
    if (encoding === undefined && start === undefined && end === undefined) return decode(this, 0, this.length);
    const len = this.length;
    start = start === undefined || start < 0 ? 0 : start | 0;
    end = end === undefined || end > len ? len : end | 0;
    if (end <= start) return '';
    // The usual names as they are usually spelled, before any is looked up.
    if (encoding === 'utf8' || encoding === undefined) return decode(this, start, end);
    if (encoding === 'hex') return text.encodeHex(this, start, end);
    if (encoding === 'base64') return text.encodeBase64(this, start, end, false);
    const enc = encodingOrThrow(encoding);
    switch (enc) {
        case 'utf8': return text.decodeUtf8(this, start, end, false, false);
        case 'hex': return text.encodeHex(this, start, end);
        case 'base64': return text.encodeBase64(this, start, end, false);
        case 'base64url': return text.encodeBase64(this, start, end, true);
        case 'latin1': return few.latin1(this, start, end) ?? text.decodeLatin1(this, start, end, false);
        case 'ascii': return few.text(this, start, end) ?? text.decodeLatin1(this, start, end, true);
        case 'utf16le': return text.decodeUtf16le(this, start, end);
    }
};
proto.toLocaleString = proto.toString;
proto.equals = function equals(other) {
    if (!(other instanceof Uint8Array)) throw codes.ERR_INVALID_ARG_TYPE('otherBuffer', 'Buffer or Uint8Array', other);
    return this === other || (this.length === other.length && (few.order(this, other) ?? compareBytes(this, 0, this.length, other, 0, other.length)) === 0);
};
proto.compare = function compare(target, targetStart = 0, targetEnd = target.length, sourceStart = 0, sourceEnd = this.length) {
    return compareBytes(this, sourceStart, sourceEnd, target, targetStart, targetEnd);
};
// An argument of `copy` as an integer, by Node's rule: a whole number as it is, a fraction rounded down, and 0 for what
// is no number or past the integers a double holds exactly.
function copyIndex(v) {
    if (Number.isInteger(v)) return v;
    v = +v;
    return v >= Number.MIN_SAFE_INTEGER && v <= Number.MAX_SAFE_INTEGER ? Math.floor(v) : 0;
}
// `copy` when places of the source are given, the place in the target is no whole number or leaves no room for all
// of the source, or the target is another kind of view.
function copyRest(self, target, targetStart, sourceStart, sourceEnd) {
    if (!(target instanceof Uint8Array)) {
        // Another view takes the bytes as they are, into its own bytes.
        if (!ArrayBuffer.isView(target)) throw codes.ERR_INVALID_ARG_TYPE('target', 'Buffer or Uint8Array', target);
        target = new Uint8Array(target.buffer, target.byteOffset, target.byteLength);
    }
    const length = self.length;
    // Node's rules: no place below zero, and no start of the source past its end.
    if (targetStart === undefined) targetStart = 0;
    else if ((targetStart = copyIndex(targetStart)) < 0) throw codes.ERR_OUT_OF_RANGE('targetStart', '>= 0', targetStart);
    if (sourceStart === undefined) sourceStart = 0;
    else if ((sourceStart = copyIndex(sourceStart)) < 0 || sourceStart > length) throw codes.ERR_OUT_OF_RANGE('sourceStart', `>= 0 && <= ${length}`, sourceStart);
    if (sourceEnd === undefined) sourceEnd = length;
    else if ((sourceEnd = copyIndex(sourceEnd)) < 0) throw codes.ERR_OUT_OF_RANGE('sourceEnd', '>= 0', sourceEnd);
    if (sourceEnd > length) sourceEnd = length;
    if (targetStart >= target.length || sourceStart >= sourceEnd) return 0;
    const n = Math.min(sourceEnd - sourceStart, target.length - targetStart);
    if (few.copy(target, targetStart, self, sourceStart, n) === undefined) text.copyBytes(target, targetStart, self, sourceStart, n);
    return n;
}
proto.copy = function copy(target, targetStart, sourceStart, sourceEnd) {
    // The usual call, all of this buffer to a whole place with room for it: one `set`. (This function assigns to none
    // of its parameters and leaves the rest to another: compiled, it is a third faster than with the rest in it.)
    if (target instanceof Uint8Array && sourceStart === undefined && sourceEnd === undefined) {
        const length = this.length, at = targetStart === undefined ? 0 : targetStart;
        if ((at | 0) === at && at >= 0 && length <= target.length - at) {
            target.set(this, at);
            return length;
        }
    }
    return copyRest(this, target, targetStart, sourceStart, sourceEnd);
};
proto.slice = function slice(start, end) { return this.subarray(start, end); };
// An index as Node reads it: cut to a whole number (so 1.9 is 1, and what is not a number is 0), counted from the end
// when negative, and held to the length.
function adjustOffset(offset, length) {
    offset = Math.trunc(offset);
    if (offset === 0 || offset !== offset) return 0;
    if (offset < 0) { offset += length; return offset > 0 ? offset : 0; }
    return offset < length ? offset : length;
}
proto.subarray = function subarray(start, end) {
    const len = this.length;
    if ((start | 0) !== start) start = adjustOffset(start, len);
    else if (start < 0) { start += len; if (start < 0) start = 0; }
    else if (start > len) start = len;
    if (end === undefined) end = len;
    else if ((end | 0) !== end) end = adjustOffset(end, len);
    else if (end < 0) { end += len; if (end < 0) end = 0; }
    else if (end > len) end = len;
    const n = end > start ? end - start : 0;
    return few.view(this, start, n, bufferProto) ?? new FastBuffer(this.buffer, this.byteOffset + start, n);
};
proto.write = function write(string, offset, length, encoding) {
    if (typeof string !== 'string') throw codes.ERR_INVALID_ARG_TYPE('argument', 'string', string);
    if (typeof offset === 'string') { encoding = offset; offset = 0; length = this.length; }
    else if (typeof length === 'string') { encoding = length; length = this.length - (offset | 0); }
    offset = offset === undefined ? 0 : offset >>> 0;
    const room = this.length - offset;
    if (length === undefined || length > room) length = room;
    const enc = encodingOrThrow(encoding);
    if (enc === 'utf8') {
        const n = few.write(string, this, offset, length);
        if (n !== undefined) return n;
        const r = text.encodeUtf8Into(string, this, offset, length);
        return typeof r === 'number' ? r : r[1];
    }
    if (enc === 'hex') {
        const n = few.hex(string, this, offset, length);
        if (n !== undefined) return n;
    }
    const bytes = encodeString(string, enc);
    const n = Math.min(bytes.length, length);
    if (few.copy(this, offset, bytes, 0, n) === undefined) this.set(bytes.subarray(0, n), offset);
    return n;
};
function checkPlace(value, name, most) {
    if (typeof value !== 'number') throw codes.ERR_INVALID_ARG_TYPE(name, 'number', value);
    if (!Number.isInteger(value)) throw codes.ERR_OUT_OF_RANGE(name, 'an integer', value);
    if (value < 0 || value > most) throw codes.ERR_OUT_OF_RANGE(name, `>= 0 && <= ${most}`, value);
}
proto.fill = function fill(value, offset, end, encoding) {
    if (typeof value === 'string') {
        if (typeof offset === 'string') { encoding = offset; offset = undefined; }
        else if (typeof end === 'string') { encoding = end; end = undefined; }
    }
    if (offset === undefined) { offset = 0; end = this.length; }
    else if (end === undefined) end = this.length;
    if (offset !== 0) checkPlace(offset, 'offset', 2 ** 32);
    if (end !== this.length) checkPlace(end, 'end', this.length);
    if (typeof value === 'number' || typeof value === 'boolean') {
        Uint8Array.prototype.fill.call(this, value & 255, offset, end);
        return this;
    }
    if (typeof value === 'string' && (encoding === undefined || encoding === 'utf8') && few.fill(this, offset, end, value)) return this;
    const bytes = typeof value === 'string' ? encodeString(value, encodingOrThrow(encoding)) : value;
    if (bytes.length === 0) {
        if (typeof value === 'string' && value.length > 0) throw codes.ERR_INVALID_ARG_VALUE('value', value);
        Uint8Array.prototype.fill.call(this, 0, offset, end);
        return this;
    }
    // The pattern once, then what is filled copied behind itself, twice as much each time.
    let filled = Math.min(bytes.length, end - offset);
    for (let j = 0; j < filled; j++) this[offset + j] = bytes[j];
    while (filled > 0 && offset + filled < end) {
        const more = Math.min(filled, end - offset - filled);
        this.copyWithin(offset + filled, offset, offset + more);
        filled += more;
    }
    return this;
};
function indexOfImpl(buf, value, byteOffset, encoding, last) {
    if (typeof byteOffset === 'string') { encoding = byteOffset; byteOffset = undefined; }
    const len = buf.length;
    let from = byteOffset === undefined ? NaN : Number(byteOffset);
    const whole = Number.isNaN(from);  // no place given: all of it
    if (whole) from = last ? len - 1 : 0;
    from = Math.trunc(from);
    if (from < 0) from = len + from;
    // A few bytes are looked at here; the native takes the rest of a byte array at once.
    const bytes = buf instanceof Uint8Array;
    if (typeof value === 'number') {
        value &= 255;
        if (last) {
            let i = Math.min(from, len - 1);
            const near = bytes ? Math.max(i - 16, -1) : -1;
            for (; i > near; i--) if (buf[i] === value) return i;
            return i >= 0 ? text.indexOfBytes(buf, value, i, true) : -1;
        }
        let i = Math.max(from, 0);
        const near = bytes ? Math.min(i + 16, len) : len;
        for (; i < near; i++) if (buf[i] === value) return i;
        return i < len ? text.indexOfBytes(buf, value, i, false) : -1;
    }
    if (!last && from >= 0 && (encoding === undefined || encoding === 'utf8')) {
        const at = few.find(buf, value, from);
        if (at !== undefined) return at;
    }
    const needle = typeof value === 'string' ? encodeString(value, encodingOrThrow(encoding)) : value;
    const n = needle.length;
    if (n === 0) return whole && last ? len : Math.min(Math.max(from, 0), len);  // nothing is found at the place itself
    if (bytes && len >= 64 && needle instanceof Uint8Array) return text.indexOfBytes(buf, needle, from, last);
    if (last) {
        for (let i = Math.min(from, len - n); i >= 0; i--) {
            let j = 0;
            while (j < n && buf[i + j] === needle[j]) j++;
            if (j === n) return i;
        }
    } else {
        const first = needle[0];
        for (let i = Math.max(from, 0); i <= len - n; i++) {
            if (buf[i] !== first) continue;
            let j = 1;
            while (j < n && buf[i + j] === needle[j]) j++;
            if (j === n) return i;
        }
    }
    return -1;
}
proto.indexOf = function indexOf(value, byteOffset, encoding) { return indexOfImpl(this, value, byteOffset, encoding, false); };
proto.lastIndexOf = function lastIndexOf(value, byteOffset, encoding) { return indexOfImpl(this, value, byteOffset, encoding, true); };
proto.includes = function includes(value, byteOffset, encoding) { return indexOfImpl(this, value, byteOffset, encoding, false) !== -1; };
proto.toJSON = function toJSON() { return { type: 'Buffer', data: Array.from(this) }; };
function swap(buf, size) {
    if (buf.length % size) {
        const e = new RangeError(`Buffer size must be a multiple of ${size * 8}-bits`);
        e.code = 'ERR_INVALID_BUFFER_SIZE';
        throw e;
    }
    if (few.swap(buf, size) === undefined) text.swapBytes(buf, size);
    return buf;
}
proto.swap16 = function swap16() { return swap(this, 2); };
proto.swap32 = function swap32() { return swap(this, 4); };
proto.swap64 = function swap64() { return swap(this, 8); };
proto.inspect = function inspect(recurseTimes, ctx) {
    const max = 50;
    let s = '';
    const n = Math.min(this.length, max);
    for (let i = 0; i < n; i++) s += (i ? ' ' : '') + this[i].toString(16).padStart(2, '0');
    if (this.length > max) s += ` ... ${this.length - max} more byte${this.length - max > 1 ? 's' : ''}`;
    return `<Buffer ${s}>`;
};
proto[Symbol.for('nodejs.util.inspect.custom')] = proto.inspect;
Object.defineProperty(proto, 'parent', { get() { return this.buffer; }, configurable: true });
Object.defineProperty(proto, 'offset', { get() { return this.byteOffset; }, configurable: true });

// ---- numbers ----
function checkOffset(buf, offset, size) {
    if (offset === undefined) offset = 0;
    if (typeof offset !== 'number') throw codes.ERR_INVALID_ARG_TYPE('offset', 'number', offset);
    if (!Number.isInteger(offset) || offset < 0 || offset + size > buf.length) {
        if (buf.length - size < 0) {
            const e = new RangeError('Attempt to access memory outside buffer bounds');
            e.code = 'ERR_BUFFER_OUT_OF_BOUNDS';
            throw e;
        }
        throw codes.ERR_OUT_OF_RANGE('offset', `>= 0 and <= ${buf.length - size}`, offset);
    }
    return offset;
}
// The integers of 8, 16 and 32 bits: byte arithmetic on the buffer itself, with Node's checks and messages.
function numberOffset(offset) {
    if (typeof offset !== 'number') throw codes.ERR_INVALID_ARG_TYPE('offset', 'number', offset);
}
function boundsError(value, length) {
    if (Math.floor(value) !== value) throw codes.ERR_OUT_OF_RANGE('offset', 'an integer', value);
    if (length < 0) {
        const e = new RangeError('Attempt to access memory outside buffer bounds');
        e.code = 'ERR_BUFFER_OUT_OF_BOUNDS';
        throw e;
    }
    throw codes.ERR_OUT_OF_RANGE('offset', `>= 0 and <= ${length}`, value);
}
/// Before a write of `more + 1` bytes: the value in its range, the offset a number, the bytes inside the buffer.
function checkInt(buf, value, offset, min, max, more) {
    if (value > max || value < min) throw codes.ERR_OUT_OF_RANGE('value', `>= ${min} and <= ${max}`, value);
    numberOffset(offset);
    if (buf[offset] === undefined || buf[offset + more] === undefined) boundsError(offset, buf.length - (more + 1));
}
const intMethods = {
    readUInt8(offset = 0) {
        numberOffset(offset);
        const v = this[offset];
        if (v === undefined) boundsError(offset, this.length - 1);
        return v;
    },
    readInt8(offset = 0) {
        numberOffset(offset);
        const v = this[offset];
        if (v === undefined) boundsError(offset, this.length - 1);
        return v | (v & 0x80) * 0x1fffffe;
    },
    readUInt16LE(offset = 0) {
        numberOffset(offset);
        const first = this[offset], last = this[offset + 1];
        if (first === undefined || last === undefined) boundsError(offset, this.length - 2);
        return first + last * 0x100;
    },
    readUInt16BE(offset = 0) {
        numberOffset(offset);
        const first = this[offset], last = this[offset + 1];
        if (first === undefined || last === undefined) boundsError(offset, this.length - 2);
        return first * 0x100 + last;
    },
    readInt16LE(offset = 0) {
        numberOffset(offset);
        const first = this[offset], last = this[offset + 1];
        if (first === undefined || last === undefined) boundsError(offset, this.length - 2);
        const v = first + last * 0x100;
        return v | (v & 0x8000) * 0x1fffe;
    },
    readInt16BE(offset = 0) {
        numberOffset(offset);
        const first = this[offset], last = this[offset + 1];
        if (first === undefined || last === undefined) boundsError(offset, this.length - 2);
        const v = first * 0x100 + last;
        return v | (v & 0x8000) * 0x1fffe;
    },
    readUInt32LE(offset = 0) {
        numberOffset(offset);
        const first = this[offset], last = this[offset + 3];
        if (first === undefined || last === undefined) boundsError(offset, this.length - 4);
        return first + this[offset + 1] * 0x100 + this[offset + 2] * 0x10000 + last * 0x1000000;
    },
    readUInt32BE(offset = 0) {
        numberOffset(offset);
        const first = this[offset], last = this[offset + 3];
        if (first === undefined || last === undefined) boundsError(offset, this.length - 4);
        return first * 0x1000000 + this[offset + 1] * 0x10000 + this[offset + 2] * 0x100 + last;
    },
    readInt32LE(offset = 0) {
        numberOffset(offset);
        const first = this[offset], last = this[offset + 3];
        if (first === undefined || last === undefined) boundsError(offset, this.length - 4);
        return first + this[offset + 1] * 0x100 + this[offset + 2] * 0x10000 + (last << 24);
    },
    readInt32BE(offset = 0) {
        numberOffset(offset);
        const first = this[offset], last = this[offset + 3];
        if (first === undefined || last === undefined) boundsError(offset, this.length - 4);
        return (first << 24) + this[offset + 1] * 0x10000 + this[offset + 2] * 0x100 + last;
    },
    writeUInt8(value, offset = 0) {
        value = +value;
        checkInt(this, value, offset, 0, 0xff, 0);
        this[offset] = value;
        return offset + 1;
    },
    writeInt8(value, offset = 0) {
        value = +value;
        checkInt(this, value, offset, -0x80, 0x7f, 0);
        this[offset] = value;
        return offset + 1;
    },
    writeUInt16LE(value, offset = 0) {
        value = +value;
        checkInt(this, value, offset, 0, 0xffff, 1);
        this[offset] = value;
        this[offset + 1] = value >>> 8;
        return offset + 2;
    },
    writeUInt16BE(value, offset = 0) {
        value = +value;
        checkInt(this, value, offset, 0, 0xffff, 1);
        this[offset] = value >>> 8;
        this[offset + 1] = value;
        return offset + 2;
    },
    writeInt16LE(value, offset = 0) {
        value = +value;
        checkInt(this, value, offset, -0x8000, 0x7fff, 1);
        this[offset] = value;
        this[offset + 1] = value >>> 8;
        return offset + 2;
    },
    writeInt16BE(value, offset = 0) {
        value = +value;
        checkInt(this, value, offset, -0x8000, 0x7fff, 1);
        this[offset] = value >>> 8;
        this[offset + 1] = value;
        return offset + 2;
    },
    writeUInt32LE(value, offset = 0) {
        value = +value;
        checkInt(this, value, offset, 0, 0xffffffff, 3);
        this[offset] = value;
        this[offset + 1] = value >>> 8;
        this[offset + 2] = value >>> 16;
        this[offset + 3] = value >>> 24;
        return offset + 4;
    },
    writeUInt32BE(value, offset = 0) {
        value = +value;
        checkInt(this, value, offset, 0, 0xffffffff, 3);
        this[offset] = value >>> 24;
        this[offset + 1] = value >>> 16;
        this[offset + 2] = value >>> 8;
        this[offset + 3] = value;
        return offset + 4;
    },
    writeInt32LE(value, offset = 0) {
        value = +value;
        checkInt(this, value, offset, -0x80000000, 0x7fffffff, 3);
        this[offset] = value;
        this[offset + 1] = value >>> 8;
        this[offset + 2] = value >>> 16;
        this[offset + 3] = value >>> 24;
        return offset + 4;
    },
    writeInt32BE(value, offset = 0) {
        value = +value;
        checkInt(this, value, offset, -0x80000000, 0x7fffffff, 3);
        this[offset] = value >>> 24;
        this[offset + 1] = value >>> 16;
        this[offset + 2] = value >>> 8;
        this[offset + 3] = value;
        return offset + 4;
    },
};
// The other numbers of 4 and 8 bytes: their bits go through two words that all of them share (`words[0]` has the low ones).
const words = new Uint32Array(2), floats = new Float32Array(words.buffer), doubles = new Float64Array(words.buffer);
const longs = new BigInt64Array(words.buffer), ulongs = new BigUint64Array(words.buffer);
/// Checks the place of `more + 1` bytes.
function checkEnds(buf, offset, more) {
    numberOffset(offset);
    if (buf[offset] === undefined || buf[offset + more] === undefined) boundsError(offset, buf.length - (more + 1));
}
const word = (buf, at) => buf[at] | buf[at + 1] << 8 | buf[at + 2] << 16 | buf[at + 3] << 24;
const wordSwapped = (buf, at) => buf[at] << 24 | buf[at + 1] << 16 | buf[at + 2] << 8 | buf[at + 3];
function putWord(buf, at, v) { buf[at] = v; buf[at + 1] = v >>> 8; buf[at + 2] = v >>> 16; buf[at + 3] = v >>> 24; }
function putWordSwapped(buf, at, v) { buf[at] = v >>> 24; buf[at + 1] = v >>> 16; buf[at + 2] = v >>> 8; buf[at + 3] = v; }
function take(buf, at) { checkEnds(buf, at, 7); words[0] = word(buf, at); words[1] = word(buf, at + 4); }
function takeSwapped(buf, at) { checkEnds(buf, at, 7); words[1] = wordSwapped(buf, at); words[0] = wordSwapped(buf, at + 4); }
function put(buf, at) { putWord(buf, at, words[0]); putWord(buf, at + 4, words[1]); return at + 8; }
function putSwapped(buf, at) { putWordSwapped(buf, at, words[1]); putWordSwapped(buf, at + 4, words[0]); return at + 8; }
function checkBigInt(value, signed) {
    if (typeof value !== 'bigint') throw codes.ERR_INVALID_ARG_TYPE('value', 'bigint', value);
    if (signed ? value !== BigInt.asIntN(64, value) : value !== BigInt.asUintN(64, value))
        throw codes.ERR_OUT_OF_RANGE('value', signed ? '>= -(2n ** 63n) and < 2n ** 63n' : '>= 0n and < 2n ** 64n', value);
}
// (BigInts are read and written by the engine; what it refuses is wrong, or not a plain byte array.)
function loadRest(buf, offset, unsigned, swapped) {
    if (swapped) takeSwapped(buf, offset);
    else take(buf, offset);
    return (unsigned ? ulongs : longs)[0];
}
function storeRest(buf, offset, value, unsigned, swapped) {
    checkBigInt(value, !unsigned);
    checkEnds(buf, offset, 7);
    ulongs[0] = value;
    return swapped ? putSwapped(buf, offset) : put(buf, offset);
}
Object.assign(intMethods, {
    readFloatLE(offset = 0) { checkEnds(this, offset, 3); words[0] = word(this, offset); return floats[0]; },
    readFloatBE(offset = 0) { checkEnds(this, offset, 3); words[0] = wordSwapped(this, offset); return floats[0]; },
    readDoubleLE(offset = 0) { take(this, offset); return doubles[0]; },
    readDoubleBE(offset = 0) { takeSwapped(this, offset); return doubles[0]; },
    readBigInt64LE(offset = 0) { return few.load(this, offset, false, false) ?? loadRest(this, offset, false, false); },
    readBigInt64BE(offset = 0) { return few.load(this, offset, false, true) ?? loadRest(this, offset, false, true); },
    readBigUInt64LE(offset = 0) { return few.load(this, offset, true, false) ?? loadRest(this, offset, true, false); },
    readBigUInt64BE(offset = 0) { return few.load(this, offset, true, true) ?? loadRest(this, offset, true, true); },
    writeFloatLE(value, offset = 0) { value = +value; checkEnds(this, offset, 3); floats[0] = value; putWord(this, offset, words[0]); return offset + 4; },
    writeFloatBE(value, offset = 0) { value = +value; checkEnds(this, offset, 3); floats[0] = value; putWordSwapped(this, offset, words[0]); return offset + 4; },
    writeDoubleLE(value, offset = 0) { value = +value; checkEnds(this, offset, 7); doubles[0] = value; return put(this, offset); },
    writeDoubleBE(value, offset = 0) { value = +value; checkEnds(this, offset, 7); doubles[0] = value; return putSwapped(this, offset); },
    writeBigInt64LE(value, offset = 0) { return few.store(this, offset, value, false, false) ?? storeRest(this, offset, value, false, false); },
    writeBigInt64BE(value, offset = 0) { return few.store(this, offset, value, false, true) ?? storeRest(this, offset, value, false, true); },
    writeBigUInt64LE(value, offset = 0) { return few.store(this, offset, value, true, false) ?? storeRest(this, offset, value, true, false); },
    writeBigUInt64BE(value, offset = 0) { return few.store(this, offset, value, true, true) ?? storeRest(this, offset, value, true, true); },
});
for (const name of Object.keys(intMethods)) {
    Object.defineProperty(intMethods[name], 'length', { value: name.startsWith('read') ? 1 : 2, configurable: true });
    proto[name] = intMethods[name];
}
for (const n of ['UInt8', 'UInt16LE', 'UInt16BE', 'UInt32LE', 'UInt32BE', 'BigUInt64LE', 'BigUInt64BE']) {
    proto['read' + n.replace('UInt', 'Uint')] = proto['read' + n];
    proto['write' + n.replace('UInt', 'Uint')] = proto['write' + n];
}
proto.readUIntLE = proto.readUintLE = function readUIntLE(offset, byteLength) {
    checkOffset(this, offset, byteLength);
    let v = 0, mul = 1;
    for (let i = 0; i < byteLength; i++, mul *= 256) v += this[offset + i] * mul;
    return v;
};
proto.readUIntBE = proto.readUintBE = function readUIntBE(offset, byteLength) {
    checkOffset(this, offset, byteLength);
    let v = 0;
    for (let i = 0; i < byteLength; i++) v = v * 256 + this[offset + i];
    return v;
};
proto.readIntLE = function readIntLE(offset, byteLength) {
    const v = this.readUIntLE(offset, byteLength);
    const lim = 2 ** (8 * byteLength - 1);
    return v >= lim ? v - 2 * lim : v;
};
proto.readIntBE = function readIntBE(offset, byteLength) {
    const v = this.readUIntBE(offset, byteLength);
    const lim = 2 ** (8 * byteLength - 1);
    return v >= lim ? v - 2 * lim : v;
};
proto.writeUIntLE = proto.writeUintLE = function writeUIntLE(value, offset, byteLength) {
    checkOffset(this, offset, byteLength);
    let v = value;
    for (let i = 0; i < byteLength; i++) { this[offset + i] = v & 255; v = Math.floor(v / 256); }
    return offset + byteLength;
};
proto.writeUIntBE = proto.writeUintBE = function writeUIntBE(value, offset, byteLength) {
    checkOffset(this, offset, byteLength);
    let v = value;
    for (let i = byteLength - 1; i >= 0; i--) { this[offset + i] = v & 255; v = Math.floor(v / 256); }
    return offset + byteLength;
};
proto.writeIntLE = function writeIntLE(value, offset, byteLength) {
    return this.writeUIntLE(value < 0 ? value + 2 ** (8 * byteLength) : value, offset, byteLength);
};
proto.writeIntBE = function writeIntBE(value, offset, byteLength) {
    return this.writeUIntBE(value < 0 ? value + 2 ** (8 * byteLength) : value, offset, byteLength);
};

// Node's older names: a slice and a write for each encoding, and the readers and writers without "LE".
for (const enc of ['ascii', 'base64', 'base64url', 'hex', 'latin1', 'ucs2', 'utf16le', 'utf8']) {
    proto[enc + 'Slice'] = function (start, end) { return this.toString(enc, start, end); };
    proto[enc + 'Write'] = function (string, offset, length) {
        if (offset > this.length) {
            const e = new RangeError('"offset" is outside of buffer bounds');
            e.code = 'ERR_BUFFER_OUT_OF_BOUNDS';
            throw e;
        }
        return this.write(string, offset, length, enc);
    };
}
for (const name of ['readBigInt64', 'readBigUInt64', 'readDouble', 'readFloat', 'readInt16', 'readInt32', 'writeDouble', 'writeFloat', 'writeUInt16', 'writeUInt32']) {
    proto[name] = function (...args) { return this[name + 'LE'](...args); };
}
proto.writeUint16 = proto.writeUInt16;
proto.writeUint32 = proto.writeUInt32;

function isUtf8(input) {
    const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    return text.decodeUtf8(bytes, 0, bytes.length, true, false) !== null;
}
function isAscii(input) {
    const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    for (let i = 0; i < bytes.length; i++) if (bytes[i] > 127) return false;
    return true;
}
function transcode(source, fromEnc, toEnc) {
    return Buffer.from(Buffer.from(source).toString(fromEnc), toEnc);
}

const { atob, btoa } = require('web/encoding');

module.exports = {
    Buffer, SlowBuffer: Buffer.allocUnsafeSlow, kMaxLength, kStringMaxLength, constants: { MAX_LENGTH: kMaxLength, MAX_STRING_LENGTH: kStringMaxLength },
    INSPECT_MAX_BYTES: 50, atob, btoa, isUtf8, isAscii, transcode,
    resolveObjectURL(url) { return require('web/blob_urls').lookup(String(url)); },
    get Blob() { return globalThis.Blob; }, get File() { return globalThis.File; },
};
