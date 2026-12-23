// Bun.Glob (match-bun.md T2-09): `match` against a path, `scan` and `scanSync` of a directory tree. Patterns: `*`, `?`,
// `**` (any number of directories), `[abc]`, `[!a-c]`, `{a,b}` (nested too), `\` escapes, and a leading `!` that
// negates. A scan leaves out names that start with a dot unless `dot`, and directories unless `onlyFiles: false`.
'use strict';

const path = require('node/path');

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
        const dot = Boolean(o.dot);
        const onlyFiles = o.onlyFiles !== false;
        const absolute = Boolean(o.absolute);
        const follow = Boolean(o.followSymlinks);
        const fs = require('node/fs');
        // The literal directories the pattern starts with: the walk begins there.
        const segments = this._body.split('/');
        const fixed = [];
        for (const s of segments.slice(0, -1)) {
            if (/[*?[{\\]|[+@!]\(/.test(s) || s === '' || s === '.' || s === '..') break;
            fixed.push(s);
        }
        const deep = this._body.includes('**') || /[*+]\([^)]*\//.test(this._body);
        const maxDepth = deep ? Infinity : segments.length;
        const out = [];
        const self = this;
        function visit(dirRel, depth) {
            let entries;
            try {
                entries = fs.readdirSync(dirRel ? path.join(cwd, dirRel) : cwd, { withFileTypes: true });
            } catch (e) {
                if (o.throwErrorOnBrokenSymlink && e.code === 'ENOENT') throw e;
                return;
            }
            for (const e of entries) {
                if (!dot && e.name[0] === '.') continue;
                const rel = dirRel ? dirRel + '/' + e.name : e.name;
                let isDir = e.isDirectory();
                if (e.isSymbolicLink()) {
                    try {
                        const st = fs.statSync(path.join(cwd, rel));
                        isDir = st.isDirectory() && follow;
                        if (st.isDirectory() && !follow && onlyFiles) continue;
                    } catch (err) {
                        if (o.throwErrorOnBrokenSymlink) throw err;
                        continue;
                    }
                }
                if ((!isDir || !onlyFiles) && self.match(rel)) out.push(absolute ? path.join(cwd, rel) : rel);
                if (isDir && depth + 1 < maxDepth) visit(rel, depth + 1);
            }
        }
        const start = fixed.join('/');
        if (start) {
            try { if (!fs.statSync(path.join(cwd, start)).isDirectory()) return out; } catch { return out; }
        }
        visit(start, fixed.length);
        return out;
    }

    *scanSync(options) { yield* this._walk(options); }
    async *scan(options) { yield* this._walk(options); }
}

module.exports = { Glob, toRegExpSource, closing, partsOf, rangeOf };
