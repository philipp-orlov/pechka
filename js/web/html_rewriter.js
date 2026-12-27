// HTMLRewriter: Cloudflare's streaming HTML rewriter, as Bun has it. The tokenizer, the open elements and the matching of the
// selectors are native (native.html, src/native/html_rewriter.hpp); here are the parser of the selectors, the objects that the
// handlers get, and the calls of the handlers.
'use strict';

const { makeError } = require('internal/errors');
const nhtml = native.html, text = native.text;

function argError(message) { return makeError(TypeError, 'ERR_INVALID_ARG_TYPE', message); }
function rewriterError(message) {
    const e = new Error(message);
    e.name = 'HTMLRewriterError';
    if (typeof e.stack === 'string') e.stack = e.stack.replace(/^Error/, 'HTMLRewriterError');
    return e;
}

// ---- strings ----
const REPLACEMENT = String.fromCharCode(0xfffd);
/// A program's string with one character for each byte of its UTF-8, as the selectors have their names.
function toBin(s) {
    if (text.byteLengthUtf8(s) === s.length) return s;
    const bytes = text.encodeUtf8(s);
    return text.decodeLatin1(bytes, 0, bytes.length, false);
}
/// ASCII lower case only: the bytes of a UTF-8 sequence must stay as they are.
function lower(s) { return /[A-Z]/.test(s) ? s.replace(/[A-Z]+/g, (m) => m.toLowerCase()) : s; }
function escapeText(s) {
    return /[&<>]/.test(s) ? s.replace(/[&<>]/g, (m) => m === '&' ? '&amp;' : m === '<' ? '&lt;' : '&gt;') : s;
}
/// The content a handler inserts: text is escaped unless the options say it is HTML.
function content(c, options) {
    if (c === undefined || c === null) throw argError('Expected string');
    const s = `${c}`;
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

/// A call of `on` as numbers and strings for the native side (registrationOf in natives_html.cpp).
function flat(reg, parsed) {
    const out = [(reg.element !== undefined) | (reg.text !== undefined) << 1 | (reg.comments !== undefined) << 2 | parsed.ancestors << 3 | parsed.types << 4,
        parsed.sels.length];
    const conditions = (conds) => {
        out.push(conds.length);
        for (const d of conds) {
            out.push(d.t);
            if (d.t === kNth) out.push(d.a, d.b, d.ofType | 0);
            else if (d.t === kNot) { out.push(d.star | 0, d.tags.length, ...d.tags); conditions(d.conds); }
            else if (d.t === kAttr) out.push(d.name, d.op, d.v, d.ci | 0);
            else out.push(d.v);
        }
    };
    for (const parts of parsed.sels) {
        out.push(parts.length);
        for (const { c, comb } of parts) {
            out.push((c.tag !== null) | c.never << 1 | (comb === '>') << 2);
            if (c.tag !== null) out.push(c.tag);
            conditions(c.conds);
        }
    }
    return out;
}

// ---- what a handler gets ----
// Each object is valid while its handlers run: its state is taken away when they are done.
/// A class of objects with a state that only this module sees.
const withState = () => class {
    #state;
    constructor(state) { this.#state = state; }
    static get(o) { return typeof o === 'object' && o !== null && #state in o ? o.#state : undefined; }
    static delete(o) { o.#state = undefined; }
};
const kEl = withState(), kText = withState(), kComment = withState(), kEnd = withState(), kDoctype = withState(), kDocEnd = withState(), kIter = withState();

if (internal.inspectForms === undefined) internal.inspectForms = new WeakMap();
/// A prototype as Bun's: members that can be listed and not deleted, a tag, no constructor. console.log shows an
/// instance by these members.
function makeProto(kind, tag, members) {
    const proto = kind.prototype;
    delete proto.constructor;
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

makeProto(kIter, 'AttributeIterator', {
    next() {
        // (A change of the attributes ends it, as in Bun.)
        const it = kIter.get(this), s = it === undefined ? undefined : kEl.get(it.el);
        if (s === undefined || s.changes !== it.changes || it.i >= it.list.length) return { value: undefined, done: true };
        return { value: [it.list[it.i++], it.list[it.i++]], done: false };
    },
    [Symbol.iterator]() { return this; },
});
if (internal.namedBySymbol === undefined) internal.namedBySymbol = new WeakSet();
internal.namedBySymbol.add(kIter.prototype[Symbol.iterator]);

makeProto(kEl, 'Element', {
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
        return new kIter({ el: this, list: nhtml.attributes(s.h), changes: s.changes, i: 0 });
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
        return nhtml.getAttribute(s.h, attrName(name));
    },
    hasAttribute(name) {
        const s = kEl.get(this);
        if (s === undefined) return false;
        return nhtml.getAttribute(s.h, attrName(name)) !== null;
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
        nhtml.removeAttribute(s.h, attrName(name));
        s.changes++;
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
        value = `${value}`;
        if (name === '') throw rewriterError("Attribute name can't be empty.");
        forbidden(name, ' \n\r\t\f=>/', 'attribute name');
        nhtml.setAttribute(s.h, name, value);
        s.changes++;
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
        return s === undefined ? undefined : lower(s.name !== null ? s.name : nhtml.tagName(s.h));
    },
    set tagName(value) {
        const s = kEl.get(this);
        if (s === undefined) return;
        const name = `${value}`;
        if (name === '') throw rewriterError("Tag name can't be empty.");
        if (!isAlpha(name.charCodeAt(0))) throw rewriterError('The first character of the tag name should be an ASCII alphabetical character.');
        forbidden(name, ' \n\r\t\f/>', 'tag name');
        s.name = name;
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

makeProto(kText, 'TextChunk', sorted(chunkMembers(kText, undefined), {
    get lastInTextNode() {
        const s = kText.get(this);
        return s === undefined ? undefined : s.last;
    },
    get text() {
        const s = kText.get(this);
        return s === undefined ? undefined : s.text;
    },
}));

makeProto(kComment, 'Comment', sorted(chunkMembers(kComment, null), {
    get text() {
        const s = kComment.get(this);
        return s === undefined ? null : s.text !== null ? s.text : (s.text = nhtml.text(s.h));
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

makeProto(kEnd, 'EndTag', {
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
        return s === undefined ? undefined : lower(s.name !== null ? s.name : nhtml.tagName(s.h));
    },
    set name(value) {
        const s = kEnd.get(this);
        if (s !== undefined) s.name = `${value}`;
    },
    remove() {
        const s = kEnd.get(this);
        if (s === undefined) return undefined;
        s.removed = true;
        return this;
    },
});

makeProto(kDoctype, 'DocType', {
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

makeProto(kDocEnd, 'DocEnd', {
    append(content_) {
        const s = kDocEnd.get(this);
        if (s === undefined) return null;
        s.after += content(content_, arguments[1]);
        return this;
    },
});

// ---- the rewriter of one document ----
const kMore = 0, kComment_ = 2, kDoctypeEvent = 3, kElement = 4, kEndTag = 5, kDocumentEnd = 6;  // Rewriter::Event

class Run {
    constructor(s) {
        const regs = this.regs = s.regs.slice(), docs = s.docs;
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
        if (s.selectors === null) s.selectors = nhtml.selectors(regs.map((r) => r.flat));
        this.h = nhtml.create(s.selectors, this.docText.length / 2, this.docComments.length / 2, this.docDoctype.length / 2, this.docEnd.length / 2);
        this.state = new Int32Array(3 + regs.length);  // what the event is about
        this.textList = null;
        this.commentList = null;
        this.open = [];          // what the handlers of the open elements asked for the end tags; the innermost is the last
        this.done = false;       // the end of the document is written
        this.suspended = false;  // a handler's promise is awaited
        this.failed = false;
        this.error = undefined;
        this.onSettle = null;    // called when work that was suspended is done or failed
    }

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
    handlersOf(comments, key, doc) {
        const list = [];
        for (const i of nhtml.listening(this.h, comments)) list.push(this.regs[i][key], this.regs[i].self);
        for (let i = 0; i < doc.length; i++) list.push(doc[i]);
        return list;
    }

    // -- the document --
    feed(chunk, last) {
        nhtml.feed(this.h, chunk, last);
        this.advance();
    }
    /// Goes on to the end of the input, or to a handler that waits.
    advance() {
        const { h, state } = this;
        while (!this.suspended && !this.failed) {
            const event = nhtml.next(h, state);
            if (typeof event === 'string') this.text(event);
            else if (event === kElement) this.element();
            else if (event === kEndTag) this.endTag();
            else if (event === kComment_) {
                if (state[1] !== 0 || this.commentList === null) this.commentList = this.handlersOf(true, 'comments', this.docComments);
                const s = { h, text: null, changed: false, before: '', after: '', repl: '', removed: false };
                this.dispatch(this.commentList, 0, new kComment(s), this.finishComment, s);
            } else if (event === kDoctypeEvent) this.doctype();
            else if (event === kDocumentEnd) {
                const s = { after: '' };
                this.dispatch(this.docEnd, 0, new kDocEnd(s), this.finishDocEnd, s);
            } else {
                this.done = event !== kMore;
                return;
            }
        }
    }
    finishDocEnd(s, obj) {
        kDocEnd.delete(obj);
        nhtml.answer(this.h, '', '', s.after);
    }

    text(str) {
        const { state } = this;
        if (state[1] !== 0 || this.textList === null) this.textList = this.handlersOf(false, 'text', this.docText);
        const s = { text: str, last: state[0] !== 0, before: '', after: '', repl: '', removed: false };
        this.dispatch(this.textList, 0, new kText(s), this.finishText, s);
    }
    finishText(s, obj) {
        kText.delete(obj);
        // (What no handler has changed goes out as it is with no word from here.)
        if (s.removed || s.before !== '' || s.after !== '') nhtml.answer(this.h, s.before, s.removed ? s.repl : undefined, s.after);
    }
    finishComment(s, obj) {
        kComment.delete(obj);
        if (s.removed || s.changed || s.before !== '' || s.after !== '')
            nhtml.answer(this.h, s.before, s.removed ? s.repl : s.changed ? '<!--' + s.text + '-->' : undefined, s.after);
    }
    doctype() {
        const m = /^[ \t\n\r\f]*([^ \t\n\r\f]*)[ \t\n\r\f]*(?:(public|system)[ \t\n\r\f]*(?:"([^"]*)"|'([^']*)')?[ \t\n\r\f]*(?:"([^"]*)"|'([^']*)')?)?/i.exec(nhtml.text(this.h));
        const pick = (a, b) => a !== undefined ? a : b !== undefined ? b : null;
        let publicId = null, systemId = null;
        if (m[2] !== undefined) {
            if (m[2].toLowerCase() === 'public') { publicId = pick(m[3], m[4]); systemId = pick(m[5], m[6]); }
            else systemId = pick(m[3], m[4]);
        }
        const s = { name: m[1] === '' ? null : lower(m[1]), publicId, systemId, removed: false };
        this.dispatch(this.docDoctype, 0, new kDoctype(s), this.finishDoctype, s);
    }
    finishDoctype(s, obj) {
        kDoctype.delete(obj);
        if (s.removed) nhtml.answer(this.h, '', '', '');
    }

    element() {
        const { h, state, regs } = this;
        const list = [], flags = state[1];
        for (let i = 0; i < state[0]; i++) {
            const reg = regs[state[3 + i]];
            if (reg.element !== undefined) list.push(reg.element, reg.self);
        }
        const s = { h, name: null, closedItself: (flags & 1) !== 0, selfClosing: (flags & 1) !== 0, ns: state[2], can: (flags & 2) !== 0, before: '', repl: '',
            startRemoved: false, afterStart: '', endMut: null, removeContent: false, onEnd: null, changes: 0, inRemoved: (flags & 4) !== 0 };
        this.dispatch(list, 0, new kEl(s), this.finishStart, s);
    }
    finishStart(s, obj) {
        kEl.delete(obj);
        const ends = s.can && (s.endMut !== null || s.onEnd !== null || s.name !== null);
        if (ends) this.open.push({ endMut: s.endMut, onEnd: s.onEnd, newName: s.name });
        // (What no handler has changed, or its attributes alone, goes out with no word from here.)
        if (ends || s.startRemoved || s.removeContent || s.name !== null || s.selfClosing !== s.closedItself || s.before !== '' || s.afterStart !== '') {
            nhtml.answerElement(this.h, s.selfClosing | s.removeContent << 1, s.before, s.startRemoved ? s.repl : undefined, s.afterStart, ends,
                s.name !== null ? s.name : undefined);
        }
    }

    endTag() {
        const list = [];
        const tok = { h: this.h, before: '', after: '', removed: false, name: null, obj: null };
        // (From the innermost element.) What the element's handler asked for takes the place of what an inner element left
        // on the tag.
        const starts = (e) => {
            const m = e.endMut;
            if (m !== null) { tok.before = m.before; tok.after = m.after; tok.removed = m.removed; }
            if (e.newName !== null) tok.name = e.newName;
            if (e.onEnd !== null && tok.obj === null) tok.obj = new kEnd(tok);
            return e.onEnd;
        };
        if (this.state[0] === 1) {
            const f = starts(this.open.pop());
            if (f !== null) list.push(f, undefined);
        } else {
            for (let n = this.state[0]; n !== 0; n--) {
                const e = this.open.pop();
                list.push(() => { const f = starts(e); return f !== null ? f(tok.obj) : undefined; }, undefined);
            }
        }
        this.dispatch(list, 0, tok.obj, this.finishEnd, tok);
    }
    finishEnd(tok) {
        if (tok.obj !== null) kEnd.delete(tok.obj);
        nhtml.answerEndTag(this.h, tok.before, tok.name !== null ? tok.name : undefined, tok.removed, tok.after);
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
    kState.set(this, { regs: [], docs: [], selectors: null });
}
const methods = {
    on(selector, handlers) {
        const s = stateOf(this);
        if (arguments.length < 2) throw argError('Missing argument');
        if (selector === undefined || selector === null) throw argError('Expected string');
        const parsed = parseSelector(`${selector}`);
        checkHandlers(handlers);
        const reg = { element: handlerOf(handlers, 'element'), comments: handlerOf(handlers, 'comments'), text: handlerOf(handlers, 'text'), self: handlers, flat: null };
        reg.flat = flat(reg, parsed);
        s.regs.push(reg);
        s.selectors = null;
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
        if (typeof input === 'string' || input instanceof String) return transformNow(s, String(input), true, 'a string') || '';
        if (input instanceof ArrayBuffer || ArrayBuffer.isView(input) || (typeof SharedArrayBuffer === 'function' && input instanceof SharedArrayBuffer)) {
            const bytes = ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
            const out = transformNow(s, bytes, false, 'an ArrayBuffer');
            return out === undefined ? new ArrayBuffer(0) : out.buffer;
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
function transformNow(s, input, asText, what) {
    const run = new Run(s);
    run.feed(input, true);
    if (run.suspended) {
        native.drainJobs();
        if (run.suspended) {
            run.failed = true;
            throw new TypeError('HTMLRewriter.transform() cannot synchronously return ' + what + ' because a content handler returned a Promise that did not resolve within a microtask. Pass a Response instead and await its body');
        }
    }
    if (run.failed) throw run.error;
    return nhtml.take(run.h, asText);
}

/// A Response whose body is the rewritten body of 'input'. The rewrite starts now and goes on as the input arrives,
/// read or not, as Bun does it; a read of the result gets all that is written by then. An error of a handler or of
/// the input is the error of the result's body.
function transformResponse(s, input, Response) {
    const state = input._bodyState;
    if (input.bodyUsed) throw argError('Response body already used');
    const run = new Run(s);
    const { ReadableStream } = require('web/streams');
    let controller = null, reader = null;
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
        if (wanted) {
            const bytes = nhtml.take(run.h, false);
            if (bytes !== undefined) {
                wanted = false;
                controller.enqueue(bytes);
            }
        }
        if (run.done && !nhtml.written(run.h)) {
            over = true;
            controller.close();
        }
    };
    // What the input holds when transform is called goes to the first read in one chunk, as in Bun.
    let held = 0;
    let ended = false;    // the input is
    const later = () => { if (held === 0 || run.done || run.failed) flush(); };
    const stream = () => new ReadableStream({
        start(c) { controller = c; },
        pull() { wanted = true; later(); },
        cancel(reason) {
            over = true;
            run.failed = true;
            return reader !== null ? reader.cancel(reason) : undefined;
        },
    }, { highWaterMark: 0 });
    run.onSettle = () => { later(); if (reader !== null && !over && !ended) pump(); };
    const pump = () => {
        reader.read().then((r) => {
            if (over) return;
            if (held !== 0) held--;
            if (r.done) {
                ended = true;
                run.feed('', true);
            } else {
                const b = r.value instanceof Uint8Array ? r.value : new Uint8Array(r.value.buffer || r.value, r.value.byteOffset || 0, r.value.byteLength);
                run.feed(b, false);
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
        if (state._text !== null) source = state._text;
        else if (state._src instanceof Uint8Array) source = state._src;
    }
    let result;
    if (source !== null) {
        if (state) state.used = true;
        run.feed(source, true);
        // (Bytes that are all there need no stream until something reads them as one.)
        if (run.done) result = nhtml.take(run.h, false) || new Uint8Array(0);
        else {
            result = stream();
            flush();
        }
    } else {
        const body = input.body;
        const c = body._controller;
        if (c && c._queue) held = c._queue.length + (c._closeRequested ? 1 : 0);
        reader = body.getReader();
        result = stream();
        pump();
    }
    // (The headers that the program set or the network gave: Bun does not copy the type that a body implies.)
    const status = input.status;
    const out = new Response(status === 204 || status === 205 || status === 304 ? null : result, {
        status, statusText: input.statusText, headers: input._headers !== null || input._rawHeaders ? input.headers : undefined,
    });
    out._url = input._url;
    out._redirected = input._redirected;
    return out;
}

module.exports = { HTMLRewriter };
