// HTMLRewriter: Cloudflare's streaming HTML rewriter, as Bun has it. The tokenizer, the selector matcher and the
// rewriting are here in JavaScript. The document is handled as a string with one character for each byte (a "binary
// string"): HTML's syntax is ASCII, so the bytes that no handler changes go out exactly as they came in, and only what
// a handler reads or writes is converted from or to UTF-8. Only the token that is not complete yet is kept between two
// chunks.
'use strict';

const { makeError } = require('internal/errors');
const text = native.text;

function argError(message) { return makeError(TypeError, 'ERR_INVALID_ARG_TYPE', message); }
function rewriterError(message) {
    const e = new Error(message);
    e.name = 'HTMLRewriterError';
    if (typeof e.stack === 'string') e.stack = e.stack.replace(/^Error/, 'HTMLRewriterError');
    return e;
}

// ---- strings ----
const highRe = /[\x80-\xff]/;
const REPLACEMENT = String.fromCharCode(0xfffd);
/// A program's string as a binary string (its UTF-8 bytes).
function toBin(s) {
    if (text.byteLengthUtf8(s) === s.length) return s;
    const bytes = text.encodeUtf8(s);
    return text.decodeLatin1(bytes, 0, bytes.length, false);
}
/// A binary string as the text a program reads.
function fromBin(s) {
    if (!highRe.test(s)) return s;
    const bytes = text.encodeLatin1(s);
    return text.decodeUtf8(bytes, 0, bytes.length, false, false);
}
/// ASCII lower case only: the bytes of a UTF-8 sequence must stay as they are.
function lower(s) {
    return highRe.test(s) ? s.replace(/[A-Z]+/g, (m) => m.toLowerCase()) : s.toLowerCase();
}
function escapeText(s) {
    return /[&<>]/.test(s) ? s.replace(/[&<>]/g, (m) => m === '&' ? '&amp;' : m === '<' ? '&lt;' : '&gt;') : s;
}
/// The content a handler inserts: text is escaped unless the options say it is HTML.
function content(c, options) {
    if (c === undefined || c === null) throw argError('Expected string');
    const s = toBin(`${c}`);
    return options !== null && typeof options === 'object' && options.html ? s : escapeText(s);
}
function isWs(c) { return c === 32 || c === 10 || c === 9 || c === 13 || c === 12; }
function isAlpha(c) { c |= 32; return c >= 97 && c <= 122; }

// ---- selectors ----
const kId = 0, kClass = 1, kAttr = 2, kNth = 3, kNot = 4;

/// The tokens of a selector: [type, value, ...] with type one of i (identifier), h (hash that is an identifier),
/// H (other hash), s (string), n (number), w (white space), f (function), d (any other character).
function selectorTokens(s) {
    const out = [];
    const n = s.length;
    let i = 0;
    const nameStart = (c) => isAlpha(c) || c === 95 || c >= 128 || c === 92;
    const nameChar = (c) => nameStart(c) || c === 45 || (c >= 48 && c <= 57);
    const identAt = (j) => {
        const c = s.charCodeAt(j);
        if (c === 45) { const d = s.charCodeAt(j + 1); return nameStart(d) || d === 45; }
        return nameStart(c);
    };
    const name = () => {
        let v = '';
        while (i < n) {
            const c = s.charCodeAt(i);
            if (c === 92) {
                i++;
                let hex = '';
                while (hex.length < 6 && i < n && /[0-9a-fA-F]/.test(s[i])) hex += s[i++];
                if (hex !== '') {
                    v += String.fromCodePoint(parseInt(hex, 16) || 0xfffd);
                    if (i < n && isWs(s.charCodeAt(i))) i++;
                } else v += i < n ? s[i++] : REPLACEMENT;
            } else if (nameChar(c)) { v += s[i++]; } else break;
        }
        return v;
    };
    while (i < n) {
        const c = s.charCodeAt(i);
        if (isWs(c)) {
            while (i < n && isWs(s.charCodeAt(i))) i++;
            out.push('w', ' ');
        } else if (c === 47 && s.charCodeAt(i + 1) === 42) {
            const e = s.indexOf('*/', i + 2);
            i = e === -1 ? n : e + 2;
        } else if (c === 34 || c === 39) {
            let v = '';
            i++;
            while (i < n && s.charCodeAt(i) !== c) {
                if (s.charCodeAt(i) === 92 && i + 1 < n) i++;
                v += s[i++];
            }
            i++;
            out.push('s', v);
        } else if (c === 35) {
            i++;
            if (i < n && nameChar(s.charCodeAt(i))) {
                const id = identAt(i);
                out.push(id ? 'h' : 'H', name());
            } else out.push('d', '#');
        } else if (identAt(i)) {
            const v = name();
            if (s.charCodeAt(i) === 40) { i++; out.push('f', v); } else out.push('i', v);
        } else if ((c >= 48 && c <= 57) || ((c === 43 || c === 45 || c === 46) && /^[+-]?\.?[0-9]/.test(s.slice(i, i + 3)))) {
            const m = /^[+-]?[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?/.exec(s.slice(i));
            i += m[0].length;
            let v = m[0];
            if (identAt(i)) v += name(); else if (s.charCodeAt(i) === 37) { i++; v += '%'; }
            out.push('n', v);
        } else { out.push('d', s[i++]); }
    }
    return out;
}

const eEmpty = 'The selector is empty.';
const eToken = 'Unexpected token in selector.';
const eEnd = 'Unexpected end of selector.';
const ePseudo = 'Unsupported pseudo-class or pseudo-element in selector.';
const eNamespace = 'Selectors with explicit namespaces are not supported.';
const eAttrToken = 'Unexpected token in the attribute selector.';
const eAttrName = 'Missing attribute name in attribute selector.';

/// A selector list as { sels: [complex, ...] }; a complex selector is [{ c: compound, comb }, ...] from the subject to
/// the left, with comb the combinator on the compound's left side. The errors, and what is taken, are lol-html's.
function parseSelector(source) {
    const t = selectorTokens(source);
    let p = 0;
    let unsupported = '';  // the first "+" or "~" combinator: an error once the whole selector is read
    const flags = { ancestors: false, types: false };
    const fail = (m) => { throw rewriterError(m); };
    const type = () => p < t.length ? t[p] : '';
    const isDelim = (ch) => t[p] === 'd' && t[p + 1] === ch;
    const ws = () => { let saw = false; while (t[p] === 'w') { p += 2; saw = true; } return saw; };
    // (The end of the selector closes a bracket or a parenthesis that is open, as in CSS.)
    const closes = (ch) => p >= t.length || isDelim(ch);

    function nth(ofType) {
        // The argument, up to the closing parenthesis, from the tokens' own text.
        let arg = '';
        while (!closes(')')) { arg += t[p + 1]; p += 2; }
        const open = p >= t.length;
        p += 2;
        arg = arg.trim().toLowerCase();
        if (arg === '') fail(eEnd);
        let a = 0, b = 0;
        if (arg === 'odd') { a = 2; b = 1; } else if (arg === 'even') { a = 2; } else {
            const m = /^([+-]?[0-9]*)n(?:\s*([+-])\s*([0-9]+))?$/.exec(arg);
            if (m !== null) {
                a = m[1] === '' || m[1] === '+' ? 1 : m[1] === '-' ? -1 : parseInt(m[1], 10);
                if (m[3] !== undefined) b = parseInt(m[2] + m[3], 10);
            } else if (/^[+-]?[0-9]+$/.test(arg)) b = parseInt(arg, 10);
            else fail(open ? eEnd : eToken);
        }
        if (ofType) flags.types = true;
        return { t: kNth, a, b, ofType };
    }

    function attribute() {
        ws();
        let name;
        if (type() === 'i') {
            name = t[p + 1];
            p += 2;
            if (isDelim('|') && !(t[p + 2] === 'd' && t[p + 3] === '=')) fail(eNamespace);
        } else if (isDelim('*') && t[p + 2] === 'd' && t[p + 3] === '|') {
            fail(eNamespace);
        } else if (isDelim('|') && t[p + 2] === 'i') {
            name = t[p + 3];
            p += 4;
        } else fail(closes(']') ? eEnd : eAttrName);
        name = toBin(name);
        ws();
        // (A name that is not in lower case matches no attribute, as in lol-html.)
        if (closes(']')) { p += 2; return { t: kAttr, name, op: '', v: '', ci: false }; }
        if (name !== lower(name)) fail(eNamespace);
        let op;
        if (isDelim('=')) { op = '='; p += 2; } else if (t[p] === 'd' && '~|^$*'.includes(t[p + 1]) && t[p + 2] === 'd' && t[p + 3] === '=') {
            op = t[p + 1];
            p += 4;
        } else fail(eAttrToken);
        ws();
        if (closes(']')) fail(eEnd);
        if (type() !== 'i' && type() !== 's') fail(eAttrToken);
        const v = toBin(t[p + 1]);
        p += 2;
        ws();
        let ci = false;
        if (type() === 'i') {
            const f = t[p + 1].toLowerCase();
            if (f === 'i') ci = true; else if (f !== 's') fail(eToken);
            p += 2;
            ws();
        }
        if (!closes(']')) fail(eToken);
        p += 2;
        return { t: kAttr, name, op, v: ci ? lower(v) : v, ci };
    }

    function pseudo(nested) {
        if (isDelim(':')) {
            p += 2;
            fail(p >= t.length ? eEnd : nested ? 'Unsupported syntax in selector.' : ePseudo);
        }
        if (type() === 'i') {
            const name = t[p + 1].toLowerCase();
            p += 2;
            if (name === 'first-child') return { t: kNth, a: 0, b: 1, ofType: false };
            if (name === 'first-of-type') { flags.types = true; return { t: kNth, a: 0, b: 1, ofType: true }; }
            fail(ePseudo);
        }
        if (type() === 'f') {
            const name = t[p + 1].toLowerCase();
            p += 2;
            if (name === 'nth-child') return nth(false);
            if (name === 'nth-of-type') return nth(true);
            if (name === 'not') {
                // lol-html looks at the subject of each selector in the list, and takes the element when none of
                // the subject's simple selectors matches it; a :not() inside is not looked at.
                const inner = list(true);
                p += 2;
                const not = { t: kNot, tags: [], star: false, conds: [] };
                for (const complex of inner) {
                    const c = complex[0].c;
                    if (c.tag !== null) not.tags.push(c.tag); else if (c.star) not.star = true;
                    for (const d of c.conds) if (d.t !== kNot) not.conds.push(d);
                }
                return not;
            }
            fail(ePseudo);
        }
        fail(p >= t.length ? eEnd : ePseudo);
    }

    function compound(nested) {
        let tag = null, any = false, star = false, never = false;
        const conds = [];
        if (type() === 'i') {
            if (t[p + 2] === 'd' && t[p + 3] === '|' && !(t[p + 4] === 'd' && t[p + 5] === '=')) fail(eNamespace);
            tag = lower(toBin(t[p + 1]));
            any = true;
            p += 2;
        } else if (isDelim('*') || isDelim('|')) {
            const save = p;
            // "|name": an element in no namespace, which no element of a document is.
            if (isDelim('*')) { p += 2; star = true; } else never = true;
            if (isDelim('|')) {
                p += 2;
                if (type() === 'i') { tag = lower(toBin(t[p + 1])); star = false; p += 2; } else if (isDelim('*')) { p += 2; star = true; } else if (p >= t.length) { p = save; return null; } else fail(eToken);
            } else never = false;
            any = true;
        }
        for (;;) {
            if (type() === 'h') { conds.push({ t: kId, v: toBin(t[p + 1]) }); p += 2; }
            else if (isDelim('.')) {
                p += 2;
                if (p >= t.length) fail(eEnd);
                if (type() !== 'i') fail('Invalid or unescaped class name in selector.');
                conds.push({ t: kClass, v: toBin(t[p + 1]) });
                p += 2;
            } else if (isDelim('[')) { p += 2; conds.push(attribute()); }
            else if (isDelim(':')) { p += 2; conds.push(pseudo(nested)); }
            else break;
            any = true;
        }
        return any ? { tag, conds, star, never } : null;
    }

    function complex(nested) {
        ws();
        const first = compound(nested);
        if (first === null) fail(eEmpty);
        const parts = [{ c: first, comb: '' }];
        for (;;) {
            const saw = ws();
            if (p >= t.length || isDelim(',') || (nested && isDelim(')'))) break;
            let comb = ' ';
            if (isDelim('>')) { comb = '>'; p += 2; ws(); }
            else if (isDelim('+') || isDelim('~')) {
                if (!nested && unsupported === '') unsupported = t[p + 1];
                p += 2;
                ws();
            } else if (!saw) fail(eToken);
            const next = compound(nested);
            if (next === null) fail('Dangling combinator in selector.');
            parts.push({ c: next, comb });
        }
        // From the subject to the left.
        parts.reverse();
        for (let i = 1; i < parts.length; i++) if (parts[i].c.conds.length !== 0) flags.ancestors = true;
        return parts;
    }

    function list(nested) {
        const out = [];
        for (;;) {
            out.push(complex(nested));
            if (isDelim(',')) { p += 2; continue; }
            break;
        }
        if (nested ? !closes(')') : p < t.length) fail(eToken);
        return out;
    }

    const sels = list(false);
    if (unsupported !== '') fail('Unsupported combinator ' + '\x60' + unsupported + '\x60' + ' in selector.');
    return { sels, ancestors: flags.ancestors, types: flags.types };
}

const noAttrs = [];
let scSelf = false;  // set by scanTag: the tag ended with "/>"
/// Reads the attributes of a tag from 'i' (after its name) to the '>' that ends it. Gives the index after the '>',
/// or -1 when the tag is not complete; 'out' (when given) gets the attributes.
function scanTag(buf, i, out) {
    // (The test for white space is written out here: the engine does not put isWs in line, and this loop reads most
    // bytes of a document.)
    const len = buf.length;
    scSelf = false;
    for (;;) {
        let c = 0;
        while (i < len && ((c = buf.charCodeAt(i)) === 32 || (c <= 13 && c >= 9 && c !== 11))) i++;
        if (i >= len) return -1;
        if (c === 62) return i + 1;
        if (c === 47) {
            if (i + 1 >= len) return -1;
            if (buf.charCodeAt(i + 1) === 62) { scSelf = true; return i + 2; }
            i++;
            continue;
        }
        const ns = i++;
        while (i < len && !((c = buf.charCodeAt(i)) === 32 || (c <= 13 && c >= 9 && c !== 11)) && c !== 47 && c !== 62 && c !== 61) i++;
        if (i >= len) return -1;
        const ne = i;
        while (i < len && ((c = buf.charCodeAt(i)) === 32 || (c <= 13 && c >= 9 && c !== 11))) i++;
        if (i >= len) return -1;
        let vs = ne, ve = ne, re = ne;
        if (c === 61) {
            i++;
            while (i < len && ((c = buf.charCodeAt(i)) === 32 || (c <= 13 && c >= 9 && c !== 11))) i++;
            if (i >= len) return -1;
            if (c === 34 || c === 39) {
                const q = buf.indexOf(c === 34 ? '"' : "'", i + 1);
                if (q === -1) return -1;
                vs = i + 1;
                ve = q;
                i = re = q + 1;
            } else if (c === 62) {
                vs = ve = i;
            } else {
                vs = i;
                while (i < len && !((c = buf.charCodeAt(i)) === 32 || (c <= 13 && c >= 9 && c !== 11)) && c !== 62) i++;
                if (i >= len) return -1;
                ve = re = i;
            }
        }
        if (out !== null) out.push({ name: lower(buf.slice(ns, ne)), value: buf.slice(vs, ve), raw: buf.slice(ns, re) });
    }
}

/// The attributes of the tag that is matched now are read when a selector first asks for them.
function attrsOf(node) {
    let a = node.attrs;
    if (a === null) {
        a = node.attrs = [];
        scanTag(node.buf, node.at, a);
    }
    return a;
}
function attrOf(node, name) {
    const a = attrsOf(node);
    for (let i = 0; i < a.length; i++) if (a[i].name === name) return a[i].value;
    return null;
}
function hasWord(value, word) {
    let from = 0;
    for (;;) {
        const i = value.indexOf(word, from);
        if (i === -1) return false;
        const e = i + word.length;
        if ((i === 0 || isWs(value.charCodeAt(i - 1))) && (e === value.length || isWs(value.charCodeAt(e)))) return true;
        from = i + 1;
    }
}
function matchCompound(c, node, stack, pi) {
    if (c.never || (c.tag !== null && c.tag !== node.name)) return false;
    return matchConds(c.conds, node, false);
}
/// Whether each of the simple selectors matches the element; with 'none', whether none of them does.
function matchConds(conds, node, none) {
    for (let i = 0; i < conds.length; i++) {
        const d = conds[i];
        let ok;
        if (d.t === kNth) {
            const n = (d.ofType ? node.typeIndex : node.index) - d.b;
            ok = d.a === 0 ? n === 0 : (n % d.a === 0 && n / d.a >= 0);
        } else if (d.t === kNot) {
            ok = !d.star && !d.tags.includes(node.name) && matchConds(d.conds, node, true);
        } else if (d.t === kId) {
            ok = attrOf(node, 'id') === d.v;
        } else if (d.t === kClass) {
            const v = attrOf(node, 'class');
            ok = v !== null && hasWord(v, d.v);
        } else {
            let v = attrOf(node, d.name);
            if (v === null) ok = false;
            else if (d.op === '') ok = true;
            else {
                if (d.ci) v = lower(v);
                const w = d.v;
                switch (d.op) {
                    case '=': ok = v === w; break;
                    case '~': ok = v.split(/[ \t\n\r\f]/).includes(w); break;
                    case '|': ok = v === w || v.startsWith(w + '-'); break;
                    case '^': ok = w !== '' && v.startsWith(w); break;
                    case '$': ok = w !== '' && v.endsWith(w); break;
                    default: ok = w !== '' && v.includes(w);
                }
            }
        }
        if (ok === none) return false;
    }
    return true;
}
/// Whether the parts from 'k' on match the ancestors from stack[i] down to the root.
function matchRest(parts, k, stack, i) {
    if (k === parts.length) return true;
    const c = parts[k].c;
    if (parts[k - 1].comb === '>') return i >= 0 && matchCompound(c, stack[i], stack, i - 1) && matchRest(parts, k + 1, stack, i - 1);
    for (let j = i; j >= 0; j--) if (matchCompound(c, stack[j], stack, j - 1) && matchRest(parts, k + 1, stack, j - 1)) return true;
    return false;
}
function matchComplex(parts, node, stack, pi) {
    return matchCompound(parts[0].c, node, stack, pi) && (parts.length === 1 || matchRest(parts, 1, stack, pi));
}

// ---- what a handler gets ----
// Each object is valid while its handlers run: its state is in a WeakMap, and is taken out when they are done.
const kEl = new WeakMap(), kText = new WeakMap(), kComment = new WeakMap(), kEnd = new WeakMap(), kDoctype = new WeakMap(),
    kDocEnd = new WeakMap(), kIter = new WeakMap();

if (internal.inspectForms === undefined) internal.inspectForms = new WeakMap();
/// A prototype as Bun's: members that can be listed and not deleted, a tag, no constructor. console.log shows an
/// instance by these members.
function makeProto(tag, members) {
    const proto = {};
    for (const k of Reflect.ownKeys(members)) {
        const d = Object.getOwnPropertyDescriptor(members, k);
        d.enumerable = typeof k === 'string';
        d.configurable = typeof k !== 'string';
        Object.defineProperty(proto, k, d);
    }
    Object.defineProperty(proto, Symbol.toStringTag, { value: tag, configurable: true });
    internal.inspectForms.set(proto, (v) => {
        const shown = {};
        for (const k of Reflect.ownKeys(members)) shown[k] = v[k];
        return shown;
    });
    return proto;
}

function attrName(name) {
    if (name === undefined || name === null) throw argError('Expected string');
    return `${name}`;
}
function forbidden(s, set, what) {
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (set.includes(ch)) throw rewriterError('`' + ch + '` character is forbidden in the ' + what);
    }
}
function endMutOf(s) { return s.endMut || (s.endMut = { before: '', after: '', removed: false }); }
function removeContent(s) {
    s.afterStart = '';
    if (s.endMut !== null) s.endMut.before = '';
    s.removeContent = true;
}

const attributeIteratorProto = makeProto('AttributeIterator', {
    next() {
        const it = kIter.get(this);
        if (it === undefined || !kEl.has(it.el) || it.i >= it.list.length) return { value: undefined, done: true };
        const a = it.list[it.i++];
        return { value: [fromBin(a.name), fromBin(a.value)], done: false };
    },
    [Symbol.iterator]() { return this; },
});
if (internal.namedBySymbol === undefined) internal.namedBySymbol = new WeakSet();
internal.namedBySymbol.add(attributeIteratorProto[Symbol.iterator]);

const elementProto = makeProto('Element', {
    after(content_) {
        const s = kEl.get(this);
        if (s === undefined) return undefined;
        const c = content(content_, arguments[1]);
        if (s.can) { const m = endMutOf(s); m.after = c + m.after; } else s.afterStart = c + s.afterStart;
        return this;
    },
    // (An element that gets content is not self-closing anymore: append, prepend, setInnerContent.)
    append(content_) {
        const s = kEl.get(this);
        if (s === undefined) return undefined;
        const c = content(content_, arguments[1]);
        if (s.can) { s.selfClosing = false; endMutOf(s).before += c; }
        return this;
    },
    get attributes() {
        const s = kEl.get(this);
        if (s === undefined) return undefined;
        const it = Object.create(attributeIteratorProto);
        kIter.set(it, { el: this, list: s.attrs.slice(), i: 0 });
        return it;
    },
    before(content_) {
        const s = kEl.get(this);
        if (s === undefined) return undefined;
        s.before += content(content_, arguments[1]);
        return this;
    },
    get canHaveContent() {
        const s = kEl.get(this);
        return s === undefined ? undefined : s.can;
    },
    getAttribute(name) {
        const s = kEl.get(this);
        if (s === undefined) return null;
        name = lower(toBin(attrName(name)));
        for (const a of s.attrs) if (a.name === name) return fromBin(a.value);
        return null;
    },
    hasAttribute(name) {
        const s = kEl.get(this);
        if (s === undefined) return false;
        name = lower(toBin(attrName(name)));
        for (const a of s.attrs) if (a.name === name) return true;
        return false;
    },
    get namespaceURI() {
        const s = kEl.get(this);
        if (s === undefined) return undefined;
        return s.ns === 0 ? 'http://www.w3.org/1999/xhtml' : s.ns === 1 ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1998/Math/MathML';
    },
    onEndTag(handler) {
        const s = kEl.get(this);
        if (s === undefined) return null;
        if (typeof handler !== 'function') throw new TypeError('Expected a function');
        if (!s.can) throw rewriterError('No end tag.');
        s.onEnd = handler;
        return this;
    },
    prepend(content_) {
        const s = kEl.get(this);
        if (s === undefined) return undefined;
        const c = content(content_, arguments[1]);
        if (s.can) { s.selfClosing = false; s.afterStart = c + s.afterStart; }
        return this;
    },
    remove() {
        const s = kEl.get(this);
        if (s === undefined) return undefined;
        s.startRemoved = true;
        if (s.can) { removeContent(s); endMutOf(s).removed = true; }
        return this;
    },
    removeAndKeepContent() {
        const s = kEl.get(this);
        if (s === undefined) return undefined;
        s.startRemoved = true;
        if (s.can) endMutOf(s).removed = true;
        return this;
    },
    removeAttribute(name) {
        const s = kEl.get(this);
        if (s === undefined) return undefined;
        name = lower(toBin(attrName(name)));
        const i = s.attrs.findIndex((a) => a.name === name);
        if (i !== -1) { s.attrs.splice(i, 1); s.modified = true; }
        return this;
    },
    get removed() {
        const s = kEl.get(this);
        return s === undefined ? undefined : s.startRemoved || s.inRemoved;
    },
    replace(content_) {
        const s = kEl.get(this);
        if (s === undefined) return undefined;
        const c = content(content_, arguments[1]);
        s.startRemoved = true;
        s.repl = c;
        if (s.can) { removeContent(s); endMutOf(s).removed = true; }
        return this;
    },
    get selfClosing() {
        const s = kEl.get(this);
        return s === undefined ? undefined : s.selfClosing;
    },
    setAttribute(name, value) {
        const s = kEl.get(this);
        if (s === undefined) return undefined;
        name = attrName(name);
        if (value === undefined || value === null) throw argError('Expected string');
        value = toBin(`${value}`);
        if (name === '') throw rewriterError("Attribute name can't be empty.");
        forbidden(name, ' \n\r\t\f=>/', 'attribute name');
        name = lower(toBin(name));
        const raw = name + '="' + value.replaceAll('"', '&quot;') + '"';
        const a = s.attrs.find((x) => x.name === name);
        if (a !== undefined) { a.value = value; a.raw = raw; } else s.attrs.push({ name, value, raw });
        s.modified = true;
        return this;
    },
    setInnerContent(content_) {
        const s = kEl.get(this);
        if (s === undefined) return undefined;
        const c = content(content_, arguments[1]);
        if (s.can) { s.selfClosing = false; removeContent(s); s.afterStart = c; }
        return this;
    },
    get tagName() {
        const s = kEl.get(this);
        return s === undefined ? undefined : fromBin(lower(s.name));
    },
    set tagName(value) {
        const s = kEl.get(this);
        if (s === undefined) return;
        const name = `${value}`;
        if (name === '') throw rewriterError("Tag name can't be empty.");
        if (!isAlpha(name.charCodeAt(0))) throw rewriterError('The first character of the tag name should be an ASCII alphabetical character.');
        forbidden(name, ' \n\r\t\f/>', 'tag name');
        s.name = toBin(name);
        s.modified = true;
        s.renamed = true;
    },
});

const chunkMembers = (map, nothing) => ({
    after(content_) {
        const s = map.get(this);
        if (s === undefined) return nothing;
        s.after = content(content_, arguments[1]) + s.after;
        return this;
    },
    before(content_) {
        const s = map.get(this);
        if (s === undefined) return nothing;
        s.before += content(content_, arguments[1]);
        return this;
    },
    remove() {
        const s = map.get(this);
        if (s === undefined) return undefined;
        s.removed = true;
        return this;
    },
    get removed() {
        const s = map.get(this);
        return s === undefined ? undefined : s.removed;
    },
    replace(content_) {
        const s = map.get(this);
        if (s === undefined) return nothing;
        s.repl = content(content_, arguments[1]);
        s.removed = true;
        return this;
    },
});
/// The members in Bun's order (by name), with those of 'extra' among them.
function sorted(members, extra) {
    const all = {};
    const names = [...Object.keys(members), ...Object.keys(extra)].sort();
    for (const k of names) Object.defineProperty(all, k, Object.getOwnPropertyDescriptor(k in extra ? extra : members, k));
    return all;
}

const textProto = makeProto('TextChunk', sorted(chunkMembers(kText, undefined), {
    get lastInTextNode() {
        const s = kText.get(this);
        return s === undefined ? undefined : s.last;
    },
    get text() {
        const s = kText.get(this);
        return s === undefined ? undefined : s.text;
    },
}));

const commentProto = makeProto('Comment', sorted(chunkMembers(kComment, null), {
    get text() {
        const s = kComment.get(this);
        return s === undefined ? null : s.text;
    },
    set text(value) {
        const s = kComment.get(this);
        if (s === undefined) return;
        const v = `${value}`;
        if (v.includes('-->')) throw rewriterError("Comment text shouldn't contain comment closing sequence (`-->`).");
        s.text = v;
        s.changed = true;
    },
}));

const endTagProto = makeProto('EndTag', {
    after(content_) {
        const s = kEnd.get(this);
        if (s === undefined) return null;
        s.after = content(content_, arguments[1]) + s.after;
        return this;
    },
    before(content_) {
        const s = kEnd.get(this);
        if (s === undefined) return null;
        s.before += content(content_, arguments[1]);
        return this;
    },
    get name() {
        const s = kEnd.get(this);
        return s === undefined ? undefined : fromBin(s.name !== null ? lower(s.name) : s.lname);
    },
    set name(value) {
        const s = kEnd.get(this);
        if (s !== undefined) s.name = toBin(`${value}`);
    },
    remove() {
        const s = kEnd.get(this);
        if (s === undefined) return undefined;
        s.removed = true;
        return this;
    },
});

const doctypeProto = makeProto('DocType', {
    get name() {
        const s = kDoctype.get(this);
        return s === undefined ? undefined : s.name;
    },
    get publicId() {
        const s = kDoctype.get(this);
        return s === undefined ? undefined : s.publicId;
    },
    remove() {
        const s = kDoctype.get(this);
        if (s === undefined) return undefined;
        s.removed = true;
        return this;
    },
    get removed() {
        const s = kDoctype.get(this);
        return s === undefined ? undefined : s.removed;
    },
    get systemId() {
        const s = kDoctype.get(this);
        return s === undefined ? undefined : s.systemId;
    },
});

const docEndProto = makeProto('DocEnd', {
    append(content_) {
        const s = kDocEnd.get(this);
        if (s === undefined) return null;
        s.after += content(content_, arguments[1]);
        return this;
    },
});

// ---- the rewriter of one document ----
const DATA = 0, RCDATA = 1, RAWTEXT = 2, SCRIPT = 3, PLAINTEXT = 4, CDATA = 5;
const textModes = new Map([['textarea', RCDATA], ['title', RCDATA], ['style', RAWTEXT], ['xmp', RAWTEXT], ['iframe', RAWTEXT],
    ['noembed', RAWTEXT], ['noframes', RAWTEXT], ['noscript', RAWTEXT], ['script', SCRIPT], ['plaintext', PLAINTEXT]]);
const voidNames = new Set(['area', 'base', 'basefont', 'bgsound', 'br', 'col', 'embed', 'hr', 'img', 'input', 'keygen', 'link',
    'meta', 'param', 'source', 'track', 'wbr']);
// A start tag with one of these names ends foreign content (SVG, MathML), as the HTML parser has it.
const breakout = new Set(['b', 'big', 'blockquote', 'body', 'br', 'center', 'code', 'dd', 'div', 'dl', 'dt', 'em', 'embed', 'h1', 'h2',
    'h3', 'h4', 'h5', 'h6', 'head', 'hr', 'i', 'img', 'li', 'listing', 'menu', 'meta', 'nobr', 'ol', 'p', 'pre', 'ruby', 's', 'small',
    'span', 'strong', 'strike', 'sub', 'sup', 'table', 'tt', 'u', 'ul', 'var']);
const svgHtml = new Set(['foreignobject', 'desc', 'title']);
const mathHtml = new Set(['mi', 'mo', 'mn', 'ms', 'mtext', 'annotation-xml']);

class Run {
    constructor(regs, docs) {
        this.regs = regs;
        this.needAncestors = regs.some((r) => r.ancestors);
        this.needTypes = regs.some((r) => r.types);
        this.buf = '';
        this.pos = 0;        // where the lexer is: the start of the text or of the token that is not handled yet
        this.skip = 0;       // script data: characters from 'pos' that are known to be text
        this.rawStart = 0;   // the input from here to 'pos' is not written yet
        this.last = false;   // no more input comes
        this.phase = 0;      // the steps of the end of the document
        this.out = [];
        this.mode = DATA;
        this.rawName = '';   // the element whose end tag ends RCDATA, RAWTEXT or script data
        this.esc = 0;        // script data: 1 escaped, 2 double escaped
        this.dashes = 0;
        this.scriptExact = false;
        this.afterEnd = false;  // the last tag was an end tag
        this.ns = 0;         // 0 HTML, 1 SVG, 2 MathML
        this.nsStack = [0];
        this.stack = [];     // the open elements
        this.root = { n: 0, types: null };
        this.suppress = 0;   // open elements whose content is removed: nothing is written while there is one
        this.inText = false;
        this.pending = '';   // the bytes of a UTF-8 sequence that the next text chunk completes
        this.node = { name: '', index: 0, typeIndex: 0, attrs: null, buf: '', at: 0 };
        this.textCount = new Array(regs.length).fill(0);
        this.commentCount = new Array(regs.length).fill(0);
        this.docText = [];
        this.docComments = [];
        this.docDoctype = [];
        this.docEnd = [];
        for (const d of docs) {
            if (d.text !== undefined) this.docText.push(d.text, d.self);
            if (d.comments !== undefined) this.docComments.push(d.comments, d.self);
            if (d.doctype !== undefined) this.docDoctype.push(d.doctype, d.self);
            if (d.end !== undefined) this.docEnd.push(d.end, d.self);
        }
        this.textN = this.docText.length;        // text handlers that listen now (0: text is not looked at)
        this.commentN = this.docComments.length;
        this.textList = null;
        this.commentList = null;
        this.suspended = false;  // a handler's promise is awaited
        this.failed = false;
        this.error = undefined;
        this.onSettle = null;    // called when work that was suspended is done or failed
    }

    // -- output --
    flushTo(p) {
        if (p > this.rawStart) {
            if (this.suppress === 0) this.out.push(this.buf.slice(this.rawStart, p));
            this.rawStart = p;
        }
    }
    put(s) { if (s !== '' && this.suppress === 0) this.out.push(s); }

    // -- handlers --
    fail(e) {
        this.failed = true;
        this.error = e === undefined || e === null ? rewriterError('The rewriter has been stopped.') : e;
    }
    /// Calls the handlers list[i], list[i + 2], ... (each with its 'this' after it), then done(state). A handler that
    /// returns a promise suspends the rewriter until the promise settles.
    dispatch(list, i, arg, done, state) {
        for (; i < list.length; i += 2) {
            let r;
            try { r = list[i].call(list[i + 1], arg); } catch (e) { this.fail(e); return; }
            if (r instanceof Promise) {
                this.suspended = true;
                r.then(() => {
                    if (this.failed) return;
                    this.suspended = false;
                    this.dispatch(list, i + 2, arg, done, state);
                    this.advance();
                    if (!this.suspended && this.onSettle !== null) this.onSettle();
                }, (e) => {
                    if (this.failed) return;
                    this.suspended = false;
                    this.fail(e);
                    if (this.onSettle !== null) this.onSettle();
                });
                return;
            }
        }
        done.call(this, state, arg);
    }
    handlersOf(count, key, doc) {
        const list = [];
        const regs = this.regs;
        for (let i = 0; i < regs.length; i++) if (count[i] > 0) list.push(regs[i][key], regs[i].self);
        for (let i = 0; i < doc.length; i++) list.push(doc[i]);
        return list;
    }

    // -- input --
    feed(chunk, last) {
        this.buf = this.pos === 0 ? this.buf + chunk : this.buf.slice(this.pos) + chunk;
        this.pos = 0;
        this.rawStart = 0;
        this.last = last;
        this.advance();
    }
    advance() {
        if (this.suspended || this.failed) return;
        this.run();
        if (this.suspended || this.failed) return;
        if (!this.last) { this.flushTo(this.pos); return; }
        if (this.phase === 0) {
            this.phase = 1;
            if (this.endTextNode(this.pos) && (this.suspended || this.failed)) return;
        }
        if (this.phase === 1) {
            this.phase = 2;
            this.flushTo(this.buf.length);
            if (this.docEnd.length !== 0) {
                const s = { after: '' };
                const obj = Object.create(docEndProto);
                kDocEnd.set(obj, s);
                this.dispatch(this.docEnd, 0, obj, this.finishDocEnd, s);
            }
        }
    }
    finishDocEnd(s, obj) {
        kDocEnd.delete(obj);
        // (Also after an element that removes its content and has no end tag.)
        if (s.after !== '') this.out.push(s.after);
    }

    // -- text --
    text(a, b) {
        this.inText = true;
        if (this.textN === 0) return;
        this.flushTo(a);
        this.rawStart = b;
        let raw = this.buf.slice(a, b), str = raw;
        if (this.pending !== '' || highRe.test(raw)) {
            const bytes = text.encodeLatin1(this.pending + raw);
            const r = text.decodeUtf8(bytes, 0, bytes.length, false, true);
            str = r[0];
            this.pending = r[1].length !== 0 ? text.decodeLatin1(r[1], 0, r[1].length, false) : '';
            if (str === '') return;
            raw = toBin(str);
        }
        this.chunk(str, raw, false);
    }
    chunk(str, raw, last) {
        const s = { text: str, last, before: '', after: '', repl: '', removed: false, raw };
        const obj = Object.create(textProto);
        kText.set(obj, s);
        if (this.textList === null) this.textList = this.handlersOf(this.textCount, 'text', this.docText);
        this.dispatch(this.textList, 0, obj, this.finishChunk, s);
    }
    finishChunk(s, obj) {
        kText.delete(obj);
        this.put(s.before);
        this.put(s.removed ? s.repl : s.raw);
        this.put(s.after);
    }
    /// The text node ends before the token at 'at'. True when a last chunk went to the handlers: the caller then
    /// reads its token again (the handlers can suspend the rewriter).
    endTextNode(at) {
        if (!this.inText) return false;
        this.inText = false;
        if (this.textN === 0) return false;
        this.flushTo(at);
        let str = '';
        if (this.pending !== '') { str = REPLACEMENT; this.pending = ''; }
        this.chunk(str, toBin(str), true);
        return true;
    }

    // -- the lexer --
    run() {
        for (;;) {
            if (this.suspended || this.failed) return;
            const buf = this.buf, len = buf.length, pos = this.pos;
            if (pos >= len) return;
            const mode = this.mode;
            if (mode === DATA) {
                const lt = buf.indexOf('<', pos);
                if (lt === -1) { this.pos = len; this.text(pos, len); }
                else if (lt > pos) { this.pos = lt; this.text(pos, lt); }
                else if (!this.tagOpen(lt)) return;
            } else if (mode === PLAINTEXT) {
                this.pos = len;
                this.text(pos, len);
            } else if (mode === CDATA) {
                if (!this.cdata(pos)) return;
            } else if (mode === SCRIPT) {
                if (!this.script(pos)) return;
            } else if (!this.rawText(pos)) return;
        }
    }
    /// A CDATA section (in SVG and MathML): text up to "]]>". lol-html gives a "]" that does not end it as a chunk
    /// of its own.
    cdata(pos) {
        const buf = this.buf, len = buf.length;
        const b = buf.indexOf(']', pos);
        if (b === -1) { this.pos = len; this.text(pos, len); return true; }
        if (b > pos) { this.pos = b; this.text(pos, b); return true; }
        if (b + 2 >= len && !this.last && ']]>'.startsWith(buf.slice(b))) return false;
        if (buf.startsWith(']]>', b)) {
            if (this.endTextNode(b)) return true;
            this.pos = b + 3;
            this.mode = DATA;
            return true;
        }
        this.pos = b + 1;
        this.text(b, b + 1);
        return true;
    }
    /// A "<" in the data state. False: the input ends before the token does (more is needed).
    tagOpen(lt) {
        const buf = this.buf, len = buf.length;
        if (lt + 1 >= len) return this.textAtEnd(lt);
        let c = buf.charCodeAt(lt + 1);
        if (isAlpha(c)) return this.startTag(lt);
        if (c === 47) {
            if (lt + 2 >= len) return this.textAtEnd(lt);
            c = buf.charCodeAt(lt + 2);
            if (isAlpha(c)) return this.endTag(lt);
            if (c === 62) {
                if (!this.endTextNode(lt)) this.pos = lt + 3;
                return true;
            }
            return this.bogusComment(lt, lt + 2);
        }
        if (c === 33) return this.markup(lt);
        if (c === 63) return this.bogusComment(lt, lt + 1);
        this.pos = lt + 1;
        this.text(lt, lt + 1);
        return true;
    }
    /// The input ends in what can be the start of a token: text when the document ends here.
    textAtEnd(lt) {
        if (!this.last) return false;
        this.pos = this.buf.length;
        this.text(lt, this.pos);
        return true;
    }
    /// A token that the end of the document cuts short: it is written as it is, and no handler sees it.
    cutAtEnd(lt) {
        if (!this.last) return false;
        this.pos = this.buf.length;
        this.endTextNode(lt);
        return true;
    }
    markup(lt) {
        const buf = this.buf, len = buf.length;
        const have = buf.slice(lt + 2, lt + 9);
        if (have.startsWith('--')) return this.comment(lt);
        if (have.length === 7) {
            if (have.toLowerCase() === 'doctype') return this.doctype(lt);
            if (have === '[CDATA[' && this.ns !== 0) {
                if (this.endTextNode(lt)) return true;
                this.pos = lt + 9;
                this.mode = CDATA;
                return true;
            }
        } else if (!this.last && ('--'.startsWith(have) || 'doctype'.startsWith(have.toLowerCase()) || '[CDATA['.startsWith(have))) {
            return false;
        }
        return this.bogusComment(lt, lt + 2);
    }
    comment(lt) {
        const buf = this.buf, len = buf.length;
        const s = lt + 4;
        let te, end;
        if (buf.charCodeAt(s) === 62) { te = s; end = s + 1; }
        else if (buf.charCodeAt(s) === 45 && buf.charCodeAt(s + 1) === 62) { te = s; end = s + 2; }
        else {
            if (!this.last && len - s < 2) return false;
            // (One search for the two ends, "-->" and "--!>": a search for an end that the document does not have
            // would read all of it for each comment.)
            let j = buf.indexOf('--', s);
            for (; j !== -1; j = buf.indexOf('--', j + 1)) {
                const c = buf.charCodeAt(j + 2);
                if (c === 62 || (c === 33 && buf.charCodeAt(j + 3) === 62)) break;
            }
            if (j === -1) {
                if (!this.last) return false;
                // (The document ends in the comment: dashes that could have closed it are not its text.)
                end = len;
                const tail = buf.slice(s);
                te = len - (tail.endsWith('--!') ? 3 : tail.endsWith('--') ? 2 : tail.endsWith('-') ? 1 : 0);
            } else { te = j; end = j + (buf.charCodeAt(j + 2) === 62 ? 3 : 4); }
        }
        return this.commentToken(lt, end, s, te);
    }
    bogusComment(lt, ts) {
        const gt = this.buf.indexOf('>', ts);
        if (gt === -1) {
            if (!this.last) return false;
            return this.commentToken(lt, this.buf.length, ts, this.buf.length);
        }
        return this.commentToken(lt, gt + 1, ts, gt);
    }
    commentToken(lt, end, ts, te) {
        if (this.endTextNode(lt)) return true;
        this.pos = end;
        if (this.commentN === 0) return true;
        this.flushTo(lt);
        this.rawStart = end;
        const buf = this.buf;
        const s = { text: fromBin(buf.slice(ts, te)), changed: false, before: '', after: '', repl: '', removed: false, raw: buf.slice(lt, end) };
        const obj = Object.create(commentProto);
        kComment.set(obj, s);
        if (this.commentList === null) this.commentList = this.handlersOf(this.commentCount, 'comments', this.docComments);
        this.dispatch(this.commentList, 0, obj, this.finishComment, s);
        return true;
    }
    finishComment(s, obj) {
        kComment.delete(obj);
        this.put(s.before);
        this.put(s.removed ? s.repl : s.changed ? '<!--' + toBin(s.text) + '-->' : s.raw);
        this.put(s.after);
    }
    doctype(lt) {
        const buf = this.buf;
        let gt = buf.indexOf('>', lt + 9), end;
        if (gt === -1) {
            if (!this.last) return false;
            gt = end = buf.length;
        } else end = gt + 1;
        if (this.endTextNode(lt)) return true;
        this.pos = end;
        if (this.docDoctype.length === 0) return true;
        this.flushTo(lt);
        this.rawStart = end;
        const m = /^[ \t\n\r\f]*([^ \t\n\r\f]*)[ \t\n\r\f]*(?:(public|system)[ \t\n\r\f]*(?:"([^"]*)"|'([^']*)')?[ \t\n\r\f]*(?:"([^"]*)"|'([^']*)')?)?/i.exec(buf.slice(lt + 9, gt));
        const pick = (a, b) => a !== undefined ? fromBin(a) : b !== undefined ? fromBin(b) : null;
        let publicId = null, systemId = null;
        if (m[2] !== undefined) {
            if (m[2].toLowerCase() === 'public') { publicId = pick(m[3], m[4]); systemId = pick(m[5], m[6]); }
            else systemId = pick(m[3], m[4]);
        }
        const s = { name: m[1] === '' ? null : fromBin(lower(m[1])), publicId, systemId, removed: false, raw: buf.slice(lt, end) };
        const obj = Object.create(doctypeProto);
        kDoctype.set(obj, s);
        this.dispatch(this.docDoctype, 0, obj, this.finishDoctype, s);
        return true;
    }
    finishDoctype(s, obj) {
        kDoctype.delete(obj);
        if (!s.removed) this.put(s.raw);
    }

    /// Text that ends with the end tag of 'rawName' (RCDATA and RAWTEXT).
    rawText(pos) {
        const buf = this.buf, len = buf.length;
        const lt = buf.indexOf('<', pos);
        if (lt === -1) { this.pos = len; this.text(pos, len); return true; }
        if (lt > pos) { this.pos = lt; this.text(pos, lt); return true; }
        if (lt + 1 >= len) return this.textAtEnd(lt);
        if (buf.charCodeAt(lt + 1) !== 47) { this.pos = lt + 1; this.text(lt, lt + 1); return true; }
        const j = this.endTagName(lt);
        if (j === -1) return this.textAtEnd(lt);
        if (j === 0) return this.endTag(lt);
        this.pos = j;
        this.text(lt, j);
        return true;
    }
    /// The name after the "</" at 'lt': 0 when it is the end tag of 'rawName', -1 when the input ends before that is
    /// known, else the index where the text goes on.
    endTagName(lt) {
        const buf = this.buf, len = buf.length;
        let j = lt + 2;
        while (j < len && isAlpha(buf.charCodeAt(j))) j++;
        if (j >= len) return -1;
        if (j === lt + 2) return j;
        const c = buf.charCodeAt(j);
        if ((isWs(c) || c === 47 || c === 62) && j - lt - 2 === this.rawName.length && buf.slice(lt + 2, j).toLowerCase() === this.rawName) return 0;
        return j;
    }
    /// Script data, with the comment-like sections where "</script>" is text ("<!--" then "<script"). The text
    /// chunks are cut where lol-html cuts them.
    script(pos) {
        const buf = this.buf, len = buf.length;
        let i = pos + this.skip;
        let lt = -1;
        if (this.esc === 0) {
            lt = buf.indexOf('<', i);
        } else {
            let dashes = this.dashes;
            for (; i < len; i++) {
                const c = buf.charCodeAt(i);
                if (c === 60) { lt = i; break; }
                if (c === 45) { if (dashes < 2) dashes++; }
                else if (c === 62 && dashes === 2) {
                    // "-->" ends the section; the text goes on from the ">".
                    this.esc = 0;
                    this.dashes = 0;
                    this.skip = 0;
                    this.pos = i;
                    if (i > pos) this.text(pos, i);
                    return true;
                } else dashes = 0;
            }
            this.dashes = dashes;
            // (The text of such a section is given at a "<" or at its end, not at the end of a chunk.)
            if (lt === -1 && !this.last) { this.skip = len - pos; return false; }
        }
        if (lt === -1) { this.pos = len; this.skip = 0; this.text(pos, len); return true; }
        if (this.esc === 2) return this.scriptDouble(pos, lt);
        if (lt > pos) { this.pos = lt; this.skip = 0; this.text(pos, lt); return true; }
        // At a "<" (pos === lt).
        if (lt + 1 >= len) return this.textAtEnd(lt);
        const c = buf.charCodeAt(lt + 1);
        if (c === 47) {
            const j = this.endTagName(lt);
            if (j === -1) return this.textAtEnd(lt);
            if (j === 0) { this.esc = 0; return this.endTag(lt); }
            this.dashes = 0;
            this.pos = j;
            this.text(lt, j);
            return true;
        }
        if (this.esc === 0) {
            if (c === 33) {
                if (lt + 3 >= len && !this.last && '!--'.startsWith(buf.slice(lt + 1))) return false;
                if (buf.startsWith('!--', lt + 1)) { this.esc = 1; this.dashes = 2; this.skip = 4; return true; }
                this.pos = lt + 2;
                this.text(lt, lt + 2);
                return true;
            }
        } else if (isAlpha(c)) {
            const j = this.scriptWord(lt + 1);
            if (j === -1) return false;
            if (j > 0) {
                if (this.scriptExact) this.esc = 2;
                this.dashes = 0;
                this.skip = j - lt;
                return true;
            }
        }
        this.dashes = 0;
        this.pos = lt + 1;
        this.text(lt, lt + 1);
        return true;
    }
    /// A "<" in a double escaped section: "</script" ends it. The text before the "<" is given, but not after "--".
    scriptDouble(pos, lt) {
        const buf = this.buf, len = buf.length;
        if (lt > pos && this.dashes !== 2) { this.pos = lt; this.skip = 0; this.text(pos, lt); return true; }
        let next = lt + 1;
        if (next >= len || buf.charCodeAt(next) === 47) {
            const j = next >= len ? -1 : this.scriptWord(lt + 2);
            if (j === -1) {
                if (!this.last) { this.skip = lt - pos; return false; }
            } else if (j > 0 && this.scriptExact) {
                this.esc = 1;
                next = j;
            }
        }
        this.dashes = 0;
        this.skip = next - pos;
        return true;
    }
    /// The letters at 'i' when they start with "script": the index after them, with 'scriptExact' set when they are
    /// that word alone and a space, "/" or ">" follows. 0 when they do not; -1 when the input ends before that is known.
    scriptWord(i) {
        const buf = this.buf, len = buf.length;
        let j = i;
        while (j < len && isAlpha(buf.charCodeAt(j))) j++;
        if (j >= len && !this.last) return -1;
        if (j - i < 6 || buf.slice(i, i + 6).toLowerCase() !== 'script') return 0;
        const c = buf.charCodeAt(j);
        this.scriptExact = j - i === 6 && (isWs(c) || c === 47 || c === 62);
        return j;
    }
    // -- namespaces: what the HTML parser's tree builder would be in, from the tags alone --
    enterNs(ns) { this.nsStack.push(ns); this.ns = ns; }
    leaveNs() {
        if (this.nsStack.length > 1) this.nsStack.pop();
        this.ns = this.nsStack[this.nsStack.length - 1];
    }

    startTag(lt) {
        const buf = this.buf, len = buf.length;
        // (Most names are in lower case: such a name is not made a second time.)
        let i = lt + 2, c = 0, upper = buf.charCodeAt(lt + 1) <= 90;
        while (i < len && !isWs(c = buf.charCodeAt(i)) && c !== 47 && c !== 62) {
            if (c >= 65 && c <= 90) upper = true;
            i++;
        }
        const end = i >= len ? -1 : scanTag(buf, i, null);
        if (end === -1) return this.cutAtEnd(lt);
        const selfClosing = scSelf;
        if (this.endTextNode(lt)) return true;
        const name = upper ? lower(buf.slice(lt + 1, i)) : buf.slice(lt + 1, i);
        this.pos = end;
        const node = this.node;
        node.name = name;
        node.attrs = null;
        node.buf = buf;
        node.at = i;
        // The namespace, and the kind of text that follows.
        const nsBefore = this.ns;
        if (name === 'svg') this.enterNs(1);
        else if (name === 'math') this.enterNs(2);
        else if (nsBefore !== 0) {
            if (breakout.has(name) || (name === 'font' && (attrOf(node, 'color') !== null || attrOf(node, 'face') !== null || attrOf(node, 'size') !== null))) {
                this.leaveNs();
            } else if (!selfClosing) {
                if (nsBefore === 1 ? svgHtml.has(name) : mathHtml.has(name)) {
                    let html = true;
                    if (name === 'annotation-xml') {
                        const e = attrOf(node, 'encoding');
                        html = e !== null && (e.toLowerCase() === 'text/html' || e.toLowerCase() === 'application/xhtml+xml');
                    }
                    if (html) this.enterNs(0);
                }
            }
        } else {
            const m = textModes.get(name);
            if (m !== undefined) {
                this.mode = m;
                this.rawName = name;
                this.esc = 0;
                this.dashes = 0;
                this.skip = 0;
            }
        }
        // lol-html does not give the selectors a start tag in SVG or MathML whose handling depends on its attributes or
        // on "/>" (an integration point, font, annotation-xml) when the tag before it was an end tag and no handler
        // reads text, comments or the doctype. Bun has that behavior, so it is kept.
        const afterEnd = this.afterEnd;
        this.afterEnd = false;
        if (afterEnd && nsBefore !== 0 && this.textN === 0 && this.commentN === 0 && this.docDoctype.length === 0 &&
            (name === 'font' || (nsBefore === 1 ? svgHtml.has(name) : mathHtml.has(name)))) return true;
        const ns = this.ns;
        const can = ns === 0 ? !voidNames.has(name) : !selfClosing;
        // Its place among the children of its parent.
        const stack = this.stack;
        const top = stack.length - 1;
        const parent = top >= 0 ? stack[top] : this.root;
        const index = node.index = ++parent.n;
        let typeIndex = 0;
        if (this.needTypes) {
            const types = parent.types || (parent.types = new Map());
            typeIndex = (types.get(name) || 0) + 1;
            types.set(name, typeIndex);
        }
        node.typeIndex = typeIndex;
        // The selectors.
        const regs = this.regs;
        let matched = null;
        for (let r = 0; r < regs.length; r++) {
            const sels = regs[r].sels;
            for (let k = 0; k < sels.length; k++) {
                if (matchComplex(sels[k], node, stack, top)) {
                    if (matched === null) matched = [];
                    matched.push(regs[r]);
                    break;
                }
            }
        }
        if (matched === null) {
            if (can) {
                stack.push({ name, index, typeIndex, n: 0, types: null, attrs: this.needAncestors ? attrsOf(node) : noAttrs, regs: null,
                    endMut: null, onEnd: null, newName: null, removeContent: false });
            }
            return true;
        }
        const list = [];
        for (let k = 0; k < matched.length; k++) if (matched[k].element !== undefined) list.push(matched[k].element, matched[k].self);
        const s = { name: buf.slice(lt + 1, i), lname: name, attrs: attrsOf(node), selfClosing, ns, can, before: '', repl: '',
            startRemoved: false, afterStart: '', endMut: null, removeContent: false, onEnd: null, modified: false, renamed: false,
            inRemoved: this.suppress !== 0, raw: '', matched, index, typeIndex };
        if (list.length === 0) { this.finishStart(s, null); return true; }
        this.flushTo(lt);
        this.rawStart = end;
        s.raw = buf.slice(lt, end);
        const obj = Object.create(elementProto);
        kEl.set(obj, s);
        this.dispatch(list, 0, obj, this.finishStart, s);
        return true;
    }
    finishStart(s, obj) {
        if (obj !== null) {
            kEl.delete(obj);
            this.put(s.before);
            if (s.startRemoved) this.put(s.repl);
            else if (s.modified) {
                let tag = '<' + s.name;
                for (const a of s.attrs) tag += ' ' + a.raw;
                this.put(tag + (s.selfClosing ? (s.attrs.length !== 0 ? ' />' : '/>') : '>'));
            } else this.put(s.raw);
            this.put(s.afterStart);
        }
        if (!s.can) return;
        // The text and comment handlers of the selectors that matched listen until the element ends.
        let regs = null;
        for (const reg of s.matched) {
            if (reg.text === undefined && reg.comments === undefined) continue;
            if (regs === null) regs = [];
            regs.push(reg);
            if (reg.text !== undefined) { this.textCount[reg.index]++; this.textN++; this.textList = null; }
            if (reg.comments !== undefined) { this.commentCount[reg.index]++; this.commentN++; this.commentList = null; }
        }
        if (s.removeContent) this.suppress++;
        this.stack.push({ name: s.lname, index: s.index, typeIndex: s.typeIndex, n: 0, types: null, attrs: s.attrs, regs, endMut: s.endMut,
            onEnd: s.onEnd, newName: s.renamed ? s.name : null, removeContent: s.removeContent });
    }

    endTag(lt) {
        const buf = this.buf, len = buf.length;
        let i = lt + 3, c = 0, upper = buf.charCodeAt(lt + 2) <= 90;
        while (i < len && !isWs(c = buf.charCodeAt(i)) && c !== 47 && c !== 62) {
            if (c >= 65 && c <= 90) upper = true;
            i++;
        }
        const end = i >= len ? -1 : scanTag(buf, i, null);
        if (end === -1) return this.cutAtEnd(lt);
        if (this.endTextNode(lt)) return true;
        const name = upper ? lower(buf.slice(lt + 2, i)) : buf.slice(lt + 2, i);
        this.pos = end;
        this.mode = DATA;
        // (See startTag: an end tag that no handler looks at, read while no handler reads text or comments.)
        this.afterEnd = this.textN === 0 && this.commentN === 0;
        // The namespace.
        const ns = this.ns;
        if (ns === 0) {
            const n = this.nsStack.length;
            if (n > 1) {
                const prev = this.nsStack[n - 2];
                if (prev === 1 ? svgHtml.has(name) : prev === 2 && mathHtml.has(name)) this.leaveNs();
            }
        } else if ((ns === 1 && name === 'svg') || (ns === 2 && name === 'math') || name === 'p' || name === 'br') this.leaveNs();
        // The element it ends, with those that are open in it.
        const stack = this.stack;
        let k = stack.length - 1;
        while (k >= 0 && stack[k].name !== name) k--;
        if (k < 0) return true;
        let list = null;
        let tok = null;
        for (let j = stack.length - 1; j >= k; j--) {
            const e = stack[j];
            if (e.regs !== null) {
                for (const reg of e.regs) {
                    if (reg.text !== undefined) { this.textCount[reg.index]--; this.textN--; this.textList = null; }
                    if (reg.comments !== undefined) { this.commentCount[reg.index]--; this.commentN--; this.commentList = null; }
                }
            }
            // (What is not written yet is its content, which is not to go out.)
            if (e.removeContent) { this.flushTo(lt); this.suppress--; }
            if (e.endMut === null && e.onEnd === null && e.newName === null) continue;
            if (list === null) {
                list = [];
                tok = { before: '', after: '', removed: false, name: null, lname: name, raw: buf.slice(lt, end), obj: null };
            }
            // What the element's handler asked for takes the place of what an inner element left on the tag.
            list.push(() => {
                const m = e.endMut;
                if (m !== null) { tok.before = m.before; tok.after = m.after; tok.removed = m.removed; }
                if (e.newName !== null) tok.name = e.newName;
                if (e.onEnd === null) return undefined;
                if (tok.obj === null) { tok.obj = Object.create(endTagProto); kEnd.set(tok.obj, tok); }
                return e.onEnd(tok.obj);
            }, undefined);
        }
        stack.length = k;
        if (list === null) return true;
        this.afterEnd = false;
        this.flushTo(lt);
        this.rawStart = end;
        this.dispatch(list, 0, undefined, this.finishEnd, tok);
        return true;
    }
    finishEnd(tok) {
        if (tok.obj !== null) kEnd.delete(tok.obj);
        this.put(tok.before);
        if (!tok.removed) this.put(tok.name !== null ? '</' + tok.name + '>' : tok.raw);
        this.put(tok.after);
    }
}

// ---- HTMLRewriter ----
const kState = new WeakMap();  // HTMLRewriter -> { regs, docs }
function stateOf(r) {
    const s = kState.get(r);
    if (s === undefined) throw new TypeError('Expected an HTMLRewriter');
    return s;
}
function handlerOf(handlers, name) {
    const fn = handlers[name];
    if (fn !== undefined && typeof fn !== 'function') throw argError(name + ' must be a function');
    return fn;
}
function checkHandlers(handlers) {
    if (handlers === null || (typeof handlers !== 'object' && typeof handlers !== 'function')) throw argError('Expected object');
}

function HTMLRewriter() {
    if (new.target === undefined) throw makeError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', "HTMLRewriter constructor cannot be invoked without 'new'");
    kState.set(this, { regs: [], docs: [] });
}
const methods = {
    on(selector, handlers) {
        const s = stateOf(this);
        if (arguments.length < 2) throw argError('Missing argument');
        if (selector === undefined || selector === null) throw argError('Expected string');
        const parsed = parseSelector(`${selector}`);
        checkHandlers(handlers);
        s.regs.push({ sels: parsed.sels, ancestors: parsed.ancestors, types: parsed.types, element: handlerOf(handlers, 'element'),
            comments: handlerOf(handlers, 'comments'), text: handlerOf(handlers, 'text'), self: handlers, index: s.regs.length });
        return this;
    },
    onDocument(handlers) {
        const s = stateOf(this);
        if (arguments.length < 1) throw argError('Missing argument');
        checkHandlers(handlers);
        s.docs.push({ doctype: handlerOf(handlers, 'doctype'), comments: handlerOf(handlers, 'comments'), text: handlerOf(handlers, 'text'),
            end: handlerOf(handlers, 'end'), self: handlers });
        return this;
    },
    transform(input) {
        const s = stateOf(this);
        if (arguments.length < 1 || input === undefined) throw argError('Missing argument');
        if (typeof input === 'string' || input instanceof String) return fromBin(transformNow(s, toBin(String(input)), 'a string'));
        if (input instanceof ArrayBuffer || ArrayBuffer.isView(input) || (typeof SharedArrayBuffer === 'function' && input instanceof SharedArrayBuffer)) {
            const bytes = ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
            const out = text.encodeLatin1(transformNow(s, text.decodeLatin1(bytes, 0, bytes.length, false), 'an ArrayBuffer'));
            return out.buffer;
        }
        const { Response } = require('web/fetch_types');
        if (input instanceof Response) return transformResponse(s, input, Response);
        throw argError('Expected Response or Body');
    },
};
// (Bun's order of the prototype's members: the methods, then the constructor.)
const proto = {};
for (const name of Object.keys(methods)) {
    Object.defineProperty(proto, name, { value: methods[name], writable: true, enumerable: true, configurable: false });
}
Object.defineProperty(proto, 'constructor', { value: HTMLRewriter, writable: true, configurable: true });
Object.defineProperty(HTMLRewriter, 'prototype', { value: proto, writable: false });
Object.defineProperty(HTMLRewriter.prototype, Symbol.toStringTag, { value: 'HTMLRewriter', configurable: true });
internal.inspectForms.set(HTMLRewriter.prototype, (v) => ({ on: v.on, onDocument: v.onDocument, transform: v.transform }));

/// A whole document, with the result at once. A handler's promise must settle in the jobs that are due now (promise
/// reactions, process.nextTick): the result cannot wait for the event loop.
function transformNow(s, bin, what) {
    const run = new Run(s.regs.slice(), s.docs.slice());
    run.feed(bin, true);
    if (run.suspended) {
        native.drainJobs();
        if (run.suspended) {
            run.failed = true;
            throw new TypeError('HTMLRewriter.transform() cannot synchronously return ' + what + ' because a content handler returned a Promise that did not resolve within a microtask. Pass a Response instead and await its body');
        }
    }
    if (run.failed) throw run.error;
    return run.out.length === 1 ? run.out[0] : run.out.join('');
}

/// A Response whose body is the rewritten body of 'input'. The rewrite starts now and goes on as the input arrives,
/// read or not, as Bun does it; a read of the result gets all that is written by then. An error of a handler or of
/// the input is the error of the result's body.
function transformResponse(s, input, Response) {
    const state = input._bodyState;
    if (input.bodyUsed) throw argError('Response body already used');
    const run = new Run(s.regs.slice(), s.docs.slice());
    const { ReadableStream } = require('web/streams');
    let controller = null, reader = null;
    let written = '';     // what no read has taken yet
    let wanted = false;   // a read waits
    let over = false;     // the stream is closed or failed
    /// What the rewriter wrote goes to the stream when a read waits for it.
    const flush = () => {
        if (over) return;
        if (run.failed) {
            over = true;
            controller.error(run.error);
            return;
        }
        if (run.out.length !== 0) {
            written += run.out.length === 1 ? run.out[0] : run.out.join('');
            run.out = [];
        }
        if (wanted && written !== '') {
            wanted = false;
            const bytes = text.encodeLatin1(written);
            written = '';
            controller.enqueue(bytes);
        }
        if (run.phase === 2 && !run.suspended && written === '') {
            over = true;
            controller.close();
        }
    };
    // What the input holds when transform is called goes to the first read in one chunk, as in Bun.
    let held = 0;
    const later = () => { if (held === 0 || run.phase === 2 || run.failed) flush(); };
    const stream = new ReadableStream({
        start(c) { controller = c; },
        pull() { wanted = true; later(); },
        cancel(reason) {
            over = true;
            run.failed = true;
            return reader !== null ? reader.cancel(reason) : undefined;
        },
    }, { highWaterMark: 0 });
    run.onSettle = () => { later(); if (reader !== null && !over && !run.last) pump(); };
    const pump = () => {
        reader.read().then((r) => {
            if (over) return;
            if (held !== 0) held--;
            if (r.done) run.feed('', true);
            else {
                const b = r.value instanceof Uint8Array ? r.value : new Uint8Array(r.value.buffer || r.value, r.value.byteOffset || 0, r.value.byteLength);
                run.feed(text.decodeLatin1(b, 0, b.length, false), false);
            }
            if (!run.suspended) run.onSettle();
        }, (e) => {
            run.fail(e);
            flush();
        });
    };
    // A body that is in memory is rewritten before transform returns (up to a handler that waits).
    let source = null;
    if (!state || state.source === null) source = '';
    else if (state.stream === null) {
        if (state._text !== null) source = toBin(state._text);
        else if (state._src instanceof Uint8Array) source = text.decodeLatin1(state._src, 0, state._src.length, false);
    }
    if (source !== null) {
        if (state) state.used = true;
        run.feed(source, true);
        flush();
    } else {
        const body = input.body;
        const c = body._controller;
        if (c && c._queue) held = c._queue.length + (c._closeRequested ? 1 : 0);
        reader = body.getReader();
        pump();
    }
    // (The headers that the program set or the network gave: Bun does not copy the type that a body implies.)
    const status = input.status;
    const out = new Response(status === 204 || status === 205 || status === 304 ? null : stream, {
        status, statusText: input.statusText, headers: input._headers !== null || input._rawHeaders ? input.headers : undefined,
    });
    out._url = input._url;
    out._redirected = input._redirected;
    return out;
}

module.exports = { HTMLRewriter };
