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
