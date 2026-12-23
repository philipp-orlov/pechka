// How bun:test and vitest print a value: Bun's own form (snapshots and the diffs of toEqual) and pretty-format's, which
// Jest and Vitest use for theirs; and the diff of two texts.
'use strict';

/// Values in messages as Bun's formatter shows them.
const fmt = (v) => require('internal/bun_inspect').inspect(v);

const kAsymmetric = Symbol('asymmetric');
const isObject = (v) => v !== null && typeof v === 'object';
const isDomNode = (v) => isObject(v) && typeof v.nodeType === 'number' && typeof v.nodeName === 'string' && typeof v.isEqualNode === 'function';
const isElement = (v) => isObject(v) && (v.$$typeof === Symbol.for('react.element') || v.$$typeof === Symbol.for('react.transitional.element'));
const isTestElement = (v) => isObject(v) && v.$$typeof === Symbol.for('react.test.json');

function nameOf(v) {
    const proto = Object.getPrototypeOf(v);
    return proto !== null && typeof proto.constructor === 'function' && proto.constructor.name ? proto.constructor.name : 'Object';
}
/// The own enumerable keys, sorted; Bun sorts the symbols among them.
function keysOf(v, bun) {
    const symbols = Object.getOwnPropertySymbols(v).filter((s) => Object.prototype.propertyIsEnumerable.call(v, s));
    if (!bun) return Object.keys(v).sort().concat(symbols);
    const text = (k) => (typeof k === 'symbol' ? k.description || '' : k);
    return Object.keys(v).concat(symbols).sort((a, b) => (text(a) < text(b) ? -1 : text(a) > text(b) ? 1 : 0));
}

// ---- markup: DOM nodes and React elements ----
const kShadow = 'ShadowRoot';
function childList(children, out = []) {
    if (Array.isArray(children)) for (const c of children) childList(c, out);
    else if (children !== undefined && children !== null && children !== false && children !== true && children !== '') out.push(children);
    return out;
}
function elementName(type) {
    if (typeof type === 'string') return type;
    if (typeof type === 'function') return type.displayName || type.name || 'Unknown';
    if (type === Symbol.for('react.fragment')) return 'React.Fragment';
    if (type === Symbol.for('react.suspense')) return 'React.Suspense';
    if (isObject(type)) {
        if (type.$$typeof === Symbol.for('react.provider')) return 'Context.Provider';
        if (type.$$typeof === Symbol.for('react.context')) return type._context ? 'Context.Consumer' : 'Context.Provider';
        const inner = type.render || type.type, kind = type.render ? 'ForwardRef' : 'Memo';
        if (type.displayName) return type.displayName;
        const name = isObject(inner) || typeof inner === 'function' ? inner.displayName || inner.name || '' : '';
        return name === '' ? kind : `${kind}(${name})`;
    }
    return 'UNDEFINED';
}
/// `props`: [name, value] pairs. `bun`: Bun 1.4's form of an element, attributes without braces on the line of the name.
function markup(p, name, props, children, indent, seen) {
    const inner = indent + '  ';
    let out = '<' + name;
    for (const [k, v] of props) {
        const text = p.print(v, inner + '  ', seen);
        if (p.bun) out += ` ${k}=${text}`;
        else out += `\n${inner}${k}=${typeof v === 'string' ? text : text.includes('\n') ? `{\n${inner}  ${text}\n${inner}}` : `{${text}}`}`;
    }
    const closed = props.length !== 0 && !p.bun ? '\n' + indent : '';
    if (children.length === 0) return out + (closed || ' ') + '/>';
    return `${out}${closed}>\n${children.map((c) => inner + (typeof c === 'string' ? c : p.print(c, inner, seen))).join('\n')}\n${indent}</${name}>`;
}
const escapeHtml = (s) => s.replace(/</g, '&lt;').replace(/>/g, '&gt;');
function printMarkup(p, v, indent, seen) {
    if (isDomNode(v)) {
        if (v.nodeType === 3) return escapeHtml(v.data);
        if (v.nodeType === 8) return `<!--${escapeHtml(v.data)}-->`;
        const children = [...(v.childNodes || [])].filter((c) => c.nodeType !== 3 || c.data.trim() !== '').map((c) => printMarkup(p, c, indent + '  ', seen));
        if (v.nodeType === 11 || v.nodeType === 9) return markup(p, v.nodeType === 9 ? 'Document' : v.host ? kShadow : 'DocumentFragment', [], children, indent, seen);
        const props = [...v.attributes].map((a) => [a.name, a.value]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
        return markup({ ...p, bun: false }, v.tagName.toLowerCase(), props, children, indent, seen);
    }
    const test = isTestElement(v);
    const props = Object.entries(v.props || {}).filter(([k, x]) => k !== 'children' && x !== undefined).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    if (!test && v.key !== null && v.key !== undefined) props.unshift(['key', v.key]);
    const children = childList(test ? v.children : v.props.children).map((c) => (typeof c === 'number' ? String(c) : typeof c === 'string' && !p.bun ? escapeHtml(c) : c));
    return markup(p, test ? v.type : elementName(v.type), props, children, indent, seen);
}

// ---- the serializers a program adds ----
const serializers = [];

function bySerializer(p, plugin, v, indent, seen) {
    const print = (x, config, indentation = indent, depth = 0, refs = seen) => p.print(x, indentation, refs);
    if (typeof plugin.serialize === 'function') {
        const config = { indent: '  ', spacingInner: '\n', spacingOuter: '\n', min: false, plugins: serializers, maxDepth: Infinity, maxWidth: Infinity, escapeString: false,
            escapeRegex: !p.bun, printFunctionName: p.bun, printBasicPrototype: false, callToJSON: true, highlight: false,
            colors: { comment: { open: '', close: '' }, content: { open: '', close: '' }, prop: { open: '', close: '' }, tag: { open: '', close: '' }, value: { open: '', close: '' } } };
        return String(plugin.serialize(v, config, indent, indent.length / 2, seen, print));
    }
    return String(plugin.print(v, (x) => p.print(x, indent, seen), (text) => text.replace(/^/gm, indent + '  '), { edgeSpacing: '\n', min: false, spacing: '\n' }, {}));
}

// ---- the two printers ----
const kLanguageObjects = new Set(['Object', 'String', 'Number', 'Boolean', 'Array', 'Map', 'Set', 'ArrayBuffer', 'Function']);
function isPlatformObject(v) {
    const name = nameOf(v);
    return !kLanguageObjects.has(name) && !ArrayBuffer.isView(v) && typeof globalThis[name] === 'function' && Object.getPrototypeOf(v) === globalThis[name].prototype;
}
class Printer {
    constructor(bun, quirks) { this.bun = bun; this.quirks = quirks; }
    print(v, indent, seen) {
        const bun = this.bun;
        for (const s of serializers) if (s.test(v)) return bySerializer(this, s, v, indent, seen);
        // (Bun puts a string of more lines, a Map and a Set in a snapshot on lines of their own.)
        if (typeof v === 'string') return this.quirks && v.includes('\n') ? `\n"${v}"\n` : `"${v}"`;
        if (typeof v === 'bigint') return `${v}n`;
        if (typeof v === 'symbol') return v.toString();
        if (typeof v === 'function') {
            if (v._isMockFunction === true) return bun ? '[class Function]' : this.mock(v, indent, seen);
            return bun ? fmt(v) : '[Function]';
        }
        if (!isObject(v)) return Object.is(v, -0) ? '-0' : String(v);
        if (seen.includes(v)) return '[Circular]';
        const next = seen.concat([v]);
        const asymmetric = v[kAsymmetric];
        if (asymmetric !== undefined) return this.asymmetric(asymmetric, indent, next);
        if (v instanceof Date) return Number.isNaN(v.getTime()) ? (bun ? 'Invalid Date' : 'Date { NaN }') : v.toISOString();
        if (v instanceof RegExp) return bun ? String(v) : String(v).replace(/[$()*+.?[\\\]^{|}]/g, '\\$&');
        if (v instanceof Error) return v.message === '' ? `[${v.name}]` : `[${v.name}: ${v.message}]`;
        if (isDomNode(v) || isElement(v) || isTestElement(v)) return printMarkup(this, v, indent, seen);
        if (Buffer.isBuffer(v) || (!bun && typeof v.toJSON === 'function')) return this.print(v.toJSON(), indent, next);
        if (this.quirks && Object.prototype.toString.call(v) === '[object Arguments]') return JSON.stringify(v, null, indent.length / 2);
        // (A class of the platform has no properties of its own in Bun.)
        if (isPlatformObject(v)) return nameOf(v) + ' {}';
        const inner = indent + '  ';
        const list = (head, open, items, close) => (items.length === 0 ? `${head}${open}${close}` : `${head}${open}\n${items.map((x) => `${inner}${x},`).join('\n')}\n${indent}${close}`);
        const each = (values) => Array.from(values, (x) => this.print(x, inner, next));
        const tag = Object.prototype.toString.call(v);
        if (Array.isArray(v)) return list('', '[', each(v), ']');
        if (tag === '[object Arguments]' && !bun) return list('Arguments ', '[', each(v), ']');
        if (ArrayBuffer.isView(v) && !(v instanceof DataView)) return list(nameOf(v) + ' ', '[', each(v), ']');
        if (v instanceof ArrayBuffer) return list('ArrayBuffer ', '[', each(new Uint8Array(v)), ']');
        if (v instanceof Map || v instanceof Set) {
            const map = v instanceof Map;
            const items = map ? [...v].map(([k, x]) => `${this.print(k, inner, next)} => ${this.print(x, inner, next)}`) : each(v);
            const text = list(map ? 'Map ' : 'Set ', '{', items, '}');
            if (!this.quirks) return text;
            return (map ? '' : indent) + (v.size === 0 ? text : `\n${text}\n`);
        }
        if (bun && (v instanceof WeakMap || v instanceof WeakSet || v instanceof Promise)) return nameOf(v) + ' {}';
        const name = nameOf(v);
        const items = keysOf(v, bun).map((k) => `${typeof k === 'symbol' ? `${bun ? '[' : ''}${String(k)}${bun ? ']' : ''}` : `"${k}"`}: ${this.print(v[k], inner, next)}`);
        return list(name === 'Object' || Object.getPrototypeOf(v) === null ? '' : name + ' ', '{', items, '}');
    }
    /// An asymmetric matcher: its name and what it was made with.
    asymmetric({ name, sample, text, args }, indent, seen) {
        if (text !== undefined && sample === undefined) return text;
        if (this.quirks && name === 'ArrayContaining') return 'ExpectArrayContaining {}';
        if (this.quirks && name === 'ObjectContaining' && indent === '') return `${name} \n${this.print(sample, indent, seen)}\n`;
        if (args !== undefined) return `${name} ${this.print(args, indent, seen)}`.replace(/ \[\]$/, this.bun ? ' []' : '<>');
        return `${name} ${sample instanceof RegExp && !this.bun ? String(sample) : this.print(sample, indent, seen)}`;
    }
    mock(fn, indent, seen) {
        const name = fn.getMockName();
        const head = `[MockFunction${name === '' || name === 'vi.fn()' || name === 'jest.fn()' ? '' : ' ' + name}]`;
        const { calls, results } = fn.mock;
        return calls.length === 0 ? head : `${head} ${this.print({ calls, results }, indent, seen)}`;
    }
}
const kBun = new Printer(true, false), kSnapshot = new Printer(true, true), kPretty = new Printer(false, false);

/// A value as Bun's messages and diffs show it.
const printBun = (v) => kBun.print(v, '', []);
/// A value as a snapshot of the format 'bun', 'jest' or 'vitest' holds it. One of more lines starts and ends on a line of
/// its own.
function snapshotText(v, format) {
    const text = (format === 'bun' ? kSnapshot : kPretty).print(v, '', []);
    if (format === 'bun') return /^(?:ObjectContaining )?\n[^]*\n$/.test(text) || !text.includes('\n') || isElement(v) ? text : `\n${text}\n`;
    return text.includes('\n') ? `\n${text}\n` : text;
}
const prettyFormat = (v) => kPretty.print(v, '', []);

// A diff shows both texts whole; the changes of a very long one with some lines around them.
const kWholeDiff = 1000, kContext = 5;
/// The lines of two texts, as bun test prints their diff.
function lineDiff(expected, received) {
    const a = expected.split('\n'), b = received.split('\n');
    // Longest common subsequence, then the edit script.
    const n = a.length, m = b.length;
    const lcs = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    const ops = [];  // [kind, text, aLine, bLine]
    let i = 0, j = 0;
    while (i < n || j < m) {
        if (i < n && j < m && a[i] === b[j]) { ops.push([' ', a[i], i, j]); i++; j++; }
        else if (j < m && (i === n || lcs[i][j + 1] > lcs[i + 1][j])) { ops.push(['+', b[j], i, j]); j++; }
        else { ops.push(['-', a[i], i, j]); i++; }
    }
    const removed = ops.filter((o) => o[0] === '-').length, added = ops.filter((o) => o[0] === '+').length;
    const out = [];
    let end = 0;  // what is printed already
    if (ops.length <= kWholeDiff) { out.push(...ops.map((o) => `${o[0]} ${o[1]}`)); end = ops.length; }
    for (let k = end; k < ops.length; k++) {
        if (ops[k][0] === ' ') continue;
        const start = Math.max(end, k - kContext);
        for (end = k + 1; end < ops.length && ops.slice(end, end + 2 * kContext).some((o) => o[0] !== ' ');) end++;
        end = Math.min(end + kContext, ops.length);
        const hunk = ops.slice(start, end);
        out.push(`@@ -${hunk[0][2] + 1},${hunk.filter((o) => o[0] !== '+').length} +${hunk[0][3] + 1},${hunk.filter((o) => o[0] !== '-').length} @@`);
        for (const o of hunk) out.push(`${o[0]} ${o[1]}`);
        k = end - 1;
    }
    return `${out.join('\n')}\n\n- Expected  - ${removed}\n+ Received  + ${added}`;
}
/// Two texts: side by side when each is one line, else their diff.
function compared(expected, received) {
    return expected.includes('\n') || received.includes('\n') ? lineDiff(expected, received) : `Expected: ${expected}\nReceived: ${received}`;
}

/// A value on one line, for a title: as Bun prints it, or as Vitest does with `limit`, which leaves out what goes beyond it.
function oneLine(v, limit = Infinity, seen = []) {
    const vitest = limit !== Infinity;
    if (typeof v === 'string') {
        if (!vitest) return JSON.stringify(v);
        return `'${v.length > limit - 2 ? v.slice(0, limit - 3) + '…' : v}'`.replace(/\n/g, '\\n');
    }
    if (!isObject(v) || v[kAsymmetric] !== undefined) return printBun(v);
    if (seen.includes(v)) return '[Circular]';
    const array = Array.isArray(v), name = array ? 'Array' : nameOf(v);
    if (!array && Object.prototype.toString.call(v) !== '[object Object]') return printBun(v).replace(/\s*\n\s*/g, ' ');
    const next = seen.concat([v]), keys = Object.keys(v);
    const items = array ? Array.from(v, (x) => oneLine(x, limit, next)) : keys.map((k) => `${/^[\w$]+$/.test(k) ? k : JSON.stringify(k)}: ${oneLine(v[k], limit, next)}`);
    let n = 0, size = 4;
    while (n < items.length && size + items[n].length + 2 + (n + 1 < items.length ? 5 : 0) <= limit) size += items[n++].length + 2;
    const shown = n === items.length ? items : [...items.slice(0, n), `…(${items.length - n})`];
    const [open, close] = array ? '[]' : '{}';
    return `${name === 'Object' || name === 'Array' ? '' : name + ' '}${open}${shown.length === 0 ? '' : ` ${shown.join(', ')} `}${close}`;
}

module.exports = { fmt, oneLine, kAsymmetric, isDomNode, serializers, printBun, prettyFormat, snapshotText, lineDiff, compared };
