// Bun.JSONC, Bun.JSON5 and Bun.JSONL as Bun 1.4.5 makes them: the same values, the same error classes and the
// same error messages. Strict JSON text goes to the native JSON.parse first; the parsers below run when it refuses.
'use strict';

const kStackMessage = 'Maximum call stack size exceeded.';   // Bun's text for a value that nests too deeply
const kProtoDesc = { value: undefined, writable: true, enumerable: true, configurable: true };
const kIdStart = /^[$_\p{ID_Start}]$/u;
const kIdPart = /^[$_\u{200c}\u{200d}\p{ID_Continue}]$/u;

function argError(message) {
    const e = new TypeError(message);
    Object.defineProperty(e, 'code', { value: 'ERR_INVALID_ARG_TYPE', writable: true, configurable: true });
    return e;
}

/// Gives a stack overflow Bun's message; other errors pass.
function stackError(e) {
    return e instanceof RangeError && kStackMessage.startsWith(e.message) ? new RangeError(kStackMessage) : e;
}

function toText(v) {
    if (typeof v === 'symbol') throw new TypeError('Cannot convert a symbol to a string');
    return String(v);
}

/// Sets an own property; a plain assignment to __proto__ would change the prototype.
function setKey(o, k, v) {
    if (k === '__proto__') {
        kProtoDesc.value = v;
        try { Object.defineProperty(o, k, kProtoDesc); } finally { kProtoDesc.value = undefined; }
    } else o[k] = v;
}

/// The white space above U+007F that both lexers skip.
function isWideSpace(c) {
    return c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 ||
        c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;
}

function hex(s, at, n) {
    let v = 0;
    for (let i = at; i < at + n; i++) {
        const c = s.charCodeAt(i);
        if (c >= 48 && c <= 57) v = v * 16 + c - 48;
        else if (c >= 97 && c <= 102) v = v * 16 + c - 87;
        else if (c >= 65 && c <= 70) v = v * 16 + c - 55;
        else return -1;
    }
    return v;
}

// ---------------------------------------------------------------- JSONC
// Bun parses JSONC with its JavaScript lexer, so the grammar is wider than JSON with comments: single quotes,
// hex, octal and binary numbers, numeric separators. Text after the first value is not read.

const kCRadix = /0(?:[xX][0-9a-fA-F]+(?:_[0-9a-fA-F]+)*|[bB][01]+(?:_[01]+)*|[oO][0-7]+(?:_[0-7]+)*)/y;
const kCLegacy = /0[0-9]+/y;
const kCDecimal = /(?:(?:0|[1-9][0-9]*(?:_[0-9]+)*)\.?(?:[0-9]+(?:_[0-9]+)*)?|\.[0-9]+(?:_[0-9]+)*)(?:[eE][+-]?[0-9]+(?:_[0-9]+)*)?/y;
const kCHidden = /[\x00-\x1f\x7f-\x9f\u{202a}-\u{202e}\u{2066}-\u{2069}]/gu;
const kCEscapedWord = /^\\u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\})/;
const kCOperators = 'Unsupported syntax: Operators are not allowed in JSON';

let cs = '';   // source
let ci = 0;    // index
let cn = 0;    // length

function cFail(message) { return new SyntaxError('JSONC Parse error: ' + message); }

/// Bun prints control characters in a message as escapes.
function cShow(s) {
    return s.replace(kCHidden, (ch) => {
        const c = ch.charCodeAt(0);
        return c < 0x80 ? '\\x' + c.toString(16).padStart(2, '0') : '\\u' + c.toString(16).padStart(4, '0');
    });
}

/// Skips white space and comments. Returns the next character code, NaN at the end.
function cSkip() {
    for (;;) {
        const c = cs.charCodeAt(ci);
        if (c === 32 || (c >= 9 && c <= 13)) ci++;
        else if (c === 47) {
            const d = cs.charCodeAt(ci + 1);
            if (d === 47) ci = cLineEnd(ci + 2);
            else if (d === 42) ci = cBlockEnd(ci + 2);
            else throw cFail(kCOperators);
        } else if (c > 127 && isWideSpace(c)) ci++;
        else return c;
    }
}

function cLineEnd(i) {
    for (; i < cn; i++) {
        const c = cs.charCodeAt(i);
        if (c === 10 || c === 13 || c === 0x2028 || c === 0x2029) break;
    }
    return i;
}

function cBlockEnd(i) {
    const e = cs.indexOf('*/', i);
    if (e < 0) throw cFail('Expected "*/" to terminate multi-line comment');
    return e + 2;
}

function cIsStop(c) {
    return c === 32 || c === 9 || c === 10 || c === 13 || c === 34 || c === 39 || c === 44 || c === 58 ||
        c === 91 || c === 93 || c === 123 || c === 125;
}

/// The message for a character that Bun's lexer refuses by itself.
function cRefused(c) {
    switch (c) {
        case 64: return 'Unsupported syntax: Decorators are not allowed in JSON';
        case 59: return 'Unsupported syntax: Semicolons are not allowed in JSON';
        case 126: return 'Unsupported syntax: ~ is not allowed in JSON';
        case 35: return 'Unsupported syntax: Private identifiers are not allowed in JSON';
        case 33: case 37: case 38: case 43: case 60: case 61: case 62: case 94: case 96: case 124:
            return kCOperators;
    }
    return undefined;
}

let cWordCut = 0;   // where the word text stops; a comment can follow it inside the word

/// Finds the end of the word that starts at start. A comment ends the word and stays in the message text.
function cWordEnd(start) {
    let i = start;
    for (; i < cn; i++) {
        const c = cs.charCodeAt(i);
        if (cIsStop(c)) break;
        if (c === 47) {
            const d = cs.charCodeAt(i + 1);
            cWordCut = i;
            if (d === 47) return cLineEnd(i + 2);
            if (d === 42) return cBlockEnd(i + 2);
            throw cFail(kCOperators);
        }
    }
    cWordCut = i;
    return i;
}

/// The text of the token at start, as an "Expected ... but found" message shows it.
function cFound(start) {
    if (start >= cn) return 'end of file';
    const c = cs.charCodeAt(start);
    if (c === 34 || c === 39) {
        let i = start + 1;
        for (; i < cn; i++) {
            const d = cs.charCodeAt(i);
            if (d === c) return '"' + cShow(cs.slice(start, i + 1)) + '"';
            if (d === 92) i++;
            else if (d === 10 || d === 13) break;
        }
        return '"' + cs[start] + '"';
    }
    if (cIsStop(c)) return '"' + cs[start] + '"';
    return '"' + cShow(cs.slice(start, cWordEnd(start))) + '"';
}

function cExpectedComma(c) {
    const refused = cRefused(c);
    return cFail(refused || 'Expected "," but found ' + cFound(ci));
}

function cValue() {
    const c = cSkip();
    if (c === 34 || c === 39) return cString(c);
    if (c === 123) return cObject();
    if (c === 91) return cArray();
    if ((c >= 48 && c <= 57) || c === 46) return cNumber(ci);
    if (c === 45) {
        const minus = ci++;
        const d = cSkip();
        if ((d >= 48 && d <= 57) || d === 46) return -cNumber(ci === minus + 1 ? minus : ci);
        // A word that touches the minus sign shows with it.
        const from = ci === minus + 1 && d === d && d !== 34 && d !== 39 && !cIsStop(d) ? minus : ci;
        throw cFail('Expected number but found ' + cFound(from));
    }
    if (c !== c) throw cFail('Unexpected end of file');
    const refused = cRefused(c);
    if (refused) throw cFail(refused);
    if (cIsStop(c)) throw cFail('Unexpected ' + cs[ci]);
    if (c === 92 && !kCEscapedWord.test(cs.substr(ci, 12))) throw cFail('Syntax Error');
    const start = ci;
    ci = cWordEnd(start);
    const word = cs.slice(start, cWordCut);
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'null') return null;
    throw cFail('Unexpected ' + cShow(cs.slice(start, ci)));
}

/// Reads the number at ci. wordStart is where a message about a bad word starts (the minus sign, if it touches).
function cNumber(wordStart) {
    const start = ci;
    let v;
    kCRadix.lastIndex = start;
    if (kCRadix.test(cs)) {
        ci = kCRadix.lastIndex;
        v = Number(cs.slice(start, ci).replace(/_/g, ''));
    } else {
        kCLegacy.lastIndex = start;
        if (kCLegacy.test(cs)) {
            ci = kCLegacy.lastIndex;
            const digits = cs.slice(start, ci);
            v = /[89]/.test(digits) ? Number(digits) : Number('0o' + digits);
        } else {
            kCDecimal.lastIndex = start;
            if (!kCDecimal.test(cs)) throw cFail('Syntax Error');
            ci = kCDecimal.lastIndex;
            const text = cs.slice(start, ci);
            v = Number(text.indexOf('_') < 0 ? text : text.replace(/_/g, ''));
        }
    }
    const c = cs.charCodeAt(ci);
    if (c !== c || cIsStop(c) || c === 47 || c === 11 || c === 12 || (c > 127 && isWideSpace(c))) return v;
    if ((c >= 48 && c <= 57) || (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 36 || c === 95 || c === 92) {
        throw cFail('Syntax Error');
    }
    const refused = cRefused(c);
    if (refused) throw cFail(refused);
    throw cFail('Unexpected ' + cShow(cs.slice(wordStart, cWordEnd(wordStart))));
}

function cString(quote) {
    const start = ci + 1;
    let i = start;
    let escaped = false;
    for (;;) {
        const c = cs.charCodeAt(i);
        if (c === quote) break;
        if (c === 92) {
            // An escaped CR LF is one unit, so the string ends later and the escape check refuses it.
            escaped = true;
            i += cs.charCodeAt(i + 1) === 13 && cs.charCodeAt(i + 2) === 10 ? 3 : 2;
            continue;
        }
        if (c !== c || c === 10 || c === 13) throw cFail('Unterminated string literal');
        if (c < 32) throw cFail('Syntax Error');
        i++;
    }
    ci = i + 1;
    if (!escaped) return cs.slice(start, i);
    let out = '';
    let seg = start;
    for (let j = cs.indexOf('\\', start); j >= 0 && j < i; j = cs.indexOf('\\', seg)) {
        out += cs.slice(seg, j);
        const d = cs.charCodeAt(j + 1);
        seg = j + 2;
        switch (d) {
            case 34: out += '"'; break;
            case 47: out += '/'; break;
            case 92: out += '\\'; break;
            case 98: out += '\b'; break;
            case 102: out += '\f'; break;
            case 110: out += '\n'; break;
            case 114: out += '\r'; break;
            case 116: out += '\t'; break;
            case 118: out += '\v'; break;
            case 56: out += '8'; break;
            case 57: out += '9'; break;
            case 120: case 117: {
                const n = d === 120 ? 2 : 4;
                const v = seg + n <= i ? hex(cs, seg, n) : -1;
                if (v < 0) throw cFail('Syntax Error');
                out += String.fromCharCode(v);
                seg += n;
                break;
            }
            default: throw cFail('Syntax Error');
        }
    }
    return out + cs.slice(seg, i);
}

function cObject() {
    ci++;
    const o = {};
    let first = true;
    for (;;) {
        let c = cSkip();
        if (c === 125) break;
        if (c !== c) throw cFail('Expected "}" but found end of file');
        if (!first) {
            if (c !== 44) throw cExpectedComma(c);
            ci++;
            c = cSkip();
            if (c === 125) break;
        }
        if (c !== 34 && c !== 39) throw cFail('Expected string but found ' + cFound(ci));
        const k = cString(c);
        if (cSkip() !== 58) throw cFail('Expected ":" but found ' + cFound(ci));
        ci++;
        setKey(o, k, cValue());
        first = false;
    }
    ci++;
    return o;
}

function cArray() {
    ci++;
    const a = [];
    for (;;) {
        let c = cSkip();
        if (c === 93) break;
        if (c !== c) throw cFail('Expected "]" but found end of file');
        if (a.length > 0) {
            if (c !== 44) throw cExpectedComma(c);
            ci++;
            c = cSkip();
            if (c === 93) break;
        }
        a.push(cValue());
    }
    ci++;
    return a;
}

const JSONC = {
    parse(input) {
        if (input === undefined || input === null) throw argError('input must be a string');
        const text = toText(input);
        try { return JSON.parse(text); } catch {}
        if (text.length === 0) throw cFail('Unexpected end of input');
        cs = text; ci = 0; cn = text.length;
        try {
            const v = cValue();
            cSkip();
            return v;
        } catch (e) {
            throw stackError(e);
        } finally {
            cs = '';
        }
    },
};

// ---------------------------------------------------------------- JSON5

const kFDecimal = /(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/y;
const kFEnd = 0, kFString = 1, kFNumber = 2, kFName = 3;   // other tokens use their character code

let fs = '';         // source
let fi = 0;          // index
let ft = 0;          // token
let fv;              // token value
let fFirst = true;   // no token is complete yet

function fFail(message) { return new SyntaxError('JSON5 Parse error: ' + message); }

function fIsPart(i) {
    const c = fs.charCodeAt(i);
    if (c < 128) return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 36 || c === 95 || c === 92;
    return c === c && kIdPart.test(String.fromCodePoint(fs.codePointAt(i)));
}

/// Reads the next token into ft and fv. The lexer is eager, as Bun's is: a bad token fails before the parser sees it.
function fNext() {
    let c;
    for (;;) {
        c = fs.charCodeAt(fi);
        if (c === 32 || (c >= 9 && c <= 13)) fi++;
        else if (c === 47) {
            const d = fs.charCodeAt(fi + 1);
            if (d === 47) {
                for (fi += 2; fi < fs.length; fi++) {
                    const e = fs.charCodeAt(fi);
                    if (e === 10 || e === 13 || e === 0x2028 || e === 0x2029) break;
                }
            } else if (d === 42) {
                const e = fs.indexOf('*/', fi + 2);
                if (e < 0) throw fFail('Unterminated multi-line comment');
                fi = e + 2;
            } else throw fFail('Unexpected character');
        } else if (c > 127 && isWideSpace(c)) fi++;
        else break;
    }
    const first = fFirst;
    fFirst = false;
    if (c !== c) { ft = kFEnd; return; }
    if (c === 34 || c === 39) { fv = fString(c); ft = kFString; return; }
    if (c === 123 || c === 125 || c === 91 || c === 93 || c === 44 || c === 58) { fi++; ft = c; return; }
    if ((c >= 48 && c <= 57) || c === 46) { fv = fNumber(); ft = kFNumber; return; }
    if (c === 43 || c === 45) {
        fi++;
        const d = fs.charCodeAt(fi);
        if ((d >= 48 && d <= 57) || d === 46) fv = fNumber();
        else if (fs.startsWith('Infinity', fi) && !fIsPart(fi + 8)) { fv = Infinity; fi += 8; }
        else if (fs.startsWith('NaN', fi) && !fIsPart(fi + 3)) { fv = NaN; fi += 3; }
        // Bun reads a NUL after a sign as the end of the text.
        else if (d !== d || d === 0) throw fFail(first ? 'Unexpected end of input' : 'Unexpected token');
        else throw fFail('Unexpected character');
        if (c === 45) fv = -fv;
        ft = kFNumber;
        return;
    }
    if (c < 128 ? (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 36 || c === 95 || c === 92 :
        kIdStart.test(String.fromCodePoint(fs.codePointAt(fi)))) {
        fv = fName();
        ft = kFName;
        return;
    }
    throw fFail('Unexpected character');
}

function fNumber() {
    const start = fi;
    if (fs.charCodeAt(start) === 48) {
        const d = fs.charCodeAt(start + 1);
        if (d === 120 || d === 88) {
            let i = start + 2;
            while (hex(fs, i, 1) >= 0) i++;
            fi = i;
            const digits = fs.slice(start + 2, i).replace(/^0+(?=.)/, '');
            if (digits.length === 0) throw fFail('Invalid hex number');
            return Number('0x' + digits);
        }
        if (d >= 48 && d <= 57) throw fFail('Leading zeros are not allowed in JSON5');
    }
    kFDecimal.lastIndex = start;
    if (!kFDecimal.test(fs)) throw fFail('Invalid number');
    fi = kFDecimal.lastIndex;
    const e = fs.charCodeAt(fi);
    if (e === 101 || e === 69) throw fFail('Invalid number');
    return Number(fs.slice(start, fi));
}

function fName() {
    let i = fi;
    let seg = i;
    let out = '';
    for (;;) {
        const c = fs.charCodeAt(i);
        if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 36 || c === 95 || (c >= 48 && c <= 57 && i > fi)) i++;
        else if (c === 92) {
            const v = fs.charCodeAt(i + 1) === 117 ? hex(fs, i + 2, 4) : -1;
            if (v < 0) throw fFail('Invalid unicode escape: expected 4 hex digits');
            const ch = String.fromCharCode(v);
            if (!(i === fi ? kIdStart : kIdPart).test(ch)) throw fFail('Invalid identifier start character');
            out += fs.slice(seg, i) + ch;
            i += 6;
            seg = i;
        } else if (c > 127) {
            const ch = String.fromCodePoint(fs.codePointAt(i));
            if (!kIdPart.test(ch)) break;
            i += ch.length;
        } else break;
    }
    fi = i;
    return out + fs.slice(seg, i);
}

function fString(quote) {
    let i = fi + 1;
    let seg = i;
    let out = '';
    for (;;) {
        const c = fs.charCodeAt(i);
        if (c === quote) break;
        if (c !== c || c === 10 || c === 13) throw fFail('Unterminated string');
        if (c !== 92) { i++; continue; }
        out += fs.slice(seg, i);
        const d = fs.charCodeAt(i + 1);
        i += 2;
        switch (d) {
            case 98: out += '\b'; break;
            case 102: out += '\f'; break;
            case 110: out += '\n'; break;
            case 114: out += '\r'; break;
            case 116: out += '\t'; break;
            case 118: out += '\v'; break;
            case 48: {
                const e = fs.charCodeAt(i);
                if (e >= 48 && e <= 57) throw fFail('Octal escape sequences are not allowed in JSON5');
                out += '\0';
                break;
            }
            case 49: case 50: case 51: case 52: case 53: case 54: case 55: case 56: case 57:
                throw fFail('Octal escape sequences are not allowed in JSON5');
            case 120: {
                const v = hex(fs, i, 2);
                if (v < 0) throw fFail('Invalid hex escape');
                out += String.fromCharCode(v);
                i += 2;
                break;
            }
            case 117: {
                const v = hex(fs, i, 4);
                if (v < 0) throw fFail('Invalid unicode escape: expected 4 hex digits');
                out += String.fromCharCode(v);
                i += 4;
                break;
            }
            // A backslash before a line end continues the string on the next line.
            case 13: if (fs.charCodeAt(i) === 10) i++; break;
            case 10: case 0x2028: case 0x2029: break;
            default:
                if (d !== d) throw fFail('Unterminated string');
                out += fs[i - 1];
        }
        seg = i;
    }
    fi = i + 1;
    return out + fs.slice(seg, i);
}

function fValue() {
    let v;
    switch (ft) {
        case kFString: case kFNumber: v = fv; break;
        case 123: return fObject();
        case 91: return fArray();
        case kFName:
            if (fv === 'true') v = true;
            else if (fv === 'false') v = false;
            else if (fv === 'null') v = null;
            else if (fv === 'Infinity') v = Infinity;
            else if (fv === 'NaN') v = NaN;
            else throw fFail('Unexpected token');
            break;
        case kFEnd: throw fFail('Unexpected end of input');
        default: throw fFail('Unexpected token');
    }
    fNext();
    return v;
}

function fObject() {
    const o = {};
    fNext();
    while (ft !== 125) {
        if (ft === kFEnd) throw fFail('Unexpected end of input');
        if (ft !== kFName && ft !== kFString) throw fFail('Invalid identifier start character');
        const k = fv;
        fNext();
        if (ft !== 58) throw fFail("Expected ':' after object key");
        fNext();
        setKey(o, k, fValue());
        if (ft === 44) fNext();
        else if (ft === kFEnd) throw fFail('Unterminated object');
        else if (ft === 58 || ft === 93) throw fFail("Expected '}'");
        else if (ft !== 125) throw fFail("Expected ','");
    }
    fNext();
    return o;
}

function fArray() {
    const a = [];
    fNext();
    while (ft !== 93) {
        a.push(fValue());
        if (ft === 44) fNext();
        else if (ft === kFEnd) throw fFail('Unterminated array');
        else if (ft === 58 || ft === 125) throw fFail("Expected ']'");
        else if (ft !== 93) throw fFail("Expected ','");
    }
    fNext();
    return a;
}

function fText(input) {
    if (typeof input === 'string') return input;
    if (input === undefined || input === null) throw argError('input must be a string, ArrayBuffer, ArrayBufferView or Blob');
    if (ArrayBuffer.isView(input)) return Buffer.from(input.buffer, input.byteOffset, input.byteLength).toString('utf8');
    if (input instanceof ArrayBuffer || (typeof SharedArrayBuffer === 'function' && input instanceof SharedArrayBuffer)) {
        return Buffer.from(input).toString('utf8');
    }
    // Bun reads a Blob synchronously; no public API can do that here.
    return toText(input);
}

const kSPlainKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const kSKey = /^[$_\p{ID_Start}][$_\u{200c}\u{200d}\p{ID_Continue}]*$/u;
const kSAstral = /[\u{10000}-\u{10ffff}]/u;
const kSUnsafe = /['\\\x00-\x1f\x7f\u{2028}\u{2029}]/u;
const kSUnsafeAll = /['\\\x00-\x1f\x7f\u{2028}\u{2029}]/gu;
const kSEscapes = { '\0': '\\0', '\b': '\\b', '\t': '\\t', '\n': '\\n', '\v': '\\v', '\f': '\\f', '\r': '\\r', "'": "\\'", '\\': '\\\\' };

let sGap = '';
let sSeen = null;   // the objects on the path to the current value

function sEscape(ch) {
    const known = kSEscapes[ch];
    if (known !== undefined) return known;
    const c = ch.charCodeAt(0);
    return c < 0x100 ? '\\x' + c.toString(16).padStart(2, '0') : '\\u' + c.toString(16);
}

function sQuote(s) {
    return kSUnsafe.test(s) ? "'" + s.replace(kSUnsafeAll, sEscape) + "'" : "'" + s + "'";
}

/// Returns the JSON5 text of v, or undefined for a value that JSON5 cannot hold.
function sValue(v, indent) {
    switch (typeof v) {
        case 'string': return sQuote(v);
        case 'number': return v !== v ? 'NaN' : String(v);
        case 'boolean': return v ? 'true' : 'false';
        case 'bigint': throw new Error('JSON5.stringify cannot serialize BigInt');
        case 'object': break;
        default: return undefined;
    }
    if (v === null) return 'null';
    const isArray = Array.isArray(v);
    // Only an object with another prototype can be a boxed primitive.
    const plain = isArray || Object.getPrototypeOf(v) === Object.prototype;
    if (!plain) {
        if (v instanceof Number) return sValue(Number.prototype.valueOf.call(v), indent);
        if (v instanceof String) return sQuote(String.prototype.valueOf.call(v));
        if (v instanceof Boolean) return Boolean.prototype.valueOf.call(v) ? 'true' : 'false';
        if (v instanceof BigInt) throw new Error('JSON5.stringify cannot serialize BigInt');
    }
    if (sSeen.has(v)) throw new Error('Converting circular structure to JSON5');
    const inner = indent + sGap;
    const open = sGap === '' ? '' : '\n' + inner;
    const colon = sGap === '' ? ':' : ': ';
    let out = '';
    sSeen.add(v);
    if (isArray) {
        for (let i = 0; i < v.length; i++) {
            const text = sValue(v[i], inner);
            out += (i > 0 ? ',' : '') + open + (text === undefined ? 'null' : text);
        }
        sSeen.delete(v);
        if (out === '') return '[]';
        return sGap === '' ? '[' + out + ']' : '[' + out + ',\n' + indent + ']';
    }
    const keys = Object.keys(v);
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const text = sValue(v[k], inner);
        if (text === undefined) continue;
        const bare = kSPlainKey.test(k) || (kSKey.test(k) && !kSAstral.test(k));
        out += (out === '' ? '' : ',') + open + (bare ? k : sQuote(k)) + colon + text;
    }
    sSeen.delete(v);
    if (out === '') return '{}';
    return sGap === '' ? '{' + out + '}' : '{' + out + ',\n' + indent + '}';
}

const JSON5 = {
    parse(input) {
        const text = fText(input);
        try { return JSON.parse(text); } catch {}
        fs = text; fi = 0; fFirst = true;
        try {
            fNext();
            const v = fValue();
            if (ft !== kFEnd) throw fFail('Unexpected token after JSON5 value');
            return v;
        } catch (e) {
            throw stackError(e);
        } finally {
            fs = '';
            fv = undefined;
        }
    },
    stringify(value, replacer, space) {
        if (replacer !== undefined && replacer !== null) throw new Error('JSON5.stringify does not support the replacer argument');
        if (space instanceof Number) space = Number(space);
        else if (space instanceof String) space = String(space);
        sGap = '';
        if (typeof space === 'number') {
            const n = Math.min(10, Math.trunc(space));
            if (n >= 1) sGap = ' '.repeat(n);
        } else if (typeof space === 'string') sGap = space.slice(0, 10);
        sSeen = new Set();
        try {
            return sValue(value, '');
        } catch (e) {
            throw stackError(e);
        } finally {
            sSeen = null;
        }
    },
};

// ---------------------------------------------------------------- JSONL
// Bun's JSONL parser is a strict JSON lexer that tells a syntax error from a value that the text cuts off:
// a failure is "incomplete" (no error, the caller sends more text) only when the lexer stops at the end of the text.

const kLEnd = 0, kLError = 1, kLValue = 2, kLString = 3, kLOther = 4;   // other tokens use their character code
const kLHex = /^[0-9a-fA-F]{4}$/;

let lt = '';   // text
let li = 0;    // index
let lv;        // token value

/// Reads one token. After kLError, li is the place where the lexer stopped.
function lLex() {
    const end = lt.length;
    let i = li;
    let c;
    while ((c = lt.charCodeAt(i)) === 32 || c === 10 || c === 13 || c === 9) i++;
    if (c !== c) { li = i; return kLEnd; }
    if (c === 34) {
        let out = '';
        let seg = ++i;
        for (;;) {
            c = lt.charCodeAt(i);
            if (c === 34) break;
            if (c !== 92) {
                // A cut inside a string is incomplete; a raw control character is an error.
                if (c >= 32) { i++; continue; }
                li = i;
                return kLError;
            }
            if (i + 1 >= end) { li = end; return kLError; }
            out += lt.slice(seg, i);
            const d = lt.charCodeAt(i + 1);
            li = i;
            i += 2;
            switch (d) {
                case 34: out += '"'; break;
                case 47: out += '/'; break;
                case 92: out += '\\'; break;
                case 98: out += '\b'; break;
                case 102: out += '\f'; break;
                case 110: out += '\n'; break;
                case 114: out += '\r'; break;
                case 116: out += '\t'; break;
                case 117: {
                    const digits = lt.slice(i, i + 4);
                    if (!kLHex.test(digits)) return kLError;
                    out += String.fromCharCode(parseInt(digits, 16));
                    i += 4;
                    break;
                }
                default: return kLError;
            }
            seg = i;
        }
        lv = out + lt.slice(seg, i);
        li = i + 1;
        return kLString;
    }
    if (c === 45 || (c >= 48 && c <= 57)) {
        let j = c === 45 ? i + 1 : i;
        let d = lt.charCodeAt(j);
        if (d === 48) j++;
        else if (d >= 49 && d <= 57) { do d = lt.charCodeAt(++j); while (d >= 48 && d <= 57); }
        else { li = j; return kLError; }
        if (lt.charCodeAt(j) === 46) {
            d = lt.charCodeAt(++j);
            if (!(d >= 48 && d <= 57)) { li = j; return kLError; }
            do d = lt.charCodeAt(++j); while (d >= 48 && d <= 57);
        }
        d = lt.charCodeAt(j);
        if (d === 101 || d === 69) {
            // An exponent without digits is not part of the number; the next token starts at the "e".
            let k = j + 1;
            d = lt.charCodeAt(k);
            if (d === 43 || d === 45) d = lt.charCodeAt(++k);
            if (d >= 48 && d <= 57) {
                do d = lt.charCodeAt(++k); while (d >= 48 && d <= 57);
                j = k;
            }
        }
        lv = Number(lt.slice(i, j));
        li = j;
        return kLValue;
    }
    if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95 || c === 36) {
        // Bun does not look at the character after a keyword.
        if (lt.startsWith('true', i)) { lv = true; li = i + 4; return kLValue; }
        if (lt.startsWith('false', i)) { lv = false; li = i + 5; return kLValue; }
        if (lt.startsWith('null', i)) { lv = null; li = i + 4; return kLValue; }
        do c = lt.charCodeAt(++i);
        while ((c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || c === 36);
        li = i;
        return kLError;
    }
    if (c === 91 || c === 93 || c === 123 || c === 125 || c === 44 || c === 58) { li = i + 1; return c; }
    // Bun's lexer knows these tokens, so one of them at the end of the text is "incomplete".
    if (c === 40 || c === 41 || c === 46 || c === 61 || c === 59) { li = i + 1; return kLOther; }
    li = i;
    return kLError;
}

/// Parses one value at li without recursion; Bun has no depth limit here. Returns true and sets lv,
/// or returns false with li at the place of the failure.
function lValue() {
    const stack = [];
    const keys = [];
    let cur = null;
    let key;
    let v;
    let tok = lLex();
    for (;;) {
        if (tok === kLValue || tok === kLString) v = lv;
        else if (tok === 91) {
            tok = lLex();
            if (tok !== 93) { stack.push(cur); keys.push(key); cur = []; continue; }
            v = [];
        } else if (tok === 123) {
            tok = lLex();
            if (tok !== 125) {
                stack.push(cur); keys.push(key); cur = {};
                if (tok !== kLString) return false;
                key = lv;
                if (lLex() !== 58) return false;
                tok = lLex();
                continue;
            }
            v = {};
        } else return false;
        for (;;) {
            if (cur === null) { lv = v; return true; }
            if (Array.isArray(cur)) {
                cur.push(v);
                tok = lLex();
                if (tok === 44) { tok = lLex(); break; }
                if (tok !== 93) return false;
            } else {
                setKey(cur, key, v);
                tok = lLex();
                if (tok === 44) {
                    if (lLex() !== kLString) return false;
                    key = lv;
                    if (lLex() !== 58) return false;
                    tok = lLex();
                    break;
                }
                if (tok !== 125) return false;
            }
            v = cur;
            cur = stack.pop();
            key = keys.pop();
        }
    }
}

function lRun(input, name, start, end) {
    if (input === undefined || input === null) throw new TypeError('JSONL.' + name + ' requires a string argument');
    const bytes = ArrayBuffer.isView(input) && !(input instanceof DataView);
    let text = bytes ? '' : typeof input === 'string' ? input : toText(input);
    const length = bytes ? input.byteLength : text.length;
    let to = length;
    let from = 0;
    if (typeof end === 'number' && end >= 0) to = Math.min(Math.trunc(end), length);
    if (typeof start === 'number' && start >= 0) from = Math.min(Math.trunc(start), to);
    if (bytes) {
        const buf = Buffer.from(input.buffer, input.byteOffset, to);
        if (from === 0 && to >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) from = 3;
        text = buf.toString('utf8', from, to);
    } else if (from > 0 || to < length) text = text.slice(from, to);
    to = text.length;

    const values = [];
    let pos = 0;
    let read = 0;
    let done = false;
    let error = null;
    let c;
    for (;;) {
        while ((c = text.charCodeAt(pos)) === 32 || c === 10 || c === 13 || c === 9) pos++;
        if (c !== c) { done = true; break; }
        // Fast path: the rest of the line is one JSON text.
        let nl = text.indexOf('\n', pos);
        if (nl < 0) nl = to;
        let e = nl;
        while ((c = text.charCodeAt(e - 1)) === 32 || c === 13 || c === 9) e--;
        try {
            values.push(JSON.parse(text.slice(pos, e)));
            read = e;
            pos = nl;
            continue;
        } catch {}
        lt = text; li = pos;
        const ok = lValue(), value = lv;
        lt = '';
        lv = undefined;
        if (!ok) {
            if (li !== to) error = new SyntaxError('Failed to parse JSONL');
            break;
        }
        values.push(value);
        read = pos = li;
        while ((c = text.charCodeAt(pos)) === 32 || c === 13 || c === 9) pos++;
        if (c === c && c !== 10) { error = new SyntaxError('Failed to parse JSONL'); break; }
    }
    // Bun counts the bytes of the decoded text, so an invalid byte counts as the three bytes of U+FFFD.
    if (bytes && read > 0) read = Buffer.byteLength(text.slice(0, read), 'utf8');
    return { values, read: from + read, done, error };
}

const JSONL = {
    parse(input) {
        const r = lRun(input, 'parse');
        if (r.error !== null && r.values.length === 0) throw r.error;
        return r.values;
    },
    parseChunk(input) {
        return lRun(input, 'parseChunk', arguments[1], arguments[2]);
    },
};
Object.defineProperty(JSONL, 'parse', { configurable: false });
Object.defineProperty(JSONL, 'parseChunk', { configurable: false });
Object.defineProperty(JSONL, Symbol.toStringTag, { value: 'JSONL', configurable: true });

module.exports = { JSONC, JSON5, JSONL };
