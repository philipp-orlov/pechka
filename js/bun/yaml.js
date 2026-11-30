// Bun.YAML (match-bun.md T2-09): parse and stringify as Bun 1.4 does them. Parse: block mappings and sequences, flow
// collections, plain, single- and double-quoted scalars (several lines too), literal and folded block scalars with
// chomping, anchors and aliases (cycles too), the merge key, tags, explicit keys, directives, several documents (an
// array). Plain scalars follow the YAML 1.2 core schema: true/false, null/~, decimal, 0x and 0o numbers, .inf, .nan.
// Errors are SyntaxError("YAML Parse error: ..."). Stringify: flow style without an indent, block style with one.
'use strict';

function syntax(message) { return new SyntaxError('YAML Parse error: ' + message); }
const unexpected = () => syntax('Unexpected token');

const T_EOF = 0, T_DOC_START = 1, T_DOC_END = 2, T_SEQ = 3, T_KEY = 4, T_VALUE = 5, T_COMMA = 6, T_LBRACKET = 7,
    T_RBRACKET = 8, T_LBRACE = 9, T_RBRACE = 10, T_ANCHOR = 11, T_ALIAS = 12, T_TAG = 13, T_DIRECTIVE = 14, T_SCALAR = 15,
    T_RESERVED = 16;
// What a tag does to a scalar.
const TAG_STR = 1, TAG_NUM = 2, TAG_BOOL = 3, TAG_NULL = 4, TAG_OTHER = 5;
// What may start where a node is expected: a block collection, an implicit key.
const F_BLOCK = 1, F_KEY = 2, F_ALL = 3;

const kDecimal = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
const kHex = /^[-+]?0x[0-9a-fA-F]+$/;
const kOctal = /^[-+]?0o[0-7]+$/;

/// A plain scalar's value in the core schema.
function resolvePlain(s) {
    const c = s.charCodeAt(0);
    if ((c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46) {
        if (kDecimal.test(s)) return Number(s);
        if (c !== 46 && s.length > 2) {
            if (kHex.test(s) || kOctal.test(s)) return c === 45 ? -Number(s.slice(1)) : Number(c === 43 ? s.slice(1) : s);
        }
        switch (s) {
            case '.inf': case '.Inf': case '.INF': case '+.inf': case '+.Inf': case '+.INF': return Infinity;
            case '-.inf': case '-.Inf': case '-.INF': return -Infinity;
            case '.nan': case '.NaN': case '.NAN': return NaN;
        }
        return s;
    }
    switch (s) {
        case 'true': case 'True': case 'TRUE': return true;
        case 'false': case 'False': case 'FALSE': return false;
        case 'null': case 'Null': case 'NULL': case '~': return null;
    }
    return s;
}

// Double-quoted escapes with one fixed character.
const kUnescape = [];
kUnescape[48] = '\0'; kUnescape[97] = '\x07'; kUnescape[98] = '\b'; kUnescape[116] = '\t'; kUnescape[9] = '\t';
kUnescape[110] = '\n'; kUnescape[118] = '\v'; kUnescape[102] = '\f'; kUnescape[114] = '\r'; kUnescape[101] = '\x1b';
kUnescape[32] = ' '; kUnescape[34] = '"'; kUnescape[47] = '/'; kUnescape[92] = '\\'; kUnescape[78] = '\x85';
kUnescape[95] = '\xa0'; kUnescape[76] = '\u{2028}'; kUnescape[80] = '\u{2029}';

const isFlowIndicator = (c) => c === 44 || c === 91 || c === 93 || c === 123 || c === 125;
// NaN is the end of the input.
const isBlank = (c) => c === 32 || c === 9 || c === 10 || c !== c;

function keyString(key) { return key === null ? 'null' : String(key); }

function setOwn(obj, k, value) {
    if (k === '__proto__') Object.defineProperty(obj, k, { value, writable: true, enumerable: true, configurable: true });
    else obj[k] = value;
}

/// The merge key: Bun adds the source's properties last to first and keeps the properties that exist.
function mergeInto(obj, source) {
    if (Array.isArray(source)) {
        for (let i = 0; i < source.length; i++) {
            const item = source[i];
            if (item !== null && typeof item === 'object' && !Array.isArray(item)) mergeInto(obj, item);
        }
        return;
    }
    const keys = Object.keys(source);
    for (let i = keys.length - 1; i >= 0; i--) {
        const k = keys[i];
        if (!Object.prototype.hasOwnProperty.call(obj, k)) setOwn(obj, k, source[k]);
    }
}

function setKey(obj, key, value) {
    const k = typeof key === 'string' ? key : keyString(key);
    if (k === '<<' && value !== null && typeof value === 'object') mergeInto(obj, value);
    else setOwn(obj, k, value);
}

class Parser {
    constructor(text) {
        this.s = text;
        this.n = text.length;
        this.line = 0;
        this.lineStart = 0;
        this.lineIndent = 0;
        this.fresh = true;        // the next token is the first of its line
        this.zone = true;         // white space here is indentation: a tab is recorded
        this.sawTab = false;
        this.json = false;        // in a flow collection, after a quoted scalar or a closing bracket: ':' is a value mark
        this.flow = 0;
        this.blockIndent = -1;    // the column of the innermost block collection
        this.tk = T_EOF;
        this.tkLine = 0;
        this.tkCol = 0;
        this.tkTab = false;
        this.val = null;          // a scalar's text, an anchor's or alias's name
        this.plain = false;       // the scalar is plain and on one line: its type is resolved
        this.tagKind = 0;
        this.anchors = new Map();
        this.handles = null;
        this.explicitCol = -1;    // the column of the '?' whose key is read
        this.closeLine = 0;       // the line of the last closing bracket
        this.pos = this.bol(text.charCodeAt(0) === 0xfeff ? 1 : 0);
        if (this.pos > 0 && text.charCodeAt(0) === 0xfeff) { this.lineStart = 1; this.lineIndent = this.pos - 1; }
    }

    // ---- scanner ----
    /// A line starts at p: the position after its indentation.
    bol(p) {
        const s = this.s;
        this.lineStart = p;
        while (s.charCodeAt(p) === 32) p++;
        this.lineIndent = p - this.lineStart;
        this.fresh = true;
        this.zone = true;
        this.sawTab = false;
        return p;
    }
    isMarker(p, c) {
        const s = this.s;
        return s.charCodeAt(p) === c && s.charCodeAt(p + 1) === c && s.charCodeAt(p + 2) === c && isBlank(s.charCodeAt(p + 3));
    }

    next() {
        const s = this.s, n = this.n;
        let p = this.pos;
        const json = this.json;
        this.json = false;
        let c;
        for (;;) {
            if (p >= n) {
                this.pos = p;
                this.tk = T_EOF;
                this.tkLine = this.line;
                this.tkCol = p - this.lineStart;
                return;
            }
            c = s.charCodeAt(p);
            if (c === 32) p++;
            else if (c === 10) { p = this.bol(p + 1); this.line++; }
            else if (c === 9) { if (this.zone) this.sawTab = true; p++; }
            else if (c === 35) {
                if (p !== this.lineStart) {
                    const d = s.charCodeAt(p - 1);
                    if (d !== 32 && d !== 9) throw syntax('Unexpected character');
                }
                p = s.indexOf('\n', p);
                if (p < 0) p = n;
            } else break;
        }
        const col = p - this.lineStart;
        this.tkLine = this.line;
        this.tkCol = col;
        this.tkTab = this.sawTab;
        if (this.fresh) {
            if (this.flow > 0) {
                if (this.lineIndent <= this.blockIndent && c !== 93 && c !== 125) throw unexpected();
            } else if (this.sawTab && this.blockIndent >= 0 && this.lineIndent <= this.blockIndent) {
                throw syntax('Tab characters cannot be used as indentation');
            }
            this.fresh = false;
        }
        const zone = this.zone;
        this.zone = false;
        const d = s.charCodeAt(p + 1);
        switch (c) {
            case 45:  // -
                if (col === 0 && this.isMarker(p, 45)) { this.tk = T_DOC_START; this.pos = p + 3; return; }
                if (isBlank(d) || (this.flow > 0 && isFlowIndicator(d))) return this.indicator(T_SEQ, p, zone);
                break;
            case 46:  // .
                if (col === 0 && this.isMarker(p, 46)) { this.tk = T_DOC_END; this.pos = p + 3; return; }
                break;
            case 63:  // ?
                if (isBlank(d) || (this.flow > 0 && isFlowIndicator(d))) return this.indicator(T_KEY, p, zone);
                break;
            case 58:  // :
                if (isBlank(d) || (this.flow > 0 && (json || isFlowIndicator(d)))) {
                    this.tk = T_VALUE; this.pos = p + 1; this.zone = zone;
                    return;
                }
                break;
            case 44:
                if (this.flow > 0) { this.tk = T_COMMA; this.pos = p + 1; return; }
                break;
            case 91: this.flow++; this.tk = T_LBRACKET; this.pos = p + 1; return;
            case 123: this.flow++; this.tk = T_LBRACE; this.pos = p + 1; return;
            case 93: case 125:
                if (this.flow > 0) { this.flow--; this.json = this.flow > 0; }
                this.tk = c === 93 ? T_RBRACKET : T_RBRACE; this.pos = p + 1;
                return;
            case 38: case 42: {  // & *
                let e = p + 1;
                for (; e < n; e++) {
                    const x = s.charCodeAt(e);
                    if (x === 32 || x === 9 || x === 10 || isFlowIndicator(x)) break;
                }
                if (e === p + 1 || (this.flow === 0 && e < n && isFlowIndicator(s.charCodeAt(e)))) {
                    throw syntax(e >= n ? 'Unexpected EOF' : 'Unexpected character');
                }
                this.val = s.slice(p + 1, e);
                this.tk = c === 38 ? T_ANCHOR : T_ALIAS; this.pos = e;
                return;
            }
            case 33: return this.tag(p);
            case 124: case 62:
                if (this.flow > 0) { this.tk = T_RESERVED; this.pos = p + 1; return; }
                return this.blockScalar(p, c === 62);
            case 34: case 39: return this.quoted(p, c);
            case 37: this.tk = T_DIRECTIVE; this.pos = p; return;
            case 64: case 96: this.tk = T_RESERVED; this.pos = p + 1; return;
        }
        this.scanPlain(p);
    }

    /// '-' and '?': the white space after them is indentation too.
    indicator(tk, p, zone) {
        if (this.sawTab && this.flow === 0) throw syntax('Tab characters cannot be used as indentation');
        this.tk = tk; this.pos = p + 1; this.zone = zone;
    }

    tag(p) {
        const s = this.s, n = this.n;
        let e = p + 1;
        let kind = TAG_OTHER;
        const c = s.charCodeAt(e);
        if (c === 60) {  // !<verbatim>
            e = s.indexOf('>', e);
            if (e < 0) throw syntax('Unexpected EOF');
            if (e === p + 2) throw syntax('Unexpected character');
            e++;
        } else {
            let bang = -1;
            for (; e < n; e++) {
                const x = s.charCodeAt(e);
                if (x === 32 || x === 9 || x === 10 || isFlowIndicator(x)) break;
                if (x > 126 || x < 33) throw syntax('Unexpected character');
                if (x === 33 && bang < 0) bang = e;
            }
            if (e === p + 1) kind = TAG_STR;  // the non-specific tag
            else if (c === 58) throw syntax('Unexpected character');
            else if (bang === p + 1) {
                if (e === p + 2) throw syntax(e >= n ? 'Unexpected EOF' : 'Unexpected character');
                switch (s.slice(p + 2, e)) {
                    case 'str': kind = TAG_STR; break;
                    case 'int': case 'float': kind = TAG_NUM; break;
                    case 'bool': kind = TAG_BOOL; break;
                    case 'null': kind = TAG_NULL; break;
                }
            } else if (bang > 0 && (this.handles === null || !this.handles.has(s.slice(p, bang + 1)))) {
                throw syntax('Unresolved tag handle');
            }
        }
        this.tagKind = kind;
        this.tk = T_TAG; this.pos = e;
    }

    /// Plain text up to ': ', ' #' or the line's end; in a flow collection also up to ',[]{}'. Lines that are indented more
    /// than the block continue the scalar.
    scanPlain(p) {
        const s = this.s, n = this.n, flow = this.flow > 0, bi = this.blockIndent;
        let out = null;
        let sep = '';
        let start = p, end = p;
        let line = this.line, lineStart = this.lineStart, lineIndent = this.lineIndent;
        for (;;) {
            let c = 0;
            while (p < n) {
                c = s.charCodeAt(p);
                if (c === 10) break;
                if (c === 32 || c === 9) { p++; continue; }
                if (c === 58) {
                    const d = s.charCodeAt(p + 1);
                    if (isBlank(d) || (flow && isFlowIndicator(d))) break;
                } else if (c === 35) {
                    if (p > start) { const d = s.charCodeAt(p - 1); if (d === 32 || d === 9) break; }
                } else if (flow && isFlowIndicator(c)) break;
                end = ++p;
            }
            if (end === start) {
                // The line cannot continue the scalar: the scalar ended on the line before.
                this.line = line; this.lineStart = lineStart; this.lineIndent = lineIndent;
                break;
            }
            out = out === null ? s.slice(start, end) : out + sep + s.slice(start, end);
            this.pos = end;
            if (p >= n || c !== 10) break;
            // The next line with content.
            let q = p, breaks = 0, ls = 0, r = 0;
            for (;;) {
                q++; breaks++;
                ls = q;
                while (s.charCodeAt(q) === 32) q++;
                r = q;
                while (r < n && (s.charCodeAt(r) === 32 || s.charCodeAt(r) === 9)) r++;
                if (r < n && s.charCodeAt(r) === 10) { q = r; continue; }
                break;
            }
            if (r >= n || q - ls <= bi || s.charCodeAt(r) === 35) break;
            if (r === ls && (this.isMarker(r, 45) || this.isMarker(r, 46))) break;
            line = this.line; lineStart = this.lineStart; lineIndent = this.lineIndent;
            this.line += breaks; this.lineStart = ls; this.lineIndent = q - ls;
            sep = breaks === 1 ? ' ' : '\n'.repeat(breaks - 1);
            p = start = end = r;
        }
        this.val = out;
        this.plain = this.line === this.tkLine;
        this.tk = T_SCALAR;
    }

    quoted(p, q) {
        const s = this.s, n = this.n, bi = this.blockIndent;
        let out = '';
        let start = ++p;
        for (;;) {
            if (p >= n) throw syntax('Unexpected EOF');
            const c = s.charCodeAt(p);
            if (c === q) {
                if (q === 39 && s.charCodeAt(p + 1) === 39) { out += s.slice(start, p + 1); p += 2; start = p; continue; }
                out += s.slice(start, p);
                p++;
                break;
            }
            if (c === 10) {
                // A line break folds: the white space around it goes, one break is a space.
                let e = p;
                while (e > start && (s.charCodeAt(e - 1) === 32 || s.charCodeAt(e - 1) === 9)) e--;
                out += s.slice(start, e);
                const breaks = this.quotedBreak(p, bi);
                p = this.pos;
                out += breaks === 1 ? ' ' : '\n'.repeat(breaks - 1);
                start = p;
                continue;
            }
            if (c === 92 && q === 34) {
                out += s.slice(start, p);
                const e = s.charCodeAt(p + 1);
                if (e !== e) throw syntax('Unexpected EOF');
                const fixed = kUnescape[e];
                if (fixed !== undefined) { out += fixed; p += 2; }
                else if (e === 10) { this.quotedBreak(p + 1, bi); p = this.pos; }
                else if (e === 120) { out += String.fromCharCode(this.hex(p + 2, 2)); p += 4; }
                else if (e === 117) {
                    let cp = this.hex(p + 2, 4);
                    p += 6;
                    if (cp >= 0xd800 && cp <= 0xdfff) {
                        // Only a pair of escapes can make a surrogate pair.
                        if (cp > 0xdbff || s.charCodeAt(p) !== 92 || s.charCodeAt(p + 1) !== 117) throw syntax('Unexpected character');
                        const low = this.hex(p + 2, 4);
                        if (low < 0xdc00 || low > 0xdfff) throw syntax('Unexpected character');
                        out += String.fromCharCode(cp, low);
                        p += 6;
                    } else out += String.fromCharCode(cp);
                } else if (e === 85) {
                    const cp = this.hex(p + 2, 8);
                    if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) throw syntax('Unexpected character');
                    out += String.fromCodePoint(cp);
                    p += 10;
                } else throw syntax('Unexpected character');
                start = p;
                continue;
            }
            p++;
        }
        this.pos = p;
        this.val = out;
        this.plain = false;
        this.tk = T_SCALAR;
        this.json = this.flow > 0;
    }
    /// In a quoted scalar at a line break: moves to the next line with content, which the block's indent must allow.
    /// Returns the number of breaks.
    quotedBreak(p, bi) {
        const s = this.s, n = this.n;
        let breaks = 0;
        for (;;) {
            p++; breaks++;
            const ls = p;
            while (s.charCodeAt(p) === 32) p++;
            const indent = p - ls;
            while (s.charCodeAt(p) === 32 || s.charCodeAt(p) === 9) p++;
            if (s.charCodeAt(p) === 10) continue;
            if (p >= n) throw syntax('Unexpected EOF');
            if (indent <= bi) throw syntax('Unexpected character');
            if (p === ls) {
                if (this.isMarker(p, 45)) throw syntax('Unexpected document start');
                if (this.isMarker(p, 46)) throw syntax('Unexpected document end');
            }
            this.line += breaks; this.lineStart = ls; this.lineIndent = indent;
            this.pos = p;
            return breaks;
        }
    }
    hex(p, count) {
        let v = 0;
        for (let i = 0; i < count; i++) {
            const c = this.s.charCodeAt(p + i);
            let d;
            if (c >= 48 && c <= 57) d = c - 48;
            else if (c >= 97 && c <= 102) d = c - 87;
            else if (c >= 65 && c <= 70) d = c - 55;
            else throw syntax(c !== c ? 'Unexpected EOF' : 'Unexpected character');
            v = v * 16 + d;
        }
        return v;
    }

    blockScalar(p, folded) {
        const s = this.s, n = this.n, bi = this.blockIndent;
        let chomp = 0, indent = -1;
        p++;
        for (;;) {
            const c = s.charCodeAt(p);
            if ((c === 43 || c === 45) && chomp === 0) chomp = c === 43 ? 1 : -1;
            else if (c >= 49 && c <= 57 && indent < 0) indent = (bi < 0 ? 0 : bi) + c - 48;
            else break;
            p++;
        }
        const afterHeader = p;
        while (s.charCodeAt(p) === 32 || s.charCodeAt(p) === 9) p++;
        if (p < n) {
            const c = s.charCodeAt(p);
            if (c === 35 && p > afterHeader) { p = s.indexOf('\n', p); if (p < 0) p = n; }
            else if (c !== 10) throw syntax('Unexpected character');
        }
        let out = '';
        let empty = 0;          // empty lines since the last line with content
        let content = false, more = false;
        let lines = 0;
        let ls = p < n ? p + 1 : n;
        if (p < n) lines = 1;
        while (ls < n) {
            let q = ls;
            while (s.charCodeAt(q) === 32) q++;
            let le = s.indexOf('\n', q);
            if (le < 0) le = n;
            const spaces = q - ls;
            if (q === le) {
                // Only spaces: an empty line, or content when it is longer than the indent.
                if (indent < 0 || spaces <= indent) {
                    if (indent < 0 && spaces > empty && !content) this.maxBlank = Math.max(this.maxBlank | 0, spaces);
                    empty++;
                    ls = le + 1; lines++;
                    if (le >= n) { lines--; ls = n; }
                    continue;
                }
            } else {
                if (indent < 0) {
                    if (spaces <= bi) {
                        if (s.charCodeAt(q) === 9) throw syntax('Tab characters cannot be used as indentation');
                        break;
                    }
                    if ((this.maxBlank | 0) > spaces) throw syntax('Unexpected character');
                    indent = spaces;
                }
                if (spaces < indent) break;
                if (indent === 0 && (this.isMarker(ls, 45) || this.isMarker(ls, 46))) break;
            }
            const text = s.slice(ls + indent, le);
            const c0 = text.charCodeAt(0);
            if (folded) {
                if (c0 === 32 || c0 === 9) { more = true; out += '\n'.repeat(content ? 1 + empty : empty); }
                else if (more) { more = false; out += '\n'.repeat(empty + 1); }
                else if (empty === 0) { if (content) out += ' '; }
                else out += '\n'.repeat(empty);
            } else out += '\n'.repeat(content ? 1 + empty : empty);
            out += text;
            content = true;
            empty = 0;
            if (le >= n) { ls = n; break; }
            ls = le + 1; lines++;
        }
        this.maxBlank = 0;
        if (chomp === 1) out += '\n'.repeat(content ? 1 + empty : empty);
        else if (chomp === 0 && content) out += '\n';
        this.line += lines;
        this.pos = this.bol(ls);
        this.val = out;
        this.plain = false;
        this.tk = T_SCALAR;
    }

    // ---- documents ----
    stream() {
        const docs = [];
        this.next();
        for (;;) {
            if (this.anchors.size) this.anchors = new Map();
            this.handles = null;
            let directive = false;
            while (this.tk === T_DIRECTIVE && this.tkCol === 0) { this.directive(); directive = true; }
            let line = -1;
            if (this.tk === T_DOC_START) { line = this.tkLine; this.next(); }
            else if (directive) throw unexpected();
            docs.push(this.node(-1, line, 0, false));
            if (this.tk === T_DOC_END) {
                do {
                    line = this.tkLine;
                    this.next();
                    if (this.tk !== T_EOF && this.tkLine === line) throw unexpected();
                } while (this.tk === T_DOC_END);
            } else if (this.tk !== T_EOF && this.tk !== T_DOC_START) throw unexpected();
            if (this.tk === T_EOF) break;
        }
        return docs.length === 1 ? docs[0] : docs;
    }
    directive() {
        const s = this.s;
        let end = s.indexOf('\n', this.pos);
        if (end < 0) end = this.n;
        const words = s.slice(this.pos + 1, end).split(/[ \t]+/);
        if (words[0] === '') throw syntax('Unexpected character');
        if (words[0] === 'TAG' && words.length > 1) (this.handles || (this.handles = new Set())).add(words[1]);
        this.pos = end;
        this.next();
    }

    // ---- nodes ----
    /// A node of the block with the indent \`parent\`. \`line\`: the line of the mark before it (-, ?, :, ---); on that line
    /// only \`flags\` may start, on a later line the node must be indented more than the parent. \`seqOk\`: a sequence may
    /// start at the parent's column (the value of a mapping key).
    node(parent, line, flags, seqOk) {
        let t = this.tk;
        if (this.tkLine !== line) {
            if (this.tkCol <= parent && !(seqOk && t === T_SEQ && this.tkCol === parent)) return null;
            flags = F_ALL;
        }
        let anchor = null, tag = 0;
        let propLine = -1, propCol = 0, propTab = false;
        while (t === T_ANCHOR || t === T_TAG) {
            if (t === T_ANCHOR) {
                if (anchor !== null) throw syntax('Multiple anchors');
                anchor = this.val;
            } else {
                if (tag !== 0) throw syntax('Multiple tags');
                tag = this.tagKind;
            }
            const l = this.tkLine;
            if (propLine !== l) { propLine = l; propCol = this.tkCol; propTab = this.tkTab; }
            this.next();
            t = this.tk;
            if (this.tkLine !== l) {
                if (this.tkCol <= parent && !(seqOk && t === T_SEQ && this.tkCol === parent)) { t = T_EOF; break; }
                flags = F_ALL;
            } else flags &= ~F_BLOCK;
        }
        // Properties on the line of an implicit key belong to the key, not to the mapping.
        const sameLine = propLine === this.tkLine;
        const col = sameLine ? propCol : this.tkCol;
        const tab = sameLine ? propTab : this.tkTab;
        let v;
        switch (t) {
            case T_SCALAR: {
                const text = this.val, plain = this.plain, end = this.line;
                line = this.tkLine;
                this.next();
                if (this.tk === T_VALUE && (flags & F_KEY) !== 0 && this.isKey(line, end, col)) {
                    v = plain ? scalarValue(text, sameLine ? tag : 0) : text;
                    return this.implicitMap(col, tab, sameLine, anchor, v);
                }
                v = plain ? scalarValue(text, tag) : text;
                break;
            }
            case T_ALIAS:
                if (anchor !== null || tag !== 0) throw unexpected();
                if (!this.anchors.has(this.val)) throw syntax('Unresolved alias');
                v = this.anchors.get(this.val);
                line = this.tkLine;
                this.next();
                if (this.tk === T_VALUE && (flags & F_KEY) !== 0 && this.tkLine === line) return this.implicitMap(col, tab, true, null, v);
                return v;
            case T_LBRACKET: case T_LBRACE:
                line = this.tkLine;
                v = t === T_LBRACKET ? this.flowSeq(anchor) : this.flowMap(anchor);
                if (this.tk === T_VALUE && (flags & F_KEY) !== 0 && this.isKey(line, this.closeLine, col)) {
                    return this.implicitMap(col, tab, sameLine, anchor, v);
                }
                return v;
            case T_SEQ:
                if ((flags & F_BLOCK) === 0) throw unexpected();
                return this.blockSeq(this.tkCol, anchor);
            case T_KEY:
                if ((flags & F_BLOCK) === 0) throw unexpected();
                return this.blockMap(this.tkCol, anchor, false, null);
            case T_VALUE:
                v = tag === TAG_STR ? '' : null;
                if ((flags & F_KEY) !== 0) return this.implicitMap(col, tab, sameLine, anchor, v);
                break;
            case T_DIRECTIVE: case T_RESERVED:
                throw unexpected();
            default:
                v = tag === TAG_STR ? '' : null;
        }
        if (anchor !== null) this.anchors.set(anchor, v);
        return v;
    }

    /// The token is ':' after a node that started on the line `start`, ended on the line `end`, at the column `col`.
    /// False: the ':' belongs to the '?' above.
    isKey(start, end, col) {
        if (this.tkLine === start) return true;
        if (this.explicitCol >= 0) {
            if (this.tkCol === this.explicitCol) return false;
            throw unexpected();
        }
        if (this.tkLine === end && this.lineIndent < col) throw unexpected();
        throw syntax('Multiline implicit key');
    }

    implicitMap(col, tab, sameLine, anchor, key) {
        if (tab) throw syntax('Tab characters cannot be used as indentation');
        if (anchor !== null && sameLine) { this.anchors.set(anchor, key); anchor = null; }
        return this.blockMap(col, anchor, true, key);
    }

    blockSeq(indent, anchor) {
        const out = [];
        if (anchor !== null) this.anchors.set(anchor, out);
        const saved = this.blockIndent;
        this.blockIndent = indent;
        while (this.tk === T_SEQ && this.tkCol === indent) {
            const line = this.tkLine;
            this.next();
            out.push(this.node(indent, line, F_ALL, false));
        }
        this.blockIndent = saved;
        return out;
    }

    /// \`implicit\`: \`key\` is read and the token is its ':'. If not, the token is '?'.
    blockMap(indent, anchor, implicit, key) {
        const out = {};
        if (anchor !== null) this.anchors.set(anchor, out);
        const saved = this.blockIndent;
        this.blockIndent = indent;
        for (;;) {
            let value;
            let line = this.tkLine;
            this.next();
            if (implicit) value = this.node(indent, line, 0, true);
            else {
                const explicit = this.explicitCol;
                this.explicitCol = indent;
                key = this.node(indent, line, F_ALL, true);
                if (this.tk === T_VALUE && this.tkCol === indent) {
                    line = this.tkLine;
                    this.next();
                    value = this.node(indent, line, F_ALL, true);
                } else value = null;
                this.explicitCol = explicit;
            }
            setKey(out, key, value);
            const t = this.tk;
            if (t === T_EOF || t === T_DOC_START || t === T_DOC_END || this.tkCol < indent) break;
            if (this.tkCol > indent) throw unexpected();
            if (t === T_KEY) { implicit = false; continue; }
            implicit = true;
            if (t === T_VALUE) { key = null; continue; }
            key = this.simpleKey();
        }
        this.blockIndent = saved;
        return out;
    }

    /// An implicit key after the first one of its mapping. The token after it is its ':'.
    simpleKey() {
        const line = this.tkLine;
        if (this.tkTab) throw syntax('Tab characters cannot be used as indentation');
        let anchor = null, tag = 0;
        let t = this.tk;
        while (t === T_ANCHOR || t === T_TAG) {
            if (t === T_ANCHOR) {
                if (anchor !== null) throw syntax('Multiple anchors');
                anchor = this.val;
            } else {
                if (tag !== 0) throw syntax('Multiple tags');
                tag = this.tagKind;
            }
            this.next();
            t = this.tk;
        }
        let v;
        if (t === T_SCALAR) {
            v = this.plain ? scalarValue(this.val, tag) : this.val;
            this.next();
        } else if (t === T_ALIAS) {
            if (anchor !== null || tag !== 0) throw unexpected();
            if (!this.anchors.has(this.val)) throw syntax('Unresolved alias');
            v = this.anchors.get(this.val);
            this.next();
        } else if (t === T_LBRACKET) v = this.flowSeq(anchor);
        else if (t === T_LBRACE) v = this.flowMap(anchor);
        else if (t === T_VALUE && this.tkLine === line) v = tag === TAG_STR ? '' : null;
        else throw unexpected();
        if (anchor !== null) this.anchors.set(anchor, v);
        if (this.tk !== T_VALUE) throw unexpected();
        if (this.tkLine !== line) throw syntax('Multiline implicit key');
        return v;
    }

    // ---- flow collections ----
    flowSeq(anchor) {
        const out = [];
        if (anchor !== null) this.anchors.set(anchor, out);
        this.next();
        for (;;) {
            let t = this.tk;
            if (t === T_RBRACKET) break;
            if (t === T_COMMA) throw unexpected();
            let key, pair = false;
            if (t === T_KEY) {
                this.next();
                key = this.flowNode();
                pair = true;
            } else {
                const line = this.tkLine;
                key = this.flowNode();
                if (this.tk === T_VALUE) {
                    if (this.tkLine !== line) throw syntax('Multiline implicit key');
                    pair = true;
                }
            }
            if (pair) {
                const item = {};
                let value = null;
                if (this.tk === T_VALUE) { this.next(); value = this.flowNode(); }
                setKey(item, key, value);
                out.push(item);
            } else out.push(key);
            t = this.tk;
            if (t === T_COMMA) {
                this.next();
                if (this.tk === T_COMMA) throw unexpected();
            } else if (t !== T_RBRACKET) throw unexpected();
        }
        this.closeLine = this.tkLine;
        this.next();
        return out;
    }
    flowMap(anchor) {
        const out = {};
        if (anchor !== null) this.anchors.set(anchor, out);
        this.next();
        for (;;) {
            let t = this.tk;
            if (t === T_RBRACE) break;
            if (t === T_COMMA) throw unexpected();
            if (t === T_KEY) this.next();
            const key = this.flowNode();
            let value = null;
            if (this.tk === T_VALUE) { this.next(); value = this.flowNode(); }
            setKey(out, key, value);
            t = this.tk;
            if (t === T_COMMA) {
                this.next();
                if (this.tk === T_COMMA) throw unexpected();
            } else if (t !== T_RBRACE) throw unexpected();
        }
        this.closeLine = this.tkLine;
        this.next();
        return out;
    }
    /// A node in a flow collection; null when ',', ':' or the closing bracket is next.
    flowNode() {
        let anchor = null, tag = 0;
        let t = this.tk;
        while (t === T_ANCHOR || t === T_TAG) {
            if (t === T_ANCHOR) {
                if (anchor !== null) throw syntax('Multiple anchors');
                anchor = this.val;
            } else {
                if (tag !== 0) throw syntax('Multiple tags');
                tag = this.tagKind;
            }
            this.next();
            t = this.tk;
        }
        let v;
        switch (t) {
            case T_SCALAR:
                v = this.plain ? scalarValue(this.val, tag) : this.val;
                this.next();
                break;
            case T_ALIAS:
                if (anchor !== null || tag !== 0) throw unexpected();
                if (!this.anchors.has(this.val)) throw syntax('Unresolved alias');
                v = this.anchors.get(this.val);
                this.next();
                return v;
            case T_LBRACKET: return this.flowSeq(anchor);
            case T_LBRACE: return this.flowMap(anchor);
            case T_VALUE: case T_COMMA: case T_RBRACKET: case T_RBRACE:
                v = tag === TAG_STR ? '' : null;
                break;
            default:
                throw unexpected();
        }
        if (anchor !== null) this.anchors.set(anchor, v);
        return v;
    }
}

/// A plain scalar on one line under a tag.
function scalarValue(text, tag) {
    if (tag === 0) return resolvePlain(text);
    if (tag === TAG_STR || tag === TAG_OTHER) return text;
    const v = resolvePlain(text);
    if (tag === TAG_NUM ? typeof v === 'number' : tag === TAG_BOOL ? typeof v === 'boolean' : v === null) return v;
    return text;
}

function parse(input) {
    let text;
    if (typeof input === 'string') text = input;
    else if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) text = Buffer.from(input.buffer || input, input.byteOffset || 0, input.byteLength).toString();
    else text = `${input}`;
    if (text.indexOf('\r') >= 0) text = text.replace(/\r\n?/g, '\n');
    return new Parser(text).stream();
}

// ---- stringify ----
const kKeywords = new Set(['~']);
for (const word of ['true', 'false', 'null', 'yes', 'no', 'on', 'off', 'y', 'n']) {
    kKeywords.add(word); kKeywords.add(word.toUpperCase()); kKeywords.add(word[0].toUpperCase() + word.slice(1));
}
const kNumberChars = /^[0-9.eE+-]+$/;
const kHexLike = /^\+?0[xX][0-9a-fA-F-]+$/;
const kOctalLike = /^\+?0[oO][0-9eE+-]+$/;
const kSpecialFloat = /^(?:[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;

/// Bun quotes what could read as a number: number characters with at most one '.', one exponent and one '-'.
function numberLike(s) {
    let c = s.charCodeAt(0);
    if (!((c >= 48 && c <= 57) || c === 43 || c === 46)) return false;
    if (!kNumberChars.test(s)) return kHexLike.test(s) || kOctalLike.test(s) ? s.indexOf('-') === s.lastIndexOf('-') : kSpecialFloat.test(s);
    if (s === '+') return false;
    let dots = 0, exps = 0, minus = 0;
    for (let i = 0; i < s.length; i++) {
        c = s.charCodeAt(i);
        if (c === 46) dots++;
        else if (c === 101 || c === 69) exps++;
        else if (c === 45) minus++;
    }
    return dots <= 1 && exps <= 1 && minus <= 1;
}

function needsQuotes(s) {
    const n = s.length;
    if (n === 0) return true;
    let c = s.charCodeAt(0);
    switch (c) {
        case 32: case 38: case 42: case 63: case 124: case 45: case 60: case 62: case 33: case 37: case 64: case 58:
        case 0xfeff:
            return true;
    }
    if (s.charCodeAt(n - 1) === 32) return true;
    for (let i = 0; i < n; i++) {
        c = s.charCodeAt(i);
        if (c < 32) return true;
        switch (c) {
            case 35: case 44: case 91: case 93: case 123: case 125: case 96: case 34: case 39: case 0x7f: case 0x85:
            case 0xa0: case 0x2028: case 0x2029:
                return true;
            case 58: {
                const d = s.charCodeAt(i + 1);
                if (d === 32 || d !== d) return true;
                break;
            }
            case 45: case 46:
                // A document mark.
                if (s.charCodeAt(i + 1) === c && s.charCodeAt(i + 2) === c) {
                    const d = s.charCodeAt(i + 3);
                    if (d === 32 || d !== d) return true;
                }
                break;
        }
    }
    return (n <= 5 && kKeywords.has(s)) || numberLike(s);
}

const kEscape = [];
kEscape[0] = '\\0'; kEscape[7] = '\\a'; kEscape[8] = '\\b'; kEscape[9] = '\\t'; kEscape[10] = '\\n'; kEscape[11] = '\\v';
kEscape[12] = '\\f'; kEscape[13] = '\\r'; kEscape[27] = '\\e'; kEscape[34] = '\\"'; kEscape[92] = '\\\\';
kEscape[0x85] = '\\N'; kEscape[0xa0] = '\\_';

function quote(s) {
    let out = '"';
    let start = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        let e;
        if (c < 0xa1) {
            e = kEscape[c];
            if (e === undefined) {
                if (c >= 32 && c !== 0x7f) continue;
                e = '\\x' + (c < 16 ? '0' : '') + c.toString(16);
            }
        } else if (c === 0x2028) e = '\\L';
        else if (c === 0x2029) e = '\\P';
        else continue;
        out += s.slice(start, i) + e;
        start = i + 1;
    }
    return out + s.slice(start) + '"';
}
const str = (s) => (needsQuotes(s) ? quote(s) : s);
// Keys repeat: their text is kept.
const kKeyText = new Map();
function keyText(k) {
    let t = kKeyText.get(k);
    if (t === undefined) {
        t = str(k);
        if (kKeyText.size < 4096 && k.length < 64) kKeyText.set(k, t);
    }
    return t;
}

function numberText(v) {
    if (v !== v) return '.nan';
    if (v === Infinity) return '.inf';
    if (v === -Infinity) return '-.inf';
    return v === 0 && 1 / v < 0 ? '-0' : String(v);
}

const kObjectProto = Object.prototype;
/// The object is a String, Number, Boolean or BigInt object. Arrays and plain objects take the short way.
function isBoxed(v) {
    if (Array.isArray(v)) return false;
    const proto = Object.getPrototypeOf(v);
    if (proto === kObjectProto || proto === null) return false;
    return v instanceof String || v instanceof Number || v instanceof Boolean || v instanceof BigInt;
}

const kAnchorName = /^[A-Za-z0-9_.-]+$/;
// Bun makes names of this form; a key of this form gets a made name.
const kMadeName = /^(?:item|value|root)\d+$/;

function stringify(value, replacer, space) {
    if (replacer !== undefined && replacer !== null) throw new Error('YAML.stringify does not support the replacer argument');
    let indent = '';
    if (space instanceof Number || space instanceof String) space = space.valueOf();
    if (typeof space === 'number') { if (space >= 1) indent = ' '.repeat(Math.min(10, Math.floor(space))); }
    else if (typeof space === 'string') indent = space.slice(0, 10);

    /// The text of a value that is not a collection; null for a collection, undefined for a value that is left out.
    const scalar = (v) => {
        if (typeof v === 'string') return str(v);
        switch (typeof v) {
            case 'number': return numberText(v);
            case 'boolean': return v ? 'true' : 'false';
            case 'undefined': case 'function': case 'symbol': return undefined;
            case 'bigint': throw new Error('YAML.stringify cannot serialize BigInt');
        }
        if (v === null) return 'null';
        if (!isBoxed(v)) return null;
        if (v instanceof String) return str(String(v));
        if (v instanceof Number) return numberText(Number(v));
        if (v instanceof Boolean) return v.valueOf() ? 'true' : 'false';
        if (v instanceof BigInt) throw new Error('YAML.stringify cannot serialize BigInt');
        return null;
    };

    // First pass: an object that is reached twice gets an anchor. Its name comes from where it was first found.
    const seen = new Map();      // object -> the name hint of its first place
    const anchors = new Map();   // object -> anchor name
    const names = new Map([['root', 1]]);  // base name -> how many times it is used; the top value owns 'root'
    let items = 0, values = 0;
    const visit = (v, hint) => {
        if (v === null || typeof v !== 'object' || isBoxed(v)) return;
        if (seen.has(v)) {
            if (!anchors.has(v)) {
                let name = seen.get(v);
                if (name === null) name = 'item' + items++;
                else if (!kAnchorName.test(name) || kMadeName.test(name)) name = 'value' + values++;
                else if (v !== value) {
                    const used = names.get(name) || 0;
                    names.set(name, used + 1);
                    if (used) name += used;
                }
                anchors.set(v, name);
            }
            return;
        }
        seen.set(v, hint);
        if (Array.isArray(v)) for (let i = 0; i < v.length; i++) visit(v[i], null);
        else for (const k of Object.keys(v)) visit(v[k], k);
    };
    visit(value, 'root');
    const written = anchors.size ? new Set() : null;
    /// '' with no anchor, '*name' for an alias, '&name' at the first place.
    const mark = (v) => {
        if (written === null) return '';
        const name = anchors.get(v);
        if (name === undefined) return '';
        if (written.has(v)) return '*' + name;
        written.add(v);
        return '&' + name;
    };

    const flow = (v) => {
        const m = mark(v);
        if (m.charCodeAt(0) === 42) return m;
        let out = m === '' ? '' : m + ' ';
        let first = true;
        if (Array.isArray(v)) {
            out += '[';
            for (let i = 0; i < v.length; i++) {
                let t = scalar(v[i]);
                if (t === undefined) continue;
                if (t === null) t = flow(v[i]);
                out += first ? t : ',' + t;
                first = false;
            }
            return out + ']';
        }
        out += '{';
        const keys = Object.keys(v);
        for (let i = 0; i < keys.length; i++) {
            const x = v[keys[i]];
            let t = scalar(x);
            if (t === undefined) continue;
            if (t === null) t = flow(x);
            out += (first ? '' : ',') + keyText(keys[i]) + ': ' + t;
            first = false;
        }
        return out + '}';
    };

    const top = scalar(value);
    if (top !== null) return top;
    if (indent === '') return flow(value);

    let out = '';
    const skipped = (x) => { const t = typeof x; return t === 'undefined' || t === 'function' || t === 'symbol'; };
    /// No entry of the collection is written.
    const isEmpty = (v) => {
        if (Array.isArray(v)) {
            for (let i = 0; i < v.length; i++) if (!skipped(v[i])) return false;
        } else {
            const keys = Object.keys(v);
            for (let i = 0; i < keys.length; i++) if (!skipped(v[keys[i]])) return false;
        }
        return true;
    };
    /// Writes a collection's lines. The first line has no prefix: the caller wrote what is before it. `ind` is the
    /// indent of the depth, `pad` the spaces of the dashes above.
    const block = (v, ind, pad) => {
        const prefix = '\n' + ind + pad;
        let first = true;
        if (Array.isArray(v)) {
            for (let i = 0; i < v.length; i++) {
                const x = v[i];
                const t = scalar(x);
                if (t === undefined) continue;
                out += first ? '- ' : prefix + '- ';
                first = false;
                if (t !== null) { out += t; continue; }
                const m = mark(x);
                if (m !== '') {
                    out += m;
                    if (m.charCodeAt(0) === 42) continue;
                    out += prefix + '  ';
                }
                block(x, ind, pad + '  ');
            }
            if (first) out += '[]';
            return;
        }
        const keys = Object.keys(v);
        for (let i = 0; i < keys.length; i++) {
            const x = v[keys[i]];
            const t = scalar(x);
            if (t === undefined) continue;
            out += first ? keyText(keys[i]) + ':' : prefix + keyText(keys[i]) + ':';
            first = false;
            if (t !== null) { out += ' ' + t; continue; }
            const m = mark(x);
            const inner = '\n' + ind + indent + pad;
            if (m !== '') {
                out += inner + m;
                if (m.charCodeAt(0) === 42) continue;
            } else if (isEmpty(x)) { out += Array.isArray(x) ? ' []' : ' {}'; continue; }
            out += inner;
            block(x, ind + indent, pad);
        }
        if (first) out += '{}';
    };
    const m = mark(value);
    if (m !== '') out = m + '\n';
    block(value, '', '');
    return out;
}

module.exports = { parse, stringify };
