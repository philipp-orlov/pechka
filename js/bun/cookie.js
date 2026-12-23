// Bun.Cookie and Bun.CookieMap (match-bun.md T13-09) as Bun 1.5 makes them: values URI-encoded, SameSite=Lax and
// Path=/ by default, attributes in Bun's order; a CookieMap remembers what was set or deleted for
// toSetCookieHeaders().
'use strict';

const kNameRe = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const kDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const kMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/// An Expires date as Bun 1.4 writes it: `Thu, 01 Jan 1970 00:00:00 GMT`.
function httpDate(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${kDays[d.getUTCDay()]}, ${p(d.getUTCDate())} ${kMonths[d.getUTCMonth()]} ${d.getUTCFullYear()} ` +
        `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} GMT`;
}

function decode(s) { try { return decodeURIComponent(s); } catch { return s; } }

/// A cookie-value of RFC 6265: what came from a cookie string and has this form is written back as it is.
const kValueRe = /^(?:[!#-+\--:<-[\]-~]*|"[!#-+\--:<-[\]-~]*")$/;

/// The name, the value and the attributes of a cookie string.
function fieldsOf(text) {
    const parts = text.split(';');
    const first = parts.shift();
    const eq = first.indexOf('=');
    const o = { name: (eq < 0 ? first : first.slice(0, eq)).trim(), value: eq < 0 ? '' : first.slice(eq + 1).trim() };
    for (const part of parts) {
        const e = part.indexOf('=');
        const k = (e < 0 ? part : part.slice(0, e)).trim().toLowerCase();
        const v = e < 0 ? '' : part.slice(e + 1).trim();
        if (k === 'domain') o.domain = v;
        else if (k === 'path') o.path = v;
        else if (k === 'expires') o.expires = new Date(v);
        else if (k === 'max-age') o.maxAge = Number(v);
        else if (k === 'secure') o.secure = true;
        else if (k === 'httponly') o.httpOnly = true;
        else if (k === 'samesite') o.sameSite = v.toLowerCase();
        else if (k === 'partitioned') o.partitioned = true;
    }
    return o;
}

class Cookie {
    #value;
    #written = false;  // the value is the text of a cookie string, and goes back as it is
    constructor(name, value, options) {
        const parsed = arguments.length === 1 && typeof name === 'string';
        if (parsed) name = fieldsOf(name);
        if (name !== null && typeof name === 'object') {
            options = name;
            value = name.value;
            name = name.name;
        }
        name = String(name);
        if (!kNameRe.test(name)) throw new TypeError('Invalid cookie name: contains invalid characters');
        const o = options || {};
        this.name = name;
        this.#value = value === undefined ? '' : String(value);
        this.#written = parsed && kValueRe.test(this.#value);
        this.domain = o.domain === undefined || o.domain === null ? null : String(o.domain);
        this.path = o.path === undefined ? '/' : String(o.path);
        this.expires = o.expires === undefined || o.expires === null ? undefined : o.expires instanceof Date ? o.expires : new Date(o.expires);
        this.maxAge = o.maxAge === undefined ? undefined : Number(o.maxAge);
        this.secure = Boolean(o.secure);
        this.httpOnly = Boolean(o.httpOnly);
        this.sameSite = o.sameSite === undefined ? 'lax' : String(o.sameSite).toLowerCase();
        this.partitioned = Boolean(o.partitioned);
    }
    get value() { return this.#value; }
    set value(v) {
        this.#value = String(v);
        this.#written = false;
    }
    static parse(text) { return new Cookie(String(text)); }
    static from(name, value, options) { return new Cookie(name, value, options); }
    isExpired() {
        if (this.maxAge !== undefined && this.maxAge <= 0) return true;
        return this.expires !== undefined && this.expires.getTime() <= Date.now();
    }
    serialize() {
        let s = `${this.name}=${this.#written ? this.#value : encodeURIComponent(this.#value)}`;
        if (this.domain !== null) s += `; Domain=${this.domain}`;
        if (this.path) s += `; Path=${this.path}`;
        if (this.expires !== undefined) s += `; Expires=${httpDate(this.expires)}`;
        if (this.maxAge !== undefined) s += `; Max-Age=${this.maxAge}`;
        if (this.secure) s += '; Secure';
        if (this.httpOnly) s += '; HttpOnly';
        if (this.partitioned) s += '; Partitioned';
        if (this.sameSite && this.sameSite !== 'none') s += `; SameSite=${this.sameSite[0].toUpperCase()}${this.sameSite.slice(1)}`;
        else if (this.sameSite === 'none') s += '; SameSite=None';
        return s;
    }
    toString() { return this.serialize(); }
    [Symbol.for('nodejs.util.inspect.custom')]() {
        return '[Object: null prototype] {\n' + Object.entries(this.toJSON()).map(([k, v]) => '  "' + k + '": ' + Bun.inspect(v) + ',\n').join('') + '}';
    }
    toJSON() {
        const o = { name: this.name, value: this.value };
        if (this.domain !== null) o.domain = this.domain;
        o.path = this.path;
        if (this.expires !== undefined) o.expires = this.expires;
        if (this.maxAge !== undefined) o.maxAge = this.maxAge;
        o.secure = this.secure;
        o.sameSite = this.sameSite;
        o.httpOnly = this.httpOnly;
        o.partitioned = this.partitioned;
        return o;
    }
}

class CookieMap {
    constructor(init) {
        this._original = new Map();  // from the Cookie header or the init
        this._changes = new Map();   // name -> Cookie set, or null for deleted
        if (typeof init === 'string') {
            for (const part of init.split(';')) {
                const eq = part.indexOf('=');
                if (eq < 0) continue;
                const k = part.slice(0, eq).trim();
                if (k) this._original.set(k, decode(part.slice(eq + 1).trim()));
            }
        } else if (Array.isArray(init)) {
            for (const [k, v] of init) this._original.set(String(k), String(v));
        } else if (init && typeof init === 'object') {
            for (const k of Object.keys(init)) this._original.set(k, String(init[k]));
        }
    }
    get(name) {
        if (this._changes.has(name)) {
            const c = this._changes.get(name);
            return c === null ? null : c.value;
        }
        return this._original.has(name) ? this._original.get(name) : null;
    }
    has(name) { return this.get(name) !== null; }
    set(name, value, options) {
        const c = name instanceof Cookie ? name : new Cookie(name, value, options);
        this._changes.set(c.name, c);
    }
    delete(name, options) {
        const n = typeof name === 'object' && name !== null ? name.name : name;
        const o = typeof name === 'object' && name !== null ? name : options || {};
        this._changes.set(String(n), null);
        this._deleted = this._deleted || new Map();
        this._deleted.set(String(n), o);
    }
    /// Set cookies first (in the order they were set), then the ones of the header still there.
    _entries() {
        const out = [];
        for (const [k, c] of this._changes) if (c !== null) out.push([k, c.value]);
        for (const [k, v] of this._original) if (!this._changes.has(k)) out.push([k, v]);
        return out;
    }
    get size() { return this._entries().length; }
    toJSON() { return Object.fromEntries(this._entries()); }
    toSetCookieHeaders() {
        const out = [];
        for (const [k, c] of this._changes) {
            if (c !== null) {
                out.push(c.serialize());
                continue;
            }
            const o = (this._deleted && this._deleted.get(k)) || {};
            out.push(new Cookie(k, '', { domain: o.domain, path: o.path, expires: new Date(0) }).serialize());
        }
        return out;
    }
    keys() { return this._entries().map(([k]) => k)[Symbol.iterator](); }
    values() { return this._entries().map(([, v]) => v)[Symbol.iterator](); }
    entries() { return this._entries()[Symbol.iterator](); }
    [Symbol.iterator]() { return this.entries(); }
    forEach(fn, thisArg) { for (const [k, v] of this._entries()) fn.call(thisArg, v, k, this); }
}

module.exports = { Cookie, CookieMap };
