// The parts of node:util a program seldom uses: node/util.js loads this file at the first read of one of them.
'use strict';
const { codes, makeError } = require('internal/errors');

// ---- MIME types ----
const kToken = /^[!#$%&'*+\-.^_`|~A-Za-z0-9]+$/;
const kNotToken = /[^!#$%&'*+\-.^_`|~A-Za-z0-9]/;
const kNotValue = /[^\t\x20-\x7e\x80-\xff]/;
function mimeError(what, text, at) {
    return makeError(TypeError, 'ERR_INVALID_MIME_SYNTAX', `The MIME syntax for a ${what} in "${text}" is invalid${at >= 0 ? ` at ${at}` : ''}`);
}
const kData = Symbol('data');

class MIMEParams {
    constructor() { this[kData] = new Map(); }
    get(name) { const v = this[kData].get(String(name)); return v === undefined ? null : v; }
    has(name) { return this[kData].has(String(name)); }
    set(name, value) {
        name = String(name); value = String(value);
        if (!kToken.test(name)) throw mimeError('parameter name', name, name.search(kNotToken));
        if (kNotValue.test(value)) throw mimeError('parameter value', value, value.search(kNotValue));
        this[kData].set(name, value);
    }
    delete(name) { this[kData].delete(String(name)); }
    toString() {
        let out = '';
        for (const [name, value] of this[kData]) {
            out += `${out ? ';' : ''}${name}=${kToken.test(value) ? value : `"${value.replace(/["\\]/g, '\\$&')}"`}`;
        }
        return out;
    }
    entries() { return this[kData].entries(); }
    keys() { return this[kData].keys(); }
    values() { return this[kData].values(); }
    toJSON() { return this.toString(); }
    [Symbol.iterator]() { return this[kData].entries(); }
}

/// The parameters of a MIME type's text from `at` on; one that is not valid is left out, and the first of a name wins.
function parseParams(text, at, params) {
    const n = text.length;
    while (at < n) {
        at++;  // the ';'
        while (at < n && /[ \t\r\n]/.test(text[at])) at++;
        let start = at;
        while (at < n && text[at] !== ';' && text[at] !== '=') at++;
        const name = text.slice(start, at).toLowerCase();
        if (at >= n || text[at] === ';') continue;
        at++;  // the '='
        let value = '';
        if (text[at] === '"') {
            at++;
            while (at < n && text[at] !== '"') {
                if (text[at] === '\\' && at + 1 < n) at++;
                value += text[at++];
            }
            while (at < n && text[at] !== ';') at++;
        } else {
            start = at;
            while (at < n && text[at] !== ';') at++;
            value = text.slice(start, at).replace(/[ \t\r\n]+$/, '');
            if (value === '') continue;
        }
        if (kToken.test(name) && !kNotValue.test(value) && !params[kData].has(name)) params[kData].set(name, value);
    }
}

class MIMEType {
    #type; #subtype; #params = new MIMEParams();
    constructor(input) {
        const text = String(input).replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
        const slash = text.indexOf('/');
        const type = slash < 0 ? text : text.slice(0, slash);
        if (slash < 0 || !kToken.test(type)) throw mimeError('type', text, slash < 0 ? -1 : type.search(kNotToken));
        let end = text.indexOf(';', slash);
        if (end < 0) end = text.length;
        const subtype = text.slice(slash + 1, end).replace(/[ \t\r\n]+$/, '');
        if (!kToken.test(subtype)) throw mimeError('subtype', text, subtype.search(kNotToken));
        this.#type = type.toLowerCase();
        this.#subtype = subtype.toLowerCase();
        parseParams(text, end, this.#params);
    }
    get type() { return this.#type; }
    set type(v) {
        v = String(v);
        if (!kToken.test(v)) throw mimeError('type', v, v.search(kNotToken));
        this.#type = v.toLowerCase();
    }
    get subtype() { return this.#subtype; }
    set subtype(v) {
        v = String(v);
        if (!kToken.test(v)) throw mimeError('subtype', v, v.search(kNotToken));
        this.#subtype = v.toLowerCase();
    }
    get essence() { return `${this.#type}/${this.#subtype}`; }
    get params() { return this.#params; }
    toString() { const p = this.#params.toString(); return p ? `${this.essence};${p}` : this.essence; }
    toJSON() { return this.toString(); }
}

// ---- errors of the system ----
function _errnoException(err, syscall, original) {
    const [code] = native.fs.errname(err);
    const e = new Error(`${syscall} ${code}${original ? ' ' + original : ''}`);
    e.errno = err;
    e.code = code;
    e.syscall = syscall;
    return e;
}
function getSystemErrorMessage(err) { return native.fs.errname(err)[1]; }

/// The exit code a shell reports for a process that a signal ended: 128 plus the signal's number.
function convertProcessSignalToExitCode(signalCode) {
    const { signals } = require('node/os').constants;
    if (typeof signalCode !== 'string' || signals[signalCode] === undefined)
        throw codes.ERR_INVALID_ARG_VALUE('signalCode', signalCode, `must be one of: ${Object.keys(signals).map((s) => `'${s}'`).join(', ')}`);
    return 128 + signals[signalCode];
}

/// The frames of the caller's stack, the nearest first.
function getCallSites(frameCount) {
    if (typeof frameCount !== 'number') frameCount = 10;
    const out = [];
    for (const line of new Error().stack.split('\n').slice(2)) {
        const m = /^\s*at (?:(.*?) \()?(.*?):(\d+):(\d+)\)?$/.exec(line);
        if (!m || out.length >= frameCount) continue;
        out.push({ functionName: m[1] && m[1] !== '<program>' ? m[1] : '', scriptId: '0', scriptName: m[2], lineNumber: +m[3], columnNumber: +m[4], column: +m[4] });
    }
    return out;
}

/// The text of a .env file as [name, value] pairs: NAME=value lines, "export" before a name, quotes of the three
/// kinds (a quoted value may span lines; \n in double quotes is a line break), "#" comments.
function envPairs(text) {
    const out = [];
    const line = /^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*=[ \t]*(?:"((?:[^"\\]|\\[^])*)"|'([^']*)'|`([^`]*)`|([^\n#]*))?[ \t]*(?:#.*)?$/gm;
    for (let m; (m = line.exec(text));) {
        const value = m[2] !== undefined ? m[2].replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\(["\\])/g, '$1')
            : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : (m[5] || '').trim();
        out.push([m[1], value]);
    }
    return out;
}
function parseEnv(content) {
    if (typeof content !== 'string') throw codes.ERR_INVALID_ARG_TYPE('content', 'string', content);
    return Object.fromEntries(envPairs(content));
}

const kMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/// console.log with the time before the text: "3 Dec 16:18:56 - text".
function log() {
    const d = new Date(), two = (n) => String(n).padStart(2, '0');
    console.log('%s %s %s:%s:%s - %s', d.getDate(), kMonths[d.getMonth()], two(d.getHours()), two(d.getMinutes()), two(d.getSeconds()),
        require('node/util').format.apply(null, arguments));
}

module.exports = {
    MIMEType, MIMEParams, _errnoException, getSystemErrorMessage, convertProcessSignalToExitCode, getCallSites, parseEnv, envPairs, log,
    setTraceSigInt(enable) {},
};
