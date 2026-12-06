// References that WebAssembly holds: an externref in a table, a global, a parameter and a result is the value that went
// in; a table lets go of what leaves it; instances that share a table go when nothing holds them. Memory stays level.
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
const settle = () => { if (globalThis.Bun) Bun.gc(true); else if (globalThis.gc) gc(); };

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
settle();
const before = rss();
round(1500000);
settle();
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
settle();
const mid = rss();
link(20000);
settle();
console.log('linked instances', got, within(rss() - mid));
// One table, many instances in turn: each takes the place of the one before.
const shared = new WebAssembly.Table({ element: 'anyfunc', initial: 1 });
let calls = 0;
for (let i = 0; i < 20000; i++) {
  new WebAssembly.Instance(m, { env: { t: shared } });
  calls += shared.get(0)();
}
settle();
console.log('one table', calls, within(rss() - mid));
