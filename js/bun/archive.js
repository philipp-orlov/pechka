// Bun.Archive as Bun 1.5 makes it: tar, tar.gz and zip archives built in memory from an object of files, and read back
// with files() and extract(). A tar has the byte layout of libarchive's restricted pax writer. js/bun/archive_zip.js has
// the zip format.
'use strict';

const fs = require('node:fs');
const { uvException, codes } = require('internal/errors');
const zip = require('bun/archive_zip');

const kBlock = 512;
// libarchive pads the archive to a multiple of 20 blocks.
const kRecord = 10240;
const kState = new WeakMap();
const kNotPlainAscii = /[^\x01-\x7f]/;
const kHighByte = /[\x80-\xff]/;
const kEncoder = new TextEncoder();
const { kFile, kDir, kSymlink, kOther, kFreeBytes, kMaxRatio } = zip;
const kWindows = process.platform === 'win32', kMac = process.platform === 'darwin';
// A path can have so many names.
const kMaxNames = 256;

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

/// The options of an archive. 'existing': the data is an archive, not an object of files. 'format' is the one to take
/// when the options have none.
function parseOptions(options, existing, format) {
    const out = { format, compress: '', level: 0, password: undefined, encoding: undefined, decode: undefined };
    if (options !== undefined && options !== null) {
        if (typeof options !== 'object' && typeof options !== 'function') throw argError('Archive: options must be an object');
        if (options.format !== undefined && options.format !== null) {
            out.format = options.format;
            if (out.format !== 'tar' && out.format !== 'zip') throw argError('Archive: format option must be "tar" or "zip"');
        }
        parseCompress(options, out);
        parseReadOptions(options, out, existing);
    }
    if (out.format === 'zip' && out.compress !== '' && existing) throw argError('Archive: compress option cannot be set for an existing zip archive');
    if (out.format === 'zip' && out.compress === '') out.compress = 'deflate';
    if (out.level === 0) out.level = out.compress === 'zstd' ? 3 : 6;
    return out;
}

function parseCompress(options, out) {
    const compress = options.compress;
    if (compress === undefined || compress === null || compress === '') {
        // The level of a zip archive counts without 'compress' too.
        if (out.format !== 'zip') return;
    } else if (typeof compress !== 'string') throw argError('Archive: compress option must be a string');
    else if (out.format === 'zip') {
        if (compress !== 'deflate' && compress !== 'store' && compress !== 'zstd') throw argError('Archive: compress option must be "deflate", "store" or "zstd"');
    } else if (compress !== 'gzip') throw argError('Archive: compress option must be "gzip"');
    out.compress = compress || '';
    const level = options.level;
    if (level === undefined || level === null || compress === 'store') return;
    if (typeof level !== 'number') throw argError('Archive: level must be a number');
    const most = compress === 'zstd' ? 22 : 12;
    if (!(level >= 1 && level <= most)) throw argError(`Archive: level must be between 1 and ${most}`);
    out.level = Math.trunc(level);
}

function parseReadOptions(options, out, existing) {
    const { password, encoding } = options;
    if (password === undefined && encoding === undefined) return;
    if (!existing || out.compress !== '' || out.format === 'tar') throw argError('Archive: password and encoding are for an existing zip archive');
    if (password !== undefined) {
        if (typeof password === 'string') out.password = Buffer.from(password);
        else {
            const bytes = viewBytes(password);
            if (bytes === null) throw argError('Archive: password option must be a string, TypedArray, or ArrayBuffer');
            out.password = Buffer.from(bytes);
        }
    }
    if (encoding !== undefined) {
        if (typeof encoding !== 'string') throw argError('Archive: encoding option must be a string');
        out.encoding = encoding;
        out.decode = require('internal/code_pages').decoderOf(encoding);
    }
}

function viewBytes(value) {
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (value instanceof ArrayBuffer || value instanceof SharedArrayBuffer) return new Uint8Array(value);
    return null;
}

// A file on disk (or in S3), which is read each time a method is called.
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

/// A header without name, mode, size, time, type and checksum, and the byte sum of it.
function headerTemplate() {
    const block = Buffer.alloc(kBlock);
    block.write(' \0' + '000000 \0' + '000000 \0', 106, 'latin1');
    block.write(' ' + '        ', 147, 'latin1');
    block.write('ustar\0' + '00', 257, 'latin1');
    block.write('000000 \0' + '000000 \0', 329, 'latin1');
    block[135] = 0x20;
    let sum = 0;
    for (let i = 0; i < kBlock; i++) sum += block[i];
    return { block, sum };
}

function writeHeader(buf, at, template, name, size, type, mode, mtime) {
    buf.set(template.block, at);
    let sum = template.sum + type + putOctal(buf, at + 100, mode, 6) + putOctal(buf, at + 124, size, 11) + putOctal(buf, at + 136, mtime, 11);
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

/// The entries of an object of files, in the order of its keys. Strings and buffers are copied; a Blob stays as it is.
function collectFiles(files) {
    const out = [];
    const now = Date.now();
    for (const key of Object.keys(files)) {
        let value = files[key];
        const kind = key.endsWith('/') ? kDir : kFile;
        let mode;
        if (value !== null && typeof value === 'object' && !(value instanceof Blob) && viewBytes(value) === null && 'data' in value) {
            mode = value.mode;
            if (mode === null) mode = undefined;
            if (mode !== undefined && typeof mode !== 'number') throw argError('Archive: mode must be a number');
            value = value.data;
        }
        let body;
        if (typeof value === 'string') body = kEncoder.encode(value);
        else if (value instanceof Blob) body = value;
        else if ((body = viewBytes(value)) !== null) body = body.slice();
        else {
            // A template throws for a symbol, as Bun does.
            body = kEncoder.encode(`${value}`);
        }
        if (kind === kDir && !(body instanceof Blob && isFileBlob(body))) checkDirectory(key, body);
        out.push({ name: key, kind, body, mode, mtime: now });
    }
    return out;
}

function checkDirectory(name, body) {
    if ((body instanceof Uint8Array ? body.length : body.size) > 0) throw codes.ERR_INVALID_ARG_VALUE('files', name, 'must not give contents to a directory');
}

/// An entry with its bytes, its mode and its time. A file on disk is read now.
async function loadFile(file, format) {
    const { body, name, kind } = file;
    let { mode, mtime } = file;
    let data = body;
    if (body instanceof Blob) {
        data = new Uint8Array(await body.arrayBuffer());
        if (isFileBlob(body)) {
            if (kind === kDir) checkDirectory(name, data);
            // (A file that was opened by its number has no name.)
            if (body.name !== undefined) {
                const st = await body.stat();
                if (mode === undefined) mode = st.mode;
                mtime = st.mtimeMs ?? Number(st.lastModified);
            }
        } else if (format === 'zip' && body instanceof File) mtime = body.lastModified;
    }
    if (mode === undefined) mode = kind === kDir && format === 'zip' ? 0o755 : 0o644;
    return { name, kind, data, mode: mode & 0o777, mtime };
}

/// How an entry stands in a tar: its name and the name in its header as byte strings (one char for each UTF-8 byte), and
/// the pax records that go before it. Null for an entry without a name.
function tarName(key) {
    let name = key;
    let highBytes = false;
    if (kNotPlainAscii.test(key)) {
        name = Buffer.from(key, 'utf8').toString('latin1');
        const nul = name.indexOf('\0');
        if (nul >= 0) name = name.slice(0, nul);
        highBytes = kHighByte.test(name);
    }
    if (name === '') return null;
    if (!highBytes && (name.length <= 100 || splitPoint(name) >= 0)) return { name, header: name, pax: '' };
    return { name, header: ustarEntryName(name, name.length, null), pax: (highBytes ? '21 hdrcharset=BINARY\n' : '') + paxRecord('path', name) };
}

/// The size of a tar of entries. 'sizeOf' gives the size of the contents of one.
function tarSize(files, sizeOf) {
    let total = 2 * kBlock;
    for (const file of files) {
        const names = tarName(file.name);
        if (names !== null) total += kBlock + padded(sizeOf(file)) + (names.pax === '' ? 0 : kBlock + padded(names.pax.length));
    }
    return Math.ceil(total / kRecord) * kRecord;
}

/// The bytes of a tar of the files, which hold their data.
function packTar(files) {
    const buf = Buffer.alloc(tarSize(files, (file) => file.data.length));
    const template = headerTemplate();
    let at = 0;
    for (const file of files) {
        const names = tarName(file.name);
        if (names === null) continue;
        const mtime = Math.max(0, Math.floor(file.mtime / 1000));
        const { name, header, pax } = names;
        if (pax !== '') {
            writeHeader(buf, at, template, paxEntryName(name), pax.length, 0x78, 0o644, mtime);
            put(buf, at + kBlock, pax);
            at += kBlock + padded(pax.length);
        }
        writeHeader(buf, at, template, header, file.data.length, file.kind === kDir ? 0x35 : 0x30, file.mode, mtime);
        buf.set(file.data, at + kBlock);
        at += kBlock + padded(file.data.length);
    }
    return buf;
}

function isExisting(data) { return viewBytes(data) !== null || data instanceof Blob; }

/// The state of an archive: its options, and either the entries of a new archive ('files') or existing data ('source',
/// bytes or a Blob).
function makeState(data, options, expected) {
    if (data === null || (typeof data !== 'object' && typeof data !== 'function')) throw argError(expected);
    const state = { files: null, source: null, ...options };
    if (data instanceof Blob) state.source = data;
    else if (viewBytes(data) !== null) state.source = Buffer.from(viewBytes(data));
    else {
        state.files = collectFiles(data);
        if (state.format === 'zip') state.files = zip.nameEntries(state.files);
        else state.format = 'tar';
    }
    return state;
}

/// Whether existing data is a zip archive. Without 'format' the data tells.
function isZipData(state, buf) {
    if (state.format !== undefined) return state.format === 'zip';
    const tar = buf.length >= 2 && ((buf[0] === 0x1f && buf[1] === 0x8b) || (buf.length >= kBlock && checksumOk(buf, 0)));
    return !tar && zip.isZip(buf);
}

/// The bytes of the archive. A tarball is not gzipped yet, unless it was given so.
async function storedBytes(state) {
    if (state.files !== null) {
        const files = await Promise.all(state.files.map((file) => loadFile(file, state.format)));
        return state.format === 'zip' ? zip.packZip(files, state.compress, state.level) : packTar(files);
    }
    return state.source instanceof Blob ? Buffer.from(await state.source.arrayBuffer()) : state.source;
}

/// The archive as bytes(), blob() and write() give it.
async function finalBytes(state) {
    const stored = await storedBytes(state);
    // Data that must be in one format is checked.
    if (state.files === null && state.format !== undefined) openArchive(state, stored);
    return state.compress === 'gzip' ? gzip(stored, state.level) : stored;
}

function gzip(bytes, level) {
    // The runtime's gzip stops at level 9. Bun's levels 10 to 12 give the same header.
    return Bun.gzipSync(bytes, { level: Math.min(level, 9) });
}

/// The tar bytes of stored bytes: gunzips them while they start with the gzip magic. The layers inside the first one
/// cannot go past a limit.
function tarBytes(stored) {
    let left = Math.max(kFreeBytes, stored.length * kMaxRatio);
    let bytes = stored;
    for (let layer = 0; bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b; layer++) {
        bytes = gunzip(bytes, layer === 0 ? undefined : Math.max(left, 1));
        if (layer > 0) left -= bytes.length;
    }
    return bytes;
}

function gunzip(stored, maxOutputLength) {
    let out;
    try {
        out = Bun.gunzipSync(stored, maxOutputLength === undefined ? undefined : { maxOutputLength });
    } catch (e) {
        if (e.code === 'ERR_BUFFER_TOO_LARGE') throw new Error('The archive decompresses to more than 1,032 times its size');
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
            return {
                name, path: zip.pathParts(name).join('/'), kind, mode: octal(buf, at + 100, 8) & 0o777, mtime: mtime * 1000, link,
                data: buf.subarray(start, end), cut: end - start < size,
            };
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
        if (pattern[0] === '!') {
            const text = pattern.slice(1).replace(/^(\.\/)+/, '');
            // Where the file system takes 'a' and 'A' for one name, both are excluded.
            const anyCase = (kMac || kWindows) && !text.includes('[');
            exclude.push({ glob: new Bun.Glob(anyCase ? text.toLowerCase() : text), anyCase });
        } else include.push(new Bun.Glob(pattern.replace(/^(\.\/)+/, '')));
    }
    return include.length + exclude.length === 0 ? null : { include, exclude };
}

/// Whether a pattern excludes a path. A pattern matches a directory with a '/' at its end too.
function excludes(filter, path, dir) {
    return filter.exclude.some(({ glob, anyCase }) => {
        const name = anyCase ? path.toLowerCase() : path;
        return glob.match(name) || (dir && glob.match(name + '/'));
    });
}

function matchesPath(filter, path, kind) {
    // An excluded directory is excluded as a symlink too.
    if (excludes(filter, path, kind !== kFile)) return false;
    return filter.include.length === 0 || filter.include.some((glob) => glob.match(path) || (kind === kDir && glob.match(path + '/')));
}

function matches(filter, entry) {
    return filter === null || matchesPath(filter, entry.path, entry.kind) || (entry.otherPath !== undefined && matchesPath(filter, entry.otherPath, entry.kind));
}

/// The reader of the archive: a ZipReader or a TarReader.
function openArchive(state, stored) {
    if (isZipData(state, stored)) return new zip.ZipReader(stored, state);
    if (state.password !== undefined || state.encoding !== undefined) {
        throw codes.ERR_INVALID_ARG_VALUE('options', { password: state.password && '...', encoding: state.encoding }, 'has password or encoding, which a tarball does not take');
    }
    return new TarReader(tarBytes(stored));
}

/// The entries of an archive in order. Of a zip archive those that the filter selects are checked before the first.
function* entriesOf(reader, select) {
    if (reader instanceof TarReader) {
        for (let entry = reader.next(); entry !== null; entry = reader.next()) yield entry;
        return;
    }
    reader.check(reader.entries.filter(select));
    for (const entry of reader.entries) if (!entry.dropped) yield entry;
}

async function readFiles(state, filter) {
    const reader = openArchive(state, await storedBytes(state));
    const out = new Map();
    const select = (entry) => entry.kind !== kOther && matches(filter, entry);
    for (const entry of entriesOf(reader, select)) {
        if (entry.kind !== kFile || !select(entry)) continue;
        if (reader instanceof TarReader) out.set(entry.name, new File([entry.data], entry.name, { lastModified: entry.mtime }));
        // (Only the first entry of a zip archive may have no name.)
        else if (entry.path !== '' || entry.name === '') out.set(entry.path, new File([reader.read(entry)], entry.path, { lastModified: entry.mtime }));
    }
    return out;
}

// ---- extract() ----

/// A name as it can stand on this system's disk.
function diskName(part) {
    if (kMac) return /^\.\.namedfork$/i.test(part) ? '_' + part.slice(1) : part;
    if (!kWindows) return part;
    const name = part.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, (end) => '_'.repeat(end.length)).replace(/~(?=\d)/g, '_');
    return /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?=\.|$)/i.test(name) ? '_' + name : name;
}

function parentOf(path) { return path.slice(0, Math.max(0, path.lastIndexOf('/'))); }
function join(dir, name) { return dir === '' ? name : dir + '/' + name; }

/// Whether the target of a symlink in a directory that is 'depth' deep stays inside: '..' parts only at the start, and
/// not above the target directory. (Behind a name that is a symlink itself, '..' could be anywhere.)
function linkStaysInside(target, depth) {
    if (target === '' || target[0] === '/') return false;
    const parts = target.split('/').filter((part) => part !== '' && part !== '.');
    const up = parts.findIndex((part) => part !== '..');
    return parts.length <= kMaxNames && (up < 0 ? parts.length : up) <= depth && (up < 0 || !parts.includes('..', up));
}

/// Writes entries below a directory. Nothing goes through a symlink that is absolute or leads out of it. Places are
/// relative to that directory, and 'real' ones have no symlink in them.
class Extractor {
    constructor(dest, filter, times, limit) {
        this.dest = dest;
        this.filter = filter;
        this.times = times;
        // The most directories that a tarball may make.
        this.limit = limit;
        this.umask = process.umask();
        this.places = new Map([['', '']]);
        this.made = new Set();
        this.modes = new Map();
        this.written = new Set();
        this.count = 0;
        fs.mkdirSync(dest, { recursive: true });
    }

    /// The real place of a directory. Makes what is not there.
    directory(path, hops = 0) {
        let real = this.places.get(path);
        if (real !== undefined) return real;
        const parent = this.directory(parentOf(path), hops);
        real = join(parent, path.slice(path.lastIndexOf('/') + 1));
        const st = fs.lstatSync(this.dest + '/' + real, { throwIfNoEntry: false });
        if (st === undefined) {
            fs.mkdirSync(this.dest + '/' + real, { mode: this.modes.get(path) ?? 0o777 });
            this.made.add(real);
            if (this.made.size * 4096 > this.limit) throw new Error('The directories of the archive are too many for its size');
        } else if (st.isSymbolicLink() && !kWindows) real = this.follow(parent, fs.readlinkSync(this.dest + '/' + real), hops + 1);
        else if (!st.isDirectory() && !st.isSymbolicLink()) throw systemError('ENOTDIR', 'open', path);
        this.places.set(path, real);
        return real;
    }

    follow(dir, target, hops) {
        if (hops > 40) throw systemError('ELOOP', 'open', target);
        if (target[0] === '/') throw systemError('EXDEV', 'open', target);
        for (const part of target.split('/')) {
            if (part === '' || part === '.') continue;
            if (part === '..') {
                if (dir === '') throw systemError('EXDEV', 'open', target);
                dir = parentOf(dir);
            } else dir = this.directory(join(dir, part), hops);
        }
        return dir;
    }

    /// A new directory gets the mode of its entry, also when the glob does not select that entry. The owner can always
    /// use it, and who can read it can enter it.
    setMode(path, mode) {
        mode |= 0o700 | (mode & 0o444) >> 2;
        this.modes.set(path, mode);
        const real = this.places.get(path);
        if (this.made.has(real)) fs.chmodSync(this.dest + '/' + real, mode & ~this.umask | 0o700);
    }

    setTime(real, mtime) {
        if (!this.times) return;
        // (Some file systems cannot.)
        try { fs.lutimesSync(this.dest + '/' + real, new Date(), new Date(mtime)); } catch {}
    }

    /// Whether an existing symlink led to a place that the glob excludes.
    isExcluded(path, real) { return real !== path && this.filter !== null && excludes(this.filter, real, true); }

    writeFile(path, data, mode, mtime) {
        const real = join(this.directory(parentOf(path)), path.slice(path.lastIndexOf('/') + 1));
        if (this.isExcluded(path, real)) return;
        const target = this.dest + '/' + real;
        let fd;
        try {
            fd = fs.openSync(target, 'wx', mode);
        } catch (e) {
            if (e.code !== 'EEXIST') throw e;
            if (isDirectory(target)) throw systemError('EISDIR', 'open', path);
            // A new file: the old one can have other links, or be a symlink.
            fs.unlinkSync(target);
            fd = fs.openSync(target, 'wx', mode);
        }
        try {
            for (let at = 0; at < data.length;) at += fs.writeSync(fd, data, at);
            if (this.times) try { fs.futimesSync(fd, new Date(), new Date(mtime)); } catch {}
        } catch (e) {
            fs.unlinkSync(target);
            throw e;
        } finally {
            fs.closeSync(fd);
        }
        this.written.add(caseKey(real));
        this.count++;
    }

    /// Symlinks come after the files, so that no entry goes through one of the archive's.
    writeLink(path, target, mtime) {
        let parent;
        try {
            parent = this.directory(parentOf(path));
        } catch (e) {
            // It has no place.
            if (e.code === 'ENOTDIR' || e.code === 'ELOOP') return;
            throw e;
        }
        const real = join(parent, path.slice(path.lastIndexOf('/') + 1));
        target = target.split('/').map(diskName).join('/');
        if (!linkStaysInside(target, parent === '' ? 0 : parent.split('/').length) || this.isExcluded(path, real)) return;
        if (this.filter !== null && !matchesPath(this.filter, zip.pathParts(join(parentOf(path), target)).join('/'), kDir)) return;
        const place = this.dest + '/' + real;
        const old = fs.lstatSync(place, { throwIfNoEntry: false });
        if (old !== undefined) {
            if (old.isDirectory() || this.written.has(caseKey(real)) || (old.isSymbolicLink() && real !== path)) return;
            fs.unlinkSync(place);
        }
        try {
            fs.symlinkSync(target, place);
        } catch (e) {
            // The file system has no symlinks.
            if (e.code === 'EPERM' || e.code === 'ENOTSUP' || e.code === 'EOPNOTSUPP' || e.code === 'ENOSYS') return;
            throw e;
        }
        this.setTime(real, mtime);
        this.count++;
    }
}

function caseKey(path) { return kMac || kWindows ? path.toLowerCase() : path; }

function isDirectory(path) {
    try { return fs.statSync(path).isDirectory(); } catch { return false; }
}

function systemError(code, syscall, path) { return uvException(-require('node/os').constants.errno[code], syscall, path); }

/// Extracts an archive and returns how many files, directories and symlinks it made.
function extractAll(reader, dest, filter, times, limit) {
    const select = (entry) => entry.kind !== kOther && matches(filter, entry);
    let out = null;
    const links = [], directories = [];
    for (const entry of entriesOf(reader, select)) {
        out ??= new Extractor(dest, filter, times, limit);
        const { kind, mtime } = entry;
        const path = entry.path.split('/').map(diskName).join('/');
        if (path === '') {
            if (entry.name === '' && entry.size > 0) throw zip.invalid('an entry has contents and no name');
            continue;
        }
        const selected = select(entry);
        if (!selected && kind !== kDir) continue;
        // The error names the entry.
        const attempt = (work) => {
            try { work(); } catch (e) { throw e.syscall === undefined ? e : uvException(e.errno, e.syscall, path); }
        };
        attempt(() => {
            if (path.split('/').length > kMaxNames) throw systemError('ENAMETOOLONG', 'open', path);
            if (kind === kDir) {
                out.setMode(path, entry.mode);
                if (!selected) return;
                const real = out.directory(path);
                if (out.isExcluded(path, real)) return;
                directories.push(real, mtime);
                out.count++;
            } else if (kind === kSymlink) {
                if (kWindows) return;
                const link = entry.data === undefined ? reader.readLink(entry) : entry.link;
                links.push(() => attempt(() => out.writeLink(path, link, mtime)));
            } else if (entry.data === undefined) out.writeFile(path, reader.read(entry), entry.mode, mtime);
            // (A file that a tarball cuts short is not written. A file without permissions could not be used.)
            else if (!entry.cut) out.writeFile(path, entry.data, entry.mode || 0o600, mtime);
        });
    }
    out ??= new Extractor(dest, filter, times, limit);
    for (const link of links) link();
    // Last, since each new name in a directory changes its time.
    for (let i = 0; i < directories.length; i += 2) out.setTime(directories[i], directories[i + 1]);
    return out.count;
}

async function extractTo(state, dest, filter, times) {
    const stored = await storedBytes(state);
    try {
        const reader = openArchive(state, stored);
        const limit = reader instanceof TarReader ? Math.max(kFreeBytes, stored.length * kMaxRatio) : Infinity;
        return extractAll(reader, dest, filter, times, limit);
    } catch (e) {
        // A damaged tarball.
        throw e.code === undefined ? new Error('ReadError') : e;
    }
}

async function writeTo(path, state) {
    // (The archive is complete before its file is opened.)
    fs.writeFileSync(path, await finalBytes(state), { mode: 0o644 });
}

/// The file count that Bun prints: it walks the headers, stops at the first block that is not one, and
/// does not step over the data of a directory.
function countFiles(state) {
    let buf;
    try {
        if (isZipData(state, state.source)) return openArchive(state, state.source).entries.filter((entry) => entry.kind === kFile).length;
        buf = tarBytes(state.source);
    } catch { return 0; }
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
    const options = parseOptions(arguments[1], isExisting(arguments[0]));
    kState.set(this, makeState(arguments[0], options, 'Expected an object, Blob, TypedArray, or ArrayBuffer'));
}

const methods = {
    blob() {
        return finalBytes(stateOf(this)).then((bytes) => new Blob([bytes]));
    },
    bytes() {
        const state = stateOf(this);
        // The caller gets its own buffer.
        return finalBytes(state).then((bytes) => {
            const own = bytes === state.source ? new Uint8Array(bytes) : bytes;
            return Buffer.from(own.buffer, own.byteOffset, own.length);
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
        return extractTo(state, path, filter, options?.mtime !== false);
    },
    files() {
        const state = stateOf(this);
        const filter = parseGlob(arguments[0], 'files');
        return readFiles(state, filter);
    },
};

function write(path, data) {
    if (typeof path !== 'string') throw argError('Archive.write: first argument must be a string path');
    const options = arguments[2];
    if (options?.password !== undefined || options?.encoding !== undefined) throw argError('Archive.write: password and encoding are options of new Archive()');
    const state = kState.get(data);
    if (state !== undefined) {
        // The archive keeps its format, and its compression when the options have none.
        const { format, compress, level } = parseOptions(options, state.files === null, state.format);
        if (state.format !== undefined && format !== state.format) throw codes.ERR_INVALID_ARG_VALUE('options.format', format, 'must be the format of the archive');
        return writeTo(path, { ...state, format, ...options?.compress ? { compress, level } : undefined });
    }
    const existing = isExisting(data);
    const format = !existing && /\.zip$/i.test(path) && options?.compress !== 'gzip' ? 'zip' : undefined;
    return writeTo(path, makeState(data, parseOptions(options, existing, format), 'Expected an object, Blob, TypedArray, ArrayBuffer, or Archive'));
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
        const { files, source } = state;
        const sizeOf = (file) => file.body instanceof Blob ? file.body.size : file.body.length;
        // (The size of a new zip archive is known when it is made: this is the size of its files.)
        const size = files === null ? source.size ?? source.length : state.format === 'zip' ? files.reduce((sum, file) => sum + sizeOf(file), 0) : tarSize(files, sizeOf);
        const count = files !== null ? files.filter((file) => file.kind === kFile && file.name !== '').length : source instanceof Blob ? 0 : countFiles(state);
        return 'Archive (' + formatSize(size) + ') {\n  files: ' + count + '\n}';
    },
    writable: true,
    configurable: true,
});
Archive.prototype = proto;
Object.defineProperty(Archive, 'write', { value: write, writable: true, enumerable: true, configurable: false });
Object.defineProperty(Archive, 'prototype', { writable: false });

module.exports = { Archive, packTar };
