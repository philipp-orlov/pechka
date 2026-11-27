// The Bun global (match-bun.md T13-01): metadata, small utilities, and file I/O that grows with T13-02.
'use strict';

const { inspect } = require('internal/inspect');
const path = require('node/path');

function sleep(ms) {
    if (ms instanceof Date) ms = ms.getTime() - Date.now();
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

function which(command, options = {}) {
    const PATH = options.PATH || process.env.PATH || '';
    if (command.includes('/')) {
        const p = path.resolve(options.cwd || process.cwd(), command);
        return native.fs.kind(p) === 1 && native.fs.access(p, 1) === 0 ? p : null;
    }
    for (const dir of PATH.split(':')) {
        if (!dir) continue;
        const p = path.resolve(options.cwd || process.cwd(), dir, command);
        if (native.fs.kind(p) === 1 && native.fs.access(p, 1) === 0) return p;
    }
    return null;
}

const htmlEscapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' };
function escapeHTML(s) { return String(s).replace(/[&<>"']/g, (c) => htmlEscapes[c]); }

function stringWidth(s, options = {}) {
    s = String(s);
    if (!options.countAnsiEscapeCodes) s = require('node/util').stripVTControlCharacters(s);
    let w = 0;
    for (const ch of s) {
        const c = ch.codePointAt(0);
        if (c < 0x20 || (c >= 0x7f && c < 0xa0) || (c >= 0x300 && c < 0x370) || c === 0x200b || (c >= 0xfe00 && c <= 0xfe0f)) continue;
        if ((c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) ||
            (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) ||
            (c >= 0x20000 && c <= 0x3fffd)) w += 2;
        else w += 1;
    }
    return w;
}

let lastV7 = 0, seqV7 = 0;
function randomUUIDv7(encoding, timestamp) {
    const ms = timestamp === undefined ? Date.now() : Number(timestamp instanceof Date ? timestamp.getTime() : timestamp);
    if (ms === lastV7) seqV7 = (seqV7 + 1) & 0xfff;
    else { lastV7 = ms; seqV7 = Math.floor(Math.random() * 0x1000); }
    const b = new Uint8Array(16);
    let t = ms;
    for (let i = 5; i >= 0; i--) { b[i] = t % 256; t = Math.floor(t / 256); }
    b[6] = 0x70 | (seqV7 >> 8);
    b[7] = seqV7 & 0xff;
    for (let i = 8; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[8] = (b[8] & 0x3f) | 0x80;
    if (encoding === 'buffer') return Buffer.from(b);
    if (encoding === 'base64' || encoding === 'base64url') return Buffer.from(b).toString(encoding);
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function peek(p) {
    const s = native.promiseState(p);
    if (s === undefined || s[0] === 0) return p;
    return s[1];
}
peek.status = (p) => {
    const s = native.promiseState(p);
    if (s === undefined) return 'fulfilled';
    return ['pending', 'fulfilled', 'rejected'][s[0]];
};

const Bun = {
    version: '1.3.0',
    revision: 'pechka-0.1.0',
    get env() { return process.env; },
    get argv() { return process.argv; },
    get main() { return process.argv[1]; },
    get cwd() { return process.cwd(); },
    isMainThread: true,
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
    deepEquals: (a, b, strict) => require('internal/deep_equal').deepEqual(a, b, !!strict),
    escapeHTML,
    stringWidth,
    stripANSI: (s) => require('node/util').stripVTControlCharacters(s),
    peek,
    randomUUIDv7,
    resolveSync: (specifier, from) => require('internal/loader').resolve(specifier, from && from.endsWith('/') ? from + 'index.js' : from ? path.join(from, 'index.js') : null, true),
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
    gzipSync: (data, options) => require('node/zlib').gzipSync(data, options),
    gunzipSync: (data, options) => require('node/zlib').gunzipSync(data, options),
    deflateSync: (data, options) => require('node/zlib').deflateRawSync(data, options),
    inflateSync: (data, options) => require('node/zlib').inflateRawSync(data, options),
    serve: (options) => require('bun/serve').serve(options),
    spawn: (cmd, options) => require('bun/spawn').spawn(cmd, options),
    spawnSync: (cmd, options) => require('bun/spawn').spawnSync(cmd, options),
    shrink() {},
    unsafe: { gcAggressionLevel: () => 0 },
};
inspect.custom = Symbol.for('nodejs.util.inspect.custom');

module.exports = { Bun };
