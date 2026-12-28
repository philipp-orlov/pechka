// Bun.Terminal and the `terminal` option of Bun.spawn: a child on a pseudo-terminal.
const T = Bun.Terminal;
console.log(T.length, T.name, Object.getOwnPropertyNames(T.prototype).join(' '), T.prototype[Symbol.toStringTag]);
for (const bad of [() => T(), () => new T(), () => new T(1), () => new T({ name: 5 })]) {
    try { bad(); } catch (e) { console.log(e.constructor.name, e.code, e.message); }
}

/// Waits until `text()` holds `mark`.
async function until(text, mark) {
    for (let i = 0; i < 400 && !text().includes(mark); i++) await Bun.sleep(5);
    return text();
}

// A terminal of its own, used by two children in turn.
let seen = '';
let drains = 0;
const t = new T({
    cols: 100, rows: 30,
    data(term, data) { seen += (term === t && Buffer.isBuffer(data)) ? data.toString() : '?'; },
    exit(term, code, signal) { console.log('exit', term === t, code, signal); },
    drain() { drains++; },
});
console.log(t);
console.log(String(t), Object.keys(t), t.closed);
// With no child the line discipline echoes what is written.
console.log('write', t.write('hello\n'), t.write(new Uint8Array([65, 10])), t.write(''));
console.log(JSON.stringify(await until(() => seen, 'A\r\n')), await until(() => String(drains > 0), 'true') === 'true');
for (const bad of [() => t.write(), () => t.write(5), () => t.resize(), () => t.resize(0, 0), () => t.resize(70000, 5), () => t.resize('a', 'b'), () => t.resize(10, 0)]) {
    try { bad(); } catch (e) { console.log(e.constructor.name, e.message); }
}
t.setRawMode(true);
console.log('raw', t.inputFlags, t.outputFlags, t.localFlags, t.controlFlags);
t.setRawMode(false);
console.log('cooked', t.inputFlags, t.outputFlags, t.localFlags, t.controlFlags);
t.localFlags = t.localFlags & ~8;  // no echo
console.log('no echo', t.localFlags);
t.localFlags = t.localFlags | 8;
console.log(t.resize(120, 40), t.ref(), t.unref(), t.ref());

seen = '';
const p = Bun.spawn(['sh', '-c', 'stty size; test -t 0 && test -t 1 && test -t 2 && echo all-tty; echo $TERM; echo done1'], { terminal: t, env: { ...process.env, TERM: 'dumb' } });
console.log(p.stdin, p.stdout, p.stderr, p.terminal === t);
console.log('code', await p.exited);
console.log(JSON.stringify(await until(() => seen, 'done1\r\n')), t.closed);
seen = '';
await Bun.spawn(['echo', 'second'], { terminal: t }).exited;
console.log(JSON.stringify(await until(() => seen, 'second\r\n')));

console.log('close', t.close(), t.closed, t.close());
for (const bad of [() => t.write('z'), () => t.resize(10, 10), () => t.setRawMode(true), () => Bun.spawn(['echo'], { terminal: t })]) {
    try { bad(); } catch (e) { console.log(e.constructor.name, e.code, e.message); }
}
console.log('flags', t.inputFlags, t.outputFlags, t.localFlags, t.controlFlags);

// Options in place of a Terminal: the stream ends when the child does.
let out = '';
let ended;
const done = new Promise((resolve) => { ended = resolve; });
const r = Bun.spawn(['sh', '-c', 'stty size; read x; echo got:$x; exit 3'], {
    terminal: { cols: 90, rows: 20, data(term, d) { out += d.toString(); }, exit(term, code, signal) { ended([code, signal, term === r.terminal]); } },
    stdout: 'pipe',
});
console.log(r.stdin, r.stdout, r.stderr, r.terminal.constructor.name, r.terminal.closed);
await until(() => out, '20 90\r\n');
r.terminal.write('abc\n');
console.log('code', await r.exited);
console.log('ended', await done, JSON.stringify(out));
// A terminal made for the child controls the child's session: a resize reaches the child as SIGWINCH and the interrupt
// character as SIGINT.
out = '';
const q = Bun.spawn(['sh', '-c', 'trap "stty size; echo winch" WINCH; trap "echo int; exit 7" INT; echo ready; while :; do sleep 0.05; done'], {
    terminal: { data(term, d) { out += d.toString(); } },
});
await until(() => out, 'ready');
q.terminal.resize(90, 20);
await until(() => out, 'winch');
q.terminal.write('\x03');
console.log('code', await q.exited, JSON.stringify(await until(() => out, 'int\r\n')));
try { Bun.spawnSync(['echo'], { terminal: {} }); } catch (e) { console.log(e.constructor.name, e.code, e.message); }
{
    const d = new T({});
    const gone = d[Symbol.asyncDispose]();
    console.log(gone instanceof Promise, await gone, d.closed);
}
// A terminal that is not held lets the program end.
new T({ data() {} }).unref();
