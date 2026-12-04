// node:fs: the sync, callback and promise forms over one set of natives (sys::fs). A native returns a negative errno on
// failure; here that becomes Node's error object.
'use strict';

const fsn = native.fs;
const { uvException, codes } = require('internal/errors');
const pathModule = require('node/path');
const EventEmitter = require('node/events');

const C = fsn.constants;
const constants = Object.freeze(Object.assign({
    UV_FS_SYMLINK_DIR: 1, UV_FS_SYMLINK_JUNCTION: 2, UV_FS_COPYFILE_EXCL: 1, COPYFILE_EXCL: 1, UV_FS_COPYFILE_FICLONE: 2,
    COPYFILE_FICLONE: 2, UV_FS_COPYFILE_FICLONE_FORCE: 4, COPYFILE_FICLONE_FORCE: 4, S_IFMT: 0o170000, S_IFREG: 0o100000,
    S_IFDIR: 0o040000, S_IFCHR: 0o020000, S_IFBLK: 0o060000, S_IFIFO: 0o010000, S_IFLNK: 0o120000, S_IFSOCK: 0o140000,
    S_IRWXU: 0o700, S_IRUSR: 0o400, S_IWUSR: 0o200, S_IXUSR: 0o100, S_IRWXG: 0o70, S_IRGRP: 0o40, S_IWGRP: 0o20, S_IXGRP: 0o10,
    S_IRWXO: 0o7, S_IROTH: 0o4, S_IWOTH: 0o2, S_IXOTH: 0o1,
    UV_DIRENT_UNKNOWN: 0, UV_DIRENT_FILE: 1, UV_DIRENT_DIR: 2, UV_DIRENT_LINK: 3, UV_DIRENT_FIFO: 4, UV_DIRENT_SOCKET: 5,
    UV_DIRENT_CHAR: 6, UV_DIRENT_BLOCK: 7, UV_FS_O_FILEMAP: 0, EXTENSIONLESS_FORMAT_JAVASCRIPT: 0, EXTENSIONLESS_FORMAT_WASM: 1,
}, C, native.fsx.flags && { O_NOATIME: native.fsx.flags[0], O_DSYNC: native.fsx.flags[1], O_DIRECT: native.fsx.flags[2] }));

// ---- arguments ----
function toPath(p, name = 'path') {
    if (typeof p === 'string') return p;
    if (p instanceof URL) {
        if (p.protocol !== 'file:') throw codes.ERR_INVALID_ARG_VALUE(name, p, 'must be a file URL');
        return process.platform === 'win32' ? require('node/url').fileURLToPath(p) : decodeURIComponent(p.pathname);
    }
    if (p instanceof Uint8Array) return Buffer.from(p).toString();
    throw codes.ERR_INVALID_ARG_TYPE(name, 'string or an instance of Buffer or URL', p);
}

function optionsOf(options, defaults) {
    if (options === undefined || options === null || typeof options === 'function') return defaults;
    if (typeof options === 'string') return Object.assign({}, defaults, { encoding: options });
    return Object.assign({}, defaults, options);
}

function stringToFlags(flags) {
    if (typeof flags === 'number') return flags;
    if (flags === undefined || flags === null) return C.O_RDONLY;
    switch (flags) {
        case 'r': return C.O_RDONLY;
        case 'rs': case 'sr': return C.O_RDONLY | C.O_SYNC;
        case 'r+': return C.O_RDWR;
        case 'rs+': case 'sr+': return C.O_RDWR | C.O_SYNC;
        case 'w': return C.O_TRUNC | C.O_CREAT | C.O_WRONLY;
        case 'wx': case 'xw': return C.O_TRUNC | C.O_CREAT | C.O_WRONLY | C.O_EXCL;
        case 'w+': return C.O_TRUNC | C.O_CREAT | C.O_RDWR;
        case 'wx+': case 'xw+': return C.O_TRUNC | C.O_CREAT | C.O_RDWR | C.O_EXCL;
        case 'a': return C.O_APPEND | C.O_CREAT | C.O_WRONLY;
        case 'ax': case 'xa': return C.O_APPEND | C.O_CREAT | C.O_WRONLY | C.O_EXCL;
        case 'as': case 'sa': return C.O_APPEND | C.O_CREAT | C.O_WRONLY | C.O_SYNC;
        case 'a+': return C.O_APPEND | C.O_CREAT | C.O_RDWR;
        case 'ax+': case 'xa+': return C.O_APPEND | C.O_CREAT | C.O_RDWR | C.O_EXCL;
        case 'as+': case 'sa+': return C.O_APPEND | C.O_CREAT | C.O_RDWR | C.O_SYNC;
    }
    throw codes.ERR_INVALID_ARG_VALUE('flags', flags);
}

function modeOf(mode, fallback) {
    if (mode === undefined || mode === null) return fallback;
    if (typeof mode === 'string') return parseInt(mode, 8);
    return mode >>> 0;
}

function check(r, syscall, path, dest) {
    if (typeof r === 'number' && r < 0) throw uvException(r, syscall, path, dest);
    return r;
}

/// The callback form of a native that takes a callback last.
function callbackOf(cb) {
    if (typeof cb !== 'function') throw codes.ERR_INVALID_ARG_TYPE('cb', 'function', cb);
    return cb;
}
function nodeback(cb, syscall, path, map, dest) {
    return (err, value) => {
        if (err !== null && err !== undefined) cb(uvException(err, syscall, path, dest));
        else cb(null, map ? map(value) : value);
    };
}

// ---- Stats ----
class StatsBase {
    isFile() { return (this.mode & 0o170000) === 0o100000; }
    isDirectory() { return (this.mode & 0o170000) === 0o040000; }
    isSymbolicLink() { return (this.mode & 0o170000) === 0o120000; }
    isBlockDevice() { return (this.mode & 0o170000) === 0o060000; }
    isCharacterDevice() { return (this.mode & 0o170000) === 0o020000; }
    isFIFO() { return (this.mode & 0o170000) === 0o010000; }
    isSocket() { return (this.mode & 0o170000) === 0o140000; }
}
class Stats extends StatsBase {
    /// (dev, mode, nlink, uid, gid, rdev, blksize, ino, size, blocks, atimeMs, mtimeMs, ctimeMs, birthtimeMs), or the same
    /// as one array, which is what the natives give.
    constructor(dev) {
        super();
        const a = Array.isArray(dev) ? dev : arguments;
        this.dev = a[0]; this.ino = a[7]; this.mode = a[1]; this.nlink = a[2]; this.uid = a[3]; this.gid = a[4]; this.rdev = a[5];
        this.size = a[8]; this.blksize = a[6]; this.blocks = a[9];
        this.atimeMs = a[10]; this.mtimeMs = a[11]; this.ctimeMs = a[12]; this.birthtimeMs = a[13];
    }
}
// A date is made at its first read, and then it is the object's own.
for (const name of ['atime', 'mtime', 'ctime', 'birthtime']) {
    const own = (o, value) => Object.defineProperty(o, name, { value, writable: true, enumerable: true, configurable: true });
    Object.defineProperty(Stats.prototype, name, {
        enumerable: true, configurable: true,
        get() { const d = new Date(Math.floor(this[name + 'Ms'])); own(this, d); return d; },
        set(value) { own(this, value); },
    });
}
class BigIntStats extends StatsBase {
    constructor(a) {
        super();
        const big = (x) => BigInt(Math.floor(x));
        this.dev = big(a[0]); this.mode = big(a[1]); this.nlink = big(a[2]); this.uid = big(a[3]); this.gid = big(a[4]);
        this.rdev = big(a[5]); this.blksize = big(a[6]); this.ino = big(a[7]); this.size = big(a[8]); this.blocks = big(a[9]);
        this.atimeMs = big(a[10]); this.mtimeMs = big(a[11]); this.ctimeMs = big(a[12]); this.birthtimeMs = big(a[13]);
        this.atimeNs = big(a[10] * 1e6); this.mtimeNs = big(a[11] * 1e6); this.ctimeNs = big(a[12] * 1e6); this.birthtimeNs = big(a[13] * 1e6);
        this.atime = new Date(a[10]); this.mtime = new Date(a[11]); this.ctime = new Date(a[12]); this.birthtime = new Date(a[13]);
    }
    isFile() { return (Number(this.mode) & 0o170000) === 0o100000; }
    isDirectory() { return (Number(this.mode) & 0o170000) === 0o040000; }
    isSymbolicLink() { return (Number(this.mode) & 0o170000) === 0o120000; }
}
const statsOf = (opts) => (a) => (opts && opts.bigint ? new BigIntStats(a) : new Stats(a));

// ---- Dirent ----
const kTypes = ['unknown', 'file', 'dir', 'link', 'fifo', 'socket', 'char', 'block'];
class Dirent {
    constructor(name, type, parentPath) {
        this.name = name;
        this.parentPath = parentPath;
        this.path = parentPath;
        this._type = type;
    }
    isFile() { return this._type === 1; }
    isDirectory() { return this._type === 2; }
    isSymbolicLink() { return this._type === 3; }
    isFIFO() { return this._type === 4; }
    isSocket() { return this._type === 5; }
    isCharacterDevice() { return this._type === 6; }
    isBlockDevice() { return this._type === 7; }
}

// ---- encodings ----
function decodeData(bytesOrText, encoding) {
    if (encoding === undefined || encoding === null || encoding === 'buffer') return bytesOrText;
    return Buffer.prototype.toString.call(bytesOrText, encoding);
}
function wantsUtf8(encoding) {
    return encoding === 'utf8' || encoding === 'utf-8' || encoding === 'UTF8' || encoding === 'UTF-8';
}
function toBufferResult(u8) {
    return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);
}
function dataOf(data, encoding) {
    if (typeof data === 'string') {
        if (!encoding || wantsUtf8(encoding)) return data;
        return Buffer.from(data, encoding);
    }
    if (ArrayBuffer.isView(data)) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (data !== null && typeof data === 'object' && typeof data.toString === 'function' && data.toString !== Object.prototype.toString)
        return String(data);
    throw codes.ERR_INVALID_ARG_TYPE('data', 'string or an instance of Buffer, TypedArray, or DataView', data);
}

// ---- sync ----
function existsSync(path) {
    try { return fsn.kind(toPath(path)) !== 0; } catch { return false; }
}
function accessSync(path, mode = C.F_OK) { path = toPath(path); check(fsn.access(path, mode), 'access', path); }
function statSync(path, options) {
    path = toPath(path);
    const r = fsn.stat(path, true);
    if (typeof r === 'number') {
        if (options && options.throwIfNoEntry === false && r === -2) return undefined;
        throw uvException(r, 'stat', path);
    }
    return statsOf(options)(r);
}
function lstatSync(path, options) {
    path = toPath(path);
    const r = fsn.stat(path, false);
    if (typeof r === 'number') {
        if (options && options.throwIfNoEntry === false && r === -2) return undefined;
        throw uvException(r, 'lstat', path);
    }
    return statsOf(options)(r);
}
function fstatSync(fd, options) { return statsOf(options)(check(fsn.fstat(fd), 'fstat')); }
function readFileSync(path, options) {
    // Only the encoding matters here (the flag is always a read).
    const encoding = options === undefined || options === null || typeof options === 'function' ? null
        : typeof options === 'string' ? options : options.encoding === undefined ? null : options.encoding;
    if (typeof path === 'number') return readFdAll(path, encoding);
    path = toPath(path);
    if (wantsUtf8(encoding)) return check(fsn.readFile(path, true), 'open', path);
    const u8 = check(fsn.readFile(path, false), 'open', path);
    return decodeData(toBufferResult(u8), encoding);
}
function readFdAll(fd, encoding) {
    const chunks = [];
    let total = 0;
    for (;;) {
        const b = Buffer.allocUnsafe(65536);
        const n = check(fsn.read(fd, b, 0, b.length, null), 'read');
        if (n === 0) break;
        chunks.push(n === b.length ? b : b.subarray(0, n));
        total += n;
    }
    const all = Buffer.concat(chunks, total);
    return decodeData(all, encoding);
}
function writeFileSync(path, data, options) {
    const opts = optionsOf(options, { encoding: 'utf8', mode: 0o666, flag: 'w' });
    const flags = stringToFlags(opts.flag);
    data = dataOf(data, opts.encoding);
    if (typeof path === 'number') {
        writeAllSync(path, data);
        return;
    }
    path = toPath(path);
    if (flags === stringToFlags('w') || flags === stringToFlags('a') || flags === stringToFlags('wx') || flags === stringToFlags('ax')) {
        check(fsn.writeFile(path, data, (flags & C.O_APPEND) !== 0, (flags & C.O_EXCL) !== 0, modeOf(opts.mode, 0o666)), 'open', path);
        return;
    }
    const fd = openSync(path, flags, opts.mode);
    try { writeAllSync(fd, data); } finally { closeSync(fd); }
}
function writeAllSync(fd, data) {
    if (typeof data === 'string') data = Buffer.from(data);
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    let off = 0;
    while (off < u8.length) off += check(fsn.write(fd, u8, off, u8.length - off, null), 'write');
}
function appendFileSync(path, data, options) {
    const opts = optionsOf(options, { encoding: 'utf8', mode: 0o666, flag: 'a' });
    writeFileSync(path, data, opts);
}
function readdirSync(path, options) {
    const opts = optionsOf(options, { encoding: 'utf8', withFileTypes: false, recursive: false });
    path = toPath(path);
    if (opts.recursive) return readdirRecursiveSync(path, opts);
    const r = check(fsn.readdir(path, !!opts.withFileTypes), 'scandir', path);
    if (!opts.withFileTypes) return opts.encoding === 'buffer' ? r.map((n) => Buffer.from(n)) : r;
    return r[0].map((n, i) => new Dirent(n, r[1][i], path));
}
function readdirRecursiveSync(root, opts) {
    const out = [];
    const walk = (dir, rel) => {
        const r = check(fsn.readdir(dir, true), 'scandir', dir);
        for (let i = 0; i < r[0].length; i++) {
            const name = r[0][i];
            const relName = rel ? rel + '/' + name : name;
            out.push(opts.withFileTypes ? new Dirent(name, r[1][i], dir) : relName);
            if (r[1][i] === 2) walk(dir + '/' + name, relName);
        }
    };
    walk(root, '');
    return out;
}
function mkdirSync(path, options) {
    const opts = typeof options === 'number' || typeof options === 'string' ? { mode: options } : options || {};
    path = toPath(path);
    const r = check(fsn.mkdir(path, modeOf(opts.mode, 0o777), !!opts.recursive), 'mkdir', path);
    return opts.recursive ? r : undefined;
}
function rmSync(path, options = {}) {
    path = toPath(path);
    const r = fsn.rm(path, !!options.recursive, !!options.force);
    if (r === -21) {  // EISDIR
        const e = new Error(`Path is a directory: rm returned EISDIR (is a directory) ${path}`);
        e.code = 'ERR_FS_EISDIR';
        e.errno = 21;
        e.syscall = 'rm';
        e.path = path;
        throw e;
    }
    check(r, 'rm', path);
}
function rmdirSync(path, options) {
    path = toPath(path);
    if (options && options.recursive) return rmSync(path, { recursive: true, force: false });
    check(fsn.rmdir(path), 'rmdir', path);
}
function unlinkSync(path) { path = toPath(path); check(fsn.unlink(path), 'unlink', path); }
function renameSync(from, to) { from = toPath(from, 'oldPath'); to = toPath(to, 'newPath'); check(fsn.rename(from, to), 'rename', from, to); }
function linkSync(from, to) { from = toPath(from, 'existingPath'); to = toPath(to, 'newPath'); check(fsn.link(from, to), 'link', from, to); }
/// The native that makes a link of `type`: on Windows a junction needs no privilege, a symbolic link does.
const linkOf = (type) => (type === 'junction' && fsn.junction) || fsn.symlink;
function symlinkSync(target, path, type) { target = toPath(target, 'target'); path = toPath(path); check(linkOf(type)(target, path), 'symlink', target, path); }
function readlinkSync(path, options) {
    path = toPath(path);
    const r = check(fsn.readlink(path), 'readlink', path);
    return options && (options === 'buffer' || options.encoding === 'buffer') ? Buffer.from(r) : r;
}
function realpathSync(path, options) {
    path = toPath(path);
    const r = check(fsn.realpath(path), 'realpath', path);
    return options && (options === 'buffer' || options.encoding === 'buffer') ? Buffer.from(r) : r;
}
realpathSync.native = realpathSync;
function chmodSync(path, mode) { path = toPath(path); check(fsn.chmod(path, modeOf(mode), true), 'chmod', path); }
function lchmodSync(path, mode) { path = toPath(path); check(fsn.chmod(path, modeOf(mode), false), 'lchmod', path); }
function chownSync(path, uid, gid) { path = toPath(path); check(fsn.chown(path, uid, gid, true), 'chown', path); }
function lchownSync(path, uid, gid) { path = toPath(path); check(fsn.chown(path, uid, gid, false), 'lchown', path); }
function timeMs(t) {
    if (t instanceof Date) return t.getTime();
    if (typeof t === 'string') return Number(t) * 1000;
    return t * 1000;
}
function utimesSync(path, atime, mtime) { path = toPath(path); check(fsn.utimes(path, timeMs(atime), timeMs(mtime), true), 'utime', path); }
function lutimesSync(path, atime, mtime) { path = toPath(path); check(fsn.utimes(path, timeMs(atime), timeMs(mtime), false), 'lutime', path); }
function truncateSync(path, len = 0) {
    if (typeof path === 'number') return ftruncateSync(path, len);
    path = toPath(path);
    check(fsn.truncate(path, len), 'truncate', path);
}
function copyFileSync(src, dest, mode = 0) {
    src = toPath(src, 'src'); dest = toPath(dest, 'dest');
    check(fsn.copyFile(src, dest, (mode & 1) !== 0), 'copyfile', src, dest);
}
function cpSync(src, dest, options = {}) {
    src = toPath(src, 'src'); dest = toPath(dest, 'dest');
    const st = lstatSync(src);
    if (st.isDirectory()) {
        if (!options.recursive) {
            const e = new Error(`Recursive option is required to copy a directory: ${src}`);
            e.code = 'ERR_FS_EISDIR';
            throw e;
        }
        mkdirSync(dest, { recursive: true });
        for (const name of readdirSync(src)) {
            const s = src + '/' + name;
            if (options.filter && !options.filter(s, dest + '/' + name)) continue;
            cpSync(s, dest + '/' + name, options);
        }
    } else if (st.isSymbolicLink()) {
        symlinkSync(readlinkSync(src), dest);
    } else {
        if (options.errorOnExist && existsSync(dest) && options.force === false) throw uvException(-17, 'cp', dest);
        if (options.force === false && existsSync(dest)) return;
        copyFileSync(src, dest);
    }
}
function mkdtempSync(prefix) { return check(fsn.mkdtemp(String(prefix)), 'mkdtemp', prefix + 'XXXXXX'); }
function openSync(path, flags, mode) {
    path = toPath(path);
    return check(fsn.open(path, stringToFlags(flags), modeOf(mode, 0o666)), 'open', path);
}
function closeSync(fd) { check(fsn.close(fd), 'close'); }
function readSync(fd, buffer, offsetOrOptions, length, position) {
    let offset = offsetOrOptions;
    if (offsetOrOptions !== null && typeof offsetOrOptions === 'object') {
        ({ offset = 0, length = buffer.byteLength - offset, position = null } = offsetOrOptions);
    }
    if (offset === undefined) offset = 0;
    if (length === undefined) length = buffer.byteLength - offset;
    return check(fsn.read(fd, buffer, offset, length, typeof position === 'bigint' ? Number(position) : position), 'read');
}
function writeSync(fd, buffer, offsetOrOptions, length, position) {
    if (typeof buffer === 'string') {
        // (fd, string, position, encoding)
        const b = offsetOrOptions !== undefined && typeof length === 'string' && !wantsUtf8(length) ? Buffer.from(buffer, length) : buffer;
        return check(fsn.write(fd, b, 0, undefined, typeof offsetOrOptions === 'number' ? offsetOrOptions : null), 'write');
    }
    let offset = offsetOrOptions;
    if (offsetOrOptions !== null && typeof offsetOrOptions === 'object') ({ offset = 0, length, position = null } = offsetOrOptions);
    return check(fsn.write(fd, buffer, offset || 0, length, position === undefined ? null : position), 'write');
}
function fsyncSync(fd) { check(fsn.fsync(fd, false), 'fsync'); }
function fdatasyncSync(fd) { check(fsn.fsync(fd, true), 'fdatasync'); }
function ftruncateSync(fd, len = 0) { check(fsn.ftruncate(fd, len), 'ftruncate'); }

// ---- callback ----
function maybeCallback(args) {
    const cb = args[args.length - 1];
    return callbackOf(cb);
}
function access(path, mode, cb) {
    if (typeof mode === 'function') { cb = mode; mode = C.F_OK; }
    path = toPath(path);
    fsn.access(path, mode, nodeback(callbackOf(cb), 'access', path));
}
function exists(path, cb) {
    let p;
    try { p = toPath(path); } catch { process.nextTick(cb, false); return; }
    fsn.access(p, C.F_OK, (err) => cb(err === null || err === undefined));
}
function stat(path, options, cb) {
    if (typeof options === 'function') { cb = options; options = undefined; }
    path = toPath(path);
    fsn.stat(path, true, nodeback(callbackOf(cb), 'stat', path, statsOf(options)));
}
function lstat(path, options, cb) {
    if (typeof options === 'function') { cb = options; options = undefined; }
    path = toPath(path);
    fsn.stat(path, false, nodeback(callbackOf(cb), 'lstat', path, statsOf(options)));
}
function fstat(fd, options, cb) {
    if (typeof options === 'function') { cb = options; options = undefined; }
    fsn.fstat(fd, nodeback(callbackOf(cb), 'fstat', undefined, statsOf(options)));
}
function readFile(path, options, cb) {
    if (typeof options === 'function') { cb = options; options = undefined; }
    cb = callbackOf(cb);
    const opts = optionsOf(options, { encoding: null, flag: 'r' });
    if (typeof path === 'number') {
        process.nextTick(() => {
            let r;
            try { r = readFdAll(path, opts.encoding); } catch (e) { return cb(e); }
            cb(null, r);
        });
        return;
    }
    path = toPath(path);
    const utf8 = wantsUtf8(opts.encoding);
    fsn.readFile(path, utf8, nodeback(cb, 'open', path, utf8 ? undefined : (u8) => decodeData(toBufferResult(u8), opts.encoding)));
}
function writeFile(path, data, options, cb) {
    if (typeof options === 'function') { cb = options; options = undefined; }
    cb = callbackOf(cb);
    const opts = optionsOf(options, { encoding: 'utf8', mode: 0o666, flag: 'w' });
    const flags = stringToFlags(opts.flag);
    if (typeof path === 'number') {
        process.nextTick(() => { try { writeFileSync(path, data, opts); cb(null); } catch (e) { cb(e); } });
        return;
    }
    path = toPath(path);
    data = dataOf(data, opts.encoding);
    fsn.writeFile(path, data, (flags & C.O_APPEND) !== 0, (flags & C.O_EXCL) !== 0, modeOf(opts.mode, 0o666), nodeback(cb, 'open', path));
}
function appendFile(path, data, options, cb) {
    if (typeof options === 'function') { cb = options; options = undefined; }
    writeFile(path, data, optionsOf(options, { encoding: 'utf8', mode: 0o666, flag: 'a' }), cb);
}
function readdir(path, options, cb) {
    if (typeof options === 'function') { cb = options; options = undefined; }
    cb = callbackOf(cb);
    const opts = optionsOf(options, { encoding: 'utf8', withFileTypes: false, recursive: false });
    path = toPath(path);
    if (opts.recursive) {
        process.nextTick(() => { let r; try { r = readdirSync(path, opts); } catch (e) { return cb(e); } cb(null, r); });
        return;
    }
    fsn.readdir(path, !!opts.withFileTypes, nodeback(cb, 'scandir', path, (r) => (opts.withFileTypes ? r[0].map((n, i) => new Dirent(n, r[1][i], path)) : r)));
}
function mkdir(path, options, cb) {
    if (typeof options === 'function') { cb = options; options = undefined; }
    const opts = typeof options === 'number' || typeof options === 'string' ? { mode: options } : options || {};
    path = toPath(path);
    fsn.mkdir(path, modeOf(opts.mode, 0o777), !!opts.recursive, nodeback(callbackOf(cb), 'mkdir', path));
}
function rm(path, options, cb) {
    if (typeof options === 'function') { cb = options; options = {}; }
    path = toPath(path);
    fsn.rm(path, !!options.recursive, !!options.force, nodeback(callbackOf(cb), 'rm', path));
}
function simpleAsync(name, syscall, nativeFn, map) {
    return {
        [name](...args) {
            const cb = maybeCallback(args);
            const rest = args.slice(0, -1);
            const p0 = rest.length ? rest[0] : undefined;
            let pathArg;
            try {
                pathArg = typeof p0 === 'number' ? p0 : toPath(p0);
                rest[0] = pathArg;
                if (rest.length > 1 && typeof rest[1] !== 'number' && name !== 'chown' && name !== 'utimes' && name !== 'lutimes') {
                    if (name === 'chmod' || name === 'lchmod') rest[1] = modeOf(rest[1]);
                    else rest[1] = toPath(rest[1]);
                }
            } catch (e) {
                process.nextTick(cb, e);
                return;
            }
            nativeFn(...rest, nodeback(cb, syscall, typeof pathArg === 'string' ? pathArg : undefined, map, typeof rest[1] === 'string' ? rest[1] : undefined));
        },
    }[name];
}
const rmdir = (path, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    if (options && options.recursive) return rm(path, { recursive: true }, cb);
    path = toPath(path);
    fsn.rmdir(path, nodeback(callbackOf(cb), 'rmdir', path));
};
const unlink = simpleAsync('unlink', 'unlink', fsn.unlink);
const rename = simpleAsync('rename', 'rename', fsn.rename);
const link = simpleAsync('link', 'link', fsn.link);
const symlink = (target, path, type, cb) => {
    if (typeof type === 'function') { cb = type; }
    target = toPath(target, 'target'); path = toPath(path);
    linkOf(type)(target, path, nodeback(callbackOf(cb), 'symlink', target, undefined, path));
};
const readlink = (path, options, cb) => {
    if (typeof options === 'function') cb = options;
    path = toPath(path);
    fsn.readlink(path, nodeback(callbackOf(cb), 'readlink', path));
};
const realpath = (path, options, cb) => {
    if (typeof options === 'function') cb = options;
    path = toPath(path);
    fsn.realpath(path, nodeback(callbackOf(cb), 'realpath', path));
};
realpath.native = realpath;
const chmod = (path, mode, cb) => { path = toPath(path); fsn.chmod(path, modeOf(mode), true, nodeback(callbackOf(cb), 'chmod', path)); };
const lchmod = (path, mode, cb) => { path = toPath(path); fsn.chmod(path, modeOf(mode), false, nodeback(callbackOf(cb), 'lchmod', path)); };
const chown = (path, uid, gid, cb) => { path = toPath(path); fsn.chown(path, uid, gid, true, nodeback(callbackOf(cb), 'chown', path)); };
const lchown = (path, uid, gid, cb) => { path = toPath(path); fsn.chown(path, uid, gid, false, nodeback(callbackOf(cb), 'lchown', path)); };
const utimes = (path, a, m, cb) => { path = toPath(path); fsn.utimes(path, timeMs(a), timeMs(m), true, nodeback(callbackOf(cb), 'utime', path)); };
const lutimes = (path, a, m, cb) => { path = toPath(path); fsn.utimes(path, timeMs(a), timeMs(m), false, nodeback(callbackOf(cb), 'lutime', path)); };
const truncate = (path, len, cb) => {
    if (typeof len === 'function') { cb = len; len = 0; }
    if (typeof path === 'number') return ftruncate(path, len, cb);
    path = toPath(path);
    fsn.truncate(path, len, nodeback(callbackOf(cb), 'truncate', path));
};
const copyFile = (src, dest, mode, cb) => {
    if (typeof mode === 'function') { cb = mode; mode = 0; }
    src = toPath(src, 'src'); dest = toPath(dest, 'dest');
    fsn.copyFile(src, dest, (mode & 1) !== 0, nodeback(callbackOf(cb), 'copyfile', src, undefined, dest));
};
const cp = (src, dest, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    process.nextTick(() => { try { cpSync(src, dest, options); cb(null); } catch (e) { cb(e); } });
};
const mkdtemp = (prefix, options, cb) => {
    if (typeof options === 'function') cb = options;
    fsn.mkdtemp(String(prefix), nodeback(callbackOf(cb), 'mkdtemp', prefix + 'XXXXXX'));
};
const open = (path, flags, mode, cb) => {
    if (typeof flags === 'function') { cb = flags; flags = 'r'; mode = 0o666; }
    else if (typeof mode === 'function') { cb = mode; mode = 0o666; }
    path = toPath(path);
    fsn.open(path, stringToFlags(flags), modeOf(mode, 0o666), nodeback(callbackOf(cb), 'open', path));
};
const close = (fd, cb = () => {}) => { fsn.close(fd, nodeback(cb, 'close')); };
const read = (fd, buffer, offset, length, position, cb) => {
    if (typeof buffer === 'function') { cb = buffer; buffer = Buffer.alloc(16384); offset = 0; length = buffer.length; position = null; }
    else if (typeof offset === 'function') { cb = offset; offset = 0; length = buffer.byteLength; position = null; }
    else if (offset !== null && typeof offset === 'object') {
        cb = length;
        ({ offset = 0, length = buffer.byteLength - offset, position = null } = offset);
    }
    fsn.read(fd, buffer, offset, length, position, (err, n) => {
        if (err !== null && err !== undefined) return callbackOf(cb)(uvException(err, 'read'));
        cb(null, n, buffer);
    });
};
const write = (fd, buffer, offset, length, position, cb) => {
    const done = (err, n) => (err !== null && err !== undefined ? cb(uvException(err, 'write')) : cb(null, n, buffer));
    if (typeof buffer === 'string') {
        if (typeof offset === 'function') { cb = offset; offset = null; }
        else if (typeof length === 'function') cb = length;
        else if (typeof position === 'function') cb = position;
        fsn.write(fd, buffer, 0, undefined, typeof offset === 'number' ? offset : null, done);
        return;
    }
    if (typeof offset === 'function') { cb = offset; offset = 0; length = undefined; position = null; }
    else if (typeof length === 'function') { cb = length; length = undefined; position = null; }
    else if (typeof position === 'function') { cb = position; position = null; }
    fsn.write(fd, buffer, offset || 0, length, position, done);
};
const fsync = (fd, cb) => fsn.fsync(fd, false, nodeback(callbackOf(cb), 'fsync'));
const fdatasync = (fd, cb) => fsn.fsync(fd, true, nodeback(callbackOf(cb), 'fdatasync'));
const ftruncate = (fd, len, cb) => {
    if (typeof len === 'function') { cb = len; len = 0; }
    fsn.ftruncate(fd, len, nodeback(callbackOf(cb), 'ftruncate'));
};

// ---- streams, watchers and the rest come from their own modules ----
function createReadStream(path, options) { return require('internal/fs_streams').createReadStream(path, options); }
function createWriteStream(path, options) { return require('internal/fs_streams').createWriteStream(path, options); }
function opendirSync(path) {
    path = toPath(path);
    return new (require('internal/fs_extra').Dir)(path, readdirSync(path, { withFileTypes: true }));
}
function opendir(path, options, cb) {
    if (typeof options === 'function') cb = options;
    let d;
    try { d = opendirSync(path); } catch (e) { return process.nextTick(cb, e); }
    process.nextTick(cb, null, d);
}

const fs = {
    constants, F_OK: C.F_OK, R_OK: C.R_OK, W_OK: C.W_OK, X_OK: C.X_OK,
    Stats, BigIntStats, Dirent,
    existsSync, accessSync, statSync, lstatSync, fstatSync, readFileSync, writeFileSync, appendFileSync, readdirSync, mkdirSync,
    rmSync, rmdirSync, unlinkSync, renameSync, linkSync, symlinkSync, readlinkSync, realpathSync, chmodSync, lchmodSync: process.platform === 'darwin' ? lchmodSync : undefined,
    chownSync, lchownSync, utimesSync, lutimesSync, truncateSync, copyFileSync, cpSync, mkdtempSync, openSync, closeSync,
    readSync, writeSync, fsyncSync, fdatasyncSync, ftruncateSync, opendirSync,
    access, exists, stat, lstat, fstat, readFile, writeFile, appendFile, readdir, mkdir, rm, rmdir, unlink, rename, link,
    symlink, readlink, realpath, chmod, lchmod: process.platform === 'darwin' ? lchmod : undefined, chown, lchown, utimes, lutimes, truncate, copyFile, cp, mkdtemp, open, close,
    read, write, fsync, fdatasync, ftruncate, opendir,
    createReadStream, createWriteStream,
    get ReadStream() { return require('internal/fs_streams').ReadStream; },
    get WriteStream() { return require('internal/fs_streams').WriteStream; },
    get FileReadStream() { return require('internal/fs_streams').ReadStream; },
    get FileWriteStream() { return require('internal/fs_streams').WriteStream; },
    // Shared with fs/promises.
    _internal: { toPath, optionsOf, stringToFlags, modeOf, statsOf, Dirent, uvException, dataOf, decodeData, toBufferResult, wantsUtf8, timeMs, readdirSync, cpSync },
};
// The seldom used parts are in internal/fs_extra.js, loaded at the first read of one of them.
for (const name of ['fchmodSync', 'fchownSync', 'futimesSync', 'fchmod', 'fchown', 'futimes', 'readvSync', 'writevSync', 'readv', 'writev', 'statfsSync',
    'statfs', 'globSync', 'glob', 'mkdtempDisposableSync', 'openAsBlob', '_toUnixTimestamp', 'Dir', 'watch', 'watchFile', 'unwatchFile', 'Utf8Stream']) {
    Object.defineProperty(fs, name, {
        configurable: true, enumerable: true,
        get() { return require('internal/fs_extra')[name]; },
        set(value) { Object.defineProperty(fs, name, { value, writable: true, configurable: true, enumerable: true }); },
    });
}
Object.defineProperty(fs, 'promises', { get: () => require('node/fs_promises'), enumerable: true });
module.exports = fs;
