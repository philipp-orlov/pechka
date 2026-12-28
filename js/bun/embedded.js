// The files a standalone executable holds (pechka build --compile): each is a file under /$bunfs/root/ for Bun.file,
// node:fs and fetch, and a Blob of Bun.embeddedFiles. The files are read-only and live in the executable's payload.
'use strict';

const kRoot = '/$bunfs/root/';
const names = native.standalone !== undefined ? native.standalone.files : [];
const cache = new Array(names.length);
const fsn = native.fs;

/// The number of the embedded file at `path`, or -1.
function indexOf(path) {
    if (typeof path !== 'string' || !path.startsWith(kRoot)) return -1;
    return names.indexOf(path.slice(kRoot.length));
}
function bytesOf(index) {
    return cache[index] || (cache[index] = native.standaloneFile(index));
}

let blobs = null;
/// Bun.embeddedFiles: a Blob with a name for each file, by name.
function embeddedFiles() {
    if (blobs === null) {
        const { Blob } = require('web/fetch_types');
        const { mimeOf } = require('bun/mime');
        blobs = names.map((name, i) => {
            const b = new Blob([bytesOf(i)], { type: mimeOf(name) });
            Object.defineProperty(b, 'name', { value: name, writable: true, enumerable: true, configurable: true });
            b._name = name;  // (console.log shows it)
            return b;
        }).sort((a, b) => (a.name < b.name ? -1 : 1));
    }
    return blobs;
}

/// Puts the files under the file system natives: a path under /$bunfs/root/ that names one is read from the payload;
/// every other path goes to the system as before. Open files have numbers below -1000, which no real file has.
function install() {
    if (names.length === 0) return;
    const real = { readFile: fsn.readFile, stat: fsn.stat, kind: fsn.kind, access: fsn.access, open: fsn.open, openRead: fsn.openRead, read: fsn.read, close: fsn.close, fstat: fsn.fstat, readdir: fsn.readdir };
    const answer = (cb, value) => { if (typeof cb !== 'function') return value; queueMicrotask(() => cb(null, value)); return undefined; };
    /// A file's numbers as `stat` gives them: those of the executable, with the file's size.
    const statOf = (index) => {
        const st = real.stat(native.execPath, true);
        if (typeof st !== 'number') st[8] = bytesOf(index).length;
        return st;
    };
    fsn.readFile = (path, asText, cb) => {
        const i = indexOf(path);
        if (i < 0) return real.readFile(path, asText, cb);
        const b = bytesOf(i);
        return answer(cb, asText ? native.text.decodeUtf8(b, 0, b.length, false, false) : b.slice());
    };
    fsn.stat = (path, follow, cb) => {
        const i = indexOf(path);
        return i < 0 ? real.stat(path, follow, cb) : answer(cb, statOf(i));
    };
    fsn.kind = (path) => (indexOf(path) < 0 ? real.kind(path) : 1);
    native.fileAt = native.compileFile = () => undefined;  // (the loader asks `kind` and `readFile`)
    fsn.access = (path, mode, cb) => (indexOf(path) < 0 ? real.access(path, mode, cb) : answer(cb, undefined));
    fsn.open = (path, flags, mode, cb) => {
        const i = indexOf(path);
        // (Opened for reading only: a file in the payload cannot be written.)
        if (i < 0 || (typeof flags === 'number' && (flags & 3) !== 0)) return real.open(path, flags, mode, cb);
        return answer(cb, -1000 - i);
    };
    fsn.openRead = (path, length, position, cb) => {
        const i = indexOf(path);
        return i < 0 ? real.openRead(path, length, position, cb) : answer(cb, [-1000 - i, bytesOf(i).slice(position, position + length)]);
    };
    fsn.read = (fd, buffer, offset, length, position, cb) => {
        if (!(fd <= -1000)) return real.read(fd, buffer, offset, length, position, cb);
        const b = bytesOf(-1000 - fd);
        const from = typeof position === 'number' && position >= 0 ? position : 0;
        const n = Math.max(0, Math.min(length, b.length - from));
        buffer.set(b.subarray(from, from + n), offset);
        return answer(cb, n);
    };
    // The root lists the program, then the files.
    fsn.readdir = (path, withTypes, cb) => {
        if (path !== kRoot && path + '/' !== kRoot) return real.readdir(path, withTypes, cb);
        const list = [native.standalone.name.slice(kRoot.length), ...names];
        return answer(cb, withTypes ? [list, list.map(() => 1)] : list);
    };
    fsn.fstat = (fd, cb) => (fd <= -1000 ? answer(cb, statOf(-1000 - fd)) : real.fstat(fd, cb));
    fsn.close = (fd, cb) => (fd <= -1000 ? answer(cb, undefined) : real.close(fd, cb));
}

module.exports = { embeddedFiles, install };
