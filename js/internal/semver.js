// Semantic versions and npm's ranges (match-bun.md T2-09): what `pechka install` resolves with, and `Bun.semver`.
// Ranges as node-semver reads them: `||`, hyphen ranges, comparators, `~`, `^`, x-ranges and partial versions. A
// prerelease satisfies a range only when a comparator of the same set names a prerelease of the same version.
'use strict';

const kVersion = /^\s*[v=]*\s*(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?\s*$/;
const kPartial = /^[v=]*(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-.]+)?$/;

const kNone = [];  // the prerelease and build of a plain version (never changed)
/// `major.minor.patch` and nothing else, the form of nearly every version: read with no regular expression and no
/// array made (a manifest has thousands, and a range looks at each). Null for any other form.
function parsePlain(v) {
    let major = 0, minor = 0, patch = 0, part = 0, digits = 0;
    for (let i = 0; i < v.length; i++) {
        const c = v.charCodeAt(i);
        if (c >= 48 && c <= 57) {
            if (++digits > 15) return null;
            if (part === 0) major = major * 10 + c - 48;
            else if (part === 1) minor = minor * 10 + c - 48;
            else patch = patch * 10 + c - 48;
        } else if (c === 46 && digits > 0 && part < 2) {
            part++;
            digits = 0;
        } else {
            return null;
        }
    }
    return part === 2 && digits > 0 ? { major, minor, patch, prerelease: kNone, build: kNone } : null;
}

/// A version, or null.
function parse(v) {
    if (typeof v !== 'string') return null;
    const plain = parsePlain(v);
    if (plain !== null) return plain;
    const m = kVersion.exec(v);
    if (!m) return null;
    return {
        major: +m[1], minor: +m[2], patch: +m[3],
        prerelease: m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? +p : p)) : [],
        build: m[5] ? m[5].split('.') : [],
    };
}

function comparePre(a, b) {
    if (!a.length && !b.length) return 0;
    if (!a.length) return 1;
    if (!b.length) return -1;
    for (let i = 0; ; i++) {
        if (i >= a.length && i >= b.length) return 0;
        if (i >= a.length) return -1;
        if (i >= b.length) return 1;
        const x = a[i], y = b[i];
        if (x === y) continue;
        const xn = typeof x === 'number', yn = typeof y === 'number';
        if (xn && !yn) return -1;
        if (!xn && yn) return 1;
        return x < y ? -1 : 1;
    }
}

function compareParsed(a, b) {
    return (a.major - b.major) || (a.minor - b.minor) || (a.patch - b.patch) || comparePre(a.prerelease, b.prerelease);
}

/// -1, 0 or 1; a string that is no version sorts first.
function compare(a, b) {
    const x = typeof a === 'string' ? parse(a) : a, y = typeof b === 'string' ? parse(b) : b;
    if (!x || !y) return x ? 1 : y ? -1 : 0;
    const c = compareParsed(x, y);
    return c < 0 ? -1 : c > 0 ? 1 : 0;
}

const isX = (p) => p === undefined || p === 'x' || p === 'X' || p === '*';
const ver = (major, minor, patch, pre) => ({ major, minor, patch, prerelease: pre || [], build: [] });
const ZERO = ['0'].map(() => 0);  // the `-0` that makes `<2.0.0-0` exclude 2.0.0's prereleases
const op = (o, v) => ({ op: o, v });

/// The comparators of one partial version with an operator in front.
function desugar(operator, text) {
    const m = kPartial.exec(text);
    if (!m) throw new TypeError(`Invalid comparator: ${operator}${text}`);
    const pre = m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? +p : p)) : [];
    const M = isX(m[1]) ? null : +m[1], N = isX(m[2]) ? null : +m[2], P = isX(m[3]) ? null : +m[3];
    switch (operator) {
        case '^': {
            if (M === null) return [op('>=', ver(0, 0, 0))];
            const lo = ver(M, N || 0, P || 0, pre);
            if (M > 0 || N === null) return [op('>=', lo), op('<', ver(M + 1, 0, 0, ZERO))];
            if (N > 0 || P === null) return [op('>=', lo), op('<', ver(0, N + 1, 0, ZERO))];
            return [op('>=', lo), op('<', ver(0, 0, P + 1, ZERO))];
        }
        case '~': case '~>': {
            if (M === null) return [op('>=', ver(0, 0, 0))];
            const lo = ver(M, N || 0, P || 0, pre);
            if (N === null) return [op('>=', lo), op('<', ver(M + 1, 0, 0, ZERO))];
            return [op('>=', lo), op('<', ver(M, N + 1, 0, ZERO))];
        }
        case '': case '=': {
            if (M === null) return [op('>=', ver(0, 0, 0))];
            if (N === null) return [op('>=', ver(M, 0, 0)), op('<', ver(M + 1, 0, 0, ZERO))];
            if (P === null) return [op('>=', ver(M, N, 0)), op('<', ver(M, N + 1, 0, ZERO))];
            return [op('=', ver(M, N, P, pre))];
        }
        case '>': {
            if (M === null) return [op('<', ver(0, 0, 0, ZERO))];  // nothing
            if (N === null) return [op('>=', ver(M + 1, 0, 0))];
            if (P === null) return [op('>=', ver(M, N + 1, 0))];
            return [op('>', ver(M, N, P, pre))];
        }
        case '>=': return M === null ? [op('>=', ver(0, 0, 0))] : [op('>=', ver(M, N || 0, P || 0, pre))];
        case '<': {
            if (M === null) return [op('<', ver(0, 0, 0, ZERO))];
            if (N === null) return [op('<', ver(M, 0, 0, ZERO))];
            if (P === null) return [op('<', ver(M, N, 0, ZERO))];
            return [op('<', ver(M, N, P, pre))];
        }
        case '<=': {
            if (M === null) return [op('>=', ver(0, 0, 0))];
            if (N === null) return [op('<', ver(M + 1, 0, 0, ZERO))];
            if (P === null) return [op('<', ver(M, N + 1, 0, ZERO))];
            return [op('<=', ver(M, N, P, pre))];
        }
    }
    throw new TypeError(`Invalid operator: ${operator}`);
}

const rangeCache = new Map();
/// A range as sets of comparators (any set may match; all comparators of a set must).
function parseRange(range) {
    const key = String(range);
    let sets = rangeCache.get(key);
    if (sets) return sets;
    sets = key.split('||').map((part) => {
        let s = part.trim();
        const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(s);
        if (hyphen) {
            const lo = desugar('>=', hyphen[1]);
            const hiMatch = kPartial.exec(hyphen[2]);
            const full = hiMatch && !isX(hiMatch[3]) && !isX(hiMatch[2]) && !isX(hiMatch[1]);
            return lo.concat(desugar(full ? '<=' : '<=', hyphen[2]));
        }
        s = s.replace(/(<=|>=|~>|[<>=~^])\s+/g, '$1');  // `>= 1.2` is `>=1.2`
        if (s === '' || s === '*' || s === 'x' || s === 'X' || s === 'latest') return [op('>=', ver(0, 0, 0))];
        const out = [];
        for (const token of s.split(/\s+/)) {
            const m = /^(<=|>=|~>|[<>=~^]?)(.*)$/.exec(token);
            out.push(...desugar(m[1], m[2]));
        }
        return out;
    });
    if (rangeCache.size > 2000) rangeCache.clear();
    rangeCache.set(key, sets);
    return sets;
}

function test(c, v) {
    const d = compareParsed(v, c.v);
    switch (c.op) {
        case '=': return d === 0;
        case '>': return d > 0;
        case '>=': return d >= 0;
        case '<': return d < 0;
        case '<=': return d <= 0;
    }
    return false;
}

function satisfies(version, range, options) {
    const v = typeof version === 'string' ? parse(version) : version;
    if (!v) return false;
    let sets;
    try { sets = parseRange(range); } catch { return false; }
    return satisfiesSets(v, sets, options && options.includePrerelease);
}
/// A parsed version against a parsed range.
function satisfiesSets(v, sets, includePrerelease) {
    for (const set of sets) {
        if (!set.every((c) => test(c, v))) continue;
        if (!v.prerelease.length || includePrerelease) return true;
        // A prerelease only within a set that names one of the same version.
        if (set.some((c) => c.v.prerelease.length && c.v.prerelease !== ZERO && c.v.major === v.major && c.v.minor === v.minor && c.v.patch === v.patch))
            return true;
    }
    return false;
}

function maxSatisfying(versions, range) {
    return maxSatisfyingLazy(versions, new Array(versions.length).fill(null), range);
}
/// The highest of `versions` that satisfies `range`, for a caller that asks many ranges of one long list: `parsed` is
/// its array of the same length, filled here as versions are looked at (null: not looked at yet; false: no version).
/// A version with a prerelease is not even parsed unless the range names a prerelease.
function maxSatisfyingLazy(versions, parsed, range) {
    let sets;
    try { sets = parseRange(range); } catch { return null; }
    let pre = false;
    for (const set of sets) for (const c of set) if (c.v.prerelease.length && c.v.prerelease !== ZERO) pre = true;
    let best = null, bestParsed = null;
    for (let i = 0; i < versions.length; i++) {
        const s = versions[i];
        if (!pre && s.indexOf('-') >= 0) continue;
        let p = parsed[i];
        if (p === null) p = parsed[i] = parse(s) || false;
        if (p === false || !satisfiesSets(p, sets, false)) continue;
        if (bestParsed === null || compareParsed(p, bestParsed) > 0) { best = s; bestParsed = p; }
    }
    return best;
}

function validRange(range) {
    try { parseRange(range); return true; } catch { return false; }
}

module.exports = { parse, compare, satisfies, maxSatisfying, maxSatisfyingLazy, validRange, valid: (v) => (parse(v) ? v.trim().replace(/^[v=]+/, '') : null) };
