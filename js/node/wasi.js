// node:wasi: the WASI preview 1 calls for a WebAssembly module, on node:fs. A module sees the folders given in
// `preopens` and nothing else of the file system.
'use strict';

const fs = require('node:fs');
const nodePath = require('node:path');

const OK = 0, EBADF = 8, EINVAL = 28, EIO = 29, ENOSYS = 52, ENOTCAPABLE = 76;
const kErrno = { EACCES: 2, EBADF: 8, EBUSY: 10, EEXIST: 20, EINVAL: 28, EIO: 29, EISDIR: 31, EMFILE: 33, ENOENT: 44, ENOSPC: 51,
    ENOTDIR: 54, ENOTEMPTY: 55, EPERM: 63, EROFS: 69, ESPIPE: 70, EXDEV: 75 };
const kChar = 2, kDirectory = 3, kFile = 4, kLink = 7;
const kNames = ['args_get', 'args_sizes_get', 'environ_get', 'environ_sizes_get', 'clock_res_get', 'clock_time_get', 'fd_advise',
    'fd_allocate', 'fd_close', 'fd_datasync', 'fd_fdstat_get', 'fd_fdstat_set_flags', 'fd_fdstat_set_rights', 'fd_filestat_get',
    'fd_filestat_set_size', 'fd_filestat_set_times', 'fd_pread', 'fd_prestat_get', 'fd_prestat_dir_name', 'fd_pwrite', 'fd_read',
    'fd_readdir', 'fd_renumber', 'fd_seek', 'fd_sync', 'fd_tell', 'fd_write', 'path_create_directory', 'path_filestat_get',
    'path_filestat_set_times', 'path_link', 'path_open', 'path_readlink', 'path_remove_directory', 'path_rename', 'path_symlink',
    'path_unlink_file', 'poll_oneoff', 'proc_exit', 'proc_raise', 'sched_yield', 'random_get', 'sock_accept', 'sock_recv', 'sock_send',
    'sock_shutdown'];

class Exit {
    constructor(code) { this.code = code; }
}

class WASI {
    #args; #env; #files = new Map(); #nextFd = 3; #memory = null; #view = null; #returnOnExit; #started = false;

    constructor(options = {}) {
        if (options === null || typeof options !== 'object') throw new TypeError('The "options" argument must be of type object');
        if (options.version !== 'preview1' && options.version !== 'unstable')
            throw new TypeError('The "options.version" property must be "preview1" or "unstable"');
        this.#args = (options.args ?? []).map(String);
        this.#env = Object.entries(options.env ?? {}).map(([k, v]) => `${k}=${v}`);
        this.#returnOnExit = options.returnOnExit ?? true;
        for (const [fd, real] of [[0, options.stdin ?? 0], [1, options.stdout ?? 1], [2, options.stderr ?? 2]])
            this.#files.set(fd, { real, type: kChar, position: null });
        for (const [name, dir] of Object.entries(options.preopens ?? {}))
            this.#files.set(this.#nextFd++, { real: -1, type: kDirectory, path: nodePath.resolve(String(dir)), preopen: name });
        this.wasiImport = {};
        for (const name of kNames) {
            const fn = this['_' + name];
            this.wasiImport[name] = fn
                ? (...args) => {
                    try {
                        return fn.apply(this, args);
                    } catch (error) {
                        if (error instanceof Exit) throw error;
                        return (error && kErrno[error.code]) ?? EIO;
                    }
                }
                : () => ENOSYS;
        }
        this.version = options.version;
    }

    getImportObject() {
        return { [this.version === 'unstable' ? 'wasi_unstable' : 'wasi_snapshot_preview1']: this.wasiImport };
    }

    #bind(instance, wantStart) {
        if (this.#started) throw new Error('WASI instance has already started');
        const exports = instance && instance.exports;
        if (!exports || typeof exports !== 'object') throw new TypeError('The "instance.exports" property must be of type object');
        if (wantStart ? typeof exports._start !== 'function' || exports._initialize !== undefined
            : exports._start !== undefined)
            throw new TypeError(wantStart ? 'The "instance.exports._start" property must be of type function'
                : 'The "instance.exports._start" property must be undefined');
        if (!(exports.memory instanceof WebAssembly.Memory))
            throw new TypeError('The "instance.exports.memory" property must be an instance of WebAssembly.Memory');
        this.#memory = exports.memory;
        this.#started = true;
        return exports;
    }

    start(instance) {
        const exports = this.#bind(instance, true);
        try {
            exports._start();
        } catch (error) {
            if (!(error instanceof Exit)) throw error;
            if (!this.#returnOnExit) process.exit(error.code);
            return error.code;
        }
        return 0;
    }

    initialize(instance) {
        const exports = this.#bind(instance, false);
        if (typeof exports._initialize === 'function') exports._initialize();
    }

    // ---- memory ----
    get #dv() {
        if (!this.#view || this.#view.buffer !== this.#memory.buffer) this.#view = new DataView(this.#memory.buffer);
        return this.#view;
    }
    #bytes(ptr, length) { return new Uint8Array(this.#memory.buffer, ptr, length); }
    #text(ptr, length) { return Buffer.from(this.#bytes(ptr, length)).toString('utf8'); }
    #strings(list, ptrs, buffer) {
        const view = this.#dv;
        for (const s of list) {
            view.setUint32(ptrs, buffer, true);
            ptrs += 4;
            const raw = Buffer.from(s + '\0');
            this.#bytes(buffer, raw.length).set(raw);
            buffer += raw.length;
        }
        return OK;
    }
    #sizes(list, count, size) {
        this.#dv.setUint32(count, list.length, true);
        this.#dv.setUint32(size, list.reduce((n, s) => n + Buffer.byteLength(s) + 1, 0), true);
        return OK;
    }
    #vectors(iovs, count) {
        const view = this.#dv, out = [];
        for (let i = 0; i < count; i++) out.push(this.#bytes(view.getUint32(iovs + 8 * i, true), view.getUint32(iovs + 8 * i + 4, true)));
        return out;
    }
    /// The host path of `path` below the folder `fd`, or null when it leaves the folder.
    #resolve(fd, ptr, length) {
        const dir = this.#files.get(fd);
        if (!dir || dir.type !== kDirectory) return null;
        const full = nodePath.resolve(dir.path, this.#text(ptr, length));
        return full === dir.path || full.startsWith(dir.path + nodePath.sep) ? full : null;
    }
    #stat(ptr, s) {
        const view = this.#dv;
        const type = s.isDirectory() ? kDirectory : s.isSymbolicLink() ? kLink : s.isCharacterDevice() ? kChar : kFile;
        view.setBigUint64(ptr, BigInt(s.dev), true);
        view.setBigUint64(ptr + 8, BigInt(s.ino), true);
        view.setUint8(ptr + 16, type);
        view.setBigUint64(ptr + 24, BigInt(s.nlink), true);
        view.setBigUint64(ptr + 32, BigInt(s.size), true);
        view.setBigUint64(ptr + 40, BigInt(Math.trunc(s.atimeMs * 1e6)), true);
        view.setBigUint64(ptr + 48, BigInt(Math.trunc(s.mtimeMs * 1e6)), true);
        view.setBigUint64(ptr + 56, BigInt(Math.trunc(s.ctimeMs * 1e6)), true);
        return OK;
    }

    // ---- the calls ----
    _args_get(ptrs, buffer) { return this.#strings(this.#args, ptrs, buffer); }
    _args_sizes_get(count, size) { return this.#sizes(this.#args, count, size); }
    _environ_get(ptrs, buffer) { return this.#strings(this.#env, ptrs, buffer); }
    _environ_sizes_get(count, size) { return this.#sizes(this.#env, count, size); }
    _clock_res_get(id, out) {
        this.#dv.setBigUint64(out, 1000n, true);
        return OK;
    }
    _clock_time_get(id, precision, out) {
        const now = id === 0 ? BigInt(Date.now()) * 1000000n : process.hrtime.bigint();
        this.#dv.setBigUint64(out, now, true);
        return OK;
    }
    _random_get(ptr, length) {
        crypto.getRandomValues(this.#bytes(ptr, length));
        return OK;
    }
    _sched_yield() { return OK; }
    _proc_exit(code) { throw new Exit(code); }
    _fd_close(fd) {
        const file = this.#files.get(fd);
        if (!file) return EBADF;
        if (file.real > 2 && !file.preopen) fs.closeSync(file.real);
        this.#files.delete(fd);
        return OK;
    }
    _fd_fdstat_get(fd, out) {
        const file = this.#files.get(fd);
        if (!file) return EBADF;
        const view = this.#dv;
        view.setUint8(out, file.type);
        view.setUint16(out + 2, file.append ? 1 : 0, true);
        view.setBigUint64(out + 8, 0xffffffffffffffffn, true);
        view.setBigUint64(out + 16, 0xffffffffffffffffn, true);
        return OK;
    }
    _fd_fdstat_set_flags() { return OK; }
    _fd_filestat_get(fd, out) {
        const file = this.#files.get(fd);
        if (!file) return EBADF;
        return this.#stat(out, file.type === kDirectory ? fs.statSync(file.path) : fs.fstatSync(file.real));
    }
    _fd_prestat_get(fd, out) {
        const file = this.#files.get(fd);
        if (!file || !file.preopen) return EBADF;
        this.#dv.setUint8(out, 0);
        this.#dv.setUint32(out + 4, Buffer.byteLength(file.preopen), true);
        return OK;
    }
    _fd_prestat_dir_name(fd, ptr, length) {
        const file = this.#files.get(fd);
        if (!file || !file.preopen) return EBADF;
        const raw = Buffer.from(file.preopen);
        this.#bytes(ptr, Math.min(length, raw.length)).set(raw.subarray(0, length));
        return OK;
    }
    #io(fd, iovs, count, done, write, at) {
        const file = this.#files.get(fd);
        if (!file || file.type === kDirectory) return EBADF;
        let total = 0, position = at ?? file.position;
        for (const part of this.#vectors(iovs, count)) {
            if (!part.length) continue;
            const n = write ? fs.writeSync(file.real, part, 0, part.length, position) : fs.readSync(file.real, part, 0, part.length, position);
            total += n;
            if (position !== null) position += n;
            if (n < part.length) break;
        }
        if (at === undefined && file.position !== null) file.position = position;
        this.#dv.setUint32(done, total, true);
        return OK;
    }
    _fd_read(fd, iovs, count, done) { return this.#io(fd, iovs, count, done, false); }
    _fd_write(fd, iovs, count, done) { return this.#io(fd, iovs, count, done, true); }
    _fd_pread(fd, iovs, count, offset, done) { return this.#io(fd, iovs, count, done, false, Number(offset)); }
    _fd_pwrite(fd, iovs, count, offset, done) { return this.#io(fd, iovs, count, done, true, Number(offset)); }
    _fd_seek(fd, offset, whence, out) {
        const file = this.#files.get(fd);
        if (!file) return EBADF;
        if (file.position === null || file.type !== kFile) return kErrno.ESPIPE;
        const base = whence === 0 ? 0 : whence === 1 ? file.position : fs.fstatSync(file.real).size;
        const to = base + Number(offset);
        if (to < 0) return EINVAL;
        file.position = to;
        this.#dv.setBigUint64(out, BigInt(to), true);
        return OK;
    }
    _fd_tell(fd, out) {
        const file = this.#files.get(fd);
        if (!file || file.position === null) return EBADF;
        this.#dv.setBigUint64(out, BigInt(file.position), true);
        return OK;
    }
    _fd_sync(fd) {
        const file = this.#files.get(fd);
        if (!file) return EBADF;
        if (file.type === kFile) fs.fsyncSync(file.real);
        return OK;
    }
    _fd_datasync(fd) { return this._fd_sync(fd); }
    _fd_filestat_set_size(fd, size) {
        const file = this.#files.get(fd);
        if (!file || file.type !== kFile) return EBADF;
        fs.ftruncateSync(file.real, Number(size));
        return OK;
    }
    _path_open(fd, dirflags, ptr, length, oflags, rights, inheriting, fdflags, out) {
        const full = this.#resolve(fd, ptr, length);
        if (!full) return this.#files.has(fd) ? ENOTCAPABLE : EBADF;
        if (oflags & 2 || (fs.existsSync(full) && fs.statSync(full).isDirectory())) {
            if (!fs.statSync(full).isDirectory()) return kErrno.ENOTDIR;
            this.#files.set(this.#nextFd, { real: -1, type: kDirectory, path: full });
        } else {
            const write = (rights & 0x40n) !== 0n || (oflags & 9) !== 0 || (fdflags & 1) !== 0;
            const read = (rights & 0x2n) !== 0n || !write;
            const c = fs.constants;
            const flags = (write ? (read ? c.O_RDWR : c.O_WRONLY) : c.O_RDONLY) | (oflags & 1 ? c.O_CREAT : 0) | (oflags & 4 ? c.O_EXCL : 0) |
                (oflags & 8 ? c.O_TRUNC : 0) | (fdflags & 1 ? c.O_APPEND : 0);
            this.#files.set(this.#nextFd, { real: fs.openSync(full, flags, 0o666), type: kFile, position: 0, append: (fdflags & 1) !== 0, path: full });
        }
        this.#dv.setUint32(out, this.#nextFd++, true);
        return OK;
    }
    _path_filestat_get(fd, flags, ptr, length, out) {
        const full = this.#resolve(fd, ptr, length);
        if (!full) return ENOTCAPABLE;
        return this.#stat(out, flags & 1 ? fs.statSync(full) : fs.lstatSync(full));
    }
    _path_create_directory(fd, ptr, length) {
        const full = this.#resolve(fd, ptr, length);
        if (!full) return ENOTCAPABLE;
        fs.mkdirSync(full);
        return OK;
    }
    _path_remove_directory(fd, ptr, length) {
        const full = this.#resolve(fd, ptr, length);
        if (!full) return ENOTCAPABLE;
        fs.rmdirSync(full);
        return OK;
    }
    _path_unlink_file(fd, ptr, length) {
        const full = this.#resolve(fd, ptr, length);
        if (!full) return ENOTCAPABLE;
        fs.unlinkSync(full);
        return OK;
    }
    _path_rename(fd, ptr, length, toFd, toPtr, toLength) {
        const from = this.#resolve(fd, ptr, length), to = this.#resolve(toFd, toPtr, toLength);
        if (!from || !to) return ENOTCAPABLE;
        fs.renameSync(from, to);
        return OK;
    }
    _fd_readdir(fd, buffer, length, cookie, used) {
        const dir = this.#files.get(fd);
        if (!dir || dir.type !== kDirectory) return EBADF;
        const entries = fs.readdirSync(dir.path, { withFileTypes: true });
        const view = this.#dv;
        let at = buffer;
        for (let i = Number(cookie); i < entries.length && at < buffer + length; i++) {
            const raw = Buffer.from(entries[i].name);
            const head = Buffer.alloc(24);
            head.writeBigUInt64LE(BigInt(i + 1), 0);
            head.writeUInt32LE(raw.length, 16);
            head.writeUInt8(entries[i].isDirectory() ? kDirectory : entries[i].isSymbolicLink() ? kLink : kFile, 20);
            const entry = Buffer.concat([head, raw]).subarray(0, buffer + length - at);
            this.#bytes(at, entry.length).set(entry);
            at += entry.length;
        }
        view.setUint32(used, at - buffer, true);
        return OK;
    }
}

module.exports = { WASI };
