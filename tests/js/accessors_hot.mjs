// Accessors of the object itself in hot loops: read and written in place, and redefined, removed or replaced after that.
const log = (...a) => console.log(...a);
let outer = 5;
const o = { v: 1, get x() { return this.v; }, set x(n) { this.v = n * 2; }, get up() { return outer; }, set up(n) { outer = n; }, get only() { return 'g'; } };
const read = (n) => { let s = 0; for (let i = 0; i < n; i++) s += o.x + o.up; return s; };
const write = (n) => { for (let i = 0; i < n; i++) { o.x = i; o.up = i & 7; } return o.v + outer; };
log(read(10), write(10), read(20000), write(20000), read(3));
// As a bundler makes a module's exports: getters of variables that change.
const ns = {}; let count = 0;
for (const [k, get] of Object.entries({ count: () => count, twice: () => count * 2 })) Object.defineProperty(ns, k, { get, enumerable: true, configurable: true });
const bump = (n) => { let s = 0; for (let i = 0; i < n; i++) { count++; s += ns.count + ns.twice; } return s; };
log(bump(10), bump(20000), bump(5));
// Another function under the same shape, a data property, no property, a prototype's.
Object.defineProperty(ns, 'count', { get: () => -count, enumerable: true, configurable: true }); log(bump(20000));
Object.defineProperty(ns, 'count', { value: 7, enumerable: true, configurable: true, writable: true }); log(bump(20000));
delete ns.count; log(bump(3)); Object.setPrototypeOf(ns, { get count() { return this.twice; } }); log(bump(20000));
// Many objects of one shape, each with its own functions.
const make = (k) => { let c = k; return { get n() { return c; }, set n(v) { c = v + k; }, inc() { c++; } }; };
const all = [make(1), make(10), make(100)];
const many = (n) => { let s = 0; for (let i = 0; i < n; i++) { const m = all[i % 3]; m.n = i & 15; m.inc(); s += m.n; } return s; };
log(many(9), many(30000));
// A getter that throws, one that redefines itself, a setter without a getter, a store without a setter.
let calls = 0; const t = { get bad() { if (++calls % 5000 === 0) throw new Error('at ' + calls); return 1; } };
const guarded = (n) => { let s = 0; for (let i = 0; i < n; i++) try { s += t.bad; } catch (e) { s += e.message.length * 100; } return s; }; log(guarded(20000), calls);
const lazy = { get value() { Object.defineProperty(this, 'value', { value: 42 }); return 41; } };
const lazyRead = (n) => { let s = 0; for (let i = 0; i < n; i++) s += lazy.value; return s; }; log(lazyRead(20000));
const w = { set y(v) { this.z = v; } }; const wr = (n) => { let c = 0; for (let i = 0; i < n; i++) { w.y = i; if (w.y === undefined) c++; } return c + w.z; }; log(wr(20000));
const strict = (n) => { let c = 0; for (let i = 0; i < n; i++) try { o.only = i; } catch (e) { c += e instanceof TypeError; } return c; }; log(strict(5000), o.only);
export {};
