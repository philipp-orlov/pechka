// Bun.YAML (match-bun.md T2-09): parse and stringify as Bun 1.3 does them. Parse: block mappings and sequences, flow
// collections, plain, single- and double-quoted scalars (several lines too), literal and folded block scalars with
// chomping, anchors and aliases, the merge key, tags (ignored), comments, several documents (an array). Scalars as YAML
// 1.1 reads them in Bun: yes/no/on/off are booleans (y and n are not, but stringify quotes them), ~ and null are null, 0x and 0o integers, .inf and .nan.
// Errors are SyntaxError("YAML Parse error: ..."). Stringify: flow style without an indent, block style with one.
'use strict';

function syntax(message) { return new SyntaxError(`YAML Parse error: ${message}`); }

const kBool = /^(?:yes|Yes|YES|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF)$/;
const kTrue = /^(?:yes|Yes|YES|true|True|TRUE|on|On|ON)$/;
const kNull = /^(?:~|null|Null|NULL)$/;

/// A plain scalar's value.
function resolvePlain(s) {
    if (s === '' || kNull.test(s)) return null;
    if (kBool.test(s)) return kTrue.test(s);
    if (/^[-+]?(?:0|[1-9][0-9_]*)$/.test(s)) return Number(s.replace(/_/g, ''));
    if (/^0x[0-9a-fA-F_]+$/.test(s)) return parseInt(s.slice(2).replace(/_/g, ''), 16);
    if (/^0o[0-7_]+$/.test(s)) return parseInt(s.slice(2).replace(/_/g, ''), 8);
    if (/^[-+]?(?:\d[\d_]*)?\.?\d[\d_]*(?:[eE][-+]?\d+)?$/.test(s) && /\d/.test(s)) return Number(s.replace(/_/g, ''));
    if (/^[-+]?\.(?:inf|Inf|INF)$/.test(s)) return s[0] === '-' ? -Infinity : Infinity;
    if (/^\.(?:nan|NaN|NAN)$/.test(s)) return NaN;
    return s;
}

function unescapeDouble(s) {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (c !== '\\') { out += c; continue; }
        const e = s[++i];
        switch (e) {
            case '0': out += '\0'; break;
            case 'a': out += '\x07'; break;
            case 'b': out += '\b'; break;
            case 't': case '\t': out += '\t'; break;
            case 'n': out += '\n'; break;
            case 'v': out += '\v'; break;
            case 'f': out += '\f'; break;
            case 'r': out += '\r'; break;
            case 'e': out += '\x1b'; break;
            case ' ': out += ' '; break;
            case '"': out += '"'; break;
            case '/': out += '/'; break;
            case '\\': out += '\\'; break;
            case 'N': out += '\x85'; break;
            case '_': out += '\xa0'; break;
            case 'L': out += ' '; break;
            case 'P': out += ' '; break;
            case 'x': out += String.fromCharCode(parseInt(s.substr(i + 1, 2), 16)); i += 2; break;
            case 'u': out += String.fromCharCode(parseInt(s.substr(i + 1, 4), 16)); i += 4; break;
            case 'U': out += String.fromCodePoint(parseInt(s.substr(i + 1, 8), 16)); i += 8; break;
            default: throw syntax('Invalid escape sequence');
        }
    }
    return out;
}

/// Lines of a quoted scalar that spans several: folded as YAML folds them (a line break is a space, an empty line a
/// line break).
function foldQuoted(text) {
    const lines = text.split('\n');
    if (lines.length === 1) return text;
    let out = lines[0].replace(/[ \t]+$/, '');
    let pendingBreaks = 0;
    for (let i = 1; i < lines.length; i++) {
        const l = i === lines.length - 1 ? lines[i].replace(/^[ \t]+/, '') : lines[i].trim();
        if (l === '' && i < lines.length - 1) { pendingBreaks++; continue; }
        out += pendingBreaks ? '\n'.repeat(pendingBreaks) : ' ';
        pendingBreaks = 0;
        out += l;
    }
    return out;
}

class Parser {
    constructor(text) {
        this.src = text.replace(/\r\n?/g, '\n');
        this.pos = 0;
        this.anchors = new Map();
    }

    // ---- characters ----
    peek(k = 0) { return this.src[this.pos + k]; }
    eof() { return this.pos >= this.src.length; }
    column() {
        const nl = this.src.lastIndexOf('\n', this.pos - 1);
        return this.pos - nl - 1;
    }
    lineIndent(at) {
        const start = this.src.lastIndexOf('\n', at - 1) + 1;
        let i = start;
        while (this.src[i] === ' ') i++;
        return i - start;
    }
    skipSpaces() { while (this.peek() === ' ' || this.peek() === '\t') this.pos++; }
    skipComment() { if (this.peek() === '#') while (!this.eof() && this.peek() !== '\n') this.pos++; }
    /// Past spaces, comments and empty lines; the column of what is next (-1 at the end).
    skipBlank() {
        for (;;) {
            this.skipSpaces();
            this.skipComment();
            if (this.peek() === '\n') { this.pos++; continue; }
            if (this.eof()) return -1;
            return this.column();
        }
    }
    atDocumentMarker() {
        const s = this.src;
        const p = this.pos;
        if (this.column() !== 0) return false;
        return (s.startsWith('---', p) || s.startsWith('...', p)) && (p + 3 >= s.length || /[\s]/.test(s[p + 3]));
    }

    // ---- documents ----
    documents() {
        const docs = [];
        for (;;) {
            let col = this.skipBlank();
            while (col === 0 && this.peek() === '%') {  // directives
                while (!this.eof() && this.peek() !== '\n') this.pos++;
                col = this.skipBlank();
            }
            if (col < 0) break;
            let explicit = false;
            if (this.atDocumentMarker() && this.src.startsWith('---', this.pos)) {
                this.pos += 3;
                explicit = true;
                col = this.skipBlankInline();
            }
            if (this.atDocumentMarker() && this.src.startsWith('...', this.pos)) {
                this.pos += 3;
                if (explicit) docs.push(null);
                continue;
            }
            if (col < 0 || (this.column() === 0 && this.atDocumentMarker())) {
                if (explicit) docs.push(null);
                if (col < 0) break;
                continue;
            }
            this.anchors = new Map();
            docs.push(this.node(-1, false));
            col = this.skipBlank();
            if (col < 0) break;
            if (this.atDocumentMarker()) {
                if (this.src.startsWith('...', this.pos)) this.pos += 3;
                continue;
            }
            throw syntax('Unexpected token');
        }
        return docs;
    }
    /// After `---` on its line: spaces and a comment; the next token's column, the same line counting as -2 so that a
    /// value may follow there.
    skipBlankInline() {
        this.skipSpaces();
        this.skipComment();
        if (this.peek() !== '\n' && !this.eof()) return this.column();
        return this.skipBlank();
    }

    // ---- nodes ----
    /// A node more indented than `parent`. `inline`: it starts on the line of its key or `-`.
    node(parent, inline) {
        let col = inline ? this.column() : this.skipBlank();
        if (col < 0 || (!inline && col <= parent) || (this.column() === 0 && this.atDocumentMarker())) return null;
        let anchor = null;
        for (;;) {
            const c = this.peek();
            if (c === '&') {
                this.pos++;
                const start = this.pos;
                while (!this.eof() && !/[\s,[\]{}]/.test(this.peek())) this.pos++;
                anchor = this.src.slice(start, this.pos);
            } else if (c === '!') {
                while (!this.eof() && !/\s/.test(this.peek())) this.pos++;
            } else {
                break;
            }
            this.skipSpaces();
            if (this.peek() === '\n' || this.peek() === '#' || this.eof()) {
                // The node's properties alone on a line: the node is on the lines below.
                const below = this.lineAfter();
                if (below <= parent && !(below === parent + 0 && false)) {
                    const v = null;
                    if (anchor !== null) this.anchors.set(anchor, v);
                    if (below < 0 || below <= parent) return v;
                }
                col = this.skipBlank();
                inline = false;
                if (col <= parent && !(this.peek() === '-' && col === parent)) {
                    if (anchor !== null) this.anchors.set(anchor, null);
                    return null;
                }
            }
        }
        const value = this.nodeBody(parent, inline, anchor);
        if (anchor !== null && !this.anchors.has(anchor)) this.anchors.set(anchor, value);
        return value;
    }
    /// The column of the next line with content (-1 at the end), without moving.
    lineAfter() {
        const saved = this.pos;
        while (!this.eof() && this.peek() !== '\n') this.pos++;
        const col = this.skipBlank();
        this.pos = saved;
        return col;
    }

    nodeBody(parent, inline, anchor) {
        const c = this.peek();
        const col = this.column();
        if (c === '*') {
            this.pos++;
            const start = this.pos;
            while (!this.eof() && !/[\s,[\]{}]/.test(this.peek())) this.pos++;
            const name = this.src.slice(start, this.pos);
            if (!this.anchors.has(name)) throw syntax(`Unknown alias: ${name}`);
            const v = this.anchors.get(name);
            return this.maybeKey(v, col, parent, true);
        }
        if (c === '-' && (this.peek(1) === ' ' || this.peek(1) === '\n' || this.peek(1) === undefined || this.peek(1) === '\t')) {
            return this.sequence(col, anchor);
        }
        if (c === '|' || c === '>') return this.blockScalar(parent);
        if (c === '[' || c === '{') {
            const v = this.flow();
            return this.maybeKey(v, col, parent, true);
        }
        if (c === '?' && (this.peek(1) === ' ' || this.peek(1) === '\n')) throw syntax('Multiline implicit key');
        // A scalar, which a `:` may make the first key of a mapping.
        const start = this.pos;
        const afterKey = this.afterKey;
        this.afterKey = false;
        const scalar = this.scalarText(parent, col);
        this.skipSpaces();
        if (this.peek() === ':' && /[\s]/.test(this.peek(1) || '\n')) {
            if (inline && afterKey) throw syntax('Unexpected token');  // `a: b: c`
            this.pos = start;
            return this.mapping(col, anchor);
        }
        return scalar.value;
    }

    /// A flow collection or alias that is followed by `:` is a key.
    maybeKey(v, col, parent, keyable) {
        this.skipSpaces();
        if (keyable && this.peek() === ':' && /[\s]/.test(this.peek(1) || '\n')) throw syntax('Unexpected token');
        return v;
    }

    /// A scalar from here: quoted or plain (folded over lines more indented than `parent`). { value, text }.
    scalarText(parent, col) {
        const c = this.peek();
        if (c === '"' || c === "'") return { value: this.quoted(), quoted: true };
        return { value: resolvePlain(this.plain(parent, false)), quoted: false };
    }

    quoted() {
        const q = this.peek();
        this.pos++;
        let raw = '';
        for (;;) {
            if (this.eof()) throw syntax('Unexpected EOF');
            const c = this.peek();
            if (q === "'" && c === "'") {
                if (this.peek(1) === "'") { raw += "'"; this.pos += 2; continue; }
                this.pos++;
                break;
            }
            if (q === '"' && c === '\\') {
                if (this.peek(1) === '\n') {
                    // An escaped line break: the break and the next line's indent go.
                    this.pos += 2;
                    while (this.peek() === ' ' || this.peek() === '\t') this.pos++;
                    raw += '\u0000JOIN';
                    continue;
                }
                raw += c + this.peek(1);
                this.pos += 2;
                continue;
            }
            if (q === '"' && c === '"') { this.pos++; break; }
            raw += c;
            this.pos++;
        }
        let folded = foldQuoted(raw);
        folded = folded.replace(/ ?\u0000JOIN ?/g, '');
        return q === '"' ? unescapeDouble(folded) : folded;
    }

    /// Plain text to the end of the scalar: up to ` #`, `: `, the line's end (then more-indented lines continue it), or
    /// in flow context `,[]{}`.
    plain(parent, flow) {
        let out = '';
        let first = true;
        for (;;) {
            const start = this.pos;
            while (!this.eof()) {
                const c = this.peek();
                if (c === '\n') break;
                if (c === '#' && (this.pos === start || /\s/.test(this.src[this.pos - 1]))) break;
                if (c === ':' && (/[\s]/.test(this.peek(1) || '\n') || (flow && /[,[\]{}]/.test(this.peek(1) || '')))) break;
                if (flow && /[,[\]{}]/.test(c)) break;
                this.pos++;
            }
            const piece = this.src.slice(start, this.pos).trim();
            if (piece) out += first ? piece : (out.endsWith('\n') || out === '' ? '' : ' ') + piece;
            first = false;
            // More lines of the same scalar: more indented than the parent, not a key, not a comment.
            if (this.peek() !== '\n') break;
            const save = this.pos;
            let breaks = 0;
            let p = this.pos;
            while (p < this.src.length) {
                if (this.src[p] === '\n') { breaks++; p++; continue; }
                let q = p;
                while (this.src[q] === ' ' || this.src[q] === '\t') q++;
                if (this.src[q] === '\n') { p = q; continue; }
                const indent = q - p;
                const rest = this.src.slice(q, this.src.indexOf('\n', q) < 0 ? undefined : this.src.indexOf('\n', q));
                if ((!flow && indent <= parent) || this.src[q] === '#' || q >= this.src.length ||
                    (indent === 0 && /^(---|\.\.\.)(\s|$)/.test(rest)) || (!flow && /^[^#]*?:(\s|$)/.test(rest) && !/^["']/.test(rest)) ||
                    (!flow && /^- /.test(rest) && indent <= parent + 1)) {
                    this.pos = save;
                    return out;
                }
                this.pos = q;
                if (breaks > 1) out += '\n'.repeat(breaks - 1);
                break;
            }
            if (this.pos === save) return out;
            if (this.src[this.pos] === undefined) return out;
        }
        return out;
    }

    blockScalar(parent) {
        const literal = this.peek() === '|';
        this.pos++;
        let chomp = 'clip', explicitIndent = 0;
        while (!this.eof() && this.peek() !== '\n' && this.peek() !== ' ' && this.peek() !== '#') {
            const c = this.peek();
            if (c === '+') chomp = 'keep';
            else if (c === '-') chomp = 'strip';
            else if (/[1-9]/.test(c)) explicitIndent = Number(c);
            else throw syntax('Unexpected token');
            this.pos++;
        }
        this.skipSpaces();
        this.skipComment();
        if (this.peek() === '\n') this.pos++;
        const lines = [];
        let indent = explicitIndent ? Math.max(0, parent) + explicitIndent : -1;
        if (explicitIndent && parent < 0) indent = explicitIndent;
        for (;;) {
            if (this.eof()) break;
            const lineStart = this.pos;
            let end = this.src.indexOf('\n', lineStart);
            if (end < 0) end = this.src.length;
            const line = this.src.slice(lineStart, end);
            const lead = line.length - line.replace(/^ */, '').length;
            if (line.trim() === '') {
                lines.push(line.length > (indent < 0 ? 0 : indent) ? line.slice(indent < 0 ? line.length : indent) : '');
                this.pos = end + 1;
                continue;
            }
            if (indent < 0) indent = lead;
            if (lead < indent || indent <= parent || (lead === 0 && /^(---|\.\.\.)(\s|$)/.test(line))) break;
            lines.push(line.slice(indent));
            this.pos = Math.min(end + 1, this.src.length);
        }
        // The position is at the start of the next line: back to the end of the last line taken.
        if (this.pos > 0 && this.src[this.pos - 1] === '\n' && !this.eof()) this.pos--;
        let trailing = 0;
        while (lines.length && lines[lines.length - 1] === '') { lines.pop(); trailing++; }
        let text;
        if (literal) {
            text = lines.join('\n');
        } else {
            text = '';
            for (let k = 0; k < lines.length; k++) {
                const l = lines[k];
                if (k === 0) { text = l; continue; }
                const prev = lines[k - 1];
                if (l === '') { text += '\n'; continue; }
                if (prev === '' || /^\s/.test(l) || /^\s/.test(prev)) text += (prev === '' ? '' : '\n') + l;
                else text += ' ' + l;
            }
        }
        if (lines.length === 0) return chomp === 'keep' ? '\n'.repeat(trailing) : '';
        if (chomp === 'strip') return text;
        if (chomp === 'keep') return text + '\n' + '\n'.repeat(trailing);
        return text + '\n';
    }

    sequence(col, anchor) {
        const out = [];
        if (anchor !== null) this.anchors.set(anchor, out);
        for (;;) {
            // At `-`.
            this.pos++;
            this.skipSpaces();
            let item;
            if (this.peek() === '\n' || this.peek() === '#' || this.eof()) {
                item = this.node(col, false);
            } else {
                item = this.node(col, true);
            }
            out.push(item);
            const next = this.skipBlank();
            if (next < 0) break;
            if (next === col && this.peek() === '-' && /[\s]/.test(this.peek(1) || '\n') && !this.atDocumentMarker()) continue;
            if (next > col) throw syntax('Unexpected token');
            break;
        }
        return out;
    }

    key() {
        const c = this.peek();
        if (c === '"' || c === "'") return String(this.quoted());
        if (c === '[' || c === '{') throw syntax('Unexpected token');
        const start = this.pos;
        while (!this.eof()) {
            const ch = this.peek();
            if (ch === '\n') throw syntax('Unexpected token');
            if (ch === ':' && /[\s]/.test(this.peek(1) || '\n')) break;
            this.pos++;
        }
        const text = this.src.slice(start, this.pos).trim();
        const v = resolvePlain(text);
        return v === null ? (text === '' ? '' : 'null') : String(v);
    }

    mapping(col, anchor) {
        const out = {};
        if (anchor !== null) this.anchors.set(anchor, out);
        for (;;) {
            let k;
            if (this.peek() === '*') {
                this.pos++;
                const start = this.pos;
                while (!this.eof() && !/[\s:]/.test(this.peek())) this.pos++;
                k = String(this.anchors.get(this.src.slice(start, this.pos)));
                this.skipSpaces();
            } else {
                k = this.key();
            }
            if (this.peek() !== ':') throw syntax('Unexpected token');
            this.pos++;
            this.skipSpaces();
            let v;
            if (this.peek() === '\n' || this.peek() === '#' || this.eof()) {
                v = this.node(col, false);
                // A block sequence may sit at the key's own indent.
                if (v === null) {
                    const save = this.pos;
                    const next = this.skipBlank();
                    if (next === col && this.peek() === '-' && /[\s]/.test(this.peek(1) || '\n')) v = this.sequence(col, null);
                    else this.pos = save;
                }
            } else {
                this.afterKey = true;
                v = this.node(col, true);
                this.afterKey = false;
                const after = this.peek();
                if (after === ':' && /[\s]/.test(this.peek(1) || '\n')) throw syntax('Unexpected token');
            }
            if (k === '<<' && v && typeof v === 'object') {
                for (const src of Array.isArray(v) ? v : [v]) for (const kk of Object.keys(src)) if (!(kk in out)) out[kk] = src[kk];
            } else {
                out[k] = v;
            }
            const next = this.skipBlank();
            if (next < 0 || this.atDocumentMarker()) break;
            if (next === col) {
                if (this.peek() === '-' && /[\s]/.test(this.peek(1) || '\n')) throw syntax('Unexpected token');
                continue;
            }
            if (next > col) throw syntax('Unexpected token');
            break;
        }
        return out;
    }

    // ---- flow collections ----
    flowSkip() {
        for (;;) {
            this.skipSpaces();
            this.skipComment();
            if (this.peek() === '\n') { this.pos++; continue; }
            return;
        }
    }
    flow() {
        const open = this.peek();
        this.pos++;
        const close = open === '[' ? ']' : '}';
        const out = open === '[' ? [] : {};
        for (;;) {
            this.flowSkip();
            if (this.eof()) throw syntax('Unexpected token');
            if (this.peek() === close) { this.pos++; return out; }
            let k = null, v;
            const c = this.peek();
            if (c === '[' || c === '{') v = this.flow();
            else if (c === '"' || c === "'") v = this.quoted();
            else if (c === '*') {
                this.pos++;
                const start = this.pos;
                while (!this.eof() && !/[\s,[\]{}]/.test(this.peek())) this.pos++;
                v = this.anchors.get(this.src.slice(start, this.pos));
            } else {
                v = resolvePlain(this.plain(-1, true));
            }
            this.flowSkip();
            if (this.peek() === ':') {
                this.pos++;
                this.flowSkip();
                k = v === null ? 'null' : String(v);
                const d = this.peek();
                if (d === ',' || d === close) v = null;
                else if (d === '[' || d === '{') v = this.flow();
                else if (d === '"' || d === "'") v = this.quoted();
                else v = resolvePlain(this.plain(-1, true));
                this.flowSkip();
            }
            if (open === '[') out.push(k === null ? v : { [k]: v });
            else out[k === null ? (v === null ? 'null' : String(v)) : k] = k === null ? null : v;
            if (this.eof()) throw syntax('Unexpected token');
            if (this.peek() === ',') { this.pos++; continue; }
            if (this.peek() === close) { this.pos++; return out; }
            throw syntax('Unexpected token');
        }
    }
}

function parse(input) {
    const p = new Parser(String(input));
    const docs = p.documents();
    if (docs.length === 0) return null;
    return docs.length === 1 ? docs[0] : docs;
}

// ---- stringify ----
const kNeedsQuotes = /^(?:y|Y|yes|Yes|YES|n|N|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF|~|null|Null|NULL)$/;

function needsQuotes(s) {
    if (s === '' || kNeedsQuotes.test(s)) return true;
    if (/^[-+]?(\d|\.\d)/.test(s) && typeof resolvePlain(s) === 'number') return true;
    if (/^[-+]?\.(inf|Inf|INF|nan|NaN|NAN)$/.test(s)) return true;
    if (/^\s|\s$/.test(s)) return true;
    if (/[#"'\n\r\t\\]|: |:$/.test(s)) return true;
    if (/^[-?:,[\]{}&*!|>%@`]/.test(s)) return true;
    if (/[\x00-\x1f\x7f]/.test(s)) return true;
    return false;
}

function quote(s) {
    let out = '"';
    for (const ch of s) {
        const c = ch.codePointAt(0);
        if (ch === '"') out += '\\"';
        else if (ch === '\\') out += '\\\\';
        else if (ch === '\n') out += '\\n';
        else if (ch === '\t') out += '\\t';
        else if (ch === '\r') out += '\\r';
        else if (c < 0x20 || c === 0x7f) out += '\\x' + c.toString(16).padStart(2, '0');
        else out += ch;
    }
    return out + '"';
}
const str = (s) => (needsQuotes(s) ? quote(s) : s);

function stringify(value, replacer, space) {
    if (replacer !== undefined && replacer !== null) throw new Error('YAML.stringify does not support the replacer argument');
    let indent = '';
    if (typeof space === 'number') indent = ' '.repeat(Math.min(10, Math.max(0, Math.floor(space))));
    else if (typeof space === 'string') indent = space.slice(0, 10);
    const seen = new Map();  // object -> how many times it is reached
    const count = (v) => {
        if (v === null || typeof v !== 'object') return;
        const n = seen.get(v) || 0;
        seen.set(v, n + 1);
        if (n) return;
        for (const k of Object.keys(v)) count(v[k]);
    };
    count(value);
    const anchors = new Map();  // object -> its name, once written
    const skip = (v) => v === undefined || typeof v === 'function' || typeof v === 'symbol';
    const scalar = (v) => {
        if (v === null) return 'null';
        if (typeof v === 'boolean') return String(v);
        if (typeof v === 'number') return Number.isNaN(v) ? '.nan' : v === Infinity ? '.inf' : v === -Infinity ? '-.inf' : Object.is(v, -0) ? '-0' : String(v);
        if (typeof v === 'bigint') throw new Error('YAML.stringify cannot serialize BigInt');
        if (typeof v === 'string') return str(v);
        return null;
    };
    const entries = (v) => (Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.keys(v).map((k) => [k, v[k]])).filter(([, x]) => Array.isArray(v) || !skip(x));
    const anchorFor = (v, name) => {
        if ((seen.get(v) || 0) < 2) return '';
        if (anchors.has(v)) return null;  // an alias
        const a = typeof name === 'string' && /^[A-Za-z0-9_-]+$/.test(name) ? name : 'anchor' + (anchors.size + 1);
        anchors.set(v, a);
        return `&${a} `;
    };
    // Flow style: everything on one line.
    const flow = (v, name) => {
        const s = scalar(v);
        if (s !== null) return s;
        if (skip(v)) return 'null';
        const a = anchorFor(v, name);
        if (a === null) return `*${anchors.get(v)}`;
        const list = entries(v);
        if (Array.isArray(v)) return `${a}[${list.map(([, x]) => (skip(x) ? 'null' : flow(x))).join(',')}]`;
        return `${a}{${list.map(([k, x]) => `${str(k)}: ${flow(x, k)}`).join(',')}}`;
    };
    if (!indent) {
        if (skip(value)) return undefined;
        return flow(value);
    }
    // Block style.
    const block = (v, depth, name) => {
        const pad = indent.repeat(depth);
        const s = scalar(v);
        if (s !== null) return s;
        const a = anchorFor(v, name);
        if (a === null) return `*${anchors.get(v)}`;
        const list = entries(v);
        if (list.length === 0) return a + (Array.isArray(v) ? '[]' : '{}');
        const lines = [];
        for (const [k, x] of list) {
            const head = Array.isArray(v) ? '- ' : `${str(String(k))}: `;
            const xs = skip(x) ? 'null' : scalar(x);
            if (xs !== null) {
                lines.push(pad + head + xs);
            } else if (Array.isArray(v) && x && typeof x === 'object' && entries(x).length && !(seen.get(x) > 1)) {
                // An item that is a collection: its first line after the dash.
                const inner = block(x, depth + 1, k).split('\n');
                lines.push(pad + head + inner[0].slice(indent.length * (depth + 1)));
                for (const l of inner.slice(1)) lines.push(l);
            } else if (Array.isArray(v)) {
                lines.push(pad + head + block(x, depth + 1, k).trimStart());
            } else {
                lines.push(pad + head);
                const inner = block(x, depth + 1, k);
                lines.push(inner.startsWith(indent.repeat(depth + 1)) ? inner : indent.repeat(depth + 1) + inner);
            }
        }
        return (a ? a.trimEnd() + '\n' : '') + lines.join('\n');
    };
    if (skip(value)) return undefined;
    const s = scalar(value);
    if (s !== null) return s;
    return block(value, 0, undefined);
}

module.exports = { parse, stringify };
