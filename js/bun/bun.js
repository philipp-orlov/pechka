// The Bun global (match-bun.md T13-01): metadata, small utilities, and file I/O that grows with T13-02.
'use strict';

const adopt = require('internal/adopt');

/// Bun.inspect: Bun's own formatter (console.log's), not node's util.inspect.
function inspect(value, options) { return require('internal/bun_inspect').inspect(value, options); }
const path = require('node/path');

function sleep(ms) {
    if (ms instanceof Date) ms = ms.getTime() - Date.now();
    return new Promise((resolve) => (internal.fakeTimers || { setTimeout }).setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

/// A file that may be run: native.fs.access gives a negative errno when it may not, nothing when it may.
const executable = (p) => native.fs.kind(p) === 1 && !(native.fs.access(p, 1) < 0);
function which(command, options = {}) {
    const PATH = options.PATH || process.env.PATH || '';
    if (process.platform === 'win32') {
        // The system's search: PATHEXT's extensions, a name with a separator taken as a path.
        const named = /[\\/]/.test(command) ? path.resolve(options.cwd || process.cwd(), command) : command;
        return native.io.which(named, PATH);
    }
    if (command.includes('/')) {
        const p = path.resolve(options.cwd || process.cwd(), command);
        return executable(p) ? p : null;
    }
    for (const dir of PATH.split(':')) {
        if (!dir) continue;
        const p = path.resolve(options.cwd || process.cwd(), dir, command);
        if (executable(p)) return p;
    }
    return null;
}

function escapeHTML(s) { return native.text.escapeHtml(typeof s === 'string' ? s : String(s)); }

let ansiColor;
/// Bun.stringWidth: the columns a text takes in a terminal, by clusters and Bun's width tables.
function stringWidth(s, options) {
    if (s === undefined) return 0;
    const o = options === undefined || options === null ? undefined : options;
    ansiColor ??= require('bun/ansi_color');
    return ansiColor.textWidth(typeof s === 'string' ? s : String(s), o !== undefined && o.ambiguousIsNarrow === false, o !== undefined && !!o.countAnsiEscapeCodes);
}

let lastV7 = 0, seqV7 = 0;
function randomUUIDv7(encoding = 'hex', timestamp) {
    if (!['hex', 'buffer', 'base64', 'base64url'].includes(encoding)) {
        const e = new TypeError('Encoding must be one of base64, base64url, hex, or buffer');
        e.code = 'ERR_UNKNOWN_ENCODING';
        throw e;
    }
    let ms;
    if (timestamp === undefined) ms = Date.now();
    else {
        const { codes } = require('internal/errors');
        ms = timestamp instanceof Date ? timestamp.getTime() : timestamp;
        if (typeof ms !== 'number') {
            const e = new TypeError('timestamp must be a number or Date');
            e.code = 'ERR_INVALID_ARG_TYPE';
            throw e;
        }
        if (!Number.isInteger(ms)) throw codes.ERR_INVALID_ARG_TYPE('timestamp', 'integer', ms);
        if (ms < 0 || ms > 281474976710655) throw codes.ERR_OUT_OF_RANGE('timestamp', '>= 0 and <= 281474976710655', ms);
    }
    if (ms === lastV7) seqV7 = (seqV7 + 1) & 0xfff;
    else { lastV7 = ms; seqV7 = Math.floor(Math.random() * 0x1000); }
    const id = native.crypto.randomUUID(ms, seqV7);
    if (encoding === 'hex') return id;
    const bytes = Buffer.from(id.replaceAll('-', ''), 'hex');
    return encoding === 'buffer' ? bytes : bytes.toString(encoding);
}

const peek = (p) => native.kinds.settled(p);
peek.status = (p) => {
    const s = native.promiseState(p);
    if (s === undefined) return 'fulfilled';
    return ['pending', 'fulfilled', 'rejected'][s[0]];
};

function plainBytes(b) { return new Uint8Array(b.buffer, b.byteOffset, b.byteLength); }
/// The one-shot gzip and raw deflate of Bun.gzipSync and the others (libzip: libdeflate in one call, as Bun). Undefined
/// when an option other than `level` is given, or the data does not decode: node:zlib then does it, with its errors.
function oneShot(format, compress, data, options) {
    if (options !== undefined && options !== null) {
        for (const k in options) if (k !== 'level') return undefined;
    }
    let bytes;
    if (typeof data === 'string') bytes = Buffer.from(data);
    else if (data instanceof Uint8Array) bytes = data;
    else if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
    else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    else return undefined;
    if (compress) {
        const level = options && options.level !== undefined ? options.level : -1;
        if (typeof level !== 'number' || !(level === -1 || (level >= 0 && level <= 9))) return undefined;
        return native.zip.deflate(format, bytes, level);
    }
    const r = native.zip.inflate(format, bytes, undefined, null, true);
    return Array.isArray(r) ? undefined : r;
}
/// Bun.zstdCompressSync and zstdDecompressSync: a Buffer; Bun's error on bad data.
function zstd(compress, data, options) {
    const bytes = typeof data === 'string' ? Buffer.from(data) : data instanceof Uint8Array ? data
        : data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (compress) {
        const level = options && options.level !== undefined ? options.level : -1;
        if (level !== -1 && !(level >= 1 && level <= 22)) throw new RangeError('Compression level must be between 1 and 22');
        const r = native.zip.deflate(4, bytes, level);
        return adopt(r);
    }
    const r = native.zip.inflate(4, bytes);
    if (Array.isArray(r)) {
        const e = new Error('Decompression failed: InvalidZstdData');
        e.code = 'ERR_ZSTD';
        throw e;
    }
    return adopt(r);
}

const extras = () => require('bun/extras');

const Bun = {
    version: '1.5.0',
    revision: 'pechka-1.0.26.1205',
    get env() { return process.env; },
    get argv() { return process.argv; },
    get main() { return process.argv[1]; },
    get cwd() { return process.cwd(); },
    isMainThread: !native.worker.isWorker,
    nanoseconds: () => Math.floor(native.now() * 1e6),
    sleep,
    sleepSync(ms) {
        const end = native.now() + Number(ms);
        const sab = new Int32Array(new SharedArrayBuffer(4));
        while (native.now() < end) Atomics.wait(sab, 0, 0, Math.max(1, end - native.now()));
    },
    which,
    pathToFileURL: (p) => require('node/url').pathToFileURL(p),
    fileURLToPath: (u) => require('node/url').fileURLToPath(u),
    gc: () => native.gc(),
    inspect,
    deepEquals: (a, b, strict) => require('internal/deep_equal').deepEqual(a, b, strict ? true : 2),
    escapeHTML,
    stringWidth,
    stripANSI: (s) => native.text.stripEscapes(`${s}`),
    peek,
    randomUUIDv7,
    resolveSync: (specifier, from) => {
        const loader = require('internal/loader');
        try {
            return loader.resolve(specifier, from && from.endsWith('/') ? from + 'index.js' : from ? path.join(from, 'index.js') : null, true);
        } catch (e) {
            // The error names the directory that was given.
            if (e instanceof require('internal/messages').ResolveMessage && from) throw loader.notFound(String(specifier), from, true);
            throw e;
        }
    },
    resolve: async (specifier, from) => Bun.resolveSync(specifier, from),
    openInEditor() {},
    file: (target, options) => require('bun/file').file(target, options),
    write: (dest, data, options) => require('bun/file').write(dest, data, options),
    get stdin() { return require('bun/file').stdin; },
    get stdout() { return require('bun/file').stdout; },
    get stderr() { return require('bun/file').stderr; },
    get CryptoHasher() { return require('bun/hash').CryptoHasher; },
    get SHA1() { return require('bun/hash').SHA1; },
    get SHA224() { return require('bun/hash').SHA224; },
    get SHA256() { return require('bun/hash').SHA256; },
    get SHA384() { return require('bun/hash').SHA384; },
    get SHA512() { return require('bun/hash').SHA512; },
    get SHA512_256() { return require('bun/hash').SHA512_256; },
    get MD4() { return require('bun/hash').MD4; },
    get MD5() { return require('bun/hash').MD5; },
    get sha() { return require('bun/hash').sha; },
    get hash() { return require('bun/hash').hash; },
    get password() { return require('bun/password').password; },
    get $() { return require('bun/shell').$; },
    // Bun gives these as Uint8Array, not Buffer.
    gzipSync: (data, options) => oneShot(1, true, data, options) ?? plainBytes(require('node/zlib').gzipSync(data, options)),
    gunzipSync: (data, options) => oneShot(1, false, data, options) ?? plainBytes(require('node/zlib').gunzipSync(data, options)),
    deflateSync: (data, options) => oneShot(2, true, data, options) ?? plainBytes(require('node/zlib').deflateRawSync(data, options)),
    inflateSync: (data, options) => oneShot(2, false, data, options) ?? plainBytes(require('node/zlib').inflateRawSync(data, options)),
    zstdCompressSync: (data, options) => zstd(true, data, options),
    zstdDecompressSync: (data) => zstd(false, data),
    zstdCompress: (data, options) => new Promise((resolve, reject) => setImmediate(() => { try { resolve(zstd(true, data, options)); } catch (e) { reject(e); } })),
    zstdDecompress: (data) => new Promise((resolve, reject) => setImmediate(() => { try { resolve(zstd(false, data)); } catch (e) { reject(e); } })),
    serve: (options) => require('bun/serve').serve(options),
    build: (options) => require('bun/build').build(options),
    udpSocket: (options) => require('bun/udp').udpSocket(options),
    listen: (options) => require('bun/tcp').listen(options),
    get readableStreamToArray() { return extras().readableStreamToArray; },
    get readableStreamToBytes() { return extras().readableStreamToBytes; },
    get readableStreamToArrayBuffer() { return extras().readableStreamToArrayBuffer; },
    get readableStreamToText() { return extras().readableStreamToText; },
    get readableStreamToJSON() { return extras().readableStreamToJSON; },
    get readableStreamToBlob() { return extras().readableStreamToBlob; },
    get readableStreamToFormData() { return extras().readableStreamToFormData; },
    get ArrayBufferSink() { return extras().ArrayBufferSink; },
    get concatArrayBuffers() { return extras().concatArrayBuffers; },
    get allocUnsafe() { return extras().allocUnsafe; },
    get deepMatch() { return extras().deepMatch; },
    get indexOfLine() { return extras().indexOfLine; },
    get mmap() { return extras().mmap; },
    get randomUUIDv5() { return extras().randomUUIDv5; },
    get dns() { return require('bun/extras').dnsObject(); },
    get Cookie() { return require('bun/cookie').Cookie; },
    get CookieMap() { return require('bun/cookie').CookieMap; },
    get FFI() { return require('bun/ffi')[Symbol.for('Bun.FFI')]; },
    get secrets() { return require('bun/secrets').secrets; },
    get enableANSIColors() { return Boolean(process.stdout.isTTY && !process.env.NO_COLOR); },
    get version_with_sha() { return `v${Bun.version} (pechka)`; },
    get embeddedFiles() { return native.standalone === undefined ? [] : require('bun/embedded').embeddedFiles(); },
    origin: '',
    fetch: function fetch(input, init) { return globalThis.fetch(input, init); },
    jest: function jest() { return require('bun/test'); },
    connect: (options) => require('bun/tcp').connect(options),
    get Glob() { return require('bun/glob').Glob; },
    get RedisClient() { return require('bun/redis').RedisClient; },
    get SQL() { return require('bun/sql').SQL; },
    get S3Client() { return require('bun/s3').S3Client; },
    get s3() { return require('bun/s3').s3; },
    get sql() { return require('bun/sql').sql; },
    get postgres() { return require('bun/sql').sql; },
    get redis() { return require('bun/redis').redis; },
    get FileSystemRouter() { return require('bun/fs_router').FileSystemRouter; },
    get Archive() { return require('bun/archive').Archive; },
    get diff() { return require('bun/diff').diff; },
    get FetchSession() { return require('bun/fetch_session').FetchSession; },
    get ModuleGraph() { return require('bun/module_graph').ModuleGraph; },
    get Terminal() { return require('bun/terminal').Terminal; },
    get WebView() { return require('bun/webview').WebView; },
    get Image() { return require('bun/image').Image; },
    get cron() { return require('bun/cron_csrf').cron; },
    get CSRF() { return require('bun/cron_csrf').CSRF; },
    get XML() { return require('bun/xml').XML; },
    get markdown() { return require('bun/markdown').markdown; },
    get plugin() { return require('internal/loader').plugin; },
    get sliceAnsi() { return require('bun/ansi_color').sliceAnsi; },
    get wrapAnsi() { return require('bun/ansi_color').wrapAnsi; },
    get color() { return require('bun/ansi_color').color; },
    get JSONC() { return require('bun/json_formats').JSONC; },
    get JSON5() { return require('bun/json_formats').JSON5; },
    get JSONL() { return require('bun/json_formats').JSONL; },
    get TOML() { return require('bun/toml'); },
    get YAML() { return require('bun/yaml'); },
    get Transpiler() { return require('bun/build').Transpiler; },
    semver: {
        satisfies: (version, range) => require('internal/semver').satisfies(String(version), String(range)),
        order: (a, b) => require('internal/semver').compare(String(a), String(b)),
    },
    spawn: (cmd, options) => require('bun/spawn').spawn(cmd, options),
    spawnSync: (cmd, options) => require('bun/spawn').spawnSync(cmd, options),
    shrink() {},
    registerMacro: function registerMacro(id) { return require('internal/macros').registerMacro(id, arguments[1]); },
    generateHeapSnapshot: function generateHeapSnapshot(format, encoding) { return require('bun/heap_snapshot').generateHeapSnapshot(format, encoding); },
    get unsafe() { return require('bun/unsafe').unsafe; },
};
inspect.custom = Symbol.for('nodejs.util.inspect.custom');
// True in an executable that `pechka build --compile` made.
Object.defineProperty(Bun, 'isStandaloneExecutable', { value: native.standalone !== undefined, writable: false, enumerable: true, configurable: false });

// A member that loads its module on the first read becomes a data property then, as it is in Bun: a later read
// (`Bun.hash(key)` in a loop) is a property read, with no call. The members below give a new value at each read.
const kLive = new Set(['env', 'argv', 'main', 'cwd', 'enableANSIColors', 'version_with_sha']);
for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(Bun))) {
    if (!d.get || d.set || kLive.has(name)) continue;
    const keep = (value) => Object.defineProperty(Bun, name, { value, writable: true, enumerable: true, configurable: true });
    Object.defineProperty(Bun, name, {
        get() { const value = d.get.call(Bun); keep(value); return value; },
        set: keep,
        enumerable: true,
        configurable: true,
    });
}

module.exports = { Bun };
