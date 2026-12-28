// A module with more than one memory: imported, its own, exported; growth from both sides; the same memory under two numbers.
// The module: (import "e" "a" (memory 1 4)) (import "e" "b" (memory 1 4)) (memory (export "own") 1 2) (export "a" (memory 0))
// put(m, at, v), get(m, at), copy(at, from, n) from memory 0 to 2, size(m), grow(m, n), alias(at, v).
const u = (n) => { const o = []; do { const b = n & 127; n >>>= 7; o.push(n ? b | 128 : b); } while (n); return o; };
const vec = (a) => [...u(a.length), ...a.flat()], sec = (id, b) => [id, ...u(b.length), ...b];
const str = (s) => [...u(s.length), ...Buffer.from(s)];
const I = 0x7f, get = (i) => [0x20, i];
const each = (f) => [0x02, 0x40, 0x02, 0x40, 0x02, 0x40, ...get(0), 0x0e, 2, 0, 1, 2, 0x0b, ...f(0), 0x0f, 0x0b, ...f(1), 0x0f, 0x0b, ...f(2)];
const bodies = [
    each((m) => [...get(1), ...get(2), 0x36, 0x42, m, 0]),
    each((m) => [...get(1), 0x28, 0x42, m, 0]),
    [...get(0), ...get(1), ...get(2), 0xfc, 10, 2, 0],
    each((m) => [0x3f, m]),
    each((m) => [...get(1), 0x40, m]),
    // a[at] = v; b[at] = v + 1; a[at] * 1000 + b[at]
    [...get(0), ...get(1), 0x36, 2, 0, ...get(0), ...get(1), 0x41, 1, 0x6a, 0x36, 0x42, 1, 0, ...get(0), 0x28, 2, 0, 0x41, ...[0xe8, 7], 0x6c, ...get(0), 0x28, 0x42, 1, 0, 0x6a],
];
const types = [[[I, I, I], []], [[I, I], [I]], [[I], [I]]], of = [0, 1, 0, 2, 1, 1], names = ['put', 'get', 'copy', 'size', 'grow', 'alias'];
const bytes = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...sec(1, vec(types.map(([p, r]) => [0x60, ...vec(p.map((t) => [t])), ...vec(r.map((t) => [t]))]))),
    ...sec(2, vec([[...str('e'), ...str('a'), 2, 1, 1, 4], [...str('e'), ...str('b'), 2, 1, 1, 4]])),
    ...sec(3, vec(of.map((t) => [t]))), ...sec(5, vec([[1, 1, 2]])),
    ...sec(7, vec([...names.map((n, i) => [...str(n), 0, i]), [...str('own'), 2, 2], [...str('a'), 2, 0]])),
    ...sec(10, vec(bodies.map((b) => [...u(b.length + 2), 0, ...b, 0x0b]))),
    ...sec(11, vec([[2, 2, 0x41, 8, 0x0b, ...vec([[1], [2], [3], [4]])], [0, 0x41, 0, 0x0b, ...vec([[9]])]]))]);
const attempt = (f) => { try { return f(); } catch (e) { return e.constructor.name; } };
const compiled = new WebAssembly.Module(bytes);
console.log(WebAssembly.Module.imports(compiled).map((x) => x.kind + ' ' + x.name).join(), WebAssembly.Module.exports(compiled).map((x) => x.kind + ' ' + x.name).join());
const memory = () => new WebAssembly.Memory({ initial: 1, maximum: 4 });
const a = memory(), b = memory();
const x = new WebAssembly.Instance(compiled, { e: { a, b } }).exports;
console.log(x.a === a, x.own !== a, x.own.buffer.byteLength, x.get(2, 8).toString(16), x.get(0, 0), x.get(1, 0));
x.put(0, 100, 11); x.put(1, 100, 22); x.put(2, 100, 33);
console.log(new Int32Array(a.buffer)[25], new Int32Array(b.buffer)[25], new Int32Array(x.own.buffer)[25], x.get(0, 100), x.get(1, 100), x.get(2, 100));
console.log(attempt(() => x.get(1, 65536)), b.grow(1), x.size(0), x.size(1), x.size(2), x.get(1, 65536), attempt(() => x.get(0, 65536)), attempt(() => x.get(1, 131069)));
const before = x.own.buffer;
console.log(x.grow(2, 1), x.grow(2, 1), before.byteLength, x.own.buffer.byteLength, x.get(2, 131068), attempt(() => x.put(2, 131069, 1)));
x.copy(131068, 100, 4);
console.log(x.get(2, 131068), attempt(() => x.copy(131069, 100, 4)), x.alias(200, 5));
const same = new WebAssembly.Instance(compiled, { e: { a, b: a } }).exports;
let sum = 0;
for (let i = 0; i < 20000; i++) sum += same.alias(i & 4095, i & 1023);
console.log(sum, same.grow(0, 1), same.size(1), x.size(0), x.size(1), attempt(() => new WebAssembly.Instance(compiled, { e: { a } })));
for (const C of ['Memory', 'Table']) for (const address of ['i64', 'x', null, 'i32', undefined])
    console.log(C, address, attempt(() => new WebAssembly[C]({ address, initial: 1, element: 'anyfunc' }) instanceof WebAssembly[C]));
