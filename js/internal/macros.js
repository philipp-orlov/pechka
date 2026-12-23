// Macros (import ... with { type: "macro" }): a call of a macro is run when its file is loaded, and its result takes
// the call's place in the source as a literal. The import itself goes: the name is no binding of the module.
'use strict';

const { makeError } = require('internal/errors');

const registered = new Map();
/// Bun.registerMacro: Bun's transpiler registers the macros of a file by a number; nothing reads them here.
function registerMacro(id, macro) {
    if (typeof id !== 'number') throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'id must be a number');
    if (typeof macro !== 'function') throw new Error('Macro must be a function');
    if (!(id >= 1)) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Internal error registering macros: invalid id');
    registered.set(Math.floor(id), macro);
}

/// The source with each string, template, comment and regular expression as spaces: what is left is code, at the same places.
function mask(s) {
    const out = [];
    const n = s.length;
    let i = 0, last = 0, code = '';
    const blank = (to) => { out.push(s.slice(last, i), s.slice(i, to).replace(/[^\n]/g, ' ')); last = i = to; };
    while (i < n) {
        const c = s.charCodeAt(i);
        if (c === 34 || c === 39 || c === 96) {
            let j = i + 1, depth = 0;
            for (; j < n; j++) {
                const d = s.charCodeAt(j);
                if (d === 92) j++;
                else if (c === 96 && d === 36 && s.charCodeAt(j + 1) === 123) depth++;
                else if (c === 96 && d === 125 && depth > 0) depth--;
                else if (d === c && depth === 0) break;
                else if (d === 10 && c !== 96) break;
            }
            blank(Math.min(j + 1, n));
            code = '"';
        } else if (c === 47 && s.charCodeAt(i + 1) === 47) {
            let j = s.indexOf('\n', i);
            blank(j < 0 ? n : j);
        } else if (c === 47 && s.charCodeAt(i + 1) === 42) {
            const j = s.indexOf('*/', i + 2);
            blank(j < 0 ? n : j + 2);
        } else if (c === 47 && (code === '' || '(,=:[!&|?{};+-*%<>~^'.includes(code) || /(?:^|[^\w$.])(?:return|typeof|case|in|of|void|delete)$/.test(s.slice(Math.max(0, i - 12), i).trimEnd()))) {
            // A regular expression, where a value is expected.
            let j = i + 1, set = false;
            for (; j < n; j++) {
                const d = s.charCodeAt(j);
                if (d === 92) j++;
                else if (d === 91) set = true;
                else if (d === 93) set = false;
                else if ((d === 47 && !set) || d === 10) break;
            }
            blank(Math.min(j + 1, n));
            code = '"';
        } else {
            if (c > 32) code = s[i];
            i++;
        }
    }
    out.push(s.slice(last));
    return out.join('');
}

const kTypes = { function: 'Function (JSType(36))', bigint: 'BigInt (JSType(3))', symbol: 'Symbol (JSType(4))' };
function coerceError(what) { return new Error('cannot coerce ' + what + " to Bun's AST. Please return a simpler type"); }

/// The value of a promise once the jobs that are ready have run. A macro that waits for more (a timer, the network) cannot end here.
function settled(v) {
    if (v === null || typeof v !== 'object' || typeof v.then !== 'function') return v;
    native.drainJobs();
    const s = native.promiseState(v);
    if (s === undefined) return v;
    if (s[0] === 0) throw new Error('A macro that waits for a timer or for I/O cannot run while a module loads');
    if (s[0] === 2) throw coerceError('Exception (JSType(0))');
    return s[1];
}

/// A macro's result as source text.
function literal(v) {
    v = settled(v);
    if (v === undefined) return 'undefined';
    if (v === null || typeof v === 'number' || typeof v === 'boolean') return Object.is(v, -0) ? '-0' : String(v);
    if (typeof v === 'string') return JSON.stringify(v);
    if (typeof v !== 'object') throw coerceError(kTypes[typeof v]);
    if (typeof Response === 'function' && (v instanceof Response || v instanceof Blob)) {
        // A Response or a Blob is its body: JSON as a value, anything else as text.
        const type = v instanceof Response ? v.headers.get('content-type') || '' : v.type;
        const text = settled(v.text());
        return /json/i.test(type) ? literal(JSON.parse(text)) : JSON.stringify(text);
    }
    if (Array.isArray(v)) return '[' + v.map(literal).join(', ') + ']';
    return '{' + Object.keys(v).map((k) => JSON.stringify(k) + ': ' + literal(v[k])).join(', ') + '}';
}

const reImport = /\bimport\s+([\w$\s,{}*]+?)\s+from\s*(["'])([^"'\n]+)\2\s*with\s*\{\s*type\s*:\s*(["'])macro\4\s*,?\s*\}[ \t]*;?/g;

/// 'source' with its macro calls run. 'load(specifier)' gives the namespace of a macro's module.
function expand(source, load) {
    // name -> [specifier, export name], or [specifier] for a namespace
    const names = new Map();
    const cuts = [];  // [start, end, text]
    for (let m; (m = reImport.exec(source)) !== null;) {
        let clause = m[1];
        const braces = /\{([^}]*)\}/.exec(clause);
        if (braces !== null) {
            for (const part of braces[1].split(',')) {
                const w = part.trim().split(/\s+as\s+/);
                if (w[0]) names.set(w[w.length - 1], [m[3], w[0]]);
            }
            clause = clause.replace(braces[0], '');
        }
        const star = /\*\s*as\s+([\w$]+)/.exec(clause);
        if (star !== null) {
            names.set(star[1], [m[3]]);
            clause = clause.replace(star[0], '');
        }
        const def = /[\w$]+/.exec(clause);
        if (def !== null) names.set(def[0], [m[3], 'default']);
        // [.., what takes its place when a call has to stay: the import with no attribute]
        cuts.push([m.index, m.index + m[0].length, m[0].replace(/[^\n]/g, ''), m[0].replace(/\s*with\s*\{[^}]*\}/, ''), m[3]]);
    }
    if (names.size === 0) return source;
    const code = mask(source);
    const reCall = new RegExp('(?<![\\w$.])(' + [...names.keys()].map((k) => k.replace(/\$/g, '\\$')).join('|') + ')(?:\\s*\\.\\s*([\\w$]+))?\\s*\\(', 'g');
    for (let m; (m = reCall.exec(code)) !== null;) {
        const target = names.get(m[1]);
        if ((target.length === 1) !== (m[2] !== undefined)) continue;
        if (cuts.some((c) => m.index >= c[0] && m.index < c[1])) continue;
        // The bracket that closes the call.
        let end = m.index + m[0].length, depth = 1;
        for (; end < code.length && depth > 0; end++) {
            const c = code.charCodeAt(end);
            if (c === 40 || c === 91 || c === 123) depth++;
            else if (c === 41 || c === 93 || c === 125) depth--;
        }
        if (depth !== 0) continue;
        let args;
        try {
            // (The arguments are read as they stand: values written out, with no name of the module in them.)
            args = require('internal/code_strings').allowed(() => new Function('"use strict"; return [' + source.slice(m.index + m[0].length, end - 1) + '\n];'))();
        } catch {
            // An argument that is known only when the program runs (Bun reads a constant here): the call stays a call.
            for (const c of cuts) if (c.length === 5 && c[4] === target[0]) c[2] = c[3];
            continue;
        }
        const fn = load(target[0])[target.length === 1 ? m[2] : target[1]];
        if (typeof fn !== 'function') throw new Error('"' + (m[2] || target[1]) + '" of "' + target[0] + '" is no function: it cannot be a macro');
        let result;
        try { result = fn(...args); } catch { throw coerceError('Exception (JSType(0))'); }
        cuts.push([m.index, end, '(' + literal(result) + ')']);
        reCall.lastIndex = end;
    }
    cuts.sort((a, b) => a[0] - b[0]);
    let out = '', at = 0;
    for (const [start, end, text] of cuts) {
        out += source.slice(at, start) + text;
        at = end;
    }
    return out + source.slice(at);
}

module.exports = { registerMacro, expand, mask };
