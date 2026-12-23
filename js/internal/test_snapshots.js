// The snapshots of bun:test and vitest: the .snap files in the format of the runner that made them, the inline ones in the
// test file, and those with a file of their own.
'use strict';

const fs = require('node/fs');
const path = require('node/path');
const state = require('internal/test_state');
const { fmt, snapshotText, prettyFormat, compared } = require('internal/test_print');

const kHeads = { bun: '// Bun Snapshot v1, https://bun.sh/docs/test/snapshots', vitest: '// Vitest Snapshot v1, https://vitest.dev/guide/snapshot.html' };
const kOverride = 'To override, set the environment variable CI=false.';
const escape = (t) => t.replace(/\\|`|\$\{/g, '\\$&');
const trimmed = (t) => t.replace(/^\n/, '').replace(/\n$/, '');

/// The snapshots of a test file: __snapshots__/<file>.snap is a module of `exports[...] = \`...\`;` lines, read by running it.
class Store {
    constructor(testFile) {
        this.file = path.join(path.dirname(testFile), '__snapshots__', path.basename(testFile) + '.snap');
        this.entries = new Map();
        this.numbers = new Map();  // how many snapshots a name has so far
        this.used = new Set();
        this.keep = [];            // names of tests that did not run or failed: -u leaves their snapshots
        this.inline = [];
        this.changed = false;
        this.added = this.updated = this.passed = this.failed = 0;
        this.head = null;
        this.format = null;
        let text = null;
        try { text = fs.readFileSync(this.file, 'utf8'); } catch {}
        if (text === null) return;
        this.head = text.split('\n', 1)[0].trimEnd();
        this.format = /^\/\/ (Jest|Vitest) Snapshot v1/.exec(this.head)?.[1].toLowerCase() || 'bun';
        if (this.format === 'bun') this.head = kHeads.bun;
        const entries = {};
        try { require('internal/code_strings').allowed(() => new Function('exports', text))(entries); } catch (e) { throw new Error(`Failed to parse snapshot file ${this.file}: ${e.message}`); }
        for (const k of Object.keys(entries)) this.entries.set(k, entries[k]);
    }
    /// A new file is in the format of the module that `test` came from.
    formatFor(rec) {
        if (this.format === null) { this.format = rec.vitest ? 'vitest' : 'bun'; this.head = kHeads[this.format]; }
        return this.format;
    }
    keyFor(rec, hint) {
        const name = rec.testName.join(this.format === 'vitest' ? ' > ' : ' ') + (hint ? (this.format === 'vitest' ? ' > ' : ': ') + hint : '');
        const n = (this.numbers.get(name) || 0) + 1;
        this.numbers.set(name, n);
        rec.snapshots.set(name, (rec.snapshots.get(name) || 0) + 1);
        return `${name} ${n}`;
    }
    /// A test starts again (retry, repeats): its snapshots have the same numbers as before.
    rewind(rec) { for (const [name, n] of rec.snapshots) this.numbers.set(name, this.numbers.get(name) - n); }
    save() {
        if (this.inline.length !== 0) writeInline(this.inline);
        if (state.update) {
            const separator = this.format === 'vitest' ? ' > ' : ' ';
            const kept = this.format === 'bun' ? [] : this.keep.map((names) => names.join(separator));
            for (const key of this.entries.keys()) {
                if (this.used.has(key) || kept.some((name) => key.startsWith(name) && /^(?:: .*| > .*)? \d+$/s.test(key.slice(name.length)))) continue;
                this.entries.delete(key);
                this.changed = true;
            }
        }
        if (!this.changed) return;
        const entries = [...this.entries];
        if (this.format !== 'bun') entries.sort((a, b) => natural(a[0], b[0]));
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(this.file, this.head + '\n' + entries.map(([k, v]) => `\nexports[\`${escape(k)}\`] = \`${escape(v)}\`;\n`).join(''));
    }
}
/// The order of Jest and Vitest: the numbers in a text by their value.
function natural(a, b) {
    const x = a.split(/(\d+)/), y = b.split(/(\d+)/);
    for (let i = 0; i < x.length && i < y.length; i++) {
        if (x[i] === y[i]) continue;
        return i % 2 === 1 && Number(x[i]) !== Number(y[i]) ? Number(x[i]) - Number(y[i]) : x[i] < y[i] ? -1 : 1;
    }
    return x.length - y.length;
}

/// A template's text as an inline snapshot holds it: without the first and last line when they are blank, and without
/// the indentation all its lines share.
function dedent(t) {
    let lines = t.split('\n');
    if (lines.length > 1 && lines[0].trim() === '') lines = lines.slice(1);
    if (lines.length > 1 && lines[lines.length - 1].trim() === '') lines = lines.slice(0, -1);
    let common = Infinity;
    for (const l of lines) if (l.trim() !== '') common = Math.min(common, l.length - l.trimStart().length);
    if (common === Infinity) common = 0;
    return lines.map((l) => l.slice(common)).join('\n');
}
/// The test file's frame of a stack: { file, line, column } of the call (the column is the matcher's name).
function callSite(stack) {
    for (const l of String(stack).split('\n').slice(1)) {
        if (l.includes('pechka:')) continue;
        const m = /(?:\(|at )(?:async )?([^()]+?):(\d+):(\d+)\)?\s*$/.exec(l);
        if (m) return { file: m[1].replace(/^file:\/\//, ''), line: Number(m[2]), column: Number(m[3]) };
    }
    return null;
}

/// Inline snapshots into their test files, as Bun writes them: a one-line text in place; a longer one from the next line,
/// two spaces in from the call's line, the closing backtick at the call's indentation.
function writeInline(sites) {
    const { mask } = require('internal/macros');
    const byFile = new Map();
    for (const s of sites) {
        if (!byFile.has(s.file)) byFile.set(s.file, []);
        byFile.get(s.file).push(s);
    }
    for (const [file, list] of byFile) {
        let src;
        try { src = fs.readFileSync(file, 'utf8'); } catch { continue; }
        const code = mask(src);
        const lineStarts = [0];
        for (let i = 0; i < src.length; i++) if (src[i] === '\n') lineStarts.push(i + 1);
        const edits = [];
        for (const s of list) {
            const start = lineStarts[s.line - 1];
            if (start === undefined) continue;
            const lineEnd = src.indexOf('\n', start) < 0 ? src.length : src.indexOf('\n', start);
            let at = start + s.column - 1;
            if (!code.startsWith(s.name, at)) at = code.indexOf(s.name, start);  // the column should name it; else its line
            if (at < 0 || at > lineEnd) continue;
            let open = at + s.name.length;
            while (/\s/.test(code[open])) open++;
            if (code[open] !== '(') continue;
            // The arguments: the snapshot is the last one, after the property matchers if there are some.
            let from = open + 1, end = from;
            for (let depth = 0; end < code.length; end++) {
                if ('([{'.includes(code[end])) depth++;
                else if (')]}'.includes(code[end]) && depth-- === 0) break;
                else if (code[end] === ',' && depth === 0 && src.slice(end + 1).trimStart()[0] === '`') from = end + 1;
            }
            while (/\s/.test(src[from])) from++;
            let to = from, before = '';
            if (src[from] === '`' || src[from] === '"' || src[from] === "'") {
                const quote = src[from];
                to = from + 1;
                while (to < src.length && src[to] !== quote) to += src[to] === '\\' ? 2 : 1;
                to++;
            } else if (src[from] !== ')') {
                if (!s.matchers) continue;
                to = end;
                while (/[\s,]/.test(src[to - 1])) to--;
                from = to;
                before = ', ';
            }
            const indent = /^[ \t]*/.exec(src.slice(start, lineEnd))[0];
            const body = s.text.includes('\n')
                ? '`\n' + s.text.split('\n').map((l) => (l ? indent + '  ' + escape(l) : '')).join('\n') + '\n' + indent + '`'
                : '`' + escape(s.text) + '`';
            edits.push({ from, to, body: before + body });
        }
        edits.sort((a, b) => b.from - a.from);
        for (const e of edits) src = src.slice(0, e.from) + e.body + src.slice(e.to);
        fs.writeFileSync(file, src);
    }
}

/// The matchers of snapshots; each runs with a Check of internal/test_expect as `this`.
function matchers({ equals }) {
    const isObject = (v) => v !== null && typeof v === 'object';
    function use(check) {
        const rec = check.record || state.running();
        if (state.snapshots === null || rec.testName === null) throw new Error(`${check.name}() can only be used in a test`);
        if (check.negated) check.fail('', 'Matcher error: Snapshot matchers cannot be used with not');
        return { rec, store: state.snapshots };
    }
    /// The value with the property matchers in place of what they match.
    function withMatchers(check, wanted) {
        const { actual } = check;
        if (wanted === undefined) return actual;
        if (!isObject(actual)) check.fail('propertyMatchers', 'Matcher error: received value must be an object when the matcher has properties');
        if (!equals(actual, wanted, { subset: true })) {
            state.snapshots.failed++;
            check.fail('propertyMatchers', `Expected propertyMatchers to match properties from received object\n\nReceived: ${fmt(actual)}`);
        }
        const merge = (a, b) => {
            if (!isObject(a) || !isObject(b) || typeof b.asymmetricMatch === 'function') return b;
            const out = Array.isArray(a) ? a.slice() : Object.assign(Object.create(Object.getPrototypeOf(a)), a);
            for (const k of Object.keys(b)) out[k] = merge(a[k], b[k]);
            return out;
        };
        return merge(actual, wanted);
    }
    /// What the function threw, or what a promise that rejected had.
    function thrownBy(check) {
        if (check.mode !== null) return check.actual;
        if (typeof check.actual !== 'function') check.fail('', 'Matcher error: Received value must be a function');
        let result;
        try { result = check.actual(); } catch (e) { return e; }
        const s = native.promiseState(result);
        if (s !== undefined && s[0] === 2) { result.then(undefined, () => {}); return s[1]; }
        return check.fail('', 'Matcher error: Received function did not throw');
    }
    const messageOf = (e) => (e !== null && e !== undefined && e.message !== undefined ? e.message : String(e));

    function inFile(check, textIn, hint) {
        const { rec, store } = use(check);
        const text = textIn(store.formatFor(rec));
        const key = store.keyFor(rec, hint), have = store.entries.get(key);
        store.used.add(key);
        if (have === text) { store.passed++; return; }
        if (have === undefined && state.ci && !state.update)
            throw new Error(`Snapshot creation is disabled in CI environments unless --update-snapshots is used\n${kOverride}\n\nSnapshot name: ${fmt(key)}\nReceived: ${text}`);
        if (have === undefined || state.update) {
            store.entries.set(key, text);
            store.changed = true;
            if (have === undefined) store.added++; else store.updated++;
            return;
        }
        store.failed++;
        check.fail('expected', compared(have, text));
    }
    /// The text is the argument itself. A missing one (or a wrong one, with -u) is written into the test file when the file
    /// is done, at the call the stack names.
    function inline(check, textIn, given, matchers) {
        const { rec, store } = use(check);
        if (given !== undefined && typeof given !== 'string') throw new TypeError(`${check.name}() expects a string`);
        const have = given === undefined ? undefined : dedent(given);
        const text = trimmed(textIn(rec.vitest ? 'vitest' : 'bun'));
        if (have !== undefined && (have === text || ['bun', 'jest', 'vitest'].some((format) => trimmed(textIn(format)) === have))) { store.passed++; return; }
        if (have === undefined && state.ci && !state.update)
            check.fail('', `Matcher error: Inline snapshot creation is disabled in CI environments unless --update-snapshots is used.\n${kOverride}\n\nReceived: ${text}`);
        if (have === undefined || state.update) {
            const site = callSite((check.at || new Error()).stack);
            if (site === null) throw new Error(`${check.name}(): could not find the call in the test file`);
            const same = store.inline.find((s) => s.file === site.file && s.line === site.line && s.column === site.column);
            if (same === undefined) store.inline.push({ ...site, name: check.name, text, matchers });
            else if (same.text !== text) check.fail('', `Matcher error: Multiple inline snapshots for the same call must all have the same value:\n\n${compared(same.text, text)}`);
            if (have === undefined) store.added++; else store.updated++;
            return;
        }
        store.failed++;
        check.fail('expected', compared(have, text));
    }
    const kError = (e) => (format) => snapshotText(format === 'vitest' ? e : messageOf(e), format);

    return {
        toMatchSnapshot(a, b) {
            const wanted = isObject(a) ? a : undefined;
            const value = withMatchers(this, wanted);
            inFile(this, (format) => snapshotText(value, format), wanted === undefined && typeof a === 'string' ? a : b);
        },
        toThrowErrorMatchingSnapshot(hint) { inFile(this, kError(thrownBy(this)), hint); },
        toMatchInlineSnapshot(a, b) {
            const wanted = isObject(a) ? a : undefined;
            const value = withMatchers(this, wanted);
            inline(this, (format) => snapshotText(value, format), wanted === undefined ? a : b, wanted !== undefined);
        },
        toThrowErrorMatchingInlineSnapshot(given) { inline(this, kError(thrownBy(this)), given, false); },
        async toMatchFileSnapshot(file, hint) {
            const { rec, store } = use(this);
            store.keyFor(rec, hint);
            const at = path.resolve(path.dirname(state.currentFile), file);
            const text = typeof this.actual === 'string' ? this.actual : prettyFormat(this.actual);
            let have;
            try { have = fs.readFileSync(at, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
            if (have === text) { store.passed++; return; }
            if (have === undefined && state.ci && !state.update)
                throw new Error(`Snapshot creation is disabled in CI environments unless --update-snapshots is used\n${kOverride}\n\nSnapshot file: ${fmt(at)}\nReceived: ${text}`);
            if (have === undefined || state.update) {
                fs.mkdirSync(path.dirname(at), { recursive: true });
                fs.writeFileSync(at, text);
                if (have === undefined) store.added++; else store.updated++;
                return;
            }
            store.failed++;
            this.fail('expected', compared(have, text));
        },
    };
}

module.exports = { Store, matchers, callSite };
