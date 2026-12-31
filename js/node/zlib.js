// node:zlib (match-bun.md T5-12) on libcore's libzip: deflate, inflate, gzip, gunzip, raw and unzip, as sync calls,
// callbacks, promises (util.promisify) and Transform streams; crc32; constants. Zstandard (zstdCompress and the
// rest) and Brotli (brotliCompress and the rest) when libzip has them.
'use strict';

const nz = native.zip;
const { Transform } = require('node/stream');

const constants = {
    Z_NO_FLUSH: 0, Z_PARTIAL_FLUSH: 1, Z_SYNC_FLUSH: 2, Z_FULL_FLUSH: 3, Z_FINISH: 4, Z_BLOCK: 5, Z_OK: 0, Z_STREAM_END: 1,
    Z_NEED_DICT: 2, Z_ERRNO: -1, Z_STREAM_ERROR: -2, Z_DATA_ERROR: -3, Z_MEM_ERROR: -4, Z_BUF_ERROR: -5, Z_VERSION_ERROR: -6,
    Z_NO_COMPRESSION: 0, Z_BEST_SPEED: 1, Z_BEST_COMPRESSION: 9, Z_DEFAULT_COMPRESSION: -1, Z_FILTERED: 1, Z_HUFFMAN_ONLY: 2,
    Z_RLE: 3, Z_FIXED: 4, Z_DEFAULT_STRATEGY: 0, ZLIB_VERNUM: 4865, DEFLATE: 1, INFLATE: 2, GZIP: 3, GUNZIP: 4, DEFLATERAW: 5,
    INFLATERAW: 6, UNZIP: 7, Z_MIN_WINDOWBITS: 8, Z_MAX_WINDOWBITS: 15, Z_DEFAULT_WINDOWBITS: 15, Z_MIN_CHUNK: 64,
    Z_MAX_CHUNK: Infinity, Z_DEFAULT_CHUNK: 16384, Z_MIN_MEMLEVEL: 1, Z_MAX_MEMLEVEL: 9, Z_DEFAULT_MEMLEVEL: 8,
    Z_MIN_LEVEL: -1, Z_MAX_LEVEL: 9, Z_DEFAULT_LEVEL: -1,
    BROTLI_DECODER_ERROR_FORMAT_BLOCK_SWITCH: -17, ZSTD_c_ldmHashLog: 161, ZSTD_c_ldmMinMatch: 162, ZSTD_c_ldmBucketSizeLog: 163,
    ZSTD_c_ldmHashRateLog: 164, ZSTD_c_jobSize: 401, ZSTD_c_overlapLog: 402, ZSTD_error_no_error: 0,
    ZSTD_error_GENERIC: 1, ZSTD_error_prefix_unknown: 10, ZSTD_error_version_unsupported: 12, ZSTD_error_frameParameter_unsupported: 14,
    ZSTD_error_frameParameter_windowTooLarge: 16, ZSTD_error_corruption_detected: 20, ZSTD_error_checksum_wrong: 22, ZSTD_error_literals_headerWrong: 24,
    ZSTD_error_dictionary_corrupted: 30, ZSTD_error_dictionary_wrong: 32, ZSTD_error_dictionaryCreation_failed: 34, ZSTD_error_parameter_unsupported: 40,
    ZSTD_error_parameter_combination_unsupported: 41, ZSTD_error_parameter_outOfBound: 42, ZSTD_error_tableLog_tooLarge: 44, ZSTD_error_maxSymbolValue_tooLarge: 46,
    ZSTD_error_maxSymbolValue_tooSmall: 48, ZSTD_error_stabilityCondition_notRespected: 50, ZSTD_error_stage_wrong: 60, ZSTD_error_init_missing: 62,
    ZSTD_error_memory_allocation: 64, ZSTD_error_workSpace_tooSmall: 66, ZSTD_error_dstSize_tooSmall: 70, ZSTD_error_srcSize_wrong: 72,
    ZSTD_error_dstBuffer_null: 74, ZSTD_error_noForwardProgress_destFull: 80, ZSTD_error_noForwardProgress_inputEmpty: 82,
};

// format: 0 zlib, 1 gzip, 2 raw, 3 auto
const kinds = {
    Deflate: { deflate: true, format: 0 }, Inflate: { deflate: false, format: 0 },
    Gzip: { deflate: true, format: 1 }, Gunzip: { deflate: false, format: 1 },
    DeflateRaw: { deflate: true, format: 2 }, InflateRaw: { deflate: false, format: 2 },
    Unzip: { deflate: false, format: 3 },
    ZstdCompress: { deflate: true, format: 4 }, ZstdDecompress: { deflate: false, format: 4 },
    BrotliCompress: { deflate: true, format: 5 }, BrotliDecompress: { deflate: false, format: 5 },
};
const kZstdLevel = 100;  // ZSTD_c_compressionLevel
/// The level an options object asks for: `level`, or for zstd its params[ZSTD_c_compressionLevel]; -1 the default.
function levelOf(k, opts) {
    if (k.format === 5) return -1;  // brotli: the quality comes in `params`
    if (k.format === 4) return opts.params && opts.params[kZstdLevel] !== undefined ? opts.params[kZstdLevel] : -1;
    return opts.level === undefined ? -1 : opts.level;
}

function input(buffer) {
    if (typeof buffer === 'string') return Buffer.from(buffer);
    if (buffer instanceof Uint8Array) return buffer;
    if (buffer instanceof ArrayBuffer) return new Uint8Array(buffer);
    if (ArrayBuffer.isView(buffer)) return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('buffer', 'string or an instance of Buffer, TypedArray, DataView, or ArrayBuffer', buffer);
}
/// Brotli's `params` object as the flat [key, value, ...] the native takes; null for the others.
function paramsOf(k, opts) {
    if (k.format !== 5 || !opts.params) return null;
    const flat = [];
    for (const key of Object.keys(opts.params)) {
        const v = opts.params[key];
        flat.push(Number(key), typeof v === 'boolean' ? Number(v) : v);
    }
    return flat;
}
/// A zstd stream's handle when the options ask for more than a level; undefined: they do not. The errors are Node's.
function zstdHandle(k, opts) {
    const size = opts.pledgedSrcSize;
    if (k.deflate && size !== undefined) {
        const wrong = typeof size !== 'number' ? 'a number' : !Number.isSafeInteger(size) ? 'a safe integer' : size < 0 ? 'non-negative' : '';
        if (wrong) throw codeError(typeof size !== 'number' ? TypeError : RangeError, typeof size !== 'number' ? 'ERR_INVALID_ARG_TYPE' : 'ERR_OUT_OF_RANGE', `pledgedSrcSize must be ${wrong}`);
    }
    const flat = [];
    for (const key of Object.keys(opts.params || {})) {
        const n = Number(key), v = opts.params[key];
        if (!Number.isInteger(n) || n < 0 || n > (k.deflate ? 402 : 100)) throw codeError(RangeError, 'ERR_ZSTD_INVALID_PARAM', `${key} is not a valid zstd parameter`);
        if (typeof v !== 'number' && typeof v !== 'boolean') throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('options.params[key]', 'number', v);
        flat.push(n, Number(v));
    }
    let handle;
    if (!k.deflate) {  // (The one parameter: a limit of the window's size. libzip has its own.)
        for (let i = 0; i < flat.length; i += 2) if (flat[i] !== 100 || (flat[i + 1] !== 0 && !(flat[i + 1] >= 10 && flat[i + 1] <= 31))) handle = null;
    } else if (size !== undefined || flat.length > 2 || (flat.length && flat[0] !== kZstdLevel)) handle = nz.zstdStream(flat, size) || null;
    if (handle === null) throw codeError(Error, 'ERR_ZLIB_INITIALIZATION_FAILED', 'Setting parameter failed');
    return handle;
}
function codeError(Type, code, message) {
    const e = new Type(message);
    e.code = code;
    return e;
}
function zlibError(r, k, max, dictionary) {
    if (r[1] === 'missing dictionary') {
        const e = codeError(Error, 'Z_NEED_DICT', dictionary === undefined ? 'Missing dictionary' : 'Bad dictionary');
        e.errno = 2;
        return e;
    }
    const number = k && k.format === 4 && r[0] === -1 ? nz.zstdError(r[1]) : 0;
    if (number) {
        const e = new Error(r[1]);
        e.errno = number;
        e.code = Object.keys(constants).find((name) => name.startsWith('ZSTD_error_') && constants[name] === number);
        return e;
    }
    if (k && k.format === 5 && r[0] === -1 && r[1] !== 'unexpected end of file') {
        // As node: the decoder's error name in the code, its number in errno.
        const e = new Error('Decompression failed');
        e.errno = constants['BROTLI_DECODER' + r[1]];
        e.code = 'ERR_' + r[1];  // Bun's spelling: ERR__ERROR_FORMAT_PADDING_1
        return e;
    }
    const tooLarge = r[0] === -2;
    const e = tooLarge ? new RangeError(`Cannot create a Buffer larger than ${max} bytes`) : new Error(r[1] || 'invalid data');
    e.code = tooLarge ? 'ERR_BUFFER_TOO_LARGE' : r[1] === 'unexpected end of file' ? 'Z_BUF_ERROR' : 'Z_DATA_ERROR';
    e.errno = tooLarge ? undefined : r[1] === 'unexpected end of file' ? -5 : -3;
    return e;
}
// (What one call makes is a Buffer already, but for much data, which is given up as it is.)
function toBuffer(u8) { return u8 instanceof Buffer ? u8 : Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength); }

function flushOfBrotli(kind) { return [0, 2, 4, 2][kind]; }
function streamOf(k, opts) {
    return nz.stream(k.deflate, k.format, levelOf(k, opts), opts.windowBits, opts.memLevel, opts.strategy, opts.maxOutputLength,
        opts.dictionary === undefined ? null : input(opts.dictionary), paramsOf(k, opts));
}
/// What a native gave for the whole of the data, as a Buffer; throws its error.
function whole(k, r, opts) {
    if (Array.isArray(r)) throw zlibError(r, k, k.deflate ? undefined : opts.maxOutputLength);
    if (k.deflate && r.length > opts.maxOutputLength) throw zlibError([-2], k, opts.maxOutputLength);
    return toBuffer(r);
}
/// Whether the options ask for what a stream does and one call does not: a dictionary, or an end that is not one.
function needsStream(k, opts) {
    return k.format !== 4 && (opts.dictionary !== undefined || (opts.finishFlush !== undefined && opts.finishFlush !== (k.format === 5 ? 2 : 4)));
}
function syncFor(kind) {
    const k = kinds[kind];
    return function (buffer, opts = {}) {
        const data = input(buffer), brotli = k.format === 5;
        if (needsStream(k, opts)) {
            const end = opts.finishFlush === undefined ? 4 : brotli ? flushOfBrotli(opts.finishFlush) : opts.finishFlush;
            const r = nz.streamWrite(streamOf(k, opts), data, end);
            if (Array.isArray(r)) throw zlibError(r, k, opts.maxOutputLength, opts.dictionary);
            return toBuffer(r);
        }
        if (k.deflate) {
            const handle = k.format === 4 ? zstdHandle(k, opts) : undefined;
            // (All at once zstd takes the size that is there.)
            if (k.format === 4 && opts.pledgedSrcSize !== undefined && opts.pledgedSrcSize !== data.length) throw zlibError([-1, 'Src size is incorrect'], k);
            return whole(k, handle ? nz.streamWrite(handle, data, 4)
                : nz.deflate(k.format, data, levelOf(k, opts), opts.windowBits, opts.memLevel, opts.strategy, paramsOf(k, opts), Buffer.prototype), opts);
        }
        if (k.format === 4 && opts.params) zstdHandle(k, opts);
        return whole(k, nz.inflate(k.format, data, opts.maxOutputLength, paramsOf(k, opts), false, Buffer.prototype), opts);
    };
}
/// From so many bytes the work goes to the pool: less takes about as long as the way there.
const kLater = 32768;
function asyncFor(kind, sync) {
    const k = kinds[kind];
    return function (buffer, opts, cb) {
        if (typeof opts === 'function') { cb = opts; opts = {}; }
        const data = input(buffer), o = opts ?? {};
        let r, err = null;
        try {
            if (data.length >= kLater && !needsStream(k, o) && (k.format !== 4 || (o.params === undefined && o.pledgedSrcSize === undefined))) {
                const done = (made) => {
                    try { r = whole(k, made, o); } catch (e) { err = e; }
                    setImmediate(cb, err, r);
                };
                if (k.deflate) nz.deflateLater(k.format, data, levelOf(k, o), o.windowBits, o.memLevel, o.strategy, paramsOf(k, o), Buffer.prototype, done);
                else nz.inflateLater(k.format, data, o.maxOutputLength, paramsOf(k, o), Buffer.prototype, done);
                return;
            }
            r = sync(buffer, opts);
        } catch (e) { err = e; }
        // Node runs these on its pool: the callback comes in a later round of the loop, not before the microtasks.
        setImmediate(cb, err, r);
    };
}

/// Node's binding of a stream, for packages that call it (pngjs): one step at a time from one buffer to another.
class Handle {
    #stream; #step; #rest = null;
    constructor(stream, step) { this.#stream = stream; this.#step = step; }
    /// As much as there is room for in `out`; the stream's `_writeState` says how much of both is left.
    writeSync(flush, data, from, size, out, at, room) {
        const state = this.#stream._writeState;
        let made = this.#rest;
        if (made === null || size > 0) {
            let r;
            try { r = this.#step(size > 0 ? data.subarray(from, from + size) : null, flush); } catch (e) { state[0] = room; state[1] = 0; this.onerror(e); return; }
            made = made === null ? r : Buffer.concat([made, r]);
        }
        const n = Math.min(made.length, room);
        out.set(made.subarray(0, n), at);
        this.#rest = n === made.length && n < room ? null : made.subarray(n);
        state[0] = room - n; state[1] = 0;
    }
    write(flush, data, from, size, out, at, room) { this.writeSync(flush, data, from, size, out, at, room); if (this.callback) process.nextTick(this.callback.bind(this)); }
    onerror(e) { this.#stream.destroy(e); }
    close() {}
    reset() {}
    params() {}
}

class ZlibBase extends Transform {
    #native; #handle; #outBuffer; #writeState;
    constructor(kind, opts = {}) {
        super(Object.assign({}, opts, { readableObjectMode: false, writableObjectMode: false }));
        const k = kinds[kind];
        this._kind = kind;
        this._k = k;
        this.#native = (k.format === 4 && zstdHandle(k, opts)) || streamOf(k, opts);
        // Brotli's flush kinds are BROTLI_OPERATION_*: process 0, flush 1, finish 2.
        this._brotli = k.format === 5;
        this._maxOutput = opts.maxOutputLength;
        this._dictionary = opts.dictionary;
        this._finishFlush = opts.finishFlush === undefined ? 4 : this._flushOf(opts.finishFlush);
        this.bytesWritten = this._given = 0;
        this._isInflate = !k.deflate && k.format < 4;
        this._closed = false;
        this._chunkSize = opts.chunkSize || 16384;
        this._outOffset = 0;
    }
    // What Node's own streams have and packages use. Made when it is asked for.
    get _handle() { return this.#handle === undefined ? this.#handle = this._closed ? null : new Handle(this, (chunk, flush) => this._run(chunk, this._flushOf(flush))) : this.#handle; }
    set _handle(v) { this.#handle = v; }
    get _outBuffer() { return this.#outBuffer ??= Buffer.allocUnsafe(this._chunkSize); }
    set _outBuffer(v) { this.#outBuffer = v; }
    get _writeState() { return this.#writeState ??= new Uint32Array(2); }
    get _finishFlushFlag() { return this._brotli ? 2 : this._finishFlush; }
    get _maxOutputLength() { return this._maxOutput === undefined ? require('node/buffer').kMaxLength : this._maxOutput; }
    /// The output for a chunk at once, and then the stream is closed; with a callback the output is the stream's, as ever.
    _processChunk(chunk, flush, cb) {
        const make = () => { const data = input(chunk); this.bytesWritten = this._given += data.length; return toBuffer(this._run(data, this._flushOf(flush))); };
        if (typeof cb === 'function') {
            let out;
            try { out = make(); } catch (e) { this.destroy(e); return; }
            if (out.length) this.push(out);
            setImmediate(cb);
            return;
        }
        try { return make(); } finally { this._closed = true; this.#handle = null; }
    }
    _flushOf(kind) { return this._brotli ? flushOfBrotli(kind) : kind; }
    _run(chunk, flush) {
        const r = nz.streamWrite(this.#native, chunk, flush);
        if (Array.isArray(r)) throw zlibError(r, this._k, this._maxOutput, this._dictionary);
        return r;
    }
    _transform(chunk, encoding, cb) {
        let out;
        try {
            const data = input(chunk);
            this.bytesWritten = this._given += data.length;
            out = this._run(data, 0);
            // (What follows the end is not read.)
            if (this._isInflate) this.bytesWritten = this._given - nz.streamTrailing(this.#native);
        } catch (e) { cb(e); return; }
        if (out.length) this.push(toBuffer(out));
        cb();
    }
    _flush(cb) {
        let out;
        try { out = this._run(null, this._finishFlush); } catch (e) { cb(e); return; }
        if (out.length) this.push(toBuffer(out));
        cb();
    }
    flush(kind, cb) {
        if (typeof kind === 'function') { cb = kind; kind = undefined; }
        if (kind === undefined) kind = this._brotli ? 1 : 3;
        let out;
        try { out = this._run(null, this._flushOf(kind)); } catch (e) { this.destroy(e); return; }
        if (out.length) this.push(toBuffer(out));
        if (cb) process.nextTick(cb);
    }
    params(level, strategy, cb) { if (cb) process.nextTick(cb); }
    reset() {}
    close(cb) { this._closed = true; this.#handle = null; if (cb) this.once('close', cb); this.destroy(); }
}

const { promisify } = require('node/util');
const codes = { Z_OK: 0, Z_STREAM_END: 1, Z_NEED_DICT: 2, Z_ERRNO: -1, Z_STREAM_ERROR: -2, Z_DATA_ERROR: -3, Z_MEM_ERROR: -4, Z_BUF_ERROR: -5, Z_VERSION_ERROR: -6 };
for (const name of Object.keys(codes)) codes[codes[name]] = name;  // and each number's name, as Node
const zlib = { constants, codes };
for (const kind of Object.keys(kinds)) {
    const C = class extends ZlibBase { constructor(opts) { super(kind, opts); } };
    Object.defineProperty(C, 'name', { value: kind });
    if (!kind.startsWith('Zstd')) native.kinds.callable(C);  // `Inflate.call(this, opts)` and `Inflate(opts)`, as in Node
    zlib[kind] = C;
    zlib['create' + kind] = (opts) => new C(opts);
    const lower = kind[0].toLowerCase() + kind.slice(1);
    const sync = syncFor(kind);
    zlib[lower + 'Sync'] = sync;
    zlib[lower] = asyncFor(kind, sync);
}
// The constants are the module's own too, as in Node: there to read, left out when the names are listed.
for (const name of Object.keys(constants)) {
    if (!/^(BROTLI|ZSTD)_/.test(name)) Object.defineProperty(zlib, name, { value: constants[name] });
}
zlib.crc32 = (data, value = 0) => nz.crc32(typeof data === 'string' ? data : input(data), value);
Object.assign(constants, {
    BROTLI_DECODE: 8, BROTLI_ENCODE: 9, ZSTD_COMPRESS: 10, ZSTD_DECOMPRESS: 11, BROTLI_OPERATION_PROCESS: 0,
    BROTLI_OPERATION_FLUSH: 1, BROTLI_OPERATION_FINISH: 2, BROTLI_OPERATION_EMIT_METADATA: 3, BROTLI_PARAM_MODE: 0,
    BROTLI_MODE_GENERIC: 0, BROTLI_MODE_TEXT: 1, BROTLI_MODE_FONT: 2, BROTLI_DEFAULT_MODE: 0, BROTLI_PARAM_QUALITY: 1,
    BROTLI_MIN_QUALITY: 0, BROTLI_MAX_QUALITY: 11, BROTLI_DEFAULT_QUALITY: 11, BROTLI_PARAM_LGWIN: 2,
    BROTLI_MIN_WINDOW_BITS: 10, BROTLI_MAX_WINDOW_BITS: 24, BROTLI_LARGE_MAX_WINDOW_BITS: 30, BROTLI_DEFAULT_WINDOW: 22,
    BROTLI_PARAM_LGBLOCK: 3, BROTLI_MIN_INPUT_BLOCK_BITS: 16, BROTLI_MAX_INPUT_BLOCK_BITS: 24,
    BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING: 4, BROTLI_PARAM_SIZE_HINT: 5, BROTLI_PARAM_LARGE_WINDOW: 6,
    BROTLI_PARAM_NPOSTFIX: 7, BROTLI_PARAM_NDIRECT: 8, BROTLI_DECODER_RESULT_ERROR: 0, BROTLI_DECODER_RESULT_SUCCESS: 1,
    BROTLI_DECODER_RESULT_NEEDS_MORE_INPUT: 2, BROTLI_DECODER_RESULT_NEEDS_MORE_OUTPUT: 3,
    BROTLI_DECODER_PARAM_DISABLE_RING_BUFFER_REALLOCATION: 0, BROTLI_DECODER_PARAM_LARGE_WINDOW: 1,
    BROTLI_DECODER_NO_ERROR: 0, BROTLI_DECODER_SUCCESS: 1, BROTLI_DECODER_NEEDS_MORE_INPUT: 2,
    BROTLI_DECODER_NEEDS_MORE_OUTPUT: 3, BROTLI_DECODER_ERROR_FORMAT_EXUBERANT_NIBBLE: -1,
    BROTLI_DECODER_ERROR_FORMAT_RESERVED: -2, BROTLI_DECODER_ERROR_FORMAT_EXUBERANT_META_NIBBLE: -3,
    BROTLI_DECODER_ERROR_FORMAT_SIMPLE_HUFFMAN_ALPHABET: -4, BROTLI_DECODER_ERROR_FORMAT_SIMPLE_HUFFMAN_SAME: -5,
    BROTLI_DECODER_ERROR_FORMAT_CL_SPACE: -6, BROTLI_DECODER_ERROR_FORMAT_HUFFMAN_SPACE: -7,
    BROTLI_DECODER_ERROR_FORMAT_CONTEXT_MAP_REPEAT: -8, BROTLI_DECODER_ERROR_FORMAT_BLOCK_LENGTH_1: -9,
    BROTLI_DECODER_ERROR_FORMAT_BLOCK_LENGTH_2: -10, BROTLI_DECODER_ERROR_FORMAT_TRANSFORM: -11,
    BROTLI_DECODER_ERROR_FORMAT_DICTIONARY: -12, BROTLI_DECODER_ERROR_FORMAT_WINDOW_BITS: -13,
    BROTLI_DECODER_ERROR_FORMAT_PADDING_1: -14, BROTLI_DECODER_ERROR_FORMAT_PADDING_2: -15,
    BROTLI_DECODER_ERROR_FORMAT_DISTANCE: -16, BROTLI_DECODER_ERROR_DICTIONARY_NOT_SET: -19,
    BROTLI_DECODER_ERROR_INVALID_ARGUMENTS: -20, BROTLI_DECODER_ERROR_ALLOC_CONTEXT_MODES: -21,
    BROTLI_DECODER_ERROR_ALLOC_TREE_GROUPS: -22, BROTLI_DECODER_ERROR_ALLOC_CONTEXT_MAP: -25,
    BROTLI_DECODER_ERROR_ALLOC_RING_BUFFER_1: -26, BROTLI_DECODER_ERROR_ALLOC_RING_BUFFER_2: -27,
    BROTLI_DECODER_ERROR_ALLOC_BLOCK_TYPE_TREES: -30, BROTLI_DECODER_ERROR_UNREACHABLE: -31,
});
Object.assign(constants, {
    ZSTD_e_continue: 0, ZSTD_e_flush: 1, ZSTD_e_end: 2, ZSTD_fast: 1, ZSTD_dfast: 2, ZSTD_greedy: 3, ZSTD_lazy: 4,
    ZSTD_lazy2: 5, ZSTD_btlazy2: 6, ZSTD_btopt: 7, ZSTD_btultra: 8, ZSTD_btultra2: 9, ZSTD_c_compressionLevel: 100,
    ZSTD_c_windowLog: 101, ZSTD_c_hashLog: 102, ZSTD_c_chainLog: 103, ZSTD_c_searchLog: 104, ZSTD_c_minMatch: 105,
    ZSTD_c_targetLength: 106, ZSTD_c_strategy: 107, ZSTD_c_enableLongDistanceMatching: 160, ZSTD_c_checksumFlag: 201,
    ZSTD_c_contentSizeFlag: 200, ZSTD_c_dictIDFlag: 202, ZSTD_c_nbWorkers: 400, ZSTD_d_windowLogMax: 100,
    ZSTD_CLEVEL_DEFAULT: 3,
});
for (const name of ['zstdCompress', 'zstdDecompress', 'brotliCompress', 'brotliDecompress']) {
    const fn = zlib[name];
    Object.defineProperty(fn, promisify.custom, {
        value: (buffer, opts) => new Promise((resolve, reject) => fn(buffer, opts || {}, (e, r) => (e ? reject(e) : resolve(r)))),
    });
}

for (const name of ['deflate', 'inflate', 'gzip', 'gunzip', 'deflateRaw', 'inflateRaw', 'unzip']) {
    const fn = zlib[name];
    Object.defineProperty(fn, promisify.custom, {
        value: (buffer, opts) => new Promise((resolve, reject) => fn(buffer, opts || {}, (e, r) => (e ? reject(e) : resolve(r)))),
    });
}

module.exports = zlib;
