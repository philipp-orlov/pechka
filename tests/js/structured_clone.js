// structuredClone: plain objects and dense arrays take short paths; the other kinds, holes, extra keys and cycles as before.
const cases = { noproto: Object.assign(Object.create(null), { k: 1 }), holes: (() => { const a = [1, , 3]; a.x = 5; return a; })(), h2: (() => { const h = [, 1]; h.y = 2; return h; })(), bo: new Boolean(false), sparse: new Array(3), err: new RangeError('bad'), big: 10n, cls: new (class X { constructor() { this.p = 1; } })(), getter: { get g() { return 7; } }, math: Math, json: JSON, global: globalThis.process ? 1 : 0, date: new Date(5), nested: { a: [{ b: new Map([[1, new Set([2])]]) }] } };
for (const [k, v] of Object.entries(cases)) { try { const r = structuredClone(v); console.log(k, 'ok', Array.isArray(r) ? Object.keys(r).join() + '/' + r.length : typeof r === 'object' ? JSON.stringify(r) + (Object.getPrototypeOf(r) === Object.prototype) : String(r)); } catch (e) { console.log(k, e.name); } }
const a = [1, [2, 3], { q: 4 }], src = { n: 1, s: 'x', a, m: new Map([[1, { z: 1 }]]), u8: new Uint8Array([1, 2, 3]), und: undefined };
src.self = src; a.push(a);
const c = structuredClone(src);
console.log(c !== src, c.self === c, c.a[3] === c.a, c.a !== a, JSON.stringify(c.a.slice(0, 3)), c.m.get(1).z, c.u8.join(''), 'und' in c, Object.keys(c).join());
const big = Array.from({ length: 1000 }, (_, i) => ({ id: i, tags: ['a', 'b'], pos: { x: i, y: -i } }));
const cb = structuredClone(big);
console.log(cb.length, cb[999].id, cb[999].pos.y, cb[5].tags.join(), cb[5] !== big[5], JSON.stringify(cb) === JSON.stringify(big));
