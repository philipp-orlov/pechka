// Bun.XML as Bun 1.4.5 makes it: parse() is a non-validating XML 1.0 parser with Bun's error texts, the
// internal DTD subset (entities, attribute defaults) and the compact or node result shape; stringify() writes
// both shapes back.
'use strict';

const hasOwn = Object.prototype.hasOwnProperty;

// Bit 1: the ASCII character can start a Name. Bit 2: it can continue a Name.
const kAscii = new Uint8Array(128);
for (let c = 65; c <= 90; c++) { kAscii[c] = 3; kAscii[c + 32] = 3; }
for (let c = 48; c <= 57; c++) kAscii[c] = 2;
kAscii[58] = 3; kAscii[95] = 3; kAscii[45] = 2; kAscii[46] = 2;

function startHigh(c) {
    return (c >= 0xC0 && c <= 0x2FF && c !== 0xD7 && c !== 0xF7) || (c >= 0x370 && c <= 0x1FFF && c !== 0x37E) ||
        c === 0x200C || c === 0x200D || (c >= 0x2070 && c <= 0x218F) || (c >= 0x2C00 && c <= 0x2FEF) ||
        (c >= 0x3001 && c <= 0xD7FF) || (c >= 0xF900 && c <= 0xFDCF) || (c >= 0xFDF0 && c <= 0xFFFD);
}
function charHigh(c) {
    return startHigh(c) || c === 0xB7 || (c >= 0x300 && c <= 0x36F) || c === 0x203F || c === 0x2040;
}
/// True when a Name can start at s[i]. Planes 1 to 14 are name characters, so a surrogate pair counts.
function startsName(s, i) {
    const c = s.charCodeAt(i);
    if (c < 128) return (kAscii[c] & 1) !== 0;
    if (c >= 0xD800 && c <= 0xDFFF) {
        if (c > 0xDB7F) return false;
        const d = s.charCodeAt(i + 1);
        return d >= 0xDC00 && d <= 0xDFFF;
    }
    return startHigh(c);
}
/// The index after the run of name characters that starts at s[i].
function nameRun(s, i) {
    const n = s.length;
    while (i < n) {
        const c = s.charCodeAt(i);
        if (c < 128) { if (kAscii[c] & 2) i++; else break; }
        else if (c >= 0xD800 && c <= 0xDFFF) {
            if (c > 0xDB7F) break;
            const d = s.charCodeAt(i + 1);
            if (d >= 0xDC00 && d <= 0xDFFF) i += 2; else break;
        } else if (charHigh(c)) i++;
        else break;
    }
    return i;
}

const kBadRe = new RegExp('[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F' + String.fromCharCode(0xFFFE, 0xFFFF) + ']');
/// The index of the first character that XML does not permit, or -1.
function firstBad(s) {
    let m = s.search(kBadRe);
    if (!s.isWellFormed()) {
        const n = m < 0 ? s.length : m;
        for (let i = 0; i < n; i++) {
            const c = s.charCodeAt(i);
            if (c < 0xD800 || c > 0xDFFF) continue;
            if (c <= 0xDBFF) { const d = s.charCodeAt(i + 1); if (d >= 0xDC00 && d <= 0xDFFF) { i++; continue; } }
            return i;
        }
    }
    return m;
}

function hex(n, width) { return n.toString(16).toUpperCase().padStart(width, '0'); }
/// One character as Bun's error texts name it.
function describe(s, i) {
    const c = s.codePointAt(i);
    if (c === 32) return 'space';
    if (c === 9) return 'tab';
    if (c === 10 || c === 13) return 'newline';
    if (c < 32 || c === 127) return 'control character 0x' + hex(c, 2);
    if (c < 127) return "'" + s[i] + "'";
    if (c <= 0x9F || (c >= 0xD800 && c <= 0xDFFF)) return 'U+' + hex(c, 4);
    return "'" + String.fromCodePoint(c) + "' (U+" + hex(c, 4) + ')';
}

function fail(message) { throw new SyntaxError('XML Parse error: ' + message); }
function argError(message) {
    const e = new TypeError(message);
    e.code = 'ERR_INVALID_ARG_TYPE';
    return e;
}
function setKey(o, key, value) {
    // A plain assignment to __proto__ changes the prototype and adds no key.
    if (key === '__proto__') Object.defineProperty(o, key, { value, writable: true, enumerable: true, configurable: true });
    else o[key] = value;
}

const kPredefined = new Map([['lt', '<'], ['gt', '>'], ['amp', '&'], ['quot', '"'], ['apos', "'"]]);
const kNonSpace = /[^ \t\n\r]/;
const kAttrSlow = /[<&\t\n\r]/;
const kDeclNames = ['version', 'encoding', 'standalone'];
const kDeclKeywords = ['DOCTYPE', 'ELEMENT', 'ATTLIST', 'ENTITY', 'NOTATION'];
const kAttrTypes = new Set(['CDATA', 'ID', 'IDREF', 'IDREFS', 'ENTITY', 'ENTITIES', 'NMTOKEN', 'NMTOKENS']);
const kPubidRe = /[^ \n\ra-zA-Z0-9\-'()+,.\/:=?;!*#@$_%]/;
const kPeNotAllowed = 'Parameter entity references are not allowed inside markup declarations in the internal subset';
const kXmlReserved = "'<?xml' is reserved for the XML declaration, which is only allowed at the very start of the document";
const kStackError = 'Maximum call stack size exceeded.';

const T_EOF = 0, T_NAME = 1, T_PUNCT = 2, T_SLASHGT = 3, T_HASH = 4, T_PEREF = 5, T_LT = 6, T_LTS = 7, T_DECL = 8,
    T_COMMENT = 9, T_PI = 10;

/// Builds the compact shape: text-only elements are strings, repeated names are arrays.
class CompactBuilder {
    constructor() { this.prefix = '@'; this.stack = []; this.cur = null; this.result = undefined; }
    open(name, attrs) {
        const p = this.cur;
        if (p !== null) {
            // Whitespace between child elements is not text.
            if (p.pend !== '') { if (kNonSpace.test(p.pend)) this.flush(p); p.pend = ''; }
            p.kids = true;
            this.stack.push(p);
        }
        this.cur = { name, o: attrs, pend: '', kids: false };
    }
    flush(e) {
        const o = e.o === null ? (e.o = {}) : e.o;
        const t = o['#text'];
        o['#text'] = t === undefined ? e.pend : t + e.pend;
    }
    text(t) { const e = this.cur; e.pend = e.pend === '' ? t : e.pend + t; }
    /// Adds the text s[i..j). Skips white space that open() or close() would drop, to save the copy.
    run(s, i, j) {
        const e = this.cur;
        if (e.pend === '' && s.charCodeAt(j) === 60) {
            const c1 = s.charCodeAt(j + 1);
            if (c1 === 47 ? e.kids : c1 !== 33 && c1 !== 63) {
                let k = i, c = s.charCodeAt(k);
                while (c === 32 || c === 10 || c === 9 || c === 13) c = s.charCodeAt(++k);
                if (k === j) return;
            }
        }
        const t = s.slice(i, j);
        e.pend = e.pend === '' ? t : e.pend + t;
    }
    comment() {}
    pi() {}
    close() {
        const e = this.cur;
        let v;
        if (!e.kids && e.o === null) v = e.pend;
        else {
            if (e.pend !== '' && (!e.kids || kNonSpace.test(e.pend))) this.flush(e);
            v = e.o;
        }
        const name = e.name;
        if (this.stack.length === 0) {
            this.cur = null;
            this.result = {};
            setKey(this.result, name, v);
            return;
        }
        const p = this.cur = this.stack.pop();
        const o = p.o === null ? (p.o = {}) : p.o;
        const old = o[name];
        // The first test is the fast one. The second one skips the names that Object.prototype has.
        if (old !== undefined && hasOwn.call(o, name)) {
            if (Array.isArray(old)) old.push(v); else o[name] = [old, v];
        } else setKey(o, name, v);
    }
}

/// Builds { name, attributes, children } nodes and keeps comments and processing instructions.
class NodeBuilder {
    constructor() { this.prefix = ''; this.stack = []; this.cur = null; this.result = undefined; }
    open(name, attrs) {
        const node = { name, attributes: attrs === null ? {} : attrs, children: [] };
        if (this.cur === null) this.result = node;
        else { this.cur.children.push(node); this.stack.push(this.cur); }
        this.cur = node;
    }
    text(t) {
        if (t === '') return;
        const c = this.cur.children, last = c.length - 1;
        if (last >= 0 && typeof c[last] === 'string') c[last] += t; else c.push(t);
    }
    run(s, i, j) { this.text(s.slice(i, j)); }
    comment(t) { this.cur.children.push({ comment: t }); }
    pi(target, data) { this.cur.children.push({ target, data }); }
    close() { this.cur = this.stack.length === 0 ? null : this.stack.pop(); }
}

class Parser {
    constructor(text, direct, utf8, compact, bom) {
        // The parser sees line ends as one line feed.
        if (text.indexOf('\r') >= 0) text = text.replace(/\r\n?/g, '\n');
        this.s = text;
        this.i = 0;
        this.bad = firstBad(text);
        // The input stack: an entity replacement text is parsed as nested input.
        this.frames = [];
        this.curName = null;
        this.curId = 0;
        this.ids = 0;
        this.direct = direct;
        this.indirect = 0;
        this.utf8 = utf8;
        this.compact = compact;
        this.b = compact ? new CompactBuilder() : new NodeBuilder();
        this.names = [];
        this.owners = [];
        this.maxDepth = 0;
        this.ents = null;
        this.pents = null;
        this.attl = null;
        this.standalone = false;
        // True when a reference to an entity that is not declared is kept as text.
        this.tolerant = false;
        // True after a parameter entity that the parser cannot read: later declarations are not used.
        this.stopDecls = false;
        this.dtd = false;
        this.inDecl = false;
        this.declDepth = 0;
        // True when the next tok() call returns the current token again.
        this.unread = false;
        this.bom = bom;
        this.tt = T_EOF;
        this.tv = '';
        this.tsp = false;
        this.tname = false;
        this.piTarget = '';
        this.piData = '';
    }

    run() {
        const s = this.s;
        if (this.bom && s.charCodeAt(0) === 0xFEFF) this.i = 1;
        if (s.startsWith('<?xml', this.i) && nameRun(s, this.i + 5) === this.i + 5) this.xmlDecl();
        let doctype = false;
        for (;;) {
            const start = this.skipSpace();
            const t = this.tok();
            if (t === T_COMMENT || t === T_PI) continue;
            if (t === T_LT) { this.i = start; break; }
            if (t === T_EOF) fail('XML document must have a root element');
            if (t === T_DECL && this.tv === '<!DOCTYPE') {
                if (doctype) fail('Only one document type declaration is allowed');
                doctype = true;
                this.doctype();
                continue;
            }
            if (t === T_DECL || t === T_PEREF) fail('Markup declarations and parameter-entity references are only allowed in the document type declaration');
            fail('Expected the root element but found ' + this.tokDesc());
        }
        this.startTag();
        if (this.names.length !== 0) this.content();
        for (;;) {
            const t = this.tok();
            if (t === T_COMMENT || t === T_PI) continue;
            if (t === T_EOF) break;
            if (t === T_LT) fail('Only one root element is allowed');
            fail('Unexpected ' + this.tokDesc() + ' after the root element');
        }
        // Bun builds the result with recursion and overflows the stack at these depths.
        if (this.maxDepth > (this.compact ? 20204 : 10102)) throw new RangeError(kStackError);
        return this.b.result;
    }

    skipSpace() {
        const s = this.s;
        let i = this.i, c = s.charCodeAt(i);
        while (c === 32 || c === 10 || c === 9 || c === 13) c = s.charCodeAt(++i);
        return i;
    }
    descAt(i) {
        if (i < this.s.length) return describe(this.s, i);
        return this.curName === null ? 'end of input' : "the end of entity '" + this.curName + "'";
    }
    invalid(i) { fail('Invalid character in XML: ' + describe(this.s, i)); }
    /// Throws when the first invalid character of the document is in [from, to).
    check(from, to) {
        if (this.bad >= from && this.bad < to && this.curName === null) this.invalid(this.bad);
    }

    enter(name, ent) {
        if (this.curName === name) fail("Entity '" + name + "' refers to itself");
        const frames = this.frames;
        for (let k = frames.length - 1; k >= 0; k--) if (frames[k].name === name) fail("Entity '" + name + "' refers to itself");
        if (frames.length >= 256) fail('Entity references are nested too deeply');
        this.count(ent);
        frames.push({ s: this.s, i: this.i, name: this.curName, id: this.curId });
        this.s = ent.text;
        this.i = 0;
        this.curName = name;
        this.curId = ++this.ids;
    }
    leave() {
        const f = this.frames.pop();
        this.s = f.s;
        this.i = f.i;
        this.curName = f.name;
        this.curId = f.id;
    }
    /// The guard against entity bombs: at most 100 times the document size after the first MiB.
    count(ent) {
        if (ent.len < 0) ent.len = this.utf8 ? Buffer.byteLength(ent.text) : ent.text.length;
        this.indirect += ent.len;
        const total = this.direct + this.indirect;
        if (total > 1048576 && total > 100 * this.direct) fail('Entity expansion exceeds the amplification limit');
    }

    /// The token lexer for the prolog, the DTD and the error texts of tags.
    tok() {
        if (this.unread) { this.unread = false; return this.tt; }
        let s = this.s, i = this.i, sp = false;
        for (;;) {
            let c = s.charCodeAt(i);
            while (c === 32 || c === 10 || c === 9 || c === 13) { sp = true; c = s.charCodeAt(++i); }
            if (i < s.length) break;
            this.i = i;
            this.tsp = sp;
            // A parameter entity ends between declarations as if it ended with a space.
            if (!this.dtd || this.curName === null) return this.tt = T_EOF;
            this.leave();
            s = this.s;
            i = this.i;
            sp = true;
        }
        this.tsp = sp;
        if (i === this.bad && this.curName === null) this.invalid(i);
        const c = s.charCodeAt(i);
        if (c === 60) {
            const c1 = s.charCodeAt(i + 1);
            if (c1 === 33) {
                if (s.startsWith('--', i + 2)) { this.i = i; this.tv = this.comment(); return this.tt = T_COMMENT; }
                if (s.startsWith('[CDATA[', i + 2)) fail('CDATA sections are only allowed inside elements');
                if (this.dtd && s.charCodeAt(i + 2) === 91) fail('Conditional sections are only allowed in the external DTD subset');
                for (const kw of kDeclKeywords) {
                    if (s.startsWith(kw, i + 2)) { this.tv = '<!' + kw; this.i = i + 2 + kw.length; return this.tt = T_DECL; }
                }
                fail("'<!' must begin a comment, '<![CDATA[', or a DOCTYPE, ELEMENT, ATTLIST, ENTITY or NOTATION declaration");
            }
            if (c1 === 63) { this.i = i; this.pi(); return this.tt = T_PI; }
            const from = c1 === 47 ? i + 2 : i + 1;
            if (!startsName(s, from)) fail("Expected an element name after '" + (c1 === 47 ? '</' : '<') + "' but found " + this.descAt(from));
            this.i = nameRun(s, from);
            this.tv = s.slice(from, this.i);
            return this.tt = c1 === 47 ? T_LTS : T_LT;
        }
        if (c === 37 && startsName(s, i + 1)) {
            const e = nameRun(s, i + 1);
            this.tv = s.slice(i + 1, e);
            if (s.charCodeAt(e) !== 59) fail("Expected ';' to end the parameter entity reference '" + this.tv + "'");
            this.i = e + 1;
            if (!this.inDecl) return this.tt = T_PEREF;
            // Inside a parameter entity, a reference in a declaration is replaced in place.
            if (this.curName === null) fail(kPeNotAllowed);
            this.peRef(this.tv);
            const t = this.tok();
            this.tsp = true;
            return t;
        }
        if (c === 35) {
            const e = nameRun(s, i + 1);
            if (e === i + 1) fail("Expected a keyword after '#' but found " + this.descAt(e));
            this.tv = s.slice(i + 1, e);
            this.i = e;
            return this.tt = T_HASH;
        }
        if (c === 47) {
            if (s.charCodeAt(i + 1) !== 62) fail("Expected '>' after '/' but found " + this.descAt(i + 1));
            this.i = i + 2;
            return this.tt = T_SLASHGT;
        }
        const e = nameRun(s, i);
        if (e > i) {
            this.tv = s.slice(i, e);
            this.tname = startsName(s, i);
            this.i = e;
            return this.tt = T_NAME;
        }
        this.tv = String.fromCodePoint(s.codePointAt(i));
        this.i = i + this.tv.length;
        return this.tt = T_PUNCT;
    }
    tokDesc() {
        switch (this.tt) {
            case T_EOF: return this.descAt(this.s.length);
            case T_NAME: return "'" + this.tv + "'";
            case T_PUNCT: return describe(this.tv, 0);
            case T_SLASHGT: return "'/>'";
            case T_HASH: return "'#" + this.tv + "'";
            case T_PEREF: return "'%" + this.tv + ";'";
            case T_LT: return "'<" + this.tv + "'";
            case T_LTS: return "'</" + this.tv + "'";
            case T_DECL: return "'" + this.tv + "'";
            case T_COMMENT: return 'a comment';
            default: return 'a processing instruction';
        }
    }
    isPunct(ch) { return this.tt === T_PUNCT && this.tv === ch; }

    /// Reads the comment at this.i and returns its text.
    comment() {
        const s = this.s, start = this.i + 4, e = s.indexOf('--', start);
        if (e < 0) { this.check(start, s.length); fail('Unterminated comment'); }
        this.check(start, e);
        if (s.charCodeAt(e + 2) !== 62) fail("'--' is not allowed inside a comment");
        this.i = e + 3;
        return s.slice(start, e);
    }
    /// Reads the processing instruction at this.i into piTarget and piData.
    pi() {
        const s = this.s, i = this.i + 2;
        if (!startsName(s, i)) fail("Expected a processing instruction target after '<?' but found " + this.descAt(i));
        const e = nameRun(s, i), target = s.slice(i, e);
        if (e - i === 3 && target.toLowerCase() === 'xml') fail(kXmlReserved);
        this.piTarget = target;
        if (s.startsWith('?>', e)) { this.piData = ''; this.i = e + 2; return; }
        let c = s.charCodeAt(e);
        if (c !== 32 && c !== 10 && c !== 9 && c !== 13) fail("Expected whitespace or '?>' after the processing instruction target but found " + this.descAt(e));
        let d = e + 1;
        c = s.charCodeAt(d);
        while (c === 32 || c === 10 || c === 9 || c === 13) c = s.charCodeAt(++d);
        const q = s.indexOf('?>', d);
        if (q < 0) { this.check(d, s.length); fail('Unterminated processing instruction'); }
        this.check(d, q);
        this.piData = s.slice(d, q);
        this.i = q + 2;
    }

    /// Reads the character reference at this.i and returns the character.
    charRef() {
        const s = this.s;
        let i = this.i + 2, cp = 0, radix = 10;
        if (s.charCodeAt(i) === 120) { radix = 16; i++; }
        const start = i;
        for (;; i++) {
            const c = s.charCodeAt(i);
            let d;
            if (c >= 48 && c <= 57) d = c - 48;
            else if (radix === 16 && (c | 32) >= 97 && (c | 32) <= 102) d = (c | 32) - 87;
            else break;
            if (cp < 0x110000) cp = cp * radix + d;
        }
        if (i === start || s.charCodeAt(i) !== 59) fail("Invalid character reference: expected a number followed by ';' but found " + this.descAt(i));
        if (!(cp === 9 || cp === 10 || cp === 13 || (cp >= 32 && cp <= 0xD7FF) || (cp >= 0xE000 && cp <= 0xFFFD) || (cp >= 0x10000 && cp <= 0x10FFFF))) {
            fail("Character reference '" + s.slice(this.i, i + 1) + "' is not a valid XML character");
        }
        this.i = i + 1;
        return String.fromCodePoint(cp);
    }
    /// Reads the entity reference at this.i and returns the name.
    entName() {
        const s = this.s, i = this.i + 1;
        if (!startsName(s, i)) fail("Expected an entity name after '&' but found " + this.descAt(i));
        const e = nameRun(s, i);
        if (s.charCodeAt(e) !== 59) fail("Expected ';' after the entity name but found " + this.descAt(e));
        this.i = e + 1;
        return s.slice(i, e);
    }

    /// Reads the quoted attribute value at this.i. With noExpand, entities are checked and not expanded.
    attrValue(noExpand) {
        const s = this.s, start = this.i + 1, q = s.charCodeAt(this.i), n = s.length;
        // One pass finds the end quote and tells if the value needs the slow path.
        let e = start, plain = true;
        for (; e < n; e++) {
            const c = s.charCodeAt(e);
            if (c === q) break;
            if (c === 38 || c === 60 || c === 10 || c === 9 || c === 13) plain = false;
        }
        if (e === n) e = -1;
        else if (plain && !(this.bad >= start && this.bad < e && this.curName === null)) { this.i = e + 1; return s.slice(start, e); }
        const v = this.attrText(start, e < 0 ? s.length : e, noExpand);
        if (e < 0) fail('Unterminated attribute value');
        this.i = e + 1;
        return v;
    }
    /// Normalizes s[i..end) as attribute text: white space becomes a space and references are expanded.
    attrText(i, end, noExpand) {
        const s = this.s, bad = this.curName === null ? this.bad : -1;
        let out = '', run = i;
        while (i < end) {
            const c = s.charCodeAt(i);
            if (i === bad) this.invalid(i);
            if (c === 60) fail("'<' is not allowed in attribute values");
            if (c === 38) {
                out += s.slice(run, i);
                this.i = i;
                if (s.charCodeAt(i + 1) === 35) out += this.charRef();
                else out += this.attrEntity(this.entName(), noExpand);
                run = i = this.i;
                continue;
            }
            if (c === 9 || c === 10 || c === 13) { out += s.slice(run, i) + ' '; run = i + 1; }
            i++;
        }
        return out + s.slice(run, end);
    }
    attrEntity(name, noExpand) {
        const p = kPredefined.get(name);
        if (p !== undefined) return p;
        if (noExpand) return '';
        const ent = this.ents === null ? undefined : this.ents.get(name);
        if (ent === undefined) {
            if (this.tolerant) return '&' + name + ';';
            fail("Entity '" + name + "' is not declared");
        }
        if (ent.unparsed) fail("Unparsed entity '" + name + "' cannot be referenced");
        if (ent.text === null) fail("Attribute values cannot reference external entity '" + name + "'");
        this.enter(name, ent);
        const v = kAttrSlow.test(ent.text) ? this.attrText(0, ent.text.length, false) : ent.text;
        this.leave();
        return v;
    }

    /// Reads the start tag at this.i and opens the element.
    startTag() {
        const s = this.s, prefix = this.b.prefix;
        let i = this.i + 1;
        if (!startsName(s, i)) fail("Expected an element name after '<' but found " + this.descAt(i));
        let e = nameRun(s, i);
        const name = s.slice(i, e);
        let attrs = null, empty = false;
        i = e;
        for (;;) {
            let c = s.charCodeAt(i), sp = false;
            while (c === 32 || c === 10 || c === 9 || c === 13) { sp = true; c = s.charCodeAt(++i); }
            if (c === 62) { i++; break; }
            if (c === 47) {
                if (s.charCodeAt(i + 1) !== 62) fail("Expected '>' after '/' but found " + this.descAt(i + 1));
                i += 2;
                empty = true;
                break;
            }
            if (!startsName(s, i)) {
                this.i = i;
                this.tok();
                fail("Expected an attribute name, '>' or '/>' in the start tag but found " + this.tokDesc());
            }
            e = nameRun(s, i);
            const an = s.slice(i, e);
            if (!sp) fail("Whitespace is required before '" + an + "'");
            i = e;
            c = s.charCodeAt(i);
            while (c === 32 || c === 10 || c === 9 || c === 13) c = s.charCodeAt(++i);
            if (c !== 61) { this.i = i; this.tok(); fail("Expected '=' after the attribute name but found " + this.tokDesc()); }
            c = s.charCodeAt(++i);
            while (c === 32 || c === 10 || c === 9 || c === 13) c = s.charCodeAt(++i);
            if (c !== 34 && c !== 39) { this.i = i; this.tok(); fail('Expected a quoted attribute value but found ' + this.tokDesc()); }
            this.i = i;
            const v = this.attrValue(false);
            i = this.i;
            const key = prefix + an;
            if (attrs === null) attrs = {};
            else if (attrs[key] !== undefined && hasOwn.call(attrs, key)) fail("Duplicate attribute '" + an + "'");
            setKey(attrs, key, v);
        }
        this.i = i;
        if (this.attl !== null) attrs = this.applyDefaults(name, attrs, prefix);
        this.b.open(name, attrs);
        if (empty) {
            if (this.names.length >= this.maxDepth) this.maxDepth = this.names.length + 1;
            this.b.close();
            return;
        }
        this.names.push(name);
        this.owners.push(this.curId);
        const depth = this.names.length;
        if (depth > this.maxDepth) {
            this.maxDepth = depth;
            if (depth > 100000) throw new RangeError(kStackError);
        }
    }
    /// Adds the ATTLIST defaults and normalizes the values of attributes that are not CDATA.
    applyDefaults(name, attrs, prefix) {
        const list = this.attl.get(name);
        if (list === undefined) return attrs;
        for (const [an, d] of list) {
            const key = prefix + an;
            if (attrs !== null && hasOwn.call(attrs, key)) {
                if (!d.cdata) attrs[key] = tokenized(attrs[key]);
            } else if (d.def !== undefined) {
                if (attrs === null) attrs = {};
                setKey(attrs, key, d.def);
            }
        }
        return attrs;
    }

    /// Parses element content until the root element closes.
    content() {
        const b = this.b, names = this.names;
        let s = this.s, i = this.i;
        // The next index of each mark, or -2 when it is not known for this input.
        let lt = -2, amp = -2, cdEnd = -2;
        for (;;) {
            if (lt !== -1 && lt < i) lt = s.indexOf('<', i);
            if (amp !== -1 && amp < i) amp = s.indexOf('&', i);
            const j = lt < 0 ? (amp < 0 ? s.length : amp) : (amp < 0 || lt < amp ? lt : amp);
            if (j > i) {
                if (cdEnd !== -1 && cdEnd < i) cdEnd = s.indexOf(']]>', i);
                if (cdEnd !== -1 && cdEnd < j) {
                    this.check(i, cdEnd);
                    fail("']]>' is only allowed as the end of a CDATA section");
                }
                if (this.bad >= i && this.bad < j && this.curName === null) this.invalid(this.bad);
                b.run(s, i, j);
                i = j;
            }
            if (i >= s.length) {
                if (this.curName === null) fail("Missing closing tag for element '" + names[names.length - 1] + "'");
                this.leave();
                s = this.s; i = this.i; lt = amp = cdEnd = -2;
                continue;
            }
            if (i === amp) {
                this.i = i;
                if (s.charCodeAt(i + 1) === 35) { b.text(this.charRef()); i = this.i; continue; }
                const name = this.entName();
                i = this.i;
                const p = kPredefined.get(name);
                if (p !== undefined) { b.text(p); continue; }
                const ent = this.ents === null ? undefined : this.ents.get(name);
                if (ent === undefined) {
                    if (!this.tolerant) fail("Entity '" + name + "' is not declared");
                    b.text('&' + name + ';');
                    continue;
                }
                if (ent.unparsed) fail("Unparsed entity '" + name + "' cannot be referenced");
                if (ent.text === null) { b.text('&' + name + ';'); continue; }
                this.enter(name, ent);
                s = this.s; i = 0; lt = amp = cdEnd = -2;
                continue;
            }
            const c1 = s.charCodeAt(i + 1);
            if (c1 === 47) {
                const from = i + 2;
                if (!startsName(s, from)) fail("Expected an element name after '</' but found " + this.descAt(from));
                let e = nameRun(s, from);
                const top = names[names.length - 1];
                if (e - from !== top.length || !s.startsWith(top, from)) fail('Expected closing tag </' + top + '> but found </' + s.slice(from, e) + '>');
                if (s.charCodeAt(e) !== 62) {
                    this.i = e;
                    this.tok();
                    if (!this.isPunct('>')) fail("Expected '>' to end the closing tag but found " + this.tokDesc());
                    e = this.i - 1;
                }
                if (this.owners[names.length - 1] !== this.curId) fail("Element '" + top + "' must start and end within the same entity");
                names.pop();
                this.owners.pop();
                b.close();
                i = e + 1;
                if (names.length === 0) { this.i = i; return; }
            } else if (c1 === 33) {
                this.i = i;
                if (s.startsWith('--', i + 2)) b.comment(this.comment());
                else if (s.startsWith('[CDATA[', i + 2)) {
                    const e = s.indexOf(']]>', i + 9);
                    if (e < 0) { this.check(i + 9, s.length); fail('Unterminated CDATA section'); }
                    this.check(i + 9, e);
                    b.text(s.slice(i + 9, e));
                    this.i = e + 3;
                } else fail("Expected a comment or CDATA section after '<!'");
                i = this.i;
            } else if (c1 === 63) {
                this.i = i;
                this.pi();
                b.pi(this.piTarget, this.piData);
                i = this.i;
            } else {
                this.i = i;
                this.startTag();
                i = this.i;
            }
        }
    }

    xmlDecl() {
        this.i += 5;
        let state = -1;
        for (;;) {
            const t = this.tok();
            if (t === T_EOF) fail("Unterminated XML declaration: expected '?>'");
            if (this.isPunct('?')) {
                this.tok();
                if (!this.isPunct('>') || this.tsp) fail("Expected '?>' to end the XML declaration but found " + this.tokDesc());
                if (state < 0) fail('The XML declaration must specify the version');
                return;
            }
            if (t !== T_NAME || !this.tname) {
                fail((state < 0 ? 'Expected version="1.0" in the XML declaration but found ' : "Expected '?>' to end the XML declaration but found ") + this.tokDesc());
            }
            const name = this.tv, idx = kDeclNames.indexOf(name);
            if (state < 0) {
                if (idx > 0) fail('The XML declaration must start with version="1.0"');
                if (idx < 0) fail('Expected version="1.0" in the XML declaration but found \'' + name + "'");
            } else {
                if (idx < 0) fail("Unexpected '" + name + "' in the XML declaration (expected version, encoding or standalone)");
                if (idx <= state) fail("Misplaced '" + name + "' in the XML declaration (the order is version, encoding, standalone)");
                if (!this.tsp) fail("Whitespace is required before '" + name + "'");
            }
            this.tok();
            if (!this.isPunct('=')) fail("Expected '=' after the name in the XML declaration but found " + this.tokDesc());
            const s = this.s, i = this.i = this.skipSpace(), q = s.charCodeAt(i);
            if (q !== 34 && q !== 39) { this.tok(); fail('Expected a quoted value in the XML declaration but found ' + this.tokDesc()); }
            let j = i + 1;
            for (;; j++) {
                if (j >= s.length) fail('Unterminated quoted string');
                const c = s.charCodeAt(j);
                if (c === q) break;
                if (j === this.bad) this.invalid(j);
                if (c === 60 || c === 62) fail('Invalid character in a quoted string: ' + describe(s, j));
            }
            const v = s.slice(i + 1, j);
            this.i = j + 1;
            if (idx === 0) {
                if (!/^1\.[0-9]+$/.test(v)) fail("Unsupported XML version '" + v + "' (this is an XML 1.0 parser)");
            } else if (idx === 1) {
                if (!/^[A-Za-z][A-Za-z0-9._-]*$/.test(v)) fail("Invalid encoding name '" + v + "' in the XML declaration");
            } else {
                if (v !== 'yes' && v !== 'no') fail("Invalid value '" + v + "' for standalone in the XML declaration (expected yes or no)");
                this.standalone = v === 'yes';
            }
            state = idx;
        }
    }

    /// Reads a Name token that needs white space before it.
    needName(what) {
        const t = this.tok();
        if (t !== T_NAME || !this.tname) fail('Expected ' + what + ' but found ' + this.tokDesc());
        if (!this.tsp) fail("Whitespace is required before '" + this.tv + "'");
        return this.tv;
    }
    /// True when a quote is next. Reads the quoted string into this.tv.
    quoted(what, pubid) {
        const sp = this.dtdSkip(), s = this.s, i = this.i, q = s.charCodeAt(i);
        if (q !== 34 && q !== 39) {
            if (what === null) return false;
            this.tok();
            fail('Expected ' + what + ' but found ' + this.tokDesc());
        }
        if (!sp) fail('Whitespace is required before a quoted string');
        const e = s.indexOf(s[i], i + 1);
        if (e < 0) { this.check(i + 1, s.length); fail('Unterminated quoted string'); }
        this.check(i + 1, e);
        this.tv = s.slice(i + 1, e);
        if (pubid) {
            const k = this.tv.search(kPubidRe);
            if (k >= 0) fail('Invalid character in a public identifier: ' + describe(this.tv, k));
        }
        this.i = e + 1;
        return true;
    }
    /// Reads the identifiers after SYSTEM or PUBLIC. The current token is that keyword.
    externalId(systemOptional) {
        if (this.tv === 'SYSTEM') { this.quoted('a quoted system identifier after SYSTEM', false); return; }
        this.quoted('a quoted public identifier after PUBLIC', true);
        this.quoted(systemOptional ? null : 'a quoted system identifier after the public identifier', false);
    }

    doctype() {
        let t = this.tok();
        if (t !== T_NAME || !this.tname) fail('Expected the document type name but found ' + this.tokDesc());
        if (!this.tsp) fail("Whitespace is required before '" + this.tv + "'");
        t = this.tok();
        if (t === T_NAME && (this.tv === 'SYSTEM' || this.tv === 'PUBLIC')) {
            this.externalId(false);
            // An external subset can declare entities that the parser does not see.
            if (!this.standalone) this.tolerant = true;
            t = this.tok();
        }
        if (this.isPunct('[')) {
            this.subset();
            this.tok();
            if (!this.isPunct('>')) fail("Expected '>' to close the document type declaration but found " + this.tokDesc());
        } else if (!this.isPunct('>')) {
            fail("Expected SYSTEM, PUBLIC, '[' or '>' in the document type declaration but found " + this.tokDesc());
        }
    }
    subset() {
        this.dtd = true;
        for (;;) {
            const t = this.tok();
            if (t === T_COMMENT || t === T_PI) continue;
            if (this.isPunct(']')) {
                if (this.curName !== null) fail("']' inside a parameter entity cannot close the internal subset");
                break;
            }
            if (t === T_PEREF) { this.peRef(this.tv); continue; }
            if (t === T_EOF) fail("Unterminated internal subset: expected ']'");
            if (t !== T_DECL) fail("Expected a markup declaration or ']' in the internal subset but found " + this.tokDesc());
            const kw = this.tv;
            if (kw === '<!DOCTYPE') fail("'<!DOCTYPE' cannot appear inside the internal subset");
            const owner = this.curId;
            this.declDepth = this.frames.length;
            this.inDecl = true;
            if (kw === '<!ENTITY') this.entityDecl();
            else if (kw === '<!ATTLIST') this.attlistDecl();
            else if (kw === '<!ELEMENT') this.elementDecl();
            else this.notationDecl();
            this.inDecl = false;
            if (this.curId !== owner) fail('A markup declaration must begin and end in the same entity');
        }
        this.dtd = false;
    }
    peRef(name) {
        const ent = this.pents === null ? undefined : this.pents.get(name);
        if (ent !== undefined && ent.text !== null) {
            if (!this.standalone) this.tolerant = true;
            this.enter(name, ent);
            return;
        }
        if (this.standalone) {
            if (ent === undefined) fail("Parameter entity '" + name + "' is not declared");
            return;
        }
        // The parser does not read external entities, so it cannot know the later declarations.
        this.tolerant = true;
        this.stopDecls = true;
    }
    endDecl(kind) {
        this.tok();
        if (!this.isPunct('>')) fail("Expected '>' to end the " + kind + ' declaration but found ' + this.tokDesc());
    }

    entityDecl() {
        const sp = this.dtdSkip(), s = this.s, i = this.i;
        let pe = false, name;
        if (s.charCodeAt(i) === 37) {
            const c = s.charCodeAt(i + 1);
            if (startsName(s, i + 1)) {
                if (s.charCodeAt(nameRun(s, i + 1)) === 59) fail(kPeNotAllowed);
                fail("Whitespace is required between '%' and the name in a parameter entity declaration");
            }
            if (!sp) fail("Whitespace is required before '%'");
            this.i = i + 1;
            const t = this.tok();
            if (t !== T_NAME || !this.tname) fail("Expected the parameter entity name after '%' but found " + this.tokDesc());
            pe = true;
            name = this.tv;
            if (c !== 32 && c !== 10 && c !== 9 && c !== 13) fail("Whitespace is required between '%' and the name in a parameter entity declaration");
        } else {
            const t = this.tok();
            if (t !== T_NAME || !this.tname) fail("Expected an entity name or '%' after '<!ENTITY' but found " + this.tokDesc());
            if (!sp && !this.tsp) fail("Whitespace is required before '" + this.tv + "'");
            name = this.tv;
        }
        let ent;
        const sp2 = this.dtdSkip(), q = this.s.charCodeAt(this.i);
        if (q === 34 || q === 39) {
            if (!sp2) fail('Whitespace is required before a quoted string');
            ent = { text: this.entityValue(), unparsed: false, len: -1 };
        } else {
            const t = this.tok();
            if (t !== T_NAME || (this.tv !== 'SYSTEM' && this.tv !== 'PUBLIC')) fail('Expected a quoted entity value, SYSTEM or PUBLIC but found ' + this.tokDesc());
            this.externalId(false);
            ent = { text: null, unparsed: false, len: -1 };
            if (this.tok() === T_NAME && this.tv === 'NDATA') {
                if (pe) fail('Parameter entities cannot have NDATA');
                if (!this.tsp) fail("Whitespace is required before 'NDATA'");
                if (this.tok() !== T_NAME || !this.tname) fail('Expected a notation name after NDATA but found ' + this.tokDesc());
                ent.unparsed = true;
            } else this.unread = true;
        }
        this.endDecl('entity');
        if (this.stopDecls) return;
        if (pe) {
            if (this.pents === null) this.pents = new Map();
            if (!this.pents.has(name)) this.pents.set(name, ent);
        } else {
            if (this.ents === null) this.ents = new Map();
            if (!this.ents.has(name)) this.ents.set(name, ent);
        }
    }
    /// Skips white space and the ends of parameter entities. Returns true when it skipped something.
    dtdSkip() {
        let sp = false;
        for (;;) {
            const i = this.skipSpace();
            if (i !== this.i) { sp = true; this.i = i; }
            const s = this.s;
            if (i < s.length) {
                // Inside a parameter entity, a reference in a declaration is replaced in place.
                if (s.charCodeAt(i) !== 37 || this.curName === null || !this.inDecl || !startsName(s, i + 1)) return sp;
                const e = nameRun(s, i + 1);
                if (s.charCodeAt(e) !== 59) return sp;
                this.i = e + 1;
                this.peRef(s.slice(i + 1, e));
            } else if (this.curName === null || !this.dtd) return sp;
            else this.leave();
            sp = true;
        }
    }
    /// Reads the quoted entity value at this.i: character references are replaced, entity references stay.
    entityValue() {
        const s = this.s, start = this.i + 1, q = s.charCodeAt(this.i);
        const bad = this.curName === null ? this.bad : -1;
        let out = '', run = start, i = start;
        for (;;) {
            if (i >= s.length) fail('Unterminated entity value');
            const c = s.charCodeAt(i);
            if (c === q) break;
            if (i === bad) this.invalid(i);
            if (c === 37) {
                if (!startsName(s, i + 1)) fail("Expected a parameter entity name after '%' but found " + this.descAt(i + 1));
                const e = nameRun(s, i + 1);
                if (s.charCodeAt(e) !== 59) fail("Expected ';' after the entity name but found " + this.descAt(e));
                if (this.curName === null) fail(kPeNotAllowed);
                out += s.slice(run, i) + this.peText(s.slice(i + 1, e), []);
                run = i = e + 1;
                continue;
            }
            if (c === 38) {
                this.i = i;
                if (s.charCodeAt(i + 1) === 35) {
                    out += s.slice(run, i) + this.charRef();
                    run = i = this.i;
                } else { this.entName(); i = this.i; }
                continue;
            }
            i++;
        }
        this.i = i + 1;
        return out + s.slice(run, i);
    }

    /// The replacement text of a parameter entity for use inside an entity value.
    peText(name, active) {
        if (name === this.curName || active.includes(name)) fail("Entity '" + name + "' refers to itself");
        for (const f of this.frames) if (f.name === name) fail("Entity '" + name + "' refers to itself");
        const ent = this.pents === null ? undefined : this.pents.get(name);
        if (ent === undefined) fail("Parameter entity '" + name + "' is not declared");
        if (ent.text === null) fail("External parameter entity '" + name + "' cannot be included because external entities are not loaded");
        if (ent.text.indexOf('%') < 0) return ent.text;
        active.push(name);
        const out = ent.text.replace(/%([^;%\s]+);/g, (m, n) => this.peText(n, active));
        active.pop();
        return out;
    }

    attlistDecl() {
        const el = this.needName("an element name after '<!ATTLIST'");
        for (;;) {
            let t = this.tok();
            if (this.isPunct('>')) return;
            if (t !== T_NAME || !this.tname) fail("Expected an attribute name or '>' in the ATTLIST declaration but found " + this.tokDesc());
            if (!this.tsp) fail("Whitespace is required before '" + this.tv + "'");
            const an = this.tv;
            let cdata = false;
            t = this.tok();
            if (t === T_NAME && this.tv === 'NOTATION') {
                this.tok();
                if (!this.isPunct('(')) fail("Expected '(' after NOTATION but found " + this.tokDesc());
                if (!this.tsp) fail("Whitespace is required before '('");
                this.enumeration(true);
            } else if (t === T_NAME && kAttrTypes.has(this.tv)) cdata = this.tv === 'CDATA';
            else if (this.isPunct('(')) {
                if (!this.tsp) fail("Whitespace is required before '('");
                this.enumeration(false);
            } else fail('Expected an attribute type (CDATA, ID, IDREF, IDREFS, ENTITY, ENTITIES, NMTOKEN, NMTOKENS, NOTATION or an enumeration) but found ' + this.tokDesc());
            let def;
            let sp = this.dtdSkip(), q = this.s.charCodeAt(this.i);
            if (q !== 34 && q !== 39) {
                t = this.tok();
                if (t !== T_HASH || (this.tv !== 'REQUIRED' && this.tv !== 'IMPLIED' && this.tv !== 'FIXED')) {
                    fail('Expected #REQUIRED, #IMPLIED, #FIXED or a quoted default value but found ' + this.tokDesc());
                }
                if (!sp && !this.tsp) fail("Whitespace is required before '#" + this.tv + "'");
                if (this.tv !== 'FIXED') q = 0;
                else {
                    sp = this.dtdSkip();
                    q = this.s.charCodeAt(this.i);
                    if (q !== 34 && q !== 39) { this.tok(); fail('Expected a quoted default value after #FIXED but found ' + this.tokDesc()); }
                }
            }
            if (q !== 0) {
                // Bun reports this for a default value that starts after the end of a parameter entity.
                if (this.frames.length < this.declDepth) fail("'<' is not allowed in attribute values");
                if (!sp) fail('Whitespace is required before a quoted string');
                def = this.attrValue(this.stopDecls);
                if (!cdata) def = tokenized(def);
            }
            if (this.stopDecls) continue;
            if (this.attl === null) this.attl = new Map();
            let list = this.attl.get(el);
            if (list === undefined) this.attl.set(el, list = new Map());
            if (!list.has(an)) list.set(an, { cdata, def });
        }
    }
    enumeration(notation) {
        for (;;) {
            const t = this.tok();
            if (t !== T_NAME || (notation && !this.tname)) fail((notation ? 'Expected a notation name but found ' : 'Expected a name token in the enumeration but found ') + this.tokDesc());
            this.tok();
            if (this.isPunct(')')) return;
            if (!this.isPunct('|')) fail("Expected '|' or ')' in the enumeration but found " + this.tokDesc());
        }
    }

    /// True when an occurrence indicator is the next character. Skips it.
    occurrence() {
        const c = this.s.charCodeAt(this.i);
        if (c !== 63 && c !== 42 && c !== 43) return false;
        this.i++;
        return true;
    }
    isOccurrence() { return this.tt === T_PUNCT && (this.tv === '?' || this.tv === '*' || this.tv === '+'); }
    elementDecl() {
        this.needName("an element name after '<!ELEMENT'");
        let t = this.tok();
        if (t === T_NAME && (this.tv === 'EMPTY' || this.tv === 'ANY')) {
            if (!this.tsp) fail("Whitespace is required before '" + this.tv + "'");
            this.endDecl('element');
            return;
        }
        if (!this.isPunct('(')) fail("Expected EMPTY, ANY or '(' in the element declaration but found " + this.tokDesc());
        if (!this.tsp) fail("Whitespace is required before '('");
        t = this.tok();
        if (t === T_HASH && this.tv === 'PCDATA') {
            this.mixedModel();
            this.endDecl('element');
            return;
        }
        // The children model reads this token again.
        this.unread = true;
        const kNoPcdata = '#PCDATA must come first in a content model, as (#PCDATA|a|b)*';
        // One separator for each open group: 0 when the group has none yet.
        const seps = [0];
        for (;;) {
            t = this.tok();
            if (this.isPunct('(')) { seps.push(0); continue; }
            if (t === T_HASH && this.tv === 'PCDATA') fail(kNoPcdata);
            if (t !== T_NAME || !this.tname) fail("Expected an element name or '(' in the content model but found " + this.tokDesc());
            this.occurrence();
            for (;;) {
                t = this.tok();
                if (this.isPunct(')')) {
                    seps.pop();
                    this.occurrence();
                    if (seps.length === 0) break;
                    continue;
                }
                const sep = this.isPunct(',') ? 44 : this.isPunct('|') ? 124 : 0;
                if (sep === 0) {
                    if (this.isOccurrence() && this.tsp) fail("An occurrence indicator must directly follow the name or ')' it applies to");
                    fail("Expected ')', '|' or ',' in the content model but found " + this.tokDesc());
                }
                const top = seps.length - 1;
                if (seps[top] !== 0 && seps[top] !== sep) fail("A content model group cannot mix ',' and '|'");
                seps[top] = sep;
                break;
            }
            if (seps.length === 0) break;
        }
        this.tok();
        if (this.isOccurrence() && this.tsp) fail("An occurrence indicator must directly follow the name or ')' it applies to");
        if (!this.isPunct('>')) fail("Expected '>' to end the element declaration but found " + this.tokDesc());
    }
    mixedModel() {
        let names = false;
        for (;;) {
            let t = this.tok();
            if (this.isPunct(')')) break;
            if (this.isPunct(',')) fail("A mixed content model is separated by '|', not ','");
            if (!this.isPunct('|')) fail("Expected '|' or ')' in the mixed content model but found " + this.tokDesc());
            t = this.tok();
            if (this.isPunct('(') || t === T_HASH) fail('Only element names may follow #PCDATA in a mixed content model');
            if (t !== T_NAME || !this.tname) fail("Expected an element name after '|' but found " + this.tokDesc());
            names = true;
            const c = this.s.charCodeAt(this.i);
            if (c === 63 || c === 42 || c === 43) fail('Names in a mixed content model cannot have occurrence indicators');
        }
        const c = this.s.charCodeAt(this.i);
        if (c === 42) this.i++;
        else if (c === 63 || c === 43) fail("A mixed content model may only be followed by '*'");
        else if (names) fail("A mixed content model with element names must end with ')*'");
    }
    notationDecl() {
        this.needName("a notation name after '<!NOTATION'");
        const t = this.tok();
        if (t !== T_NAME || (this.tv !== 'SYSTEM' && this.tv !== 'PUBLIC')) fail('Expected SYSTEM or PUBLIC in the notation declaration but found ' + this.tokDesc());
        this.externalId(true);
        this.endDecl('notation');
    }
}

/// The value of an attribute that is not CDATA: no outer spaces, one space between tokens.
function tokenized(v) {
    return v.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, '').replace(/ {2,}/g, ' ');
}

const kUtf8Names = new Set(['utf-8', 'utf8', 'ascii', 'us-ascii']);
const kLatin1Names = new Set(['iso-8859-1', 'iso_8859-1', 'latin1', 'l1']);
const kUtf16Names = new Set(['utf-16', 'utf-16le', 'utf-16be']);
const kSniffRe = /^<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(?:"[^"<>]*"|'[^'<>]*')[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(?:"([A-Za-z][A-Za-z0-9._-]*)"|'([A-Za-z][A-Za-z0-9._-]*)')/;

/// The encoding name that the XML declaration of the text gives, or undefined.
function declaredEncoding(head) {
    const m = kSniffRe.exec(head);
    return m === null ? undefined : (m[1] || m[2]);
}
function unsupported(name) { fail("Unsupported encoding '" + name + "' (supported: UTF-8, UTF-16, ISO-8859-1)"); }

/// Decodes a byte document as Bun does and parses it.
function parseBytes(b, compact) {
    const n = b.length;
    let utf16 = 0, bom = 0;
    if (n >= 2 && b[0] === 0xFF && b[1] === 0xFE) { utf16 = 1; bom = 2; }
    else if (n >= 2 && b[0] === 0xFE && b[1] === 0xFF) { utf16 = 2; bom = 2; }
    else if (n >= 2 && b[0] === 0x3C && b[1] === 0) utf16 = 1;
    else if (n >= 2 && b[0] === 0 && b[1] === 0x3C) utf16 = 2;
    else if (n >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) bom = 3;
    if (utf16 !== 0) {
        if (n & 1) fail('UTF-16 input has an odd number of bytes');
        let buf = Buffer.from(b.buffer, b.byteOffset + bom, n - bom);
        if (utf16 === 2) buf = Buffer.from(buf).swap16();
        const text = buf.toString('utf16le');
        if (!text.isWellFormed()) fail('Invalid UTF-16');
        const name = declaredEncoding(text.slice(0, 512));
        if (name !== undefined) {
            const low = name.toLowerCase();
            if (!kUtf16Names.has(low)) {
                if (!kUtf8Names.has(low) && !kLatin1Names.has(low)) unsupported(name);
                fail("Document is UTF-16 but declares encoding '" + name + "'");
            }
        } else if (bom === 0) fail('UTF-16 input must start with a byte-order mark or declare encoding="UTF-16"');
        return new Parser(text, n, false, compact, false).run();
    }
    const body = bom === 0 ? b : b.subarray(bom);
    const head = Buffer.from(body.buffer, body.byteOffset, Math.min(body.length, 512)).toString('latin1');
    const name = declaredEncoding(head);
    if (name !== undefined) {
        const low = name.toLowerCase();
        if (kUtf16Names.has(low)) fail("Document is not UTF-16 but declares encoding '" + name + "'");
        if (kLatin1Names.has(low)) {
            if (bom !== 0) fail("Document has a UTF-8 byte-order mark but declares encoding '" + name + "'");
            return new Parser(Buffer.from(b.buffer, b.byteOffset, n).toString('latin1'), n, false, compact, false).run();
        }
        if (!kUtf8Names.has(low)) unsupported(name);
    }
    let text;
    try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
    } catch {
        fail('Invalid UTF-8');
    }
    return new Parser(text, n, true, compact, false).run();
}

function parse(input, options) {
    let bytes = null, text;
    if (typeof input === 'string') text = input;
    else if (input === undefined || input === null) throw argError('input must be a string, ArrayBuffer, ArrayBufferView or Blob');
    else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    else if (input instanceof ArrayBuffer || (typeof SharedArrayBuffer === 'function' && input instanceof SharedArrayBuffer)) bytes = new Uint8Array(input);
    else if (typeof input === 'symbol') throw new TypeError('Cannot convert a symbol to a string');
    else if (typeof Blob === 'function' && input instanceof Blob && typeof input._bytes === 'function') bytes = input._bytes();
    else text = String(input);
    let compact = true;
    if (options !== undefined && options !== null) {
        if (typeof options !== 'object') throw argError('XML.parse options must be an object');
        const c = options.compact;
        if (c !== undefined) {
            if (typeof c !== 'boolean') throw argError('The "compact" property must be of type boolean, got ' + typeof c);
            compact = c;
        }
    }
    if (bytes !== null) return parseBytes(bytes, compact);
    return new Parser(text, text.length, false, compact, true).run();
}

const kExpectsObject = 'XML.stringify expects an object: a { name, attributes, children } node or an object with a single root element key';
const kAttrValueError = 'XML.stringify: an attribute value must be a string, number, boolean, bigint, Date, or null';
const kChildError = 'XML.stringify: element children must be strings, { name, attributes, children } elements, { comment } or { target, data }';
const kTextEscapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '\r': '&#xD;' };
const kAttrEscapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\t': '&#x9;', '\n': '&#xA;', '\r': '&#xD;' };

function unbox(v) {
    if (typeof v !== 'object' || v === null) return v;
    const p = Object.getPrototypeOf(v);
    if (p === Object.prototype || p === Array.prototype) return v;
    return v instanceof Number || v instanceof String || v instanceof Boolean || v instanceof BigInt ? v.valueOf() : v;
}
/// True for the values that stringify skips, as JSON.stringify does.
function absent(v) { return v === undefined || typeof v === 'function' || typeof v === 'symbol'; }
function checkChars(s) {
    const i = firstBad(s);
    if (i >= 0) throw new Error('XML.stringify: XML cannot represent the character U+' + hex(s.charCodeAt(i), 4));
    return s;
}
function checkName(name, kind) {
    if (name.length === 0 || !startsName(name, 0) || nameRun(name, 0) !== name.length) {
        throw new Error("XML.stringify: '" + name.toWellFormed() + "' is not a valid XML " + kind + ' name');
    }
    return name;
}
/// The text of a string, number, boolean, bigint or Date.
function scalarText(v) {
    if (typeof v === 'string') return v;
    if (typeof v === 'object') {
        if (Number.isNaN(v.getTime())) throw new Error('XML.stringify cannot serialize an invalid Date');
        return v.toISOString();
    }
    return String(v);
}
// One test finds the strings that need no escape and no check. The class has every character that XML does
// not permit, and all surrogates.
const kBadClass = '\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F' + String.fromCharCode(0xD800) + '-' + String.fromCharCode(0xDFFF, 0xFFFE, 0xFFFF);
const kTextSlow = new RegExp('[&<>\\r' + kBadClass + ']');
const kAttrOutSlow = new RegExp('[&<>"\\t\\n\\r' + kBadClass + ']');
function escapeText(s) {
    if (!kTextSlow.test(s)) return s;
    return checkChars(s).replace(/[&<>\r]/g, (c) => kTextEscapes[c]);
}
function escapeAttr(s) {
    if (!kAttrOutSlow.test(s)) return s;
    return checkChars(s).replace(/[&<>"\t\n\r]/g, (c) => kAttrEscapes[c]);
}
function isNodeName(v) { return typeof unbox(v) === 'string'; }
function isText(c) {
    c = unbox(c);
    return c !== null && !absent(c) && !Array.isArray(c) && (typeof c !== 'object' || c instanceof Date);
}

class Writer {
    constructor(indent) {
        this.indent = indent;
        this.seen = [];
        // Names repeat, so each one is checked once.
        this.elements = new Set();
        this.attributes = new Set();
        this.pads = [];
    }
    enter(o) {
        if (this.seen.includes(o)) throw new Error('Converting circular structure to XML');
        this.seen.push(o);
    }
    /// The line break and the indent for a depth.
    pad(depth) {
        const pads = this.pads;
        while (pads.length <= depth) pads.push('\n' + this.indent.repeat(pads.length));
        return pads[depth];
    }
    element(name) {
        if (!this.elements.has(name)) this.elements.add(checkName(name, 'element'));
        return name;
    }
    attr(name, v) {
        v = unbox(v);
        if (v === null || absent(v)) return '';
        if (typeof v === 'object' && !(v instanceof Date)) throw new Error(kAttrValueError);
        if (!this.attributes.has(name)) this.attributes.add(checkName(name, 'attribute'));
        return ' ' + name + '="' + escapeAttr(scalarText(v)) + '"';
    }
    /// One element of the compact shape.
    compact(name, v, depth) {
        this.element(name);
        v = unbox(v);
        if (v === null) return '<' + name + '/>';
        if (typeof v !== 'object' || v instanceof Date) {
            const t = escapeText(scalarText(v));
            return t === '' ? '<' + name + '/>' : '<' + name + '>' + t + '</' + name + '>';
        }
        this.enter(v);
        const keys = Object.keys(v);
        let attrs = '', mixed = false;
        for (const k of keys) {
            const c = k.charCodeAt(0);
            if (c === 64) attrs += this.attr(k.slice(1), v[k]);
            else if (c === 35) {
                if (k !== '#text') throw new Error("XML.stringify: unknown key '" + k + '\' (keys starting with \'#\' are reserved; text content is "#text")');
                const t = unbox(v[k]);
                if (t === null || absent(t)) continue;
                if (typeof t === 'object' && !(t instanceof Date)) throw new Error('XML.stringify: #text must be a string, number, boolean, bigint, Date, or null');
                if (scalarText(t) !== '') mixed = true;
            }
        }
        // Text beside elements keeps its exact form, so such an element gets no indent.
        const pretty = !mixed && this.indent !== '';
        const pad = pretty ? this.pad(depth + 1) : '', inner = pretty ? depth + 1 : depth;
        let body = '';
        for (const k of keys) {
            const c = k.charCodeAt(0);
            if (c === 64) continue;
            const item = unbox(v[k]);
            if (c === 35) {
                if (item !== null && !absent(item)) body += escapeText(scalarText(item));
                continue;
            }
            if (absent(item)) continue;
            if (!Array.isArray(item)) { body += pad + this.compact(k, item, inner); continue; }
            for (const one of item) {
                if (absent(one)) continue;
                if (Array.isArray(unbox(one))) throw new Error("XML.stringify: nested arrays cannot be represented (element '" + k + "')");
                body += pad + this.compact(k, one, inner);
            }
        }
        this.seen.pop();
        if (body === '') return '<' + name + attrs + '/>';
        return '<' + name + attrs + '>' + body + (pretty ? this.pad(depth) : '') + '</' + name + '>';
    }
    /// One { name, attributes, children } node.
    node(n, depth) {
        const name = this.element(unbox(n.name));
        this.enter(n);
        let attrs = '';
        const a = n.attributes;
        if (a !== undefined && a !== null) {
            if ((typeof a !== 'object' && typeof a !== 'function') || Array.isArray(a)) throw new Error("XML.stringify: a node's attributes must be an object");
            for (const k of Object.keys(a)) attrs += this.attr(k, a[k]);
        }
        const children = n.children;
        let body = '', count = 0, pretty = false;
        if (children !== undefined && children !== null) {
            if (!Array.isArray(children)) throw new Error("XML.stringify: a node's children must be an array");
            pretty = this.indent !== '' && !children.some(isText);
            const pad = pretty ? this.pad(depth + 1) : '', inner = pretty ? depth + 1 : depth;
            for (let c of children) {
                c = unbox(c);
                if (c === null || absent(c)) continue;
                if (Array.isArray(c)) throw new Error("XML.stringify: a node's children cannot contain arrays");
                count++;
                if (typeof c !== 'object' || c instanceof Date) { body += escapeText(scalarText(c)); continue; }
                if (isNodeName(c.name)) { body += pad + this.node(c, inner); continue; }
                const comment = c.comment, target = c.target;
                if (comment !== undefined && target !== undefined) throw new Error("XML.stringify: a child with both 'comment' and 'target' is neither a comment nor a processing instruction");
                if (comment !== undefined) {
                    if (typeof comment !== 'string') throw new Error("XML.stringify: a comment node's 'comment' must be a string");
                    if (comment.includes('--') || comment.endsWith('-')) throw new Error("XML.stringify: a comment cannot contain '--' or end with '-'");
                    body += pad + '<!--' + checkChars(comment) + '-->';
                } else if (target !== undefined) {
                    if (typeof target !== 'string') throw new Error("XML.stringify: a processing instruction's 'target' must be a string");
                    if (target.toLowerCase() === 'xml') throw new Error("XML.stringify: 'xml' is reserved and cannot be a processing instruction target");
                    checkName(target, 'processing instruction target');
                    let data = c.data;
                    if (data === undefined || data === null) data = '';
                    else if (typeof data !== 'string') throw new Error("XML.stringify: a processing instruction's 'data' must be a string");
                    if (data.includes('?>')) throw new Error("XML.stringify: processing instruction data cannot contain '?>'");
                    body += pad + '<?' + target + (data === '' ? '' : ' ' + checkChars(data)) + '?>';
                } else throw new Error(kChildError);
            }
        }
        this.seen.pop();
        if (count === 0) return '<' + name + attrs + '/>';
        return '<' + name + attrs + '>' + body + (pretty ? this.pad(depth) : '') + '</' + name + '>';
    }
}

function stringify(value, replacer, space) {
    if (replacer !== undefined && replacer !== null) throw new Error('XML.stringify does not support the replacer argument');
    value = unbox(value);
    if (absent(value)) return undefined;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(kExpectsObject);
    let indent = '';
    space = unbox(space);
    if (typeof space === 'number') { if (space >= 1) indent = ' '.repeat(Math.min(10, Math.floor(space))); }
    else if (typeof space === 'string') indent = space.slice(0, 10);
    if (/[^ \t\r\n]/.test(indent)) throw new Error("XML.stringify: a 'space' string can only contain XML whitespace");
    const w = new Writer(indent);
    if (isNodeName(value.name) && ('attributes' in value || 'children' in value)) return w.node(value, 0);
    const keys = [];
    for (const k of Object.keys(value)) {
        if (absent(value[k])) continue;
        const c = k.charCodeAt(0);
        if (c === 64 || c === 35) throw new Error("XML.stringify: the top-level object is the document, so it can only contain the root element (found '" + k + "')");
        keys.push(k);
    }
    if (keys.length === 0) throw new Error('XML.stringify: the top-level object must have one key naming the root element');
    if (keys.length > 1) throw new Error('XML.stringify: an XML document has exactly one root element, but the top-level object has more than one key');
    const root = keys[0];
    if (Array.isArray(unbox(value[root]))) throw new Error("XML.stringify: the root element '" + root + "' cannot be an array (an XML document has exactly one root element)");
    return w.compact(root, value[root], 0);
}

module.exports = { XML: { parse, stringify } };
