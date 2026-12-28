// util.inspect and util.format as node has them (Bun's are node's too), and how an error nothing caught is shown.
// console.log and Bun.inspect use Bun's own formatter: internal/bun_inspect.js.
'use strict';

const customInspect = Symbol.for('nodejs.util.inspect.custom');
const { kind, rest, names, target, handler } = native.kinds;  // functions of the engine, see Context::kindFunctions
/// What a proxy stands for; null once it is revoked.
const targetOf = (proxy) => handler(proxy) === null ? null : target(proxy);

const defaultOptions = {
    showHidden: false, depth: 2, colors: false, customInspect: true, showProxy: false, maxArrayLength: 100, maxStringLength: 10000,
    breakLength: 80, compact: 3, sorted: false, getters: false, numericSeparator: false,
};

const styles = {
    __proto__: null, special: 'cyan', number: 'yellow', bigint: 'yellow', boolean: 'yellow', undefined: 'grey', null: 'bold',
    string: 'green', symbol: 'green', date: 'magenta', regexp: 'red', module: 'underline',
};
const colors = {
    __proto__: null, reset: [0, 0], bold: [1, 22], dim: [2, 22], italic: [3, 23], underline: [4, 24], blink: [5, 25], inverse: [7, 27],
    hidden: [8, 28], strikethrough: [9, 29], doubleunderline: [21, 24], black: [30, 39], red: [31, 39], green: [32, 39],
    yellow: [33, 39], blue: [34, 39], magenta: [35, 39], cyan: [36, 39], white: [37, 39], bgBlack: [40, 49], bgRed: [41, 49],
    bgGreen: [42, 49], bgYellow: [43, 49], bgBlue: [44, 49], bgMagenta: [45, 49], bgCyan: [46, 49], bgWhite: [47, 49],
    framed: [51, 54], overlined: [53, 55], gray: [90, 39], redBright: [91, 39], greenBright: [92, 39], yellowBright: [93, 39],
    blueBright: [94, 39], magentaBright: [95, 39], cyanBright: [96, 39], whiteBright: [97, 39], bgGray: [100, 49],
    bgRedBright: [101, 49], bgGreenBright: [102, 49], bgYellowBright: [103, 49], bgBlueBright: [104, 49],
    bgMagentaBright: [105, 49], bgCyanBright: [106, 49], bgWhiteBright: [107, 49],
};
for (const [other, name] of [['grey', 'gray'], ['blackBright', 'gray'], ['bgGrey', 'bgGray'], ['bgBlackBright', 'bgGray'], ['conceal', 'hidden'],
    ['crossedout', 'strikethrough'], ['crossedOut', 'strikethrough'], ['strikeThrough', 'strikethrough'], ['faint', 'dim'], ['swapcolors', 'inverse'],
    ['swapColors', 'inverse'], ['doubleUnderline', 'doubleunderline']])
    Object.defineProperty(colors, other, { get() { return this[name]; }, set(v) { this[name] = v; }, configurable: true, enumerable: false });

function plain(text) { return text; }
function colored(text, style) {
    const c = colors[styles[style]];
    return c !== undefined ? `\x1b[${c[0]}m${text}\x1b[${c[1]}m` : text;
}

const hasOwn = Object.prototype.hasOwnProperty;
const isEnumerable = Object.prototype.propertyIsEnumerable;
const getterOf = (proto, k) => Object.getOwnPropertyDescriptor(proto, k).get;
const mapSize = getterOf(Map.prototype, 'size'), setSize = getterOf(Set.prototype, 'size');
const typedLength = getterOf(Object.getPrototypeOf(Uint8Array.prototype), 'length');
const typedTag = getterOf(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag);
const symbolToString = (s) => Symbol.prototype.toString.call(s);
const spaces = (n) => ' '.repeat(n);

// ---- text ----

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
function escapeIn(s, q) {
    return s.replace(escapesRe, (c) => {
        if (c === "'" || c === '"' || c === '`') return c === q ? '\\' + c : c;
        const code = c.charCodeAt(0);
        return namedEscapes[c] ?? (code < 0x100 ? '\\x' + code.toString(16).toUpperCase().padStart(2, '0') : '\\u' + code.toString(16));
    });
}
function quote(s) {
    if (!escapedRe.test(s)) return `'${s}'`;
    const q = nodeQuote(s);
    return q + escapeIn(s, q) + q;
}

const colorCodes = /\x1b\[[0-9;]*m/g;
const notAscii = /[^\x20-\x7e]/;
/// The columns a text takes.
function widthOf(s, withColors) {
    if (withColors) s = s.replace(colorCodes, '');
    return notAscii.test(s) ? require('bun/ansi_color').textWidth(s, false, true) : s.length;
}

const groups = /(\d)(?=(?:\d{3})+$)/g;
function separated(digits) { return digits.replace(groups, '$1_'); }
function formatNumber(paint, n, separate) {
    if (!separate) return paint(Object.is(n, -0) ? '-0' : `${n}`, 'number');
    const whole = Math.trunc(n), text = String(whole);
    if (whole === n) return paint(!isFinite(n) || text.includes('e') ? text : separated(text), 'number');
    if (n !== n) return paint(text, 'number');
    return paint(`${separated(text)}.${String(n).slice(text.length + 1).replace(/\d{3}(?=\d)/g, '$&_')}`, 'number');
}
function formatBigInt(paint, n, separate) { return paint(`${separate ? separated(String(n)) : n}n`, 'bigint'); }

function formatPrimitive(paint, v, ctx) {
    switch (typeof v) {
        case 'string': {
            let tail = '';
            if (v.length > ctx.maxStringLength) {
                const more = v.length - ctx.maxStringLength;
                v = v.slice(0, ctx.maxStringLength);
                tail = `... ${more} more character${more > 1 ? 's' : ''}`;
            }
            // A long text of several lines: one literal for each.
            if (ctx.compact !== true && v.length > 16 && v.length > ctx.breakLength - ctx.indentationLvl - 4 && v.includes('\n'))
                return v.split(/(?<=\n)/).map((line) => paint(quote(line), 'string')).join(` +\n${spaces(ctx.indentationLvl + 2)}`) + tail;
            return paint(quote(v), 'string') + tail;
        }
        case 'number': return formatNumber(paint, v, ctx.numericSeparator);
        case 'bigint': return formatBigInt(paint, v, ctx.numericSeparator);
        case 'boolean': return paint(`${v}`, 'boolean');
        case 'undefined': return paint('undefined', 'undefined');
        case 'symbol': return paint(symbolToString(v), 'symbol');
    }
    return paint('null', 'null');
}

// ---- what an object is called ----

function isInstance(v, C) {
    try { return v instanceof C; } catch { return false; }
}
/// The name of the constructor that a prototype of `v` has and that `v` is an instance of. null: `v` has no prototype.
function constructorName(v, ctx, depth) {
    let first;
    for (let o = v; o !== null; ) {
        const d = Object.getOwnPropertyDescriptor(o, 'constructor');
        if (d !== undefined && typeof d.value === 'function' && d.value.name !== '' && isInstance(v, d.value)) return String(d.value.name);
        o = Object.getPrototypeOf(o);
        if (first === undefined) first = o;
    }
    if (first === null) return null;
    if (depth > ctx.depth && ctx.depth !== null) return 'Object <Complex prototype>';
    const above = constructorName(first, ctx, depth + 1);
    return `Object <${above === null ? inspect(first, { ...ctx, customInspect: false, depth: -1 }) : above}>`;
}

function prefixOf(name, tag, fallback, size = '') {
    if (name === null) return `[${fallback}${size}: null prototype] ${tag !== '' && fallback !== tag ? `[${tag}] ` : ''}`;
    return `${name}${size} ${tag !== '' && name !== tag ? `[${tag}] ` : ''}`;
}

let builtInNames;
/// Whether a class of this name is one of the engine's or the runtime's.
function isBuiltIn(name) {
    if (builtInNames === undefined) builtInNames = new Set(Object.getOwnPropertyNames(globalThis).filter((k) => /^[A-Z][a-zA-Z0-9]+$/.test(k)));
    return builtInNames.has(name);
}

/// The properties that the classes of a program give an object, less their methods. Undefined: none.
function inheritedOf(ctx, value, depth) {
    let out;
    const seen = new Set(Reflect.ownKeys(value));
    for (let o = Object.getPrototypeOf(value), i = 0; o !== null && i < 3; o = Object.getPrototypeOf(o), i++) {
        const d = Object.getOwnPropertyDescriptor(o, 'constructor');
        if (d !== undefined && typeof d.value === 'function' && isBuiltIn(d.value.name)) break;
        ctx.seen.push(value);
        for (const k of Reflect.ownKeys(o)) {
            if (k === 'constructor' || seen.has(k)) continue;
            seen.add(k);
            const desc = Object.getOwnPropertyDescriptor(o, k);
            if (typeof desc.value === 'function') continue;
            const text = formatProperty(ctx, o, depth, k, false);
            (out ??= []).push(ctx.colors ? `\x1b[2m${text}\x1b[22m` : text);
        }
        ctx.seen.pop();
    }
    return out;
}

const kindNames = {
    __proto__: null, 3: 'Error', 4: 'Boolean', 5: 'Number', 6: 'String', 7: 'Symbol', 8: 'BigInt', 9: 'Date', 10: 'RegExp', 11: 'Map', 12: 'Set',
    13: 'WeakMap', 14: 'WeakSet', 15: 'Promise', 16: 'ArrayBuffer', 18: 'DataView', 23: 'SharedArrayBuffer',
};

/// `[Function: name]` or `[class Name extends Base]`.
function functionBase(fn, name, tag) {
    const text = Function.prototype.toString.call(fn);
    if (text.startsWith('class') && /^class(?![\w$])/.test(text)) {
        let s = `[class ${(hasOwn.call(fn, 'name') && fn.name) || '(anonymous)'}`;
        if (name !== 'Function' && name !== null) s += ` [${name}]`;
        if (tag !== '' && name !== tag) s += ` [${tag}]`;
        if (name === null) return s + ' extends [null prototype]]';
        const base = Object.getPrototypeOf(fn).name;
        return s + (base ? ` extends ${base}]` : ']');
    }
    const types = require('node/util_types');
    const type = `${types.isAsyncFunction(fn) ? 'Async' : ''}${types.isGeneratorFunction(fn) ? 'Generator' : ''}Function`;
    let s = `[${type}${name === null ? ' (null prototype)' : ''}${fn.name === '' ? ' (anonymous)' : `: ${typeof fn.name === 'symbol' ? symbolToString(fn.name) : fn.name}`}]`;
    if (name !== type && name !== null) s += ` ${name}`;
    if (tag !== '' && name !== tag) s += ` [${tag}]`;
    return s;
}

// ---- errors ----

function isError(v) { return kind(v) === 3 || v instanceof Error; }
function stackOf(err) { return err.stack ? String(err.stack) : Error.prototype.toString.call(err); }

/// The stack of an error with the names it has: of its class, and its own when that was given to it later.
function namedStack(stack, name, own, tag) {
    let shown = own;
    // The stack was made before the error had its name.
    if (own !== 'Error' && /^Error(?=[:\n]|$)/.test(stack)) stack = own + stack.slice(5);
    if (name === null || (own.endsWith('Error') && stack.startsWith(own) && (stack.length === own.length || stack[own.length] === ':' || stack[own.length] === '\n'))) {
        let fallback = 'Error', length = own.length;
        if (name === null) {
            const start = /^([A-Z][a-z_ A-Z0-9[\]()-]+)(?::|\n\s+at)/.exec(stack) || /^([a-z_A-Z0-9-]*Error)$/.exec(stack);
            shown = (start && start[1]) || '';
            length = shown.length;
            fallback = shown || 'Error';
        }
        const prefix = prefixOf(name, tag, fallback).slice(0, -1);
        if (shown !== prefix) {
            if (prefix.includes(shown)) stack = length === 0 ? `${prefix}: ${stack}` : prefix + stack.slice(length);
            else stack = `${prefix} [${shown}]${stack.slice(length)}`;
        }
    }
    return stack;
}

/// The frames of an error, less those at the end that its cause has too.
function framesOf(ctx, err, text) {
    const frames = text.split('\n');
    let cause;
    try { cause = err.cause; } catch {}  // (a getter that throws)
    if (cause !== undefined && cause !== null && isError(cause)) {
        const other = stackOf(cause), at = other.indexOf('\n    at');
        if (at !== -1) {
            const theirs = other.slice(at + 1).split('\n');
            let from = -1, common = 0;
            for (let i = 0; i < frames.length - 3 && common === 0; i++) {
                const j = theirs.indexOf(frames[i]);
                if (j === -1 || theirs.length - j <= 3) continue;
                let n = 1;
                while (i + n < frames.length && j + n < theirs.length && frames[i + n] === theirs[j + n]) n++;
                if (n > 3) { from = i; common = n; }
            }
            if (common > 3) frames.splice(from + 1, common - 2, ctx.stylize(`    ... ${common - 2} lines matching cause stack trace ...`, 'undefined'));
        }
    }
    return frames;
}

function formatError(ctx, err, name, tag, keys) {
    const own = err.name !== undefined && err.name !== null ? String(err.name) : 'Error';
    let stack = namedStack(stackOf(err), name, own, tag);
    if (!ctx.showHidden && keys.length !== 0) {
        for (const k of ['name', 'message', 'stack']) {
            const at = keys.indexOf(k);
            // Only what the stack shows is left out.
            if (at !== -1 && err[k] !== null && err[k] !== undefined && stack.includes(String(err[k]))) keys.splice(at, 1);
        }
    }
    if ('cause' in err && !keys.includes('cause')) keys.push('cause');
    if (hasOwn.call(err, 'errors') && Array.isArray(err.errors) && !keys.includes('errors')) keys.push('errors');

    const message = err.message, at = (message && stack.indexOf(message)) || -1;
    const start = stack.indexOf('\n    at', at === -1 ? -1 : at + String(message).length);
    if (start === -1) {
        stack = `[${stack}]`;
    } else {
        const frames = framesOf(ctx, err, stack.slice(start + 1));
        stack = stack.slice(0, start);
        for (const f of frames) {
            if (!ctx.colors) stack += `\n${f}`;
            else if (/\((?:node|bun|pechka):|\((?:native|<anonymous>)\)|at (?:node|bun|pechka):/.test(f)) stack += `\n${ctx.stylize(f, 'undefined')}`;
            else stack += `\n${f.replace(/([/\\]node_modules[/\\])((?:@[^/\\]+[/\\])?[^/\\]+)/g, (all, dir, pkg) => dir + ctx.stylize(pkg, 'module'))}`;
        }
    }
    return ctx.indentationLvl !== 0 ? stack.replaceAll('\n', `\n${spaces(ctx.indentationLvl)}`) : stack;
}

// ---- values ----

function userOptions(ctx, foreign) {
    const out = {
        stylize: ctx.stylize, showHidden: ctx.showHidden, depth: ctx.depth, colors: ctx.colors, customInspect: ctx.customInspect,
        showProxy: ctx.showProxy, maxArrayLength: ctx.maxArrayLength, maxStringLength: ctx.maxStringLength, breakLength: ctx.breakLength,
        compact: ctx.compact, sorted: ctx.sorted, getters: ctx.getters, numericSeparator: ctx.numericSeparator, ...ctx.userOptions,
    };
    return foreign ? Object.setPrototypeOf(out, null) : out;
}

/// `depth`: how many values this one is in. `inTyped`: it is the buffer of a typed array that is shown.
function formatValue(ctx, value, depth, inTyped) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return formatPrimitive(ctx.stylize, value, ctx);
    const context = value;
    let what = kind(value);
    if (what === 19) {
        const of = targetOf(value);
        if (of === null) return ctx.stylize('<Revoked Proxy>', 'special');
        if (ctx.showProxy) return formatProxy(ctx, value, of, depth);
        value = of;
        while ((what = kind(value)) === 19) {
            value = targetOf(value);
            if (value === null) return ctx.stylize('<Revoked Proxy>', 'special');
        }
    }
    if (ctx.customInspect) {
        const custom = value[customInspect];
        // (Not for a prototype, whose method wants an instance.)
        if (typeof custom === 'function' && custom !== inspect && !(hasOwn.call(value, 'constructor') && value.constructor && value.constructor.prototype === value)) {
            const left = ctx.depth === null ? null : ctx.depth - depth;
            const shown = custom.call(context, left, userOptions(ctx, context !== value || !(context instanceof Object)), inspect);
            if (shown !== context) {
                if (typeof shown !== 'object') return `${typeof shown === 'symbol' ? symbolToString(shown) : shown}`.replaceAll('\n', `\n${spaces(ctx.indentationLvl)}`);
                return formatValue(ctx, shown, depth);
            }
        }
    }
    if (ctx.seen.includes(value)) {
        let i = 1;
        if (ctx.circular === undefined) ctx.circular = new Map();
        const known = ctx.circular.get(value);
        if (known !== undefined) i = known;
        else ctx.circular.set(value, i = ctx.circular.size + 1);
        return ctx.stylize(`[Circular *${i}]`, 'special');
    }
    return formatRaw(ctx, value, what, depth, inTyped);
}

function formatProxy(ctx, proxy, of, depth) {
    if (depth > ctx.depth && ctx.depth !== null) return ctx.stylize('Proxy [Array]', 'special');
    depth++;
    ctx.indentationLvl += 2;
    const out = [formatValue(ctx, of, depth), formatValue(ctx, handler(proxy), depth)];
    ctx.indentationLvl -= 2;
    return onOneLine(ctx, out, '', ['Proxy [', ']'], true, depth);
}

const moreItems = (n) => `... ${n} more item${n > 1 ? 's' : ''}`;

function formatArray(ctx, value, depth) {
    const length = value.length, count = Math.min(Math.max(0, ctx.maxArrayLength), length);
    const out = [];
    let i = 0;
    for (; i < length && out.length < count; i++) {
        if (hasOwn.call(value, i)) {
            out.push(formatProperty(ctx, value, depth, i, true));
            continue;
        }
        let next = i + 1;
        if (length - i > 1000) {
            // (A long hole: the keys say where it ends.)
            next = length;
            for (const k of Object.keys(value)) if (k >>> 0 > i && String(k >>> 0) === k) { next = k >>> 0; break; }
        } else {
            while (next < length && !hasOwn.call(value, next)) next++;
        }
        out.push(ctx.stylize(`<${next - i} empty item${next - i > 1 ? 's' : ''}>`, 'undefined'));
        i = next - 1;
    }
    if (i < length) out.push(moreItems(length - i));
    return out;
}

function formatTyped(ctx, value, depth, length) {
    const count = Math.min(Math.max(0, ctx.maxArrayLength), length), out = [];
    const each = length > 0 && typeof value[0] === 'bigint' ? formatBigInt : formatNumber;
    for (let i = 0; i < count; i++) out.push(each(ctx.stylize, value[i], ctx.numericSeparator));
    if (length > count) out.push(moreItems(length - count));
    if (ctx.showHidden) {
        ctx.indentationLvl += 2;
        for (const k of ['BYTES_PER_ELEMENT', 'length', 'byteLength', 'byteOffset', 'buffer']) out.push(`[${k}]: ${formatValue(ctx, value[k], depth, true)}`);
        ctx.indentationLvl -= 2;
    }
    return out;
}

function formatBytes(ctx, value) {
    let bytes;
    try { bytes = new Uint8Array(value); } catch { return [ctx.stylize('(detached)', 'special')]; }
    if (value.detached) return [ctx.stylize('(detached)', 'special')];
    const count = Math.min(Math.max(0, ctx.maxArrayLength), bytes.length);
    let hex = '';
    for (let i = 0; i < count; i++) hex += (i ? ' ' : '') + bytes[i].toString(16).padStart(2, '0');
    const left = bytes.length - count;
    if (left > 0) hex += ` ... ${left} more byte${left > 1 ? 's' : ''}`;
    return [`${ctx.stylize('[Uint8Contents]', 'special')}: <${hex}>`];
}

/// The elements of a Set, or of what an iterator still gives.
function formatList(ctx, values, size, depth) {
    const count = Math.min(Math.max(0, ctx.maxArrayLength), size), out = [];
    ctx.indentationLvl += 2;
    if (count > 0) for (const v of values) {
        out.push(formatValue(ctx, v, depth));
        if (out.length >= count) break;
    }
    if (size > count) out.push(moreItems(size - count));
    ctx.indentationLvl -= 2;
    return out;
}
function formatMap(ctx, entries, size, depth) {
    const count = Math.min(Math.max(0, ctx.maxArrayLength), size), out = [];
    ctx.indentationLvl += 2;
    if (count > 0) for (const [k, v] of entries) {
        out.push(`${formatValue(ctx, k, depth)} => ${formatValue(ctx, v, depth)}`);
        if (out.length >= count) break;
    }
    if (size > count) out.push(moreItems(size - count));
    ctx.indentationLvl -= 2;
    return out;
}
function formatPairs(ctx, list, depth) {
    const size = list.length / 2, count = Math.min(Math.max(0, ctx.maxArrayLength), size), out = [];
    ctx.indentationLvl += 2;
    for (let i = 0; i < count; i++) out.push(onOneLine(ctx, [formatValue(ctx, list[2 * i], depth), formatValue(ctx, list[2 * i + 1], depth)], '', ['[', ']'], true, depth));
    ctx.indentationLvl -= 2;
    if (size > count) out.push(moreItems(size - count));
    return out;
}

function formatPromise(ctx, value, depth) {
    const [state, result] = native.promiseState(value);
    if (state === 0) return [ctx.stylize('<pending>', 'special')];
    ctx.indentationLvl += 2;
    const text = formatValue(ctx, result, depth);
    ctx.indentationLvl -= 2;
    return [state === 2 ? `${ctx.stylize('<rejected>', 'special')} ${text}` : text];
}

function formatNamespace(ctx, value, depth, keys) {
    const out = [];
    for (const k of keys.filter((k) => typeof k === 'string').sort().concat(keys.filter((k) => typeof k !== 'string'))) {
        // A binding that has no value yet throws when it is read.
        try { out.push(formatProperty(ctx, { [k]: value[k] }, depth, k, false)); }
        catch { out.push(`${formatKey(ctx, k, true)}: ${ctx.stylize('<uninitialized>', 'special')}`); }
    }
    keys.length = 0;
    return out;
}

/// The own names and symbols of an object, those that cannot be listed with `showHidden` only; `bare`: without its indices.
function keysOf(ctx, value, bare) {
    return names(value, ctx.showHidden, bare);
}

const noEntries = () => [];
const iteratorOf = Symbol.iterator;

function formatRaw(ctx, value, what, depth, inTyped) {
    const name = constructorName(value, ctx, depth);
    let tag = value[Symbol.toStringTag];
    // (An own tag is listed with the other properties.)
    if (typeof tag !== 'string' || (tag !== '' && (ctx.showHidden ? hasOwn : isEnumerable).call(value, Symbol.toStringTag))) tag = '';
    let base = '', open = '{', close = '}', keys, entries = noEntries, isArray = false;

    // What its classes give it, which `showHidden` lists as well.
    const more = ctx.showHidden && (ctx.depth === null || depth <= ctx.depth) ? inheritedOf(ctx, value, depth) : undefined;

    // (What an iterable is shown as, only when it can be walked: a Map with no `Symbol.iterator` is an object.)
    const walks = value[iteratorOf] || name === null;
    if (what === 1 && walks) {
        isArray = true;
        keys = keysOf(ctx, value, true);
        open = `${name !== 'Array' || tag !== '' ? prefixOf(name, tag, 'Array', `(${value.length})`) : ''}[`;
        close = ']';
        if (value.length === 0 && keys.length === 0) return `${open}]`;
        entries = formatArray;
    } else if ((what === 12 || what === 11) && walks) {
        const C = what === 12 ? Set : Map, size = (what === 12 ? setSize : mapSize).call(value);
        const prefix = prefixOf(name, tag, C.name, `(${size})`);
        keys = keysOf(ctx, value, false);
        if (size === 0 && keys.length === 0) return `${prefix}{}`;
        open = `${prefix}{`;
        const walk = name !== null ? value : C.prototype[iteratorOf].call(value);
        entries = what === 12 ? (c, v, d) => formatList(c, walk, size, d) : (c, v, d) => formatMap(c, walk, size, d);
    } else if (what === 17 && walks) {
        isArray = true;
        keys = keysOf(ctx, value, true);
        const length = typedLength.call(value);
        open = `${prefixOf(name, tag, name === null ? typedTag.call(value) : '', `(${length})`)}[`;
        close = ']';
        if (length === 0 && keys.length === 0 && !ctx.showHidden) return `${open}]`;
        entries = (c, v, d) => formatTyped(c, v, d, length);
    } else if ((what === 24 || what === 25) && walks) {
        keys = keysOf(ctx, value, false);
        const type = what === 24 ? 'Map' : 'Set', list = rest(value);
        const shown = tag === `${type} Iterator` ? tag : `${tag !== '' ? `${tag}] [` : ''}${type} Iterator`;
        open = `[${list.pairs ? shown.replace(/ Iterator$/, ' Entries') : shown}] {`;
        entries = list.pairs ? (c, v, d) => formatPairs(c, list, d) : (c, v, d) => formatList(c, list, list.length, d);
    } else {
        keys = keysOf(ctx, value, false);
        if (what === 3 || (what === 0 && name !== 'Object' && value instanceof Error)) {
            base = formatError(ctx, value, name, tag, keys);
            if (keys.length === 0) return base;
        } else if (what === 0 || what > 19) {
            if (what === 21) open = '[Arguments] {';
            else if (what === 23) return formatBuffer(ctx, value, name, tag, keys, 'SharedArrayBuffer', depth, inTyped);
            else if (tag === 'Module' && isNamespace(value)) {
                open = 'Module <[Object: null prototype] {}> [Module] {';  // (as Bun)
                entries = (c, v, d) => formatNamespace(c, v, d, keys);
            } else if (name !== 'Object' || tag !== '') open = `${prefixOf(name, tag, 'Object')}{`;
            if (keys.length === 0 && more === undefined) return `${open}}`;
        } else if (what === 2) {
            base = functionBase(value, name, tag);
            if (keys.length === 0) return ctx.stylize(base, 'special');
        } else if (what === 10) {
            base = RegExp.prototype.toString.call(name !== null ? value : new RegExp(value));
            const prefix = prefixOf(name, tag, 'RegExp');
            if (prefix !== 'RegExp ') base = prefix + base;
            if (keys.length === 0 || (depth > ctx.depth && ctx.depth !== null)) return ctx.stylize(base, 'regexp');
        } else if (what === 9) {
            const time = Date.prototype.getTime.call(value), prefix = prefixOf(name, tag, 'Date');
            base = time !== time ? Date.prototype.toString.call(value) : Date.prototype.toISOString.call(value);
            if (prefix !== 'Date ') base = prefix + base;
            if (keys.length === 0) return ctx.stylize(base, 'date');
        } else if (what === 16) {
            return formatBuffer(ctx, value, name, tag, keys, 'ArrayBuffer', depth, inTyped);
        } else if (what === 18) {
            open = `${prefixOf(name, tag, 'DataView')}{`;
            keys.unshift('byteLength', 'byteOffset', 'buffer');
        } else if (what === 15) {
            open = `${prefixOf(name, tag, 'Promise')}{`;
            entries = formatPromise;
        } else if (what === 13 || what === 14) {
            open = `${prefixOf(name, tag, kindNames[what])}{`;
            entries = (c) => [c.stylize('<items unknown>', 'special')];
        } else if (what >= 4 && what <= 8) {
            const type = kindNames[what], prim = globalThis[type].prototype.valueOf.call(value);
            if (what === 6) keys = names(value, ctx.showHidden, true);
            base = `[${type}${type !== name ? ` (${name === null ? 'null prototype' : name})` : ''}: ${formatPrimitive(plain, prim, ctx)}]`;
            if (tag !== '' && tag !== name) base += ` [${tag}]`;
            if (keys.length === 0) return ctx.stylize(base, type.toLowerCase());
        } else {
            open = `${prefixOf(name, tag, 'Object')}{`;
            if (keys.length === 0) return `${open}}`;
        }
    }
    if (depth > ctx.depth && ctx.depth !== null)
        return ctx.stylize(`[${name === null ? prefixOf(name, tag, isArray ? 'Array' : 'Object').slice(1, -2) : prefixOf(name, tag, 'Object').slice(0, -1)}]`, 'special');
    return formatInside(ctx, value, depth, base, open, close, entries, keys, isArray, more);
}

function isNamespace(value) { return require('node/util_types').isModuleNamespaceObject(value); }

function formatBuffer(ctx, value, name, tag, keys, type, depth, inTyped) {
    const prefix = prefixOf(name, tag, type);
    if (inTyped && keys.length === 0) return `${prefix}{ [byteLength]: ${formatNumber(ctx.stylize, value.byteLength, false)} }`;
    keys.unshift('byteLength');
    if (depth > ctx.depth && ctx.depth !== null) return ctx.stylize(`[${prefix.slice(0, -1)}]`, 'special');
    return formatInside(ctx, value, depth, '', `${prefix}{`, '}', inTyped ? noEntries : formatBytes, keys, false);
}

function formatInside(ctx, value, depth, base, open, close, entries, keys, isArray, more) {
    depth++;
    ctx.seen.push(value);
    ctx.currentDepth = depth;
    const indentation = ctx.indentationLvl;
    let out;
    try {
        out = entries(ctx, value, depth);
        for (let i = 0; i < keys.length; i++) out.push(formatProperty(ctx, value, depth, keys[i], isArray ? 2 : false));
        if (more !== undefined) out.push(...more);
    } catch (e) {
        // Too deep for the stack: what was reached is shown.
        if (!(e instanceof RangeError) || !/call stack/i.test(e.message)) throw e;
        ctx.seen.pop();
        ctx.indentationLvl = indentation;
        return ctx.stylize('[Object: Inspection interrupted prematurely. Maximum call stack size exceeded.]', 'special');
    }
    if (ctx.circular !== undefined) {
        const i = ctx.circular.get(value);
        if (i !== undefined) {
            const ref = ctx.stylize(`<ref *${i}>`, 'special');
            if (ctx.compact !== true) base = base === '' ? ref : `${ref} ${base}`;
            else open = `${ref} ${open}`;
        }
    }
    ctx.seen.pop();
    if (ctx.sorted) {
        const order = ctx.sorted === true ? undefined : ctx.sorted;
        if (!isArray) out.sort(order);
        else if (keys.length > 1) out.push(...out.splice(out.length - keys.length).sort(order));
    }
    const text = onOneLine(ctx, out, base, [open, close], isArray, depth, value);
    // A text that grows without end: what comes is shown by its name only.
    const budget = ctx.budget;
    if ((budget[indentation] = (budget[indentation] || 0) + text.length) > 2 ** 27) ctx.depth = -1;
    return text;
}

const nameRe = /^[a-zA-Z_][a-zA-Z_0-9]*$/;
const escapedKeyRe = /[\x00-\x1f\x27\x5c\x7f-\x9f]/g;
function formatKey(ctx, key, enumerable) {
    if (typeof key === 'symbol') {
        const text = symbolToString(key).replace(escapedKeyRe, (c) => escapeIn(c, "'"));
        return enumerable ? ctx.stylize(text, 'symbol') : `[${ctx.stylize(text, 'symbol')}]`;
    }
    if (key === '__proto__') return "['__proto__']";
    if (!enumerable) return `[${key.replace(escapedKeyRe, (c) => escapeIn(c, "'"))}]`;
    return nameRe.test(key) ? ctx.stylize(key, 'name') : ctx.stylize(quote(key), 'string');
}

/// `inArray`: true for an element, which has no name; 2 for another property of an array.
function formatProperty(ctx, value, depth, key, inArray) {
    let text, gap = ' ';
    const desc = Object.getOwnPropertyDescriptor(value, key) || { value: value[key], enumerable: false };
    if (desc.value !== undefined) {
        const in_ = ctx.compact !== true || inArray ? 2 : 3;
        ctx.indentationLvl += in_;
        text = formatValue(ctx, desc.value, depth);
        if (in_ === 3 && ctx.breakLength < widthOf(text, ctx.colors)) gap = `\n${spaces(ctx.indentationLvl)}`;
        ctx.indentationLvl -= in_;
    } else if (desc.get !== undefined) {
        const label = desc.set !== undefined ? 'Getter/Setter' : 'Getter', paint = ctx.stylize;
        if (ctx.getters && (ctx.getters === true || (ctx.getters === 'get' && desc.set === undefined) || (ctx.getters === 'set' && desc.set !== undefined))) {
            try {
                const got = desc.get.call(value);
                ctx.indentationLvl += 2;
                if (got === null) text = `${paint(`[${label}:`, 'special')} ${paint('null', 'null')}${paint(']', 'special')}`;
                else if (typeof got === 'object') text = `${paint(`[${label}]`, 'special')} ${formatValue(ctx, got, depth)}`;
                else text = `${paint(`[${label}:`, 'special')} ${formatPrimitive(paint, got, ctx)}${paint(']', 'special')}`;
                ctx.indentationLvl -= 2;
            } catch (e) {
                text = `${paint(`[${label}:`, 'special')} <Inspection threw (${e.message})>${paint(']', 'special')}`;
            }
        } else {
            text = paint(`[${label}]`, 'special');
        }
    } else {
        text = desc.set !== undefined ? ctx.stylize('[Setter]', 'special') : ctx.stylize('undefined', 'undefined');
    }
    return inArray === true ? text : `${formatKey(ctx, key, desc.enumerable)}:${gap}${text}`;
}

/// Node's groupArrayElements: more than six entries of an array go into aligned columns when they are short and of
/// similar length.
function inColumns(ctx, output, value) {
    let total = 0, longest = 0;
    const count = ctx.maxArrayLength < output.length ? output.length - 1 : output.length;  // (without "... more items")
    const widths = new Array(count);
    for (let i = 0; i < count; i++) {
        const w = widthOf(output[i], ctx.colors);
        widths[i] = w;
        total += w + 2;
        if (longest < w) longest = w;
    }
    const column = longest + 2;
    if (column * 3 + ctx.indentationLvl >= ctx.breakLength || (total / column <= 5 && longest > 6)) return output;
    const biased = Math.max(column - 3 - Math.sqrt(column - total / output.length), 1);
    const columns = Math.min(Math.round(Math.sqrt(2.5 * biased * count) / biased), Math.floor((ctx.breakLength - ctx.indentationLvl) / column), ctx.compact * 4, 15);
    if (columns <= 1) return output;
    const lines = [], room = [];
    for (let i = 0; i < columns; i++) {
        let w = 0;
        for (let j = i; j < count; j += columns) if (widths[j] > w) w = widths[j];
        room.push(w + 2);
    }
    let numbers = true;
    if (value !== undefined)
        for (let i = 0; i < output.length && numbers; i++) numbers = typeof value[i] === 'number' || typeof value[i] === 'bigint';
    for (let i = 0; i < count; i += columns) {
        const last = Math.min(i + columns, count) - 1;
        let line = '';
        for (let j = i; j < last; j++) {
            const text = `${output[j]}, `, space = spaces(room[j - i] - widths[j] - 2);
            line += numbers ? space + text : text + space;
        }
        line += numbers ? spaces(room[last - i] - 2 - widths[last]) + output[last] : output[last];
        lines.push(line);
    }
    if (count < output.length) lines.push(output[count]);
    return lines;
}

function fits(ctx, output, start, base) {
    let total = output.length + start;
    if (total + output.length > ctx.breakLength) return false;
    for (let i = 0; i < output.length; i++) {
        total += ctx.colors ? output[i].replace(colorCodes, '').length : output[i].length;
        if (total > ctx.breakLength) return false;
    }
    return base === '' || !base.includes('\n');
}

/// Node's reduceToSingleString: the parts between the braces, on one line when they are short and, with a number for `compact`,
/// that many levels deep at most.
function onOneLine(ctx, output, base, braces, isArray, depth, value) {
    const [open, close] = braces, before = base ? `${base} ` : '';
    if (ctx.compact === true) {
        if (fits(ctx, output, 0, base)) return `${open}${base ? ` ${base}` : ''} ${output.join(', ')} ${close}`;
        const indentation = `\n${spaces(ctx.indentationLvl)}`;
        return `${open}${base === '' && open.length === 1 ? ' ' : `${base ? ` ${base}` : ''}\n${indentation}  `}${output.join(`,${indentation}  `)} ${close}`;
    }
    if (typeof ctx.compact === 'number' && ctx.compact >= 1) {
        const count = output.length;
        if (isArray && count > 6) output = inColumns(ctx, output, value);
        if (ctx.currentDepth - depth < ctx.compact && count === output.length &&
            fits(ctx, output, count + ctx.indentationLvl + open.length + base.length + 10, base)) {
            const joined = output.join(', ');
            if (!joined.includes('\n')) return `${before}${open} ${joined} ${close}`;
        }
    }
    const indentation = `\n${spaces(ctx.indentationLvl)}`;
    return `${before}${open}${indentation}  ${output.join(`,${indentation}  `)}${indentation}${close}`;
}

function inspect(value, opts) {
    const d = defaultOptions;
    const ctx = {
        budget: {}, indentationLvl: 0, seen: [], currentDepth: 0, circular: undefined, userOptions: undefined, stylize: plain,
        showHidden: d.showHidden, depth: d.depth, colors: d.colors, customInspect: d.customInspect, showProxy: d.showProxy,
        maxArrayLength: d.maxArrayLength, maxStringLength: d.maxStringLength, breakLength: d.breakLength, compact: d.compact,
        sorted: d.sorted, getters: d.getters, numericSeparator: d.numericSeparator,
    };
    if (arguments.length > 1) {
        // inspect(value, showHidden, depth, colors) of old
        if (arguments.length > 2) {
            if (arguments[2] !== undefined) ctx.depth = arguments[2];
            if (arguments.length > 3 && arguments[3] !== undefined) ctx.colors = arguments[3];
        }
        if (typeof opts === 'boolean') {
            ctx.showHidden = opts;
        } else if (opts) {
            for (const k of Object.keys(opts)) {
                if (hasOwn.call(d, k) || k === 'stylize') ctx[k] = opts[k];
                else ctx.userOptions = opts;  // (what a custom inspect function finds)
            }
        }
    }
    if (ctx.colors) ctx.stylize = colored;
    if (ctx.maxArrayLength === null) ctx.maxArrayLength = Infinity;
    if (ctx.maxStringLength === null) ctx.maxStringLength = Infinity;
    return formatValue(ctx, value, 0);
}
inspect.custom = customInspect;
Object.defineProperty(inspect, 'defaultOptions', {
    get() { return defaultOptions; },
    set(options) {
        if (options === null || typeof options !== 'object') throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('options', 'object', options);
        Object.assign(defaultOptions, options);
    },
    configurable: true, enumerable: true,
});
inspect.colors = colors;
inspect.styles = styles;

// ---- format: console.log's %s, %d, %i, %f, %j, %o, %O, %c ----

/// Whether `String(v)` would give what the engine gives, and not what the program wrote.
function toStringIsBuiltIn(v) {
    while (kind(v) === 19) if ((v = targetOf(v)) === null) return true;
    if (typeof v.toString !== 'function') return true;
    if (hasOwn.call(v, 'toString')) return false;
    let at = v;
    do at = Object.getPrototypeOf(at); while (!hasOwn.call(at, 'toString'));
    const d = Object.getOwnPropertyDescriptor(at, 'constructor');
    if (d === undefined || typeof d.value !== 'function') return false;
    const { name } = d.value;
    return isBuiltIn(name) && name !== 'URL' && name !== 'URLSearchParams' && name !== 'Buffer';
}

function toJSON(v) {
    try { return JSON.stringify(v); } catch (e) {
        if (/circular|cyclic/i.test(e.message)) return '[Circular]';
        throw e;
    }
}

function formatWithOptions(opts, ...args) {
    if (opts === null || typeof opts !== 'object') throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('inspectOptions', 'object', opts);
    return formatArgs(opts, args);
}
function format(...args) { return formatArgs(undefined, args); }
/// A format in its parts: the letters that take an argument, what is before each, and what is after the last one.
const formats = new Map();
function partsOf(text) {
    let parts = formats.get(text);
    if (parts !== undefined) return parts;
    const letters = [], before = [];
    let rest = '', last = 0;
    for (let p = text.indexOf('%'); p >= 0 && p < text.length - 1; p = text.indexOf('%', p + 2)) {
        const c = text[p + 1];
        if (c === '%') {
            rest += text.slice(last, p + 1);
        } else if ('sdifjoOc'.includes(c)) {
            letters.push(c);
            before.push(rest + text.slice(last, p));
            rest = '';
        } else {
            continue;
        }
        last = p + 2;
    }
    parts = { letters, before, rest: rest + text.slice(last) };
    // (The formats of a program are few and short; one that it makes anew each time is not worth its memory.)
    if (text.length <= 200) {
        if (formats.size === 200) formats.clear();
        formats.set(text, parts);
    }
    return parts;
}
function formatNumeric(v, turn, separate) {
    return typeof v === 'bigint' ? formatBigInt(plain, v, separate) : formatNumber(plain, typeof v === 'symbol' ? NaN : turn(v), separate);
}
function formatArgs(opts, args) {
    const first = args[0];
    let a = 0, out = '', join = '';
    if (typeof first === 'string') {
        if (args.length === 1) return first;
        a = 1;
        join = ' ';
        if (!first.includes('%')) {
            out = first;
        } else {
            const separate = opts !== undefined && opts.numericSeparator !== undefined ? opts.numericSeparator : defaultOptions.numericSeparator;
            const { letters, before, rest } = partsOf(first);
            for (let i = 0; i < letters.length; i++) {
                const c = letters[i];
                let s;
                if (a === args.length) {
                    s = '%' + c;
                } else {
                    const v = args[a++];
                    switch (c) {
                        case 's':
                            if (typeof v === 'string') s = v;
                            else if (typeof v === 'number' || typeof v === 'bigint') s = formatNumeric(v, Number, separate);
                            else if (typeof v !== 'object' || v === null || !toStringIsBuiltIn(v)) s = String(v);
                            else s = inspect(v, { ...opts, depth: 0, colors: false, compact: 3 });
                            break;
                        case 'd': s = formatNumeric(v, Number, separate); break;
                        case 'i': s = formatNumeric(v, parseInt, separate); break;
                        case 'f': s = typeof v === 'symbol' ? 'NaN' : formatNumber(plain, parseFloat(v), separate); break;
                        case 'j': s = toJSON(v); break;
                        case 'o': s = inspect(v, { ...opts, showHidden: true, showProxy: true, depth: 4 }); break;
                        case 'O': s = inspect(v, opts); break;
                        case 'c': s = ''; break;
                    }
                }
                out += before[i] + s;
            }
            out += rest;
        }
    }
    for (; a < args.length; a++) {
        const v = args[a];
        if (typeof v === 'string') out += join + v;
        else if (typeof v === 'number' && opts === undefined && !defaultOptions.colors) out += join + formatNumber(plain, v, defaultOptions.numericSeparator);
        else out += join + inspect(v, opts);
        join = ' ';
    }
    return out;
}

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

/// The stack of an error, with its name and message before it when they are not there.
function plainStack(err) {
    const stack = typeof err.stack === 'string' && err.stack ? err.stack : Error.prototype.toString.call(err);
    const name = err.name || 'Error', message = err.message;
    return !stack.startsWith(name) && !(message && stack.includes(message)) ? `${name}: ${message}\n${stack}` : stack;
}

function formatUncaught(e) {
    const bun = require('internal/bun_inspect');
    if (!isError(e)) return `error: ${typeof e === 'string' ? e : bun.inspect(e)}\n${typeof e === 'string' ? e : bun.inspect(e)}`;
    // Bun's BuildMessage and ResolveMessage have a form of their own.
    if (e[Symbol.toStringTag] === 'BuildMessage' || e[Symbol.toStringTag] === 'ResolveMessage') return require('internal/messages').print(e);
    const lines = userFrames(plainStack(e)).split('\n');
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
    const extra = (native.kinds.names(e, false, false) || Reflect.ownKeys(e)).filter((k) => k !== 'stack' && k !== 'message' && k !== 'name');
    if (extra.includes('code')) extra.splice(extra.indexOf('code'), 1);
    if (hasOwn.call(e, 'code')) extra.push('code');  // shown when it cannot be listed, too
    const names = extra.map((k) => (typeof k === 'symbol' ? `[${k.toString()}]` : k));
    const width = Math.max(0, ...names.map((k) => k.length));
    if (extra.length) out += '\n' + extra.map((k, i) => ` ${names[i].padStart(width)}: ${bun.inspect(e[k])}`).join(',\n') + '\n';
    if (frames.length) out += '\n' + frames.join('\n');
    return sourceExcerpt(frames) + out;
}

module.exports = { inspect, format, formatWithOptions, formatError: formatUncaught, sourceExcerpt };
