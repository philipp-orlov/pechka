// URL and URLSearchParams per the WHATWG URL standard. The parser is a native (url.cpp); domain names are lower-cased, and
// punycode (IDNA) is applied to non-ASCII labels here.
'use strict';

function failure(input, base) {
    const e = new TypeError('Invalid URL');
    e.code = 'ERR_INVALID_URL';
    e.input = input;
    if (base !== undefined) e.base = base;
    return e;
}
// (As UTS #46 maps: compatibility forms made the usual ones, and what cannot be seen left out.)
const mapped = (text) => text.normalize('NFKC').toLowerCase().replace(/。/g, '.').replace(/[\u00ad\u200b\u2060\ufe00-\ufe0f\ufeff]/g, '').normalize('NFC');
function domainToASCII(domain) {
    const lower = mapped(domain);
    if (lower.includes('\ufffd')) return null;
    try {
        const { encode, decode } = require('node/punycode');
        return lower.split('.').map((l) => {
            const ascii = !/[^\x00-\x7f]/.test(l);
            if (l.startsWith('xn--')) {
                // It has to be the punycode of a name that is as mapping leaves it, with letters beyond ASCII.
                const name = ascii ? decode(l.slice(4)) : '';
                if (!/[^\x00-\x7f]/.test(name) || /[\p{C}\p{Z}]/u.test(name) || mapped(name) !== name) throw new RangeError('no name');
                return l;
            }
            if (ascii) return l;
            if (/[\p{C}\p{Z}]/u.test(l)) throw new RangeError('a character that a name cannot have');
            return 'xn--' + encode(l);
        }).join('.');
    } catch {
        return null;
    }
}

// Where the parts of the URL begin that the native made last (`url::Places`).
const places = new Uint32Array(7);
// The last input of the constructor, while `places` is still of it, and what came of it: a server is asked for the same URL
// again and again.
let lastInput, lastHref;
// The last query that was taken apart, with its pairs.
let lastQuery, lastPairs;
let setQuery;
const kProtocol = 0, kUsername = 1, kPassword = 2, kHost = 3, kHostname = 4, kPort = 5, kPathname = 6, kSearch = 7, kHash = 8;

class URL {
    #href;
    #protocolEnd; #userEnd; #host; #hostEnd; #path; #query; #fragment;
    #params = null;
    static { setQuery = (url, text) => url.#setQuery(text); }
    constructor(input, base = undefined) {
        if (arguments.length < 1) throw missing();
        input = String(input);
        if (base === undefined) {
            if (input !== lastInput) {
                lastInput = undefined;
                const href = native.text.parseUrl(input, undefined, domainToASCII, places);
                if (href === null) throw failure(input);
                lastInput = input;
                lastHref = href;
            }
            this.#take(lastHref);
            return;
        }
        base = String(base);
        lastInput = undefined;
        const href = native.text.parseUrl(input, base, domainToASCII, places);
        if (href === null) throw failure(input, base);
        this.#take(href);
    }
    #take(href) {
        this.#href = href;
        this.#protocolEnd = places[0];
        this.#userEnd = places[1];
        this.#host = places[2];
        this.#hostEnd = places[3];
        this.#path = places[4];
        this.#query = places[5];
        this.#fragment = places[6];
    }
    #set(part, value) {
        value = String(value);
        lastInput = undefined;
        this.#take(native.text.setUrl(this.#href, part, value, domainToASCII, places));
    }
    /// The query as URLSearchParams writes it: there is nothing in it to escape.
    #setQuery(text) {
        if (this.#host === this.#protocolEnd) return this.#set(kSearch, text);
        const query = text === '' ? '' : '?' + text;
        this.#href = this.#href.slice(0, this.#query) + query + this.#href.slice(this.#fragment);
        this.#fragment = this.#query + query.length;
    }
    /// The query, without its "?".
    #queryText() { return this.#href.slice(this.#query + 1, this.#fragment); }
    get href() { return this.#href; }
    set href(value) {
        value = String(value);
        lastInput = undefined;
        const href = native.text.parseUrl(value, undefined, domainToASCII, places);
        if (href === null) throw failure(value);
        this.#take(href);
        if (this.#params !== null) setList(this.#params, this.#queryText());
    }
    get origin() {
        const protocol = this.protocol;
        switch (protocol) {
        case 'http:': case 'https:': case 'ws:': case 'wss:': case 'ftp:': return protocol + '//' + this.host;
        case 'blob:':
            try { return new URL(this.pathname).origin; } catch {}
        }
        return 'null';
    }
    get protocol() { return this.#href.slice(0, this.#protocolEnd); }
    set protocol(value) { this.#set(kProtocol, value); }
    get username() { return this.#host === this.#protocolEnd ? '' : this.#href.slice(this.#protocolEnd + 2, this.#userEnd); }
    set username(value) { this.#set(kUsername, value); }
    get password() { return this.#host - this.#userEnd > 1 ? this.#href.slice(this.#userEnd + 1, this.#host - 1) : ''; }
    set password(value) { this.#set(kPassword, value); }
    get host() { return this.#host === this.#protocolEnd ? '' : this.#href.slice(this.#host, this.#path); }
    set host(value) { this.#set(kHost, value); }
    get hostname() { return this.#href.slice(this.#host, this.#hostEnd); }
    set hostname(value) { this.#set(kHostname, value); }
    get port() { return this.#host === this.#protocolEnd ? '' : this.#href.slice(this.#hostEnd + 1, this.#path); }
    set port(value) { this.#set(kPort, value); }
    get pathname() { return this.#href.slice(this.#path, this.#query); }
    set pathname(value) { this.#set(kPathname, value); }
    get hash() { return this.#href.length - this.#fragment > 1 ? this.#href.slice(this.#fragment) : ''; }
    set hash(value) { this.#set(kHash, value); }
    get search() { return this.#fragment - this.#query > 1 ? this.#href.slice(this.#query, this.#fragment) : ''; }
    set search(value) {
        this.#set(kSearch, value);
        if (this.#params !== null) setList(this.#params, this.#queryText());
    }
    get searchParams() {
        if (this.#params === null) {
            const query = this.#queryText();
            if (query !== lastQuery) {
                lastPairs = native.text.formPairs(query);
                lastQuery = query;
            }
            this.#params = new URLSearchParams();
            setPairs(this.#params, lastPairs.slice());
            setUrl(this.#params, this);
        }
        return this.#params;
    }
    toJSON() { return this.#href; }
    toString() { return this.#href; }
    [Symbol.for('nodejs.util.inspect.custom')](depth, options, inspect) {
        const obj = { href: this.href, origin: this.origin, protocol: this.protocol, username: this.username, password: this.password,
            host: this.host, hostname: this.hostname, port: this.port, pathname: this.pathname, search: this.search,
            searchParams: this.searchParams, hash: this.hash };
        return `${this.constructor.name} ${inspect(obj, options).replace(/^\{/, '{')}`;
    }
}

URL.parse = function parse(input, base) {
    if (arguments.length < 1) throw missing();
    try { return new URL(input, base); } catch { return null; }
};
URL.canParse = function canParse(input, base) {
    if (arguments.length < 1) throw missing();
    input = String(input);
    if (base !== undefined) base = String(base);
    lastInput = undefined;
    return native.text.parseUrl(input, base, domainToASCII, places) !== null;
};
URL.createObjectURL = function createObjectURL(blob) { return require('web/blob_urls').createObjectURL(blob); };
URL.revokeObjectURL = function revokeObjectURL(url) { require('web/blob_urls').revokeObjectURL(url); };

// ---- URLSearchParams ----
let listOf, setList, setPairs, setUrl;

class URLSearchParams {
    #list;  // name, value, name, value, ...
    #url = null;
    static {
        listOf = (params) => params.#list;
        setList = (params, query) => { params.#list = native.text.formPairs(query); };
        setPairs = (params, list) => { params.#list = list; };
        setUrl = (params, url) => { params.#url = url; };
    }
    constructor(init = '') {
        if (typeof init === 'string') {
            this.#list = native.text.formPairs(init.charCodeAt(0) === 0x3f ? init.slice(1) : init);
        } else if (init === null || typeof init !== 'object') {
            this.#list = native.text.formPairs(String(init));
        } else if (#list in init) {
            this.#list = init.#list.slice();
        } else {
            const list = this.#list = [];
            if (typeof init[Symbol.iterator] === 'function') {
                for (const pair of init) {
                    const p = Array.from(pair);
                    if (p.length !== 2) throw new TypeError('Each query pair must be an iterable [name, value] tuple');
                    list.push(String(p[0]), String(p[1]));
                }
            } else {
                for (const k of Object.keys(init)) list.push(k, String(init[k]));
            }
        }
    }
    #commit() { if (this.#url !== null) setQuery(this.#url, this.toString()); }
    /// The place of the first `name` (with `value` unless that is undefined) from `i` on; -1: none.
    #find(name, value, i) {
        const list = this.#list;
        for (; i < list.length; i += 2) if (list[i] === name && (value === undefined || list[i + 1] === value)) return i;
        return -1;
    }
    get size() { return this.#list.length / 2; }
    // Bun's two: the count again, and the pairs as an object (a name given twice has an array).
    get length() { return this.#list.length / 2; }
    toJSON() {
        const out = {}, list = this.#list;
        for (let i = 0; i < list.length; i += 2) {
            const k = list[i], v = list[i + 1];
            out[k] = Object.hasOwn(out, k) ? [].concat(out[k], v) : v;
        }
        return out;
    }
    append(name, value) {
        if (arguments.length < 2) throw missing();
        this.#list.push(String(name), String(value));
        this.#commit();
    }
    delete(name, value) {
        if (arguments.length < 1) throw missing();
        name = String(name);
        if (value !== undefined) value = String(value);
        for (let i = 0; (i = this.#find(name, value, i)) >= 0;) this.#list.splice(i, 2);
        this.#commit();
    }
    get(name) {
        if (arguments.length < 1) throw missing();
        const i = this.#find(String(name), undefined, 0);
        return i < 0 ? null : this.#list[i + 1];
    }
    getAll(name) {
        if (arguments.length < 1) throw missing();
        name = String(name);
        const out = [];
        for (let i = 0; (i = this.#find(name, undefined, i)) >= 0; i += 2) out.push(this.#list[i + 1]);
        return out;
    }
    has(name, value) {
        if (arguments.length < 1) throw missing();
        return this.#find(String(name), value === undefined ? undefined : String(value), 0) >= 0;
    }
    set(name, value) {
        if (arguments.length < 2) throw missing();
        name = String(name); value = String(value);
        let i = this.#find(name, undefined, 0);
        if (i < 0) this.#list.push(name, value);
        else {
            this.#list[i + 1] = value;
            for (i += 2; (i = this.#find(name, undefined, i)) >= 0;) this.#list.splice(i, 2);
        }
        this.#commit();
    }
    sort() {
        const pairs = [...this.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        this.#list = pairs.flat();
        this.#commit();
    }
    forEach(cb, thisArg) {
        if (typeof cb !== 'function') throw codeError('Cannot call callback on a non-function', 'ERR_INVALID_ARG_TYPE');
        for (let i = 0; i < this.#list.length; i += 2) cb.call(thisArg, this.#list[i + 1], this.#list[i], this);
    }
    keys() { return new FormIterator(this, 'keys'); }
    values() { return new FormIterator(this, 'values'); }
    entries() { return new FormIterator(this, 'entries'); }
    toString() { return native.text.formText(this.#list); }
    [Symbol.for('nodejs.util.inspect.custom')](depth, options, inspect) {
        if (this.#list.length === 0) return 'URLSearchParams {}';
        return `URLSearchParams { ${[...this].map(([k, v]) => `${inspect(k)} => ${inspect(v)}`).join(', ')} }`;
    }
}
// As interfaces of the web are: their members can be listed, and have a tag.
for (const Type of [URL, URLSearchParams]) {
    for (const name of Object.getOwnPropertyNames(Type.prototype)) if (name !== 'constructor') Object.defineProperty(Type.prototype, name, { enumerable: true });
    Object.defineProperty(Type.prototype, Symbol.toStringTag, { value: Type.name, configurable: true });
}
Object.defineProperty(URLSearchParams.prototype, Symbol.iterator, { value: URLSearchParams.prototype.entries, writable: true, enumerable: false, configurable: true });

/// The pairs, names or values of a URLSearchParams as they are when each is asked for.
class FormIterator {
    #params;
    #kind;
    #at = 0;
    constructor(params, kind) {
        listOf(params);  // (throws for any other object)
        this.#params = params;
        this.#kind = kind;
    }
    next() {
        const list = listOf(this.#params), i = this.#at;
        if (i >= list.length) return { value: undefined, done: true };
        this.#at = i + 2;
        const kind = this.#kind;
        return { value: kind === 'entries' ? [list[i], list[i + 1]] : kind === 'keys' ? list[i] : list[i + 1], done: false };
    }
}
delete FormIterator.prototype.constructor;
Object.setPrototypeOf(FormIterator.prototype, Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())));
Object.defineProperty(FormIterator.prototype, Symbol.toStringTag, { value: 'URLSearchParams Iterator', configurable: true });

function codeError(message, code) {
    const e = new TypeError(message);
    e.code = code;
    return e;
}
const missing = () => codeError('Not enough arguments', 'ERR_MISSING_ARGS');

module.exports = { URL, URLSearchParams, domainToASCII };
