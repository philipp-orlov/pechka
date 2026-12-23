// CompressionStream and DecompressionStream: libzip's streams (those of node:zlib) as a TransformStream. The formats
// are Bun's: deflate, deflate-raw, gzip, brotli, zstd.
'use strict';

const nz = native.zip;
// native.zip's formats (node/zlib.js `kinds`).
const formats = { deflate: 0, 'deflate-raw': 2, gzip: 1, brotli: 5, zstd: 4 };

function codeError(message, code) {
    const e = new TypeError(message);
    if (code !== undefined) e.code = code;
    return e;
}
function received(v) {
    if (v === undefined) return 'undefined';
    if (typeof v === 'function') return `function ${v.name}`;
    if (typeof v === 'object') return `an instance of ${v.constructor && v.constructor.name ? v.constructor.name : 'Object'}`;
    return `type ${typeof v} (${require('internal/inspect').inspect(v)})`;
}
/// A chunk as bytes: a BufferSource, or a string as Bun takes it.
function bytesOf(chunk) {
    if (typeof chunk === 'string') return native.text.encodeUtf8(chunk);
    if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
    if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    if (chunk === null) throw codeError('May not write null values to stream', 'ERR_STREAM_NULL_VALUES');
    throw codeError(`The "chunk" argument must be of type BufferSource. Received ${received(chunk)}`, 'ERR_INVALID_ARG_TYPE');
}

/// The TransformStream of one direction and format.
function transformFor(compress, format, strategy) {
    if (!Object.prototype.hasOwnProperty.call(formats, format)) {
        throw codeError(`The argument 'format' must be one of: deflate, deflate-raw, gzip, brotli, zstd. Received ${require('internal/inspect').inspect(format)}`, 'ERR_INVALID_ARG_VALUE');
    }
    let level = -1;
    if (compress && strategy !== undefined && strategy !== null && strategy.level !== undefined) {
        level = Number(strategy.level);
        const min = format === 'zstd' ? 1 : 0, max = format === 'zstd' ? 22 : format === 'brotli' ? 11 : 9;
        if (!Number.isInteger(level) || level < min || level > max)
            throw new RangeError(`The compression level must be an integer between ${min} and ${max} for ${format}`);
    }
    const handle = nz.stream(compress, formats[format], level, undefined, undefined, undefined, undefined, null, null);
    let empty = true;
    const run = (chunk, flush, controller) => {
        const r = nz.streamWrite(handle, chunk, flush);
        if (Array.isArray(r)) {
            // The decoder's words, as Bun has them.
            if (r[1] === 'unexpected end of file') throw codeError(r[1]);
            throw codeError(format === 'zstd' ? 'zstd decode failed' : 'inflate failed');
        }
        if (!compress && nz.streamTrailing(handle) !== 0) {
            // (A gzip stream goes on to the next member, which the bytes are not.)
            if (format === 'gzip') throw codeError('inflate failed');
            throw codeError('Trailing junk found after the end of the compressed stream', 'ERR_TRAILING_JUNK_AFTER_STREAM_END');
        }
        if (r.length !== 0) controller.enqueue(r);
    };
    // The readable side takes 64 KiB before a write waits for a reader.
    return new TransformStream({
        transform(chunk, controller) {
            const bytes = bytesOf(chunk);
            if (bytes.length !== 0) empty = false;
            run(bytes, 0, controller);
        },
        flush(controller) {
            if (empty && !compress) throw codeError('unexpected end of file');
            run(null, 4, controller);
        },
    }, undefined, { highWaterMark: 65536, size: (chunk) => chunk.byteLength });
}

const kStream = Symbol('stream');
function define(C, name) {
    for (const side of ['readable', 'writable']) Object.defineProperty(C.prototype, side, { enumerable: true });
    Object.defineProperty(C.prototype, Symbol.toStringTag, { value: name, configurable: true });
    Object.defineProperty(C.prototype, Symbol.for('nodejs.util.inspect.custom'), {
        value(depth, options, inspect) { return name + ' ' + inspect({ readable: this.readable, writable: this.writable }, options); },
        writable: true, configurable: true,
    });
}

class CompressionStream {
    constructor(format, strategy = undefined) { Object.defineProperty(this, kStream, { value: transformFor(true, format, strategy) }); }
    get readable() { return this[kStream].readable; }
    get writable() { return this[kStream].writable; }
}
define(CompressionStream, 'CompressionStream');

class DecompressionStream {
    constructor(format) { Object.defineProperty(this, kStream, { value: transformFor(false, format) }); }
    get readable() { return this[kStream].readable; }
    get writable() { return this[kStream].writable; }
}
define(DecompressionStream, 'DecompressionStream');

module.exports = { CompressionStream, DecompressionStream };
