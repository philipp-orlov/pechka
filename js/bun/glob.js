// Bun.Glob (match-bun.md T2-09): `match` against a path, `scan` and `scanSync` of a directory tree. Patterns: `*`, `?`,
// `**` (any number of directories), `[abc]`, `[!a-c]`, `{a,b}` (nested too), `\` escapes, and a leading `!` that
// negates. A scan leaves out names that start with a dot unless `dot`, and directories unless `onlyFiles: false`.
'use strict';

const path = require('node/path'), fs = require('node/fs');

function escapeRe(c) { return /[.+^${}()|[\]\\/*?]/.test(c) ? '\\' + c : c; }

/// The pattern as the source of a regular expression for a whole path.
function toRegExpSource(pattern) {
    let out = '';
    let i = 0;
    const n = pattern.length;
    let braces = 0;
    while (i < n) {
        const c = pattern[i];
        if (c === '\\' && i + 1 < n) {
            out += escapeRe(pattern[i + 1]);
            i += 2;
            continue;
        }
        if (c === '*') {
            if (pattern[i + 1] === '*') {
                const atStart = i === 0 || pattern[i - 1] === '/';
                let j = i + 2;
                while (pattern[j] === '*') j++;
                if (atStart && pattern[j] === '/') {
                    out += '(?:[^/]*/)*';  // `**/`: any number of directories, none too
                    i = j + 1;
                    continue;
                }
                if (atStart && j === n) {
                    out += '.*';  // a trailing `**`: anything below
                    i = j;
                    continue;
                }
                out += '[^/]*';
                i = j;
                continue;
            }
            out += '[^/]*';
            i++;
            continue;
        }
        if (c === '?') {
            out += '[^/]';
            i++;
            continue;
        }
        if (c === '[') {
            const close = pattern.indexOf(']', i + 2);
            if (close < 0) {
                out += '\\[';
                i++;
                continue;
            }
            let body = pattern.slice(i + 1, close);
            let negate = false;
            if (body[0] === '!' || body[0] === '^') {
                negate = true;
                body = body.slice(1);
            }
            out += '[' + (negate ? '^/' : '') + body.replace(/\\/g, '\\\\').replace(/\]/g, '\\]') + ']';
            i = close + 1;
            continue;
        }
        if (c === '{') {
            braces++;
            out += '(?:';
            i++;
            continue;
        }
        if (c === '}' && braces > 0) {
            braces--;
            out += ')';
            i++;
            continue;
        }
        if (c === ',' && braces > 0) {
            out += '|';
            i++;
            continue;
        }
        out += escapeRe(c);
        i++;
    }
    while (braces-- > 0) out += ')';
    return out;
}

// ---- groups and ranges (Bun 1.5): `@(a|b)`, `?(a)`, `*(a)`, `+(a)`, `!(a)`, `{1..3}` ----
// A pattern with one of them is a tree, matched by sets of places: the time is polynomial for nested repeats too.
const reExtended = /[?*+@!]\(|\{[^{},]*\.\.[^{},]*\}/;

/// The place of the bracket that closes the one at `open`, or -1. A `(` counts only after one of ?*+@!.
function closing(p, open) {
    const stack = [p[open] === '(' ? ')' : '}'];
    for (let i = open + 1; i < p.length; i++) {
        const c = p[i];
        if (c === '\\') i++;
        else if (c === '[') {
            const close = p.indexOf(']', i + 2);
            if (close > 0) i = close;
        } else if (c === '{') stack.push('}');
        else if (c === '(' && '?*+@!'.includes(p[i - 1])) stack.push(')');
        else if (c === stack[stack.length - 1]) {
            stack.pop();
            if (stack.length === 0) return i;
        } else if (c === ')' && stack.includes(')')) {
            // A brace that is not closed in its group is a plain character.
            while (stack.pop() !== ')');
            if (stack.length === 0) return i;
        }
    }
    return -1;
}
/// The parts of a group's body between separators of its own level.
function partsOf(body, separator) {
    const out = [];
    let from = 0;
    for (let i = 0; i < body.length; i++) {
        const c = body[i];
        if (c === '\\') i++;
        else if (c === '[') {
            const close = body.indexOf(']', i + 2);
            if (close > 0) i = close;
        } else if (c === '{' || (c === '(' && i > 0 && '?*+@!'.includes(body[i - 1]))) {
            const close = closing(body, i);
            if (close > 0) i = close;
        } else if (c === separator) {
            out.push(body.slice(from, i));
            from = i + 1;
        }
    }
    out.push(body.slice(from));
    return out;
}
/// `1..9..2` or `a..e` as the texts it stands for, or null when it is no range.
function rangeOf(body) {
    let m = /^(-?\d+)\.\.(-?\d+)(?:\.\.(-?\d+))?$/.exec(body);
    const letters = m === null;
    if (letters && (m = /^([A-Za-z])\.\.([A-Za-z])(?:\.\.(-?\d+))?$/.exec(body)) === null) return null;
    const from = letters ? m[1].charCodeAt(0) : Number(m[1]), to = letters ? m[2].charCodeAt(0) : Number(m[2]);
    const step = Math.abs(Number(m[3] || 1)) || 1;
    const width = !letters && /^-?0\d/.test(m[1] + ' ' + m[2]) || (!letters && /^-?0\d/.test(m[2])) ? Math.max(m[1].length, m[2].length) : 0;
    return { range: true, from, to, step, letters, width };
}
function inRange(r, text) {
    if (r.letters ? text.length !== 1 : !/^-?\d+$/.test(text)) return false;
    const v = r.letters ? text.charCodeAt(0) : Number(text);
    if (v < Math.min(r.from, r.to) || v > Math.max(r.from, r.to) || Math.abs(v - r.from) % r.step !== 0) return false;
    if (r.letters) return true;
    return text === (v < 0 ? '-' : '') + String(Math.abs(v)).padStart(r.width - (v < 0 ? 1 : 0), '0');
}

/// A pattern as a list of nodes: { re } one character, { star }, { deep } (`**`), { any, times } a group, { range }.
function parse(p) {
    const out = [];
    for (let i = 0; i < p.length;) {
        const c = p[i];
        if ('?*+@!'.includes(c) && p[i + 1] === '(') {
            const close = closing(p, i + 1);
            if (close > 0) {
                out.push({ any: partsOf(p.slice(i + 2, close), '|').map(parse), times: c });
                i = close + 1;
                continue;
            }
        }
        if (c === '{') {
            const close = closing(p, i);
            const body = close < 0 ? '' : p.slice(i + 1, close);
            out.push(rangeOf(body) || { any: partsOf(close < 0 ? p.slice(i + 1) : body, ',').map(parse), times: '@' });
            i = close < 0 ? p.length : close + 1;
        } else if (c === '*') {
            let j = i;
            while (p[j] === '*') j++;
            // (The last star of `**(a)` is the group's.)
            if (p[j] === '(' && closing(p, j) > 0) j--;
            const deep = j - i > 1 && (i === 0 || p[i - 1] === '/') && (j === p.length || p[j] === '/');
            if (deep && p[j] === '/') j++;
            out.push(deep ? { deep: true, dirs: p[j - 1] === '/' } : { star: true });
            i = j;
        } else {
            let j = i + 1;
            if (c === '\\') j++;
            else if (c === '[') {
                const close = p.indexOf(']', i + 2);
                if (close > 0) j = close + 1;
            } else if (p.codePointAt(i) > 0xffff) j++;
            out.push({ re: new RegExp('^' + (c === '\\' && j > p.length ? '\\\\' : toRegExpSource(p.slice(i, j))) + '$', 'su') });
            i = j;
        }
    }
    return out;
}
/// The places in `s` where a match of `nodes` that starts at one of `starts` can end.
function ends(nodes, s, starts) {
    for (const node of nodes) {
        if (starts.size === 0) break;
        const next = new Set();
        const segment = (at) => { const e = s.indexOf('/', at); return e < 0 ? s.length : e; };
        if (node.re) {
            for (const at of starts) {
                if (at >= s.length) continue;
                const to = at + (s.codePointAt(at) > 0xffff ? 2 : 1);
                if (node.re.test(s.slice(at, to))) next.add(to);
            }
        } else if (node.star) {
            for (const at of starts) for (let e = segment(at), i = at; i <= e && !(i > at && next.has(i)); i++) next.add(i);
        } else if (node.deep) {
            const first = Math.min(...starts);
            for (const at of starts) next.add(at);
            for (let i = first; i <= s.length; i++) if (!node.dirs || (i > first && s[i - 1] === '/')) next.add(i);
        } else if (node.range) {
            for (const at of starts) for (let e = segment(at), i = at + 1; i <= e; i++) if (inRange(node, s.slice(at, i))) next.add(i);
        } else if (node.times === '!') {
            for (const at of starts) {
                const not = new Set();
                for (const part of node.any) for (const e of ends(part, s, new Set([at]))) not.add(e);
                for (let e = segment(at), i = at; i <= e; i++) if (!not.has(i)) next.add(i);
            }
        } else {
            if (node.times === '?' || node.times === '*') for (const at of starts) next.add(at);
            const seen = new Set(starts);
            for (let from = starts; from.size > 0;) {
                const found = new Set();
                for (const part of node.any) for (const e of ends(part, s, from)) {
                    next.add(e);
                    if (!seen.has(e)) { seen.add(e); found.add(e); }
                }
                if (node.times === '?' || node.times === '@') break;
                from = found;
            }
        }
        starts = next;
    }
    return starts;
}
/// The matcher of a pattern: a regular expression, or an object with its `test`.
function matcherOf(p) {
    if (!reExtended.test(p)) return new RegExp('^' + toRegExpSource(p) + '$', 's');
    const nodes = parse(p);
    return { test: (s) => ends(nodes, s, new Set([0])).has(s.length) };
}

/// A pattern as those that the native search has (text, `*` and `**`), without its braces; undefined when it is another kind.
function plainOf(p) {
    if (/[\\[\]()]|\}\*\*|\{[^{}]*(?:[{*/]|\.\.)|\{[^}]*$|^[^{]*\}|\}[^{]*\}/.test(p) || p === '') return undefined;
    let all = [p];
    while (all[0].includes('{')) {
        all = all.flatMap((one) => { const from = one.indexOf('{'), to = one.indexOf('}', from); return one.slice(from + 1, to).split(',').map((t) => one.slice(0, from) + t + one.slice(to + 1)); });
        if (all.length > 32) return undefined;
    }
    return all;
}

const kCache = new Map();

class Glob {
    constructor(pattern) {
        if (typeof pattern !== 'string') throw new TypeError('Glob pattern must be a string');
        this._pattern = pattern;
        let p = pattern;
        this._negate = false;
        while (p[0] === '!' && !(p[1] === '(' && closing(p, 1) > 0)) {
            this._negate = !this._negate;
            p = p.slice(1);
        }
        this._body = p;
        let re = kCache.get(p);
        if (!re) {
            re = matcherOf(p);
            if (kCache.size > 500) kCache.clear();
            kCache.set(p, re);
        }
        this._re = re;
    }

    match(str) {
        return this._re.test(String(str)) !== this._negate;
    }

    _walk(options) {
        const o = typeof options === 'string' ? { cwd: options } : options || {};
        const cwd = path.resolve(o.cwd || process.cwd());
        const found = this._found(cwd, o);
        // (A folder that is not there has nothing: then the system says why.)
        if (found.length === 0) fs.closeSync(fs.openSync(cwd, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY || 0)));
        return found;
    }
    _found(cwd, o) {
        const dot = Boolean(o.dot);
        const onlyFiles = o.onlyFiles !== false;
        const follow = Boolean(o.followSymlinks);
        const body = this._body.replace(/\/+$/, ''), slash = body !== this._body;  // (with a slash at the end: a directory)
        if (body === '') return [];
        const names = body.split('/').filter((s, i) => s !== '' || i === 0);
        // The names without wildcards that the pattern starts with: the walk begins there.
        let fixed = 0;
        if (!this._negate) while (fixed < names.length && !/[*?[{\\]|[+@!]\(/.test(names[fixed])) fixed++;
        const lead = names.slice(0, fixed).join('/'), rest = names.slice(fixed);
        if (rest.length === 0) {
            if (names[0] === '' || (!slash && /(?:^|\/)\.\.?$/.test(lead))) return [];
            const at = path.join(cwd, lead);
            if (!fs.existsSync(at) || (onlyFiles && !fs.statSync(at).isFile())) return [];
            return [o.absolute ? at : lead];
        }
        const root = lead === '' ? (names[0] === '' ? '/' : cwd) : names[0] === '' ? lead : path.join(cwd, lead);
        const shown = o.absolute ? root.replace(/\/?$/, '/') : fixed === 0 ? '' : lead + '/';
        const broken = follow && o.throwErrorOnBrokenSymlink;
        const plain = broken || this._negate || rest.length > 63 ? undefined : plainOf(rest.join('/'));
        if (plain !== undefined && native.fs.search !== undefined)
            return native.fs.search(root === '/' ? root : root + '/', shown, plain, dot, onlyFiles, follow, slash);
        const matcher = fixed === 0 && !slash ? this : new Glob(rest.join('/'));
        const deep = rest.some((s) => s.includes('**')) || /[*+]\([^)]*\//.test(body);
        const maxDepth = deep ? Infinity : rest.length;
        const out = [];
        const visit = (below, depth) => {
            const read = native.fs.readdir(below ? path.join(root, below) : root, true);
            if (typeof read === 'number') return;
            const names = read[0], types = read[1];
            for (let i = 0; i < names.length; i++) {
                const name = names[i], type = types[i];  // (a type: 1 a file, 2 a directory, 3 a link)
                if (!dot && name.charCodeAt(0) === 46) continue;
                const rel = below ? below + '/' + name : name;
                let isDir = type === 2, isFile = type === 1;
                if (type === 3) {
                    const st = follow ? fs.statSync(path.join(root, rel), { throwIfNoEntry: false }) : undefined;
                    if (st === undefined && broken) fs.openSync(path.join(root, rel));
                    isDir = st !== undefined && st.isDirectory();
                    isFile = st !== undefined && st.isFile();
                }
                if ((isFile || !onlyFiles) && (isDir || !slash) && matcher.match(rel)) out.push(shown + rel);
                if (isDir && depth + 1 < maxDepth) visit(rel, depth + 1);
            }
        };
        visit('', 0);
        return out;
    }

    *scanSync(options) { yield* this._walk(options); }
    async *scan(options) { for (const found of this._walk(options)) yield found; }
}

module.exports = { Glob, toRegExpSource, closing, partsOf, rangeOf };
