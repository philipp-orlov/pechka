// util.inspect and util.format as node has them (Bun's are node's too), and how an error nothing caught is shown.
// console.log and Bun.inspect use Bun's own formatter: internal/bun_inspect.js.
'use strict';

const customInspect = Symbol.for('nodejs.util.inspect.custom');

const defaultOptions = {
    depth: 2, colors: false, showHidden: false, maxArrayLength: 100, maxStringLength: 10000,
    breakLength: 80, compact: 3, sorted: false, getters: false, numericSeparator: false, customInspect: true,
};

const styles = {
    number: 'yellow', bigint: 'yellow', boolean: 'yellow', undefined: 'gray', null: 'bold',
    string: 'green', symbol: 'green', date: 'magenta', regexp: 'red', special: 'cyan', module: 'underline', name: undefined,
};
const colors = {
    bold: [1, 22], italic: [3, 23], underline: [4, 24], inverse: [7, 27], white: [37, 39], gray: [90, 39], grey: [90, 39],
    black: [30, 39], blue: [34, 39], cyan: [36, 39], green: [32, 39], magenta: [35, 39], red: [31, 39], yellow: [33, 39],
};
function stylize(ctx, text, kind) {
    if (!ctx.colors) return text;
    const c = colors[styles[kind]];
    return c ? `\x1b[${c[0]}m${text}\x1b[${c[1]}m` : text;
}

const hasOwn = Object.prototype.hasOwnProperty;
const toStr = Object.prototype.toString;
const fnToString = Function.prototype.toString;

/// As node: single quotes, unless the string holds one and no double quote (then double), or holds both and no
/// backtick (then backticks).
function nodeQuote(s) {
    if (!s.includes("'")) return "'";
    if (!s.includes('"')) return '"';
    if (!s.includes('`') && !s.includes('${')) return '`';
    return "'";
}
const escapedRe = /[\x00-\x1f\x7f-\x9f\\'\ud800-\udfff]/;
const escapesRe = /[\x00-\x1f\x7f-\x9f\\'"`]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const namedEscapes = { '\\': '\\\\', '\n': '\\n', '\t': '\\t', '\r': '\\r', '\b': '\\b', '\f': '\\f' };
function quote(s) {
    if (!escapedRe.test(s)) return `'${s}'`;
    const q = nodeQuote(s);
    return q + s.replace(escapesRe, (c) => {
        if (c === "'" || c === '"' || c === '`') return c === q ? '\\' + c : c;
        const code = c.charCodeAt(0);
        return namedEscapes[c] ?? (code < 0x100 ? '\\x' + code.toString(16).toUpperCase().padStart(2, '0') : '\\u' + code.toString(16));
    }) + q;
}

const identRe = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
function formatKey(ctx, key) {
    if (typeof key === 'symbol') return stylize(ctx, `[${symbolToString(key)}]`, 'symbol');
    if (identRe.test(key)) return key;
    return stylize(ctx, quote(key), 'string');
}
function symbolToString(s) { return Symbol.prototype.toString.call(s); }

function formatNumber(ctx, n) {
    if (Object.is(n, -0)) return stylize(ctx, '-0', 'number');
    let s = String(n);
    if (ctx.numericSeparator && Number.isInteger(n)) s = s.replace(/\B(?=(\d{3})+(?!\d))/g, '_');
    return stylize(ctx, s, 'number');
}

function formatPrimitive(ctx, v) {
    switch (typeof v) {
        case 'string': {
            let s = v;
            let tail = '';
            if (s.length > ctx.maxStringLength) {
                tail = `... ${s.length - ctx.maxStringLength} more character${s.length - ctx.maxStringLength > 1 ? 's' : ''}`;
                s = s.slice(0, ctx.maxStringLength);
            }
            return stylize(ctx, quote(s), 'string') + tail;
        }
        case 'number': return formatNumber(ctx, v);
        case 'bigint': return stylize(ctx, `${v}n`, 'bigint');
        case 'boolean': return stylize(ctx, String(v), 'boolean');
        case 'undefined': return stylize(ctx, 'undefined', 'undefined');
        case 'symbol': return stylize(ctx, symbolToString(v), 'symbol');
    }
    return stylize(ctx, 'null', 'null');
}

function constructorName(obj) {
    let o = obj;
    while (o !== null && o !== undefined) {
        const d = Object.getOwnPropertyDescriptor(o, 'constructor');
        if (d && typeof d.value === 'function' && typeof d.value.name === 'string' && d.value.name !== '')
            return d.value.name;
        o = Object.getPrototypeOf(o);
    }
    return null;
}

function getPrefix(name, tag, fallback, size) {
    let p = name === null ? `[${fallback}: null prototype]` : name;
    if (size !== undefined) p += `(${size})`;
    if (tag && tag !== name) p += ` [${tag}]`;
    return p + ' ';
}

function isError(v) { return v instanceof Error || toStr.call(v) === '[object Error]'; }

function formatFunction(ctx, fn, ctorName) {
    const src = (() => { try { return fnToString.call(fn); } catch { return ''; } })();
    const name = fn.name;
    if (src.startsWith('class') && /^class\b/.test(src)) {
        let s = `[class ${name || '(anonymous)'}`;
        const base = Object.getPrototypeOf(fn);
        if (base && base.name) s += ` extends ${base.name}`;
        return stylize(ctx, s + ']', 'special');
    }
    let type = 'Function';
    if (ctorName === 'AsyncFunction') type = 'AsyncFunction';
    else if (ctorName === 'GeneratorFunction') type = 'GeneratorFunction';
    else if (ctorName === 'AsyncGeneratorFunction') type = 'AsyncGeneratorFunction';
    let s = `[${type}${name ? `: ${name}` : ' (anonymous)'}]`;
    if (ctorName === null) s += ' [null prototype]';
    return stylize(ctx, s, 'special');
}

function formatError(ctx, err) {
    let stack = typeof err.stack === 'string' && err.stack ? err.stack : Error.prototype.toString.call(err);
    const name = err.name || 'Error';
    const message = err.message;
    // A stack that does not start with the name says nothing of it: put it there.
    if (!stack.startsWith(name) && !(message && stack.includes(message))) stack = `${name}: ${message}\n${stack}`;
    return stack;
}

function formatValue(ctx, value, depth, typedArrayAsBuffer) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return formatPrimitive(ctx, value);

    if (ctx.customInspect) {
        const custom = value[customInspect];
        if (typeof custom === 'function' && custom !== inspect) {
            const opts = Object.assign({}, ctx, { depth: ctx.depth === null ? null : ctx.depth - depth, stylize: (t, k) => stylize(ctx, t, k) });
            const r = custom.call(value, opts.depth, opts, inspect);
            if (r !== value) return typeof r === 'string' ? r : formatValue(ctx, r, depth);
        }
    }

    if (ctx.seen.includes(value)) {
        let i = ctx.circular.get(value);
        if (i === undefined) { i = ctx.circular.size + 1; ctx.circular.set(value, i); }
        return stylize(ctx, `[Circular *${i}]`, 'special');
    }
    return formatRaw(ctx, value, depth);
}

function formatRaw(ctx, value, depth) {
    const isProxy = native.isProxy(value);
    const ctorName = constructorName(value);
    let tag = value[Symbol.toStringTag];
    if (typeof tag !== 'string') tag = '';
    let base = '';
    let braces = ['{', '}'];
    let entries = [];  // [key text or null, value text]
    let keys = ownKeys(ctx, value);
    let extrasType = 'object';
    let formatter = null;

    if (Array.isArray(value)) {
        const prefix = ctorName !== 'Array' || tag ? getPrefix(ctorName, tag, 'Array', value.length) : '';
        braces = [`${prefix}[`, ']'];
        keys = keys.filter((k) => !isIndex(k, value.length));
        extrasType = 'array';
        formatter = () => formatArrayLike(ctx, value, depth, value.length, (i) => value[i], (i) => hasOwn.call(value, i));
        if (value.length === 0 && keys.length === 0) return `${braces[0]}]`;
    } else if (typeof value === 'function') {
        base = formatFunction(ctx, value, ctorName);
        keys = keys.filter((k) => k !== 'prototype' || !hasOwn.call(value, 'prototype'));
        if (keys.length === 0) return base;
    } else if (value instanceof RegExp || toStr.call(value) === '[object RegExp]') {
        base = stylize(ctx, RegExp.prototype.toString.call(value), 'regexp');
        keys = keys.filter((k) => k !== 'lastIndex');
        if (keys.length === 0) return base;
    } else if (value instanceof Date) {
        base = stylize(ctx, isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString(), 'date');
        if (keys.length === 0) return base;
    } else if (isError(value)) {
        base = formatError(ctx, value);
        // Inside another value, the stack's lines move in with it (node's formatError).
        if (ctx.indentationLvl) base = base.split('\n').join('\n' + ' '.repeat(ctx.indentationLvl));
        keys = keys.filter((k) => k !== 'stack' && k !== 'message');
        // An own `cause` shows even when it is not enumerable (as `new Error(m, { cause })` makes it), as in node.
        if (!keys.includes('cause') && Object.prototype.hasOwnProperty.call(value, 'cause')) keys.push('cause');
        if (keys.length === 0) return base;
        if (depth > ctx.depth && ctx.depth !== null) return base;
    } else if (value instanceof Map) {
        braces = [`${getPrefix(ctorName, tag, 'Map', value.size)}{`, '}'];
        formatter = () => {
            const out = [];
            let i = 0;
            for (const [k, v] of value) {
                if (i++ >= ctx.maxArrayLength) { out.push(`... ${value.size - ctx.maxArrayLength} more items`); break; }
                out.push(`${formatValue(ctx, k, depth + 1)} => ${formatValue(ctx, v, depth + 1)}`);
            }
            return out;
        };
        if (value.size === 0 && keys.length === 0) return `${braces[0]}}`;
    } else if (value instanceof Set) {
        braces = [`${getPrefix(ctorName, tag, 'Set', value.size)}{`, '}'];
        formatter = () => {
            const out = [];
            let i = 0;
            for (const v of value) {
                if (i++ >= ctx.maxArrayLength) { out.push(`... ${value.size - ctx.maxArrayLength} more items`); break; }
                out.push(formatValue(ctx, v, depth + 1));
            }
            return out;
        };
        if (value.size === 0 && keys.length === 0) return `${braces[0]}}`;
    } else if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
        extrasType = 'array';
        const length = value.length;
        const name = ctorName || tag;
        braces = [`${name}(${length}) [`, ']'];
        keys = keys.filter((k) => !isIndex(k, length));
        formatter = () => formatArrayLike(ctx, value, depth, length, (i) => value[i], () => true);
        if (length === 0 && keys.length === 0) return `${braces[0]}]`;
    } else if (value instanceof ArrayBuffer || toStr.call(value) === '[object SharedArrayBuffer]') {
        const bytes = new Uint8Array(value);
        const shown = Math.min(bytes.length, 50);
        let hex = '';
        for (let i = 0; i < shown; i++) hex += (i ? ' ' : '') + bytes[i].toString(16).padStart(2, '0');
        if (bytes.length > shown) hex += ` ... ${bytes.length - shown} more byte${bytes.length - shown > 1 ? 's' : ''}`;
        braces = [`${ctorName || 'ArrayBuffer'} {`, '}'];
        entries.push(`[Uint8Contents]: <${hex}>`, `[byteLength]: ${formatNumber(ctx, value.byteLength)}`);
    } else if (value instanceof DataView) {
        braces = ['DataView {', '}'];
        // Node 22 marks them as getters of the prototype.
        entries.push(`[byteLength]: ${formatNumber(ctx, value.byteLength)}`, `[byteOffset]: ${formatNumber(ctx, value.byteOffset)}`,
            `[buffer]: ${formatValue(ctx, value.buffer, depth + 1)}`);
    } else if (value instanceof Promise || native.promiseState(value) !== undefined) {
        const st = native.promiseState(value);
        braces = [`${getPrefix(ctorName, tag, 'Promise')}{`, '}'];
        if (st[0] === 0) entries.push(stylize(ctx, '<pending>', 'special'));
        else if (st[0] === 1) entries.push(formatValue(ctx, st[1], depth + 1));
        else entries.push(`${stylize(ctx, '<rejected>', 'special')} ${formatValue(ctx, st[1], depth + 1)}`);
    } else if (value instanceof WeakMap || value instanceof WeakSet || (typeof WeakRef === 'function' && value instanceof WeakRef)) {
        const what = value instanceof WeakMap ? 'WeakMap' : value instanceof WeakSet ? 'WeakSet' : 'WeakRef';
        return `${ctorName || what} { ${stylize(ctx, '<items unknown>', 'special')} }`;
    } else if (typeof value === 'object' && (value instanceof Number || value instanceof String || value instanceof Boolean ||
        (typeof BigInt === 'function' && value instanceof BigInt) || value instanceof Symbol)) {
        const prim = value.valueOf();
        const type = typeof prim === 'string' ? 'String' : typeof prim === 'number' ? 'Number' : typeof prim === 'boolean' ? 'Boolean' : typeof prim === 'bigint' ? 'BigInt' : 'Symbol';
        base = `[${type}: ${formatPrimitive(Object.assign({}, ctx, { colors: false }), prim)}]`;
        if (typeof prim === 'string') keys = keys.filter((k) => !isIndex(k, prim.length) && k !== 'length');
        if (keys.length === 0) return stylize(ctx, base, typeof prim);
    } else if (tag === 'Module' && Object.getPrototypeOf(value) === null) {
        braces = ['[Module: null prototype] {', '}'];
    } else if (isArgumentsObject(value)) {
        braces = ['[Arguments] [', ']'];
        keys = keys.filter((k) => !isIndex(k, value.length));
        formatter = () => formatArrayLike(ctx, value, depth, value.length, (i) => value[i], () => true);
    } else if (typeof value[Symbol.iterator] === 'function' && /Iterator$/.test(tag)) {
        braces = [`Object [${tag}] {`, '}'];
    } else {
        if (ctorName === 'Object') {
            if (tag) braces[0] = `Object [${tag}] {`;
        } else {
            braces[0] = `${getPrefix(ctorName, tag, 'Object')}{`;
        }
        if (keys.length === 0 && entries.length === 0) {
            return ctorName === 'Object' && !tag ? '{}' : `${braces[0]}}`;
        }
    }

    if (ctx.depth !== null && depth > ctx.depth) {
        const name = Array.isArray(value) ? 'Array' : (ctorName || tag || 'Object');
        return stylize(ctx, `[${name}]`, 'special');
    }

    ctx.seen.push(value);
    ctx.currentDepth = depth;
    let output;
    ctx.indentationLvl += 2;
    try {
        output = formatter ? formatter() : [];
        for (const e of entries) output.push(e);
        for (const k of keys) output.push(formatProperty(ctx, value, depth, k, extrasType));
    } finally {
        ctx.indentationLvl -= 2;
        ctx.seen.pop();
    }
    if (ctx.circular.has(value)) {
        const ref = stylize(ctx, `<ref *${ctx.circular.get(value)}>`, 'special');
        if (base) base = `${ref} ${base}`;
        else braces[0] = `${ref} ${braces[0]}`;
    }
    if (isProxy && ctx.showProxy) braces[0] = 'Proxy ' + braces[0];
    if (base) {
        if (output.length === 0) return base;
        braces[0] = `${base} {`;
    }
    const r = reduceToSingleString(ctx, output, braces, depth, base, extrasType, value);
    return r;
}

function isArgumentsObject(v) { return toStr.call(v) === '[object Arguments]'; }

function isIndex(k, length) {
    if (typeof k !== 'string') return false;
    const n = Number(k);
    return n >>> 0 === n && String(n) === k && n < length;
}

function ownKeys(ctx, value) {
    let keys;
    try {
        keys = ctx.showHidden ? Reflect.ownKeys(value) : Object.keys(value);
        if (!ctx.showHidden) {
            for (const s of Object.getOwnPropertySymbols(value))
                if (Object.prototype.propertyIsEnumerable.call(value, s)) keys.push(s);
        }
    } catch {
        keys = [];
    }
    if (ctx.sorted) keys.sort(typeof ctx.sorted === 'function' ? ctx.sorted : undefined);
    return keys;
}

function formatArrayLike(ctx, value, depth, length, get, has) {
    const out = [];
    const max = Math.min(length, ctx.maxArrayLength);
    let holes = 0;
    for (let i = 0; i < max; i++) {
        if (!has(i)) {
            holes++;
            continue;
        }
        if (holes) {
            out.push(stylize(ctx, `<${holes} empty item${holes > 1 ? 's' : ''}>`, 'undefined'));
            holes = 0;
        }
        out.push(formatValue(ctx, get(i), depth + 1));
    }
    if (holes) out.push(stylize(ctx, `<${holes} empty item${holes > 1 ? 's' : ''}>`, 'undefined'));
    if (length > max) out.push(`... ${length - max} more item${length - max > 1 ? 's' : ''}`);
    return out;
}

function formatProperty(ctx, value, depth, key, type) {
    const desc = Object.getOwnPropertyDescriptor(value, key) || { value: value[key], enumerable: true };
    let str;
    if (desc.value !== undefined || !('get' in desc || 'set' in desc)) {
        str = formatValue(ctx, desc.value, depth + 1);
    } else if (desc.get) {
        if (ctx.getters) {
            try { str = `[Getter${desc.set ? '/Setter' : ''}: ${formatValue(ctx, desc.get.call(value), depth + 1)}]`; }
            catch (e) { str = `[Getter: <Inspection threw (${e.message})>]`; }
        } else {
            str = stylize(ctx, desc.set ? '[Getter/Setter]' : '[Getter]', 'special');
        }
    } else {
        str = stylize(ctx, '[Setter]', 'special');
    }
    const name = desc.enumerable === false ? `[${typeof key === 'symbol' ? symbolToString(key) : key}]` : formatKey(ctx, key);
    return `${name}: ${str}`;
}

function visibleLength(s) { return s.replace(/\x1b\[\d+m/g, '').length; }

/// Node's groupArrayElements: more than six entries of an array go into aligned columns when they are short and of
/// similar length.
function groupArrayElements(ctx, output, value) {
    let totalLength = 0;
    let maxLength = 0;
    let outputLength = output.length;
    if (ctx.maxArrayLength < output.length) outputLength--;  // the "... more items" entry
    const separatorSpace = 2;
    const dataLen = new Array(outputLength);
    for (let i = 0; i < outputLength; i++) {
        const len = visibleLength(output[i]);
        dataLen[i] = len;
        totalLength += len + separatorSpace;
        if (maxLength < len) maxLength = len;
    }
    const actualMax = maxLength + separatorSpace;
    if (actualMax * 3 + ctx.indentationLvl < ctx.breakLength && (totalLength / actualMax > 5 || maxLength <= 6)) {
        const averageBias = Math.sqrt(actualMax - totalLength / output.length);
        const biasedMax = Math.max(actualMax - 3 - averageBias, 1);
        const columns = Math.min(
            Math.round(Math.sqrt(2.5 * biasedMax * outputLength) / biasedMax),
            Math.floor((ctx.breakLength - ctx.indentationLvl) / actualMax),
            ctx.compact * 4,
            15);
        if (columns <= 1) return output;
        const tmp = [];
        const maxLineLength = [];
        for (let i = 0; i < columns; i++) {
            let lineLength = 0;
            for (let j = i; j < output.length; j += columns) if (dataLen[j] > lineLength) lineLength = dataLen[j];
            maxLineLength.push(lineLength + separatorSpace);
        }
        let padStart = true;
        if (value !== undefined) {
            for (let i = 0; i < output.length; i++) {
                if (typeof value[i] !== 'number' && typeof value[i] !== 'bigint') { padStart = false; break; }
            }
        }
        for (let i = 0; i < outputLength; i += columns) {
            const max = Math.min(i + columns, outputLength);
            let str = '';
            let j = i;
            for (; j < max - 1; j++) {
                const padding = maxLineLength[j - i] + output[j].length - dataLen[j];
                str += padStart ? `${output[j]}, `.padStart(padding, ' ') : `${output[j]}, `.padEnd(padding, ' ');
            }
            if (padStart) {
                const padding = maxLineLength[j - i] + output[j].length - dataLen[j] - separatorSpace;
                str += output[j].padStart(padding, ' ');
            } else {
                str += output[j];
            }
            tmp.push(str);
        }
        if (ctx.maxArrayLength < output.length) tmp.push(output[outputLength]);
        output = tmp;
    }
    return output;
}

function reduceToSingleString(ctx, output, braces, depth, base, extrasType, value) {
    // Node's rule: the innermost `compact` levels go on one line when they fit in `breakLength`.
    if (ctx.compact !== false && typeof ctx.compact === 'number' && ctx.compact >= 1) {
        const entries = output.length;
        if (extrasType === 'array' && entries > 6) output = groupArrayElements(ctx, output, value);
        if (ctx.currentDepth - depth < ctx.compact && entries === output.length) {
            const start = output.length + ctx.indentationLvl + braces[0].length + 10;  // (braces[0] holds the base)
            let total = output.length + start;
            // (A base of several lines, an error's stack, never shares its line: node's isBelowBreakLength.)
            let fits = total + output.length <= ctx.breakLength && !(base && base.includes('\n'));
            for (let i = 0; fits && i < output.length; i++) {
                total += visibleLength(output[i]);
                if (total > ctx.breakLength) fits = false;
            }
            if (fits) {
                const joined = output.join(', ');
                if (!joined.includes('\n')) return output.length === 0 ? `${braces[0]}${braces[1]}` : `${braces[0]} ${joined} ${braces[1]}`;
            }
        }
    }
    const indentation = '\n' + ' '.repeat(ctx.indentationLvl);
    return `${braces[0]}${indentation}  ${output.join(`,${indentation}  `)}${indentation}${braces[1]}`;
}

function inspect(value, opts) {
    const ctx = Object.assign({}, defaultOptions, inspect.defaultOptions);
    if (typeof opts === 'boolean') {
        ctx.showHidden = opts;
        if (arguments.length > 2 && arguments[2] !== undefined) ctx.depth = arguments[2];
        if (arguments.length > 3) ctx.colors = !!arguments[3];
    } else if (opts) {
        Object.assign(ctx, opts);
    }
    if (ctx.depth === Infinity) ctx.depth = null;
    ctx.seen = [];
    ctx.circular = new Map();
    ctx.indentationLvl = 0;
    ctx.currentDepth = 0;
    return formatValue(ctx, value, 0);
}
inspect.custom = customInspect;
inspect.defaultOptions = Object.assign({}, defaultOptions);
inspect.colors = Object.assign(Object.create(null), colors);
inspect.styles = Object.assign(Object.create(null), styles);

// ---- format: console.log's %s, %d, %i, %f, %j, %o, %O, %c ----
function formatWithOptions(opts, ...args) {
    const first = args[0];
    let out = '';
    let i = 0;
    if (typeof first === 'string') {
        if (args.length === 1) return first;
        i = 1;
        let last = 0;
        for (let p = 0; p < first.length - 1; p++) {
            if (first.charCodeAt(p) !== 37) continue;  // %
            const c = first[p + 1];
            if (c === '%') {
                out += first.slice(last, p) + '%';
                last = p + 2;
                p++;
                continue;
            }
            if (i >= args.length) continue;
            let s;
            switch (c) {
                case 's': {
                    const a = args[i];
                    s = typeof a === 'string' ? a : typeof a === 'bigint' ? `${a}n` : Buffer.isBuffer(a) ? a.toString() :
                        typeof a === 'object' && a !== null ? inspect(a, Object.assign({}, opts, { depth: 0 })) : String(a);
                    break;
                }
                case 'd': case 'i': {
                    const a = args[i];
                    if (typeof a === 'bigint') s = `${a}n`;
                    else if (typeof a === 'symbol') s = 'NaN';
                    else s = String(c === 'i' ? parseInt(a) : Number(a));
                    break;
                }
                case 'f': s = String(typeof args[i] === 'symbol' ? NaN : parseFloat(args[i])); break;
                case 'j': try { s = JSON.stringify(args[i]); } catch { s = '[Circular]'; } break;
                case 'o': s = inspect(args[i], Object.assign({}, opts, { showHidden: true, depth: 4 })); break;
                case 'O': s = inspect(args[i], opts); break;
                case 'c': s = ''; break;
                default: continue;
            }
            out += first.slice(last, p) + s;
            last = p + 2;
            p++;
            i++;
        }
        out += first.slice(last);
    }
    for (; i < args.length; i++) {
        const a = args[i];
        if (out.length || i > 0) out += ' ';
        out += typeof a === 'string' ? a : inspect(a, opts);
    }
    return out;
}
function format(...args) { return formatWithOptions(undefined, ...args); }

// ---- an error nothing caught, as Bun shows it ----
/// A stack without the frames of pechka's own modules.
function userFrames(text) {
    return text.split('\n').filter((l) => !/\(pechka:|at pechka:/.test(l)).join('\n');
}

/// An error nothing caught, as Bun 1.3.0 shows it: the source around where it was made with a caret, the message line
/// ("error: " for a plain Error), its own properties one to a line (Bun's formatter) and a blank line, then the frames
/// indented by six, a frame with no function name as its place alone.
/// The source around where an error was made, as Bun shows it above the message: up to six lines ending with that one,
/// numbered, and a caret under the column. '' when the place or the file is not known.
function sourceExcerpt(frames) {
    for (const f of frames) {
        const m = /\(?((?:\/|[A-Za-z]:)[^()]*?):(\d+):(\d+)\)?$/.exec(f);
        if (!m) continue;
        let text;
        try { text = require('node/fs').readFileSync(m[1], 'utf8'); } catch { return ''; }
        const lines = text.split(/\r?\n/);
        const line = Number(m[2]), col = Number(m[3]);
        if (line < 1 || line > lines.length) return '';
        const first = Math.max(1, line - 5);
        const width = String(line).length;
        let out = '';
        for (let i = first; i <= line; i++) out += `${String(i).padStart(width)} | ${lines[i - 1]}\n`;
        return out + ' '.repeat(width + 3 + col - 1) + '^\n';
    }
    return '';
}

function formatUncaught(e) {
    const bun = require('internal/bun_inspect');
    if (!isError(e)) return `error: ${typeof e === 'string' ? e : bun.inspect(e)}\n${typeof e === 'string' ? e : bun.inspect(e)}`;
    // Bun's BuildMessage and ResolveMessage have a form of their own.
    if (e[Symbol.toStringTag] === 'BuildMessage' || e[Symbol.toStringTag] === 'ResolveMessage') return require('internal/messages').print(e);
    const lines = userFrames(formatError({ colors: false }, e)).split('\n');
    let first = lines.findIndex((l) => /^\s+at /.test(l));
    if (first < 0) first = lines.length;
    let head = lines.slice(0, first).join('\n');
    const name = e.name || 'Error';
    // The stack was made before a name of the error's own was set: the message line has that name, as Bun's.
    if (hasOwn.call(e, 'name') && typeof e.name === 'string' && !head.startsWith(name)) head = head.replace(/^[^:\n]*/, name);
    if (name === 'Error' && head.startsWith('Error: ')) head = 'error: ' + head.slice(7);
    else if (name === 'Error' && head === 'Error') head = 'error';
    const frames = lines.slice(first).map((l) => {
        const m = /^\s+at (.*?) \((.*)\)$/.exec(l);
        if (m) return m[1] === '<anonymous>' || m[1] === '<program>' ? `      at ${m[2]}` : `      at ${m[1]} (${m[2]})`;
        return '      ' + l.trim();
    });
    let out = head;
    // Its own properties as Bun lists them: not the name, code last, the names to one width, a comma between.
    const extra = ownKeys({ showHidden: false, sorted: false }, e).filter((k) => k !== 'stack' && k !== 'message' && k !== 'name');
    if (extra.includes('code')) extra.splice(extra.indexOf('code'), 1);
    if (hasOwn.call(e, 'code')) extra.push('code');  // shown when it cannot be listed, too
    const names = extra.map((k) => (typeof k === 'symbol' ? `[${k.toString()}]` : k));
    const width = Math.max(0, ...names.map((k) => k.length));
    if (extra.length) out += '\n' + extra.map((k, i) => ` ${names[i].padStart(width)}: ${bun.inspect(e[k])}`).join(',\n') + '\n';
    if (frames.length) out += '\n' + frames.join('\n');
    return sourceExcerpt(frames) + out;
}

module.exports = { inspect, format, formatWithOptions, formatError: formatUncaught, sourceExcerpt, stylize, quote };
