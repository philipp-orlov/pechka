// Bun.Terminal on Windows: a pseudo console (ConPTY). The console draws a screen, so the test looks for marks in what
// it gives, with the escape sequences taken out. (Windows only: tests/run_js_tests.sh skips it elsewhere.)
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, '');

/// Waits until `text()` holds `mark`.
async function until(text, mark) {
    for (let i = 0; i < 400 && !strip(text()).includes(mark); i++) await Bun.sleep(5);
    return strip(text()).includes(mark);
}
const cmd = (line) => ['cmd', '/d', '/c', line];

// A terminal of its own, used by two children in turn: it stays open after each.
let seen = '';
let ends = 0;
const t = new Bun.Terminal({ cols: 100, rows: 30, data(term, d) { seen += term === t && Buffer.isBuffer(d) ? d.toString() : '?'; }, exit() { ends++; } });
console.log('flags', t.inputFlags, t.outputFlags, t.localFlags, t.controlFlags, t.setRawMode(true), t.closed);
const p = Bun.spawn(cmd('mode con & echo done1'), { terminal: t });
console.log(p.stdin, p.stdout, p.stderr, p.terminal === t, 'code', await p.exited);
console.log('first', await until(() => seen, 'done1'), /Lines:\s+30/.test(strip(seen)), /Columns:\s+100/.test(strip(seen)));
console.log(t.resize(120, 40));
const p2 = Bun.spawn(cmd('mode con & echo second'), { terminal: t });
console.log('code', await p2.exited, await until(() => seen, 'second'), /Columns:\s+120/.test(strip(seen)), ends, t.closed);
console.log('close', t.close(), t.closed, ends);

// Options in place of a Terminal: input reaches the child, and the stream ends when the child does.
let out = '';
const done = new Promise((resolve) => {
    const r = Bun.spawn(cmd('set /p x= & call echo got:%x% & exit 3'), {
        terminal: { cols: 90, rows: 20, data(term, d) { out += d.toString(); }, exit(term, code, signal) { resolve([code, signal, term === r.terminal]); } },
    });
    console.log(r.terminal.constructor.name, r.terminal.write('abc\r'));
    r.exited.then((code) => console.log('code', code));
});
console.log('ended', await done, strip(out).includes('got:abc'));

// (Not tested here: the interrupt character reaches the child as CTRL_C_EVENT, but a child of a process that ignores
// Ctrl+C, as one under Git Bash's `timeout` does, ignores it too.)

// Closing the terminal hangs up: the child ends.
const h = Bun.spawn(cmd('ping -n 30 127.0.0.1 > nul'), { terminal: {} });
await Bun.sleep(200);
const started = Date.now();
h.terminal.close();
console.log('hangup', (await h.exited) !== 0, Date.now() - started < 5000);

// A terminal that is not held lets the program end.
new Bun.Terminal({ data() {} }).unref();
