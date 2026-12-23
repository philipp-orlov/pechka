// Options objects that a call makes and takes apart at once: hot, then with what the compiled code did not expect.
const log = (...a) => console.log(...a);
const one = (a, { c = 3 } = {}) => a + c;
const two = ({ a, b = 3, c = a } = {}) => `${a}:${b}:${c}`;
const deep = ({ a: { x = 1, y = 2 } = {}, z = x + y } = {}) => x * 100 + y * 10 + z;
const isIt = (o) => (o === undefined ? 'u' : o === null ? 'n' : o == null ? '?' : typeof o);
const none = (n) => { let s = 0; for (let i = 0; i < n; i++) s += one(i); return s; };
const some = (n) => { let s = 0; for (let i = 0; i < n; i++) s += one(i, { c: i & 3 }); return s; };
const other = (n) => { let s = 0; for (let i = 0; i < n; i++) s += one(i, { d: i }); return s; };
const undef = (n) => { let s = 0; for (let i = 0; i < n; i++) s += one(i, { c: undefined }); return s; };
const many = (n) => { let s = 0; for (let i = 0; i < n; i++) s += two({ a: i }).length + two({ b: 1 }).length + two().length; return s; };
const nested = (n) => { let s = 0; for (let i = 0; i < n; i++) s += deep() + deep({ a: { x: i & 1 } }) + deep({ z: 5 }); return s; };
const kinds = (n) => { let s = ''; for (let i = 0; i < n; i++) s = isIt({}) + isIt([]) + isIt(undefined) + isIt(null) + isIt(() => i) + isIt(0); return s; };
const all = () => [none(9), some(9), other(9), undef(9), many(9), nested(9), kinds(9)].join(' ');
const cold = all();
log(cold); log(none(20000), some(20000), other(20000), undef(20000), many(5000), nested(5000), kinds(5000)); log(all() === cold);
// An operand that is no number ends the compiled code while the object is alive.
const mixed = (list) => { let s = ''; for (const v of list) { const o = { a: 1, b: 2 }; const t = v + 1; s += t + o.b + (o.zz === undefined ? 'x' : o.zz); } return s; };
const numbers = Array.from({ length: 3000 }, (_, i) => i); mixed(numbers); mixed(numbers);
log(mixed([1, 2, 'q', 2.5, { valueOf: () => 7 }, null, undefined, 3n === 3n]));
const keep = []; const escapes = (n) => { for (let i = 0; i < n; i++) { const o = {}; if (o.k === undefined && i % 1500 === 7) keep.push(o); } return keep.length; };
log(escapes(20000), new Set(keep).size, JSON.stringify(keep.slice(0, 2)));
// The missing property appears on the prototype, as a value and as a getter, and goes again.
Object.prototype.c = 50; log(none(3), other(3), some(3), none(20000)); delete Object.prototype.c; log(none(3), other(3));
let reads = 0; Object.defineProperty(Object.prototype, 'c', { get() { reads++; return 9; }, configurable: true }); log(none(2000), reads, other(3), reads); delete Object.prototype.c;
log(all() === cold);
for (const bad of [null, 5, 'text']) try { log(one(1, bad)); } catch (e) { log(e.name); }
