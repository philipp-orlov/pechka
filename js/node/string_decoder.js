// node:string_decoder: text from a stream of bytes, without splitting a character between chunks.
'use strict';

class StringDecoder {
    constructor(encoding = 'utf8') {
        const enc = String(encoding).toLowerCase();
        const known = { utf8: 'utf8', 'utf-8': 'utf8', utf16le: 'utf16le', 'utf-16le': 'utf16le', ucs2: 'utf16le', 'ucs-2': 'utf16le',
            latin1: 'latin1', binary: 'latin1', ascii: 'ascii', base64: 'base64', base64url: 'base64url', hex: 'hex' }[enc];
        if (!known) {
            const e = new TypeError(`Unknown encoding: ${encoding}`);
            e.code = 'ERR_UNKNOWN_ENCODING';
            throw e;
        }
        this.encoding = known;
        this._pending = Buffer.alloc(0);
    }
    write(buf) {
        if (typeof buf === 'string') return buf;
        buf = this._pending.length ? Buffer.concat([this._pending, buf]) : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
        let keep = 0;
        if (this.encoding === 'utf8') keep = incompleteUtf8(buf);
        else if (this.encoding === 'utf16le') {
            keep = buf.length % 2;
            if (!keep && buf.length >= 2) {
                const last = buf[buf.length - 2] | (buf[buf.length - 1] << 8);
                if (last >= 0xd800 && last < 0xdc00) keep = 2;
            }
        } else if (this.encoding === 'base64' || this.encoding === 'base64url') keep = buf.length % 3;
        this._pending = keep ? Buffer.from(buf.subarray(buf.length - keep)) : Buffer.alloc(0);
        return buf.toString(this.encoding, 0, buf.length - keep);
    }
    end(buf) {
        let out = buf === undefined ? '' : this.write(buf);
        if (this._pending.length) {
            out += this._pending.toString(this.encoding);
            this._pending = Buffer.alloc(0);
        }
        return out;
    }
    text(buf, offset) { return this.write(buf.subarray(offset)); }
    get lastNeed() { return this._pending.length ? 1 : 0; }
    get lastTotal() { return this._pending.length; }
}

function incompleteUtf8(buf) {
    const n = buf.length;
    for (let back = 1; back <= Math.min(3, n); back++) {
        const c = buf[n - back];
        if ((c & 0xc0) === 0x80) continue;
        const need = c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : c >= 0xc0 ? 2 : 1;
        return need > back ? back : 0;
    }
    return 0;
}

module.exports = { StringDecoder };
