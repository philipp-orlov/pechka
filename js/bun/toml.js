// Bun.TOML.parse (match-bun.md T2-09) with Bun 1.3's behavior: keys, dotted keys, tables and arrays of tables, basic
// and literal strings (multi-line too), integers (hex, octal, binary, `_`), floats, booleans, arrays, inline tables.
// As in Bun: `inf` and `nan` are strings, dates are not values, a multi-line string keeps its first line break, a
// line-ending backslash takes out only itself and the break, and a table may be named twice. Errors are BuildMessages.
'use strict';

function fail(message) {
    const { BuildMessage } = require('bun/build');
    throw new BuildMessage(message);
}

function parse(input) {
    const src = String(input);
    let i = 0;
    const n = src.length;
    const root = {};
    let current = root;
    const defined = new WeakSet();  // inline tables and values that may not get more keys

    const peek = () => src[i];
    const skipSpace = () => { while (i < n && (src[i] === ' ' || src[i] === '\t')) i++; };
    const skipComment = () => { if (src[i] === '#') while (i < n && src[i] !== '\n') i++; };
    const skipBlank = () => {
        for (;;) {
            skipSpace();
            skipComment();
            if (src[i] === '\n' || src[i] === '\r') { i++; continue; }
            return;
        }
    };
    const endOfLine = () => {
        skipSpace();
        skipComment();
        if (i < n && src[i] !== '\n' && src[i] !== '\r') fail(`Expected newline but found ${src[i]}`);
    };

    function bareKey() {
        const start = i;
        while (i < n && /[A-Za-z0-9_-]/.test(src[i])) i++;
        if (i === start) {
            if (i >= n) fail('Unexpected end of file');
            fail(`Expected key but found ${src[i]}`);
        }
        return src.slice(start, i);
    }
    function keyPart() {
        skipSpace();
        if (src[i] === '"') return basicString();
        if (src[i] === "'") return literalString();
        return bareKey();
    }
    function dottedKey() {
        const parts = [keyPart()];
        for (;;) {
            skipSpace();
            if (src[i] !== '.') return parts;
            i++;
            parts.push(keyPart());
        }
    }

    function escape() {
        const c = src[i++];
        switch (c) {
            case 'b': return '\b';
            case 't': return '\t';
            case 'n': return '\n';
            case 'f': return '\f';
            case 'r': return '\r';
            case 'e': return '\x1b';
            case '"': return '"';
            case '\\': return '\\';
            case 'u': case 'U': {
                const len = c === 'u' ? 4 : 8;
                const hex = src.slice(i, i + len);
                if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== len) fail('Invalid unicode escape');
                i += len;
                return String.fromCodePoint(parseInt(hex, 16));
            }
            default: fail(`Invalid escape sequence \\${c === undefined ? '' : c}`);
        }
    }
    function basicString() {
        if (src.startsWith('"""', i)) {
            i += 3;
            let out = '';
            for (;;) {
                if (i >= n) fail('Unterminated multi-line string');
                if (src.startsWith('"""', i)) {
                    // Up to two quotes more belong to the string: `"""""` ends it with `""`.
                    let q = 0;
                    while (src[i + q] === '"') q++;
                    out += '"'.repeat(Math.min(q - 3, 2));
                    i += Math.min(q, 5);
                    return out;
                }
                const c = src[i];
                if (c === '\\') {
                    if (src[i + 1] === '\n' || (src[i + 1] === '\r' && src[i + 2] === '\n')) {
                        i += src[i + 1] === '\r' ? 3 : 2;
                        continue;
                    }
                    i++;
                    out += escape();
                    continue;
                }
                out += c;
                i++;
            }
        }
        i++;
        let out = '';
        for (;;) {
            if (i >= n || src[i] === '\n') fail('Unterminated basic string');
            const c = src[i];
            if (c === '"') { i++; return out; }
            if (c === '\\') { i++; out += escape(); continue; }
            out += c;
            i++;
        }
    }
    function literalString() {
        if (src.startsWith("'''", i)) {
            i += 3;
            const end = src.indexOf("'''", i);
            if (end < 0) fail('Unterminated multi-line string');
            const out = src.slice(i, end);
            i = end + 3;
            return out;
        }
        i++;
        const end = src.indexOf("'", i);
        const nl = src.indexOf('\n', i);
        if (end < 0 || (nl >= 0 && nl < end)) fail('Unterminated literal string');
        const out = src.slice(i, end);
        i = end + 1;
        return out;
    }

    function value() {
        skipSpace();
        if (i >= n) fail('Unexpected end of file');
        const c = src[i];
        if (c === '"') return basicString();
        if (c === "'") return literalString();
        if (c === '[') return array();
        if (c === '{') return inlineTable();
        if (src.startsWith('true', i) && !/[A-Za-z0-9_]/.test(src[i + 4] || '')) { i += 4; return true; }
        if (src.startsWith('false', i) && !/[A-Za-z0-9_]/.test(src[i + 5] || '')) { i += 5; return false; }
        const m = /^[+-]?(?:inf|nan)\b/.exec(src.slice(i, i + 5));
        if (m) { i += m[0].length; return m[0]; }
        const start = i;
        while (i < n && /[0-9A-Za-z_+\-.]/.test(src[i])) i++;
        const text = src.slice(start, i);
        if (text === '' || (text[0] === '-' && i - start === 1)) {
            if (i >= n) fail('Unexpected end of file');
            fail(`Expected key but found ${src[i]}`);
        }
        const clean = text.replace(/_/g, '');
        if (/^[+-]?0x[0-9a-fA-F]+$/.test(clean)) return parseInt(clean, 16);
        if (/^0o[0-7]+$/.test(clean)) return parseInt(clean.slice(2), 8);
        if (/^0b[01]+$/.test(clean)) return parseInt(clean.slice(2), 2);
        if (/^[+-]?\d+$/.test(clean)) return Number(clean);
        if (/^[+-]?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(clean)) return Number(clean);
        fail(`Invalid value ${text}`);
    }
    function array() {
        i++;
        const out = [];
        for (;;) {
            skipBlank();
            if (src[i] === ']') { i++; return out; }
            if (i >= n) fail('Unexpected end of file');
            out.push(value());
            skipBlank();
            if (src[i] === ',') { i++; continue; }
            if (src[i] === ']') { i++; return out; }
            fail(`Expected ']' but found ${i < n ? src[i] : 'end of file'}`);
        }
    }
    function inlineTable() {
        i++;
        const out = {};
        skipSpace();
        if (src[i] === '}') { i++; return out; }
        for (;;) {
            const key = dottedKey();
            skipSpace();
            if (src[i] !== '=') fail(`Expected '=' but found ${i < n ? src[i] : 'end of file'}`);
            i++;
            assign(out, key, value());
            skipSpace();
            if (src[i] === ',') { i++; continue; }
            if (src[i] === '}') { i++; defined.add(out); return out; }
            fail(`Expected '}' but found ${i < n ? src[i] : 'end of file'}`);
        }
    }

    function assign(table, key, v) {
        let t = table;
        for (let k = 0; k < key.length - 1; k++) {
            const part = key[k];
            if (t[part] === undefined) t[part] = {};
            else if (typeof t[part] !== 'object' || t[part] === null || Array.isArray(t[part]) || defined.has(t[part])) fail(`Cannot redefine key '${part}'`);
            t = t[part];
        }
        const last = key[key.length - 1];
        if (Object.prototype.hasOwnProperty.call(t, last)) fail(`Cannot redefine key '${last}'`);
        t[last] = v;
    }

    function tableAt(key, arrayOfTables) {
        let t = root;
        for (let k = 0; k < key.length; k++) {
            const part = key[k];
            const last = k === key.length - 1;
            if (last && arrayOfTables) {
                if (t[part] === undefined) t[part] = [];
                if (!Array.isArray(t[part])) fail(`Cannot redefine key '${part}'`);
                const entry = {};
                t[part].push(entry);
                return entry;
            }
            if (t[part] === undefined) t[part] = {};
            let next = t[part];
            if (Array.isArray(next)) next = next[next.length - 1];
            if (typeof next !== 'object' || next === null || defined.has(next)) fail(`Cannot redefine key '${part}'`);
            t = next;
        }
        return t;
    }

    for (;;) {
        skipBlank();
        if (i >= n) break;
        if (src[i] === '[') {
            const arrayOfTables = src[i + 1] === '[';
            i += arrayOfTables ? 2 : 1;
            const key = dottedKey();
            skipSpace();
            if (src[i] !== ']' || (arrayOfTables && src[i + 1] !== ']')) fail(`Expected ']' but found ${i < n ? src[i] : 'end of file'}`);
            i += arrayOfTables ? 2 : 1;
            current = tableAt(key, arrayOfTables);
            endOfLine();
            continue;
        }
        const key = dottedKey();
        skipSpace();
        if (src[i] !== '=') fail(`Expected '=' but found ${i < n ? src[i] : 'end of file'}`);
        i++;
        assign(current, key, value());
        endOfLine();
    }
    return root;
}

module.exports = { parse };
