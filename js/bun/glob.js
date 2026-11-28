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

const kCache = new Map();

class Glob {
    constructor(pattern) {
        if (typeof pattern !== 'string') throw new TypeError('Glob pattern must be a string');
        this._pattern = pattern;
        let p = pattern;
        this._negate = false;
        while (p[0] === '!') {
            this._negate = !this._negate;
            p = p.slice(1);
        }
        this._body = p;
        let re = kCache.get(p);
        if (!re) {
            re = new RegExp('^' + toRegExpSource(p) + '$', 's');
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
            if (/[*?[{\\]/.test(s) || s === '' || s === '.' || s === '..') break;
            fixed.push(s);
        }
        const deep = this._body.includes('**');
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

module.exports = { Glob };
