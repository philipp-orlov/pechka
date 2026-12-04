// The parts of node:fs a program seldom uses: node/fs.js loads this file at the first read of one of them.
'use strict';

const fs = require('node/fs');
const fsx = native.fsx;
const { codes, makeError, uvException } = require('internal/errors');
const pathModule = require('node/path');
const EventEmitter = require('node/events');
const { toPath, timeMs, Dirent } = fs._internal;

function fdOf(fd) {
    if (typeof fd !== 'number') throw codes.ERR_INVALID_ARG_TYPE('fd', 'number', fd);
    return fd;
}
function check(r, syscall, path) {
    if (typeof r === 'number' && r < 0) throw uvException(r, syscall, path);
    return r;
}
/// The callback form of a function that does its work at once: the result comes on the next tick.
function later(sync, cbAt) {
    return function (...args) {
        const cb = args[cbAt] !== undefined ? args[cbAt] : args.findLast((a) => typeof a === 'function');
        if (typeof cb !== 'function') throw codes.ERR_INVALID_ARG_TYPE('cb', 'function', cb);
        const rest = args.filter((a) => a !== cb);
        let value;
        try { value = sync(...rest); } catch (e) { process.nextTick(cb, e); return; }
        process.nextTick(cb, null, value);
    };
}

// ---- descriptors ----
function fchmodSync(fd, mode) { check(fsx.fchmod(fdOf(fd), fs._internal.modeOf(mode)), 'fchmod'); }
function fchownSync(fd, uid, gid) { check(fsx.fchown(fdOf(fd), uid, gid), 'fchown'); }
function futimesSync(fd, atime, mtime) { check(fsx.futimes(fdOf(fd), timeMs(atime) / 1000, timeMs(mtime) / 1000), 'futime'); }

function readvSync(fd, buffers, position) {
    let total = 0;
    for (const b of buffers) {
        const n = fs.readSync(fd, b, 0, b.byteLength, typeof position === 'number' ? position + total : null);
        total += n;
        if (n < b.byteLength) break;
    }
    return total;
}
function writevSync(fd, buffers, position) {
    let total = 0;
    for (const b of buffers) total += fs.writeSync(fd, b, 0, b.byteLength, typeof position === 'number' ? position + total : null);
    return total;
}
function vectored(sync) {
    return (fd, buffers, position, cb) => {
        if (typeof position === 'function') { cb = position; position = null; }
        let n;
        try { n = sync(fd, buffers, position); } catch (e) { process.nextTick(cb, e); return; }
        process.nextTick(cb, null, n, buffers);
    };
}

// ---- the file system of a path ----
const kStatFs = ['type', 'bsize', 'frsize', 'blocks', 'bfree', 'bavail', 'files', 'ffree'];
function statfsSync(path, options) {
    path = toPath(path);
    const a = check(fsx.statfs(path), 'statfs', path);
    const out = {};
    kStatFs.forEach((k, i) => { out[k] = options && options.bigint ? BigInt(a[i]) : a[i]; });
    return out;
}

// ---- glob ----
/// The paths under options.cwd that a pattern (or one of several) matches, directories too, as Node's fs.globSync.
function globSync(pattern, options) {
    const { Glob } = require('bun/glob');
    const o = options || {};
    const cwd = o.cwd === undefined ? process.cwd() : toPath(o.cwd);
    const exclude = o.exclude;
    const excluded = Array.isArray(exclude) ? exclude.map((p) => new Glob(p)) : [];
    const seen = new Map();  // what is given back -> the full path
    for (let p of [].concat(pattern)) {
        if (typeof p !== 'string') throw codes.ERR_INVALID_ARG_TYPE('patterns', 'string', p);
        const root = pathModule.isAbsolute(p) ? '/' : cwd, prefix = root === cwd ? '' : '/';
        p = p.replace(/^\/+|^(\.\/)+/, '');
        const dirOnly = p.endsWith('/');
        if (dirOnly) p = p.slice(0, -1);
        const found = new Glob(p)._walk({ cwd: root, onlyFiles: false });
        // "dir/**" matches dir itself too.
        if (p.endsWith('/**')) found.push(p.slice(0, -3));
        for (const rel of found) {
            const full = pathModule.join(root, rel);
            if (!dirOnly || fs.statSync(full, { throwIfNoEntry: false })?.isDirectory()) seen.set(prefix + rel, full);
        }
    }
    const out = [];
    for (const [rel, full] of seen) {
        if (excluded.some((g) => g.match(rel))) continue;
        if (typeof exclude === 'function' && rel.split('/').some((name) => exclude(name))) continue;
        if (!o.withFileTypes) { out.push(rel); continue; }
        const st = fs.lstatSync(full, { throwIfNoEntry: false });
        if (st) out.push(new Dirent(pathModule.basename(rel), st.isFile() ? 1 : st.isDirectory() ? 2 : st.isSymbolicLink() ? 3 : 0, pathModule.dirname(full)));
    }
    return out;
}
function glob(pattern, options, cb) {
    if (typeof options === 'function') { cb = options; options = undefined; }
    if (typeof cb !== 'function') throw codes.ERR_INVALID_ARG_TYPE('callback', 'function', cb);
    let found;
    try { found = globSync(pattern, options); } catch (e) { process.nextTick(cb, e); return; }
    process.nextTick(cb, null, found);
}

// ---- temporary directories, blobs, times ----
function mkdtempDisposableSync(prefix, options) {
    const path = fs.mkdtempSync(prefix, options);
    const remove = () => fs.rmSync(path, { recursive: true, force: true });
    return { path, remove, [Symbol.dispose]: remove };
}
async function openAsBlob(path, options) {
    path = toPath(path);
    return new Blob([fs.readFileSync(path)], { type: Bun.file(path).type || (options && options.type) || '' });
}
function _toUnixTimestamp(time) {
    if (typeof time === 'string' && +time == time) return +time;
    if (typeof time === 'number' || time instanceof Date) return time;
    throw codes.ERR_INVALID_ARG_TYPE('time', 'number or Date', time);
}

// ---- Dir ----
const kEntries = Symbol('entries'), kAt = Symbol('at'), kPath = Symbol('path');
class Dir {
    constructor(path, entries) {
        this[kPath] = path;
        this[kEntries] = entries;
        this[kAt] = 0;
    }
    readSync() {
        if (this[kEntries] === null) throw makeError(Error, 'ERR_DIR_CLOSED', 'Directory handle was closed');
        return this[kAt] < this[kEntries].length ? this[kEntries][this[kAt]++] : null;
    }
    read(cb) {
        if (typeof cb !== 'function') return new Promise((resolve, reject) => { try { resolve(this.readSync()); } catch (e) { reject(e); } });
        let entry;
        try { entry = this.readSync(); } catch (e) { process.nextTick(cb, e); return; }
        process.nextTick(cb, null, entry);
    }
    close(cb) {
        if (typeof cb !== 'function') return new Promise((resolve, reject) => { try { resolve(this.closeSync()); } catch (e) { reject(e); } });
        let error = null;
        try { this.closeSync(); } catch (e) { error = e; }
        process.nextTick(cb, error);
    }
    closeSync() {
        if (this[kEntries] === null) throw makeError(Error, 'ERR_DIR_CLOSED', 'Directory handle was closed');
        this[kEntries] = null;
    }
    get path() { return this[kPath]; }
    async *[Symbol.asyncIterator]() {
        for (let e; (e = this.readSync()) !== null;) yield e;
        this[kEntries] = null;
    }
}

// ---- watchers ----
const kRename = 0x40 | 0x80 | 0x100 | 0x200 | 0x400 | 0x800;  // moved from, moved to, create, delete, delete self, move self
const kIsDir = 0x40000000, kCreate = 0x100, kIgnored = 0x8000;

class FSWatcher extends EventEmitter {
    #id = -1; #root; #file; #recursive; #encoding;
    #dirs = new Map();  // watch number -> the directory's path under the watched one ('' for itself)
    constructor(path, options, listener) {
        super();
        this.start(path, options);
        if (typeof listener === 'function') this.on('change', listener);
    }
    start(path, options) {
        if (this.#id >= 0 || path === undefined) return;
        path = toPath(path);
        const o = typeof options === 'string' ? { encoding: options } : options || {};
        const isDir = fs.statSync(path, { throwIfNoEntry: false })?.isDirectory();
        if (isDir === undefined) throw uvException(-2, 'watch', path);
        this.#id = check(fsx.watchOpen((wd, mask, name) => this.#event(wd, mask, name)), 'watch', path);
        this.#root = path;
        this.#file = isDir ? null : pathModule.basename(path);
        this.#recursive = Boolean(o.recursive) && isDir;
        this.#encoding = o.encoding;
        this.#add('');
        if (o.persistent === false) this.unref();
        if (o.signal) {
            if (o.signal.aborted) this.close();
            else o.signal.addEventListener('abort', () => this.close(), { once: true });
        }
    }
    #add(rel) {
        const full = rel ? pathModule.join(this.#root, rel) : this.#root;
        const wd = fsx.watchAdd(this.#id, full, this.#recursive);
        if (wd < 0) {
            if (rel === '') { const id = this.#id; this.#id = -1; fsx.watchClose(id); throw uvException(wd, 'watch', full); }
            return;
        }
        this.#dirs.set(wd, rel);
        if (!this.#recursive) return;
        for (const e of fs.readdirSync(full, { withFileTypes: true })) if (e.isDirectory()) this.#add(rel ? rel + '/' + e.name : e.name);
    }
    #event(wd, mask, name) {
        if (this.#id < 0 || (mask & kIgnored)) return;
        const dir = this.#dirs.get(wd);
        if (dir === undefined) return;
        let filename = this.#file !== null ? this.#file : dir && name ? dir + '/' + name : name || dir;
        if (this.#recursive && (mask & kIsDir) && (mask & kCreate)) this.#add(filename);
        if (this.#encoding === 'buffer') filename = Buffer.from(filename);
        this.emit('change', mask & kRename ? 'rename' : 'change', filename);
    }
    close() {
        if (this.#id < 0) return;
        fsx.watchClose(this.#id);
        this.#id = -1;
        process.nextTick(() => this.emit('close'));
    }
    ref() { if (this.#id >= 0) fsx.watchRef(this.#id, true); return this; }
    unref() { if (this.#id >= 0) fsx.watchRef(this.#id, false); return this; }
}
function watch(path, options, listener) {
    if (typeof options === 'function') { listener = options; options = undefined; }
    return new FSWatcher(path, options, listener);
}

/// fs.watchFile: the file's Stats, read again at each interval.
class StatWatcher extends EventEmitter {
    constructor(path, interval, persistent) {
        super();
        const read = () => fs.statSync(path, { throwIfNoEntry: false }) || new fs.Stats(new Array(14).fill(0));
        let prev = read();
        this._timer = setInterval(() => {
            const cur = read();
            if (cur.mtimeMs === prev.mtimeMs && cur.size === prev.size && cur.ino === prev.ino && cur.mode === prev.mode) return;
            const old = prev;
            prev = cur;
            this.emit('change', cur, old);
        }, interval);
        if (!persistent) this._timer.unref();
    }
    stop() { clearInterval(this._timer); }
    ref() { this._timer.ref(); return this; }
    unref() { this._timer.unref(); return this; }
}
const statWatchers = new Map();
function watchFile(filename, options, listener) {
    if (typeof options === 'function') { listener = options; options = {}; }
    if (typeof listener !== 'function') throw codes.ERR_INVALID_ARG_TYPE('listener', 'function', listener);
    const path = pathModule.resolve(toPath(filename));
    let w = statWatchers.get(path);
    if (!w) statWatchers.set(path, w = new StatWatcher(path, options.interval === undefined ? 5007 : options.interval, options.persistent !== false));
    w.on('change', listener);
    return w;
}
function unwatchFile(filename, listener) {
    const path = pathModule.resolve(toPath(filename));
    const w = statWatchers.get(path);
    if (!w) return;
    if (typeof listener === 'function') w.removeListener('change', listener);
    else w.removeAllListeners('change');
    if (w.listenerCount('change') === 0) { w.stop(); statWatchers.delete(path); }
}

// ---- Utf8Stream ----
/// A writer of text to a file that collects small writes: nothing is written before minLength characters wait.
class Utf8Stream extends EventEmitter {
    #o; #fd = -1; #file = null; #text = ''; #ready = false; #destroyed = false; #timer = null;
    constructor(options) {
        super();
        const o = options || {};
        const dest = o.fd !== undefined ? o.fd : o.dest;
        if (typeof dest !== 'number' && typeof dest !== 'string') throw codes.ERR_INVALID_ARG_TYPE('fd', ['number', 'string'], dest);
        this.#o = { minLength: o.minLength || 0, maxLength: o.maxLength || 0, mode: o.mode, append: o.append !== false, sync: Boolean(o.sync),
            fsync: Boolean(o.fsync), mkdir: Boolean(o.mkdir), contentMode: o.contentMode || 'utf8', periodicFlush: o.periodicFlush || 0 };
        if (typeof dest === 'number') { this.#fd = dest; this.#ready = true; }
        else if (this.#o.sync) this.#open(dest);
        else { this.#file = dest; process.nextTick(() => { if (!this.#destroyed) { try { this.#open(dest); } catch (e) { this.emit('error', e); return; } this.emit('ready'); this.#push(false); } }); }
        if (this.#o.periodicFlush > 0) (this.#timer = setInterval(() => this.flush(), this.#o.periodicFlush)).unref();
    }
    #open(file) {
        if (this.#o.mkdir) fs.mkdirSync(pathModule.dirname(file), { recursive: true });
        this.#fd = fs.openSync(file, this.#o.append ? 'a' : 'w', this.#o.mode);
        this.#file = file;
        this.#ready = true;
    }
    /// Writes what waits, when there is enough of it or `all` says so.
    #push(all) {
        if (!this.#ready || this.#text === '' || (!all && this.#text.length < this.#o.minLength)) return;
        const text = this.#text;
        this.#text = '';
        fs.writeSync(this.#fd, text);
        if (this.#o.fsync) fs.fsyncSync(this.#fd);
    }
    #alive() { if (this.#destroyed) throw makeError(Error, 'ERR_INVALID_STATE', 'Invalid state: Utf8Stream is destroyed'); }
    write(data) {
        this.#alive();
        data = String(data);
        if (this.#o.maxLength && this.#text.length + data.length > this.#o.maxLength) { this.emit('drop', data); return true; }
        this.#text += data;
        this.#push(false);
        return this.#text.length < 16387;
    }
    flush(cb) {
        this.#alive();
        const run = () => {
            let error = null;
            try { this.#push(true); } catch (e) { error = e; }
            if (!error) this.emit('drain');
            if (typeof cb === 'function') cb(error);
            else if (error) this.emit('error', error);
        };
        if (this.#ready) process.nextTick(run);
        else this.once('ready', run);
    }
    flushSync() { this.#alive(); this.#push(true); }
    reopen(file) {
        this.#alive();
        this.#push(true);
        if (this.#file !== null && this.#fd >= 0) fs.closeSync(this.#fd);
        this.#open(file || this.#file);
        this.emit('ready');
    }
    end() {
        this.#alive();
        const finish = () => { this.#push(true); this.emit('finish'); this.destroy(); };
        if (this.#ready) finish();
        else this.once('ready', finish);
    }
    destroy() {
        if (this.#destroyed) return;
        this.#destroyed = true;
        if (this.#timer) clearInterval(this.#timer);
        if (this.#fd >= 0) fs.closeSync(this.#fd);
        this.#fd = -1;
        process.nextTick(() => this.emit('close'));
    }
    get append() { return this.#o.append; }
    get contentMode() { return this.#o.contentMode; }
    get fd() { return this.#fd; }
    get file() { return this.#file; }
    get fsync() { return this.#o.fsync; }
    get maxLength() { return this.#o.maxLength; }
    get minLength() { return this.#o.minLength; }
    get mkdir() { return this.#o.mkdir; }
    get mode() { return this.#o.mode; }
    get periodicFlush() { return this.#o.periodicFlush; }
    get sync() { return this.#o.sync; }
    get writing() { return false; }
}

module.exports = {
    fchmodSync, fchownSync, futimesSync, fchmod: later(fchmodSync, 2), fchown: later(fchownSync, 3), futimes: later(futimesSync, 3),
    readvSync, writevSync, readv: vectored(readvSync), writev: vectored(writevSync),
    statfsSync, statfs: later(statfsSync), globSync, glob, mkdtempDisposableSync, openAsBlob, _toUnixTimestamp,
    Dir, FSWatcher, StatWatcher, watch, watchFile, unwatchFile, Utf8Stream,
};
