// Bun.diff (Bun 1.5): text and arrays compared token by token, and unified diffs made, read and applied. Of several
// shortest diffs it picks the one that the npm package "diff" picks.
'use strict';

const { makeError, codes } = require('internal/errors');

const kNoNewline = '\\ No newline at end of file';
const kNoHunkHeader = ' does not start with "@@ -start,lines +start,lines @@"';

// ---- arguments ----
const kUnsupported = ['timeout', 'callback', 'comparator', 'oneChangePerToken'];
const kUnsupportedLines = [...kUnsupported, 'newlineIsToken', 'ignoreNewlineAtEof'];

function badValue(message) { return makeError(TypeError, 'ERR_INVALID_ARG_VALUE', message); }
function refuse(options, names) {
    for (const name of names) if (options[name]) throw badValue("The property 'options." + name + "' is not supported");
}
function optionsOf(options, unsupported) {
    if (options === undefined) return {};
    if (options === null || typeof options !== 'object') throw codes.ERR_INVALID_ARG_TYPE('options', 'object', options);
    refuse(options, unsupported);
    return options;
}
function count(options, name, otherwise) {
    const v = options[name];
    if (v === undefined) return otherwise;
    if (typeof v !== 'number') throw codes.ERR_INVALID_ARG_TYPE('options.' + name, 'number', v);
    if (!(v >= 0) || (v !== Infinity && !Number.isInteger(v))) throw codes.ERR_OUT_OF_RANGE('options.' + name, 'an integer >= 0 or Infinity', v);
    return v;
}
function flag(options, name) {
    const v = options[name];
    if (v !== undefined && typeof v !== 'boolean') throw codes.ERR_INVALID_ARG_TYPE('options.' + name, 'boolean', v);
    return v === true;
}
function text(value, name) {
    if (typeof value !== 'string') throw codes.ERR_INVALID_ARG_TYPE(name, 'string', value);
    return value;
}

// ---- tokens ----
function splitLines(s) {
    const out = [];
    let at = 0;
    for (let to; (to = s.indexOf('\n', at)) >= 0; at = to + 1) out.push(s.slice(at, to + 1));
    if (at < s.length) out.push(s.slice(at));
    return out;
}
let reWords;
function splitWords(s) {
    if (reWords === undefined) {
        const scripts = ['Han', 'Hiragana', 'Katakana', 'Yi', 'Thai', 'Lao', 'Myanmar', 'Khmer', 'Tai_Le', 'New_Tai_Lue', 'Tai_Tham', 'Tai_Viet']
            .map((n) => '\\p{sc=' + n + '}').join('');
        const hangul = '\\u{1100}-\\u{11FF}\\u{3130}-\\u{318F}\\u{A960}-\\u{A97F}\\u{AC00}-\\u{D7FF}\\u{FFA0}-\\u{FFDC}';
        const others = '\\u{B7}\\u{2C7}\\u{2D8}-\\u{2DD}\\u{387}\\u{20D0}-\\u{20FF}\\u{3000}-\\u{312F}\\u{31A0}-\\u{31BF}\\u{A9E0}-\\u{A9FF}\\u{FE00}-\\u{FE0F}\\u{FF61}-\\u{FF9F}';
        const word = '(?:(?![' + scripts + hangul + others + '\\u{10000}-\\u{10FFFF}])[\\p{ID_Continue}\\u{AD}\\u{100}-\\u{2FF}\\u{200C}\\u{200D}])+';
        reWords = new RegExp('\\r?\\n|' + word + '|[' + hangul + ']+|[^\\S\\n\\r]+|[\\s\\S]', 'gu');
    }
    return s.match(reWords) || [];
}

// ---- the shortest diff ----
const kExactEdits = 4000;    // up to here each round of the search is kept, and the pick among equal diffs is exact
const kRounds = 4096;        // the rounds of a search that keeps one round only
const kSearchCost = 2 ** 28; // its steps in all; past them a diff is correct but may be longer than the shortest

/// The matched pairs [x0, y0, x1, y1, ...] of two lists of numbers, or null when their diff takes more than 'limit' edits.
function match(a, b, limit) {
    // A token of one side only is an edit in every diff: it is left out of the search.
    const inA = new Set(a), inB = new Set(b);
    const xs = [], ys = [];
    for (let i = 0; i < a.length; i++) if (inB.has(a[i])) xs.push(i);
    for (let i = 0; i < b.length; i++) if (inA.has(b[i])) ys.push(i);
    const forced = a.length - xs.length + b.length - ys.length;
    if (forced + Math.abs(xs.length - ys.length) > limit) return null;
    const p = Int32Array.from(xs, (i) => a[i]), q = Int32Array.from(ys, (i) => b[i]);
    const pairs = [];
    if (!exact(p, q, limit - forced, pairs)) {
        if (limit - forced <= kExactEdits) return null;
        split(p, 0, p.length, q, 0, q.length, pairs, { cost: kSearchCost });
        if (forced + p.length + q.length - pairs.length > limit) return null;
    }
    for (let i = 0; i < pairs.length; i += 2) {
        pairs[i] = xs[pairs[i]];
        pairs[i + 1] = ys[pairs[i + 1]];
    }
    return pairs;
}

/// Myers' search with the furthest places of each round kept. Read from the end: an insertion wherever that is still
/// shortest, else a deletion, else a match.
function exact(p, q, limit, pairs) {
    let start = 0;
    while (start < p.length && start < q.length && p[start] === q[start]) start++;
    const n = p.length - start, m = q.length - start;
    const max = Math.min(limit, kExactEdits, n + m);
    const rounds = [];  // rounds[d][k + d]: the furthest x on the diagonal k = x - y after d edits; -1: none
    let found = -1;
    for (let d = 0; d <= max && found < 0; d++) {
        const now = new Int32Array(2 * d + 1).fill(-1), before = rounds[d - 1];
        for (let k = -d; k <= d; k += 2) {
            if (k > n || -k > m) continue;
            let x = d === 0 ? 0 : -1;
            if (d > 0) {
                const down = k < d ? before[k + d] : -1;        // an insertion, from the diagonal k + 1
                const right = k > -d ? before[k + d - 2] : -1;  // a deletion, from the diagonal k - 1
                if (down >= 0 && down - k <= m) x = down;
                if (right >= 0 && right < n && right + 1 > x) x = right + 1;
                if (x < 0) continue;
            }
            let y = x - k;
            while (x < n && y < m && p[start + x] === q[start + y]) { x++; y++; }
            now[k + d] = x;
            if (x === n && y === m) found = d;
        }
        rounds.push(now);
    }
    if (found < 0) return false;
    for (let x = n, y = m, d = found; x > 0 || y > 0;) {
        if (d > 0) {
            const before = rounds[d - 1], k = x - y;
            if (y > 0 && k + 1 <= d - 1 && before[k + d] >= x) { y--; d--; continue; }
            if (x > 0 && k - 1 >= 1 - d && before[k + d - 2] >= x - 1) { x--; d--; continue; }
        }
        x--;
        y--;
        pairs.push(start + y, start + x);
    }
    for (let i = start - 1; i >= 0; i--) pairs.push(i, i);
    pairs.reverse();
    return true;
}

/// For many edits: Myers' search from both ends, which keeps one round. It splits the lists in two where the searches
/// meet or, when that takes too long, at the furthest place.
function split(p, a0, a1, q, b0, b1, pairs, state) {
    for (;;) {
        while (a0 < a1 && b0 < b1 && p[a0] === q[b0]) pairs.push(a0++, b0++);
        let same = 0;
        while (a0 < a1 && b0 < b1 && p[a1 - 1] === q[b1 - 1]) { a1--; b1--; same++; }
        const meets = a0 < a1 && b0 < b1;
        let x = a1, y = b1;
        if (meets) {
            [x, y] = middle(p, a0, a1, q, b0, b1, state);
            split(p, a0, x, q, b0, y, pairs, state);
            if (same === 0) { a0 = x; b0 = y; continue; }
            split(p, x, a1, q, y, b1, pairs, state);
        }
        for (let i = 0; i < same; i++) pairs.push(a1 + i, b1 + i);
        return;
    }
}
function middle(p, a0, a1, q, b0, b1, state) {
    const n = a1 - a0, m = b1 - b0, delta = n - m, odd = (delta & 1) !== 0;
    const max = Math.min((n + m + 1) >> 1, state.cost < 0 ? 32 : kRounds), off = max + 1;
    const f = new Int32Array(2 * max + 3).fill(-1), r = new Int32Array(2 * max + 3).fill(-1);
    // The next place on the diagonal k of a search, or -1.
    const step = (v, d, k) => {
        if (d === 0) return 0;
        const down = v[off + k + 1], right = v[off + k - 1];
        let x = -1;
        if (down >= 0 && down - k <= m) x = down;
        if (right >= 0 && right < n && right + 1 > x) x = right + 1;
        return x;
    };
    let bx = 0, by = 0;
    for (let d = 0; d <= max; d++) {
        state.cost -= 2 * d + 2;
        for (let k = -d; k <= d; k += 2) {
            let x = k > n || -k > m ? -1 : step(f, d, k);
            if (x >= 0) {
                let y = x - k;
                while (x < n && y < m && p[a0 + x] === q[b0 + y]) { x++; y++; }
                if (x + y > bx + by) { bx = x; by = y; }
                const back = delta - k;
                if (odd && Math.abs(back) < d && r[off + back] >= 0 && x + r[off + back] >= n) return [a0 + x, b0 + y];
            }
            f[off + k] = x;
        }
        for (let k = -d; k <= d; k += 2) {
            let x = k > n || -k > m ? -1 : step(r, d, k);
            if (x >= 0) {
                let y = x - k;
                while (x < n && y < m && p[a1 - 1 - x] === q[b1 - 1 - y]) { x++; y++; }
                const forward = delta - k;
                if (!odd && Math.abs(forward) <= d && f[off + forward] >= 0 && x + f[off + forward] >= n) return [a1 - x, b1 - y];
            }
            r[off + k] = x;
        }
    }
    return [a0 + bx, b0 + by];
}

/// Two lists of keys as runs [kind, from, to]: 0 kept (places in the new list), -1 removed (in the old one), 1 added.
function runsOf(oldKeys, newKeys, limit) {
    const ids = new Map();
    const number = (key) => {
        let id = ids.get(key);
        if (id === undefined) ids.set(key, id = ids.size);
        return id;
    };
    const pairs = match(oldKeys.map(number), newKeys.map(number), limit);
    if (pairs === null) return undefined;
    const runs = [];
    let x = 0, y = 0;
    const gap = (toX, toY) => {
        if (toX > x) runs.push([-1, x, toX]);
        if (toY > y) runs.push([1, y, toY]);
    };
    for (let i = 0; i < pairs.length; i += 2) {
        gap(pairs[i], pairs[i + 1]);
        x = pairs[i] + 1;
        y = pairs[i + 1] + 1;
        const last = runs[runs.length - 1];
        if (last !== undefined && last[0] === 0) last[2] = y;
        else runs.push([0, y - 1, y]);
    }
    gap(oldKeys.length, newKeys.length);
    return runs;
}

// ---- lines, words, chars, arrays ----
const joined = (tokens) => tokens.join('');
function changes(a, b, runs, value) {
    return runs && runs.map(([kind, from, to]) =>
        ({ value: value((kind < 0 ? a : b).slice(from, to)), added: kind > 0, removed: kind < 0, count: to - from }));
}
function tokenDiff(oldText, newText, options, unsupported, splitter) {
    text(oldText, 'oldText');
    text(newText, 'newText');
    const o = optionsOf(options, unsupported);
    const limit = count(o, 'maxEditLength', Infinity), ignoreCase = flag(o, 'ignoreCase');
    const a = splitter(oldText), b = splitter(newText);
    const keys = (tokens) => (ignoreCase ? tokens.map((t) => t.toLowerCase()) : tokens);
    return changes(a, b, runsOf(keys(a), keys(b), limit), joined);
}
function words(oldText, newText, options) { return tokenDiff(oldText, newText, options, [...kUnsupported, 'intlSegmenter'], splitWords); }
function chars(oldText, newText, options) { return tokenDiff(oldText, newText, options, kUnsupported, (s) => Array.from(s)); }

/// The lines of both texts and their runs, for lines(), hunks() and createPatch().
function lineRuns(oldText, newText, o) {
    const limit = count(o, 'maxEditLength', Infinity);
    const ignoreCase = flag(o, 'ignoreCase'), trim = flag(o, 'ignoreWhitespace');
    if (flag(o, 'stripTrailingCr')) {
        oldText = oldText.replaceAll('\r\n', '\n');
        newText = newText.replaceAll('\r\n', '\n');
    }
    const a = splitLines(oldText), b = splitLines(newText);
    const keys = (lines) => {
        if (trim) lines = lines.map((l) => l.trim());
        return ignoreCase ? lines.map((l) => l.toLowerCase()) : lines;
    };
    return [a, b, runsOf(keys(a), keys(b), limit)];
}
function lines(oldText, newText, options) {
    text(oldText, 'oldText');
    text(newText, 'newText');
    const [a, b, runs] = lineRuns(oldText, newText, optionsOf(options, kUnsupportedLines));
    return changes(a, b, runs, joined);
}

function arrays(oldArray, newArray, options) {
    if (!Array.isArray(oldArray)) throw codes.ERR_INVALID_ARG_TYPE('oldArray', 'Array', oldArray);
    if (!Array.isArray(newArray)) throw codes.ERR_INVALID_ARG_TYPE('newArray', 'Array', newArray);
    const limit = count(optionsOf(options, [...kUnsupported, 'ignoreCase']), 'maxEditLength', Infinity);
    if (oldArray.length > 2 ** 28 || newArray.length > 2 ** 28) throw new RangeError('Out of memory');
    // (Each element is read one time. A getter may change both arrays.)
    const copy = (from) => {
        const out = [];
        for (let i = 0, n = from.length; i < n; i++) out.push(from[i]);
        return out;
    };
    const a = copy(oldArray), b = copy(newArray);
    // (A Map finds NaN again, === does not.)
    const key = (v) => (v !== v ? Symbol() : v);
    return changes(a, b, runsOf(a.map(key), b.map(key), limit), (tokens) => tokens);
}

// ---- hunks ----
function hunksOf(oldText, newText, o) {
    const context = count(o, 'context', 3);
    const [a, b, runs] = lineRuns(oldText, newText, o);
    if (runs === undefined) return undefined;
    const out = [];
    let hunk = null, x = 0, y = 0;
    const open = (back) => out.push(hunk = { oldStart: x - back + 1, oldLines: 0, newStart: y - back + 1, newLines: 0, lines: [] });
    const put = (sign, line) => {
        if (line.endsWith('\n')) hunk.lines.push(sign + line.slice(0, -1));
        else hunk.lines.push(sign + line, kNoNewline);
        if (sign !== '+') hunk.oldLines++;
        if (sign !== '-') hunk.newLines++;
    };
    runs.forEach(([kind, from, to], at) => {
        if (kind !== 0) {
            if (hunk === null) open(0);
            for (let i = from; i < to; i++) put(kind < 0 ? '-' : '+', kind < 0 ? a[i] : b[i]);
            if (kind < 0) x = to;
            else y = to;
            return;
        }
        const size = to - from, last = at === runs.length - 1;
        const whole = hunk !== null && !last && size <= 2 * context;
        if (hunk !== null) for (let i = from; i < (whole ? to : Math.min(to, from + context)); i++) put(' ', b[i]);
        x += size;
        y += size;
        if (whole || last) return;
        const before = Math.min(size, context);
        open(before);
        for (let i = to - before; i < to; i++) put(' ', b[i]);
    });
    return out;
}
function hunks(oldText, newText, options) {
    text(oldText, 'oldText');
    text(newText, 'newText');
    return hunksOf(oldText, newText, optionsOf(options, kUnsupportedLines));
}

// ---- file names, as Git writes them ----
const kEscapes = new Map([[7, 'a'], [8, 'b'], [9, 't'], [10, 'n'], [11, 'v'], [12, 'f'], [13, 'r'], [34, '"'], [92, '\\']]);
const kUnescapes = new Map([...kEscapes].map(([byte, c]) => [c, byte]));
function quoteName(name) {
    if (!/[^ -~]|["\\]|^ | $/.test(name)) return name;
    let out = '"';
    for (const byte of Buffer.from(name)) {
        if (kEscapes.has(byte)) out += '\\' + kEscapes.get(byte);
        else if (byte < 32 || byte > 126) out += '\\' + byte.toString(8).padStart(3, '0');
        else out += String.fromCharCode(byte);
    }
    return out + '"';
}
const kQuoted = '"(?:[^"\\\\]|\\\\(?:[abtnvfr"\\\\]|[0-3][0-7]{2}))*"';
const reQuoted = new RegExp('^' + kQuoted + '$');
/// The name in quotes; undefined when it is not quoted as Git quotes.
function unquoteName(name) {
    if (!reQuoted.test(name)) return undefined;
    const parts = [];
    for (const [, escaped, plain] of name.slice(1, -1).matchAll(/\\([0-7]{3}|.)|([^\\]+)/g))
        parts.push(plain !== undefined ? Buffer.from(plain) : Buffer.from([escaped.length === 3 ? parseInt(escaped, 8) : kUnescapes.get(escaped)]));
    return Buffer.concat(parts).toString();
}

function createPatch(oldText, newText, options) {
    text(oldText, 'oldText');
    text(newText, 'newText');
    const o = optionsOf(options, [...kUnsupportedLines, 'headerOptions']);
    for (const name of ['oldFileName', 'newFileName', 'oldHeader', 'newHeader']) if (o[name] !== undefined) text(o[name], 'options.' + name);
    const oldName = o.oldFileName ?? o.newFileName, newName = o.newFileName ?? o.oldFileName;
    for (const name of ['oldHeader', 'newHeader']) {
        if (o[name] === undefined) continue;
        if (oldName === undefined) throw badValue("The property 'options." + name + "' requires 'options.oldFileName' or 'options.newFileName'");
        if (/[\r\n]/.test(o[name])) throw badValue("The property 'options." + name + "' must not contain a line break");
    }
    const found = hunksOf(oldText, newText, o);
    if (found === undefined) return undefined;
    if (found.length === 0) return '';
    const out = [];
    const header = (sign, name, more) => sign + quoteName(name) + (more ? '\t' + more : name.includes(' ') ? '\t' : '');
    if (oldName !== undefined) out.push(header('--- ', oldName, o.oldHeader), header('+++ ', newName, o.newHeader));
    const range = (start, size) => (size === 0 ? start - 1 : start) + (size === 1 ? '' : ',' + size);
    for (const h of found) {
        out.push('@@ -' + range(h.oldStart, h.oldLines) + ' +' + range(h.newStart, h.newLines) + ' @@');
        for (const line of h.lines) out.push(line);
    }
    return out.join('\n') + '\n';
}

// ---- parsePatch ----
const reHunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const reSection = /^(?:Index: *\S|diff --git )/;
const reAfterNames = /^(?:@@|Index: |diff |Only in |Binary files |Property changes on: |GIT binary patch|=+\r?$|-- ?\r?$)/;

/// [name, header] of a "--- " or "+++ " line; undefined when it has no name.
function fileLine(line, sign) {
    if (line === undefined || !line.startsWith(sign)) return undefined;
    const [name, header = ''] = line.slice(4).replace(/\r$/, '').split('\t');
    if (name.trim() === '') return undefined;
    return [unquoteName(name) ?? (name[0] === '"' ? name : name.replaceAll('\\\\', '\\')), header.trim()];
}
/// The two names of a "diff --git" line, or null when the line does not say where the first one ends.
function gitNames(rest) {
    const quoted = new RegExp('^(' + kQuoted + '|.+?) (' + kQuoted + ')$').exec(rest) || new RegExp('^(' + kQuoted + ') (.+)$').exec(rest);
    if (quoted !== null) return [unquoteName(quoted[1]) ?? quoted[1], unquoteName(quoted[2]) ?? quoted[2]];
    if (!rest.startsWith('a/')) return null;
    const half = (rest.length - 1) / 2;
    if (rest.slice(half, half + 3) === ' b/' && rest.slice(2, half) === rest.slice(half + 3)) return [rest.slice(0, half), rest.slice(half + 1)];
    const parts = rest.split(' b/');
    return parts.length === 2 ? [parts[0], 'b/' + parts[1]] : null;
}
/// A line of a git section's header: true when it is one.
function gitHeader(file, row) {
    let m;
    if (/^(?:index |similarity index |dissimilarity index )/.test(row)) return true;
    if ((m = /^(old|new|new file|deleted file) mode (\d+)$/.exec(row)) !== null) {
        if (m[1] === 'new file') file.isCreate = true;
        if (m[1] === 'deleted file') file.isDelete = true;
        file[m[1] === 'old' || m[1] === 'deleted file' ? 'oldMode' : 'newMode'] = m[2];
        return true;
    }
    if ((m = /^(rename|copy) (from|to) (.+)$/.exec(row)) !== null) {
        const name = unquoteName(m[3]) ?? m[3];
        file[m[1] === 'rename' ? 'isRename' : 'isCopy'] = true;
        if (m[2] === 'from') file.oldFileName = 'a/' + name;
        else file.newFileName = 'b/' + name;
        return true;
    }
    if (/^(?:Binary files .* differ|GIT binary patch)$/.test(row)) return (file.isBinary = true);
    return false;
}

function parsePatch(patch) {
    const rows = text(patch, 'patch').split('\n');
    const trimmed = rows[rows.length - 1] !== '';
    const files = [];
    let file = null;
    let git = false;    // in the header of a git section
    let ruled = false;  // after an "Index:" line and its rule: a "diff --git" is of the same file
    let ended = false;  // a rule ended the file
    let i = 0;
    const strip = (at) => (rows[at] === undefined ? '' : rows[at].replace(/\r$/, ''));
    const open = () => { files.push(file = { hunks: [] }); git = ruled = ended = false; };
    const isPair = (at) => fileLine(rows[at], '--- ') !== undefined && fileLine(rows[at + 1], '+++ ') !== undefined;
    // A "---" or "+++" line with no partner is text when a new section comes next, and an error before a hunk or the end.
    let nextAt = -1, nextIsSection = false;
    const isText = (at) => {
        if (nextAt <= at) {
            nextIsSection = false;
            for (nextAt = at + 1; nextAt < rows.length; nextAt++) {
                nextIsSection = reSection.test(rows[nextAt]) || isPair(nextAt);
                if (nextIsSection || rows[nextAt].startsWith('@@')) break;
            }
        }
        return nextIsSection;
    };
    const readHunk = () => {
        const where = 'Hunk at line ' + (i + 1), header = rows[i], m = reHunk.exec(header);
        const [oldStart, oldLines, newStart, newLines] = m === null ? [Infinity] : [m[1], m[2] ?? 1, m[3], m[4] ?? 1].map(Number);
        if (!(Math.max(oldStart, oldLines, newStart, newLines) < 2 ** 31)) throw new SyntaxError(where + kNoHunkHeader);
        const list = [];
        let removed = 0, added = 0, changed = false;
        for (i++; i < rows.length && (removed < oldLines || added < newLines || rows[i][0] === '\\'); i++) {
            const row = rows[i], c = row[0], empty = row === '' || row === '\r';
            if (empty ? i === rows.length - 1 : !' +-\\'.includes(c)) throw new SyntaxError(where + ' contained invalid line ' + strip(i).slice(0, 256));
            list.push(row);
            if (c === '\\') continue;
            if (c !== '-') added++;
            if (c !== '+') removed++;
            if (c === '-' || c === '+') changed = true;
        }
        if (i === rows.length && trimmed && list.length > 0 && list[list.length - 1][0] !== '\\') {
            // The end of a trimmed patch: its last line ending, and up to three empty kept lines.
            const before = list.length > 1 ? list[list.length - 2] : file.hunks.length > 0 ? file.hunks[file.hunks.length - 1].lines.at(-1) : '';
            const cr = before.endsWith('\r') || header.endsWith('\r');
            if (cr && !list[list.length - 1].endsWith('\r')) list[list.length - 1] += '\r';
            const short = oldLines - removed;
            if (changed && short <= 3 && newLines - added === short) for (; removed < oldLines; removed++, added++) list.push(cr ? '\r' : '');
        }
        for (const [name, n, wanted] of [['Added', added, newLines], ['Removed', removed, oldLines]])
            if (n !== wanted) throw new SyntaxError(name + ' line count did not match for hunk at line ' + where.slice(13));
        if (i < rows.length && /^[ +-]/.test(rows[i]) && !/^-- ?\r?$/.test(rows[i]) && !isPair(i) && (fileLine(rows[i], '--- ') === undefined || isText(i)))
            throw new SyntaxError(where + ' has more lines than expected (expected ' + oldLines + ' old lines and ' + newLines + ' new lines)');
        return { oldStart: oldStart + (oldLines === 0), oldLines, newStart: newStart + (newLines === 0), newLines, lines: list };
    };

    while (i < rows.length) {
        const row = strip(i);
        const used = file !== null && (file.hunks.length > 0 || file.oldHeader !== undefined || file.isGit === true);
        let m;
        if (/^@@(?: |$)/.test(row)) {
            if (file === null || ended) open();
            git = ruled = false;
            file.hunks.push(readHunk());
            continue;
        }
        if ((m = /^Index: *(\S.*)$/.exec(row)) !== null || (m = /^diff(?: -r \w+)+ (.+)$/.exec(row)) !== null) {
            open();
            file.index = m[1].trim();
            ruled = /^=+$/.test(strip(i + 1));
            i += ruled ? 2 : 1;
            continue;
        }
        if (row.startsWith('diff --git ')) {
            if (!ruled || used) open();
            ruled = false;
            git = file.isGit = true;
            const names = gitNames(row.slice(11));
            if (names !== null) [file.oldFileName, file.newFileName] = names;
            i++;
            continue;
        }
        if (git && gitHeader(file, row)) {
            i++;
            continue;
        }
        if (isPair(i)) {
            if (file === null || ended || file.hunks.length > 0 || file.oldHeader !== undefined) open();
            [file.oldFileName, file.oldHeader] = fileLine(rows[i], '--- ');
            [file.newFileName, file.newHeader] = fileLine(rows[i + 1], '+++ ');
            git = ruled = false;
            i += 2;
            while (i < rows.length && rows[i].trim() === '') i++;
            if (i < rows.length && !reAfterNames.test(rows[i]) && !isPair(i)) throw new SyntaxError('Hunk at line ' + (i + 1) + kNoHunkHeader);
            continue;
        }
        const from = fileLine(rows[i], '--- '), to = fileLine(rows[i], '+++ ');
        if (from !== undefined || to !== undefined) {
            // After an "Index:" line and in the header of diff -c, it needs its partner.
            const own = file !== null && file.index !== undefined && !used && !ended;
            const contextDiff = from !== undefined && i > 0 && rows[i - 1].startsWith('*** ') && /^\*{15}/.test(strip(i + 1));
            if (own || contextDiff || !isText(i))
                throw new SyntaxError('Missing "' + (from ? '+++' : '---') + ' ..." file header for ' + (from || to)[0].slice(0, 256));
        } else if (/^={3,}$/.test(row) && file !== null) ended = true;
        git = ruled = false;
        i++;
    }
    return files;
}

// ---- applyPatch ----
function patchError(n, why) { return makeError(Error, 'ERR_PATCH_DOES_NOT_APPLY', 'Hunk ' + n + ' does not apply: ' + why); }
const kWrongEnd = 'the source does not end as the hunk says';
const kAlready = 'the source already has its changes';

/// The hunks of what applyPatch was given, as { oldStart, rows: [operation, text, no newline after it] }.
function hunksToApply(patch) {
    let where = 'patch';
    if (typeof patch === 'string') {
        const files = parsePatch(patch);
        if (files.length > 1) throw badValue("The argument 'patch' must change one file. Received a patch for " + files.length + ' files');
        const file = files[0];
        const says = file !== undefined && (file.hunks.length > 0 || ['oldHeader', 'isBinary', 'isRename', 'isCopy', 'oldMode', 'newMode'].some((k) => k in file));
        if (!says && patch.trim() !== '') throw new SyntaxError('The patch has no line that starts with "@@ -start,lines +start,lines @@"');
        if (file === undefined) return [];
        patch = file;
    }
    if (!Array.isArray(patch)) {
        if (patch !== null && typeof patch === 'object' && patch.isBinary) throw badValue("The argument 'patch' must change a text file. Received a binary patch");
        if (patch === null || typeof patch !== 'object' || !Array.isArray(patch.hunks)) throw codes.ERR_INVALID_ARG_TYPE('patch', ['string', 'object', 'Array'], patch);
        patch = patch.hunks;
        where = 'patch.hunks';
    }
    return Array.from(patch, (hunk, n) => {
        const at = where + '[' + n + ']';
        if (hunk === null || typeof hunk !== 'object') throw codes.ERR_INVALID_ARG_TYPE(at, 'object', hunk);
        const { oldStart, lines: list } = hunk;
        if (typeof oldStart !== 'number') throw codes.ERR_INVALID_ARG_TYPE(at + '.oldStart', 'number', oldStart);
        if (!Number.isInteger(oldStart) || oldStart < 0 || oldStart >= 2 ** 32) throw codes.ERR_OUT_OF_RANGE(at + '.oldStart', '>= 0 && <= 4294967295', oldStart);
        if (!Array.isArray(list)) throw codes.ERR_INVALID_ARG_TYPE(at + '.lines', 'Array', list);
        const rows = [];
        let crMarker = false;
        list.forEach((line, i) => {
            const name = at + '.lines[' + i + ']';
            if (typeof line !== 'string') throw codes.ERR_INVALID_ARG_TYPE(name, 'string', line);
            if (line[0] === '\\') {
                if (rows.length > 0) rows[rows.length - 1][2] = true;
                if (line.endsWith('\r')) crMarker = true;
            } else if (line === '' || line === '\r') rows.push([' ', line, false]);
            else if (' +-'.includes(line[0])) rows.push([line[0], line.slice(1), false]);
            else throw badValue("The property '" + name + "' must start with \" \", \"-\", \"+\" or \"\\\"");
        });
        return { oldStart, rows, crMarker };
    });
}

/// The line endings of the patch made those of the source, when each has one kind and they differ.
function convertEndings(list, source) {
    const lf = source.split('\n').length - 1, crlf = source.split('\r\n').length - 1;
    const all = list.flatMap((h) => h.rows), ended = all.filter((r) => !r[2]);
    if (lf > 0 && lf === crlf) {
        if (!ended.some((r) => r[1].endsWith('\r'))) for (const r of ended) r[1] += '\r';
        return;
    }
    if (crlf > 0 || !ended.every((r) => r[1].endsWith('\r')) || (ended.length === 0 && !list.some((h) => h.crMarker))) return;
    // (A source of one line with no newline does not show its kind.)
    for (const r of all) if ((r[2] || lf > 0) && r[1].endsWith('\r')) r[1] = r[1].slice(0, -1);
}

const kApplySteps = 2 ** 24;  // the lines that the search for moved hunks may look at in all

function applyPatch(source, patch, options) {
    text(source, 'source');
    if (options !== null && typeof options === 'object') {
        refuse(options, ['fuzzFactor', 'compareLine']);
        if (options.autoConvertLineEndings === false) throw badValue("The property 'options.autoConvertLineEndings' is not supported");
    }
    const list = hunksToApply(patch);
    if (list.length === 0) return source;
    convertEndings(list, source);

    const lines = source.split('\n');
    const closed = lines[lines.length - 1] === '';  // the source ends with a newline, or is empty
    if (closed) lines.pop();
    const size = lines.length;
    const out = [];
    let copied = 0;      // the lines of the source that are in 'out', or gone
    let shift = 0;       // how far from its place the previous hunk was
    let open = !closed;  // the last line of the result has no newline
    let steps = kApplySteps;

    list.forEach(({ oldStart, rows }, index) => {
        const n = index + 1;
        if (rows.length === 0) return;
        let olds = rows.filter((r) => r[0] !== '+');
        const news = rows.filter((r) => r[0] !== '-');
        const last = rows[rows.length - 1], keeps = rows.some((r) => r[0] === ' ');
        const oldOpen = olds.length > 0 && olds[olds.length - 1][2], newOpen = news.length > 0 && news[news.length - 1][2];
        const changesEnd = last[0] !== ' ' && (oldOpen || newOpen);
        // (The last lines are replaced: a "-" line stands before the "+" lines at the end.)
        const replacesEnd = last[0] === '+' && rows.findLast((r) => r[0] !== '+')?.[0] === '-';
        const start = Math.max(0, oldStart - 1), expected = Math.min(Math.max(0, start + shift), size);

        const endFits = (at) => {
            const atEnd = at + olds.length === size;
            if (changesEnd) return atEnd && closed === !oldOpen;
            return !atEnd || closed || last[0] === ' ' || replacesEnd;
        };
        const has = (at, wanted) => at >= 0 && at + wanted.length <= size && wanted.every((r, i) => lines[at + i] === r[1]);
        const already = () => news.length > olds.filter((r) => r[0] === ' ').length && has(expected, news) &&
            (!changesEnd || (expected + news.length === size && closed === !newOpen));
        if (keeps && already()) throw patchError(n, kAlready);

        let place = -1;
        if (olds.length === 0) {
            place = expected;
            if (place < copied) throw patchError(n, 'it goes before the end of the previous hunk');
            if (!endFits(place)) throw patchError(n, kWrongEnd);
        } else {
            const end = size - olds.length;
            const endFirst = index === list.length - 1 && (oldOpen || newOpen || (rows[0][0] === ' ' && last[0] !== ' '));
            for (const at of endFirst ? [end, expected] : [expected])
                if (place < 0 && at >= copied && has(at, olds) && endFits(at)) place = at;
            // An empty kept line at the end of the hunk can stand for the end of the source.
            const short = closed && size > 0 && last[0] === ' ' && last[1] === '' && end + 1 >= copied && has(end + 1, olds.slice(0, -1));
            if (place < 0 && !(short && end + 1 === expected)) {
                steps -= size - copied + olds.length;
                if (steps >= 0) place = nearest(lines, olds, copied, expected, endFits);
            }
            if (place < 0 && short) {
                olds = olds.slice(0, -1);
                rows.pop();
                place = end + 1;
            }
            if (place < 0) {
                const why = mismatch(lines, olds, expected);
                throw patchError(n, why !== kWrongEnd && already() ? kAlready : why);
            }
        }
        shift = place - start;

        // From the first changed line to the last: the next hunk may change what this one keeps after them.
        const first = rows.findIndex((r) => r[0] !== ' ');
        if (first < 0) return;
        for (; copied < place + first; copied++) out.push(lines[copied]);
        const to = rows.findLastIndex((r) => r[0] !== ' ');
        for (let i = first; i <= to; i++) {
            if (rows[i][0] !== '-') out.push(rows[i][1]);
            if (rows[i][0] !== '+') copied++;
        }
        if (changesEnd) open = newOpen;
    });
    for (; copied < size; copied++) out.push(lines[copied]);
    if (out.length === 0) return '';
    let total = out.length;
    for (const line of out) total += line.length;
    if (total > require('node/buffer').constants.MAX_STRING_LENGTH) throw makeError(Error, 'ERR_STRING_TOO_LONG', 'Cannot create a string longer than 0x1fffffe8 characters');
    return out.join('\n') + (open ? '' : '\n');
}

/// The place nearest to 'expected', from 'min' on, where the source has the lines (Knuth, Morris and Pratt's search), and
/// the later of two at the same distance; -1 when there is none.
function nearest(lines, olds, min, expected, endFits) {
    const n = olds.length, fail = new Int32Array(n);
    for (let i = 1, k = 0; i < n; i++) {
        while (k > 0 && olds[i][1] !== olds[k][1]) k = fail[k - 1];
        if (olds[i][1] === olds[k][1]) k++;
        fail[i] = k;
    }
    let best = -1;
    for (let i = min, k = 0; i < lines.length; i++) {
        while (k > 0 && lines[i] !== olds[k][1]) k = fail[k - 1];
        if (lines[i] === olds[k][1]) k++;
        if (k < n) continue;
        const at = i - n + 1;
        if (best >= 0 && Math.abs(at - expected) > Math.abs(best - expected)) break;
        if (endFits(at)) best = at;
        k = fail[k - 1];
    }
    return best;
}

function mismatch(lines, olds, expected) {
    for (let i = 0; i < olds.length; i++) {
        const wanted = olds[i][1], found = lines[expected + i];
        if (found === wanted) continue;
        const at = ' at line ' + (expected + i + 1) + ', found ';
        if (found === undefined) return 'expected ' + JSON.stringify(wanted.slice(0, 256)) + at + 'the end of the source';
        let same = 0;
        while (same < wanted.length && wanted[same] === found[same]) same++;
        const from = Math.max(0, same - 128);
        return 'expected ' + JSON.stringify(wanted.slice(from, from + 256)) + at + JSON.stringify(found.slice(from, from + 256));
    }
    return kWrongEnd;
}

module.exports = { diff: { lines, words, chars, arrays, hunks, createPatch, parsePatch, applyPatch } };
