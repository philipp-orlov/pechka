// WebAssembly: a module made here byte by byte, linked with a function, a memory, a global and a table of JavaScript.
const leb = (n) => { const o = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return o; };
const section = (id, body) => [id, ...leb(body.length), ...body];
const vec = (items) => [...leb(items.length), ...items.flat()];
const name = (s) => [...leb(s.length), ...Buffer.from(s)];
const I32 = 0x7f, I64 = 0x7e, F64 = 0x7c;
const types = vec([[0x60, 2, I32, I32, 1, I32], [0x60, 1, I32, 1, I32], [0x60, 0, 1, I32], [0x60, 1, I64, 1, I64], [0x60, 1, F64, 1, F64]]);
const imports = vec([
    [...name('env'), ...name('add'), 0, 0],
    [...name('env'), ...name('mem'), 2, 0, 1],
    [...name('env'), ...name('g'), 3, I32, 0],
    [...name('env'), ...name('tbl'), 1, 0x70, 0, 2],
]);
const bodies = [
    ['callAdd', 0, [0x20, 0, 0x20, 1, 0x10, 0]],
    ['peek', 1, [0x20, 0, 0x2d, 0, 0]],
    ['getG', 2, [0x23, 0]],
    ['next', 3, [0x20, 0, 0x42, 1, 0x7c]],
    ['div', 0, [0x20, 0, 0x20, 1, 0x6d]],
    ['callTable', 0, [0x20, 1, 0x20, 0, 0x11, 1, 0]],
    ['grow', 1, [0x20, 0, 0x40, 0]],
    ['sqrt', 4, [0x20, 0, 0x9f]],
    ['twice', 1, [0x20, 0, 0x41, 2, 0x6c]],
];
const functions = vec(bodies.map((b) => [b[1]]));
const exports = vec([...bodies.map((b, i) => [...name(b[0]), 0, i + 1]), [...name('memory'), 2, 0], [...name('table'), 1, 0]]);
const code = vec(bodies.map((b) => { const body = [0, ...b[2], 0x0b]; return [...leb(body.length), ...body]; }));
const bytes = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...section(1, types), ...section(2, imports), ...section(3, functions),
    ...section(7, exports), ...section(10, code)]);

console.log(typeof WebAssembly, String(WebAssembly), WebAssembly.validate(bytes), WebAssembly.validate(bytes.subarray(0, 20)));
const module = new WebAssembly.Module(bytes);
console.log(WebAssembly.Module.imports(module).map((i) => `${i.module}.${i.name}:${i.kind}`).join(' '));
console.log(WebAssembly.Module.exports(module).map((e) => `${e.name}:${e.kind}`).join(' '));
console.log(WebAssembly.Module.customSections(module, 'name').length);

const memory = new WebAssembly.Memory({ initial: 1, maximum: 3 });
const table = new WebAssembly.Table({ element: 'anyfunc', initial: 2 });
const g = new WebAssembly.Global({ value: 'i32' }, 42);
let calls = 0;
const env = { add: (a, b) => { calls++; return a + b + 0.9; }, mem: memory, g, tbl: table };
const instance = new WebAssembly.Instance(module, { env });
const e = instance.exports;
console.log(e.callAdd(2, 3), calls, e.getG(), e.next(41n), e.next(2n ** 63n - 1n), e.sqrt(2), e.memory === memory, e.table === table);
console.log(e.callAdd.length, typeof e.callAdd.name, Object.isFrozen(e), Object.getPrototypeOf(e), e.callAdd('7', 8.9), e.callAdd());
new Uint8Array(memory.buffer)[5] = 77;
console.log(e.peek(5), memory.buffer === memory.buffer, memory.buffer.byteLength);
try { e.peek(70000); } catch (x) { console.log(x instanceof WebAssembly.RuntimeError, x instanceof Error, x.name); }
try { e.div(1, 0); } catch (x) { console.log(x.constructor === WebAssembly.RuntimeError); }
try { e.div(-2147483648, -1); } catch (x) { console.log(x.name); }
console.log(e.div(-7, 2), e.div(7, -2));
table.set(0, e.twice);
console.log(e.callTable(0, 21), table.get(0) === e.twice, table.get(1), table.length, table.grow(1), table.length);
try { e.callTable(1, 1); } catch (x) { console.log('null element:', x.name); }
try { e.callTable(9, 1); } catch (x) { console.log('no element:', x.name); }
const before = memory.buffer;
console.log(e.grow(1), before.byteLength, memory.buffer.byteLength, e.grow(5), memory.grow(1), memory.buffer.byteLength);
try { memory.grow(1); } catch (x) { console.log(x.name); }
console.log(e.peek(5), e.peek(3 * 65536 - 1));

// What an import throws goes through the WebAssembly frames.
try {
    new WebAssembly.Instance(module, { env: { ...env, add() { throw new TypeError('mine'); } } }).exports.callAdd(1, 2);
} catch (x) { console.log(x.name, x.message); }
// Imports that do not fit.
for (const imports of [undefined, {}, { env: { ...env, add: 1 } }, { env: { ...env, mem: {} } }, { env: { ...env, g: 'x' } }]) {
    try { new WebAssembly.Instance(module, imports); } catch (x) { console.log(x.constructor.name); }
}
try { new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 2, 0, 0, 0])); } catch (x) { console.log(x.constructor.name, x instanceof Error); }
try { new WebAssembly.Module('text'); } catch (x) { console.log(x.constructor.name); }
console.log(Object.prototype.toString.call(memory), Object.prototype.toString.call(module), typeof WebAssembly.instantiateStreaming);

const made = await WebAssembly.instantiate(bytes, { env: { ...env, add: (a, b) => a * b, g: 7 } });
console.log(Object.keys(made).join(), made.instance.exports.callAdd(6, 7), made.instance.exports.getG(), made.instance.exports.memory === memory);
const compiled = await WebAssembly.compile(bytes);
console.log(compiled instanceof WebAssembly.Module, (await WebAssembly.instantiate(compiled, { env: { ...env, add: Math.max } })) instanceof WebAssembly.Instance);
await WebAssembly.compile(new Uint8Array(3)).catch((x) => console.log('rejected:', x.constructor.name));
// A function of one instance as the import of another: the call stays in WebAssembly.
const chained = new WebAssembly.Instance(module, { env: { ...env, add: e.div } });
console.log(chained.exports.callAdd(100, 7), chained.exports.twice !== e.twice, chained.exports.table === table);

const big = new WebAssembly.Global({ value: 'i64', mutable: true }, 5n);
big.value = -3n;
console.log(big.value, big.valueOf(), g.value, new WebAssembly.Global({ value: 'f32' }, 1.1).value, new WebAssembly.Global({ value: 'i64' }).value);
try { g.value = 1; } catch (x) { console.log(x.name); }
const refs = new WebAssembly.Table({ element: 'externref', initial: 2 }, 'first');
refs.set(1, { a: 1 });
console.log(refs.get(0), refs.get(1).a, new WebAssembly.Table({ element: 'externref', initial: 1 }).get(0));
// Many instances, each with a memory (an 8 GiB reservation of its own): those nothing holds go, so there is no end to them.
const own = new WebAssembly.Module(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...section(5, vec([[0, 1]])), ...section(7, vec([[...name('m'), 2, 0]]))]));
let pages = 0;
for (let i = 0; i < 6000; i++) pages += new WebAssembly.Instance(own).exports.m.buffer.byteLength >>> 16;
const grows = new WebAssembly.Instance(own).exports.m, given = grows.buffer;
console.log(pages, grows.grow(1), given.byteLength, grows.buffer.byteLength);
