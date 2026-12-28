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
const kObjectDepth = 2;  // console.log: an object deeper than this is [Object ...], an array [Array ...]
const kInspectDepth = 8;  // Bun.inspect with no depth given

function quoteString(s) {
    const quoted = JSON.stringify(s);
    // (Bun writes the number of a control character in capitals.)
    return /[\x0b\x0e\x0f\x1a-\x1f]/.test(s) ? quoted.replace(/\\(?:u00(..)|.)/g, (m, n) => (n ? `\\u00${n.toUpperCase()}` : m)) : quoted;
}

function formatKey(key) {
    if (typeof key === 'symbol') return `[${key.toString()}]`;
    return identRe.test(key) ? key : quoteString(key);
}

function functionText(fn) {
    let src = '';
    try { src = fnToString.call(fn); } catch {}
    // The name as Bun shows it: an accessor's without "get " or "set ", a bound function's without one "bound ", and
    // none for a method under a symbol.
    let name = fn.name;
    // (A built-in of Bun keeps the symbol's name: a module that stands for one lists the function in internal.namedBySymbol.)
    if (typeof name !== 'string' || (name.charCodeAt(0) === 91 && !(internal.namedBySymbol !== undefined && internal.namedBySymbol.has(fn)))) name = '';
    else if (name.startsWith('get ') || name.startsWith('set ')) name = name.slice(4);
    else if (name.startsWith('bound ')) name = name.slice(6);
    // (The engine's own constructors print as classes too, but for Promise, which JavaScriptCore writes in JavaScript.)
    const own = Object.getOwnPropertyDescriptor(fn, 'prototype');
    if (/^class\b/.test(src) || (own !== undefined && own.writable === false && fn !== Promise) || fn === Proxy) {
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
/// primitive or RegExp), a function or an array.
function startsComplex(arr) {
    for (let i = 0; i < arr.length; i++) {
        if (!(i in arr)) continue;
        const v = arr[i];
        if (typeof v === 'function') return true;
        if (v === null || typeof v !== 'object') return false;
        return !(isBoxed(v) || v instanceof RegExp);  // a Date opens the lines too (Bun 1.4)
    }
    return false;
}

// Line breaks follow Bun's formatter (ConsoleObject.zig): one estimate of the line's length runs through the whole
// print; each value adds what Bun adds for it, and a list breaks before an element once the estimate passes 80.
/// A byte count as Bun writes it: 511 bytes, 0.51 KB, 4.1 KB, 10.24 KB. One decimal when the fraction is under 0.1.
function sizeText(n) {
    if (n === 0) return '0 KB';
    if (n < 512) return `${n} bytes`;
    const magnitude = Math.min(Math.floor(Math.floor(Math.log2(n)) / 9), 8);
    const v = n / 1000 ** magnitude;
    return `${v.toFixed(v - Math.floor(v) < 0.1 ? 1 : 2)} ${' KMGTPEZY'[magnitude]}B`;
}

/// A Blob, a File or a Bun.file: its size or path, then its name, type and time on lines of their own.
function blobText(v, indent) {
    const pad = ' '.repeat(indent + 2);
    const lines = [];
    let head;
    if (v._path !== undefined) head = `FileRef (${v._path !== null ? JSON.stringify(v._path) : 'fd: ' + v._fd})`;
    else head = `${typeof File === 'function' && v instanceof File ? 'File' : 'Blob'} (${sizeText(v.size)})`;
    if (v._name !== undefined) lines.push(`name: ${JSON.stringify(v._name)}`);
    if (v.type) lines.push(`type: ${JSON.stringify(v.type)}`);
    if (v._lastModified !== undefined) lines.push(`lastModified: ${v._lastModified}`);
    if (lines.length === 0) return head;
    return `${head} {\n${pad}${lines.join(',\n' + pad)}\n${' '.repeat(indent)}}`;
}

const kCustom = Symbol.for('nodejs.util.inspect.custom');
const kObjectProto = Object.prototype, kArrayProto = Array.prototype;

class Formatter {
    constructor(maxDepth = kObjectDepth) {
        this.maxDepth = maxDepth;
        this.seen = [];
        this.est = 0;    // Bun's estimated_line_length
        this.level = 0;  // Bun's indent (two spaces each)
    }
    resetLine() { this.est = this.level * 2; }
    goodTime() {
        if (this.est > 80) {
            this.resetLine();
            return true;
        }
        return false;
    }

    value(v, depth, indent, top) {
        switch (typeof v) {
            case 'string': this.est += v.length; return top ? v : quoteString(v);
            case 'number': { const t = Object.is(v, -0) ? '-0' : String(v); this.est += t.length; return t; }
            case 'bigint': { const t = String(v); this.est += t.length; return t + 'n'; }
            case 'boolean': this.est += v ? 4 : 5; return String(v);
            case 'undefined': this.est += 9; return 'undefined';
            case 'symbol': { const t = v.toString(); this.est += t.length; return t; }
            case 'function': return functionText(v);
        }
        if (v === null) { this.est += 4; return 'null'; }
        if (this.seen.includes(v)) return '[Circular]';
        const proto = Object.getPrototypeOf(v);
        if ((proto === kObjectProto || proto === kArrayProto) && v[kCustom] === undefined && !('callee' in v)) {
            // A plain object or array (most values): it is none of the classes asked about below.
            this.seen.push(v);
            try {
                if (proto === kArrayProto) return this.array(v, '', depth, indent);
                if (depth > this.maxDepth) {
                    this.goodTime();
                    return '[Object ...]';
                }
                return this.object(v, depth, indent);
            } finally {
                this.seen.pop();
            }
        }
        if (typeof Blob === 'function' && v instanceof Blob) return blobText(v, indent);
        // A class that Bun shows by the members of its prototype registers how (internal.inspectForms: prototype -> function).
        const form = internal.inspectForms !== undefined ? internal.inspectForms.get(proto) : undefined;
        if (form !== undefined) {
            const shown = form(v);
            this.seen.push(v);
            try { return this.entries(Object.hasOwn(proto, 'constructor') ? proto.constructor.name : proto[Symbol.toStringTag], Reflect.ownKeys(shown).map((k) => [typeof k === 'symbol' ? `[${String(k)}]` : k, shown[k]]), depth, indent); } finally { this.seen.pop(); }
        }
        const cookies = internal.loaded('bun/cookie');
        if (cookies !== undefined && (v instanceof cookies.Cookie || v instanceof cookies.CookieMap)) {
            return this.entries(v instanceof cookies.Cookie ? '[Object: null prototype]' : '', Object.entries(v.toJSON()).map(([k, x]) => [quoteString(k), x]), depth, indent);
        }
        const custom = v[kCustom];
        const builtIn = (typeof Headers === 'function' && v instanceof Headers) ||
            (typeof URLSearchParams === 'function' && v instanceof URLSearchParams) ||
            (typeof Response === 'function' && v instanceof Response) || (typeof Request === 'function' && v instanceof Request);
        if (typeof custom === 'function' && !(v instanceof Error) && !builtIn) {
            const r = custom.call(v, this.maxDepth - depth, { depth: this.maxDepth - depth }, require('internal/inspect').inspect);
            if (r !== v) return typeof r === 'string' ? r : this.value(r, depth, indent, false);
        }
        if (v instanceof Date) return Number.isNaN(v.getTime()) ? 'Invalid Date' : v.toISOString();
        if (v instanceof RegExp) return String(v);
        if (v instanceof Error && (v[Symbol.toStringTag] === 'BuildMessage' || v[Symbol.toStringTag] === 'ResolveMessage')) return formatError(v);
        if (v instanceof Error) return formatError(v) + '\n';  // Bun ends an error with a line break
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
            return `<Buffer${hex || ' '}${v.length > 50 ? ` ... ${v.length - 50} more bytes` : ''}>`;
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
            if (depth > this.maxDepth) {
                // Bun's object case asks goodTimeForANewLine before it sees the depth (which starts the estimate again
                // when it is over 80); the placeholder itself counts nothing.
                this.goodTime();
                if ((v instanceof Map || v instanceof Set) && v.size === 0) return v instanceof Map ? 'Map {}' : 'Set {}';
                return v instanceof Map ? '[Map ...]' : v instanceof Set ? '[Set ...]' : '[Object ...]';
            }
            if (v instanceof Map) {
                const name = v.size ? `Map(${v.size})` : 'Map';
                return this.entries(name, [...v].map(([k, x]) => [this.value(k, depth + 1, indent + 2, false), x]), depth, indent);
            }
            if (v instanceof Set) {
                const name = v.size ? `Set(${v.size})` : 'Set';
                return this.entries(name, [...v].map((x) => [null, x]), depth, indent);
            }
            if (typeof Headers === 'function' && v instanceof Headers) {
                return this.entries('Headers', Object.entries(v.toJSON()).map(([k, x]) => [quoteString(k), x]), depth, indent);
            }
            if (typeof FormData === 'function' && v instanceof FormData) {
                if (v.length === 0) return '{}';
                return this.entries('FormData', Object.entries(v.toJSON()).map(([k, x]) => [quoteString(k), x]), depth, indent);
            }
            if (typeof Response === 'function' && v instanceof Response) {
                return this.exchange('Response', v, ['ok', 'url', 'status', 'statusText', 'headers', 'redirected', 'bodyUsed'], ',', depth, indent);
            }
            if (typeof Request === 'function' && v instanceof Request) return this.exchange(v[Symbol.toStringTag], v, 'params' in v ? ['method', 'url', 'params', 'headers'] : ['method', 'url', 'headers'], '', depth, indent);
            if (typeof URLSearchParams === 'function' && v instanceof URLSearchParams) {
                return this.entries('URLSearchParams', Object.entries(v.toJSON()).map(([k, x]) => [quoteString(k), x]), depth, indent);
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
        this.level++;
        for (const [key, x] of list) {
            this.resetLine();
            const text = this.value(x, depth + 1, indent + 2, false);
            out += pad + (key === null ? text : `${key}: ${text}`) + ',\n';
        }
        this.level--;
        return out + ' '.repeat(indent) + '}';
    }

    /// A Response or a Request: its members, then its body, `comma` between them.
    exchange(name, v, keys, comma, depth, indent) {
        const pad = ' '.repeat(indent + 2), state = v._bodyState, body = v.bodyUsed || !state ? null : state._text !== null ? state._text : state._src;
        let size = 0, shown = '';
        if (body !== null) {
            if (state.stream !== null || !(typeof body === 'string' || body instanceof Uint8Array || body instanceof Blob)) shown = this.value(v.body, depth + 1, indent + 2, false);
            else if ((size = typeof body === 'string' ? Buffer.byteLength(body) : body instanceof Blob ? body.size : body.length) !== 0) {
                const type = body instanceof Blob ? body.type : state.type;
                shown = `Blob (${sizeText(size)})` + (type ? ` {\n${pad}  type: ${JSON.stringify(type)}\n${pad}}` : '');
            }
        }
        let out = `${name} (${size === 0 ? '0 KB' : sizeText(size)}) {`;
        this.level++;
        keys.forEach((key, i) => { out += `${i === 0 ? '' : ','}\n${pad}${key}: ${this.value(v[key], depth + 1, indent + 2, false)}`; });
        this.level--;
        if (shown !== '') out += `${comma}\n${pad}${shown}`;
        return `${out}\n${' '.repeat(indent)}}`;
    }

    object(v, depth, indent) {
        const proto = Object.getPrototypeOf(v);
        let name = '';
        const isModule = proto !== Object.prototype && (proto === null || Object.hasOwn(v, Symbol.toStringTag)) && require('node/util_types').isModuleNamespaceObject(v);
        if (proto === null || isModule) name = isModule ? 'Module' : '[Object: null prototype]';
        else if (proto !== Object.prototype) {
            const ctor = proto.constructor;
            name = typeof ctor === 'function' && ctor.name && ctor.name !== 'Object' ? ctor.name : '';
            const tag = v[Symbol.toStringTag];
            if (!name && typeof tag === 'string') name = tag;
        }
        const list = [];
        const symbols = Object.getOwnPropertySymbols(v);
        let keys = Object.keys(v);
        if (isModule) keys.sort();
        if (symbols.length !== 0) {
            // A plain object's own Symbol.toStringTag is its name, and is not listed.
            const tag = proto === Object.prototype ? v[Symbol.toStringTag] : undefined;
            if (typeof tag === 'string') name = tag;
            keys = keys.concat(symbols.filter((s) => Object.prototype.propertyIsEnumerable.call(v, s) && !(s === Symbol.toStringTag && typeof tag === 'string')));
        }
        for (const k of keys) {
            const d = Object.getOwnPropertyDescriptor(v, k);
            if (d && (d.get || d.set) && !isModule) {
                list.push([k, { __accessor: d.get && d.set ? '[Getter/Setter]' : d.get ? '[Getter]' : '[Setter]' }]);
                continue;
            }
            list.push([k, v[k]]);
        }
        // As Bun: after its own properties, an object shows what its prototypes add (a class's methods and accessors),
        // the nearest first, up to Object.prototype.
        if (proto !== null && proto !== kObjectProto && !isModule) {
            let shown;
            // (The accessors of events and signals are shown by what they return.)
            const events = internal.loaded('web/events');
            if (events !== undefined && v instanceof events.Event) {
                list.unshift(['isTrusted', v.isTrusted]);
                shown = new Set(Reflect.ownKeys(v)).add('isTrusted');
            }
            for (let p = proto; p !== null && p !== kObjectProto; p = Object.getPrototypeOf(p)) {
                const inherited = Reflect.ownKeys(p);
                if (inherited.length === 1 && inherited[0] === 'constructor') continue;
                if (shown === undefined) shown = new Set(Reflect.ownKeys(v));
                for (const k of inherited) {
                    if (k === 'constructor' || k === Symbol.toStringTag || shown.has(k)) continue;
                    shown.add(k);
                    const d = Object.getOwnPropertyDescriptor(p, k);
                    if (d.get && events !== undefined && events.interfaces.has(p)) list.push([k, d.get.call(v)]);
                    else list.push([k, d.get || d.set ? { __accessor: d.get && d.set ? '[Getter/Setter]' : d.get ? '[Getter]' : '[Setter]' } : d.value]);
                }
            }
        }
        if (list.length === 0) {
            this.goodTime();  // as for every object in Bun, before it finds there is nothing to write; `{}` counts nothing
            return name ? `${name} {}` : '{}';
        }
        const pad = ' '.repeat(indent + 2);
        let out = `${name ? name + ' ' : ''}{\n`;
        // As Bun's first property: the estimate restarts at the indent, plus one.
        this.est = this.level * 2 + 1;
        this.level++;
        list.forEach(([k, x], i) => {
            if (i > 0) {
                this.est += 1;  // the comma
                this.resetLine();
            }
            const key = formatKey(k);
            this.est += typeof k === 'symbol' ? key.length + 1 : key === k ? k.length + 1 : k.length + 2;
            const text = x && typeof x === 'object' && x.__accessor ? x.__accessor : this.value(x, depth + 1, indent + 2, false);
            out += `${pad}${key}: ${text},\n`;
        });
        this.level--;
        this.est += 2;  // the last comma and the brace (Bun does not start the line again here)
        return out + ' '.repeat(indent) + '}';
    }

    array(arr, prefix, depth, indent) {
        const length = arr.length;
        if (length === 0) {
            this.est += 2;
            return `${prefix}[]`;
        }
        if (prefix) return this.typedArray(arr, prefix, depth, indent);
        if (depth > this.maxDepth) return '[Array ...]';  // Bun 1.4: arrays have the objects' limit
        // As Bun's .Array case: more than 10 elements, or a first one that is not a primitive, opens over lines.
        let multi = length > 10;
        this.level++;
        this.est += 2;
        const pad = ' '.repeat(indent + 2);
        let out;
        const isArray = Array.isArray(arr);
        multi = multi || (isArray && startsComplex(arr)) || this.goodTime();
        if (multi) {
            this.resetLine();
            out = `[\n${pad}`;
            this.est += 1;
        } else {
            out = '[ ';
            this.est += 2;
        }
        const shown = Math.min(length, kMaxArray);
        let first = true;
        const sep = () => {
            if (first) {
                first = false;
                return;
            }
            out += ',';
            this.est += 1;
            if (this.goodTime()) {
                multi = true;
                out += '\n' + pad;
            } else {
                out += ' ';
                this.est += 1;
            }
        };
        for (let i = 0; i < shown;) {
            if (!isArray || i in arr) {
                sep();
                out += this.value(arr[i], depth + 1, indent + 2, false);
                i++;
                continue;
            }
            let n = 0;
            while (i < shown && !(i in arr)) { n++; i++; }
            sep();
            if (n > 1) this.est += String(n).length;
            out += n === 1 ? 'empty item' : `${n} x empty items`;
        }
        if (length > kMaxArray) {
            out += `,\n${pad}... ${length - kMaxArray} more items`;
            this.est = 0;
            multi = true;
        }
        if (isArray) {
            // An array's own named properties after its elements, as "key: value" (Bun's SQL results: count, command).
            for (const k of Object.keys(arr)) {
                if (String(k >>> 0) === k && (k >>> 0) < 4294967295) continue;
                sep();
                const text = formatKey(k) + ': ';
                this.est += text.length;
                out += text + this.value(arr[k], depth + 1, indent + 2, false);
            }
        }
        this.level--;
        // Bun's code also asks goodTimeForANewLine here: its output keeps a long single line's " ]" on the line, but the
        // estimate starts again (so the next elements of the array around do not break at once).
        if (!multi && this.est > 80) this.resetLine();
        if (multi) {
            this.resetLine();
            out += '\n' + ' '.repeat(indent) + ']';
            this.resetLine();
            this.est += 1;
        } else {
            out += ' ]';
            this.est += 2;
        }
        return out;
    }

    /// A typed array or an ArrayBuffer: as before, one line unless too long, then lines of the width.
    typedArray(arr, prefix, depth, indent) {
        const items = [];
        const shown = Math.min(arr.length, kMaxArray);
        for (let i = 0; i < shown; i++) items.push(typeof arr[i] === 'bigint' ? `${arr[i]}n` : Object.is(arr[i], -0) ? '-0' : String(arr[i]));
        const more = arr.length > kMaxArray ? `... ${arr.length - kMaxArray} more items` : null;
        if (!more) return `${prefix}[ ${items.join(', ')} ]`;
        const pad = ' '.repeat(indent + 2);
        return `${prefix}[\n${pad}${items.join(', ')},\n${pad}${more}\n${' '.repeat(indent)}]`;
    }
}

/// One value as console.log shows it alone.
/// Bun.inspect(value, { depth }): 8 levels when no depth is given (console.log shows 2).
function inspect(value, options) {
    const d = options && typeof options === 'object' ? options.depth : undefined;
    if (typeof d === 'number' && d < 0) {
        throw Object.assign(new TypeError(`expected depth to be greater than or equal to 0, got ${d}`), { code: 'ERR_INVALID_ARG_TYPE' });
    }
    const depth = d === Infinity || d === null ? 1e9 : typeof d === 'number' && d >= 0 ? Math.floor(d) : kInspectDepth;
    return new Formatter(depth).value(value, 0, 0, false);
}

/// console.log's arguments: a format string's %s, %d, %i, %f, %o, %O, %c, %%; the rest joined by spaces, strings as
/// they are.
function formatArgs(args) {
    let out = '';
    let i = 0;
    const first = args[0];
    // One formatter for the whole call, as Bun has: its line estimate runs on from one argument to the next.
    const f = new Formatter(internal.consoleDepth);
    const show = (v) => {
        if (typeof v === 'string') {
            f.est += v.length;
            return v;
        }
        return f.value(v, 0, 0, false);
    };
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
            if (i >= args.length || !'sdifoOcj'.includes(c)) continue;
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
                case 'j': s = JSON.stringify(a) ?? ''; break;  // throws for a cycle or a BigInt, as Bun does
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
    for (; i < args.length; i++) {
        f.est += 1;
        out += ' ' + show(args[i]);
    }
    return out;
}

module.exports = { inspect, formatArgs, quoteString };
