// Bun.Archive as Bun 1.4 makes it: tar and tar.gz archives built in memory from an object of files, in the
// byte layout of libarchive's restricted pax writer, and read back with files() and extract().
'use strict';

const fs = require('node:fs');

const kBlock = 512;
// libarchive pads the archive to a multiple of 20 blocks.
const kRecord = 10240;
const kState = new WeakMap();
const kSeparators = /[\\/]/;
const kParentPart = /(^|\/)\.\.(\/|$)/;
const kNotPlainAscii = /[^\x01-\x7f]/;
const kHighByte = /[\x80-\xff]/;
const kEncoder = new TextEncoder();
const kNoBytes = new Uint8Array(0);
const kFile = 0, kDir = 1, kSymlink = 2, kOther = 3;

function argError(message) {
    const e = new TypeError(message);
    e.code = 'ERR_INVALID_ARG_TYPE';
    return e;
}

function stateOf(self) {
    const state = kState.get(self);
    if (state !== undefined) return state;
    let got = '';
    if (self === null) got = ', but received null';
    else if (typeof self === 'function') got = ', but received function ' + self.name;
    else if (typeof self === 'object') got = ', but received an instance of ' + (self.constructor ? self.constructor.name : 'Object');
    else if (self !== undefined) got = ', but received type ' + typeof self + ' (' + (typeof self === 'string' ? "'" + self + "'" : String(self)) + ')';
    const e = new TypeError('Expected this to be instanceof Archive' + got);
    e.code = 'ERR_INVALID_THIS';
    throw e;
}

function padded(size) { return (size + 511) & ~511; }

/// The gzip level of the options: 0 means no compression.
function parseOptions(options) {
    if (options === undefined || options === null) return 0;
    if (typeof options !== 'object' && typeof options !== 'function') throw argError('Archive: options must be an object');
    const compress = options.compress;
    if (compress === undefined || compress === null) return 0;
    if (typeof compress !== 'string') throw argError('Archive: compress option must be a string');
    if (compress === '') return 0;
    if (compress !== 'gzip') throw argError('Archive: compress option must be "gzip"');
    const level = options.level;
    if (level === undefined || level === null) return 6;
    if (typeof level !== 'number') throw argError('Archive: level must be a number');
    if (!(level >= 1 && level <= 12)) throw argError('Archive: level must be between 1 and 12');
    return Math.trunc(level);
}

function viewBytes(value) {
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (value instanceof ArrayBuffer || value instanceof SharedArrayBuffer) return new Uint8Array(value);
    return null;
}

// Bun does not read a file-backed Blob here: it gives no bytes.
function isFileBlob(blob) { return typeof blob.writer === 'function'; }

/// libarchive's build_ustar_entry_name: shortens a path so that it fits a ustar header. 'insert' is a
/// directory name to put before the file name, or null.
function ustarEntryName(src, length, insert) {
    if (length < 100 && insert === null) return src.slice(0, length);
    let suffixLength = 98;
    let fileEnd = length;
    let needSlash = false;
    for (;;) {
        if (fileEnd > 0 && src[fileEnd - 1] === '/') { fileEnd--; needSlash = true; continue; }
        if (fileEnd > 1 && src[fileEnd - 1] === '.' && src[fileEnd - 2] === '/') { fileEnd -= 2; needSlash = true; continue; }
        break;
    }
    if (needSlash) suffixLength--;
    let file = Math.max(fileEnd - 1, 0);
    while (file > 0 && src[file] !== '/') file--;
    if (src[file] === '/' && file < fileEnd - 1) file++;
    if (insert !== null) suffixLength -= insert.length + 2;
    if (fileEnd > file + suffixLength) fileEnd = file + suffixLength;
    suffixLength -= fileEnd - file;
    let prefixEnd = Math.min(154, file);
    while (prefixEnd > 0 && src[prefixEnd] !== '/') prefixEnd--;
    if (prefixEnd < file && src[prefixEnd] === '/') prefixEnd++;
    let suffixEnd = Math.max(Math.min(prefixEnd + suffixLength, file), prefixEnd);
    while (suffixEnd > prefixEnd && src[suffixEnd] !== '/') suffixEnd--;
    if (suffixEnd < file && src[suffixEnd] === '/') suffixEnd++;
    return src.slice(0, suffixEnd) + (insert === null ? '' : insert + '/') + src.slice(file, fileEnd) + (needSlash ? '/' : '');
}

/// libarchive's build_pax_attribute_name: the header name of the pax entry that goes before 'src'.
function paxEntryName(src) {
    let end = src.length;
    for (;;) {
        if (end > 0 && src[end - 1] === '/') { end--; continue; }
        if (end > 1 && src[end - 1] === '.' && src[end - 2] === '/') { end--; continue; }
        break;
    }
    if (end === 0) return '/PaxHeader/rootdir';
    if (src[0] === '.' && end === 1) return 'PaxHeader/currentdir';
    return ustarEntryName(src, end, 'PaxHeader');
}

/// Where a ustar header splits a long name into prefix and name: the index of the '/', or -1.
function splitPoint(name) {
    let at = name.indexOf('/', name.length - 101);
    if (at === 0) at = name.indexOf('/', 1);
    return at < 0 || at === name.length - 1 || at > 155 ? -1 : at;
}

function paxRecord(key, value) {
    const rest = ' ' + key + '=' + value + '\n';
    let length = rest.length + 1;
    // The length counts its own digits.
    while (String(length).length + rest.length !== length) length = String(length).length + rest.length;
    return length + rest;
}

/// Writes a byte string and returns the sum of its bytes. A loop is faster here than Buffer.write.
function put(buf, at, text) {
    let sum = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        buf[at + i] = c;
        sum += c;
    }
    return sum;
}

/// Writes 'digits' octal digits of n and returns the sum of their bytes.
function putOctal(buf, at, n, digits) {
    let sum = 0;
    for (let i = at + digits - 1; i >= at; i--) {
        const digit = n % 8;
        buf[i] = 0x30 + digit;
        sum += 0x30 + digit;
        n = (n - digit) / 8;
    }
    return sum;
}

/// A header without name, size, type and checksum, and the byte sum of it.
function headerTemplate(mtime) {
    const block = Buffer.alloc(kBlock);
    block.write('000644 \0' + '000000 \0' + '000000 \0', 100, 'latin1');
    block.write(mtime.toString(8).padStart(11, '0') + ' ' + '        ', 136, 'latin1');
    block.write('ustar\0' + '00', 257, 'latin1');
    block.write('000000 \0' + '000000 \0', 329, 'latin1');
    block[135] = 0x20;
    let sum = 0;
    for (let i = 0; i < kBlock; i++) sum += block[i];
    return { block, sum };
}

function writeHeader(buf, at, template, name, size, type) {
    buf.set(template.block, at);
    let sum = template.sum + type + putOctal(buf, at + 124, size, 11);
    if (name.length <= 100) sum += put(buf, at, name);
    else {
        const split = splitPoint(name);
        // No header can hold a name without a split point. Keep the first 100 bytes.
        if (split < 0) sum += put(buf, at, name.slice(0, 100));
        else sum += put(buf, at + 345, name.slice(0, split)) + put(buf, at, name.slice(split + 1));
    }
    buf[at + 156] = type;
    putOctal(buf, at + 148, sum, 6);
    buf[at + 154] = 0;
}

/// Builds the tar bytes of an object of files into 'state'. Blob bodies arrive later: 'state.pending'
/// resolves when they are all in place.
function packFiles(files, state) {
    const entries = [];
    let total = 2 * kBlock;
    for (const key of Object.keys(files)) {
        const value = files[key];
        // Names are byte strings (one char for each UTF-8 byte), as the header stores them.
        let name = key;
        let highBytes = false;
        if (kNotPlainAscii.test(key)) {
            name = Buffer.from(key, 'utf8').toString('latin1');
            const nul = name.indexOf('\0');
            if (nul >= 0) name = name.slice(0, nul);
            highBytes = kHighByte.test(name);
        }
        if (name === '') continue;
        let body;
        if (typeof value === 'string') body = kEncoder.encode(value);
        else if (value instanceof Blob) body = isFileBlob(value) ? kNoBytes : value;
        else if ((body = viewBytes(value)) === null) {
            // A template throws for a symbol, as Bun does.
            body = kEncoder.encode(`${value}`);
        }
        const size = body === value && value instanceof Blob ? value.size : body.length;
        let pax = '';
        let headerName = name;
        if (highBytes || (name.length > 100 && splitPoint(name) < 0)) {
            pax = (highBytes ? '21 hdrcharset=BINARY\n' : '') + paxRecord('path', name);
            headerName = ustarEntryName(name, name.length, null);
            total += kBlock + padded(pax.length);
        }
        total += kBlock + padded(size);
        entries.push(name, headerName, pax, body, size);
    }
    const buf = Buffer.alloc(Math.ceil(total / kRecord) * kRecord);
    const template = headerTemplate(Math.floor(Date.now() / 1000));
    let pending = null;
    let at = 0;
    for (let i = 0; i < entries.length; i += 5) {
        const pax = entries[i + 2];
        if (pax !== '') {
            writeHeader(buf, at, template, paxEntryName(entries[i]), pax.length, 0x78);
            put(buf, at + kBlock, pax);
            at += kBlock + padded(pax.length);
        }
        const body = entries[i + 3];
        const size = entries[i + 4];
        writeHeader(buf, at, template, entries[i + 1], size, 0x30);
        at += kBlock;
        if (body instanceof Uint8Array) buf.set(body, at);
        else {
            const to = at;
            (pending ??= []).push(body.arrayBuffer().then((data) => { buf.set(new Uint8Array(data), to); }));
        }
        at += padded(size);
    }
    state.bytes = buf;
    state.size = buf.length;
    if (pending !== null) state.pending = Promise.all(pending).then(() => { state.pending = null; });
}

/// The state of an archive: its stored bytes (a tar, or what the caller gave) and the gzip level.
function makeState(data, level, expected) {
    if (data === null || (typeof data !== 'object' && typeof data !== 'function')) throw argError(expected);
    const state = { bytes: null, size: 0, pending: null, level };
    const view = viewBytes(data);
    if (view !== null) {
        state.bytes = Buffer.from(view);
        state.size = view.length;
    } else if (data instanceof Blob) {
        if (isFileBlob(data)) state.bytes = Buffer.alloc(0);
        else {
            state.size = data.size;
            state.pending = data.arrayBuffer().then((bytes) => {
                state.bytes = Buffer.from(bytes);
                state.pending = null;
            });
        }
    } else packFiles(data, state);
    return state;
}

async function storedBytes(state) {
    if (state.pending !== null) await state.pending;
    return state.bytes;
}

function gzip(bytes, level) {
    // The runtime's gzip stops at level 9. Bun's levels 10 to 12 give the same header.
    return Bun.gzipSync(bytes, { level: Math.min(level, 9) });
}

/// The tar bytes of stored bytes: gunzips them when they start with the gzip magic.
function tarBytes(stored) {
    if (stored.length <= 2 || stored[0] !== 0x1f || stored[1] !== 0x8b) return stored;
    let out;
    try {
        out = Bun.gunzipSync(stored);
    } catch (e) {
        const text = String(e && e.message);
        throw new Error(e.code === 'Z_BUF_ERROR' ? 'truncated gzip input' :
            text.startsWith('incorrect') ? 'gzip trailer mismatch: bad CRC32 or uncompressed size' : 'gzip decompression failed');
    }
    return Buffer.from(out.buffer, out.byteOffset, out.byteLength);
}

function octal(buf, at, length) {
    const end = at + length;
    while (at < end && buf[at] === 0x20) at++;
    let n = 0;
    for (; at < end; at++) {
        const digit = buf[at] - 0x30;
        if (digit < 0 || digit > 7) break;
        n = n * 8 + digit;
    }
    return n;
}

function checksumOk(buf, at) {
    const want = octal(buf, at + 148, 8);
    if (want === 0) return false;
    // The checksum field counts as eight spaces.
    let sum = 256;
    for (let i = at; i < at + 148; i++) sum += buf[i];
    for (let i = at + 156; i < at + kBlock; i++) sum += buf[i];
    return sum === want;
}

function fieldText(buf, at, length) {
    let end = at;
    const limit = at + length;
    while (end < limit && buf[end] !== 0) end++;
    return buf.toString('utf8', at, end);
}

function parsePax(buf, at, end) {
    const out = {};
    while (at < end) {
        const space = buf.indexOf(0x20, at);
        if (space < 0 || space >= end) break;
        const length = Number(buf.toString('latin1', at, space));
        if (!(length > 0)) break;
        const record = buf.toString('utf8', space + 1, at + length - 1);
        const eq = record.indexOf('=');
        out[record.slice(0, eq)] = record.slice(eq + 1);
        at += length;
    }
    return out;
}

/// Reads the entries of a tar: ustar, pax and GNU long names. As Bun does, it steps over zero blocks and
/// blocks that are not headers, so an archive needs no end marker.
class TarReader {
    constructor(buf) {
        this.buf = buf;
        this.at = 0;
        // A truncation found in the data of the last entry. next() throws it after that entry.
        this.error = null;
        let ok = buf.length >= kBlock;
        if (ok && !checksumOk(buf, 0)) for (let i = 0; i < kBlock; i++) if (buf[i] !== 0) { ok = false; break; }
        if (!ok) throw new Error('Unrecognized archive format');
    }

    next() {
        const buf = this.buf;
        let pax = null, longName = null, longLink = null;
        for (;;) {
            if (this.error !== null) throw this.error;
            const at = this.at;
            if (at === buf.length) return null;
            if (buf.length - at < kBlock) throw new Error('Truncated tar archive detected while reading next header');
            this.at = at + kBlock;
            if (!checksumOk(buf, at)) continue;
            const type = buf[at + 156];
            const size = pax !== null && pax.size !== undefined ? Number(pax.size) : octal(buf, at + 124, 12);
            const start = at + kBlock;
            let end = start + size;
            if (end > buf.length) {
                this.error = new Error('Truncated tar archive detected while reading data');
                end = this.at = buf.length;
            } else if (start + padded(size) > buf.length) {
                this.error = new Error('Truncated tar archive detected while skipping data');
                this.at = buf.length;
            } else this.at = start + padded(size);
            if (type === 0x78) { pax = parsePax(buf, start, end); continue; }
            if (type === 0x67) continue;
            if (type === 0x4c) { longName = fieldText(buf, start, end - start); continue; }
            if (type === 0x4b) { longLink = fieldText(buf, start, end - start); continue; }
            let name = longName;
            if (pax !== null && pax.path !== undefined) name = pax.path;
            if (name === null) {
                name = fieldText(buf, at, 100);
                if (buf[at + 345] !== 0 && buf[at + 257] === 0x75 && buf[at + 258] === 0x73 && buf[at + 261] === 0x72) {
                    name = fieldText(buf, at + 345, 155) + '/' + name;
                }
            }
            let kind = kOther;
            if (type === 0x35) kind = kDir;
            else if (type === 0x32) kind = kSymlink;
            else if (type !== 0x31 && type !== 0x33 && type !== 0x34 && type !== 0x36) kind = name.endsWith('/') ? kDir : kFile;
            let link = '';
            if (kind === kSymlink) link = pax !== null && pax.linkpath !== undefined ? pax.linkpath : longLink !== null ? longLink : fieldText(buf, at + 157, 100);
            const mtime = pax !== null && pax.mtime !== undefined ? Math.floor(Number(pax.mtime)) : octal(buf, at + 136, 12);
            return { name, kind, mode: octal(buf, at + 100, 8) & 0o777, mtime, link, start, end };
        }
    }
}

/// The glob filter of files() and extract(), or null for no filter. A pattern that starts with '!' excludes.
function parseGlob(glob, method) {
    if (glob === undefined || glob === null) return null;
    let patterns;
    if (typeof glob === 'string') patterns = [glob];
    else if (Array.isArray(glob)) {
        for (const pattern of glob) if (typeof pattern !== 'string') throw argError('Archive.' + method + ': glob array must contain only strings');
        patterns = glob;
    } else throw argError('Archive.' + method + ': glob must be a string or array of strings');
    const include = [], exclude = [];
    for (const pattern of patterns) {
        if (pattern === '') continue;
        if (pattern[0] === '!') exclude.push(new Bun.Glob(pattern.slice(1)));
        else include.push(new Bun.Glob(pattern));
    }
    return include.length + exclude.length === 0 ? null : { include, exclude };
}

function matches(filter, name) {
    for (const glob of filter.exclude) if (glob.match(name)) return false;
    if (filter.include.length === 0) return true;
    for (const glob of filter.include) if (glob.match(name)) return true;
    return false;
}

function readFiles(stored, filter) {
    const buf = tarBytes(stored);
    const reader = new TarReader(buf);
    const out = new Map();
    for (let entry = reader.next(); entry !== null; entry = reader.next()) {
        if (entry.kind !== kFile || (filter !== null && !matches(filter, entry.name))) continue;
        out.set(entry.name, new File([buf.subarray(entry.start, entry.end)], entry.name, { lastModified: entry.mtime * 1000 }));
    }
    return out;
}

/// A safe relative path for an entry name: no '.', '..' or empty parts, so it cannot leave the target.
function cleanPath(name) {
    const out = [];
    for (const part of name.split(kSeparators)) {
        if (part === '' || part === '.') continue;
        if (part === '..') out.pop();
        else out.push(part);
    }
    return out.join('/');
}

function makeParents(path) {
    fs.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true, mode: 0o755 });
}

function writeFile(path, data, mode) {
    try {
        fs.writeFileSync(path, data, { mode });
    } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        makeParents(path);
        fs.writeFileSync(path, data, { mode });
    }
}

function makeLink(path, target) {
    try {
        fs.symlinkSync(target, path);
    } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        makeParents(path);
        fs.symlinkSync(target, path);
    }
}

/// Bun's rule for a symlink without a glob: '..' parts only at the start, and not above the target.
function linkStaysInside(path, target) {
    if (target === '' || target[0] === '/') return false;
    if (!target.includes('..')) return true;
    let depth = path.split('/').length - 1;
    let named = false;
    for (const part of target.split('/')) {
        if (part === '' || part === '.') continue;
        if (part !== '..') named = true;
        else if (named || --depth < 0) return false;
    }
    return true;
}

/// extract() without a glob. Bun counts each entry with a path, also the ones it does not write (hard
/// links, devices, unsafe symlinks). Files get mode | 0666, and symlinks come last.
function extractAll(stored, dest) {
    fs.mkdirSync(dest, { recursive: true, mode: 0o755 });
    const buf = tarBytes(stored);
    const reader = new TarReader(buf);
    const links = [];
    let count = 0;
    for (let entry = reader.next(); entry !== null; entry = reader.next()) {
        const path = cleanPath(entry.name);
        if (path === '') continue;
        count++;
        const target = dest + '/' + path;
        if (entry.kind === kFile) writeFile(target, buf.subarray(entry.start, entry.end), entry.mode | 0o666);
        else if (entry.kind === kDir) {
            // A directory that can be read can also be searched.
            const mode = entry.mode | ((entry.mode & 0o444) >> 2);
            try {
                fs.mkdirSync(target, { mode });
            } catch (e) {
                if (e.code === 'ENOENT') {
                    makeParents(target);
                    fs.mkdirSync(target, { mode });
                } else if (e.code !== 'EEXIST') throw e;
            }
        } else if (entry.kind === kSymlink && linkStaysInside(path, entry.link)) links.push(target, entry.link);
    }
    for (let i = 0; i < links.length; i += 2) {
        try { makeLink(links[i], links[i + 1]); } catch {}
    }
    return count;
}

/// extract() with a glob. Bun counts what it wrote, keeps the file modes, and steps over an entry that fails.
function extractMatching(stored, dest, filter) {
    const buf = tarBytes(stored);
    const reader = new TarReader(buf);
    fs.mkdirSync(dest, { recursive: true, mode: 0o755 });
    let count = 0;
    for (let entry = reader.next(); entry !== null; entry = reader.next()) {
        const path = cleanPath(entry.name);
        // Bun does not write an entry that the archive cuts short.
        if (path === '' || entry.kind === kOther || reader.error !== null) continue;
        if (!matches(filter, entry.kind === kDir ? path + '/' : path)) continue;
        const target = dest + '/' + path;
        if (entry.kind === kDir) {
            try { fs.mkdirSync(target, { recursive: true, mode: 0o755 }); } catch {}
            count++;
            continue;
        }
        try {
            if (entry.kind === kFile) writeFile(target, buf.subarray(entry.start, entry.end), entry.mode || 0o644);
            else if (entry.link === '' || entry.link[0] === '/' || kParentPart.test(entry.link)) continue;
            else makeLink(target, entry.link);
            count++;
        } catch {}
    }
    return count;
}

async function extractTo(state, dest, filter) {
    const stored = await storedBytes(state);
    try {
        return filter === null ? extractAll(stored, dest) : extractMatching(stored, dest, filter);
    } catch {
        throw new Error('ReadError');
    }
}

async function writeTo(path, state, level) {
    const stored = await storedBytes(state);
    fs.writeFileSync(path, level === 0 ? stored : gzip(stored, level), { mode: 0o644 });
}

/// The file count that Bun prints: it walks the headers, stops at the first block that is not one, and
/// does not step over the data of a directory.
function countFiles(stored) {
    let buf;
    try { buf = tarBytes(stored); } catch { return 0; }
    let count = 0;
    for (let at = 0; at + kBlock <= buf.length;) {
        if (!checksumOk(buf, at)) break;
        const type = buf[at + 156];
        if (type === 0x35 || fieldText(buf, at, 100).endsWith('/')) { at += kBlock; continue; }
        if (type === 0 || type === 0x30 || type === 0x37) count++;
        at += kBlock + padded(octal(buf, at + 124, 12));
    }
    return count;
}

/// A size as Bun prints it for a Blob: '158 bytes', '1.0 KB', '10.24 KB'.
function formatSize(n) {
    if (n === 0) return '0 KB';
    if (n < 512) return n + ' bytes';
    const magnitude = Math.min(Math.floor(Math.floor(Math.log2(n)) / 9), 8);
    const value = n / 1000 ** magnitude;
    return value.toFixed(value % 1 < 0.1 ? 1 : 2) + ' ' + ' KMGTPEZY'[magnitude] + 'B';
}

// A function, not a class: Bun's message for a call without 'new' differs from the class one.
function Archive() {
    if (new.target === undefined) {
        const e = new TypeError("Archive constructor cannot be invoked without 'new'");
        e.code = 'ERR_ILLEGAL_CONSTRUCTOR';
        throw e;
    }
    const level = parseOptions(arguments[1]);
    kState.set(this, makeState(arguments[0], level, 'Expected an object, Blob, TypedArray, or ArrayBuffer'));
}

const methods = {
    blob() {
        const state = stateOf(this);
        return storedBytes(state).then((stored) => new Blob([state.level === 0 ? stored : gzip(stored, state.level)]));
    },
    bytes() {
        const state = stateOf(this);
        return storedBytes(state).then((stored) => {
            if (state.level !== 0) {
                const out = gzip(stored, state.level);
                return Buffer.from(out.buffer, out.byteOffset, out.byteLength);
            }
            // The caller gets its own buffer.
            const out = new Uint8Array(stored.length);
            out.set(stored);
            return Buffer.from(out.buffer);
        });
    },
    extract(path, options) {
        const state = stateOf(this);
        if (typeof path !== 'string') throw argError('Archive.extract requires a path argument');
        let filter = null;
        if (options !== undefined && options !== null) {
            if (typeof options !== 'object' && typeof options !== 'function') throw argError('Archive.extract: second argument must be an options object');
            filter = parseGlob(options.glob, 'extract');
        }
        return extractTo(state, path, filter);
    },
    files() {
        const state = stateOf(this);
        const filter = parseGlob(arguments[0], 'files');
        return storedBytes(state).then((stored) => readFiles(stored, filter));
    },
};

function write(path, data) {
    if (typeof path !== 'string') throw argError('Archive.write: first argument must be a string path');
    const level = parseOptions(arguments[2]);
    const state = kState.get(data);
    if (state !== undefined) return writeTo(path, state, level || state.level);
    return writeTo(path, makeState(data, level, 'Expected an object, Blob, TypedArray, ArrayBuffer, or Archive'), level);
}

// Bun's property order and attributes: methods first, enumerable and not configurable.
const proto = {};
for (const name of Object.keys(methods)) {
    Object.defineProperty(proto, name, { value: methods[name], writable: true, enumerable: true, configurable: false });
}
Object.defineProperty(proto, 'constructor', { value: Archive, writable: true, enumerable: false, configurable: true });
Object.defineProperty(proto, Symbol.toStringTag, { value: 'Archive', configurable: true });
Object.defineProperty(proto, Symbol.for('nodejs.util.inspect.custom'), {
    value() {
        const state = stateOf(this);
        return 'Archive (' + formatSize(state.size) + ') {\n  files: ' + (state.bytes === null ? 0 : countFiles(state.bytes)) + '\n}';
    },
    writable: true,
    configurable: true,
});
Archive.prototype = proto;
Object.defineProperty(Archive, 'write', { value: write, writable: true, enumerable: true, configurable: false });
Object.defineProperty(Archive, 'prototype', { writable: false });

module.exports = { Archive };
