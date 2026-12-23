// Traps found by the short ways: changed, deleted and inherited handlers' traps, and the rules a trap's answer has to keep.
const out = [];
const t = (f) => { try { return String(f()); } catch (e) { return e.constructor.name; } };
class Handler { constructor(n) { this.n = n; } get(o, k, r) { return typeof k === 'symbol' ? 'sym' : k + this.n + (r === p1); } has(o, k) { return k === 'yes'; } }
const p1 = new Proxy({ yes: 1 }, new Handler(5));
let s = '';
for (let i = 0; i < 3000; i++) s = p1.a + p1[Symbol.iterator] + ('yes' in p1) + ('no' in p1) + p1['b' + (i & 3)];
console.log(s);
Handler.prototype.get = () => 'new'; console.log(p1.a);
delete Handler.prototype.get; console.log(p1.a, p1.yes);
const h = {}, p2 = new Proxy({ x: 1, y: 2 }, h);
const read = () => p2.x;
for (let i = 0; i < 3000; i++) s = read();
h.get = (o, k) => 'got ' + k; console.log(s, read());
h.get = undefined; console.log(read()); h.get = null; console.log(read()); h.get = 5; console.log(t(read)); delete h.get; console.log(read());
Object.prototype.get = () => 'from Object'; console.log(read()); delete Object.prototype.get; console.log(read());
Object.defineProperty(h, 'get', { get() { return (o, k) => 'accessor'; }, configurable: true }); console.log(read());
// The rules.
const fixed = Object.defineProperties({ open: 1 }, { data: { value: 1 }, acc: { set(v) { } }, get: { get() { return 3; } } });
const arr = Object.freeze([1, 2]), bad = { get: () => 'lie', set: () => true, has: () => false, deleteProperty: () => true, ownKeys: () => ['open'] };
const targets = { fixed, arr, open: { a: 1 }, list: [1, 2], sealed: Object.seal({ a: 1 }), closed: Object.preventExtensions({ a: 1 }), fn() { } };
for (let turn = 0; turn < 300; turn++)
  for (const [name, target] of Object.entries(targets)) {
    const p = new Proxy(target, bad), line = [];
    for (const k of ['open', 'data', 'acc', 'get', 'a', '0', 'length', 'none', 'prototype'])
      line.push(k, t(() => p[k]), t(() => { p[k] = 9; return 'set'; }), t(() => k in p), t(() => delete p[k]));
    line.push(t(() => Object.keys(p)), t(() => Reflect.ownKeys(p)));
    if (turn === 299) console.log(name, line.join(' '));
  }
for (const keys of [['a', 'a'], ['a', 5], 'ab', [], ['b', 'a', Symbol.iterator], { length: 2, 0: 'a', 1: 'c' }, null, Array.from({ length: 40 }, (_, i) => 'k' + i), Array.from({ length: 40 }, (_, i) => 'k' + (i % 39))])
  console.log(t(() => Object.keys(new Proxy({ a: 1, b: 2, c: 3 }, { ownKeys: () => keys }))), t(() => Reflect.ownKeys(new Proxy({ a: 1 }, { ownKeys: () => keys })).length));
const seen = [], spy = new Proxy({ a: 1, b: 2 }, { ownKeys: (o) => Reflect.ownKeys(o), getOwnPropertyDescriptor(o, k) { seen.push(k); return k === 'a' ? undefined : Reflect.getOwnPropertyDescriptor(o, k); } });
console.log(Object.keys(spy).join(), seen.join(), JSON.stringify({ ...spy }));
// Reflect with every kind of object and key.
const sym = Symbol('s'), objects = [{ a: 1, [sym]: 2, 3: 4 }, [1, , 3], 'str', new Map(), function f(a) { }, new Uint8Array(2), Object.create({ a: 'up', get g() { return this === objects[0]; } }), new Proxy({ a: 'in' }, {}), Object.create(null)];
for (let turn = 0; turn < 300; turn++)
  for (const o of objects) {
    const line = [];
    for (const k of ['a', sym, 3, 'length', 'g', 'toString', undefined, 0]) line.push(t(() => typeof Reflect.get(o, k)), t(() => Reflect.has(o, k)), t(() => typeof Reflect.get(o, k, objects[0])));
    line.push(t(() => Reflect.getPrototypeOf(o) === Object.prototype), t(() => Reflect.ownKeys(o).map(String)));
    if (turn === 299) out.push(line.join(' '));
  }
console.log(out.join('\n'));
const many = { b: 1, [sym]: 2, a: 3 }; class P { #x = 1; y = 2; } console.log(Reflect.ownKeys(many).map(String).join(), Reflect.ownKeys(new P()).join(), Reflect.ownKeys(Object.defineProperty({}, 'h', { value: 1 })).join());
const { proxy, revoke } = Proxy.revocable({ a: 1 }, {}); console.log(proxy.a, Object.keys(proxy).join()); revoke(); console.log(t(() => proxy.a), t(() => Object.keys(proxy)), t(() => { proxy.a = 1; }), t(() => 'a' in proxy));
