// URLPattern (the WHATWG URL Pattern standard): a pattern string for each component of a URL is parsed to parts,
// which make a regular expression and the pattern's normal form. The error messages are Bun's.
'use strict';

const kComponents = ['protocol', 'username', 'password', 'hostname', 'port', 'pathname', 'search', 'hash'];
const kSpecial = { ftp: '21', file: '', http: '80', https: '443', ws: '80', wss: '443' };

// ---- the tokens of a pattern string ----
const nameStart = /^[$_\p{ID_Start}]$/u, namePart = /^[$\u{200c}\u{200d}\p{ID_Continue}]$/u;

/// The tokens of `input`: { type, index, value }. Lenient (the constructor string): what is wrong is an 'invalid-char'
/// token; strict: a TypeError.
function tokenize(input, lenient) {
    const tokens = [];
    let index = 0;
    const error = (message, next, at) => {
        if (!lenient) throw new TypeError(message);
        tokens.push({ type: 'invalid-char', index: at, value: input.slice(at, next) });
        index = next;
    };
    const add = (type, next, at, value) => {
        tokens.push({ type, index: at, value });
        index = next;
    };
    const width = (i) => (input.codePointAt(i) > 0xffff ? 2 : 1);
    while (index < input.length) {
        const at = index, c = input[index], next = index + width(index);
        if (c === '*') add('asterisk', next, at, c);
        else if (c === '+' || c === '?') add('other-modifier', next, at, c);
        else if (c === '\\') {
            if (next >= input.length) error('No character is provided after escape.', next, at);
            else add('escaped-char', next + width(next), at, input.slice(next, next + width(next)));
        } else if (c === '{') add('open', next, at, c);
        else if (c === '}') add('close', next, at, c);
        else if (c === ':') {
            let end = next;
            while (end < input.length) {
                const w = width(end);
                if (!(end === next ? nameStart : namePart).test(input.slice(end, end + w))) break;
                end += w;
            }
            if (end <= next) error(`Name position ${end} is less than name start ${next}`, next, at);
            else add('name', end, at, input.slice(next, end));
        } else if (c === '(') {
            let depth = 1, end = next, problem = null;
            while (end < input.length) {
                const code = input.charCodeAt(end);
                if (code > 0x7f) { problem = 'Current codepoint is not ascii'; break; }
                if (end === next && code === 63) { problem = 'Regex cannot start with modifier.'; break; }
                if (code === 92) {
                    if (end === input.length - 1) { problem = 'No character is provided after escape.'; break; }
                    if (input.charCodeAt(end + 1) > 0x7f) { problem = 'Current codepoint is not ascii'; break; }
                    end += 2;
                    continue;
                }
                if (code === 41) {
                    depth--;
                    if (depth === 0) { end++; break; }
                } else if (code === 40) {
                    depth++;
                    // A group inside must not capture.
                    if (end === input.length - 1 || input.charCodeAt(end + 1) !== 63) { problem = 'Required OtherModifier token is not provided in regex.'; break; }
                }
                end++;
            }
            if (problem === null && depth !== 0) problem = 'Current open token does not have a corresponding close token.';
            if (problem !== null) error(problem, next, at);
            else add('regexp', end, at, input.slice(next, end - 1));
        } else add('char', next, at, input.slice(at, next));
    }
    tokens.push({ type: 'end', index, value: '' });
    return tokens;
}

// ---- a component: parts, regular expression, normal form ----
const escapeRegexp = (s) => s.replace(/[.+*?^${}()[\]|/\\]/g, '\\$&');
const escapePattern = (s) => s.replace(/[+*?:{}()\\]/g, '\\$&');
const kModifier = { none: '', optional: '?', 'zero-or-more': '*', 'one-or-more': '+' };

/// The parts of a pattern string: { type: 'fixed-text' | 'regexp' | 'segment-wildcard' | 'full-wildcard', value,
/// modifier, name, prefix, suffix }. `encode` canonicalizes fixed text as the URL parser does for the component.
function parsePattern(input, options, encode) {
    const tokens = tokenize(input, false);
    const segment = `[^${escapeRegexp(options.delimiter)}]+?`;
    const parts = [];
    let pending = '', index = 0, nextName = 0;
    const take = (type) => (tokens[index].type === type ? tokens[index++] : null);
    const takeModifier = () => take('other-modifier') || take('asterisk');
    const takeGroup = (nameToken) => take('regexp') || (nameToken === null ? take('asterisk') : null);
    const takeText = () => {
        let text = '';
        for (let t; (t = take('char') || take('escaped-char')) !== null;) text += t.value;
        return text;
    };
    const required = (type) => {
        const t = take(type);
        if (t === null) throw new TypeError('Null token was produced when consuming a required token.');
        return t;
    };
    const flush = () => {
        if (pending === '') return;
        parts.push({ type: 'fixed-text', value: encode(pending), modifier: 'none', name: '', prefix: '', suffix: '' });
        pending = '';
    };
    const addPart = (prefix, nameToken, groupToken, suffix, modifierToken) => {
        const modifier = modifierToken === null ? 'none' : modifierToken.value === '?' ? 'optional' : modifierToken.value === '*' ? 'zero-or-more' : 'one-or-more';
        if (nameToken === null && groupToken === null && modifier === 'none') return void (pending += prefix);
        flush();
        if (nameToken === null && groupToken === null) {
            if (prefix !== '') parts.push({ type: 'fixed-text', value: encode(prefix), modifier, name: '', prefix: '', suffix: '' });
            return;
        }
        let value = groupToken === null ? segment : groupToken.type === 'asterisk' ? '.*' : groupToken.value;
        let type = 'regexp';
        if (value === segment) { type = 'segment-wildcard'; value = ''; }
        else if (value === '.*') { type = 'full-wildcard'; value = ''; }
        const name = nameToken !== null ? nameToken.value : String(nextName++);
        for (const p of parts) if (p.name === name) throw new TypeError('Duplicate name token produced when adding to parser part list.');
        parts.push({ type, value, modifier, name, prefix: encode(prefix), suffix: encode(suffix) });
    };
    while (index < tokens.length) {
        const charToken = take('char');
        let nameToken = take('name');
        let groupToken = takeGroup(nameToken);
        if (nameToken !== null || groupToken !== null) {
            let prefix = charToken === null ? '' : charToken.value;
            if (prefix !== '' && prefix !== options.prefix) { pending += prefix; prefix = ''; }
            flush();
            addPart(prefix, nameToken, groupToken, '', takeModifier());
            continue;
        }
        const fixed = charToken || take('escaped-char');
        if (fixed !== null) { pending += fixed.value; continue; }
        if (take('open') !== null) {
            const prefix = takeText();
            nameToken = take('name');
            groupToken = takeGroup(nameToken);
            const suffix = takeText();
            required('close');
            addPart(prefix, nameToken, groupToken, suffix, takeModifier());
            continue;
        }
        flush();
        required('end');
    }
    return { parts, segment };
}

function regexpOf(parts, segment) {
    let re = '^';
    const names = [];
    for (const part of parts) {
        const mod = kModifier[part.modifier];
        if (part.type === 'fixed-text') {
            re += part.modifier === 'none' ? escapeRegexp(part.value) : `(?:${escapeRegexp(part.value)})${mod}`;
            continue;
        }
        names.push(part.name);
        const value = part.type === 'segment-wildcard' ? segment : part.type === 'full-wildcard' ? '.*' : part.value;
        const prefix = escapeRegexp(part.prefix), suffix = escapeRegexp(part.suffix);
        const single = part.modifier === 'none' || part.modifier === 'optional';
        if (part.prefix === '' && part.suffix === '') re += single ? `(${value})${mod}` : `((?:${value})${mod})`;
        else if (single) re += `(?:${prefix}(${value})${suffix})${mod}`;
        else re += `(?:${prefix}((?:${value})(?:${suffix}${prefix}(?:${value}))*)${suffix})${part.modifier === 'zero-or-more' ? '?' : ''}`;
    }
    return { source: re + '$', names };
}

function patternOf(parts, options, segment) {
    let out = '';
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i], previous = i > 0 ? parts[i - 1] : null, next = i + 1 < parts.length ? parts[i + 1] : null;
        const mod = kModifier[part.modifier];
        if (part.type === 'fixed-text') {
            out += part.modifier === 'none' ? escapePattern(part.value) : `{${escapePattern(part.value)}}${mod}`;
            continue;
        }
        const custom = !/^[0-9]/.test(part.name);
        let grouped = part.suffix !== '' || (part.prefix !== '' && part.prefix !== options.prefix);
        if (!grouped && custom && part.type === 'segment-wildcard' && part.modifier === 'none' && next !== null && next.prefix === '' && next.suffix === '') {
            if (next.type === 'fixed-text') grouped = namePart.test(String.fromCodePoint(next.value.codePointAt(0)));
            else grouped = /^[0-9]/.test(next.name);
        }
        if (!grouped && part.prefix === '' && previous !== null && previous.type === 'fixed-text' && options.prefix !== '' && previous.value.endsWith(options.prefix)) grouped = true;
        if (grouped) out += '{';
        out += escapePattern(part.prefix);
        if (custom) out += ':' + part.name;
        if (part.type === 'regexp') out += `(${part.value})`;
        else if (part.type === 'segment-wildcard' && !custom) out += `(${segment})`;
        else if (part.type === 'full-wildcard') {
            if (!custom && (previous === null || previous.type === 'fixed-text' || previous.modifier !== 'none' || grouped || part.prefix !== '')) out += '*';
            else out += '(.*)';
        }
        if (part.type === 'segment-wildcard' && custom && part.suffix !== '' && namePart.test(String.fromCodePoint(part.suffix.codePointAt(0)))) out += '\\';
        out += escapePattern(part.suffix);
        if (grouped) out += '}';
        out += mod;
    }
    return out;
}

function compile(input, encode, options) {
    const { parts, segment } = parsePattern(input, options, encode);
    const { source, names } = regexpOf(parts, segment);
    let regexp;
    try { regexp = new RegExp(source, options.ignoreCase ? 'ui' : 'u'); } catch { throw new TypeError('Unable to create RegExp object regular expression from provided URLPattern string.'); }
    // What needs no regular expression: `*`, as the text of a component has no end of a line, and a text alone.
    const one = parts.length === 1 && parts[0].modifier === 'none' ? parts[0] : null;
    const any = one !== null && one.type === 'full-wildcard' && one.prefix === '' && one.suffix === '';
    const text = options.ignoreCase ? null : parts.length === 0 ? '' : one !== null && one.type === 'fixed-text' ? one.value : null;
    return { pattern: patternOf(parts, options, segment), regexp, names, hasRegExpGroups: parts.some((p) => p.type === 'regexp'), any, text };
}

// ---- the canonical form of each component's text ----
const dummy = () => new URL('https://dummy.invalid/');
function percentEncode(s, keep) {
    let out = '';
    for (const b of native.text.encodeUtf8(s)) out += keep(b) ? String.fromCharCode(b) : '%' + (b < 16 ? '0' : '') + b.toString(16).toUpperCase();
    return out;
}
/// Text that a URL has as it is in its path, its search and its hash. (With a dot a part of a path can go away.)
const kPlain = /^[\w\-/~!$&()*+,;=:@]*$/;
const encoders = {
    protocol(value) {
        if (value === '') return value;
        if (!/^[A-Za-z][A-Za-z0-9+.-]*$/.test(value)) {
            // (Bun takes a protocol with a colon inside as it is.)
            if (/^[A-Za-z][A-Za-z0-9+.:-]*$/.test(value)) return value;
            throw new TypeError('Invalid input to canonicalize a URL protocol string.');
        }
        return value.toLowerCase();
    },
    username(value) {
        if (value === '') return value;
        const u = dummy();
        u.username = value;
        return u.username;
    },
    password(value) {
        if (value === '') return value;
        const u = dummy();
        u.password = value;
        return u.password;
    },
    hostname(value) {
        if (value === '') return value;
        // The host ends where the URL parser's host state does.
        const end = value.search(/[/?#\\]/);
        if (end >= 0) value = value.slice(0, end);
        if (/[\x00-\x20%<>^|\x7f]|[\[\]@]/.test(value)) throw new TypeError('Invalid input to canonicalize a URL host string.');
        if (value === '' || value.includes(':')) return value;
        const u = dummy();
        u.hostname = value;
        if (u.hostname === 'dummy.invalid' && value.toLowerCase() !== 'dummy.invalid') throw new TypeError('Invalid input to canonicalize a URL host string.');
        return u.hostname;
    },
    ipv6(value) {
        if (!/^[0-9A-Fa-f[\]:]*$/.test(value)) throw new TypeError('Invalid input to canonicalize a URL IPv6 host string.');
        return value.toLowerCase();
    },
    port(value, protocol) {
        if (value === '') return value;
        const digits = /^[0-9]+/.exec(value);
        if (digits === null || Number(digits[0]) > 65535) throw new TypeError('Invalid input to canonicalize a URL port string.');
        const port = String(Number(digits[0]));
        return protocol !== undefined && kSpecial[protocol] === port ? '' : port;
    },
    pathname(value) {
        if (kPlain.test(value)) return value;
        const leading = value[0] === '/';
        const u = dummy();
        u.pathname = leading ? value : '/-' + value;
        return leading ? u.pathname : u.pathname.slice(2);
    },
    // (A path of a scheme that is not special: with a slash first, Bun treats it as a special scheme's.)
    opaquePathname(value) { return value[0] === '/' ? encoders.pathname(value) : percentEncode(value, (b) => b >= 0x20 && b <= 0x7e); },
    search(value) {
        if (kPlain.test(value)) return value;
        const u = dummy();
        u.search = value;
        return u.search.slice(1);
    },
    hash(value) {
        if (kPlain.test(value)) return value;
        const u = dummy();
        u.hash = value;
        return u.hash.slice(1);
    },
};

// ---- a URLPatternInit made whole ----
const has = (o, k) => o[k] !== undefined;
function isAbsolutePathname(input, pattern) {
    if (input === '') return false;
    if (input[0] === '/') return true;
    if (!pattern || input.length < 2) return false;
    return (input[0] === '\\' || input[0] === '{') && input[1] === '/';
}
/// The components of `init`, those it leaves out taken from its baseURL. `pattern`: the values are pattern strings (the
/// constructor); else they are a URL's parts to match, made canonical.
function processInit(init, pattern) {
    const out = {};
    const text = (s) => (pattern ? escapePattern(s) : s);
    let base = null;
    if (has(init, 'baseURL')) {
        try { base = new URL(String(init.baseURL)); } catch { throw new TypeError('Invalid baseURL.'); }
        const none = (...names) => names.every((n) => !has(init, n));
        if (none('protocol')) out.protocol = text(base.protocol.slice(0, -1));
        if (!pattern && none('protocol', 'hostname', 'port', 'username')) out.username = text(base.username);
        if (!pattern && none('protocol', 'hostname', 'port', 'username', 'password')) out.password = text(base.password);
        if (none('protocol', 'hostname')) out.hostname = text(base.hostname);
        if (none('protocol', 'hostname', 'port')) out.port = base.port;
        if (none('protocol', 'hostname', 'port', 'pathname')) out.pathname = text(base.pathname);
        if (none('protocol', 'hostname', 'port', 'pathname', 'search')) out.search = text(base.search.slice(1));
        if (none('protocol', 'hostname', 'port', 'pathname', 'search', 'hash')) out.hash = text(base.hash.slice(1));
    }
    if (has(init, 'protocol')) {
        const value = String(init.protocol).replace(/:$/, '');
        out.protocol = pattern ? value : encoders.protocol(value);
    }
    if (has(init, 'username')) out.username = pattern ? String(init.username) : encoders.username(String(init.username));
    if (has(init, 'password')) out.password = pattern ? String(init.password) : encoders.password(String(init.password));
    if (has(init, 'hostname')) out.hostname = pattern ? String(init.hostname) : encoders.hostname(String(init.hostname));
    const protocol = out.protocol === undefined ? '' : out.protocol;
    if (has(init, 'port')) out.port = pattern ? String(init.port) : encoders.port(String(init.port), protocol);
    if (has(init, 'pathname')) {
        let pathname = String(init.pathname);
        if (base !== null && base.pathname[0] === '/' && !isAbsolutePathname(pathname, pattern)) {
            const basePath = text(base.pathname);
            const slash = basePath.lastIndexOf('/');
            if (slash >= 0) pathname = basePath.slice(0, slash + 1) + pathname;
        }
        if (!pattern) pathname = protocol === '' || kSpecial[protocol] !== undefined ? encoders.pathname(pathname) : encoders.opaquePathname(pathname);
        out.pathname = pathname;
    }
    if (has(init, 'search')) {
        const value = String(init.search).replace(/^\?/, '');
        out.search = pattern ? value : encoders.search(value);
    }
    if (has(init, 'hash')) {
        const value = String(init.hash).replace(/^#/, '');
        out.hash = pattern ? value : encoders.hash(value);
    }
    return out;
}

// ---- the constructor string ----
const kDefault = { delimiter: '', prefix: '', ignoreCase: false };
const matchesSpecial = (component) => Object.keys(kSpecial).some((scheme) => component.regexp.test(scheme));

/// "https://example.com/books/:id" as a URLPatternInit: where each component starts is found among the tokens.
function parseConstructorString(input) {
    const tokens = tokenize(input, true);
    const result = {};
    let start = 0, index = 0, increment = 1, depth = 0, brackets = 0, special = false, state = 'init';
    const safe = (i) => tokens[i < tokens.length ? i : tokens.length - 1];
    const plain = (i, value) => {
        const t = safe(i);
        return t.value === value && (t.type === 'char' || t.type === 'escaped-char' || t.type === 'invalid-char');
    };
    const component = () => input.slice(safe(start).index, tokens[index].index);
    const change = (next, skip) => {
        if (state !== 'init' && state !== 'authority' && state !== 'done') result[state] = component();
        if (state !== 'init' && next !== 'done') {
            const before = (...states) => states.includes(state);
            if (before('protocol', 'authority', 'username', 'password') && ['port', 'pathname', 'search', 'hash'].includes(next) && result.hostname === undefined) result.hostname = '';
            if (before('protocol', 'authority', 'username', 'password', 'hostname', 'port') && (next === 'search' || next === 'hash') && result.pathname === undefined) result.pathname = special ? '/' : '';
            if (before('protocol', 'authority', 'username', 'password', 'hostname', 'port', 'pathname') && next === 'hash' && result.search === undefined) result.search = '';
        }
        state = next;
        index += skip;
        start = index;
        increment = 0;
    };
    const rewind = (next) => {
        index = start;
        increment = 0;
        if (next !== undefined) state = next;
    };
    const searchPrefix = () => {
        if (plain(index, '?')) return true;
        if (tokens[index].value !== '?') return false;
        if (index === 0) return true;
        const previous = safe(index - 1).type;
        return previous !== 'name' && previous !== 'regexp' && previous !== 'close' && previous !== 'asterisk';
    };
    while (index < tokens.length) {
        increment = 1;
        if (tokens[index].type === 'end') {
            if (state === 'init') {
                rewind();
                if (plain(index, '#')) change('hash', 1);
                else if (searchPrefix()) change('search', 1);
                else change('pathname', 0);
                index += increment;
                continue;
            }
            if (state === 'authority') {
                rewind('hostname');
                index += increment;
                continue;
            }
            change('done', 0);
            break;
        }
        if (tokens[index].type === 'open') { depth++; index += increment; continue; }
        if (depth > 0) {
            if (tokens[index].type === 'close') depth--;
            else { index += increment; continue; }
        }
        switch (state) {
            case 'init':
                if (plain(index, ':')) rewind('protocol');
                break;
            case 'protocol':
                if (plain(index, ':')) {
                    special = matchesSpecial(compile(component(), encoders.protocol, kDefault));
                    if (plain(index + 1, '/') && plain(index + 2, '/')) change('authority', 3);
                    else change(special ? 'authority' : 'pathname', 1);
                }
                break;
            case 'authority':
                if (plain(index, '@')) rewind('username');
                else if (plain(index, '/') || searchPrefix() || plain(index, '#')) rewind('hostname');
                break;
            case 'username':
                if (plain(index, ':')) change('password', 1);
                else if (plain(index, '@')) change('hostname', 1);
                break;
            case 'password':
                if (plain(index, '@')) change('hostname', 1);
                break;
            case 'hostname':
                if (plain(index, '[')) brackets++;
                else if (plain(index, ']')) brackets--;
                else if (plain(index, ':') && brackets === 0) change('port', 1);
                else if (plain(index, '/')) change('pathname', 0);
                else if (searchPrefix()) change('search', 1);
                else if (plain(index, '#')) change('hash', 1);
                break;
            case 'port':
                if (plain(index, '/')) change('pathname', 0);
                else if (searchPrefix()) change('search', 1);
                else if (plain(index, '#')) change('hash', 1);
                break;
            case 'pathname':
                if (searchPrefix()) change('search', 1);
                else if (plain(index, '#')) change('hash', 1);
                break;
            case 'search':
                if (plain(index, '#')) change('hash', 1);
                break;
        }
        index += increment;
    }
    if (result.hostname !== undefined && result.port === undefined) result.port = '';
    return result;
}

// ---- URLPattern ----
const kState = Symbol('state');

function urlOf(input, baseURL) {
    try { return baseURL === undefined ? new URL(input) : new URL(input, baseURL); } catch { return null; }
}
/// One component of a URL, without the sign that says which it is.
function valueOf(url, name) {
    switch (name) {
        case 'protocol': return url.protocol.slice(0, -1);
        case 'username': return url.username;
        case 'password': return url.password;
        case 'hostname': return url.hostname;
        case 'port': return url.port;
        case 'pathname': return url.pathname;
        case 'search': return url.search.slice(1);
        default: return url.hash.slice(1);
    }
}
/// Whether the pattern matches: `match` with no result made, and of a URL only what the pattern asks for.
function matches(pattern, input, baseURL) {
    if (input !== null && typeof input === 'object') return match(pattern, input, baseURL) !== null;
    const url = urlOf(String(input), baseURL === undefined ? undefined : String(baseURL));
    if (url === null) return false;
    const asked = pattern[kState].asked;
    for (let i = 0; i < asked.length; i++) {
        const { name, component } = asked[i], value = valueOf(url, name);
        if (component.text !== null ? value !== component.text : !component.regexp.test(value)) return false;
    }
    return true;
}
/// The URL's components to match: of a string (with a base), or of an init. Null when it is no URL.
function valuesOf(input, baseURL) {
    if (input !== null && typeof input === 'object') {
        if (baseURL !== undefined) throw new TypeError('Base URL string is provided with a URLPatternInit. If URLPatternInit is provided, please use URLPatternInit.baseURL property instead');
        let processed;
        try { processed = processInit(input, false); } catch { return null; }
        for (const name of kComponents) if (processed[name] === undefined) processed[name] = '';
        return processed;
    }
    const url = urlOf(input, baseURL);
    if (url === null) return null;
    return {
        protocol: url.protocol.slice(0, -1), username: url.username, password: url.password, hostname: url.hostname, port: url.port,
        pathname: url.pathname, search: url.search.slice(1), hash: url.hash.slice(1),
    };
}
const kInitKeys = ['baseURL', 'hash', 'hostname', 'password', 'pathname', 'port', 'protocol', 'search', 'username'];
function match(pattern, input, baseURL) {
    if (input !== null && typeof input === 'object') {
        // The init as the standard reads it: its members as strings, in the order of their names.
        const init = {};
        for (const key of kInitKeys) if (input[key] !== undefined) init[key] = String(input[key]);
        input = init;
    } else input = String(input);
    if (baseURL !== undefined) baseURL = String(baseURL);
    const values = valuesOf(input, baseURL);
    if (values === null) return null;
    const result = { inputs: baseURL === undefined ? [input] : [input, baseURL] };
    for (const name of kComponents) {
        const component = pattern[kState][name];
        if (component.any) {
            result[name] = { input: values[name], groups: { [component.names[0]]: values[name] } };
            continue;
        }
        const found = component.regexp.exec(values[name]);
        if (found === null) return null;
        const groups = {};
        for (let i = 0; i < component.names.length; i++) groups[component.names[i]] = found[i + 1];
        result[name] = { input: values[name], groups };
    }
    return result;
}

class URLPattern {
    constructor() {
        let input = arguments[0], baseURL = arguments[1], options = arguments[2];
        // new URLPattern(input, options); with three arguments the second is a base URL whatever it is.
        if (arguments.length > 2) baseURL = String(baseURL);
        else if (baseURL !== null && typeof baseURL === 'object') { options = baseURL; baseURL = undefined; }
        if (baseURL === null) baseURL = undefined;
        if (input === undefined || input === null) input = {};
        let init;
        if (typeof input === 'object') {
            if (baseURL !== undefined) throw new TypeError('Constructor with a URLPatternInit should have a null baseURL argument.');
            init = input;
        } else {
            init = parseConstructorString(String(input));
            if (baseURL === undefined && !init.protocol) throw new TypeError('Relative constructor string must have additional baseURL argument.');
            if (baseURL !== undefined) init.baseURL = String(baseURL);
        }
        const processed = processInit(init, true);
        for (const name of kComponents) if (processed[name] === undefined) processed[name] = '*';
        if (kSpecial[processed.protocol] !== undefined && kSpecial[processed.protocol] === processed.port) processed.port = '';
        const ignoreCase = !!(options !== undefined && options !== null && options.ignoreCase);
        const state = {};
        state.protocol = compile(processed.protocol, encoders.protocol, kDefault);
        state.username = compile(processed.username, encoders.username, kDefault);
        state.password = compile(processed.password, encoders.password, kDefault);
        const ipv6 = /^(?:\[|\{\[|\\\[)/.test(processed.hostname);
        state.hostname = compile(processed.hostname, ipv6 ? encoders.ipv6 : encoders.hostname, { delimiter: '.', prefix: '', ignoreCase: false });
        state.port = compile(processed.port, encoders.port, kDefault);
        const loose = { delimiter: '', prefix: '', ignoreCase };
        if (matchesSpecial(state.protocol)) state.pathname = compile(processed.pathname, encoders.pathname, { delimiter: '/', prefix: '/', ignoreCase });
        else state.pathname = compile(processed.pathname, encoders.opaquePathname, loose);
        state.search = compile(processed.search, encoders.search, loose);
        state.hash = compile(processed.hash, encoders.hash, loose);
        state.asked = [];
        for (const name of kComponents) if (!state[name].any) state.asked.push({ name, component: state[name] });
        Object.defineProperty(this, kState, { value: state });
    }
    get hasRegExpGroups() { return kComponents.some((name) => this[kState][name].hasRegExpGroups); }
    test() { return matches(this, arguments.length === 0 || arguments[0] === undefined ? {} : arguments[0], arguments[1]); }
    exec() { return match(this, arguments.length === 0 || arguments[0] === undefined ? {} : arguments[0], arguments[1]); }
}
for (const name of kComponents) {
    Object.defineProperty(URLPattern.prototype, name, { enumerable: true, configurable: true, get() { return this[kState][name].pattern; } });
}
// (Deleted and defined again: Bun lists these three after the components.)
for (const name of ['hasRegExpGroups', 'test', 'exec']) {
    const d = Object.getOwnPropertyDescriptor(URLPattern.prototype, name);
    delete URLPattern.prototype[name];
    Object.defineProperty(URLPattern.prototype, name, { ...d, enumerable: true });
}
Object.defineProperty(URLPattern.prototype, Symbol.toStringTag, { value: 'URLPattern', configurable: true });

module.exports = { URLPattern };
