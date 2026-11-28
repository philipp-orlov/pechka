// node:zlib (match-bun.md T5-12) on libcore's libzip: deflate, inflate, gzip, gunzip, raw and unzip, as sync calls,
// callbacks, promises (util.promisify) and Transform streams; crc32; constants. Zstandard (zstdCompress and the
// rest) when libzip has it. Brotli: not yet.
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
};

// format: 0 zlib, 1 gzip, 2 raw, 3 auto
const kinds = {
    Deflate: { deflate: true, format: 0 }, Inflate: { deflate: false, format: 0 },
    Gzip: { deflate: true, format: 1 }, Gunzip: { deflate: false, format: 1 },
    DeflateRaw: { deflate: true, format: 2 }, InflateRaw: { deflate: false, format: 2 },
    Unzip: { deflate: false, format: 3 },
    ZstdCompress: { deflate: true, format: 4 }, ZstdDecompress: { deflate: false, format: 4 },
};
const kZstdLevel = 100;  // ZSTD_c_compressionLevel
/// The level an options object asks for: `level`, or for zstd its params[ZSTD_c_compressionLevel]; -1 the default.
function levelOf(k, opts) {
    if (k.format === 4) return opts.params && opts.params[kZstdLevel] !== undefined ? opts.params[kZstdLevel] : -1;
    return opts.level === undefined ? -1 : opts.level;
}

function input(buffer) {
    if (typeof buffer === 'string') return Buffer.from(buffer);
    if (buffer instanceof ArrayBuffer) return new Uint8Array(buffer);
    if (ArrayBuffer.isView(buffer)) return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('buffer', 'string or an instance of Buffer, TypedArray, DataView, or ArrayBuffer', buffer);
}
function zlibError(r) {
    const tooLarge = r[0] === -2;
    const e = tooLarge ? new RangeError('Cannot create a Buffer larger than the maxOutputLength') : new Error(r[1] || 'invalid data');
    e.code = tooLarge ? 'ERR_BUFFER_TOO_LARGE' : r[1] === 'unexpected end of file' ? 'Z_BUF_ERROR' : 'Z_DATA_ERROR';
    e.errno = tooLarge ? undefined : r[1] === 'unexpected end of file' ? -5 : -3;
    return e;
}
function toBuffer(u8) { return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength); }

function syncFor(kind) {
    const k = kinds[kind];
    return function (buffer, opts = {}) {
        const data = input(buffer);
        if (k.deflate) {
            return toBuffer(nz.deflate(k.format, data, levelOf(k, opts), opts.windowBits, opts.memLevel, opts.strategy));
        }
        const r = nz.inflate(k.format, data, opts.maxOutputLength);
        if (Array.isArray(r)) throw zlibError(r);
        return toBuffer(r);
    };
}
function asyncFor(sync) {
    return function (buffer, opts, cb) {
        if (typeof opts === 'function') { cb = opts; opts = {}; }
        let r, err = null;
        try { r = sync(buffer, opts); } catch (e) { err = e; }
        // Node runs these on its pool: the callback comes in a later round of the loop, not before the microtasks.
        setImmediate(cb, err, r);
    };
}

class ZlibBase extends Transform {
    constructor(kind, opts = {}) {
        super(Object.assign({}, opts, { readableObjectMode: false, writableObjectMode: false }));
        const k = kinds[kind];
        this._kind = kind;
        this._handle = nz.stream(k.deflate, k.format, levelOf(k, opts), opts.windowBits, opts.memLevel,
            opts.strategy, opts.maxOutputLength, opts.dictionary === undefined ? null : input(opts.dictionary));
        this._finishFlush = opts.finishFlush === undefined ? 4 : opts.finishFlush;
        this.bytesWritten = 0;
        this._closed = false;
    }
    _run(chunk, flush) {
        const r = nz.streamWrite(this._handle, chunk, flush);
        if (Array.isArray(r)) throw zlibError(r);
        return r;
    }
    _transform(chunk, encoding, cb) {
        let out;
        try {
            const data = input(chunk);
            this.bytesWritten += data.length;
            out = this._run(data, 0);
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
        if (typeof kind === 'function') { cb = kind; kind = 3; }
        let out;
        try { out = this._run(null, kind === undefined ? 3 : kind); } catch (e) { this.destroy(e); return; }
        if (out.length) this.push(toBuffer(out));
        if (cb) process.nextTick(cb);
    }
    params(level, strategy, cb) { if (cb) process.nextTick(cb); }
    reset() {}
    close(cb) { this._closed = true; if (cb) this.once('close', cb); this.destroy(); }
}

const { promisify } = require('node/util');
const zlib = { constants, codes: { Z_OK: 0, Z_STREAM_END: 1, Z_NEED_DICT: 2, Z_ERRNO: -1, Z_STREAM_ERROR: -2, Z_DATA_ERROR: -3 } };
for (const kind of Object.keys(kinds)) {
    const C = class extends ZlibBase { constructor(opts) { super(kind, opts); } };
    Object.defineProperty(C, 'name', { value: kind });
    zlib[kind] = C;
    zlib['create' + kind] = (opts) => new C(opts);
    const lower = kind[0].toLowerCase() + kind.slice(1);
    const sync = syncFor(kind);
    zlib[lower + 'Sync'] = sync;
    zlib[lower] = asyncFor(sync);
}
Object.assign(zlib, constants);
zlib.crc32 = (data, value = 0) => nz.crc32(typeof data === 'string' ? data : input(data), value);
function noBrotli() { throw require('internal/errors').notImplemented('brotli in node:zlib'); }
for (const n of ['brotliCompress', 'brotliCompressSync', 'brotliDecompress', 'brotliDecompressSync', 'createBrotliCompress', 'createBrotliDecompress'])
    zlib[n] = noBrotli;
Object.assign(constants, {
    ZSTD_e_continue: 0, ZSTD_e_flush: 1, ZSTD_e_end: 2, ZSTD_fast: 1, ZSTD_dfast: 2, ZSTD_greedy: 3, ZSTD_lazy: 4,
    ZSTD_lazy2: 5, ZSTD_btlazy2: 6, ZSTD_btopt: 7, ZSTD_btultra: 8, ZSTD_btultra2: 9, ZSTD_c_compressionLevel: 100,
    ZSTD_c_windowLog: 101, ZSTD_c_hashLog: 102, ZSTD_c_chainLog: 103, ZSTD_c_searchLog: 104, ZSTD_c_minMatch: 105,
    ZSTD_c_targetLength: 106, ZSTD_c_strategy: 107, ZSTD_c_enableLongDistanceMatching: 160, ZSTD_c_checksumFlag: 201,
    ZSTD_c_contentSizeFlag: 200, ZSTD_c_dictIDFlag: 202, ZSTD_c_nbWorkers: 400, ZSTD_d_windowLogMax: 100,
    ZSTD_CLEVEL_DEFAULT: 3,
});
for (const name of ['zstdCompress', 'zstdDecompress']) {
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
