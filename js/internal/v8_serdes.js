// node:v8's Serializer and Deserializer. The bytes are pechka's own (internal/serialize.js), not V8's: what one
// writes the other reads, in the order written.
'use strict';
const serialize = require('internal/serialize');
const kVersion = 15;

class Serializer {
    #parts = [];
    writeHeader() { this.#parts.push(Buffer.from([0xff, kVersion])); }
    writeValue(value) {
        const bytes = serialize.serialize(value);
        this.writeUint32(bytes.byteLength);
        this.#parts.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        return true;
    }
    releaseBuffer() { const out = Buffer.concat(this.#parts); this.#parts = []; return out; }
    transferArrayBuffer(id, arrayBuffer) {}
    writeUint32(value) { const b = Buffer.alloc(4); b.writeUInt32LE(value >>> 0); this.#parts.push(b); }
    writeUint64(hi, lo) { this.writeUint32(hi); this.writeUint32(lo); }
    writeDouble(value) { const b = Buffer.alloc(8); b.writeDoubleLE(value); this.#parts.push(b); }
    writeRawBytes(buffer) { this.#parts.push(Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength)); }
}

class Deserializer {
    #bytes; #at = 0;
    constructor(buffer) {
        if (!ArrayBuffer.isView(buffer)) throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('buffer', ['Buffer', 'TypedArray', 'DataView'], buffer);
        this.#bytes = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    }
    #take(n) {
        if (this.#at + n > this.#bytes.length) throw new Error('Unable to deserialize cloned data.');
        this.#at += n;
        return this.#bytes.subarray(this.#at - n, this.#at);
    }
    readHeader() {
        const head = this.#take(2);
        if (head[0] !== 0xff || head[1] !== kVersion) throw new Error('Unable to deserialize cloned data due to invalid or unsupported version.');
        return true;
    }
    readValue() { return serialize.deserialize(this.#take(this.readUint32())); }
    transferArrayBuffer(id, arrayBuffer) {}
    getWireFormatVersion() { return kVersion; }
    readUint32() { return this.#take(4).readUInt32LE(0); }
    readUint64() { return [this.readUint32(), this.readUint32()]; }
    readDouble() { return this.#take(8).readDoubleLE(0); }
    readRawBytes(length) { return this.#take(length); }
}

module.exports = { Serializer, Deserializer, DefaultSerializer: class DefaultSerializer extends Serializer {}, DefaultDeserializer: class DefaultDeserializer extends Deserializer {} };
