// The parts of dates in a hot loop: local and UTC, before 1970, at a change of the clock, changed in place, and invalid.
process.env.TZ = 'America/New_York';
const parts = (d) => [d.getFullYear(), d.getMonth(), d.getDate(), d.getDay(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds(),
  d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCDay(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()];
const times = [0, -1, -62198755200000, 1710054000000 - 1, 1710054000000, 1730613600000 - 1, 1730613600000, 8.64e15, -8.64e15, NaN, 1e12 + 123];
let h = 0;
for (let r = 0; r < 3000; r++) for (const t of times) for (const v of parts(new Date(t))) h = (Math.imul(h, 31) + (v || 0)) | 0;
for (const t of times) console.log(parts(new Date(t)).join(' '));
const d = new Date(0);
let s = 0;
for (let r = 0; r < 5000; r++) { d.setHours(r); s += d.getHours() * 3 + d.getDate(); }
console.log(h, s);
try { for (const x of [d, d, {}]) Date.prototype.getHours.call(x); } catch (e) { console.log(e.name); }
// Before the standard times: the local mean time, of which `getTimezoneOffset` gives the whole minutes.
for (const zone of ['America/New_York', 'Europe/Berlin', 'Asia/Kolkata', 'Africa/Monrovia', 'UTC']) {
  process.env.TZ = zone;
  for (const t of [-8.64e15, -3e12, -2.5e12, 0, 4e12, 8.64e15]) { const x = new Date(t); console.log(zone, x.getTimezoneOffset(), x.toString().split(' (')[0]); }
}
