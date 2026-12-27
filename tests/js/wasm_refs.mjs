// References that WebAssembly holds: an externref in a table, a global, a parameter and a result is the value that went
// in; a table lets go of what leaves it; instances that share a table go when nothing holds them; a JavaScript function
// that an instance imports lives while anything can still call it, and goes with the instance when the two only hold
// each other. Memory stays level.
import { readFileSync } from 'node:fs';
const section = (id, body) => [id, body.length, ...body];
const header = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
const name = (s) => [s.length, ...[...s].map((c) => c.charCodeAt(0))];

// (table 2 externref) "t", (global (mut externref)) "g", "set" (i32, externref), "setg" (externref),
// "same" (externref) -> externref, "swap" (externref) -> externref: the global's value out, the parameter in.
const refs = new Uint8Array([
  ...header,
  ...section(1, [0x03, 0x60, 0x02, 0x7f, 0x6f, 0x00, 0x60, 0x01, 0x6f, 0x00, 0x60, 0x01, 0x6f, 0x01, 0x6f]),
  ...section(3, [0x04, 0x00, 0x01, 0x02, 0x02]),
  ...section(4, [0x01, 0x6f, 0x00, 0x02]),
  ...section(6, [0x01, 0x6f, 0x01, 0xd0, 0x6f, 0x0b]),
  ...section(7, [0x06, ...name('t'), 0x01, 0x00, ...name('g'), 0x03, 0x00, ...name('set'), 0x00, 0x00,
    ...name('setg'), 0x00, 0x01, ...name('same'), 0x00, 0x02, ...name('swap'), 0x00, 0x03]),
  ...section(10, [0x04,
    0x08, 0x00, 0x20, 0x00, 0x20, 0x01, 0x26, 0x00, 0x0b,
    0x06, 0x00, 0x20, 0x00, 0x24, 0x00, 0x0b,
    0x04, 0x00, 0x20, 0x00, 0x0b,
    0x08, 0x00, 0x23, 0x00, 0x20, 0x00, 0x24, 0x00, 0x0b]),
]);
// Imports the table "env" "t" (1 funcref) and puts its function "f" (returns 42) in element 0; "call0" calls element 0.
const user = new Uint8Array([
  ...header,
  ...section(1, [0x01, 0x60, 0x00, 0x01, 0x7f]),
  ...section(2, [0x01, ...name('env'), ...name('t'), 0x01, 0x70, 0x00, 0x01]),
  ...section(3, [0x02, 0x00, 0x00]),
  ...section(7, [0x02, ...name('f'), 0x00, 0x00, ...name('call0'), 0x00, 0x01]),
  ...section(9, [0x01, 0x00, 0x41, 0x00, 0x0b, 0x01, 0x00]),
  ...section(10, [0x02, 0x04, 0x00, 0x41, 0x2a, 0x0b, 0x07, 0x00, 0x41, 0x00, 0x11, 0x00, 0x00, 0x0b]),
]);

const { exports: x } = new WebAssembly.Instance(new WebAssembly.Module(refs));
const o = { n: 1 };
const sym = Symbol('s');
console.log(x.same(o) === o, x.same('text'), x.same(7.5), x.same(undefined), x.same(null), x.same(sym) === sym);
x.set(0, o);
x.set(1, 'one');
console.log(x.t.get(0) === o, x.t.get(1), x.g.value);
x.setg(o);
console.log(x.g.value === o, x.swap('next') === o, x.g.value, x.swap(null), x.g.value);
x.t.set(0, 'zero');
x.t.grow(2, o);
console.log(x.t.length, x.t.get(0), x.t.get(2) === o, x.t.get(3) === o);
x.g.value = sym;
console.log(x.g.value === sym, x.swap(o) === sym, x.g.value === o);

const rss = () => process.memoryUsage().rss;
// Under a sanitizer freed memory is kept for a while (AddressSanitizer's quarantine, 256 MB), so the resident size tells
// nothing there. Such a build reserves terabytes of address space: that is how it is known.
let instrumented = false;
try { instrumented = Number(/^VmSize:\s*(\d+)/m.exec(readFileSync('/proc/self/status', 'utf8'))[1]) > 1e9; } catch { }
// Without what is tested here the three loops below keep 433, 25 and 43 MB; with it 0, 0 and 1 MB.
const within = (grown) => instrumented || grown < 16 * 1024 * 1024;
const collect = () => { if (globalThis.Bun) Bun.gc(true); else if (globalThis.gc) gc(); };
// The engine keeps the pages of freed blocks for a moment (250 ms, small ones up to a second), for the next to use.
const settle = async () => { collect(); await new Promise((r) => setTimeout(r, 1100)); collect(); };

// Values that go in and come out, and values that replace each other in one place: none stays behind.
let sum = 0;
const round = (n) => {
  for (let i = 0; i < n; i++) {
    const v = { i, pad: 'p' + i };
    sum += x.same(v).i & 1;
    x.set(i & 1, v);
    x.setg('s' + i);
    sum += x.t.get(i & 1) === v ? 1 : 0;
  }
};
round(200000);
await settle();
const before = rss();
round(1500000);
await settle();
console.log('externref churn', sum, within(rss() - before));

// Instances that put their function in a table of the host's, one after another.
const m = new WebAssembly.Module(user);
let got = 0;
const link = (n) => {
  for (let i = 0; i < n; i++) {
    const t = new WebAssembly.Table({ element: 'anyfunc', initial: 1 });
    const inst = new WebAssembly.Instance(m, { env: { t } });
    got += inst.exports.call0() === 42 && t.get(0) === inst.exports.f ? 1 : 0;
  }
};
link(2000);
await settle();
const mid = rss();
link(20000);
await settle();
console.log('linked instances', got, within(rss() - mid));
// One table, many instances in turn: each takes the place of the one before.
const shared = new WebAssembly.Table({ element: 'anyfunc', initial: 1 });
let calls = 0;
for (let i = 0; i < 20000; i++) {
  new WebAssembly.Instance(m, { env: { t: shared } });
  calls += shared.get(0)();
}
await settle();
console.log('one table', calls, within(rss() - mid));

// ---- JavaScript functions that WebAssembly imports.
// Imports "env" "h" (() -> i32); "run" calls it, "val" returns 5; a memory of one page, "mem"; "h" is exported again.
const importer = new Uint8Array([
  ...header,
  ...section(1, [0x01, 0x60, 0x00, 0x01, 0x7f]),
  ...section(2, [0x01, ...name('env'), ...name('h'), 0x00, 0x00]),
  ...section(3, [0x02, 0x00, 0x00]),
  ...section(5, [0x01, 0x00, 0x01]),
  ...section(7, [0x04, ...name('run'), 0x00, 0x01, ...name('val'), 0x00, 0x02, ...name('mem'), 0x02, 0x00, ...name('h'), 0x00, 0x00]),
  ...section(10, [0x02, 0x04, 0x00, 0x10, 0x00, 0x0b, 0x04, 0x00, 0x41, 0x05, 0x0b]),
]);
// Imports "env" "h" (() -> i32) and the table "env" "t" (1 funcref), and puts its "f", which calls "h", in element 0;
// "call0" calls element 0.
const caller = new Uint8Array([
  ...header,
  ...section(1, [0x01, 0x60, 0x00, 0x01, 0x7f]),
  ...section(2, [0x02, ...name('env'), ...name('h'), 0x00, 0x00, ...name('env'), ...name('t'), 0x01, 0x70, 0x00, 0x01]),
  ...section(3, [0x02, 0x00, 0x00]),
  ...section(7, [0x02, ...name('f'), 0x00, 0x01, ...name('call0'), 0x00, 0x02]),
  ...section(9, [0x01, 0x00, 0x41, 0x00, 0x0b, 0x01, 0x01]),
  ...section(10, [0x02, 0x04, 0x00, 0x10, 0x00, 0x0b, 0x07, 0x00, 0x41, 0x00, 0x11, 0x00, 0x00, 0x0b]),
]);
// A table of one funcref, "t"; "call0" calls element 0.
const owner = new Uint8Array([
  ...header,
  ...section(1, [0x01, 0x60, 0x00, 0x01, 0x7f]),
  ...section(3, [0x01, 0x00]),
  ...section(4, [0x01, 0x70, 0x00, 0x01]),
  ...section(7, [0x02, ...name('t'), 0x01, 0x00, ...name('call0'), 0x00, 0x00]),
  ...section(10, [0x01, 0x07, 0x00, 0x41, 0x00, 0x11, 0x00, 0x00, 0x0b]),
]);
const mc = new WebAssembly.Module(importer), mcaller = new WebAssembly.Module(caller), mo = new WebAssembly.Module(owner);
const junk = () => { const a = []; for (let i = 0; i < 20000; i++) a.push({ i, s: 'x' + i }); return a.length; };
let ok = 0, n = 0;
const check = (got, want) => { n++; if (got === want) ok++; else console.log('MISMATCH', n, got, want); };

// A table of the host's keeps an instance whose only trace is its function there, and that instance its import.
{
  const t = new WebAssembly.Table({ element: 'anyfunc', initial: 1 });
  for (let i = 0; i < 300; i++) {
    (() => { new WebAssembly.Instance(mcaller, { env: { h: () => 100 + i, t } }); })();
    if (i % 50 === 0) { collect(); junk(); collect(); }
    check(t.get(0)(), 100 + i);
  }
}
// The same through the table of another instance.
{
  const a = new WebAssembly.Instance(mo);
  for (let i = 0; i < 300; i++) {
    (() => { new WebAssembly.Instance(mcaller, { env: { h: () => 200 + i, t: a.exports.t } }); })();
    if (i % 50 === 0) { collect(); junk(); collect(); }
    check(a.exports.call0(), 200 + i);
  }
}
// An import exported again and imported by another instance: the first instance is gone, the function is not.
{
  const later = [];
  for (let i = 0; i < 200; i++) {
    const h = (() => { const first = new WebAssembly.Instance(mc, { env: { h: () => 300 + i } }); return first.exports.h; })();
    later.push(new WebAssembly.Instance(mc, { env: { h } }));
  }
  collect(); junk(); collect();
  for (let i = 0; i < later.length; i++) check(later[i].exports.run(), 300 + i);
}
// A global that holds a function, and a table element set from JavaScript.
{
  const globals = [], tables = [];
  for (let i = 0; i < 200; i++) {
    const t0 = new WebAssembly.Table({ element: 'anyfunc', initial: 1 });
    const f = (() => new WebAssembly.Instance(mcaller, { env: { h: () => 400 + i, t: t0 } }).exports.f)();
    globals.push(new WebAssembly.Global({ value: 'anyfunc', mutable: true }, f));
    const t = new WebAssembly.Table({ element: 'anyfunc', initial: 2 });
    t.set(1, f);
    tables.push(t);
  }
  collect(); junk(); collect();
  for (let i = 0; i < globals.length; i++) { check(globals[i].value(), 400 + i); check(tables[i].get(1)(), 400 + i); }
  // What a place lets go of is no longer kept by it; what it takes instead is.
  const values = globals.map((g) => g.value);
  for (let i = 0; i < globals.length; i++) { globals[i].value = values[(i + 1) % values.length]; tables[i].set(1, null); }
  collect(); junk(); collect();
  for (let i = 0; i < globals.length; i++) check(globals[i].value(), 400 + (i + 1) % globals.length);
}
console.log('kept', ok + '/' + n);

// Cycles that only the collector can find, each through an import: the instance's own exports, the table the
// instance's function is in, and a function of another instance that imports this one's.
let hits = 0;
const cycles = (count) => {
  for (let i = 0; i < count; i++) {
    const pad = new Array(64).fill(i);
    let inst;
    inst = new WebAssembly.Instance(mc, { env: { h: () => inst.exports.val() + pad.length } });
    hits += inst.exports.run();
    const t = new WebAssembly.Table({ element: 'anyfunc', initial: 1 });
    const u = new WebAssembly.Instance(mcaller, { env: { h: () => t.length + pad.length, t } });
    hits += u.exports.call0();
    let second;
    const first = new WebAssembly.Instance(mc, { env: { h: () => second.exports.val() + 1 } });
    second = new WebAssembly.Instance(mc, { env: { h: first.exports.run } });
    hits += second.exports.run();
  }
};
cycles(1000);
await settle();
const level = rss();
cycles(6000);
await settle();
console.log('cycles', hits, within(rss() - level));

// The same through an externref: an object in a table or a global that reaches the table, the global or the instance
// again -- a closure over the exports, a table that holds itself. What a table or a global has stays while they do,
// with nothing else to keep it, and is the value that went in.
const mrefs = new WebAssembly.Module(refs);
let found = 0;
const held = (count) => {
  for (let i = 0; i < count; i++) {
    const { exports: e } = new WebAssembly.Instance(mrefs);
    const pad = new Array(64).fill(i);
    e.set(0, { e, pad, call: () => e.same(i) });
    e.setg(() => e.t.get(0));
    const host = new WebAssembly.Table({ element: 'externref', initial: 2 });
    host.set(1, { host, e });
    e.set(1, host);
    const g = new WebAssembly.Global({ value: 'externref', mutable: true }, null);
    g.value = { g, e, host };
    found += e.t.get(0).call() === i ? 1 : 0;
    found += e.g.value().pad[5] === i ? 1 : 0;
    found += e.t.get(1).get(1).e === e ? 1 : 0;
    found += g.value.g === g ? 1 : 0;
  }
};
held(8000);  // (garbage waits for a collection: so much of it is there at any time)
await settle();
const floor = rss();
const stay = new WebAssembly.Instance(mrefs).exports;
const many = new WebAssembly.Table({ element: 'externref', initial: 2000 });
for (let i = 0; i < 2000; i++) many.set(i, { n: i, text: 'v' + i });
stay.setg({ n: -1 });
stay.set(0, { n: -2 });
held(6000);
await settle();
let same = 0;
for (let i = 0; i < 2000; i++) same += many.get(i).n === i && many.get(i).text === 'v' + i ? 1 : 0;
for (let r = 0; r < 50; r++)
  for (let i = 0; i < 2000; i++) many.set(i, { n: r + i });
await settle();
for (let i = 0; i < 2000; i++) same += many.get(i).n === 49 + i ? 1 : 0;
console.log('externref cycles', found, within(rss() - floor), same, stay.g.value.n, stay.t.get(0).n, stay.swap(null).n, stay.g.value);
