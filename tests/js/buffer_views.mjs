// Views and copies of byte arrays by the short ways: `slice` and `subarray` of typed arrays and Buffers with whole and
// other places, what each makes for a Buffer, a subclass and a class with a species of its own; `new` of a view on a
// buffer; `set` between byte arrays in compiled code at every edge; `Buffer.concat` of one piece. Node's output.
{
const out = [];
const show = (v) => out.push(v instanceof Uint8Array || ArrayBuffer.isView(v) ? `${v.constructor.name}[${Array.from(v).join(',')}]@${v.byteOffset}/${v.buffer.byteLength}` : String(v));
const tryIt = (f) => { try { show(f()); } catch (e) { out.push(e.constructor.name); } };
const u = new Uint8Array(16).map((_, i) => i), b = Buffer.alloc(16), f = new Float64Array([1.5, 2.5, 3.5, 4.5]), w = new Uint16Array(u.buffer, 4, 4);
b.set(u);
const sl = Uint8Array.prototype.slice, sub = Uint8Array.prototype.subarray;
for (const [x, y] of [[], [2], [2, 5], [-3], [-3, -1], [5, 2], [0, 99], [-99, 3], [1.9, 4.2], ['2', '4'], [undefined, 3], [null, 2], [NaN, 2], [2, Infinity], [-0, 1]]) {
  for (const t of [u, b, f, w]) { tryIt(() => t.slice(x, y)); tryIt(() => t.subarray(x, y)); }
  tryIt(() => sl.call(b, x, y)); tryIt(() => sub.call(b, x, y));
}
// kinds made: a Buffer from a Buffer, by the species; a subclass; a species of another kind
tryIt(() => sl.call(b, 1, 3) instanceof Buffer); tryIt(() => sub.call(b, 1, 3) instanceof Buffer); tryIt(() => b.map((x) => x * 2).constructor.name); tryIt(() => b.filter((x) => x & 1));
class Mine extends Uint8Array { extra() { return 7; } }
const m = new Mine(4).fill(3);
tryIt(() => m.slice(1).extra()); tryIt(() => m.subarray(1) instanceof Mine); tryIt(() => Object.getPrototypeOf(new Mine(u.buffer, 2, 3)) === Mine.prototype);
class Other extends Uint8Array { static get [Symbol.species]() { return Uint16Array; } }
tryIt(() => new Other([1, 2, 3]).slice(1)); tryIt(() => new Other([1, 2, 3, 4]).subarray(2).constructor.name);
u.constructor = Float32Array; tryIt(() => u.slice(1, 3)); delete u.constructor;
// an array whose buffer is gone, a growing one, and results that share or own bytes
const g = new Uint8Array(new ArrayBuffer(8)); structuredClone(g.buffer, { transfer: [g.buffer] });
tryIt(() => g.slice(0, 2)); tryIt(() => g.subarray(0, 2).length);
const rb = new ArrayBuffer(8, { maxByteLength: 16 }), tr = new Uint8Array(rb); tr.set([1, 2, 3, 4, 5, 6, 7, 8]);
tryIt(() => tr.subarray(2)); rb.resize(12); tryIt(() => tr.slice(6)); tryIt(() => tr.subarray(2).length);
const s1 = u.subarray(4, 8), s2 = u.slice(4, 8); u[5] = 99; tryIt(() => s1[1] + ':' + s2[1]); u[5] = 5;
const bs = b.subarray(4, 8), bc = sl.call(b, 4, 8); b[5] = 77; tryIt(() => bs[1] + ':' + bc[1] + ':' + (bs.buffer === b.buffer) + ':' + (bc.buffer === b.buffer));
let n = 0; for (let i = 0; i < 300000; i++) { n += u.slice(i & 7, 12).length + u.subarray(i & 7, 12).length + b.subarray(i & 3).length + sl.call(b, 2, 2 + (i & 7)).length; }
out.push(n); tryIt(() => Object.getOwnPropertyDescriptor(Buffer, Symbol.species) !== undefined && Buffer[Symbol.species].name);
console.log(out.length, out.join('\n'));
}
{
// set between byte arrays in compiled code: the same results as the runtime's, at every edge.
function put(to, from, at) { to.set(from, at); return to[at] + to[at + from.length - 1]; }
function put1(to, from) { to.set(from); return to[0]; }
const a = new Uint8Array(64).map((_, i) => i + 1), d = new Uint8Array(256);
let s = 0;
for (let i = 0; i < 200000; i++) { s += put(d, a, i & 127); s += put1(d, a); }
console.log(s, d.slice(120, 130).join());
// overlap in one buffer, both ways
const o = new Uint8Array(32).map((_, i) => i);
for (let i = 0; i < 100000; i++) { put(o, o.subarray(0, 8), 4); put(o, o.subarray(8, 16), 2); }
console.log(o.join());
// what leaves compiled code: wrong place, too long, another kind, an empty source, a detached one, a plain array
const out = [];
const tryIt = (f) => { try { out.push(String(f())); } catch (e) { out.push(e.constructor.name); } };
tryIt(() => put(d, a, 200)); tryIt(() => put(d, a, -1)); tryIt(() => put(d, a, 1.5)); tryIt(() => put(d, new Uint16Array([258, 3]), 0) + ':' + d[0]);
tryIt(() => { d.set(new Uint8Array(0), 256); return 'ok'; }); tryIt(() => { d.set(new Uint8Array(0), 257); return 'no'; });
tryIt(() => put(d, [9, 8, 7], 3)); tryIt(() => put(new Int8Array(8), a.subarray(0, 4), 2)); tryIt(() => put(d, new Float32Array([1.5, 300]), 0));
const gone = new Uint8Array(new ArrayBuffer(8)); structuredClone(gone.buffer, { transfer: [gone.buffer] });
tryIt(() => { d.set(gone, 0); return 'empty source'; }); tryIt(() => { gone.set(a.subarray(0, 0), 0); return 'gone target'; });
for (let i = 0; i < 100000; i++) s += put(d, a, 3);
console.log(out.join(' | '), s);
const b = Buffer.alloc(64, 7), t = Buffer.alloc(100);
let c = 0; for (let i = 0; i < 300000; i++) c += b.copy(t, i % 37);
console.log(c, t[0], t[99], t[36 + 63]);
}
{
const out = [];
const show = (v) => out.push(`${v.constructor.name}:${Buffer.isBuffer(v)}:${v.length}:${Array.from(v.subarray(0, 6)).join(',')}`);
const tryIt = (f) => { try { show(f()); } catch (e) { out.push(e.code || e.constructor.name); } };
class Sub extends Uint8Array {}
for (const piece of [Buffer.from('hello'), new Uint8Array([1, 2, 3]), new Sub([4, 5]), Buffer.alloc(0), new Uint8Array(0), Buffer.alloc(5000, 7), new Uint16Array([1, 2]), 'abc', [1, 2], new Uint8Array(new ArrayBuffer(8), 2, 3)])
  for (let r = 0; r < 3; r++) { tryIt(() => Buffer.concat([piece])); tryIt(() => Buffer.concat([piece], 2)); tryIt(() => Buffer.concat([piece, piece])); }
const src = Buffer.from('abcdef'), c = Buffer.concat([src]); c[0] = 0x7a; out.push(src.toString() + ':' + c.toString());
let n = 0; for (let i = 0; i < 200000; i++) n += Buffer.concat([i & 1 ? src : new Uint8Array(i & 7)]).length; out.push(n);
console.log(out.join('\n'));
// a view on a buffer: places that fit, and those that do not
const g = new ArrayBuffer(8); structuredClone(g, { transfer: [g] });
class Words extends Uint16Array {}
for (const f of [() => new Uint8Array(g), () => new Uint8Array(g, 0, 0), () => new Uint8Array(g, 0), () => new Uint16Array(new ArrayBuffer(8), 1, 2), () => new Uint8Array(new ArrayBuffer(8), 4, 5), () => new Uint8Array(new ArrayBuffer(8), -1, 2), () => new Uint16Array(new ArrayBuffer(8), 2, 3).length,
                 () => new Words(new ArrayBuffer(8), 2, 3).length, () => new Words(new ArrayBuffer(8), 1, 2), () => new Words(new ArrayBuffer(8), 4, 3), () => new Words(new ArrayBuffer(8), 2, 2) instanceof Words, () => new Words(new ArrayBuffer(8), 2.5, 2), () => new Words(new ArrayBuffer(8), '2', '1').byteOffset])
  try { console.log(String(f())); } catch (e) { console.log(e.constructor.name); }
let made = 0; for (let i = 0; i < 100000; i++) made += new Words(new ArrayBuffer(16), (i & 3) * 2, 2).byteOffset; console.log(made);
}
// views that die young, and views that live on while thousands more are made: every one is empty once the bytes go
{
  const base = Buffer.alloc(256, 7), kept = [];
  let sum = 0;
  for (let i = 0; i < 6000; i++) { const v = base.subarray(i & 63, 200); if (i % 11 === 0) kept.push(v); sum += v.length; }
  const lens = () => kept.reduce((n, v) => n + v.length, 0);
  const before = lens(), last = base.subarray(3, 9), inner = last.subarray(1), plain = new Uint8Array(base.buffer, base.byteOffset + 4, 8);
  structuredClone(base.buffer, { transfer: [base.buffer] });
  console.log(sum, before, lens(), last.length, inner.length, plain.length, base.length, kept.length);
  const fresh = Buffer.alloc(64, 1); let again = 0;
  for (let i = 0; i < 6000; i++) again += fresh.subarray(i & 31).length + new Uint8Array(fresh.buffer, fresh.byteOffset, 8).length;
  console.log(again, fresh.subarray(60).length, Uint8Array.prototype.slice.call(fresh, 8, 40).length);
}
