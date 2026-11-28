// console.log, console.error and the rest, and Bun.inspect, as Bun 1.3.0 formats them (its own formatter, not
// node's util.inspect): an object with keys over several lines with a trailing comma, a Map as `key: value`, an array on
// one line unless its first element is an object, a function or an array, strings in double quotes inside values and as
// they are at the top. The rules come from Bun's output (tests/js/console_bun.js holds the cases).
'use strict';

const { formatError } = require('internal/inspect');

const hasOwn = Object.prototype.hasOwnProperty;
const fnToString = Function.prototype.toString;
const identRe = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const kMaxArray = 100;
const kObjectDepth = 2;  // an object deeper than this is [Object ...]; arrays have no limit

function quoteString(s) {
    let out = '"';
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        const code = s.charCodeAt(i);
        if (c === '"' || c === '\\') out += '\\' + c;
        else if (c === '\n') out += '\\n';
        else if (c === '\t') out += '\\t';
        else if (c === '\r') out += '\\r';
        else if (code < 0x20 || code === 0x7f) out += '\\x' + code.toString(16).padStart(2, '0');
        else out += c;
    }
    return out + '"';
}

function formatKey(key) {
    if (typeof key === 'symbol') return `[${key.toString()}]`;
    return identRe.test(key) ? key : quoteString(key);
}

function functionText(fn) {
    let src = '';
    try { src = fnToString.call(fn); } catch {}
    const name = fn.name;
    if (/^class\b/.test(src)) {
        const base = Object.getPrototypeOf(fn);
        const ext = typeof base === 'function' && base !== Function.prototype && base.name ? ` extends ${base.name}` : '';
        return `[class ${name || '(anonymous)'}${ext}]`;
    }
    const ctor = fn.constructor && fn.constructor.name;
    const kind = ctor === 'AsyncFunction' || ctor === 'GeneratorFunction' || ctor === 'AsyncGeneratorFunction' ? ctor : 'Function';
    return name ? `[${kind}: ${name}]` : `[${kind}]`;
}

function isBoxed(v) {
    return v instanceof Number || v instanceof String || v instanceof Boolean ||
        (typeof BigInt === 'function' && v instanceof BigInt) || v instanceof Symbol;
}

/// Whether an array is laid out over several lines from the start: its first element is an object (not a boxed
/// primitive, Date or RegExp), a function or an array.
function startsComplex(arr) {
    for (let i = 0; i < arr.length; i++) {
        if (!(i in arr)) continue;
        const v = arr[i];
        if (typeof v === 'function') return true;
        if (v === null || typeof v !== 'object') return false;
        return !(isBoxed(v) || v instanceof Date || v instanceof RegExp);
    }
    return false;
}

class Formatter {
    constructor() { this.seen = []; }

    value(v, depth, indent, top) {
        switch (typeof v) {
            case 'string': return top ? v : quoteString(v);
            case 'number': return Object.is(v, -0) ? '-0' : String(v);
            case 'bigint': return `${v}n`;
            case 'boolean': return String(v);
            case 'undefined': return 'undefined';
            case 'symbol': return v.toString();
            case 'function': return functionText(v);
        }
        if (v === null) return 'null';
        if (this.seen.includes(v)) return '[Circular]';
        if (typeof URL === 'function' && v instanceof URL) {
            // Bun shows a URL's fields, then its two methods.
            const list = ['href', 'origin', 'protocol', 'username', 'password', 'host', 'hostname', 'port', 'pathname', 'hash',
                'search', 'searchParams'].map((k) => [k, v[k]]);
            list.push(['toJSON', v.toJSON], ['toString', v.toString]);
            this.seen.push(v);
            try { return this.entries('URL', list, depth, indent); } finally { this.seen.pop(); }
        }
        const custom = v[Symbol.for('nodejs.util.inspect.custom')];
        const builtIn = (typeof Headers === 'function' && v instanceof Headers) ||
            (typeof URLSearchParams === 'function' && v instanceof URLSearchParams);
        if (typeof custom === 'function' && !(v instanceof Error) && !builtIn) {
            const r = custom.call(v, kObjectDepth - depth, { depth: kObjectDepth - depth }, require('internal/inspect').inspect);
            if (r !== v) return typeof r === 'string' ? r : this.value(r, depth, indent, false);
        }
        if (v instanceof Date) return Number.isNaN(v.getTime()) ? 'Invalid Date' : v.toISOString();
        if (v instanceof RegExp) return String(v);
        if (v instanceof Error) return formatError(v);
        if (isBoxed(v)) {
            const p = v.valueOf();
            if (typeof p === 'string') return quoteString(p);
            const type = typeof p === 'number' ? 'Number' : typeof p === 'boolean' ? 'Boolean' : typeof p === 'bigint' ? 'BigInt' : 'Symbol';
            return `[${type}: ${this.value(p, depth, indent, false)}]`;
        }
        if (typeof Buffer === 'function' && Buffer.isBuffer(v)) {
            let hex = '';
            const n = Math.min(v.length, 50);
            for (let i = 0; i < n; i++) hex += ' ' + v[i].toString(16).padStart(2, '0');
            return `<Buffer${hex}${v.length > 50 ? ` ... ${v.length - 50} more bytes` : ''}>`;
        }
        const state = native.promiseState(v);
        if (state !== undefined) return `Promise { ${['<pending>', '<resolved>', '<rejected>'][state[0]]} }`;
        if (v instanceof WeakMap) return 'WeakMap {}';
        if (v instanceof WeakSet) return 'WeakSet {}';
        this.seen.push(v);
        try {
            if (Array.isArray(v)) return this.array(v, '', depth, indent);
            if (Object.prototype.toString.call(v) === '[object Arguments]') return this.array(Array.prototype.slice.call(v), '', depth, indent);
            if (ArrayBuffer.isView(v) && !(v instanceof DataView)) return this.array(v, `${v.constructor.name}(${v.length}) `, depth, indent);
            if (v instanceof ArrayBuffer) return this.array(new Uint8Array(v), `ArrayBuffer(${v.byteLength}) `, depth, indent);
            if (depth > kObjectDepth) return '[Object ...]';
            if (v instanceof Map) {
                const name = v.size ? `Map(${v.size})` : 'Map';
                return this.entries(name, [...v].map(([k, x]) => [this.value(k, depth + 1, indent + 2, false), x]), depth, indent);
            }
            if (v instanceof Set) {
                const name = v.size ? `Set(${v.size})` : 'Set';
                return this.entries(name, [...v].map((x) => [null, x]), depth, indent);
            }
            if (typeof Headers === 'function' && v instanceof Headers) {
                return this.entries('Headers', [...v].map(([k, x]) => [quoteString(k), x]), depth, indent);
            }
            if (typeof URLSearchParams === 'function' && v instanceof URLSearchParams) {
                return this.entries('URLSearchParams', [...v].map(([k, x]) => [quoteString(k), x]), depth, indent);
            }
            return this.object(v, depth, indent);
        } finally {
            this.seen.pop();
        }
    }

    /// `Name {` key: value, ... `}` over lines, or `Name {}`.
    entries(name, list, depth, indent) {
        const head = name ? `${name} ` : '';
        if (list.length === 0) return `${head}{}`;
        const pad = ' '.repeat(indent + 2);
        let out = `${head}{\n`;
        for (const [key, x] of list) {
            const text = this.value(x, depth + 1, indent + 2, false);
            out += pad + (key === null ? text : `${key}: ${text}`) + ',\n';
        }
        return out + ' '.repeat(indent) + '}';
    }

    object(v, depth, indent) {
        const proto = Object.getPrototypeOf(v);
        let name = '';
        if (proto === null) name = '[Object: null prototype]';
        else if (proto !== Object.prototype) {
            const ctor = proto.constructor;
            name = typeof ctor === 'function' && ctor.name && ctor.name !== 'Object' ? ctor.name : '';
            const tag = v[Symbol.toStringTag];
            if (!name && typeof tag === 'string') name = tag;
        }
        const list = [];
        const keys = Object.keys(v).concat(Object.getOwnPropertySymbols(v).filter((s) => Object.prototype.propertyIsEnumerable.call(v, s)));
        for (const k of keys) {
            const d = Object.getOwnPropertyDescriptor(v, k);
            if (d && (d.get || d.set)) {
                list.push([formatKey(k), { __accessor: d.get && d.set ? '[Getter/Setter]' : d.get ? '[Getter]' : '[Setter]' }]);
                continue;
            }
            list.push([formatKey(k), v[k]]);
        }
        if (list.length === 0) return name ? `${name} {}` : '{}';
        const pad = ' '.repeat(indent + 2);
        let out = `${name ? name + ' ' : ''}{\n`;
        for (const [key, x] of list) {
            const text = x && typeof x === 'object' && x.__accessor ? x.__accessor : this.value(x, depth + 1, indent + 2, false);
            out += `${pad}${key}: ${text},\n`;
        }
        return out + ' '.repeat(indent) + '}';
    }

    array(arr, prefix, depth, indent) {
        const length = arr.length;
        if (length === 0) return `${prefix}[]`;
        const items = [];
        const widths = [];  // as Bun counts them: a string without its quotes
        const shown = Math.min(length, kMaxArray);
        for (let i = 0; i < shown;) {
            if (!Array.isArray(arr) || i in arr) {
                const t = this.value(arr[i], depth + 1, indent + 2, false);
                items.push(t);
                // Bun counts the width of what it writes as text: a string without its quotes, a function not at all.
                widths.push(typeof arr[i] === 'string' ? arr[i].length : typeof arr[i] === 'function' ? 0 : t.length);
                i++;
                continue;
            }
            let n = 0;
            while (i < shown && !(i in arr)) { n++; i++; }
            const t = n === 1 ? 'empty item' : `${n} x empty items`;
            items.push(t);
            widths.push(t.length);
        }
        const more = length > kMaxArray ? `... ${length - kMaxArray} more items` : null;
        const multi = (Array.isArray(arr) && startsComplex(arr)) || more !== null;
        if (!multi) {
            const line = `${prefix}[ ${items.join(', ')} ]`;
            // A typed array or an ArrayBuffer stays on one line however long.
            if (prefix || indent + line.length <= 80 || items.some((t) => t.includes('\n'))) return line;
        }
        // Over lines: a line ends once it passes the width (as Bun counts it: from 2 * depth - 1 on the first line,
        // 2 * depth - 2 after, each item its length and 2).
        const pad = ' '.repeat(indent + 2);
        let out = `${prefix}[\n${pad}`;
        const level = indent / 2;
        let est = 2 * level - 1;
        for (let k = 0; k < items.length; k++) {
            const t = items[k];
            if (k > 0) {
                out += ',';
                if (est > 77) {
                    out += '\n' + pad;
                    est = 2 * level - 2;
                } else {
                    out += ' ';
                }
            }
            out += t;
            const nl = t.lastIndexOf('\n');
            est = nl < 0 ? est + widths[k] + 2 : t.length - nl + 1;
        }
        if (more) out += `,\n${pad}${more}`;
        return out + '\n' + ' '.repeat(indent) + ']';
    }
}

/// One value as console.log shows it alone.
function inspect(value) { return new Formatter().value(value, 0, 0, false); }

/// console.log's arguments: a format string's %s, %d, %i, %f, %o, %O, %c, %%; the rest joined by spaces, strings as
/// they are.
function formatArgs(args) {
    let out = '';
    let i = 0;
    const first = args[0];
    const show = (v) => (typeof v === 'string' ? v : new Formatter().value(v, 0, 0, false));
    if (typeof first === 'string' && args.length > 1 && first.includes('%')) {
        i = 1;
        let last = 0;
        for (let p = 0; p < first.length - 1; p++) {
            if (first.charCodeAt(p) !== 37) continue;
            const c = first[p + 1];
            if (c === '%') {
                out += first.slice(last, p) + '%';
                last = p + 2;
                p++;
                continue;
            }
            if (i >= args.length || !'sdifoOcj'.includes(c) || c === 'j') continue;
            const a = args[i];
            let s;
            switch (c) {
                case 's': s = typeof a === 'string' ? a : typeof a === 'symbol' ? a.toString() : String(a); break;
                case 'd': case 'i': {
                    if (typeof a === 'bigint') s = `${a}n`;
                    else { const n = Number(a); s = String(Number.isFinite(n) ? Math.trunc(n) : n); }
                    break;
                }
                case 'f': s = String(Number(a)); break;
                case 'o': case 'O': s = show(a); break;
                case 'c': s = ''; break;
            }
            out += first.slice(last, p) + s;
            last = p + 2;
            p++;
            i++;
        }
        out += first.slice(last);
    } else if (args.length) {
        out = show(first);
        i = 1;
    }
    for (; i < args.length; i++) out += ' ' + show(args[i]);
    return out;
}

module.exports = { inspect, formatArgs, quoteString };
