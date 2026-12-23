// import.meta.glob(pattern, options): each direct call takes its place in the source as an object literal when its file is
// loaded or bundled, as Bun 1.5 and Vite do: { "./dir/a.ts": () => import("./dir/a.ts") }, or with { eager: true } the
// modules themselves, imported before the file's other imports. The arguments are literals. A call that cannot be
// replaced throws when it is reached.
'use strict';

const path = require('node/path');
const fs = require('node/fs');
const { mask } = require('internal/macros');

const kName = '"import.meta.glob"';
const kMaxPath = 4096;

class CallError extends Error {
    constructor(message, at) { super(message); this.at = at; }
}

// ---- the arguments ----
/// Reads the literals of a call: { kind, at, value }, with items for an array and props for an object. What is no literal
/// has only the kind that the messages name.
class Reader {
    constructor(source, code, at) { this.s = source; this.code = code; this.i = at; }
    skip() {
        for (const re = /\s+|\/\/[^\n]*|\/\*[^]*?\*\//y; (re.lastIndex = this.i, re.test(this.s));) this.i = re.lastIndex;
        return this.s[this.i];
    }
    /// To the end of the expression: a separator of its own level.
    rest() {
        for (let depth = 0; this.i < this.code.length; this.i++) {
            const c = this.code[this.i];
            if ('([{'.includes(c)) depth++;
            else if (')]}'.includes(c) && depth-- === 0) return;
            else if (c === ',' && depth === 0) return;
        }
    }
    match(re) {
        re.lastIndex = this.i;
        const m = re.exec(this.s);
        if (m !== null) this.i = re.lastIndex;
        return m && m[0];
    }
    expression() {
        const node = this.unary();
        this.skip();
        const from = this.i;
        if (/^(?:as|satisfies)\b/.test(this.code.slice(from, from + 10))) {
            this.rest();
            return node;
        }
        this.rest();
        const more = this.code.slice(from, this.i).trim();
        if (this.i === from || (more === '' && this.s.slice(from, this.i).trim() === '')) return node;
        return { kind: more.startsWith('=>') ? 'arrow function' : /\?(?![.?])/.test(more.replace(/\?\?/g, '')) ? 'if' : 'binary', at: node.at };
    }
    unary() {
        const c = this.skip(), at = this.i;
        if (c === '!' || c === '-' || c === '+') {
            this.i++;
            const x = this.unary();
            if (c === '!') return x.kind === 'boolean' || x.kind === 'number' ? { kind: 'boolean', at, value: !x.value } : { kind: 'unary', at };
            return x.kind === 'number' ? { kind: 'number', at, value: c === '-' ? -x.value : x.value } : { kind: 'unary', at };
        }
        let node = this.primary(c, at);
        for (;;) {
            const d = this.skip();
            if (d === '!' && this.s[this.i + 1] !== '=') this.i++;
            else if (d === '.' || (d === '?' && this.s[this.i + 1] === '.')) {
                this.match(/\??\.\s*[\w$#]*/y);
                node = { kind: 'dot', at };
            } else if (d === '(' || d === '[') {
                this.i++;
                this.group();
                node = { kind: d === '(' ? 'call' : 'index', at };
            } else return node;
        }
    }
    /// Past the bracket that closes the one before this place.
    group() {
        do this.rest(); while (this.code[this.i++] === ',');
    }
    primary(c, at) {
        if (c === '"' || c === "'" || c === '`') {
            const text = this.match(c === '"' ? /"(?:[^"\\\n]|\\[^])*"/y : c === "'" ? /'(?:[^'\\\n]|\\[^])*'/y : /`(?:[^`\\]|\\[^])*`/y);
            if (text === null || (c === '`' && /(?:^|[^\\])(?:\\\\)*\$\{/.test(text))) {
                while (this.i < this.s.length && this.code[this.i] === ' ' && !(this.i > at && this.s[this.i - 1] === c && ',)]}'.includes(this.s[this.i]))) this.i++;
                return { kind: 'template', at };
            }
            return { kind: 'string', at, value: require('internal/code_strings').allowed(() => new Function('return ' + text))() };
        }
        if (c === '(') {
            this.i++;
            const x = this.expression();
            if (this.s[this.i] === ',') { this.group(); return { kind: 'binary', at: x.at }; }
            this.i++;
            return x;
        }
        if (c === '[') return this.array(at);
        if (c === '{') return this.object(at);
        const number = this.match(/(?:0[xob][\da-f_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:e[+-]?\d+)?)n?/iy);
        if (number !== null) return number.endsWith('n') ? { kind: 'bigint', at } : { kind: 'number', at, value: Number(number.replace(/_/g, '')) };
        const word = this.match(/[\p{ID_Start}$_#][\p{ID_Continue}$]*/uy);
        if (word === 'true' || word === 'false') return { kind: 'boolean', at, value: word === 'true' };
        if (word === 'null') return { kind: 'null', at };
        if (word === null || /^(?:function|class|new|typeof|void|await|async|yield|delete)$/.test(word)) {
            this.rest();
            return { kind: word || 'expression', at };
        }
        return { kind: 'identifier', at };
    }
    array(at) {
        const items = [];
        for (this.i++; this.skip() !== ']';) {
            if (this.i >= this.s.length) break;
            if (this.s[this.i] === ',') { this.i++; continue; }  // a hole
            if (this.s.startsWith('...', this.i)) {
                items.push({ kind: '...', at: this.i });
                this.rest();
            } else items.push(this.expression());
            if (this.skip() === ',') this.i++;
        }
        this.i++;
        return { kind: 'array', at, items };
    }
    object(at) {
        const props = [];
        for (this.i++; this.skip() !== '}';) {
            if (this.i >= this.s.length) break;
            const p = this.property();
            props.push(p);
            if (this.skip() === ',') this.i++;
        }
        this.i++;
        return { kind: 'object', at, props };
    }
    property() {
        const start = this.i;
        if (this.s.startsWith('...', start)) {
            this.i += 3;
            this.skip();
            const at = this.i;
            this.rest();
            return { plain: false, at };
        }
        if (this.s[start] === '[') {
            this.i++;
            const key = this.expression();
            this.i++;
            this.rest();
            return { computed: key.kind, at: key.at };
        }
        const accessor = /(?:get|set)\s+(?=[\w$"'\[])/y;
        if (this.match(accessor) !== null) {
            const at = this.i;
            this.rest();
            return { plain: false, at };
        }
        const c = this.s[start];
        const name = c === '"' || c === "'" ? this.primary(c, start).value : this.match(/[\w$\u{80}-\u{10ffff}]+/uy);
        const next = this.skip();
        if (next === ':') {
            this.i++;
            return { name, at: start, value: this.expression() };
        }
        const value = { kind: next === '(' ? 'function' : 'identifier', at: next === '(' ? this.i : start };
        if (next !== ',' && next !== '}') this.rest();
        return { name, at: start, value };
    }
}

/// A part of a query string, as Vite's.
const encodeValue = (v) => encodeURI(v).replace(/%7C/g, '|').replace(/\+/g, '%2B').replace(/%20/g, '+').replace(/#/g, '%23').replace(/&/g, '%26')
    .replace(/%60/g, '`').replace(/%5E/g, '^').replace(/\//g, '%2F');

function readQuery(node) {
    const wanted = 'Expected the "import.meta.glob" option "query" to be a string or an object literal, but got ' + node.kind;
    if (node.kind === 'string') return node.value === '' || node.value[0] === '?' ? node.value : '?' + node.value;
    if (node.kind !== 'object') throw new CallError(wanted, node.at);
    const parts = plain(node, (p) => {
        if (!['string', 'number', 'boolean'].includes(p.value.kind))
            throw new CallError('Expected a value of the "import.meta.glob" option "query" to be a string, number or boolean literal, but got ' + p.value.kind, p.value.at);
        const value = encodeValue(String(p.value.value));
        return encodeValue(p.name).replace(/=/g, '%3D') + (value === '' ? '' : '=' + value);
    });
    return parts.length === 0 ? '' : '?' + parts.join('&');
}

/// 'each' of the plain properties of an object literal.
function plain(node, each) {
    return node.props.map((p) => {
        if (p.plain === false) throw new CallError('Expected the options of ' + kName + ' to be plain properties', p.at);
        if (p.computed !== undefined) throw new CallError('Expected the name of an ' + kName + ' option to be a literal, but got ' + p.computed, p.at);
        return each(p);
    });
}

const kOptions = { eager: 'boolean', exhaustive: 'boolean', caseSensitive: 'boolean', import: 'string', as: 'string', base: 'string', query: null };

function readCall(args, at) {
    if (args.length < 1 || args.length > 2) throw new CallError(kName + ' expects 1 or 2 arguments, but got ' + args.length, at);
    const patterns = args[0].kind === 'array' ? args[0].items : [args[0]];
    for (const p of patterns) {
        if (p.kind !== 'string') throw new CallError('Expected a glob pattern to be a string literal, but got ' + p.kind, p.at);
        if (p.value.includes('\0')) throw new CallError('Expected a glob pattern without a null byte', p.at);
        if (p.value.length > kMaxPath) throw new CallError('The glob pattern is too long', p.at);
    }
    const options = { patterns, query: '' };
    if (args.length === 1) return options;
    if (args[1].kind !== 'object') throw new CallError('Expected the options of ' + kName + ' to be an object literal, but got ' + args[1].kind, args[1].at);
    const seen = new Set();
    plain(args[1], ({ name, value, at }) => {
        if (!Object.hasOwn(kOptions, name)) throw new CallError('Unknown ' + kName + ' option "' + name + '"', at);
        seen.add(name);
        if (name === 'query') { options.query = readQuery(value); return; }
        if (value.kind !== kOptions[name])
            throw new CallError('Expected the ' + kName + ' option "' + name + '" to be a ' + kOptions[name] + ' literal, but got ' + value.kind, value.at);
        if (name === 'caseSensitive' && !value.value) throw new CallError('The ' + kName + ' option "caseSensitive: false" is not supported', value.at);
        if (name === 'base') {
            if (value.value.includes('\0')) throw new CallError('Expected the ' + kName + ' option "base" without a null byte', value.at);
            if (value.value.length > kMaxPath) throw new CallError('The ' + kName + ' option "base" is too long', value.at);
            if (value.value !== '' && !/^(?:\/|\.\.?(?:[\/\\]|$))/.test(value.value))
                throw new CallError('Expected the ' + kName + ' option "base" to start with "/", "./" or "../", but got "' + value.value + '"', value.at);
        }
        options[name] = value.value;
    });
    if (seen.has('as')) {
        if (seen.has('query')) throw new CallError('The ' + kName + ' options "as" and "query" cannot be used together', args[1].at);
        options.query = '?' + options.as;
        if (options.as === 'raw' || options.as === 'url') {
            if (options.import && options.import !== 'default' && options.import !== '*')
                throw new CallError('Expected the ' + kName + ' option "import" to be "default" or "*" when "as" is "' + options.as + '", but got "' + options.import + '"', args[1].at);
            if (!options.import) options.import = 'default';
        }
    }
    if (options.import === '*') options.import = '';
    return options;
}

// ---- the files ----
const segmentsOf = (dir) => dir.split(/[\/\\]/).filter((s) => s !== '');
const literalText = (segment) => (/(?:^|[^\\])(?:\\\\)*[*?[\]{}!]/.test(segment) ? null : segment.replace(/\\(.)/g, '$1'));

/// The patterns that the braces of a pattern stand for.
function expandBraces(pattern) {
    const { closing, partsOf, rangeOf } = require('bun/glob');
    for (let i = 0; i < pattern.length; i++) {
        if (pattern[i] === '\\') i++;
        else if (pattern[i] === '{') {
            const close = closing(pattern, i);
            if (close < 0) continue;
            const body = pattern.slice(i + 1, close), range = rangeOf(body);
            let parts = partsOf(body, ',');
            if (range !== null) {
                parts = [];
                const down = range.from > range.to;
                for (let n = range.from; down ? n >= range.to : n <= range.to; n += down ? -range.step : range.step)
                    parts.push(range.letters ? String.fromCharCode(n) : (n < 0 ? '-' : '') + String(Math.abs(n)).padStart(range.width - (n < 0 ? 1 : 0), '0'));
            }
            return parts.flatMap((part) => expandBraces(pattern.slice(0, i) + part + pattern.slice(close + 1)));
        }
    }
    return [pattern];
}

/// A pattern below a directory, as its segments: { text } for a name, { any } for **, { re, dot } for the others. (Round
/// brackets are characters of a name.)
function compile(dir, pattern) {
    const { toRegExpSource } = require('bun/glob');
    const out = segmentsOf(dir).map((text) => ({ text }));
    for (const segment of pattern.split('/')) {
        if (segment === '' || segment === '.') continue;
        if (segment === '..') { out.pop(); continue; }
        if (segment === '**') { out.push({ any: true }); continue; }
        const text = literalText(segment);
        if (text !== null) out.push({ text });
        else out.push({ re: new RegExp('^' + toRegExpSource(segment.replace(/\\.|[()]/g, (c) => (c.length === 2 ? c : '\\' + c))) + '$', 'su'), dot: /^\\?\./.test(segment) });
    }
    return out;
}
const matchesName = (segment, name) => (segment.text !== undefined ? segment.text === name : segment.re.test(name));
function matches(segments, names, i = 0, k = 0) {
    for (; i < segments.length; i++, k++) {
        if (segments[i].any) {
            if (i === segments.length - 1) return k < names.length;
            for (let j = k; j < names.length; j++) if (matches(segments, names, i + 1, j)) return true;
            return false;
        }
        if (k >= names.length || !matchesName(segments[i], names[k])) return false;
    }
    return k === names.length;
}

const kRoot = path.parse(process.cwd()).root;
const fileOf = (names) => kRoot + (kRoot !== '/' ? names.slice(1) : names).join(path.sep);

/// Calls 'found' with the names of each file that the segments match. Directories and files behind links count.
function scan(segments, exhaustive, found) {
    const lists = new Map();
    const list = (names) => {
        const dir = fileOf(names);
        let entries = lists.get(dir);
        if (entries === undefined) {
            entries = [];
            try {
                for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                    let isDirectory = e.isDirectory(), isFile = e.isFile();
                    if (e.isSymbolicLink()) {
                        try { const s = fs.statSync(path.join(dir, e.name)); isDirectory = s.isDirectory(); isFile = s.isFile(); } catch { continue; }
                    }
                    if ((isDirectory || isFile) && !e.name.includes('\u{fffd}')) entries.push([e.name, isDirectory]);
                }
            } catch {}
            lists.set(dir, entries);
        }
        return entries;
    };
    const hidden = (name, dot) => !exhaustive && ((name[0] === '.' && !dot) || name === 'node_modules');
    const walk = (names, i, above) => {
        const segment = segments[i], last = i === segments.length - 1;
        if (segment.any && !last) walk(names, i + 1, above);
        for (const [name, isDirectory] of list(names)) {
            const next = [...names, name];
            if (segment.any) {
                if (hidden(name, false)) continue;
                if (!isDirectory) { if (last) found(next); continue; }
                let real;
                try { real = fs.realpathSync(fileOf(next)); } catch { continue; }
                if (!above.includes(real)) walk(next, i, [...above, real]);
            } else if (matchesName(segment, name) && (segment.text !== undefined || !hidden(name, segment.dot))) {
                if (!isDirectory) { if (last) found(next); } else if (!last) walk(next, i + 1, above);
            }
        }
    };
    // (The names at the start are not looked up: a directory above may not be readable.)
    let i = 0;
    while (i < segments.length - 1 && segments[i].text !== undefined) i++;
    if (segments.length > 0) walk(segments.slice(0, i).map((s) => s.text), i, []);
}

const relativePath = (from, to) => path.relative(from, to).replaceAll(path.sep, '/');
const dotted = (p) => (p.startsWith('../') ? p : './' + p);

/// The matches of a call in 'file': [key, specifier], by name.
function find(options, file, loader) {
    const root = process.cwd(), dir = path.dirname(file);
    const fromBase = options.base ? options.base.replaceAll('\\', '/') : '';
    const base = fromBase === '' ? dir : fromBase[0] === '/' ? path.join(root, fromBase) : path.join(dir, fromBase);
    const wanted = [], unwanted = [];
    let relative = true;
    for (const { value, at } of options.patterns) {
        const negative = value[0] === '!', pattern = negative ? value.slice(1) : value;
        let segments;
        if (/^\.\.?\//.test(pattern)) segments = (p) => compile(base, p);
        else {
            if (!negative) relative = false;
            if (pattern[0] === '/' || pattern.startsWith('**')) segments = (p) => compile(root, p);
            else {
                const alias = pattern === '' || pattern === '.' ? null : loader.aliasOf(pattern, dir);
                if (alias === null) throw new CallError('Expected a glob pattern to start with "/", "./", "../", "**" or a path alias, but got "' + pattern + '"', at);
                if (alias[1].includes('\0')) throw new CallError('Expected the path alias of "' + pattern + '" without a null byte', at);
                for (const p of expandBraces(alias[1])) (negative ? unwanted : wanted).push(p[0] === '/' ? compile('', p) : compile(alias[0], p));
                continue;
            }
        }
        for (const p of expandBraces(pattern)) (negative ? unwanted : wanted).push(segments(p));
    }
    // Files in node_modules count when the patterns name it: when it is above all that they can match.
    let common = null;
    for (const segments of wanted) {
        const fixed = [];
        for (const s of segments.slice(0, -1)) if (s.text !== undefined) fixed.push(s.text); else break;
        common = common === null ? fixed : common.slice(0, common.findIndex((n, i) => n !== fixed[i]) < 0 ? common.length : common.findIndex((n, i) => n !== fixed[i]));
    }
    const files = new Set();
    for (const segments of wanted) {
        scan(segments, options.exhaustive === true, (names) => {
            if (!options.exhaustive && names.slice(common.length, -1).includes('node_modules')) return;
            if (!unwanted.some((u) => matches(u, names))) files.add(fileOf(names));
        });
    }
    files.delete(file);
    const out = [];
    for (const f of [...files].sort()) {
        const specifier = dotted(relativePath(dir, f));
        if (/[?\\]/.test(specifier)) continue;  // no import can name it
        if (specifier.length > kMaxPath) throw new CallError('The path to "' + f + '" is too long', options.patterns[0].at);
        const fromRoot = relativePath(root, f);
        out.push([options.base ? dotted(relativePath(base, f)) : relative ? specifier : fromRoot.startsWith('../') ? fromRoot : '/' + fromRoot, specifier]);
    }
    return out;
}

// ---- the source ----
const kMeta = 'import\\s*\\.\\s*meta', kAs = '(?:\\s+(?:as|satisfies)\\s+[\\w$.]+)?\\s*\\)';
const kGlob = '(?:' + kMeta + '!?|\\(\\s*' + kMeta + kAs + ')\\s*\\.\\s*glob(?![\\w$])!?';
const reCallee = new RegExp('(?<![\\w$.])(?:' + kGlob + '|\\(\\s*' + kGlob + kAs + ')', 'g');
const reAssigned = new RegExp(kMeta + '\\s*\\.\\s*glob\\s*(?:\\?\\?|\\|\\||&&)?=(?![=>])');
const memberOf = (name) => (/^[A-Za-z_$][\w$]*$/.test(name) ? '.' + name : '[' + JSON.stringify(name) + ']');
const lines = (text) => text.replace(/[^\n]/g, '');

/// 'source' with its calls replaced, and whether one was: { source, replaced }. 'isModule()' says whether the file is an
/// ES module. 'loader' is internal/loader.
function expand(source, file, loader, isModule) {
    const code = mask(source);
    if (reAssigned.test(code)) return { source, replaced: false };  // the file's own function
    const cuts = [], imports = [];
    let replaced = false;
    reCallee.lastIndex = 0;
    for (let m; (m = reCallee.exec(code)) !== null;) {
        // The type arguments, then the bracket of the call.
        let open = reCallee.lastIndex;
        while (/\s/.test(code[open])) open++;
        if (code[open] === '<') {
            for (let depth = 0; open < code.length; open++) {
                if (code[open] === '<') depth++;
                else if (code[open] === '>' && code[open - 1] !== '=' && --depth === 0) { open++; break; }
            }
            while (/\s/.test(code[open])) open++;
        }
        if (code[open] !== '(') continue;
        const start = m.index, before = code.slice(0, start).trimEnd();
        if (/\bif\s*\(\s*false\s*\)(?:\s*return)?$/.test(before)) continue;
        const reader = new Reader(source, code, open + 1), args = [];
        let text;
        try {
            while (reader.skip() !== ')' && reader.i < source.length) {
                args.push(reader.expression());
                if (reader.skip() === ',') reader.i++;
            }
            const end = ++reader.i;
            const options = readCall(args, start), found = find(options, file, loader);
            // Only the names are asked for: nothing is imported.
            const keys = /(?<![\w$.])Object\s*\.\s*keys\s*\($/.test(before) && /^\s*\)/.test(code.slice(end)) &&
                !/(?:\b(?:let|const|var|function|class|import)\s+|[(,{]\s*)Object\s*(?:[,)}=]|=>)|\bObject\s*=>/.test(code);
            const eager = options.eager === true && !keys && found.length > 0;
            if (eager && !isModule()) throw new CallError('The ' + kName + ' option "eager" needs import statements, so it can\'t be used in a CommonJS module', start);
            text = '({' + found.map(([key, specifier]) => {
                const from = JSON.stringify(specifier + options.query), member = options.import ? memberOf(options.import) : '';
                if (keys) return JSON.stringify(key) + ': 0';
                if (!eager) return JSON.stringify(key) + ': () => import(' + from + ')' + (member && '.then((m) => m' + member + ')');
                const name = '__glob_' + imports.length;
                imports.push('import * as ' + name + ' from ' + from + '; ');
                return JSON.stringify(key) + ': ' + name + member;
            }).join(', ') + '})';
            replaced = true;
        } catch (e) {
            if (!(e instanceof CallError)) throw e;
            // The error is made where the argument stands.
            const head = '(()=>{throw new ', lead = source.slice(start, Math.max(e.at, start + head.length)).replace(/[^\n]/g, ' ');
            text = head + lead.slice(head.length) + 'TypeError(' + JSON.stringify(e.message) + ')})()';
        }
        // At the start of a statement the bracket must not call what the line before ends with.
        if (/[\w$)\]"'`]$/.test(source.slice(0, before.length)) && !/(?:^|[^\w$.])(?:return|typeof|case|in|of|void|delete|await|yield|default|else|do|new|throw|extends|instanceof|as)$/.test(before) &&
            code.slice(before.length, start).includes('\n')) text = 'void ' + text;
        const cut = source.slice(start, reader.i);
        cuts.push([start, reader.i, text + lines(cut).slice(lines(text).length)]);
        reCallee.lastIndex = reader.i;
    }
    let out = '', at = 0;
    if (imports.length !== 0 && source.startsWith('#!')) {
        at = (source + '\n').indexOf('\n') + 1;
        out = source.slice(0, at);
    }
    out += imports.join('');
    for (const [start, end, text] of cuts) {
        out += source.slice(at, start) + text;
        at = end;
    }
    return { source: out + source.slice(at), replaced };
}

/// Whether a source can have a call.
const mayCall = (source) => source.includes('glob') && /\bmeta\b[^]{0,200}?\bglob\b/.test(source) && /\bimport\s*\.\s*meta\b/.test(source);

/// import.meta.glob in a module whose calls were replaced: what a call of another form gets.
function glob() { throw new TypeError(kName + ' is expanded at transpile time, so call it directly and pass literals'); }

module.exports = { expand, mayCall, glob };
