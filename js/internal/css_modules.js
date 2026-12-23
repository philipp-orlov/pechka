// The class names of a CSS module (`import styles from './a.module.css'`): { name: 'name_hash' }, as Bun's bundler names
// them. A class that `composes` others has their names before its own; a name only in :global(...) is left as it is.
'use strict';

// Zig 0.11's Wyhash, which Bun's CSS names use (Bun.hash has a newer one).
const kMask = (1n << 64n) - 1n;
const kPrimes = [0xa0761d6478bd642fn, 0xe7037ed1a0b428dbn, 0x8ebc6af09c88c6e3n, 0x589965cc75374cc3n, 0x1d8e4e27c47d124fn];
function mum(a, b) { const r = (a & kMask) * (b & kMask); return (r >> 64n) ^ (r & kMask); }
function wyhash(bytes) {
    const read = (n, at) => { let v = 0n; for (let i = n - 1; i >= 0; i--) v = v << 8n | BigInt(bytes[at + i]); return v; };
    const swapped = (at) => read(4, at) << 32n | read(4, at + 4);
    /// 1 to 8 bytes.
    const part = (n, at) => {
        if (n === 8) return swapped(at);
        let v = 0n;
        for (const size of [4, 2, 1]) if (n & size) { v = v << BigInt(size * 8) | read(size, at); at += size; }
        return v;
    };
    const mix = (a, b, k, seed) => mum(a ^ seed ^ kPrimes[k], b ^ seed ^ kPrimes[k + 1]);
    let seed = 0n, at = 0;
    for (; at + 32 <= bytes.length; at += 32) seed = mix(read(8, at), read(8, at + 8), 0, seed) ^ mix(read(8, at + 16), read(8, at + 24), 2, seed);
    const left = bytes.length - at, last = kPrimes[4];
    if (left > 16) seed = mix(swapped(at), swapped(at + 8), 0, seed) ^ (left > 24 ? mix(swapped(at + 16), part(left - 24, at + 24), 2, seed) : mix(part(left - 16, at + 16), last, 2, seed));
    else if (left > 8) seed = mix(swapped(at), part(left - 8, at + 8), 0, seed);
    else if (left > 0) seed = mix(part(left, at), last, 0, seed);
    return mum(seed ^ BigInt(bytes.length), last);
}
function hashOf(text) {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(wyhash(Buffer.from(text)));
    return b.toString('base64url', 0, 4);
}

const kName = /(?:[-\w\u0080-\u{10ffff}]|\\[0-9a-fA-F]{1,6}\s?|\\[^\n0-9a-fA-F])+/uy;
const kEscape = /\\(?:([0-9a-fA-F]{1,6})\s?|([^]))/g;
const unescape = (name) => name.replace(kEscape, (_, hex, c) => (hex ? String.fromCodePoint(parseInt(hex, 16) || 0xfffd) : c));
/// At-rules whose block holds rules like the outside does; the blocks of others hold no selectors.
const kNested = new Set(['media', 'supports', 'layer', 'container', 'scope', 'starting-style']);

/// The names of a module's text: a Map from each local name to what it composes ({ name } or { name, from }).
function scan(text) {
    const names = new Map();
    const add = (name) => { if (!names.has(name)) names.set(name, []); return names.get(name); };
    let at = 0;
    /// The text up to the next `{`, `;` or `}` outside of strings and brackets, without comments; `at` is on that mark.
    const prelude = () => {
        let out = '', depth = 0;
        for (; at < text.length; at++) {
            const c = text[at];
            if (c === '/' && text[at + 1] === '*') {
                const end = text.indexOf('*/', at + 2);
                at = end < 0 ? text.length : end + 1;
                continue;
            }
            if (c === '\\') { out += c + (text[++at] || ''); continue; }
            if (c === '"' || c === "'") {
                const start = at;
                for (at++; at < text.length && text[at] !== c && text[at] !== '\n'; at++) if (text[at] === '\\') at++;
                out += text.slice(start, at + 1);
                continue;
            }
            if (c === '(' || c === '[') depth++;
            else if ((c === ')' || c === ']') && depth > 0) depth--;
            else if (c === '}' || (depth === 0 && (c === '{' || c === ';'))) break;
            out += c;
        }
        return out;
    };
    const skipBlock = () => {
        for (let depth = 1; depth > 0 && at < text.length;) {
            prelude();
            if (text[at] === '{') depth++;
            else if (text[at] === '}') depth--;
            at++;
        }
    };
    /// The class and id names of a selector; those in :global(...) are not the module's.
    const selector = (s) => {
        const found = [];
        for (let i = 0; i < s.length; i++) {
            const c = s[i];
            if (c === '\\') i++;
            else if (c === '"' || c === "'") { for (i++; i < s.length && s[i] !== c; i++) if (s[i] === '\\') i++; }
            else if (c === '[') { while (i < s.length && s[i] !== ']') i++; }
            else if (s.startsWith(':global(', i)) { let depth = 0; do { if (s[i] === '(') depth++; else if (s[i] === ')') depth--; i++; } while (i < s.length && (depth > 0 || s[i - 1] !== ')')); i--; }
            else if (c === '.' || c === '#') {
                kName.lastIndex = i + 1;
                const m = kName.exec(s);
                if (m !== null && !/^\d/.test(m[0])) { const name = unescape(m[0]); add(name); if (c === '.') found.push(name); i += m[0].length; }
            }
        }
        return found;
    };
    const block = (classes) => {
        while (at < text.length) {
            const head = prelude().trim(), mark = text[at++];
            if (mark === '{') {
                const rule = /^@([-\w]+)\s*([^]*)$/.exec(head);
                if (rule === null) { block(selector(head)); continue; }
                const kind = rule[1].toLowerCase();
                if (kNested.has(kind)) { if (kind === 'scope') selector(rule[2]); block(classes); continue; }
                if (/^(?:-\w+-)?keyframes$/.test(kind)) add(unescape(rule[2].trim().replace(/^(["'])([^]*)\1$/, '$2')));
                skipBlock();
                continue;
            }
            const composes = /^composes\s*:\s*([^]*?)(?:\s+from\s+(?:(global)|"([^"]*)"|'([^']*)'))?$/.exec(head);
            if (composes !== null) {
                const from = composes[2] ? null : composes[3] || composes[4];
                for (const c of classes) for (const name of composes[1].trim().split(/\s+/)) names.get(c).push({ name: unescape(name), from });
            }
            if (mark !== ';') return;  // the end of this block
        }
    };
    while (at < text.length) block([]);
    return names;
}

/// The names of the module in `file`; `open`: the files being read, for modules that compose each other.
function readModule(file, open = new Map()) {
    const path = require('node/path');
    if (open.has(file)) return open.get(file);
    const names = scan(require('node/fs').readFileSync(file, 'utf8').replace(/^\ufeff/, ''));
    const hash = hashOf(path.relative(process.cwd(), file).replaceAll('\\', '/'));
    const out = {};
    open.set(file, out);
    const full = (name, seen) => {
        const list = [];
        for (const { name: other, from } of names.get(name)) {
            if (from === null) list.push(other);
            else if (from !== undefined) list.push(...String(readModule(path.resolve(path.dirname(file), from), open)[other] || '').split(' '));
            else if (names.has(other) && !seen.includes(other)) list.push(...full(other, [...seen, other]));
        }
        list.push(`${name}_${hash}`);
        return list;
    };
    for (const name of names.keys()) out[name] = [...new Set(full(name, [name]))].filter(Boolean).join(' ');
    return out;
}

module.exports = { readModule };
