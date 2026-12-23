// The zip archives of Bun.Archive as Bun 1.5 makes and reads them. Written: store, Deflate and Zstandard. Read: these and
// Deflate64, Zip64 records, data in front of the archive or behind it, ZipCrypto and the AES of WinZip.
'use strict';

const { makeError, codes } = require('internal/errors');
const { crc32, deflate, inflate } = native.zip;

const kFile = 0, kDir = 1, kSymlink = 2, kOther = 3;
const kLocalHeader = 0x04034b50, kCentralHeader = 0x02014b50, kEnd = 0x06054b50, kEnd64 = 0x06064b50, kLocator64 = 0x07064b50;
const kEndSize = 22, kLocatorSize = 20, kEnd64Size = 56;
const kStore = 0, kDeflate = 8, kDeflate64 = 9, kZstd = 93, kAes = 99;
const kNoBytes = Buffer.alloc(0);
const kHighByte = /[\x80-\xff]/;
// What may always be read, and how many times the size of the archive: Deflate never goes past that ratio.
const kFreeBytes = 64 << 20, kMaxRatio = 1032;

function zipError(code, message) { return makeError(Error, 'ERR_ZIP_' + code, message); }
function invalid(message) { return zipError('INVALID_ARCHIVE', 'Invalid zip archive: ' + message); }

// ---- Writing ----

/// The parts of a path without the empty ones and '.'. A '..' takes away the part before it.
function pathParts(path) {
    const out = [];
    for (const part of path.split(/[\\/]/)) {
        if (part === '..') out.pop();
        else if (part !== '' && part !== '.') out.push(part);
    }
    return out;
}

/// Gives each file the path it has in a zip archive. Throws when two paths are the same.
function nameEntries(files) {
    const seen = new Map();
    const claim = (path, kind) => {
        const before = seen.get(path);
        if (before === undefined) seen.set(path, kind);
        else if (kind === kFile || before !== kDir) throw codes.ERR_INVALID_ARG_VALUE('files', path, 'must not hold two entries for one path');
    };
    const out = [];
    for (const file of files) {
        const name = file.name.replace(/^[\\/]*([A-Za-z]):/, process.platform === 'win32' ? '' : '$1_');
        const path = pathParts(name).join('/');
        if (path === '' && file.kind === kDir) continue;
        if (path === '' || path.includes('\0')) throw codes.ERR_INVALID_ARG_VALUE('files', file.name, 'must hold a name for each entry');
        for (let at = path.indexOf('/'); at > 0; at = path.indexOf('/', at + 1)) claim(path.slice(0, at), kDir);
        if (file.kind === kDir) claim(path, kDir);
        else claim(path, kFile);
        file.name = file.kind === kDir ? path + '/' : path;
        if (Buffer.byteLength(file.name) > 0xffff) throw zipError('ENTRY_TOO_LARGE', 'A path in a zip archive cannot be longer than 65535 bytes');
        out.push(file);
    }
    return out;
}

/// The bytes of a zip archive of the files, which hold their data. (An array cannot reach 4 GiB, so only the number of
/// entries can need Zip64.)
function packZip(files, compress, level) {
    const parts = [], central = [];
    let at = 0;
    for (const file of files) {
        const { data } = file;
        const name = Buffer.from(file.name);
        // EPUB and OpenDocument want this one first, stored, and with no extra field.
        const plain = at === 0 && file.name === 'mimetype';
        let method = kStore, body = data;
        if (data.length > 0 && compress !== 'store' && !plain) {
            // (The runtime's deflate stops at level 9.)
            const packed = compress === 'zstd' ? deflate(4, data, level) : deflate(2, data, Math.min(level, 9), 15, 8, 0);
            if (packed.length < data.length || data.length > 1 << 20) {
                body = packed;
                method = compress === 'zstd' ? kZstd : kDeflate;
            }
        }
        const date = new Date(file.mtime);
        const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
        const seconds = Math.floor(file.mtime / 1000);
        // The time in UTC too, where it fits in 32 bits.
        const extra = plain || seconds !== (seconds | 0) ? kNoBytes : Buffer.from([0x55, 0x54, 5, 0, 1, 0, 0, 0, 0]);
        if (extra.length > 0) extra.writeInt32LE(seconds, 5);
        const header = Buffer.alloc(26);
        header.writeUInt16LE(method === kZstd ? 63 : 20, 0);
        header.writeUInt16LE(kHighByte.test(name.latin1Slice()) ? 0x800 : 0, 2);
        header.writeUInt16LE(method, 4);
        header.writeUInt16LE(date.getHours() << 11 | date.getMinutes() << 5 | date.getSeconds() >> 1, 6);
        header.writeUInt16LE((year - 1980) << 9 | (date.getMonth() + 1) << 5 | date.getDate(), 8);
        header.writeUInt32LE(crc32(data), 10);
        header.writeUInt32LE(body.length, 14);
        header.writeUInt32LE(data.length, 18);
        header.writeUInt16LE(name.length, 22);
        header.writeUInt16LE(extra.length, 24);
        // The size of the comment, the disk, the attributes and the place of the entry.
        const tail = Buffer.alloc(14);
        tail.writeUInt32LE(((file.kind === kDir ? 0o040000 : 0o100000) | file.mode) * 0x10000 + (file.kind === kDir ? 0x10 : 0), 6);
        tail.writeUInt32LE(at, 10);
        parts.push(Buffer.from([0x50, 0x4b, 3, 4]), header, name, extra, body);
        // (Made by Unix, by version 6.3.)
        central.push(Buffer.from([0x50, 0x4b, 1, 2, 63, 3]), header, tail, name, extra);
        at += 30 + name.length + extra.length + body.length;
    }
    let size = 0;
    for (const part of central) size += part.length;
    const count = files.length;
    if (count >= 0xffff) {
        const end64 = Buffer.alloc(kEnd64Size + kLocatorSize);
        end64.writeUInt32LE(kEnd64, 0);
        end64.writeUInt32LE(kEnd64Size - 12, 4);
        end64.writeUInt16LE(3 << 8 | 63, 12);
        end64.writeUInt16LE(45, 14);
        end64.writeUInt32LE(count, 24);
        end64.writeUInt32LE(count, 32);
        end64.writeUInt32LE(size, 40);
        end64.writeUInt32LE(at, 48);
        end64.writeUInt32LE(kLocator64, 56);
        end64.writeUInt32LE(at + size, 64);
        end64.writeUInt32LE(1, 72);
        central.push(end64);
    }
    const end = Buffer.alloc(kEndSize);
    end.writeUInt32LE(kEnd, 0);
    end.writeUInt16LE(Math.min(count, 0xffff), 8);
    end.writeUInt16LE(Math.min(count, 0xffff), 10);
    end.writeUInt32LE(size, 12);
    end.writeUInt32LE(at, 16);
    return Buffer.concat([...parts, ...central, end]);
}

// ---- The index ----

/// The index that the end record at 'at' names, or null when it names none.
function indexAt(buf, at) {
    let count = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 12), offset = buf.readUInt32LE(at + 16);
    let end = at, zip64 = false;
    let split = [buf.readUInt16LE(at + 4), buf.readUInt16LE(at + 6)].some((disk) => disk !== 0 && disk !== 0xffff);
    const locator = at - kLocatorSize;
    if (locator >= kEnd64Size && buf.readUInt32LE(locator) === kLocator64) {
        end = Number(buf.readBigUInt64LE(locator + 8));
        // With data in front of the archive the record is not where the locator says, but right before it.
        if (end > locator - kEnd64Size || buf.readUInt32LE(end) !== kEnd64) end = locator - kEnd64Size;
        if (buf.readUInt32LE(end) !== kEnd64) return null;
        const wide = [32, 40, 48].map((field) => Number(buf.readBigUInt64LE(end + field)));
        if ((count !== 0xffff && count !== wide[0]) || (size !== 0xffffffff && size !== wide[1]) || (offset !== 0xffffffff && offset !== wide[2])) return null;
        [count, size, offset] = wide;
        zip64 = true;
        split ||= buf.readUInt32LE(locator + 16) > 1;
    }
    const start = end - size;
    if (split) return { split, base: 0 };
    if (start < offset || (size === 0 ? count !== 0 : size < 46 || buf.readUInt32LE(start) !== kCentralHeader)) return null;
    return { split, start, end, base: start - offset, count, zip64 };
}

/// Finds the index of an archive. 'strict': there may not be other data both in front of the archive and behind it.
function findIndex(buf, strict) {
    let found = null, foundAt = 0;
    for (let at = buf.length - kEndSize; at >= 0; at--) {
        at = buf.lastIndexOf('PK\x05\x06', at, 'latin1');
        if (at < 0) break;
        // An end record in the comment of another one: tools do not agree on which one counts.
        if (found !== null && at < foundAt - kEndSize - 0xffff) break;
        const end = at + kEndSize + buf.readUInt16LE(at + 20);
        if (end > buf.length || (found !== null && end <= foundAt)) continue;
        const index = indexAt(buf, at);
        if (index === null) continue;
        if (found !== null) throw invalid('it has two indexes');
        if (strict && index.base > 0 && end !== buf.length) continue;
        found = index;
        foundAt = at;
    }
    return found;
}

/// Whether the data is a zip archive: it starts as one, or it ends as one.
function isZip(buf) {
    if (buf.length < kEndSize) return false;
    const start = buf.readUInt32LE(0);
    if (start === kLocalHeader || start === kEnd) return true;
    const index = findIndex(buf, true);
    return index !== null && (index.split || index.end > index.start);
}

/// The extra fields of a header, by number.
function extraFields(buf, at, end) {
    const out = new Map();
    while (at + 4 <= end) {
        const size = buf.readUInt16LE(at + 2);
        if (at + 4 + size > end) break;
        out.set(buf.readUInt16LE(at), buf.subarray(at + 4, at + 4 + size));
        at += 4 + size;
    }
    return out;
}

/// A size or a place in the archive: a field that is full has its value in the Zip64 extra field.
function wideFields(extra, values) {
    const wide = extra.get(1);
    let at = 0;
    return values.map((value) => {
        if (value !== 0xffffffff || wide === undefined || at + 8 > wide.length) return value;
        at += 8;
        return Number(wide.readBigUInt64LE(at - 8));
    });
}

/// The modification time in milliseconds. The time of MS-DOS is in the local time zone.
function timeOf(extra, time, date) {
    const ntfs = extra.get(0x000a);
    if (ntfs !== undefined && ntfs.length >= 32 && ntfs.readUInt16LE(4) === 1) return Number(ntfs.readBigInt64LE(8) / 10000n) - 11644473600000;
    const utc = extra.get(0x5455);
    if (utc !== undefined && utc.length >= 5 && (utc[0] & 1) !== 0) return utc.readInt32LE(1) * 1000;
    const old = extra.get(0x5855);
    if (old !== undefined && old.length >= 8) return old.readInt32LE(4) * 1000;
    return new Date(1980 + (date >> 9), (date >> 5 & 15) - 1, date & 31, time >> 11, time >> 5 & 63, (time & 31) * 2).getTime();
}

/// Text that the archive does not mark as UTF-8: each name is UTF-8 when it is valid, and CP437 otherwise.
function guessText(bytes) {
    const { isUnicode, cp437 } = require('internal/code_pages');
    const raw = bytes.latin1Slice();
    if (!kHighByte.test(raw)) return raw;
    const slash = raw.includes('/');
    return raw.split(slash ? '/' : '\\').map((part) => {
        const name = Buffer.from(part, 'latin1');
        if (isUnicode(name)) return name.toString();
        // In Shift JIS, Big5 and GBK the byte of '\' can be the second half of a character.
        return slash ? cp437(name).replaceAll('\\', '＼') : cp437(name);
    }).join('/');
}

/// Whether two names can be one name in two encodings.
function looksLike(a, b) {
    if (a === b) return true;
    const ours = a.split(/[\\/]/), theirs = b.split(/[\\/]/);
    const wide = /[^\x00-\x7f]/;
    return ours.length === theirs.length && ours.every((part, i) => part === theirs[i] || (wide.test(part) && wide.test(theirs[i])));
}

/// A zip archive in memory. 'options' are 'password' (bytes or undefined) and 'decode' (of names, or undefined).
class ZipReader {
    constructor(buf, options) {
        this.buf = buf;
        this.options = options;
        const start = buf.length < 4 ? 0 : buf.readUInt32LE(0);
        const index = findIndex(buf, options.format !== 'zip');
        if (index === null) throw invalid('it has no index');
        if (index.split) throw zipError('UNSUPPORTED_FEATURE', 'The zip archive is split into several files');
        // (The end that was found can be of an archive inside this one, which is then cut short.)
        if (start === kLocalHeader && index.base > 0 && options.format !== 'zip') throw invalid('it is truncated');
        this.entries = [];
        let at = index.start;
        while (at < index.end) at = this.readHeader(at, index);
        const count = this.entries.length;
        if ((index.zip64 ? count : count & 0xffff) !== index.count) throw invalid('its index has another number of entries');
        // An entry ends where the next one starts, or where the index does.
        let limit = index.start;
        for (const entry of this.entries.slice().sort((a, b) => b.at - a.at)) {
            entry.limit = limit;
            limit = Math.min(limit, entry.at);
        }
    }

    readHeader(at, index) {
        const { buf } = this;
        if (at + 46 > index.end || buf.readUInt32LE(at) !== kCentralHeader) throw invalid('its index is damaged');
        const nameAt = at + 46, extraAt = nameAt + buf.readUInt16LE(at + 28);
        const commentAt = extraAt + buf.readUInt16LE(at + 30), end = commentAt + buf.readUInt16LE(at + 32);
        if (end > index.end) throw invalid('its index is damaged');
        const extra = extraFields(buf, extraAt, commentAt);
        const flags = buf.readUInt16LE(at + 8), host = buf[at + 5], attributes = buf.readUInt32LE(at + 38);
        const [size, packedSize, place] = wideFields(extra, [buf.readUInt32LE(at + 24), buf.readUInt32LE(at + 20), buf.readUInt32LE(at + 42)]);
        const time = buf.readUInt16LE(at + 12);
        const raw = buf.subarray(nameAt, extraAt);
        const name = this.nameOf(raw, flags, extra);
        // Unix and macOS write the mode of the file.
        const mode = host === 3 || host === 19 ? attributes >>> 16 : 0;
        const type = mode & 0o170000;
        let kind = kFile;
        if (/[\\/]$/.test(name) || type === 0o040000 || (type === 0 && (attributes & 0x10) !== 0 && size === 0)) kind = kDir;
        else if (type === 0o120000) kind = kSymlink;
        // (zip marks what it read from its standard input as a named pipe.)
        else if (type !== 0 && type !== 0o100000 && !(type === 0o010000 && size > 0)) kind = kOther;
        // A tool can take 'a/../b' for 'b', or for 'a/b'.
        const parts = pathParts(name), other = pathParts(name.replace(/(^|[\\/])\.\.(?=[\\/]|$)/g, '$1.'));
        this.entries.push({
            name, raw, kind, flags, time, size, packedSize, link: '',
            path: parts.join('/'), otherPath: other.join('/'), depth: other.length,
            mode: mode !== 0 ? mode & 0o777 : kind === kDir ? 0o777 : (attributes & 1) !== 0 ? 0o444 : 0o666,
            mtime: timeOf(extra, time, buf.readUInt16LE(at + 14)),
            method: buf.readUInt16LE(at + 10), crc: buf.readUInt32LE(at + 16), at: index.base + place, aes: extra.get(0x9901),
        });
        return end;
    }

    nameOf(raw, flags, extra) {
        const { isUnicode } = require('internal/code_pages');
        if ((flags & 0x800) !== 0 && isUnicode(raw)) return raw.toString();
        const unicode = extra.get(0x7075);
        if (unicode !== undefined && unicode.length > 5 && unicode[0] === 1 && unicode.readUInt32LE(1) === crc32(raw)) {
            const name = unicode.toString('utf8', 5);
            if (!looksLike(name, guessText(raw))) throw invalid('an entry has two names');
            return name;
        }
        if (this.options.decode === undefined) return guessText(raw);
        const name = this.options.decode(raw);
        if (name === null) throw makeError(TypeError, 'ERR_ENCODING_INVALID_ENCODED_DATA', `A path in the zip archive is not valid in the encoding ${this.options.encoding}`);
        return name;
    }

    /// Checks the headers of the entries, before any of them is read.
    check(selected) {
        const paths = new Map();
        let total = 0, encrypted = null;
        for (const entry of selected) {
            const { name, path, kind } = entry;
            if (name.includes('\0') || (name === '' && entry !== this.entries[0])) throw invalid('an entry has no name, or a null byte in its name');
            if (path !== entry.otherPath) throw invalid(`the path of an entry has '..' behind a name: ${name}`);
            if (entry.size > 0 && (kind === kDir || (path === '' && name !== ''))) throw invalid(`a directory has contents: ${name}`);
            const before = paths.get(path);
            const same = path === '' || before === undefined || (before.kind === kind && (kind === kDir || before.raw.equals(entry.raw)));
            if (!same) {
                // An empty file makes way for a directory.
                const [dir, file] = kind === kDir ? [entry, before] : [before, entry];
                if (dir.kind !== kDir || file.kind !== kFile || file.size > 0) throw invalid(`two entries have the path ${path}`);
                file.dropped = true;
                paths.set(path, dir);
            } else paths.set(path, entry);
            // (A directory in a path counts, so that a long path of many of them does too.)
            total += entry.size + (entry.depth - (kind === kDir ? 0 : 1)) * 4096;
            if (kind === kDir) continue;
            this.checkEntry(entry);
            if (encrypted === null && (entry.flags & 1) !== 0) encrypted = entry;
        }
        if (total > Math.max(kFreeBytes, this.buf.length * kMaxRatio)) {
            throw zipError('ARCHIVE_TOO_LARGE', 'The entries of the zip archive add up to more than 1,032 times its size');
        }
        if (encrypted !== null) this.keyOf(encrypted);
    }

    /// Compares the two headers of an entry, and finds its data.
    checkEntry(entry) {
        const { buf } = this;
        const { at, name } = entry;
        const wrong = () => invalid(`the headers of an entry do not agree: ${name}`);
        if (at + 30 > entry.limit || buf.readUInt32LE(at) !== kLocalHeader) throw invalid(`an entry is not where the index says, or overlaps another: ${name}`);
        const flags = buf.readUInt16LE(at + 6);
        const nameEnd = at + 30 + buf.readUInt16LE(at + 26);
        const start = nameEnd + buf.readUInt16LE(at + 28);
        if (start + entry.packedSize > entry.limit) throw invalid(`an entry overlaps another: ${name}`);
        if (buf.readUInt16LE(at + 8) !== entry.method || ((flags ^ entry.flags) & 1) !== 0) throw wrong();
        const extra = extraFields(buf, nameEnd, start);
        const raw = buf.subarray(at + 30, nameEnd);
        if (!raw.equals(entry.raw) && !looksLike(this.nameOf(raw, flags, extra), name)) throw wrong();
        const [size, packedSize] = wideFields(extra, [buf.readUInt32LE(at + 22), buf.readUInt32LE(at + 18)]);
        // With a data descriptor the values come after the data. Then the header may leave them empty.
        const open = ((flags | entry.flags) & 8) !== 0;
        for (const [value, want] of [[buf.readUInt32LE(at + 14), entry.crc], [size, entry.size], [packedSize, entry.packedSize]]) {
            if (value !== want && !(open && (value === 0 || value === 0xffffffff))) throw wrong();
        }
        entry.start = start;
        if (entry.method === kAes && entry.aes !== undefined && entry.aes.length >= 7 && entry.aes[4] >= 1 && entry.aes[4] <= 3) {
            const other = extra.get(0x9901);
            if (other !== undefined && !other.equals(entry.aes)) throw wrong();
            entry.packing = entry.aes.readUInt16LE(5);
        } else entry.packing = entry.method;
        if (![kStore, kDeflate, kDeflate64, kZstd].includes(entry.packing)) {
            throw zipError('UNSUPPORTED_FEATURE', `Unsupported compression method ${entry.packing}: ${name}`);
        }
        if ((entry.flags & 0x2040) !== 0) throw zipError('UNSUPPORTED_FEATURE', `Unsupported encryption method: ${name}`);
        if (entry.packing !== entry.method && (entry.flags & 1) === 0) throw wrong();
        if ((entry.flags & 1) === 0) {
            if (entry.packing === kStore && entry.size !== entry.packedSize) throw wrong();
        } else if (this.options.password === undefined) throw zipError('MISSING_PASSWORD', `A password is needed: ${name}`);
    }

    /// The key of an encrypted entry. Throws when the password is not the one of the entry.
    keyOf(entry) {
        const { password } = this.options;
        const data = this.buf.subarray(entry.start, entry.start + entry.packedSize);
        if (entry.method === kAes) {
            const length = 8 + entry.aes[4] * 8, salt = length / 2;
            if (data.length < salt + 12) throw invalid(`an encrypted entry is too short: ${entry.name}`);
            const keys = require('node/crypto').pbkdf2Sync(password, data.subarray(0, salt), 1000, 2 * length + 2, 'sha1');
            if (!keys.subarray(2 * length).equals(data.subarray(salt, salt + 2))) throw this.wrongPassword(entry);
            return { cipher: keys.subarray(0, length), mac: keys.subarray(length, 2 * length), length, salt };
        }
        if (data.length < 12) throw invalid(`an encrypted entry is too short: ${entry.name}`);
        const cipher = new ZipCrypto(password);
        const check = cipher.decrypt(data.subarray(0, 12))[11];
        // The last byte is of the CRC-32, or of the time in an archive that was written as a stream.
        if (check !== entry.crc >>> 24 && check !== entry.time >>> 8) throw this.wrongPassword(entry);
        return cipher;
    }

    wrongPassword(entry) { return zipError('INVALID_PASSWORD', `Wrong password: ${entry.name}`); }

    /// The contents of an entry that check() has seen.
    read(entry) {
        const corrupt = () => zipError('ENTRY_CORRUPT', `The contents of an entry are damaged: ${entry.name}`);
        let data = this.buf.subarray(entry.start, entry.start + entry.packedSize);
        let checked = true;
        if ((entry.flags & 1) !== 0) {
            const key = this.keyOf(entry);
            if (entry.method === kAes) {
                const mac = data.subarray(-10);
                data = data.subarray(key.salt + 2, -10);
                if (!require('node/crypto').createHmac('sha1', key.mac).update(data).digest().subarray(0, 10).equals(mac)) throw corrupt();
                data = decryptAes(key, data);
                // Version 2 has no CRC-32.
                checked = entry.aes.readUInt16LE(0) !== 2;
            } else data = key.decrypt(data.subarray(12));
        }
        // (A limit of 0 is no limit.)
        if (entry.packing === kDeflate64) data = inflate64(data, entry.size);
        else if (entry.packing !== kStore) data = inflate(entry.packing === kZstd ? 4 : 2, data, entry.size || 1);
        if (!(data instanceof Uint8Array) || data.length !== entry.size || (checked && crc32(data) !== entry.crc)) throw corrupt();
        return data;
    }

    /// The target of a symlink. No header says its encoding.
    readLink(entry) {
        const { isUnicode } = require('internal/code_pages');
        const raw = Buffer.from(this.read(entry));
        const { decode } = this.options;
        if (decode === undefined) return guessText(raw);
        const text = raw.toString();
        const dir = entry.path.slice(0, entry.path.lastIndexOf('/') + 1);
        if (isUnicode(raw) && this.entries.some((other) => other.path === pathParts(dir + text).join('/'))) return text;
        return decode(raw) ?? guessText(raw);
    }
}

// ---- Decryption and Deflate64 ----

let crcTable = null;

/// The cipher of PKWARE's first zip tools.
class ZipCrypto {
    constructor(password) {
        crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => {
            for (let i = 0; i < 8; i++) n = (n & 1) !== 0 ? n >>> 1 ^ 0xedb88320 : n >>> 1;
            return n;
        });
        this.keys = [0x12345678, 0x23456789, 0x34567890];
        // The password goes through the keys as plain text does.
        this.run(password, true);
    }

    decrypt(data) { return this.run(data, false); }

    run(data, plain) {
        let [a, b, c] = this.keys;
        const out = Buffer.allocUnsafe(data.length);
        for (let i = 0; i < data.length; i++) {
            const mask = (c | 2) & 0xffff;
            const byte = plain ? data[i] : data[i] ^ (Math.imul(mask, mask ^ 1) >>> 8 & 0xff);
            out[i] = byte;
            a = crcTable[(a ^ byte) & 0xff] ^ a >>> 8;
            b = Math.imul(b + (a & 0xff) | 0, 134775813) + 1 | 0;
            c = crcTable[(c ^ b >>> 24) & 0xff] ^ c >>> 8;
        }
        this.keys = [a, b, c];
        return out;
    }
}

/// AES in counter mode as WinZip has it: the counter starts at 1 and its low byte comes first, so that CTR of OpenSSL
/// does not fit. ECB of the counters gives the same bytes.
function decryptAes(key, data) {
    const blocks = Buffer.alloc((data.length + 15 >> 4) * 16);
    for (let i = 0; i < blocks.length; i += 16) blocks.writeUInt32LE((i >> 4) + 1, i);
    const cipher = require('node/crypto').createCipheriv(`aes-${key.length * 8}-ecb`, key.cipher, null).setAutoPadding(false);
    const out = cipher.update(blocks);
    for (let i = 0; i < data.length; i++) out[i] ^= data[i];
    return out.subarray(0, data.length);
}

/// Inflates Deflate64 data to 'size' bytes: Deflate with a window of 64 KiB, two more distance codes, and a last length
/// code with 16 extra bits. Null when the data is damaged.
function inflate64(data, size) {
    const out = Buffer.alloc(size);
    let at = 0, from = 0, hold = 0, held = 0;
    const bits = (n) => {
        while (held < n) {
            if (from >= data.length) throw new RangeError();
            hold |= data[from++] << held;
            held += 8;
        }
        const value = hold & (1 << n) - 1;
        hold >>>= n;
        held -= n;
        return value;
    };
    // A code: how many symbols have each length, and the symbols in the order of their codes.
    const codeOf = (lengths) => {
        const counts = new Uint16Array(16);
        for (const length of lengths) counts[length]++;
        counts[0] = 0;
        const symbols = [];
        for (let length = 1; length < 16; length++) lengths.forEach((l, symbol) => { if (l === length) symbols.push(symbol); });
        return { counts, symbols };
    };
    const symbolOf = ({ counts, symbols }) => {
        let code = 0, first = 0, index = 0;
        for (let length = 1; length < 16; length++) {
            code |= bits(1);
            if (code - first < counts[length]) return symbols[index + code - first];
            index += counts[length];
            first = first + counts[length] << 1;
            code <<= 1;
        }
        throw new RangeError();
    };
    const fill = (n, value) => new Array(n).fill(value);
    const block = (literals, distances) => {
        for (;;) {
            const symbol = symbolOf(literals);
            if (symbol === 256) return;
            if (symbol < 256) {
                if (at === size) throw new RangeError();
                out[at++] = symbol;
                continue;
            }
            const l = symbol - 257;
            if (l > 28) throw new RangeError();
            const length = l === 28 ? 3 + bits(16) : l < 8 ? 3 + l : 3 + (4 + (l & 3) << (l >> 2) - 1) + bits((l >> 2) - 1);
            const d = symbolOf(distances);
            const distance = d < 4 ? 1 + d : 1 + (2 + (d & 1) << (d >> 1) - 1) + bits((d >> 1) - 1);
            if (distance > at || at + length > size) throw new RangeError();
            for (const end = at + length; at < end; at++) out[at] = out[at - distance];
        }
    };
    try {
        for (let last = 0; last === 0;) {
            last = bits(1);
            const type = bits(2);
            if (type === 0) {
                hold = held = 0;
                const length = bits(16);
                if ((bits(16) ^ length) !== 0xffff || from + length > data.length || at + length > size) return null;
                out.set(data.subarray(from, from + length), at);
                from += length;
                at += length;
            } else if (type === 1) block(codeOf([...fill(144, 8), ...fill(112, 9), ...fill(24, 7), ...fill(8, 8)]), codeOf(fill(32, 5)));
            else if (type === 2) {
                const literals = bits(5) + 257, distances = bits(5) + 1, count = bits(4) + 4;
                const first = fill(19, 0);
                for (let i = 0; i < count; i++) first[[16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15][i]] = bits(3);
                const code = codeOf(first), lengths = [];
                while (lengths.length < literals + distances) {
                    const symbol = symbolOf(code);
                    if (symbol < 16) lengths.push(symbol);
                    else if (symbol === 16) lengths.push(...fill(3 + bits(2), lengths.at(-1) ?? 0));
                    else lengths.push(...fill(symbol === 17 ? 3 + bits(3) : 11 + bits(7), 0));
                }
                block(codeOf(lengths.slice(0, literals)), codeOf(lengths.slice(literals)));
            } else return null;
        }
    } catch (e) {
        if (e instanceof RangeError) return null;
        throw e;
    }
    return at === size ? out : null;
}

module.exports = { ZipReader, isZip, invalid, nameEntries, packZip, pathParts, kFile, kDir, kSymlink, kOther, kFreeBytes, kMaxRatio };
