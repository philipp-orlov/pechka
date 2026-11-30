// Bun.TOML.parse and Bun.TOML.stringify (match-bun.md T2-09) as Bun 1.4 makes them: a TOML 1.1 parser whose errors
// are SyntaxErrors with Bun's messages, and a writer with Bun's layout (plain keys first, then tables in key order).
// Bun returns Temporal objects for dates and times. Without globalThis.Temporal, parse() returns the text that the
// Temporal object prints (for example 1979-05-27T07:32:00Z), so String() and JSON.stringify() of the result agree.
'use strict';

const kImplicit = 1;       // made by a header as a parent table; one later header may define it
const kExplicit = 2;       // defined by a header
const kDotted = 3;         // made by a dotted key; more dotted keys may extend it
const kArrayOfTables = 4;
const kMaxSafe = Number.MAX_SAFE_INTEGER;
const hasOwn = Object.prototype.hasOwnProperty;

// 1 for the characters of a bare key: A-Z a-z 0-9 _ -
const kBare = new Uint8Array(128);
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-') kBare[c.charCodeAt(0)] = 1;

// The parser state is module-level: the functions below then need no closure for each parse() call.
let src = '';
let pos = 0;
let end = 0;
let kinds = null;          // Map: table or array -> kind; an inline table and a plain array have no entry
let under = false;         // the number in work has underscores
let tH = 0, tM = 0, tS = 0, tFrac = '';

function fail(message) { throw new SyntaxError('TOML Parse error: ' + message); }
function failCR() { fail('Bare carriage return is not allowed; use \\r\\n or \\n'); }

/// How Bun names the character at i in a message: 'x', (0x0A) or end of file. Bun reads UTF-8, so a character
/// outside ASCII shows its first byte.
function found(i) {
    if (i >= end) return 'end of file';
    const c = src.codePointAt(i);
    if (c > 0x20 && c < 0x7f) return "'" + src[i] + "'";
    const b = c < 0x80 ? c : c < 0x800 ? 0xc0 | c >> 6 : c < 0x10000 ? 0xe0 | c >> 12 : 0xf0 | c >> 18;
    return '(0x' + b.toString(16).toUpperCase().padStart(2, '0') + ')';
}

function skipSpace() {
    let c = src.charCodeAt(pos);
    while (c === 32 || c === 9) c = src.charCodeAt(++pos);
}

// Stops at the line end.
function comment() {
    for (pos++; ; pos++) {
        const c = src.charCodeAt(pos);
        if (c >= 32 && c !== 127 || c === 9) continue;
        if (pos >= end || c === 10) return;
        if (c === 13) {
            if (src.charCodeAt(pos + 1) === 10) return;
            failCR();
        }
        fail('Control character is not allowed in a comment: ' + found(pos));
    }
}

function skipBlank() {
    for (;;) {
        const c = src.charCodeAt(pos);
        if (c === 32 || c === 9 || c === 10) pos++;
        else if (c === 35) comment();
        else if (c === 13) {
            if (src.charCodeAt(pos + 1) !== 10) failCR();
            pos += 2;
        } else return;
    }
}

function lineEnd(what) {
    skipSpace();
    if (src.charCodeAt(pos) === 35) comment();
    if (pos >= end) return;
    const c = src.charCodeAt(pos);
    if (c === 10) { pos++; return; }
    if (c === 13) {
        if (src.charCodeAt(pos + 1) !== 10) failCR();
        pos += 2;
        return;
    }
    fail('Expected a newline or end of file after ' + what);
}

/// A number, a date or inf/nan must stop at white space, a line end, a comma, ] } # or the end of the text.
function after() {
    const c = src.charCodeAt(pos);
    if (pos >= end || c === 32 || c === 10 || c === 44 || c === 93 || c === 125 || c === 9 || c === 13 || c === 35) return;
    fail('Unexpected character after a value: ' + found(pos));
}

function hexEscape(n, message) {
    let v = 0;
    for (let i = 1; i <= n; i++) {
        const c = src.charCodeAt(pos + i);
        const d = c >= 48 && c <= 57 ? c - 48 : c >= 97 && c <= 102 ? c - 87 : c >= 65 && c <= 70 ? c - 55 : -1;
        if (d < 0) fail(message);
        v = v * 16 + d;
    }
    if (v > 0x10ffff || (v >= 0xd800 && v <= 0xdfff)) fail('Escaped code point must be a Unicode scalar value');
    pos += n + 1;
    return String.fromCodePoint(v);
}

// pos is after the backslash.
function escape() {
    switch (src.charCodeAt(pos)) {
        case 110: pos++; return '\n';
        case 34: pos++; return '"';
        case 92: pos++; return '\\';
        case 116: pos++; return '\t';
        case 114: pos++; return '\r';
        case 98: pos++; return '\b';
        case 102: pos++; return '\f';
        case 101: pos++; return '\x1b';
        case 120: return hexEscape(2, 'A hex escape must be followed by exactly 2 hex digits');
        case 117: return hexEscape(4, 'A Unicode escape must be followed by exactly 4 hex digits');
        case 85: return hexEscape(8, 'A Unicode escape must be followed by exactly 8 hex digits');
    }
    if (pos >= end) fail('Unterminated escape sequence');
    fail('Invalid escape sequence: ' + found(pos));
}

// pos is after the opening quote.
function basicString() {
    let out = '';
    let start = pos;
    for (;;) {
        const c = src.charCodeAt(pos);
        if (c >= 32 && c !== 34 && c !== 92 && c !== 127 || c === 9) { pos++; continue; }
        if (c === 34) return out + src.slice(start, pos++);
        if (c === 92) {
            out += src.slice(start, pos++);
            out += escape();
            start = pos;
            continue;
        }
        if (pos >= end) fail('Unterminated string');
        if (c === 10 || (c === 13 && src.charCodeAt(pos + 1) === 10)) fail('Unterminated string; newlines must be escaped in basic strings');
        if (c === 13) failCR();
        fail('Control character must be escaped in a string: ' + found(pos));
    }
}

function literalString() {
    const start = pos;
    for (;;) {
        const c = src.charCodeAt(pos);
        if (c >= 32 && c !== 39 && c !== 127 || c === 9) { pos++; continue; }
        if (c === 39) return src.slice(start, pos++);
        if (pos >= end) fail('Unterminated string');
        if (c === 10 || (c === 13 && src.charCodeAt(pos + 1) === 10)) fail('Unterminated string; literal strings cannot contain newlines');
        if (c === 13) failCR();
        fail('Control character is not allowed in a literal string: ' + found(pos));
    }
}

/// A multi-line string; quote is 34 (basic) or 39 (literal). pos is after the three opening quotes.
function multiLineString(quote) {
    if (src.charCodeAt(pos) === 10) pos++;
    else if (src.charCodeAt(pos) === 13 && src.charCodeAt(pos + 1) === 10) pos += 2;
    let out = '';
    let start = pos;
    for (;;) {
        const c = src.charCodeAt(pos);
        if (c >= 32 && c !== quote && c !== 92 && c !== 127 || c === 10 || c === 9) { pos++; continue; }
        if (c === quote) {
            let n = 1;
            while (src.charCodeAt(pos + n) === quote) n++;
            if (n < 3) { pos += n; continue; }
            // Up to two quotes before the closing three belong to the text.
            if (n > 5) fail('Too many quotes at the end of a multi-line string');
            out += src.slice(start, pos + n - 3);
            pos += n;
            return out;
        }
        if (c === 92) {
            if (quote === 39) { pos++; continue; }
            out += src.slice(start, pos++);
            let i = pos;
            while (src.charCodeAt(i) === 32 || src.charCodeAt(i) === 9) i++;
            const d = src.charCodeAt(i);
            if (d === 10 || (d === 13 && src.charCodeAt(i + 1) === 10)) {
                // A line-ending backslash removes all white space up to the next text.
                for (pos = i; ; ) {
                    const e = src.charCodeAt(pos);
                    if (e === 32 || e === 9 || e === 10) pos++;
                    else if (e === 13 && src.charCodeAt(pos + 1) === 10) pos += 2;
                    else break;
                }
            } else {
                out += escape();
            }
            start = pos;
            continue;
        }
        if (pos >= end) fail('Unterminated string');
        if (c === 13) {
            if (src.charCodeAt(pos + 1) !== 10) failCR();
            out += src.slice(start, pos) + '\n';
            pos += 2;
            start = pos;
            continue;
        }
        fail((quote === 34 ? 'Control character must be escaped in a string: ' : 'Control character is not allowed in a literal string: ') + found(pos));
    }
}

function keyPart() {
    const c = src.charCodeAt(pos);
    if (c === 34) { pos++; return basicString(); }
    if (c === 39) { pos++; return literalString(); }
    const start = pos;
    while (kBare[src.charCodeAt(pos)] === 1) pos++;
    if (pos === start) fail('Expected a key but found ' + found(pos));
    return src.slice(start, pos);
}

// Digits with single underscores between them; pos is at a digit.
function digits() {
    for (;;) {
        const c = src.charCodeAt(pos);
        if (c >= 48 && c <= 57) { pos++; continue; }
        if (c !== 95) return;
        const d = src.charCodeAt(pos + 1);
        if (!(d >= 48 && d <= 57)) fail('Underscores in numbers must be surrounded by digits');
        under = true;
        pos += 2;
    }
}

// The value of the two digits at i, or -1.
function two(i) {
    const a = src.charCodeAt(i), b = src.charCodeAt(i + 1);
    return a >= 48 && a <= 57 && b >= 48 && b <= 57 ? (a - 48) * 10 + b - 48 : -1;
}

function temporal(type, text) {
    const T = globalThis.Temporal;
    return T === undefined ? text : T[type].from(text);
}

/// Reads HH:MM[:SS[.fraction]] and returns it as Temporal prints it: seconds always, second 60 as 59, at most 9
/// fraction digits and no zeros at the end.
function time() {
    tH = two(pos);
    if (tH < 0) fail('Invalid time: expected 2-digit hours');
    if (src.charCodeAt(pos + 2) !== 58) fail("Invalid time: expected ':' after hours");
    tM = two(pos + 3);
    if (tM < 0) fail('Invalid time: expected 2-digit minutes');
    if (tH > 23) fail('Invalid time: hours must be between 00 and 23');
    if (tM > 59) fail('Invalid time: minutes must be between 00 and 59');
    let text = src.slice(pos, pos + 5);
    pos += 5;
    tS = 0;
    tFrac = '';
    if (src.charCodeAt(pos) !== 58) return text + ':00';
    tS = two(pos + 1);
    if (tS < 0) fail('Invalid time: expected 2-digit seconds');
    if (tS > 60) fail('Invalid time: seconds must be between 00 and 60');
    if (tS === 60) { tS = 59; text += ':59'; } else text += src.slice(pos, pos + 3);
    pos += 3;
    if (src.charCodeAt(pos) === 46) {
        const start = ++pos;
        let c = src.charCodeAt(pos);
        while (c >= 48 && c <= 57) c = src.charCodeAt(++pos);
        if (pos === start) fail('Invalid time: expected at least one digit of fractional seconds');
        const frac = src.slice(start, Math.min(pos, start + 9)).replace(/0+$/, '');
        if (frac !== '') tFrac = '.' + frac;
    }
    return text + tFrac;
}

// pos is at YYYY-.
function date() {
    const start = pos;
    const month = two(pos + 5);
    if (month < 0) fail('Invalid date: expected a 2-digit month');
    if (src.charCodeAt(pos + 7) !== 45) fail("Invalid date: expected '-' after the month");
    const day = two(pos + 8);
    if (day < 0) fail('Invalid date: expected a 2-digit day');
    if (month < 1 || month > 12) fail('Invalid date: month must be between 01 and 12');
    const year = two(pos) * 100 + two(pos + 2);
    const days = month === 2 ? (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28)
        : month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
    if (day < 1 || day > days) fail('Invalid date: day is out of range for the month');
    pos += 10;
    const text = src.slice(start, pos);
    let c = src.charCodeAt(pos);
    // A space starts the time only when HH: follows it.
    if (c !== 84 && c !== 116 && !(c === 32 && two(pos + 1) >= 0 && src.charCodeAt(pos + 3) === 58)) {
        after();
        return temporal('PlainDate', text);
    }
    pos++;
    const local = text + 'T' + time();
    c = src.charCodeAt(pos);
    if (c === 90 || c === 122) {
        pos++;
        after();
        return temporal('Instant', local + 'Z');
    }
    if (c !== 43 && c !== 45) {
        after();
        return temporal('PlainDateTime', local);
    }
    const hours = two(pos + 1);
    if (hours < 0) fail('Invalid date-time offset: expected 2-digit hours');
    if (src.charCodeAt(pos + 3) !== 58) fail("Invalid date-time offset: expected ':' between hours and minutes");
    const minutes = two(pos + 4);
    if (minutes < 0) fail('Invalid date-time offset: expected 2-digit minutes');
    if (hours > 23) fail('Invalid date-time offset: hours must be between 00 and 23');
    if (minutes > 59) fail('Invalid date-time offset: minutes must be between 00 and 59');
    pos += 6;
    after();
    const offset = hours * 60 + minutes;
    if (offset === 0) return temporal('Instant', local + 'Z');
    // An Instant prints in UTC. setUTCFullYear keeps the years 0 to 99 as they are.
    const utc = new Date(0);
    utc.setUTCFullYear(year, month - 1, day);
    utc.setUTCHours(tH, c === 43 ? tM - offset : tM + offset, tS);
    return temporal('Instant', utc.toISOString().slice(0, -5) + tFrac + 'Z');
}

// A 0x, 0o or 0b integer; pos is at the 0.
function radixInteger(sign, base) {
    if (sign !== 0) fail('A sign is not allowed on hexadecimal, octal, or binary integers');
    pos += 2;
    const start = pos;
    for (;;) {
        let c = src.charCodeAt(pos);
        let d = c >= 48 && c <= 57 ? c - 48 : c >= 97 && c <= 102 ? c - 87 : c >= 65 && c <= 70 ? c - 55 : 99;
        if (d < base) { pos++; continue; }
        if (pos === start) fail('Expected at least one digit after the radix prefix');
        if (c === 95) {
            c = src.charCodeAt(pos + 1);
            d = c >= 48 && c <= 57 ? c - 48 : c >= 97 && c <= 102 ? c - 87 : c >= 65 && c <= 70 ? c - 55 : 99;
            if (d >= base) fail('Underscores in numbers must be surrounded by digits');
            under = true;
            pos += 2;
            continue;
        }
        if ((c >= 48 && c <= 57) || ((c | 32) >= 97 && (c | 32) <= 122)) fail('Invalid digit in number: ' + found(pos));
        break;
    }
    after();
    let text = src.slice(start, pos);
    if (under) text = text.replace(/_/g, '');
    const v = parseInt(text, base);
    if (v > kMaxSafe) {
        // The double is not exact here, so count the bits in the text.
        const digits = text.replace(/^0+/, '');
        const bits = (digits.length - 1) * (base === 16 ? 4 : base === 8 ? 3 : 1) + 32 - Math.clz32(parseInt(digits[0], 16));
        fail(bits > 63 ? 'Integer is outside the 64-bit signed range'
            : 'Integer cannot be losslessly represented as a JavaScript number; it must be within +/-(2^53 - 1)');
    }
    return v;
}

/// A number, a date or a time. pos is at the sign (sign is 1 or -1) or at the first digit (sign is 0).
function number(sign) {
    const start = pos;
    if (sign !== 0) pos++;
    const first = pos;
    const c0 = src.charCodeAt(pos), c1 = src.charCodeAt(pos + 1);
    under = false;
    if (c0 === 48 && (c1 === 120 || c1 === 111 || c1 === 98)) return radixInteger(sign, c1 === 120 ? 16 : c1 === 111 ? 8 : 2);
    if (sign === 0 && c1 >= 48 && c1 <= 57) {
        const c2 = src.charCodeAt(pos + 2);
        if (c2 === 58) {
            const text = time();
            after();
            return temporal('PlainTime', text);
        }
        if (src.charCodeAt(pos + 4) === 45 && two(pos + 2) >= 0) return date();
    }
    digits();
    if (c0 === 48 && pos - first > 1) fail('Leading zeros are not allowed in numbers');
    let float = false;
    let c = src.charCodeAt(pos);
    if (c === 46) {
        c = src.charCodeAt(pos + 1);
        if (!(c >= 48 && c <= 57)) fail('A decimal point must be followed by at least one digit');
        pos++;
        digits();
        float = true;
        c = src.charCodeAt(pos);
    }
    if (c === 101 || c === 69) {
        c = src.charCodeAt(++pos);
        if (c === 43 || c === 45) c = src.charCodeAt(++pos);
        if (!(c >= 48 && c <= 57)) fail('An exponent must contain at least one digit');
        digits();
        float = true;
    }
    after();
    let text = src.slice(start, pos);
    if (under) text = text.replace(/_/g, '');
    const v = +text;
    if (float) return v;
    if (v > kMaxSafe || v < -kMaxSafe) {
        // The double is not exact here, so compare the digits with the 64-bit limit.
        const digits = sign === 0 ? text : text.slice(1);
        const limit = sign < 0 ? '9223372036854775808' : '9223372036854775807';
        fail(digits.length > 19 || (digits.length === 19 && digits > limit) ? 'Integer is outside the 64-bit signed range'
            : 'Integer cannot be losslessly represented as a JavaScript number; it must be within +/-(2^53 - 1)');
    }
    return v === 0 ? 0 : v;  // -0 is the integer 0
}

function array() {
    pos++;
    const out = [];
    for (;;) {
        skipBlank();
        let c = src.charCodeAt(pos);
        if (c === 93) { pos++; return out; }
        if (pos >= end) fail("Unterminated array; expected ']'");
        out.push(value());
        skipBlank();
        c = src.charCodeAt(pos);
        if (c === 44) { pos++; continue; }
        if (c === 93) { pos++; return out; }
        fail("Expected ',' or ']' in an array but found " + found(pos));
    }
}

function inlineTable() {
    pos++;
    const out = {};
    for (;;) {
        skipBlank();
        let c = src.charCodeAt(pos);
        if (c === 125) { pos++; return out; }
        if (pos >= end) fail("Unterminated inline table; expected '}'");
        keyValue(out);
        skipBlank();
        c = src.charCodeAt(pos);
        if (c === 44) { pos++; continue; }
        if (c === 125) { pos++; return out; }
        fail("Expected ',' or '}' in an inline table but found " + found(pos));
    }
}

function value() {
    const c = src.charCodeAt(pos);
    if (c === 34) {
        if (src.charCodeAt(pos + 1) === 34 && src.charCodeAt(pos + 2) === 34) { pos += 3; return multiLineString(34); }
        pos++;
        return basicString();
    }
    if (c >= 48 && c <= 57) return number(0);
    if (c === 91) return array();
    if (c === 123) return inlineTable();
    if (c === 39) {
        if (src.charCodeAt(pos + 1) === 39 && src.charCodeAt(pos + 2) === 39) { pos += 3; return multiLineString(39); }
        pos++;
        return literalString();
    }
    if ((c | 32) >= 97 && (c | 32) <= 122) {
        const start = pos;
        while (kBare[src.charCodeAt(pos)] === 1) pos++;
        const word = src.slice(start, pos);
        if (word === 'true') return true;
        if (word === 'false') return false;
        if (word === 'inf') { after(); return Infinity; }
        if (word === 'nan') { after(); return NaN; }
        fail('Strings must be quoted: "' + word + '"');
    }
    if (c === 43 || c === 45) {
        const d = src.charCodeAt(pos + 1);
        if (d >= 48 && d <= 57) return number(c === 45 ? -1 : 1);
        let i = pos + 1;
        while (kBare[src.charCodeAt(i)] === 1) i++;
        const word = src.slice(pos + 1, i);
        if (word !== 'inf' && word !== 'nan') fail('Expected a number but found ' + found(pos + 1));
        pos = i;
        after();
        return word === 'nan' ? NaN : c === 45 ? -Infinity : Infinity;
    }
    if (pos >= end) fail("Missing value after '='");
    if (c === 10 || c === 13) fail("Missing value after '='; values must be on the same line");
    fail('Expected a value but found ' + found(pos));
}

// The key __proto__ must become an own property, as each other key.
function put(table, key, v) {
    if (key === '__proto__') Object.defineProperty(table, key, { value: v, writable: true, enumerable: true, configurable: true });
    else table[key] = v;
}

// False for an array and for a Temporal value.
function isTable(v) { return typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype; }

/// Reads a key/value pair into table. As in Bun, the value is read before the key is checked.
function keyValue(table) {
    let key = keyPart();
    let path = null;
    skipSpace();
    while (src.charCodeAt(pos) === 46) {
        pos++;
        skipSpace();
        if (path === null) path = [key]; else path.push(key);
        key = keyPart();
        skipSpace();
    }
    if (src.charCodeAt(pos) !== 61) fail("Expected '=' after a key but found " + found(pos));
    pos++;
    skipSpace();
    const v = value();
    if (path !== null) {
        for (let i = 0; i < path.length; i++) {
            const part = path[i];
            const cur = table[part];
            if (cur === undefined || !hasOwn.call(table, part)) {
                const t = {};
                put(table, part, t);
                kinds.set(t, kDotted);
                table = t;
            } else if (isTable(cur)) {
                if (kinds.get(cur) !== kDotted) fail("Cannot extend table '" + part + "' with a dotted key");
                table = cur;
            } else {
                fail("Cannot redefine key '" + part + "'");
            }
        }
    }
    if (table[key] !== undefined && hasOwn.call(table, key)) fail("Cannot redefine key '" + key + "'");
    put(table, key, v);
}

/// Reads a [a.b] or [[a.b]] header and returns the table that the next lines fill.
function header(root) {
    const list = src.charCodeAt(pos + 1) === 91;
    pos += list ? 2 : 1;
    const path = [];
    for (;;) {
        skipSpace();
        path.push(keyPart());
        skipSpace();
        if (src.charCodeAt(pos) !== 46) break;
        pos++;
    }
    if (list) {
        if (src.charCodeAt(pos) !== 93) fail("Expected ']]' to close an array-of-tables header but found " + found(pos));
        if (src.charCodeAt(pos + 1) !== 93) fail("Expected ']]' to close an array-of-tables header but found " + found(pos + 1));
        pos += 2;
    } else {
        if (src.charCodeAt(pos) !== 93) fail("Expected ']' to close a table header but found " + found(pos));
        pos++;
    }
    let table = root;
    const last = path.length - 1;
    for (let i = 0; i < last; i++) {
        const part = path[i];
        const cur = table[part];
        if (cur === undefined || !hasOwn.call(table, part)) {
            const t = {};
            put(table, part, t);
            kinds.set(t, kImplicit);
            table = t;
        } else if (Array.isArray(cur)) {
            if (kinds.get(cur) !== kArrayOfTables) fail("Cannot extend array '" + part + "'");
            table = cur[cur.length - 1];
        } else if (isTable(cur)) {
            if (!kinds.has(cur)) fail("Cannot extend inline table '" + part + "'");
            table = cur;
        } else {
            fail("Cannot redefine key '" + part + "' as a table");
        }
    }
    const part = path[last];
    const cur = table[part];
    const t = {};
    if (cur === undefined || !hasOwn.call(table, part)) {
        if (list) {
            const tables = [t];
            kinds.set(tables, kArrayOfTables);
            put(table, part, tables);
        } else {
            kinds.set(t, kExplicit);
            put(table, part, t);
        }
        return t;
    }
    if (Array.isArray(cur)) {
        if (kinds.get(cur) !== kArrayOfTables) fail("Cannot extend array '" + part + "'");
        if (!list) fail("Cannot redefine array of tables '" + part + "' as a table");
        cur.push(t);
        return t;
    }
    if (!isTable(cur)) fail("Cannot redefine key '" + part + "' as " + (list ? 'an array of tables' : 'a table'));
    if (list) fail("Cannot redefine table '" + part + "' as an array of tables");
    const kind = kinds.get(cur);
    if (kind !== kImplicit) fail(kind === undefined ? "Cannot redefine inline table '" + part + "'" : "Cannot redefine table '" + part + "'");
    kinds.set(cur, kExplicit);
    return cur;
}

function toText(input) {
    if (typeof input === 'string') return input;
    if (input === undefined || input === null) {
        const e = new TypeError('input must be a string, ArrayBuffer, ArrayBufferView or Blob');
        Object.defineProperty(e, 'code', { value: 'ERR_INVALID_ARG_TYPE', writable: true, configurable: true });
        throw e;
    }
    if (ArrayBuffer.isView(input) || input instanceof ArrayBuffer || (typeof SharedArrayBuffer === 'function' && input instanceof SharedArrayBuffer)) {
        // ignoreBOM keeps the mark: parse() skips one mark and refuses a second one, as Bun does.
        try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input); } catch { fail('Invalid UTF-8 byte sequence'); }
    }
    // Bun reads a Blob synchronously; no public API can do that here.
    if (typeof Blob === 'function' && input instanceof Blob) throw new TypeError('Blob input is not supported');
    return '' + input;
}

function parse(input) {
    let text = toText(input);
    // Bun reads UTF-8, where a lone surrogate is U+FFFD.
    if (!text.isWellFormed()) text = text.toWellFormed();
    src = text;
    end = text.length;
    pos = text.charCodeAt(0) === 0xfeff ? 1 : 0;
    kinds = new Map();
    const root = {};
    let table = root;
    try {
        for (;;) {
            skipBlank();
            if (pos >= end) return root;
            if (src.charCodeAt(pos) === 91) {
                table = header(root);
                lineEnd('a table header');
            } else {
                keyValue(table);
                lineEnd('a key/value pair');
            }
        }
    } finally {
        src = '';
        kinds = null;
    }
}

// ---- stringify ----

const kTableValue = 1, kArrayValue = 2, kTextValue = 3;
const kBareKey = /^[A-Za-z0-9_-]+$/;
const kEscaped = /[\x00-\x1f"\\\x7f]/;
const kDateTypes = ['PlainDate', 'PlainTime', 'PlainDateTime', 'Instant', 'ZonedDateTime'];
const kOtherTypes = ['Duration', 'PlainYearMonth', 'PlainMonthDay'];

let out = '';
let open = null;           // Set: the objects that contain the value in work; finds a circular structure

function quote(s) {
    if (!kEscaped.test(s) && s.isWellFormed()) return '"' + s + '"';
    // JSON has the escapes of TOML; only DEL is different.
    return JSON.stringify(s.toWellFormed()).replace(/\x7f/g, '\\u007f');
}

function keyText(key) { return kBareKey.test(key) ? key : quote(key); }

function numberText(n) {
    if (n !== n) return 'nan';
    if (n === 0) return 1 / n < 0 ? '-0.0' : '0';
    if (n === Infinity) return 'inf';
    if (n === -Infinity) return '-inf';
    const s = String(n);
    // An integer outside the safe range must read back as a float.
    return Number.isInteger(n) && !Number.isSafeInteger(n) && !s.includes('e') ? s + '.0' : s;
}

function dateText(d) {
    if (Number.isNaN(d.getTime())) throw new Error('TOML.stringify cannot serialize an invalid Date');
    const year = d.getUTCFullYear();
    if (year < 0 || year > 9999) throw new Error('TOML.stringify cannot serialize a Date outside years 0000-9999');
    return d.toISOString().replace(/\.?0+Z$/, 'Z');
}

function temporalText(v, T) {
    for (const name of kDateTypes) {
        if (!(v instanceof T[name])) continue;
        const s = name === 'ZonedDateTime' ? v.toString({ timeZoneName: 'never' }) : v.toString();
        if (s[0] === '+' || s[0] === '-') throw new Error('TOML.stringify cannot serialize a Temporal.' + name + ' outside years 0000-9999');
        return s;
    }
    for (const name of kOtherTypes) {
        if (v instanceof T[name]) throw new Error('TOML.stringify cannot serialize Temporal.' + name + ' (it has no TOML representation)');
    }
    return undefined;
}

/// The text of an object that is one TOML value (a Date, a boxed primitive, a Temporal value), or undefined.
function objectText(v) {
    if (v instanceof Date) return dateText(v);
    if (v instanceof String) return quote(v.valueOf());
    if (v instanceof Number) return numberText(v.valueOf());
    if (v instanceof Boolean) return v.valueOf() ? 'true' : 'false';
    if (v instanceof BigInt) throw new Error('TOML.stringify cannot serialize BigInt');
    const T = globalThis.Temporal;
    return T === undefined ? undefined : temporalText(v, T);
}

// v is an object. Each other object is a table of its own enumerable keys, as in Bun.
function kindOf(v) {
    if (Array.isArray(v)) return kArrayValue;
    const proto = Object.getPrototypeOf(v);
    if (proto === Object.prototype || proto === null) return kTableValue;
    return objectText(v) === undefined ? kTableValue : kTextValue;
}

function enter(v) {
    if (open.has(v)) throw new Error('Converting circular structure to TOML');
    open.add(v);
}

function nullKey(key) { return new Error("TOML cannot represent null (key '" + key + "'); remove the key or use a sentinel value"); }

// A value on one line, for example 1, "a", [1, 2] or { a = 1 }.
function inline(v) {
    switch (typeof v) {
        case 'string': return quote(v);
        case 'number': return numberText(v);
        case 'boolean': return v ? 'true' : 'false';
        case 'bigint': throw new Error('TOML.stringify cannot serialize BigInt');
    }
    const kind = kindOf(v);
    if (kind === kTextValue) return objectText(v);
    enter(v);
    let text = '';
    if (kind === kArrayValue) {
        for (let i = 0; i < v.length; i++) {
            const item = v[i];
            const type = typeof item;
            if (item === null || item === undefined || type === 'function' || type === 'symbol') {
                throw new Error('TOML cannot represent ' + (item === null ? 'null' : type === 'undefined' ? 'undefined' : 'a ' + type) + ' in an array');
            }
            text += (i === 0 ? '' : ', ') + inline(item);
        }
        text = '[' + text + ']';
    } else {
        for (const key of Object.keys(v)) {
            const item = v[key];
            if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue;
            if (item === null) throw nullKey(key);
            text += (text === '' ? '' : ', ') + keyText(key) + ' = ' + inline(item);
        }
        text = text === '' ? '{}' : '{ ' + text + ' }';
    }
    open.delete(v);
    return text;
}

// An array becomes [[name]] sections when it is not empty and each item is a table.
function isTableArray(v) {
    if (v.length === 0) return false;
    for (let i = 0; i < v.length; i++) {
        const item = v[i];
        if (typeof item !== 'object' || item === null || kindOf(item) !== kTableValue) return false;
    }
    return true;
}

/// Writes a table as a section: its plain keys first, then its tables and arrays of tables. path is '' for the
/// root. A section without plain keys gets a header only when no table below it shows its name.
function section(table, path, item) {
    enter(table);
    let lines = '';
    let below = null;
    for (const key of Object.keys(table)) {
        const v = table[key];
        const type = typeof v;
        if (v === undefined || type === 'function' || type === 'symbol') continue;
        if (v === null) throw nullKey(key);
        if (type === 'object') {
            const kind = kindOf(v);
            if (kind === kTableValue || (kind === kArrayValue && isTableArray(v))) {
                if (below === null) below = [key, v]; else below.push(key, v);
                continue;
            }
        }
        lines += keyText(key) + ' = ' + inline(v) + '\n';
    }
    if (path === '') out = lines;
    else if (item || lines !== '' || below === null) out += (out === '' ? '' : '\n') + (item ? '[[' + path + ']]\n' : '[' + path + ']\n') + lines;
    if (below !== null) {
        for (let i = 0; i < below.length; i += 2) {
            const v = below[i + 1];
            const name = path === '' ? keyText(below[i]) : path + '.' + keyText(below[i]);
            if (Array.isArray(v)) {
                enter(v);
                for (let j = 0; j < v.length; j++) section(v[j], name, true);
                open.delete(v);
            } else {
                section(v, name, false);
            }
        }
    }
    open.delete(table);
}

// Bun accepts the arguments of JSON.stringify, refuses a replacer and ignores space.
function stringify(value, replacer, space) {
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return undefined;
    if (replacer !== undefined && replacer !== null) throw new Error('TOML.stringify does not support the replacer argument');
    if (typeof value !== 'object' || value === null || kindOf(value) !== kTableValue) {
        throw new Error('TOML.stringify expects an object at the top level (a TOML document is a table)');
    }
    out = '';
    open = new Set();
    try {
        section(value, '', false);
        return out;
    } finally {
        out = '';
        open = null;
    }
}

module.exports = { parse, stringify };
