// node:fs/promises: the callback natives wrapped in promises, and FileHandle.
'use strict';

const fs = require('node/fs');
const fsn = native.fs;
const { toPath, optionsOf, stringToFlags, modeOf, statsOf, Dirent, uvException, dataOf, decodeData, toBufferResult, wantsUtf8, timeMs } = fs._internal;
const C = fsn.constants;

/// A promise of a native's callback: (err) or (null, value).
function call(fn, args, syscall, path, map, dest) {
    return new Promise((resolve, reject) => {
        fn(...args, (err, value) => {
            if (err !== null && err !== undefined) reject(uvException(err, syscall, path, dest));
            else resolve(map ? map(value) : value);
        });
    });
}

/// The promise form of one of node:fs's callback functions.
function promisified(name) {
    return (...args) => new Promise((resolve, reject) => { fs[name](...args, (err, value) => (err ? reject(err) : resolve(value))); });
}

class FileHandle {
    constructor(fd) { this.fd = fd; this._closed = false; }
    getAsyncId() { return this.fd; }
    async close() {
        if (this._closed) return;
        this._closed = true;
        await call(fsn.close, [this.fd], 'close');
    }
    [Symbol.asyncDispose]() { return this.close(); }
    stat(options) { return call(fsn.fstat, [this.fd], 'fstat', undefined, statsOf(options)); }
    truncate(len = 0) { return call(fsn.ftruncate, [this.fd, len], 'ftruncate'); }
    sync() { return call(fsn.fsync, [this.fd, false], 'fsync'); }
    datasync() { return call(fsn.fsync, [this.fd, true], 'fdatasync'); }
    async read(buffer, offset, length, position) {
        if (buffer === undefined || (buffer !== null && typeof buffer === 'object' && !ArrayBuffer.isView(buffer))) {
            const o = buffer || {};
            buffer = o.buffer || Buffer.alloc(16384);
            offset = o.offset || 0;
            length = o.length !== undefined ? o.length : buffer.byteLength - offset;
            position = o.position !== undefined ? o.position : null;
        }
        if (offset === undefined) offset = 0;
        if (length === undefined) length = buffer.byteLength - offset;
        const bytesRead = await call(fsn.read, [this.fd, buffer, offset, length, position === undefined ? null : position], 'read');
        return { bytesRead, buffer };
    }
    async write(data, offset, length, position) {
        if (typeof data === 'string') {
            const bytesWritten = await call(fsn.write, [this.fd, data, 0, undefined, typeof offset === 'number' ? offset : null], 'write');
            return { bytesWritten, buffer: data };
        }
        const bytesWritten = await call(fsn.write, [this.fd, data, offset || 0, length, position === undefined ? null : position], 'write');
        return { bytesWritten, buffer: data };
    }
    async readFile(options) {
        const opts = optionsOf(options, { encoding: null });
        const chunks = [];
        let total = 0;
        for (;;) {
            const b = Buffer.allocUnsafe(65536);
            const n = await call(fsn.read, [this.fd, b, 0, b.length, null], 'read');
            if (n === 0) break;
            chunks.push(b.subarray(0, n));
            total += n;
        }
        return decodeData(Buffer.concat(chunks, total), opts.encoding);
    }
    async writeFile(data, options) {
        const opts = optionsOf(options, { encoding: 'utf8' });
        data = dataOf(data, opts.encoding);
        if (typeof data === 'string') data = Buffer.from(data);
        let off = 0;
        while (off < data.byteLength) off += await call(fsn.write, [this.fd, data, off, data.byteLength - off, null], 'write');
    }
    appendFile(data, options) { return this.writeFile(data, options); }
    async *readLines() {
        const text = await this.readFile('utf8');
        const lines = text.split(/\r?\n/);
        if (lines[lines.length - 1] === '') lines.pop();
        yield* lines;
    }
    createReadStream(options) { return fs.createReadStream(null, Object.assign({}, options, { fd: this.fd })); }
    createWriteStream(options) { return fs.createWriteStream(null, Object.assign({}, options, { fd: this.fd })); }
}

const promises = {
    constants: fs.constants,
    FileHandle,
    access(path, mode = C.F_OK) { path = toPath(path); return call(fsn.access, [path, mode], 'access', path); },
    stat(path, options) { path = toPath(path); return call(fsn.stat, [path, true], 'stat', path, statsOf(options)); },
    lstat(path, options) { path = toPath(path); return call(fsn.stat, [path, false], 'lstat', path, statsOf(options)); },
    async readFile(path, options) {
        const opts = optionsOf(options, { encoding: null, flag: 'r' });
        if (path instanceof FileHandle) return path.readFile(opts);
        path = toPath(path);
        const utf8 = wantsUtf8(opts.encoding);
        return call(fsn.readFile, [path, utf8], 'open', path, utf8 ? undefined : (u8) => decodeData(toBufferResult(u8), opts.encoding));
    },
    async writeFile(path, data, options) {
        const opts = optionsOf(options, { encoding: 'utf8', mode: 0o666, flag: 'w' });
        if (path instanceof FileHandle) return path.writeFile(data, opts);
        const flags = stringToFlags(opts.flag);
        path = toPath(path);
        if (data !== null && typeof data === 'object' && (typeof data[Symbol.asyncIterator] === 'function' || (typeof data[Symbol.iterator] === 'function' && !ArrayBuffer.isView(data)))) {
            const parts = [];
            for await (const chunk of data) parts.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
            data = Buffer.concat(parts);
        }
        data = dataOf(data, opts.encoding);
        return call(fsn.writeFile, [path, data, (flags & C.O_APPEND) !== 0, (flags & C.O_EXCL) !== 0, modeOf(opts.mode, 0o666)], 'open', path);
    },
    appendFile(path, data, options) {
        return promises.writeFile(path, data, optionsOf(options, { encoding: 'utf8', mode: 0o666, flag: 'a' }));
    },
    async readdir(path, options) {
        const opts = optionsOf(options, { encoding: 'utf8', withFileTypes: false, recursive: false });
        path = toPath(path);
        if (opts.recursive) return fs._internal.readdirSync(path, opts);
        return call(fsn.readdir, [path, !!opts.withFileTypes], 'scandir', path,
            (r) => (opts.withFileTypes ? r[0].map((n, i) => new Dirent(n, r[1][i], path)) : r));
    },
    mkdir(path, options) {
        const opts = typeof options === 'number' || typeof options === 'string' ? { mode: options } : options || {};
        path = toPath(path);
        return call(fsn.mkdir, [path, modeOf(opts.mode, 0o777), !!opts.recursive], 'mkdir', path);
    },
    rm(path, options = {}) { path = toPath(path); return call(fsn.rm, [path, !!options.recursive, !!options.force], 'rm', path); },
    rmdir(path, options) {
        path = toPath(path);
        if (options && options.recursive) return promises.rm(path, { recursive: true });
        return call(fsn.rmdir, [path], 'rmdir', path);
    },
    unlink(path) { path = toPath(path); return call(fsn.unlink, [path], 'unlink', path); },
    rename(from, to) { from = toPath(from); to = toPath(to); return call(fsn.rename, [from, to], 'rename', from, undefined, to); },
    link(from, to) { from = toPath(from); to = toPath(to); return call(fsn.link, [from, to], 'link', from, undefined, to); },
    symlink(target, path, type) { target = toPath(target); path = toPath(path); return call((type === 'junction' && fsn.junction) || fsn.symlink, [target, path], 'symlink', target, undefined, path); },
    readlink(path) { path = toPath(path); return call(fsn.readlink, [path], 'readlink', path); },
    realpath(path) { path = toPath(path); return call(fsn.realpath, [path], 'realpath', path); },
    chmod(path, mode) { path = toPath(path); return call(fsn.chmod, [path, modeOf(mode), true], 'chmod', path); },
    lchmod(path, mode) { path = toPath(path); return call(fsn.chmod, [path, modeOf(mode), false], 'lchmod', path); },
    chown(path, uid, gid) { path = toPath(path); return call(fsn.chown, [path, uid, gid, true], 'chown', path); },
    lchown(path, uid, gid) { path = toPath(path); return call(fsn.chown, [path, uid, gid, false], 'lchown', path); },
    utimes(path, a, m) { path = toPath(path); return call(fsn.utimes, [path, timeMs(a), timeMs(m), true], 'utime', path); },
    lutimes(path, a, m) { path = toPath(path); return call(fsn.utimes, [path, timeMs(a), timeMs(m), false], 'lutime', path); },
    truncate(path, len = 0) { path = toPath(path); return call(fsn.truncate, [path, len], 'truncate', path); },
    copyFile(src, dest, mode = 0) {
        src = toPath(src); dest = toPath(dest);
        return call(fsn.copyFile, [src, dest, (mode & 1) !== 0], 'copyfile', src, undefined, dest);
    },
    async cp(src, dest, options) { fs._internal.cpSync(src, dest, options); },
    mkdtemp(prefix) { return call(fsn.mkdtemp, [String(prefix)], 'mkdtemp', prefix + 'XXXXXX'); },
    async open(path, flags = 'r', mode = 0o666) {
        path = toPath(path);
        const fd = await call(fsn.open, [path, stringToFlags(flags), modeOf(mode, 0o666)], 'open', path);
        return new FileHandle(fd);
    },
    async opendir(path) { return fs.opendirSync(path); },
    close(fd) { return call(fsn.close, [fd], 'close'); },
    exists(path) { return promises.access(path).then(() => true, () => false); },
    fstat(fd, options) { return call(fsn.fstat, [fd], 'fstat', undefined, statsOf(options)); },
    fsync(fd) { return call(fsn.fsync, [fd, false], 'fsync'); },
    fdatasync(fd) { return call(fsn.fsync, [fd, true], 'fdatasync'); },
    ftruncate(fd, len = 0) { return call(fsn.ftruncate, [fd, len], 'ftruncate'); },
    fchmod: promisified('fchmod'), fchown: promisified('fchown'), futimes: promisified('futimes'), statfs: promisified('statfs'),
    read: promisified('read'), write: promisified('write'),
    readv(fd, buffers, position) { return promisified('readv')(fd, buffers, position).then((bytesRead) => ({ bytesRead, buffers })); },
    writev(fd, buffers, position) { return promisified('writev')(fd, buffers, position).then((bytesWritten) => ({ bytesWritten, buffers })); },
    async *glob(pattern, options) { yield* fs.globSync(pattern, options); },
    async mkdtempDisposable(prefix, options) {
        const path = await promises.mkdtemp(prefix, options);
        const remove = () => promises.rm(path, { recursive: true, force: true });
        return { path, remove, [Symbol.asyncDispose]: remove };
    },
    /// The events of fs.watch as an async iterator; options.signal ends it with an AbortError.
    async *watch(filename, options) {
        const o = typeof options === 'string' ? { encoding: options } : options || {};
        const queue = [];
        let wake = () => {};
        const watcher = fs.watch(filename, Object.assign({}, o, { signal: undefined }), (eventType, name) => { queue.push({ eventType, filename: name }); wake(); });
        const onAbort = () => wake();
        if (o.signal) o.signal.addEventListener('abort', onAbort, { once: true });
        try {
            for (;;) {
                if (o.signal && o.signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
                if (queue.length) yield queue.shift();
                else await new Promise((resolve) => { wake = resolve; });
            }
        } finally {
            watcher.close();
            if (o.signal) o.signal.removeEventListener('abort', onAbort);
        }
    },
};

module.exports = promises;
