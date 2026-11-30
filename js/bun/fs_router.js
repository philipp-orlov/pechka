// Bun.FileSystemRouter as Bun 1.4 makes it: Next.js style pages, static routes first, then dynamic, catch-all and
// optional catch-all routes. The pattern parser keeps the offsets of Bun's parser, so odd file names match the same.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const kDefaultExtensions = ['tsx', 'jsx', 'ts', 'mjs', 'cjs', 'js'];
const kStatic = 0, kDynamic = 1, kCatchAll = 2, kOptionalCatchAll = 3;
const kCatchAllAtEnd = 'Catch-all route must be at the end of the path';
const kBadCatchAll = 'Invalid catch-all route, e.g. should be [...param]';
const kBadOptional = 'Invalid optional catch-all route, e.g. should be [[...param]]';
const kBadDynamic = 'Invalid dynamic route';
const kNoName = 'Route is missing a parameter name, e.g. [param]';
const kNoBracket = 'Route is missing a closing bracket]';

function argError(message) {
    const e = new TypeError(message);
    e.code = 'ERR_INVALID_ARG_TYPE';
    return e;
}

function thisError(name, self) {
    const got = self !== null && typeof self === 'object' ? ', but received an instance of ' + (self.constructor ? self.constructor.name : 'Object') : '';
    const e = new TypeError('Expected this to be instanceof ' + name + got);
    e.code = 'ERR_INVALID_THIS';
    return e;
}

/// The error for an invalid route. It has the 'level' and 'position' of Bun's BuildMessage.
class BuildMessage extends Error {
    constructor(message, file) {
        super(message);
        const position = { lineText: '', file, namespace: 'file', line: -1, column: -1, length: 0, offset: 0 };
        Object.defineProperty(this, 'level', { value: 'error', configurable: true });
        Object.defineProperty(this, 'position', { value: position, configurable: true });
    }
}
Object.defineProperty(BuildMessage.prototype, 'name', { value: 'BuildMessage', writable: true, configurable: true });
Object.defineProperty(BuildMessage.prototype, Symbol.toStringTag, { value: 'BuildMessage', configurable: true });

/// One pattern of a route name, read at 'offset'. 'len' is the offset of the next pattern. Returns a string for an
/// invalid name. The offsets are Bun's: a last segment of one character counts as the end of the name.
function parsePattern(s, offset) {
    const n = s.length;
    if (n <= offset) return { tag: kStatic, str: '', name: '', len: n };
    while (s.charCodeAt(offset) === 47) offset++;
    const end = n - 1;
    // Bun reads a last segment of one character as empty text and does not move on.
    if (offset === end) return { tag: kStatic, str: '', name: '', len: offset };
    let i = offset;
    for (; i <= end; i++) {
        const c = s.charCodeAt(i);
        if (c === 47) return { tag: kStatic, str: s.slice(offset, i), name: '', len: Math.min(i + 1, end) };
        if (c !== 91) continue;
        if (i > offset) return { tag: kStatic, str: s.slice(offset, i), name: '', len: i };
        let tag = kDynamic;
        i++;
        let start = i;
        if (i >= end) return kBadDynamic;
        const d = s.charCodeAt(i);
        if (d === 47 || d === 93) return kNoName;
        if (d === 91) {
            tag = kOptionalCatchAll;
            if (end < i + 4) return kBadOptional;
            i++;
            if (!s.startsWith('...', i)) return kBadOptional;
            i += 3;
            start = i;
        } else if (d === 46) {
            tag = kCatchAll;
            i++;
            if (end < i + 2) return kBadCatchAll;
            if (!s.startsWith('..', i)) return kBadCatchAll;
            i += 2;
            start = i;
        }
        i++;
        while (i <= end && s.charCodeAt(i) !== 93) {
            if (s.charCodeAt(i) === 47) return kBadDynamic;
            i++;
        }
        if (i > end) return kNoBracket;
        const stop = i;
        i++;
        if (tag === kOptionalCatchAll) {
            if (s.charCodeAt(i) !== 93) return kNoBracket;
            i++;
        }
        if (tag > kDynamic && i <= end) return kCatchAllAtEnd;
        return { tag, str: '', name: s.slice(start, stop), at: start, len: Math.min(i + 1, end) };
    }
    return { tag: kStatic, str: s.slice(offset, i), name: '', len: i };
}

/// The kind and the parameter count of a route name, or the message for an invalid name.
function validate(name) {
    const end = name.length - 1;
    let kind = kStatic, count = 0, offset = 0;
    while (offset < end) {
        const p = parsePattern(name, offset);
        if (typeof p === 'string') return p;
        offset = p.len;
        if (p.tag > kind) kind = p.tag;
        if (p.tag > kStatic) count++;
    }
    return { kind, count };
}

/// The patterns of a dynamic route in match order. Static text is lowercase, parameter names keep their case.
function compile(name, matchName) {
    const out = [];
    let offset = 0;
    while (offset < name.length) {
        const p = parsePattern(matchName, offset);
        if (typeof p === 'string') break;
        if (p.tag !== kStatic) p.name = name.slice(p.at, p.at + p.name.length);
        p.end = p.len >= name.length - 1;
        p.stuck = p.len <= offset;
        out.push(p);
        if (p.stuck) break;
        offset = p.len;
    }
    return out;
}

/// Matches 'p' (no leading slash) with a compiled route. Pushes name, value pairs to 'params'.
function matchPatterns(p, pats, params) {
    const n = p.length;
    let pos = 0;
    for (let k = 0; k < pats.length; k++) {
        const pat = pats[k];
        if (pat.tag === kStatic) {
            const slash = p.indexOf('/', pos);
            const stop = slash < 0 ? n : slash;
            if (stop - pos !== pat.str.length || !p.startsWith(pat.str, pos)) return false;
            if (pat.stuck) return pos === n;
            pos = stop < n ? stop + 1 : n;
            if (pos === n && pat.end) return true;
        } else if (pat.tag === kDynamic) {
            const slash = p.indexOf('/', pos);
            if (slash >= 0) {
                if (pat.end) return false;
                params.push(pat.name, p.slice(pos, slash));
                pos = slash + 1;
            } else if (pat.end) {
                params.push(pat.name, p.slice(pos));
                return true;
            } else {
                // Bun lets a last parameter stay empty only before an optional catch-all.
                const next = pats[k + 1];
                if (next === undefined || next.tag !== kOptionalCatchAll) return false;
                params.push(pat.name, p.slice(pos));
                return true;
            }
        } else if (pat.tag === kCatchAll) {
            if (pos >= n) return false;
            params.push(pat.name, p.slice(pos));
            return true;
        } else {
            if (pos < n) params.push(pat.name, p.slice(pos));
            return true;
        }
    }
    return false;
}

// Bun sorts '[' and ']' after all other characters and '/' last, so the deepest routes come first.
function sortKey(c) { return c === 91 ? 252 : c === 93 ? 253 : c === 47 ? 254 : c; }

function nameBefore(a, b) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
        const x = sortKey(a.charCodeAt(i)), y = sortKey(b.charCodeAt(i));
        if (x !== y) return x < y;
    }
    return a.length < b.length;
}

function routeBefore(a, b) {
    if (a.tag !== b.tag) return a.tag < b.tag;
    if (a.tag >= kCatchAll && a.count !== b.count) return a.count > b.count;
    return nameBefore(a.matchName, b.matchName);
}

function kindOf(name) {
    if (name.includes('[[...')) return 'optional-catch-all';
    if (name.includes('[...')) return 'catch-all';
    return name.includes('[') ? 'dynamic' : 'exact';
}

/// Reads the pages directory. Returns the sorted routes and the lookup tables. 'errors' gets the invalid routes.
function load(base, extensions, errors) {
    const all = [];
    const statics = new Map();
    const dynamicNames = new Set();
    let index = null;
    const walk = (dir, rel) => {
        // Bun keeps one entry for names that differ only in case.
        const entries = new Map();
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) entries.set(entry.name.toLowerCase(), entry);
        for (const entry of entries.values()) {
            const base_ = entry.name;
            if (base_.charCodeAt(0) === 46) continue;
            const abs = dir + '/' + base_;
            let isDir = entry.isDirectory();
            if (entry.isSymbolicLink()) {
                try { isDir = fs.statSync(abs).isDirectory(); } catch { continue; }
            }
            if (isDir) {
                if (base_ !== 'node_modules') walk(abs, rel + '/' + base_);
                continue;
            }
            const dot = base_.lastIndexOf('.');
            if (dot < 0 || !extensions.includes(base_.slice(dot + 1))) continue;
            let name = rel + '/' + base_.slice(0, dot);
            if (name.endsWith('/index')) name = name.slice(0, -6);
            const route = { name: '/', matchName: '/', filePath: abs, rel: abs.slice(base.length + 1), tag: kStatic, count: 0, kind: 'exact', pats: null, src: null };
            if (name.length === 0) {
                index = route;
                all.push(route);
                continue;
            }
            const inner = name.slice(1);
            // eslint-disable-next-line no-control-regex
            if (/[^\x00-\x7f]/.test(inner)) { errors.push(new BuildMessage('Route name must be plaintext', inner)); continue; }
            const v = validate(inner);
            if (typeof v === 'string') { errors.push(new BuildMessage(v, inner)); continue; }
            route.name = name;
            route.matchName = inner.toLowerCase();
            route.tag = v.kind;
            route.count = v.count;
            route.kind = kindOf(name);
            if (v.count === 0) {
                const old = statics.get(route.matchName);
                if (old !== undefined) { errors.push(new BuildMessage('Route "' + name + '" is already defined by ' + old.filePath, abs)); continue; }
                statics.set(route.matchName, route);
            } else {
                if (dynamicNames.has(name)) {
                    errors.push(new BuildMessage('Route "' + name + '" is already defined by ' + all.find((r) => r.name === name).filePath, abs));
                    continue;
                }
                dynamicNames.add(name);
                route.pats = compile(inner, route.matchName);
            }
            all.push(route);
        }
    };
    walk(base, '');
    all.sort((a, b) => (routeBefore(a, b) ? -1 : routeBefore(b, a) ? 1 : 0));
    // A path can name a static route in lowercase or in the case of the file.
    for (const r of all) if (r.tag === kStatic && r !== index && r.matchName !== r.name.slice(1)) statics.set(r.name.slice(1), r);
    // A route that starts with plain text can only match a path with that first segment, so match() tries few routes.
    const dynamic = all.filter((r) => r.tag !== kStatic);
    const byFirst = new Map();
    for (const r of dynamic) if (r.pats[0].tag === kStatic) byFirst.set(r.pats[0].str, []);
    const wild = [];
    for (const r of dynamic) {
        if (r.pats[0].tag === kStatic) { byFirst.get(r.pats[0].str).push(r); continue; }
        wild.push(r);
        for (const list of byFirst.values()) list.push(r);
    }
    return { all, statics, index, byFirst, wild };
}

/// Decodes %XX as Bun does for a request path. Bun skips the %PUBLIC_URL% of create-react-app.
function decodePath(s) {
    const input = Buffer.from(s);
    const out = Buffer.allocUnsafe(input.length);
    const hex = (c) => (c >= 48 && c <= 57 ? c - 48 : (c | 32) >= 97 && (c | 32) <= 102 ? (c | 32) - 87 : -1);
    let n = 0;
    for (let i = 0; i < input.length;) {
        const c = input[i];
        if (c !== 37) { out[n++] = c; i++; continue; }
        const hi = i + 3 <= input.length ? hex(input[i + 1]) : -1;
        const lo = hi < 0 ? -1 : hex(input[i + 2]);
        if (lo < 0) {
            if (i + 11 < input.length && input.toString('latin1', i + 1, i + 12) === 'PUBLIC_URL%') { i += 12; continue; }
            throw new Error('DecodingError parsing path: ' + s);
        }
        out[n++] = hi << 4 | lo;
        i += 3;
    }
    return out.toString('utf8', 0, n);
}

function decodeQuery(s) {
    if (!s.includes('%')) return s;
    try { return decodePath(s); } catch { return null; }
}

function setValue(o, name, value) {
    if (name === '__proto__') Object.defineProperty(o, name, { value, writable: true, enumerable: true, configurable: true });
    else o[name] = value;
}

function addValue(o, name, value) {
    if (!Object.hasOwn(o, name)) setValue(o, name, value);
    else if (Array.isArray(o[name])) o[name].push(value);
    else setValue(o, name, [o[name], value]);
}

function paramsObject(params) {
    const o = {};
    for (let i = 0; i < params.length; i += 2) addValue(o, params[i], params[i + 1]);
    return o;
}

/// The route parameters, then the query string. A route parameter hides a query value of the same name.
function queryObject(params, s) {
    const o = paramsObject(params);
    const n = s.length;
    next: for (let pos = 1; pos < n;) {
        let stop = s.indexOf('&', pos);
        if (stop < 0) stop = n;
        let eq = s.indexOf('=', pos);
        if (eq < 0 || eq > stop) eq = stop;
        const name = decodeQuery(s.slice(pos, eq));
        const value = eq < stop ? decodeQuery(s.slice(eq + 1, stop)) : '';
        pos = stop + 1;
        if (name === null || name === '' || value === null) continue;
        for (let i = 0; i < params.length; i += 2) if (params[i] === name) continue next;
        addValue(o, name, value);
    }
    return o;
}

/// The path of a source file below the origin, with '.', '..' and empty segments removed.
function scriptSrc(origin, assetPrefix, rel) {
    const host = origin === null ? null : /^(?:[A-Za-z][A-Za-z0-9+.-]*:)?(?:\/\/)?([^/?#]*)/.exec(origin);
    if (host === null || host[1] === '') return rel;
    const parts = [];
    for (const part of ((assetPrefix || '') + rel).split('/')) {
        if (part === '..') parts.pop();
        else if (part !== '' && part !== '.') parts.push(part);
    }
    return host[0] + '/' + parts.join('/');
}

class MatchedRoute {
    #route; #router; #pathname; #queryString; #list; #params = null; #query = null;
    constructor(route, router, pathname, queryString, list) {
        this.#route = route;
        this.#router = router;
        this.#pathname = pathname;
        this.#queryString = queryString;
        this.#list = list;
    }
    static {
        const check = (m, name) => {
            if (!(#route in Object(m))) throw new TypeError('The MatchedRoute.' + name + ' getter can only be used on instances of MatchedRoute');
        };
        const src = (m) => {
            const route = m.#route;
            if (route.src === null) route.src = scriptSrc(m.#router.origin, m.#router.assetPrefix, route.rel);
            return route.src;
        };
        const getters = {
            get filePath() { check(this, 'filePath'); return this.#route.filePath; },
            get kind() { check(this, 'kind'); return this.#route.kind; },
            get name() { check(this, 'name'); return this.#route.name; },
            get params() { check(this, 'params'); return this.#params ??= paramsObject(this.#list); },
            get pathname() { check(this, 'pathname'); return this.#pathname; },
            get query() { check(this, 'query'); return this.#query ??= queryObject(this.#list, this.#queryString); },
            get scriptSrc() { check(this, 'scriptSrc'); return src(this); },
            get src() { check(this, 'src'); return src(this); },
        };
        const proto = this.prototype;
        delete proto.constructor;
        for (const key of Object.keys(getters)) {
            Object.defineProperty(proto, key, { get: Object.getOwnPropertyDescriptor(getters, key).get, enumerable: true, configurable: false });
        }
        Object.defineProperty(proto, Symbol.toStringTag, { value: 'MatchedRoute', configurable: true });
    }
}

const kState = new WeakMap();

function stateOf(router, getter) {
    const s = kState.get(router);
    if (s !== undefined) return s;
    if (getter === undefined) throw thisError('FileSystemRouter', router);
    throw new TypeError('The FileSystemRouter.' + getter + ' getter can only be used on instances of FileSystemRouter');
}

function FileSystemRouter(options) {
    if (new.target === undefined) {
        const e = new TypeError("FileSystemRouter constructor cannot be invoked without 'new'");
        e.code = 'ERR_ILLEGAL_CONSTRUCTOR';
        throw e;
    }
    if (options === null || (typeof options !== 'object' && typeof options !== 'function')) throw argError('Expected object');
    let { dir, style } = options;
    const { fileExtensions, assetPrefix, origin } = options;
    if (dir instanceof String) dir = String(dir);
    if (style instanceof String) style = String(style);
    if (dir === undefined) throw argError('FileSystemRouterOptions.dir is required');
    if (typeof dir !== 'string') throw argError('FileSystemRouterOptions.dir must be a string');
    if (style === undefined) throw argError('Expected \'style\' option (ex: "style": "nextjs")');
    if (style !== 'nextjs') throw argError("Only 'nextjs' style is currently implemented");
    let extensions = kDefaultExtensions;
    if (fileExtensions !== undefined) {
        if (!Array.isArray(fileExtensions)) throw argError('FileSystemRouterOptions.fileExtensions must be an array of string');
        const list = [];
        for (const ext of fileExtensions) {
            if (typeof ext !== 'string') throw argError('element of FileSystemRouterOptions.fileExtensions must be a string');
            // Bun drops the first character and does not check that it is a dot.
            if (ext.length > 0) list.push(ext.slice(1));
        }
        if (list.length > 0) extensions = list;
    }
    if (assetPrefix !== undefined && assetPrefix !== null && typeof assetPrefix !== 'string') throw argError('FileSystemRouterOptions.assetPrefix must be a string');
    if (origin !== undefined && typeof origin !== 'string') throw argError('FileSystemRouterOptions.origin must be a string');
    const shown = path.normalize(path.isAbsolute(dir) ? dir : process.cwd() + '/' + dir);
    const base = path.resolve(shown);
    let isDir = false;
    try { isDir = fs.statSync(base).isDirectory(); } catch {}
    if (!isDir) throw new Error('Unable to find directory: ' + shown);
    const errors = [];
    const state = { base, extensions, origin: origin || null, assetPrefix: assetPrefix || null, table: load(base, extensions, errors), routes: null };
    if (errors.length > 0) throw errors[0];
    kState.set(this, state);
}

/// The path and the query of an absolute URL, as Bun's URL parser gives them.
function urlPathname(url) {
    let p = url.slice(url.indexOf('://') + 3);
    const hash = p.indexOf('#');
    if (hash >= 0) p = p.slice(0, hash);
    let slash = p.indexOf('/');
    if (slash < 0) return '/';
    while (p.charCodeAt(slash + 1) === 47) slash++;
    return p.slice(slash);
}

const methods = {
    get assetPrefix() { return stateOf(this, 'assetPrefix').assetPrefix; },
    match(input) {
        const state = stateOf(this);
        let p;
        if (typeof input === 'string') p = input;
        else if (input instanceof String) p = String(input);
        else if (input instanceof Request || input instanceof Response) p = input.url;
        else throw argError('Expected string, Request or Response');
        if (p.length === 0) p = '/';
        if (p.charCodeAt(0) !== 47) {
            if (!p.startsWith('http://') && !p.startsWith('https://') && !p.startsWith('file://')) return null;
            p = urlPathname(p);
        }
        const pathname = p.includes('%') ? decodePath(p) : p;
        const mark = pathname.lastIndexOf('?');
        let rest = pathname.length === 1 ? '.' : mark < 0 ? pathname.slice(1) : pathname.slice(1, mark);
        // Bun reads "/a/index/" and "/a/" as "/a".
        const last = rest.charCodeAt(rest.length - 1);
        if (last === 47 || last === 120 || last === 46 || rest.charCodeAt(0) === 47) {
            if (last === 47) rest = rest.slice(0, -1);
            while (rest.endsWith('/index')) rest = rest.slice(0, -6);
            if (rest === 'index') rest = '';
            let stop = rest.length, start = 0;
            while (stop > 0 && rest.charCodeAt(stop - 1) === 47) stop--;
            if (stop === 1 && rest.charCodeAt(0) === 46) stop = 0;
            while (start < stop && rest.charCodeAt(start) === 47) start++;
            rest = rest.slice(start, stop);
        }
        const table = state.table;
        const queryString = mark < 0 ? '' : pathname.slice(mark);
        let route = rest.length === 0 ? table.index : table.statics.get(rest);
        if (route !== undefined && route !== null) return new MatchedRoute(route, state, pathname, queryString, []);
        if (rest.length === 0) return null;
        const params = [];
        const slash = rest.indexOf('/');
        const dynamic = table.byFirst.get(slash < 0 ? rest : rest.slice(0, slash)) || table.wild;
        for (let i = 0; i < dynamic.length; i++) {
            route = dynamic[i];
            if (matchPatterns(rest, route.pats, params)) return new MatchedRoute(route, state, pathname, queryString, params);
            params.length = 0;
        }
        return null;
    },
    get origin() { return stateOf(this, 'origin').origin; },
    reload() {
        const state = stateOf(this);
        // Bun does not report invalid routes on a reload.
        state.table = load(state.base, state.extensions, []);
        state.routes = null;
        return this;
    },
    get routes() {
        const state = stateOf(this, 'routes');
        if (state.routes === null) {
            state.routes = {};
            for (const r of state.table.all) state.routes[r.name] = r.filePath;
        }
        return state.routes;
    },
    get style() { stateOf(this, 'style'); return 'nextjs'; },
};

{
    const proto = FileSystemRouter.prototype;
    delete proto.constructor;
    for (const key of Object.keys(methods)) {
        Object.defineProperty(proto, key, { ...Object.getOwnPropertyDescriptor(methods, key), enumerable: true, configurable: false });
    }
    Object.defineProperty(proto, 'constructor', { value: FileSystemRouter, writable: true, enumerable: false, configurable: true });
    Object.defineProperty(proto, Symbol.toStringTag, { value: 'FileSystemRouter', configurable: true });
    Object.defineProperty(FileSystemRouter, 'length', { value: 0, configurable: true });
}

module.exports = { FileSystemRouter };
