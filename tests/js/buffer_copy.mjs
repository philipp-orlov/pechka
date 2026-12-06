// Buffer.prototype.copy with every mix of places: missing, whole, fractions, below zero, past the end, what is no number;
// and targets that are other views or no view. Node's output (its rules for each argument).
const a = Buffer.from('0123456789abcdef'), out = [];
const vals = [undefined, 0, 3, 16, 17, 40, -1, -0.5, 2.7, NaN, '5', null, Infinity, -Infinity, 1e20, true, {}];
for (const ts of vals) for (const ss of vals) for (const se of [undefined, 0, 9, 16, 99, -1, 4.9, NaN, '12']) {
  const t = Buffer.alloc(24, 46); let r;
  try { r = a.copy(t, ts, ss, se) + ' ' + t.toString('latin1'); } catch (e) { r = 'throws ' + e.code + ' ' + e.name; }
  out.push(String(ts) + '|' + String(ss) + '|' + String(se) + ' ' + r);
}
for (const tg of [{}, null, 'abc', [1, 2], new Uint16Array(4), new DataView(new ArrayBuffer(8)), new Uint8Array(4)]) {
  try { out.push('target ' + a.copy(tg)); } catch (e) { out.push('target throws ' + e.code + ' ' + e.name); }
}
const o = Buffer.from('abcdefgh'); out.push(o.copy(o, 2) + ' ' + o.toString());
let h = 0; for (const l of out) for (let i = 0; i < l.length; i++) h = (Math.imul(h, 31) + l.charCodeAt(i)) >>> 0;
console.log(out.length, h.toString(16)); console.log(out.filter((l, i) => i % 97 === 0).join('\n'));
// The usual call from compiled code, where `copy` runs in place in its caller: many times, then the calls that leave it
// (another kind of view, no room for all of it, a place that is no whole number, no view at all).
function many(src, dst, n) { let s = 0; for (let i = 0; i < n; i++) s += src.copy(dst, i & 7); return s; }
function at(src, dst, p) { try { return src.copy(dst, p); } catch (e) { return e.code; } }
const big = Buffer.alloc(32, 46); let tot = 0;
for (let k = 0; k < 6; k++) tot += many(a, big, 20000);
for (let k = 0; k < 20000; k++) tot += at(a, big, 2);
console.log(tot, big.toString('latin1'));
const u16 = new Uint16Array(12), small = Buffer.alloc(8, 46);
console.log(many(a, u16, 3), Buffer.from(u16.buffer).toString('hex'), many(a, small, 4), small.toString('latin1'));
console.log(at(a, big, 2.5), at(a, big, -1), at(a, big, '3'), at(a, big, 40), at(a, {}, 0), at(a, big), at(a.subarray(4, 9), big, 20), big.toString('latin1'));
console.log(many(Buffer.alloc(0), big, 5), many(Buffer.from([65, 66]), big, 2), Buffer.prototype.copy.call(new Uint8Array([67, 68, 69]), big, 30), big.toString('latin1'));
