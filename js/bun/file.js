// Bun.file, Bun.write, Bun.stdin/stdout/stderr (match-bun.md T13-02): a BunFile is a Blob read from disk when asked.
'use strict';

/// The path of a file: URL (on Windows C:\x for file:///C:/x).
const pathOfFileUrl = (u) => (process.platform === 'win32' ? require('node/url').fileURLToPath(u) : decodeURIComponent(new URL(u).pathname));

const { Blob, Response } = require('web/fetch_types');
const { ReadableStream } = require('web/streams');
const { mimeOf } = require('bun/mime');
const fsn = native.fs;
const io = native.io;
const { uvException } = require('internal/errors');

function call(fn, args, syscall, path) {
    return new Promise((resolve, reject) => {
        fn(...args, (err, v) => (err !== null && err !== undefined ? reject(uvException(err, syscall, path)) : resolve(v)));
    });
}

class BunFile extends Blob {
    constructor(target, options = {}, start = 0, end = Infinity) {
        super([]);
        if (target instanceof URL) target = pathOfFileUrl(target);
        if (typeof target === 'string' && target.startsWith('file://')) target = pathOfFileUrl(target);
        this._fd = typeof target === 'number' ? target : null;
        this._path = typeof target === 'number' ? null : String(target);
        this._start = start;
        this._end = end;
        this._givenType = options && options.type !== undefined ? String(options.type) : null;
    }
    get name() {
        if (this._path === null) return undefined;
        // (A file a standalone executable holds has its name alone, as Bun.)
        if (native.standalone !== undefined && this._path.startsWith('/$bunfs/root/')) return this._path.slice(13);
        return this._path;
    }
    get type() {
        if (this._givenType !== null) return this._givenType;
        return this._path === null ? 'application/octet-stream' : mimeOf(this._path);
    }
    get size() {
        const st = this._path === null ? fsn.fstat(this._fd) : fsn.stat(this._path, true);
        if (typeof st === 'number') return 0;
        const whole = st[8];
        const end = Math.min(this._end, whole);
        return Math.max(0, end - this._start);
    }
    get lastModified() {
        const st = this._path === null ? fsn.fstat(this._fd) : fsn.stat(this._path, true);
        return typeof st === 'number' ? 0 : Math.floor(st[11]);
    }
    _bytesList() { return [this._readSync()]; }
    _bytes() { return this._readSync(); }
    _readSync() {
        let bytes;
        if (this._path !== null) {
            bytes = fsn.readFile(this._path, false);
            if (typeof bytes === 'number') throw uvException(bytes, 'open', this._path);
        } else {
            bytes = require('node/fs').readFileSync(this._fd);
        }
        return this._start === 0 && this._end === Infinity ? bytes : bytes.subarray(this._start, Math.min(this._end, bytes.length));
    }
    async _read() {
        if (this._path === null) return this._readSync();
        const bytes = await call(fsn.readFile, [this._path, false], 'open', this._path);
        return this._start === 0 && this._end === Infinity ? bytes : bytes.subarray(this._start, Math.min(this._end, bytes.length));
    }
    async text() { const b = await this._read(); return native.text.decodeUtf8(b, 0, b.length, false, false); }
    async json() { return JSON.parse(await this.text()); }
    async bytes() { return this._read(); }
    async arrayBuffer() {
        const b = await this._read();
        // A fresh read fills a buffer of its own: that buffer is the answer, no copy.
        if (b.byteOffset === 0 && b.byteLength === b.buffer.byteLength) return b.buffer;
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    }
    slice(start = 0, end = Infinity, type) {
        if (typeof end === 'string') { type = end; end = Infinity; }
        const s = this._start + Math.max(0, start);
        const e = end === Infinity ? this._end : this._start + Math.max(0, end);
        const f = new BunFile(this._path === null ? this._fd : this._path, { type: type !== undefined ? type : this._givenType === null ? undefined : this._givenType }, s, e);
        return f;
    }
    async exists() {
        if (this._path === null) return true;
        return fsn.kind(this._path) !== 0;
    }
    async stat() { return require('node/fs_promises').stat(this._path); }
    async delete() { if (this._path !== null) await call(fsn.unlink, [this._path], 'unlink', this._path); }
    unlink() { return this.delete(); }
    stream() {
        // Bun reads in its own chunk size whatever the argument says.
        const chunkSize = 64 * 1024;
        const path = this._path;
        let fd = this._fd;
        const ownFd = fd === null;
        let position = this._start;
        const end = this._end;
        let canceled = false, reading = false;
        let seeks = true;  // (a pipe or a terminal has no positions)
        const close = () => {
            if (ownFd && fd !== null) fsn.close(fd);
            fd = null;
        };
        return new ReadableStream({
            type: 'bytes',
            async pull(c) {
                const want = Math.min(chunkSize, end - position);
                let bytes = null, ended = want <= 0;
                reading = true;
                try {
                    if (!ended && fd === null) {
                        // The open, the first read and, for a file that ends there, the close are one turn of a helper thread.
                        const [opened, first] = await call(fsn.openRead, [path, want, position], 'open', path);
                        if (opened === -1) ended = true;
                        else fd = opened;
                        if (first.length > 0) bytes = first;
                    }
                    if (!ended && !canceled && bytes === null) {
                        const buf = new Uint8Array(want);
                        const n = await call(fsn.read, [fd, buf, 0, want, seeks ? position : null], 'read', path).catch((e) => {
                            if (!seeks || e.code !== 'ESPIPE') throw e;
                            seeks = false;
                            return call(fsn.read, [fd, buf, 0, want, null], 'read', path);
                        });
                        if (n === 0) ended = true;
                        else bytes = n === want ? buf : buf.subarray(0, n);
                    }
                } catch (e) {
                    close();
                    throw e;
                } finally { reading = false; }
                if (ended || canceled) close();
                if (canceled) return;
                if (bytes !== null) {
                    position += bytes.length;
                    c._enqueue(bytes);
                }
                if (ended) c.close();
            },
            cancel() {
                canceled = true;
                if (!reading) close();
            },
        });
    }
    writer(options = {}) { return new FileSink(this._path === null ? this._fd : this._path, options); }
    get [Symbol.toStringTag]() { return 'BunFile'; }
    [Symbol.for('nodejs.util.inspect.custom')]() {
        return `FileRef (${this._path !== null ? JSON.stringify(this._path) : 'fd: ' + this._fd}) {\n  type: ${JSON.stringify(this.type)}\n}`;
    }
}

/// A file opened for writing, with buffering: write, flush, end (Bun's FileSink).
class FileSink {
    constructor(target, options = {}) {
        this._fd = typeof target === 'number' ? target : null;
        this._path = typeof target === 'number' ? null : target;
        this._chunks = [];
        this._buffered = 0;
        this._highWaterMark = options.highWaterMark || 64 * 1024;
        this._closed = false;
        this._written = 0;
    }
    _open() {
        if (this._fd === null) {
            const C = fsn.constants;
            const fd = fsn.open(this._path, C.O_WRONLY | C.O_CREAT | C.O_TRUNC, 0o666);
            if (fd < 0) throw uvException(fd, 'open', this._path);
            this._fd = fd;
        }
        return this._fd;
    }
    write(chunk) {
        if (this._closed) throw new TypeError('The FileSink is closed');
        const bytes = typeof chunk === 'string' ? native.text.encodeUtf8(chunk) :
            chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        this._chunks.push(bytes.slice());
        this._buffered += bytes.length;
        if (this._buffered >= this._highWaterMark) this.flush();
        return bytes.length;
    }
    flush() {
        const fd = this._open();
        let n = 0;
        for (const c of this._chunks) {
            let off = 0;
            while (off < c.length) {
                const w = fsn.write(fd, c, off, c.length - off, null);
                if (w < 0) throw uvException(w, 'write', this._path || undefined);
                off += w;
            }
            n += c.length;
        }
        this._chunks = [];
        this._buffered = 0;
        this._written += n;
        return n;
    }
    end(error) {
        if (this._closed) return this._written;
        this.flush();
        this._closed = true;
        if (this._path !== null && this._fd !== null) fsn.close(this._fd);
        return this._written;
    }
    ref() {}
    unref() {}
    start() {}
}

function file(target, options) {
    // "s3://bucket/key": an S3File of the default credentials (Bun.s3's).
    if (typeof target === 'string' && target.startsWith('s3://')) return require('bun/s3').fileOfUrl(target, options);
    return new BunFile(target, options);
}

async function bytesOfData(data) {
    if (typeof data === 'string') return native.text.encodeUtf8(data);
    if (data instanceof BunFile) return data._read();
    if (data instanceof Blob) return data._bytes();
    if (data instanceof Response || (data && typeof data.arrayBuffer === 'function' && data.headers)) return new Uint8Array(await data.arrayBuffer());
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (data && typeof data.getReader === 'function') return require('web/streams').readAll(data);
    if (data instanceof require('bun/archive').Archive) return data.bytes();
    throw new TypeError('Bun.write: the data must be a string, a Blob, a Response, an ArrayBuffer or a typed array');
}

const kFewBytes = 256 * 1024;
async function write(dest, data, options = {}) {
    if (dest instanceof URL) dest = pathOfFileUrl(dest);
    if (dest instanceof BunFile) dest = dest._path === null ? dest._fd : dest._path;
    // File to file: the kernel copies.
    if (data instanceof BunFile && data._path !== null && typeof dest === 'string' && data._start === 0 && data._end === Infinity) {
        if (options.createPath !== false) await mkdirFor(dest);
        await call(fsn.copyFile, [data._path, dest, false], 'copyfile', data._path);
        return data.size;
    }
    // Few bytes for a file that can take them are written at once, as Bun does.
    if (typeof dest === 'string' && (typeof data === 'string' ? data.length < kFewBytes : ArrayBuffer.isView(data) && data.byteLength < kFewBytes)) {
        const few = typeof data === 'string' ? native.text.encodeUtf8(data) : data;
        if (fsn.writeFile(dest, few, false, false, options.mode === undefined ? 0o666 : options.mode, undefined, true) === undefined) return few.byteLength;
    }
    const bytes = await bytesOfData(data);
    if (typeof dest === 'number') {
        let off = 0;
        while (off < bytes.length) off += await call(fsn.write, [dest, bytes, off, bytes.length - off, null], 'write');
        return bytes.length;
    }
    if (options.createPath !== false) await mkdirFor(dest);
    await call(fsn.writeFile, [String(dest), bytes, false, false, options.mode === undefined ? 0o666 : options.mode], 'open', String(dest));
    return bytes.length;
}

async function mkdirFor(path) {
    const dir = require('node/path').dirname(path);
    if (fsn.kind(dir) === 0) await call(fsn.mkdir, [dir, 0o777, true], 'mkdir', dir);
}

let stdin, stdout, stderr;
module.exports = {
    BunFile, FileSink, file, write,
    get stdin() { return stdin || (stdin = new BunFile(0)); },
    get stdout() { return stdout || (stdout = new BunFile(1)); },
    get stderr() { return stderr || (stderr = new BunFile(2)); },
    bytesOfData,
};
void io;
