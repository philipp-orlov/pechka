// What `pechka test` prints and counts: a line for each test, the errors, the summary; and the JUnit file.
'use strict';

const path = require('node/path');
const state = require('internal/test_state');
const { namesOf } = require('internal/test_fixtures');

const tty = !!(native.isatty && native.isatty(2)) && !process.env.NO_COLOR;
const color = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const green = color('32'), red = color('31'), dim = color('2'), yellow = color('33');
const out = (s) => process.stderr.write(s + '\n');
const kMarks = { pass: tty ? green('✓') : '(pass)', fail: tty ? red('✗') : '(fail)', skip: tty ? yellow('»') : '(skip)', todo: tty ? dim('✎') : '(todo)' };
const ms = (t) => dim(`[${t.toFixed(2)}ms]`);

const framesOf = (e) => String(e.stack || '').split('\n').filter((l) => /^\s+at /.test(l) && !l.includes('(pechka:') && !/\bat pechka:/.test(l)).map((l) => '      ' + l.trim());
const nameOf = (e) => (e instanceof Error ? String(e.name || 'Error') : 'Error');
const messageOf = (e) => (e instanceof Error ? String(e.message) : typeof e === 'string' ? e : require('internal/bun_inspect').inspect(e));
/// A failure as bun test shows it: the lines of the source, "error: " and the message, and the frames, indented by six.
function errorText(e) {
    if (e instanceof Error && (e[Symbol.toStringTag] === 'BuildMessage' || e[Symbol.toStringTag] === 'ResolveMessage')) return require('internal/messages').print(e).replace(/\n$/, '');
    if (!(e instanceof Error)) return 'error: ' + messageOf(e);
    const frames = framesOf(e);
    const name = nameOf(e);
    const head = `${name === 'Error' ? 'error' : name}: ${e.message}`;
    return require('internal/inspect').sourceExcerpt(frames) + [head, ...frames].join('\n');
}

const kInverted = {
    failing: "this test is marked as failing but it passed. Remove `.failing` if tested behavior now works",
    todo: "this test is marked as todo but passes. Remove `.todo` if tested behavior now works",
};
kInverted.fails = kInverted.failing;

// (Bun says so of every kind of hook.)
const kHookTimedOut = '  ^ a beforeEach/afterEach hook timed out for this test.';

/// The lines of the blocks around a test, and its own.
const linesOf = (node) => (node.parent === null ? [] : [...linesOf(node.parent), node.line]);

class Report {
    constructor(opts) {
        this.opts = opts;
        this.quiet = opts.onlyFailures || ['CLAUDECODE', 'REPL_ID', 'AGENT'].some((k) => process.env[k] === '1');
        this.counts = { pass: 0, fail: 0, skip: 0, todo: 0, errors: 0 };
        this.again = { skip: [], todo: [], fail: [] };  // the lines of the tests that did not pass
        this.expects = 0;
        this.filtered = 0;  // tests that -t leaves out
        this.snap = { added: 0, updated: 0, passed: 0, failed: 0 };
        this.bailed = false;
        this.dotted = false;
        this.files = [];    // for JUnit and --timings: { file, start, time, items }
    }

    // ---- lines ----
    startFile(file, silent = false) {
        this.file = path.relative(process.cwd(), file);
        this.headerShown = false;
        this.entry = { file: this.file, start: Date.now(), time: 0, items: [] };
        this.files.push(this.entry);
        if (!silent && !this.quiet && !this.opts.dots) this.fileHeader();
    }
    endFile(time) { this.entry.time = time; }
    /// The file's name before its first line (quiet: before its first failure).
    fileHeader() {
        if (this.headerShown) return;
        this.headerShown = true;
        if (!this.file) return;  // a preload script
        this.print('');
        this.print(this.file + ':');
    }
    print(s) {
        if (this.dotted) { this.dotted = false; process.stderr.write('\n'); }
        out(s);
    }
    dot(s) { this.dotted = true; process.stderr.write(s); }
    error(e) {
        this.fileHeader();
        this.print(errorText(e));
        this.annotate(e);
    }
    /// GitHub Actions shows an error at its line.
    annotate(e) {
        if (process.env.GITHUB_ACTIONS !== 'true') return;
        const at = /\(?([^()\s]+):(\d+):(\d+)\)?$/.exec(framesOf(e)[0] || '');
        const text = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
        out(`::error ${at ? `file=${path.relative(process.cwd(), at[1])},line=${at[2]},col=${at[3]},` : ''}title=${text(`error: ${messageOf(e).split('\n')[0]}`)}::${text(framesOf(e).join('\n'))}`);
    }
    /// An error of no test. `load`: the file did not load, which is a failure too.
    unhandled(e, load) {
        this.counts.errors++;
        if (load) this.counts.fail++;
        this.fileHeader();
        this.print('\n# Unhandled error between tests\n-------------------------------');
        this.error(e);
        this.print('-------------------------------\n');
        this.add({ names: ['(unhandled error)'], outcome: 'fail', time: 0, errors: [this.plain({ error: e })], earlier: [], expects: 0 });
        this.checkBail();
    }
    /// A beforeAll, afterAll or aroundAll hook failed: that is one failure, and the block's other tests do not count.
    hookFailed(suite, error, kind) {
        const names = suite.parent === null ? [] : namesOf(suite);
        const timedOut = error !== null && typeof error === 'object' && error.constructor === require('internal/test_run').TimedOut;
        if (!timedOut) this.error(error);
        this.counts.fail++;
        const name = [...names, '(unnamed)'].join(' > ');
        this.line('fail', name, timedOut ? error.ms : 0);
        if (timedOut) this.print(kHookTimedOut);
        this.add({ names: [...names, '(unnamed)'], lines: linesOf(suite), outcome: 'fail', time: 0, errors: [this.plain({ error, timeout: timedOut })], earlier: [], expects: 0 });
        this.checkBail();
    }
    line(outcome, name, time) {
        const text = `${kMarks[outcome]} ${outcome === 'skip' || outcome === 'todo' ? dim(name) : name}${time >= 0.005 ? ' ' + ms(time) : ''}`;
        if (outcome !== 'pass') this.again[outcome].push(text);
        this.fileHeader();
        this.print(text);
    }
    test(t, outcome, { time, attempts = 1, retried, repeated, inverted, timedOut, errors = [], earlier = [], expects = 0 }) {
        this.counts[outcome]++;
        const names = namesOf(t);
        this.add({ names, outcome, time, errors: errors.map(this.plain), earlier: earlier.map((list) => list.map(this.plain)), expects, lines: linesOf(t), inverted });
        const name = names.join(' > ') + (retried ? ` (attempt ${attempts})` : repeated ? ` (run ${attempts})` : '');
        if (outcome !== 'fail') {
            if (this.opts.dots) { if (!this.quiet) this.dot(outcome === 'pass' ? '.' : ''); } else if (!this.quiet) this.line(outcome, name, time);
            return;
        }
        this.line('fail', name, time);
        if (inverted) this.print(`  ^ ${kInverted[inverted]}`);
        else if (timedOut) this.print(timedOut.kind === undefined ? `  ^ this test timed out after ${timedOut.ms}ms.` : kHookTimedOut);
        this.checkBail();
    }
    checkBail() { if (this.opts.bail && this.counts.fail >= this.opts.bail) this.bailed = true; }

    // ---- the summary ----
    addSnapshots(store) { for (const k of Object.keys(this.snap)) this.snap[k] += store[k]; }
    /// The counts of another process.
    merge(r) {
        for (const k of Object.keys(this.counts)) this.counts[k] += r.counts[k];
        for (const k of Object.keys(this.snap)) this.snap[k] += r.snap[k];
        this.expects += r.expects;
        this.filtered += r.filtered;
        this.files.push(...r.files);
        this.checkBail();
    }
    data() { return { counts: this.counts, snap: this.snap, expects: this.expects, filtered: this.filtered, again: this.again, files: this.files, shuffled: this.shuffled }; }
    summary(fileCount, time) {
        const c = this.counts, sn = this.snap;
        this.print('');
        // After many tests: once more what did not pass.
        if (!this.quiet && !this.opts.dots && c.pass > 20) {
            const lists = [['skip', 'skipped'], ['todo', 'todo'], ['fail', 'failed']].filter(([k]) => this.again[k].length !== 0);
            for (const [k, what] of lists) out(`${this.again[k].length} tests ${what}:\n${this.again[k].join('\n')}\n${k === 'fail' ? '' : '\n'}`);
        }
        if (this.opts.randomize || this.shuffled) out(` --seed=${this.opts.seed}`);
        out(` ${green(c.pass + ' pass')}`);
        if (c.skip) out(` ${yellow(c.skip + ' skip')}`);
        if (c.todo) out(` ${dim(c.todo + ' todo')}`);
        if (this.filtered && !c.skip) out(` ${dim(this.filtered + ' filtered out')}`);
        out(` ${c.fail ? red(c.fail + ' fail') : dim(c.fail + ' fail')}`);
        if (c.errors) out(` ${red(`${c.errors} error${c.errors === 1 ? '' : 's'}`)}`);
        // As Bun counts: a snapshot -u rewrote is "added", and the "+" shows only when nothing passed.
        const added = sn.added + sn.updated;
        if (added || sn.failed) {
            const parts = [];
            if (sn.passed) parts.push(`${sn.passed} passed`);
            if (sn.failed) parts.push(`${sn.failed} failed`);
            if (added) parts.push(`${parts.length ? '' : '+'}${added} added`);
            out(`snapshots: ${parts.join(', ')}`);
        }
        if (this.expects) out(` ${!added && !sn.failed && sn.passed ? `${sn.passed} snapshots, ` : ''}${this.expects} expect() calls`);
        const total = c.pass + c.fail + c.skip + c.todo;
        out(`Ran ${total} test${total === 1 ? '' : 's'} across ${fileCount} file${fileCount === 1 ? '' : 's'}. ${ms(time)}`);
        if (this.bailed) out(`Bailed out after ${c.fail} failure${c.fail === 1 ? '' : 's'}`);
    }

    // ---- JUnit ----
    add(item) { if (this.entry !== undefined && this.opts.junit) this.entry.items.push(item); }
    /// An error as text: it has to pass between processes.
    plain({ error, uncaught, timeout }) {
        if (timeout) return { type: 'TimeoutError', message: 'test timed out' };
        const type = error instanceof Error ? (error.matcherName !== undefined ? 'AssertionError' : nameOf(error)) : 'Error';
        const message = messageOf(error);
        const frames = error instanceof Error ? framesOf(error).map((l) => l.replace(process.cwd() + path.sep, '').replace(/at <anonymous> \((.*)\)$/, 'at $1')) : [];
        return { type, message, text: `${type}: ${message}\n${frames.map((l) => l + '\n').join('')}`, uncaught };
    }
    junit() {
        const host = require('node/os').hostname();
        const esc = (s) => String(s).replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\ud800-\udfff]/g, '')
            .replace(/[&<>"'\n\r\t]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;', '\n': '&#10;', '\r': '&#13;', '\t': '&#9;' })[c]);
        const attrs = (o) => Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
        const seconds = (t) => String(Number((t / 1000).toFixed(6)));
        const flat = this.opts.junitSuites === 'flat';
        const total = (items) => ({ tests: items.length, assertions: items.reduce((n, i) => n + i.expects, 0), failures: items.filter((i) => i.outcome === 'fail').length,
            skipped: items.filter((i) => i.outcome === 'skip' || i.outcome === 'todo').length });
        const fault = (tag, e, pad) => `${pad}<${tag}${attrs({ type: e.type, message: e.message, uncaught: e.uncaught ? 'true' : undefined })}${e.text ? `>${esc(e.text)}</${tag}>` : ' />'}\n`;
        const testcase = (file, i, names, classname, pad) => {
            const inner = pad + '  ';
            let body = '';
            if (i.outcome === 'skip') body = `${inner}<skipped />\n`;
            else if (i.outcome === 'todo') body = `${inner}<skipped message="TODO" />\n`;
            else if (i.outcome === 'fail') {
                body = i.inverted ? fault('failure', { type: 'AssertionError', message: `test marked with .${i.inverted === 'todo' ? 'todo' : 'failing'}() did not throw` }, inner)
                    : fault('failure', i.errors[0] || { type: 'Error', message: 'failed' }, inner);
                for (const e of i.earlier) if (e.length) body += fault('rerunFailure', e[0], inner);
            } else for (const e of i.earlier) if (e.length) body += fault('flakyFailure', e[0], inner);
            const head = `${pad}<testcase${attrs({ name: names.join(' > '), classname, time: seconds(i.time), file, line: i.lines && i.lines[i.lines.length - 1], assertions: i.expects })}`;
            return body === '' ? `${head} />\n` : `${head}>\n${body}${pad}</testcase>\n`;
        };
        /// The tests of a block, and the blocks in it, in their order.
        const block = (file, items, depth, pad) => {
            let text = '';
            for (let k = 0; k < items.length;) {
                const i = items[k];
                if (flat || i.names.length <= depth + 1) {
                    text += testcase(file, i, flat ? i.names : i.names.slice(depth), flat ? file : i.names.slice(0, depth).reverse().join(' > '), pad);
                    k++;
                    continue;
                }
                const name = i.names[depth];
                let end = k;
                while (end < items.length && items[end].names.length > depth + 1 && items[end].names[depth] === name) end++;
                const inner = items.slice(k, end);
                text += `${pad}<testsuite${attrs({ name, file, line: i.lines && i.lines[depth], ...total(inner), time: seconds(inner.reduce((n, x) => n + x.time, 0)), hostname: host })}>\n${block(file, inner, depth + 1, pad + '  ')}${pad}</testsuite>\n`;
                k = end;
            }
            return text;
        };
        const env = process.env;
        const ci = env.GITHUB_RUN_ID && env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : env.CI_JOB_URL;
        const commit = env.GITHUB_SHA || env.CI_COMMIT_SHA || env.GIT_SHA;
        const properties = [['ci', ci], ['commit', commit]].filter(([, v]) => v).map(([name, value]) => `      <property${attrs({ name, value })} />\n`).join('');
        const all = this.files.flatMap((f) => f.items);
        let text = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites${attrs({ name: 'bun test', ...total(all), time: seconds(this.files.reduce((n, f) => n + f.time, 0)) })}>\n`;
        for (const f of this.files) {
            text += `  <testsuite${attrs({ name: f.file, file: f.file, ...total(f.items), time: seconds(f.time), timestamp: new Date(f.start).toISOString(), hostname: host })}>\n`;
            if (properties) text += `    <properties>\n${properties}    </properties>\n`;
            text += block(f.file, f.items, 0, '    ') + '  </testsuite>\n';
        }
        return text + '</testsuites>\n';
    }
}

module.exports = { Report, errorText, out };
