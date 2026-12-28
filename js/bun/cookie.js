// Bun.Cookie and Bun.CookieMap (match-bun.md T13-09) as Bun 1.5 makes them: values URI-encoded, SameSite=Lax and
// Path=/ by default, attributes in Bun's order; a CookieMap remembers what was set or deleted for
// toSetCookieHeaders().
'use strict';

const { makeError } = require('internal/errors');

const missing = () => makeError(TypeError, 'ERR_MISSING_ARGS', 'Not enough arguments');
const wrongThis = (name, method) => makeError(TypeError, 'ERR_INVALID_THIS', `Can only call ${name}.${method} on instances of ${name}`);

const kDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const kMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/// An Expires date as Bun 1.4 writes it: `Thu, 01 Jan 1970 00:00:00 GMT`.
function httpDate(time) {
    const d = new Date(time);
    const p = (n) => String(n).padStart(2, '0');
    return `${kDays[d.getUTCDay()]}, ${p(d.getUTCDate())} ${kMonths[d.getUTCMonth()]} ${d.getUTCFullYear()} ` +
        `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} GMT`;
}

/// Percent escapes read as UTF-8; what is no escape stays as it is.
function decode(s) {
    if (!s.includes('%')) return s;
    try {
        return decodeURIComponent(s);
    } catch {
        return s.replace(/(?:%[0-9a-f]{2})+/gi, (run) => Buffer.from(run.replaceAll('%', ''), 'hex').toString());
    }
}

/// A cookie-value of RFC 6265: what came from a cookie string and has this form is written back as it is.
const kValueRe = /^(?:[!#-+\--:<-[\]-~]*|"[!#-+\--:<-[\]-~]*")$/;
const kDomainRe = /^[a-z0-9.-]*$/;
const kPathRe = /^[ -:=-~]*$/;

function checkedName(name) {
    let good = name.length !== 0;
    for (let i = 0; i < name.length; i++) {
        const c = name.charCodeAt(i);
        if (c <= 32 || c >= 127 || c === 59 || c === 61) good = false;
    }
    if (!good) throw new TypeError('Invalid cookie name: contains invalid characters');
    return name;
}
function checkedDomain(domain) {
    if (!kDomainRe.test(domain)) throw new TypeError('Invalid cookie domain: contains invalid characters');
    return domain;
}
function checkedPath(path) {
    if (path !== '/' && !kPathRe.test(path)) throw new TypeError('Invalid cookie path: contains invalid characters');
    return path;
}
function checkedOptions(options) {
    if (options === undefined || options === null) return null;
    if (typeof options !== 'object' && typeof options !== 'function') throw new TypeError('Options must be an object');
    return options;
}
function sameSiteOf(value) {
    if (value !== 'strict' && value !== 'lax' && value !== 'none') throw new TypeError("Invalid sameSite value. Must be 'strict', 'lax', or 'none'");
    return value;
}

const isSpace = (c) => c === 32 || c === 9;
/// Whether `text` has `word`, which is in small letters, at `at`, in letters of either kind.
function isWord(text, at, word) {
    for (let i = 0; i < word.length; i++) if ((text.charCodeAt(at + i) | 32) !== word.charCodeAt(i)) return false;
    return true;
}

/// The time of an Expires date, or NaN: a day with the name of its month, or with slashes (no ISO date), and no fraction.
function parseDate(text) {
    if (text.charCodeAt(3) !== 44 /* a comma */ &&
        !/^(?:[a-z]+,? ?)?(?:\d{1,2}[ -][a-z]+[ -]\d|[a-z]+ \d{1,2},? \d|\d{1,2}\/\d{1,2}\/\d|\d{4}\/\d)/i.test(text)) return NaN;
    return /\.\d/.test(text) ? NaN : Date.parse(text);
}
/// `value` as the time when a cookie expires: a Date, a number of seconds or a text; undefined: it does not.
function expiresOf(value) {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new RangeError('expires must be a valid Number (or Date)');
        return value * 1000;
    }
    if (value instanceof Date) {
        const time = value.getTime();
        if (time !== time) throw new RangeError('expires must be a valid Date (or Number)');
        return time;
    }
    if (typeof value === 'string') {
        const time = parseDate(value);
        if (time !== time) throw new TypeError('Invalid cookie expiration date');
        return time;
    }
    throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'expires' Invalid expires value. Must be a Date or a number. Received ${require('internal/inspect').inspect(value)}`);
}

const kSecure = 1, kHttpOnly = 2, kPartitioned = 4;

let isCookie;

class Cookie {
    #name = '';
    #value = '';
    #written = false;  // the value is the text of a cookie string, and goes back as it is
    #domain = null;
    #path = '/';
    #expires = undefined;  // milliseconds
    #date = null;          // the Date of `expires`, once somebody asked for it
    #maxAge = undefined;
    #flags = 0;
    #sameSite = 'lax';
    constructor(name, value) {
        let options = null;
        if (arguments.length >= 2) {
            options = checkedOptions(arguments[2]);
            if (name === '') throw new TypeError('name is required');
        } else if (typeof name === 'string') {
            if (name === '') throw new TypeError('Invalid cookie string: empty');
            this.#read(name);
            return;
        } else if ((typeof name === 'object' && name !== null) || typeof name === 'function') {
            options = name;
            name = options.name;
            if (name === undefined || name === '') throw new TypeError('name is required');
            value = 'value' in options ? options.value : '';
        } else {
            throw missing();
        }
        this.#name = checkedName(`${name}`);
        this.#value = `${value}`;
        if (options === null) return;
        const { domain, path, expires, maxAge, secure, httpOnly, partitioned, sameSite } = options;
        if (domain !== undefined && domain !== null) this.#domain = checkedDomain(`${domain}`);
        if (path !== undefined && path !== null) this.#path = checkedPath(`${path}`);
        if (expires !== undefined) this.#expires = expiresOf(expires);
        if (typeof maxAge === 'number' && maxAge === maxAge) this.#maxAge = maxAge;
        this.#flags = (secure ? kSecure : 0) | (httpOnly ? kHttpOnly : 0) | (partitioned ? kPartitioned : 0);
        if (sameSite !== undefined && sameSite !== null) this.#sameSite = sameSiteOf(sameSite);
    }
    /// Takes the name, the value and the attributes of a cookie string.
    #read(text) {
        const length = text.length;
        if (isSpace(text.charCodeAt(0)) || isSpace(text.charCodeAt(length - 1)) || /[\0\r\n\u0100-\uffff]/.test(text)) {
            throw new TypeError('cookie string is not a valid HTTP header value');
        }
        let end = text.indexOf(';');
        if (end < 0) end = length;
        const eq = text.indexOf('=');
        if (eq < 0 || eq > end) throw new TypeError(length < 2 ? 'Invalid cookie string: empty' : "Invalid cookie string: no '=' found");
        const name = text.slice(0, eq).trim();
        if (name === '') throw new TypeError('Invalid cookie string: name cannot be empty');
        this.#name = checkedName(name);
        this.#value = text.slice(eq + 1, end).trim();
        this.#written = true;
        while (end < length) {
            // The attribute's name is in [from, to), its value in [start, stop).
            let from = end + 1, to = from;
            while (to < length && text.charCodeAt(to) !== 59 && text.charCodeAt(to) !== 61) to++;
            end = to;
            if (text.charCodeAt(to) === 61) {
                end = text.indexOf(';', to);
                if (end < 0) end = length;
            }
            let start = Math.min(to + 1, end), stop = end;
            while (from < to && isSpace(text.charCodeAt(from))) from++;
            while (from < to && isSpace(text.charCodeAt(to - 1))) to--;
            while (start < stop && isSpace(text.charCodeAt(start))) start++;
            while (start < stop && isSpace(text.charCodeAt(stop - 1))) stop--;
            switch (to - from) {
                case 4:
                    if (isWord(text, from, 'path') && start < stop && text.charCodeAt(start) === 47) this.#path = checkedPath(text.slice(start, stop));
                    break;
                case 6:
                    if (isWord(text, from, 'secure')) this.#flags |= kSecure;
                    else if (isWord(text, from, 'domain') && start < stop) this.#domain = checkedDomain(text.slice(start, stop).toLowerCase());
                    break;
                case 7:
                    if (isWord(text, from, 'expires')) {
                        const time = parseDate(text.slice(start, stop));
                        if (time === time) this.#expires = time;
                    } else if (isWord(text, from, 'max-age')) {
                        const seconds = parseInt(text.slice(start, stop), 10);
                        if (seconds === seconds) this.#maxAge = seconds + 0;  // (+ 0: no -0)
                    }
                    break;
                case 8:
                    if (isWord(text, from, 'httponly')) {
                        this.#flags |= kHttpOnly;
                    } else if (isWord(text, from, 'samesite')) {
                        if (stop - start === 3 && isWord(text, start, 'lax')) this.#sameSite = 'lax';
                        else if (stop - start === 4 && isWord(text, start, 'none')) this.#sameSite = 'none';
                        else if (stop - start === 6 && isWord(text, start, 'strict')) this.#sameSite = 'strict';
                    }
                    break;
                case 11:
                    if (isWord(text, from, 'partitioned')) this.#flags |= kPartitioned;
            }
        }
    }
    get name() { return this.#name; }
    set name(v) {}  // (as in Bun: nothing changes, and no error)
    get value() { return this.#value; }
    set value(v) {
        this.#value = `${v}`;
        this.#written = false;
    }
    get domain() { return this.#domain; }
    set domain(v) { this.#domain = checkedDomain(`${v}`); }
    get path() { return this.#path; }
    set path(v) { this.#path = checkedPath(`${v}`); }
    get expires() {
        if (this.#expires === undefined) return undefined;
        return this.#date !== null ? this.#date : (this.#date = new Date(this.#expires));
    }
    set expires(v) {
        this.#expires = expiresOf(v);
        this.#date = null;
    }
    get maxAge() { return this.#maxAge; }
    set maxAge(v) {
        if (v !== undefined && v !== null && !Number.isFinite(v = +v)) throw new TypeError('The provided value is non-finite');
        this.#maxAge = v === null ? undefined : v;
    }
    get secure() { return (this.#flags & kSecure) !== 0; }
    set secure(v) { this.#flags = v ? this.#flags | kSecure : this.#flags & ~kSecure; }
    get httpOnly() { return (this.#flags & kHttpOnly) !== 0; }
    set httpOnly(v) { this.#flags = v ? this.#flags | kHttpOnly : this.#flags & ~kHttpOnly; }
    get sameSite() { return this.#sameSite; }
    set sameSite(v) { this.#sameSite = sameSiteOf(typeof v === 'string' ? v.toLowerCase() : v); }
    get partitioned() { return (this.#flags & kPartitioned) !== 0; }
    set partitioned(v) { this.#flags = v ? this.#flags | kPartitioned : this.#flags & ~kPartitioned; }
    isExpired() {
        if (this.#maxAge !== undefined) return this.#maxAge <= 0;
        return this.#expires !== undefined && this.#expires < Date.now();
    }
    toString() {
        if (!(#name in this)) throw wrongThis('Cookie', 'toString');
        const value = this.#value, flags = this.#flags, site = this.#sameSite;
        let s = this.#name + '=' + (this.#written && kValueRe.test(value) ? value : encodeURIComponent(value.toWellFormed()));
        if (this.#domain) s += '; Domain=' + this.#domain;
        if (this.#path !== '') s += '; Path=' + this.#path;
        if (Math.abs(this.#expires) <= 8.64e15) s += '; Expires=' + httpDate(this.#expires);
        if (this.#maxAge !== undefined) s += '; Max-Age=' + this.#maxAge;
        if (flags !== 0) {
            if (flags & kSecure) s += '; Secure';
            if (flags & kHttpOnly) s += '; HttpOnly';
            if (flags & kPartitioned) s += '; Partitioned';
        }
        return s + (site === 'lax' ? '; SameSite=Lax' : site === 'strict' ? '; SameSite=Strict' : '; SameSite=None');
    }
    toJSON() {
        const o = { name: this.#name, value: this.#value };
        if (this.#domain) o.domain = this.#domain;
        o.path = this.#path;
        if (this.#expires !== undefined) o.expires = this.expires;
        if (this.#maxAge !== undefined) o.maxAge = this.#maxAge;
        o.secure = this.secure;
        o.sameSite = this.#sameSite;
        o.httpOnly = this.httpOnly;
        o.partitioned = this.partitioned;
        return o;
    }
    serialize() { return this.toString(); }
    static parse(text) {
        if (arguments.length === 0) throw missing();
        text = `${text}`;
        return new Cookie(text === '' ? checkedName(text) : text);
    }
    static from(name, value, options) {
        if (arguments.length < 2) throw missing();
        return new Cookie(name, value, options);
    }
    static { isCookie = (value) => #name in value; }
}

/// Walks a CookieMap as it is at each step: by place, as Bun, so that a change meanwhile can show an entry twice.
class CookieMapIterator extends Iterator {
    #step;  // (place) -> the place after the next entry, or -1
    #item;
    #at = 0;
    constructor(step, item) {
        super();
        this.#step = step;
        this.#item = item;
    }
    next() {
        const at = this.#at < 0 ? -1 : this.#step(this.#at);
        this.#at = at;
        return at < 0 ? { value: undefined, done: true } : { value: this.#item(at - 1), done: false };
    }
}
delete CookieMapIterator.prototype.constructor;
Object.defineProperty(CookieMapIterator.prototype, 'next', { enumerable: true });
Object.defineProperty(CookieMapIterator.prototype, Symbol.toStringTag, { value: 'CookieMap Iterator', configurable: true });

class CookieMap {
    #given = [];    // name, value, ...: of the Cookie header or the init, without the ones changed since
    #changed = [];  // the cookies set, in order; one with no value is deleted
    constructor(init) {
        if (init === undefined || init === null) return;
        const given = this.#given;
        if (typeof init === 'string') {
            for (let start = 0, end; start <= init.length; start = end + 1) {
                end = init.indexOf(';', start);
                if (end < 0) end = init.length;
                const eq = init.indexOf('=', start);
                if (eq < 0) break;
                if (eq > end) continue;
                const name = init.slice(start, eq).trim();
                if (name !== '') given.push(name, decode(init.slice(eq + 1, end).trim()));
            }
        } else if (Array.isArray(init)) {
            for (let i = 0; i < init.length; i++) {
                const pair = init[i];
                if (!Array.isArray(pair)) throw new TypeError('Expected each element to be an array of two strings');
                if (pair.length !== 2) throw new TypeError('Expected arrays of exactly two strings');
                given.push(`${pair[0]}`, `${pair[1]}`);
            }
        } else if (typeof init === 'object' || typeof init === 'function') {
            for (const name of Object.keys(init)) given.push(name, `${init[name]}`);
        } else {
            throw new TypeError('Invalid initializer type');
        }
    }
    get(name) {
        if (!(#given in this)) throw wrongThis('CookieMap', 'get');
        if (arguments.length === 0) return null;
        name = `${name}`;
        const changed = this.#changed, given = this.#given;
        for (let i = 0; i < changed.length; i++) if (changed[i].name === name) return changed[i].value || null;
        for (let i = 0; i < given.length; i += 2) if (given[i] === name) return given[i + 1];
        return null;
    }
    toSetCookieHeaders() { return this.#changed.map((c) => c.toString()); }
    has(name) { return arguments.length !== 0 && this.get(name) !== null; }
    set(name, value) {
        if (arguments.length === 0) return;
        if ((typeof name === 'object' && name !== null) || typeof name === 'function') {
            this.#put(isCookie(name) ? name : new Cookie(name));
        } else {
            if (arguments.length === 1) throw missing();
            this.#put(new Cookie(name, value, arguments[2]));
        }
    }
    delete(name) {
        if (arguments.length === 0) return;
        let options = null;
        if (typeof name === 'object' && name !== null) {
            options = name;
            name = options.name;
        } else {
            options = checkedOptions(arguments[1]);
        }
        if (typeof name !== 'string') throw new TypeError('Cookie name is required');
        checkedName(name);
        this.#put(new Cookie(name, '', options === null ? { expires: 0 } : { domain: options.domain, path: options.path, expires: 0 }));
    }
    #put(cookie) {
        const name = cookie.name, changed = this.#changed, given = this.#given;
        for (let i = 0; i < given.length;) {
            if (given[i] === name) given.splice(i, 2);
            else i += 2;
        }
        for (let i = 0; i < changed.length; i++) if (changed[i].name === name) changed.splice(i--, 1);
        changed.push(cookie);
    }
    /// The place after the first entry that is there at `at` or later; -1: none.
    #next(at) {
        const changed = this.#changed;
        while (at < changed.length) if (changed[at++].value !== '') return at;
        return at < changed.length + this.#given.length / 2 ? at + 1 : -1;
    }
    #name(at) {
        const changed = this.#changed;
        return at < changed.length ? changed[at].name : this.#given[(at - changed.length) * 2];
    }
    #value(at) {
        const changed = this.#changed;
        return at < changed.length ? changed[at].value : this.#given[(at - changed.length) * 2 + 1];
    }
    entries() { return new CookieMapIterator((at) => this.#next(at), (at) => [this.#name(at), this.#value(at)]); }
    keys() { return new CookieMapIterator((at) => this.#next(at), (at) => this.#name(at)); }
    values() { return new CookieMapIterator((at) => this.#next(at), (at) => this.#value(at)); }
    forEach(callback) {
        if (typeof callback !== 'function') throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Cannot call callback on a non-function');
        for (let at = 0; (at = this.#next(at)) >= 0;) callback.call(arguments[1], this.#value(at - 1), this.#name(at - 1), this);
    }
    toJSON() {
        const out = {};
        for (let at = 0; (at = this.#next(at)) >= 0;) {
            const name = this.#name(at - 1);  // (of a name that is there twice, the first)
            if (!Object.hasOwn(out, name)) Object.defineProperty(out, name, { value: this.#value(at - 1), writable: true, enumerable: true, configurable: true });
        }
        return out;
    }
    get size() {
        let size = this.#given.length / 2;
        for (const c of this.#changed) if (c.value !== '') size++;
        return size;
    }
}

for (const c of [Cookie, CookieMap]) {
    for (const key of Object.getOwnPropertyNames(c.prototype)) if (key !== 'constructor') Object.defineProperty(c.prototype, key, { enumerable: true });
    Object.defineProperty(c.prototype, Symbol.toStringTag, { value: c.name, configurable: true });
}
Object.defineProperty(CookieMap.prototype, Symbol.iterator, { value: CookieMap.prototype.entries, writable: true, configurable: true });

module.exports = { Cookie, CookieMap };
