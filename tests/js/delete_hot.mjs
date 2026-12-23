// `delete` of a property of a small object: order of the names, values, reads through caches, accessors, prototypes.
const show = (o) => JSON.stringify(o) + Object.keys(o);
const cut = (k) => { const o = { a: 1, b: 'two', c: 3.5, d: [4] }; delete o[k]; o.e = 5; o[k] = 'back'; return show(o); };
const named = () => { const o = { a: 1, b: 2, c: 3 }; const r = delete o.b; return `${r} ${o.a} ${o.b} ${o.c} ${'b' in o} ${show(o)}`; };
const read = (o) => o.c;
const mixed = (i) => { const o = { a: i, b: i + 1, c: i + 2 }; if (i & 1) delete o.a; if (i & 2) delete o.b; if (i & 4) delete o.c; return read(o); };
const all = () => ['a', 'b', 'c', 'd', 'x'].map(cut).join(' ') + named() + [0, 1, 2, 3, 4, 5, 6, 7].map(mixed);
const cold = all(); console.log(cold);
for (let i = 0; i < 20000; i++) if (all() !== cold) throw new Error('hot ' + i);
// Accessors, attributes, and names that cannot go.
const o = { a: 1, get g() { return this.a * 2; }, set s(v) { this.a = v; }, z: 9 };
Object.defineProperty(o, 'fix', { value: 7 }); Object.defineProperty(o, 'hid', { value: 8, configurable: true }); o.end = 1;
delete o.g; o.s = 5; console.log(o.a, o.g, o.z, Object.getOwnPropertyNames(o).join());
delete o.a; console.log(Reflect.deleteProperty(o, 'fix'), delete o.hid, Object.getOwnPropertyNames(o).join(), o.fix, o.end);
try { delete o.fix; } catch (e) { console.log(e.name); }
// A prototype that loses a name in its middle: what inherits from it sees that.
const proto = { p: 1, q: 2, r: 3 }, kid = Object.create(proto), q = (k) => k.q; for (let i = 0; i < 5000; i++) q(kid);
Object.prototype.q = 'root'; delete proto.q; console.log(q(kid), kid.r); delete Object.prototype.q; console.log(q(kid));
// While a loop over its names runs.
const f = { a: 1, b: 2, c: 3, d: 4 }; const met = []; for (const k in f) { met.push(k); if (k === 'a') delete f.c; if (k === 'b') f.n = 1; } console.log(met.join());
// Names that come and go in any order: a small model says what must be there.
let s = 7; const rnd = (n) => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) % n; const names = 'abcdefghijkl'.split(''), live = {}, model = new Map();
for (let i = 0; i < 200000; i++) { const k = names[rnd(12)]; if (rnd(2)) { live[k] = i; model.set(k, i); } else { delete live[k]; model.delete(k); } if (i % 97 === 0 && Object.entries(live).join() !== [...model].join()) throw new Error('model ' + i); }
console.log(Object.entries(live).join());
const many = Array.from({ length: 50000 }, (_, i) => { const t = { id: i, tmp: [i], name: 'n' + i }; delete t.tmp; return t; }); console.log(many.reduce((c, t) => c + t.id + t.name.length, 0), many[9]);
const big = Object.fromEntries(Array.from({ length: 30 }, (_, i) => ['k' + i, i])); delete big.k3; delete big.k29; console.log(Object.keys(big).length, big.k28);
class A { x = 1; y = 2; z = 3; } const a = new A(); delete a.y; a.w = 4; console.log(a, a instanceof A); Object.freeze(a); try { delete a.x; } catch (e) { console.log(e.name); }
