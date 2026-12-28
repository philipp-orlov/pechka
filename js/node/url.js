// node:url: the WHATWG classes, file URL helpers, and the legacy parse, format and resolve.
'use strict';

const { URL, URLSearchParams } = require('web/url');
const path = require('node/path');
const { makeError } = require('internal/errors');

/// A file URL whose path is the path as it stands: nothing to decode, no `.` or `..` part.
const kPlainFile = /^file:\/\/(?!.*\/\.)\/[\w\-.\/~@+,=!$&'()*:;]*$/;
function fileURLToPath(url) {
    if (typeof url === 'string') {
        if (process.platform !== 'win32' && kPlainFile.test(url)) return url.slice(7);
        url = new URL(url);
    }
    else if (!(url instanceof URL)) throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('path', 'string or an instance of URL', url);
    if (url.protocol !== 'file:') {
        const e = new TypeError('The URL must be of scheme file');
        e.code = 'ERR_INVALID_URL_SCHEME';
        throw e;
    }
    if (process.platform === 'win32') {
        // C:\x for file:///C:/x, and \\host\x for file://host/x, as Node has them on Windows.
        let p = url.pathname;
        if (/%2f|%5c/i.test(p)) {
            const e = new TypeError('File URL path must not include encoded \\ or / characters');
            e.code = 'ERR_INVALID_FILE_URL_PATH';
            throw e;
        }
        // (The files in a compiled executable are under /$bunfs/root/ on every platform.)
        if (url.hostname === '' && p.startsWith('/$bunfs/')) return decodeURIComponent(p);
        p = decodeURIComponent(p.replace(/\//g, '\\'));
        if (url.hostname !== '') return `\\\\${url.hostname}${p}`;
        const letter = p.charCodeAt(1) | 0x20;
        if (!(letter >= 97 && letter <= 122) || p[2] !== ':') {
            const e = new TypeError('File URL path must be absolute');
            e.code = 'ERR_INVALID_FILE_URL_PATH';
            throw e;
        }
        return p.slice(1);
    }
    if (url.hostname !== '') {
        const e = new TypeError(`File URL host must be "localhost" or empty on ${process.platform}`);
        e.code = 'ERR_INVALID_FILE_URL_HOST';
        throw e;
    }
    const p = url.pathname;
    if (/%2f/i.test(p)) {
        const e = new TypeError('File URL path must not include encoded / characters');
        e.code = 'ERR_INVALID_FILE_URL_PATH';
        throw e;
    }
    return decodeURIComponent(p);
}
function pathToFileURL(filepath) {
    if (process.platform === 'win32') {
        const u = new URL('file://');
        if (filepath.startsWith('\\\\') && !filepath.startsWith('\\\\?\\') && !filepath.startsWith('\\\\.\\')) {
            // \\host\share\x: the host, and the rest as the path.
            const at = filepath.indexOf('\\', 2);
            u.hostname = at < 0 ? filepath.slice(2) : filepath.slice(2, at);
            u.pathname = at < 0 ? '/' : filepath.slice(at).replace(/\\/g, '/').replace(/%/g, '%25');
            return u;
        }
        let resolved = path.resolve(filepath);
        if ((filepath.endsWith('\\') || filepath.endsWith('/')) && !resolved.endsWith('\\')) resolved += '\\';
        u.pathname = resolved.replace(/\\/g, '/').replace(/%/g, '%25').replace(/\n/g, '%0A').replace(/\r/g, '%0D').replace(/\t/g, '%09');
        return u;
    }
    let resolved = path.resolve(filepath);
    if (filepath.endsWith('/') && !resolved.endsWith('/')) resolved += '/';
    return new URL('file://' + resolved.replace(/[%\\\n\r\t?#|~[\]]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')));
}
function urlToHttpOptions(url) {
    const o = {
        protocol: url.protocol, hostname: url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname,
        hash: url.hash, search: url.search, pathname: url.pathname, path: `${url.pathname || ''}${url.search || ''}`, href: url.href,
    };
    if (url.port !== '') o.port = Number(url.port);
    if (url.username || url.password) o.auth = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
    return o;
}

// ---- legacy ----
function Url() {
    this.protocol = null; this.slashes = null; this.auth = null; this.host = null; this.port = null; this.hostname = null;
    this.hash = null; this.search = null; this.query = null; this.pathname = null; this.path = null; this.href = null;
}
const slashedProtocols = new Set(['http:', 'https:', 'ftp:', 'gopher:', 'file:', 'ws:', 'wss:']);
function urlParse(url, parseQueryString, slashesDenoteHost) {
    if (url instanceof Url) return url;
    const u = new Url();
    let rest = String(url).trim();
    const hashAt = rest.indexOf('#');
    if (hashAt >= 0) { u.hash = rest.slice(hashAt); rest = rest.slice(0, hashAt); }
    const qAt = rest.indexOf('?');
    if (qAt >= 0) {
        u.search = rest.slice(qAt);
        u.query = rest.slice(qAt + 1);
        rest = rest.slice(0, qAt);
    } else if (parseQueryString) {
        u.search = '';
        u.query = {};
    }
    if (parseQueryString && typeof u.query === 'string') u.query = require('node/querystring').parse(u.query);
    const proto = /^([a-z0-9.+-]+:)/i.exec(rest);
    if (proto) {
        u.protocol = proto[1].toLowerCase();
        rest = rest.slice(proto[1].length);
    }
    if (slashesDenoteHost || proto || /^\/\/[^@/]+@[^@/]+/.test(rest)) {
        const slashes = rest.startsWith('//');
        if (slashes && !(u.protocol === 'javascript:')) {
            rest = rest.slice(2);
            u.slashes = true;
        }
    }
    if (u.slashes || (u.protocol && !slashedProtocols.has(u.protocol) && false)) {
        let end = rest.search(/[/\\]/);
        if (end < 0) end = rest.length;
        let hostPart = rest.slice(0, end);
        rest = rest.slice(end);
        const at = hostPart.lastIndexOf('@');
        if (at >= 0) {
            u.auth = decodeURIComponent(hostPart.slice(0, at));
            hostPart = hostPart.slice(at + 1);
        }
        const portMatch = /:([0-9]*)$/.exec(hostPart);
        if (portMatch) {
            if (portMatch[1]) u.port = portMatch[1];
            hostPart = hostPart.slice(0, -portMatch[0].length);
        }
        u.hostname = hostPart.startsWith('[') ? hostPart.slice(1, -1).toLowerCase() : hostPart.toLowerCase();
        u.host = u.port ? `${hostPart.toLowerCase()}:${u.port}` : hostPart.toLowerCase();
        if (slashedProtocols.has(u.protocol) && rest === '') rest = '/';
    }
    u.pathname = rest === '' ? (u.slashes ? '/' : null) : rest;
    if (u.search === null && u.pathname === null) u.path = null;
    else u.path = (u.pathname || '') + (u.search || '');
    u.href = urlFormat(u);
    return u;
}
/// The host that a URL has for `domain`; '' when it is none.
function domainToASCII(domain) {
    if (arguments.length === 0) throw makeError(TypeError, 'ERR_MISSING_ARGS', 'The "domain" argument must be specified');
    domain = `${domain}`;
    const [host] = /^[^/\\?#]*/.exec(domain);
    if (host === '' || /^\[.*\].|@|^[^[]*:/.test(host)) return '';
    const url = URL.parse(`http://${domain}/`);
    return url === null ? '' : url.hostname;
}
function domainToUnicode(domain) {
    if (arguments.length === 0) domainToASCII();
    return require('node/punycode').toUnicode(domainToASCII(domain));
}

function urlFormat(obj, options) {
    if (typeof obj === 'string') obj = urlParse(obj);
    if (obj instanceof URL) {
        let href = obj.href;
        if (!options) return href;
        // The parts that are not wanted are cut out of the text.
        const wanted = (name) => options[name] === undefined || options[name] === null || Boolean(options[name]);
        const hash = href.indexOf('#'), rest = hash === -1 ? href : href.slice(0, hash), query = rest.indexOf('?');
        const head = query === -1 ? rest : rest.slice(0, query);
        href = head + (query !== -1 && wanted('search') ? rest.slice(query) : '') + (hash !== -1 && wanted('fragment') ? href.slice(hash) : '');
        if (obj.host === '') return href;
        const start = obj.protocol.length + 2, path = href.indexOf('/', start), at = href.lastIndexOf('@', path === -1 ? undefined : path);
        const auth = at > start ? href.slice(start, at + 1) : '';
        const host = options.unicode ? domainToUnicode(obj.hostname) + (obj.port && ':' + obj.port) : obj.host;
        return href.slice(0, start) + (wanted('auth') ? auth : '') + host + href.slice(start + auth.length + obj.host.length);
    }
    let auth = obj.auth || '';
    if (auth) auth = encodeURIComponent(auth).replace(/%3A/i, ':') + '@';
    let protocol = obj.protocol || '';
    let pathname = obj.pathname || '';
    let hash = obj.hash || '';
    let host = '';
    let query = '';
    if (obj.host) host = auth + obj.host;
    else if (obj.hostname) {
        host = auth + (obj.hostname.includes(':') ? '[' + obj.hostname + ']' : obj.hostname);
        if (obj.port) host += ':' + obj.port;
    }
    if (obj.query && typeof obj.query === 'object') query = require('node/querystring').stringify(obj.query);
    let search = obj.search || (query && '?' + query) || '';
    if (protocol && !protocol.endsWith(':')) protocol += ':';
    if (obj.slashes || ((!protocol || slashedProtocols.has(protocol)) && host !== '')) {
        host = '//' + host;
        if (pathname && pathname[0] !== '/') pathname = '/' + pathname;
    }
    if (hash && hash[0] !== '#') hash = '#' + hash;
    if (search && search[0] !== '?') search = '?' + search;
    pathname = pathname.replace(/[?#]/g, encodeURIComponent);
    search = search.replace('#', '%23');
    return protocol + host + pathname + search + hash;
}
function urlResolve(source, relative) {
    return new URL(relative, new URL(source, 'resolve://')).href.replace(/^resolve:\/\/\/?/, source.startsWith('/') ? '/' : '');
}

Url.prototype.parse = function (url, parseQueryString, slashesDenoteHost) {
    return Object.assign(this, urlParse(url, parseQueryString, slashesDenoteHost));
};
Url.prototype.resolveObject = function (rel) { return urlParse(urlResolve(this.href, rel)); };
Url.prototype.parseHost = function () {
    const m = /:(\d*)$/.exec(this.host || '');
    if (m) { this.port = m[1] || null; this.host = this.host.slice(0, -m[0].length); }
    if (this.host) this.hostname = this.host;
};
Url.prototype.format = function () { return urlFormat(this); };
Url.prototype.resolve = function (rel) { return urlResolve(this.href, rel); };

module.exports = {
    fileURLToPathBuffer: (url, options) => Buffer.from(fileURLToPath(url, options)),
    URL, URLSearchParams, fileURLToPath, pathToFileURL, urlToHttpOptions, domainToASCII, domainToUnicode,
    parse: urlParse, format: urlFormat, resolve: urlResolve, resolveObject: (s, r) => urlParse(urlResolve(s, r)), Url,
    get URLPattern() { return require('web/urlpattern').URLPattern; },
};
