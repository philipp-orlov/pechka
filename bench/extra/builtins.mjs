// 82 built-in calls, each in a loop: ns for one call (best of 5 rounds of 200,000). Run with pechka, Bun or libscript's
// tool. A figure under 1 ns means the engine folded the call away. An argument names one row to run alone.
const now = (typeof performance !== 'undefined') ? () => performance.now() : () => Date.now();
const str = 'the quick brown fox jumps over the lazy dog, again and again';
const strs = []; for (let i = 0; i < 64; i++) strs.push('key' + i + ':value' + (i * 7));
const arr = []; for (let i = 0; i < 16; i++) arr.push(i * 3);
const sarr = ['a','b','c','d','e','f','g','h'];
const obj = {a: 1, b: 2, c: 3, d: 4};
const m = new Map(); const st = new Set(); for (let i = 0; i < 64; i++) { m.set('k' + i, i); st.add(i); }
const keys = []; for (let i = 0; i < 64; i++) keys.push('k' + i);
const u8 = new Uint8Array(64); const dv = new DataView(u8.buffer);
const re = /fox|dog/; const json = JSON.stringify({a: 1, b: 'two', c: [1, 2, 3]});
function add(a, b) { return a + b; }
const B = {
  'str.slice(5,13)': n => { let x = 0; for (let i = 0; i < n; i++) x += str.slice(5, 13).length; return x; },
  'str.slice(i&15)': n => { let x = 0; for (let i = 0; i < n; i++) x += str.slice(i & 15, 30).length; return x; },
  'str.substring': n => { let x = 0; for (let i = 0; i < n; i++) x += str.substring(i & 15, 30).length; return x; },
  'str.indexOf(str)': n => { let x = 0; for (let i = 0; i < n; i++) x += str.indexOf('lazy'); return x; },
  'str.indexOf(1ch)': n => { let x = 0; for (let i = 0; i < n; i++) x += strs[i & 63].indexOf(':'); return x; },
  'str.includes': n => { let x = 0; for (let i = 0; i < n; i++) x += str.includes('lazy') ? 1 : 0; return x; },
  'str.startsWith': n => { let x = 0; for (let i = 0; i < n; i++) x += strs[i & 63].startsWith('key1') ? 1 : 0; return x; },
  'str.endsWith': n => { let x = 0; for (let i = 0; i < n; i++) x += strs[i & 63].endsWith('7') ? 1 : 0; return x; },
  'str.charAt': n => { let x = 0; for (let i = 0; i < n; i++) x += str.charAt(i & 31) === 'o' ? 1 : 0; return x; },
  'str[i]': n => { let x = 0; for (let i = 0; i < n; i++) x += str[i & 31] === 'o' ? 1 : 0; return x; },
  'str.charCodeAt': n => { let x = 0; for (let i = 0; i < n; i++) x += str.charCodeAt(i & 31); return x; },
  'str.split(,)': n => { let x = 0; for (let i = 0; i < n; i++) x += strs[i & 63].split(':').length; return x; },
  'str.toUpperCase': n => { let x = 0; for (let i = 0; i < n; i++) x += strs[i & 63].toUpperCase().length; return x; },
  'str.toLowerCase': n => { let x = 0; for (let i = 0; i < n; i++) x += strs[i & 63].toLowerCase().length; return x; },
  'str.trim': n => { let x = 0; for (let i = 0; i < n; i++) x += strs[i & 63].trim().length; return x; },
  'str.replace(s,s)': n => { let x = 0; for (let i = 0; i < n; i++) x += strs[i & 63].replace(':', '=').length; return x; },
  'str.padStart': n => { let x = 0; for (let i = 0; i < n; i++) x += strs[i & 63].padStart(20, ' ').length; return x; },
  'str + str': n => { let x = 0; for (let i = 0; i < n; i++) x += (strs[i & 63] + strs[(i + 1) & 63]).length; return x; },
  'template': n => { let x = 0; for (let i = 0; i < n; i++) x += (`a${i & 63}b${strs[i & 63]}`).length; return x; },
  'String(n)': n => { let x = 0; for (let i = 0; i < n; i++) x += String(i & 1023).length; return x; },
  'n.toString()': n => { let x = 0; for (let i = 0; i < n; i++) x += (i & 1023).toString().length; return x; },
  'parseInt': n => { let x = 0; for (let i = 0; i < n; i++) x += parseInt('1234', 10); return x; },
  'Number(str)': n => { let x = 0; for (let i = 0; i < n; i++) x += Number('1234'); return x; },
  'str === str': n => { let x = 0; for (let i = 0; i < n; i++) x += strs[i & 63] === strs[(i + 1) & 63] ? 1 : 0; return x; },
  'arr.push/pop': n => { const a = []; let x = 0; for (let i = 0; i < n; i++) { a.push(i); x += a.pop(); } return x; },
  'arr.indexOf': n => { let x = 0; for (let i = 0; i < n; i++) x += arr.indexOf(i & 63); return x; },
  'arr.includes': n => { let x = 0; for (let i = 0; i < n; i++) x += arr.includes(i & 63) ? 1 : 0; return x; },
  'arr.slice': n => { let x = 0; for (let i = 0; i < n; i++) x += arr.slice(2, 10).length; return x; },
  'arr.join': n => { let x = 0; for (let i = 0; i < n; i++) x += sarr.join(',').length; return x; },
  'arr.map': n => { let x = 0; for (let i = 0; i < n; i++) x += arr.map(v => v + 1).length; return x; },
  'arr.filter': n => { let x = 0; for (let i = 0; i < n; i++) x += arr.filter(v => v & 1).length; return x; },
  'arr.forEach': n => { let x = 0; for (let i = 0; i < n; i++) arr.forEach(v => { x += v; }); return x; },
  'arr.reduce': n => { let x = 0; for (let i = 0; i < n; i++) x += arr.reduce(add, 0); return x; },
  'arr.concat': n => { let x = 0; for (let i = 0; i < n; i++) x += arr.concat(arr).length; return x; },
  '[...arr]': n => { let x = 0; for (let i = 0; i < n; i++) x += [...arr].length; return x; },
  'Array.isArray': n => { let x = 0; for (let i = 0; i < n; i++) x += Array.isArray(i & 1 ? arr : obj) ? 1 : 0; return x; },
  'Array.from(arr)': n => { let x = 0; for (let i = 0; i < n; i++) x += Array.from(arr).length; return x; },
  'for-of arr': n => { let x = 0; for (let i = 0; i < n; i++) for (const v of arr) x += v; return x; },
  'Object.keys': n => { let x = 0; for (let i = 0; i < n; i++) x += Object.keys(obj).length; return x; },
  'Object.entries': n => { let x = 0; for (let i = 0; i < n; i++) x += Object.entries(obj).length; return x; },
  'Object.assign': n => { let x = 0; for (let i = 0; i < n; i++) x += Object.assign({}, obj).a; return x; },
  '{...obj}': n => { let x = 0; for (let i = 0; i < n; i++) x += ({...obj}).a; return x; },
  'hasOwnProperty': n => { let x = 0; for (let i = 0; i < n; i++) x += obj.hasOwnProperty('c') ? 1 : 0; return x; },
  'k in obj': n => { let x = 0; for (let i = 0; i < n; i++) x += ('c' in obj) ? 1 : 0; return x; },
  'for-in obj': n => { let x = 0; for (let i = 0; i < n; i++) for (const k in obj) x += obj[k]; return x; },
  'JSON.stringify': n => { let x = 0; for (let i = 0; i < n; i++) x += JSON.stringify(obj).length; return x; },
  'JSON.parse': n => { let x = 0; for (let i = 0; i < n; i++) x += JSON.parse(json).a; return x; },
  'map.get': n => { let x = 0; for (let i = 0; i < n; i++) x += m.get(keys[i & 63]); return x; },
  'map.set': n => { let x = 0; for (let i = 0; i < n; i++) { m.set(keys[i & 63], i & 63); x++; } return x; },
  'map.has': n => { let x = 0; for (let i = 0; i < n; i++) x += m.has(keys[i & 63]) ? 1 : 0; return x; },
  'set.has': n => { let x = 0; for (let i = 0; i < n; i++) x += st.has(i & 127) ? 1 : 0; return x; },
  'new Map+set': n => { let x = 0; for (let i = 0; i < n; i++) { const q = new Map(); q.set(1, 2); x += q.size; } return x; },
  'Math.floor': n => { let x = 0; for (let i = 0; i < n; i++) x += Math.floor(i / 3); return x; },
  'Math.max': n => { let x = 0; for (let i = 0; i < n; i++) x += Math.max(i & 7, 3); return x; },
  'Math.min3': n => { let x = 0; for (let i = 0; i < n; i++) x += Math.min(i & 7, 3, i & 3); return x; },
  'Math.round': n => { let x = 0; for (let i = 0; i < n; i++) x += Math.round(i / 3); return x; },
  'Math.random': n => { let x = 0; for (let i = 0; i < n; i++) x += Math.random(); return x; },
  'Math.pow': n => { let x = 0; for (let i = 0; i < n; i++) x += Math.pow(i & 7, 2); return x; },
  'Number.isInteger': n => { let x = 0; for (let i = 0; i < n; i++) x += Number.isInteger(i) ? 1 : 0; return x; },
  'isNaN': n => { let x = 0; for (let i = 0; i < n; i++) x += isNaN(i) ? 1 : 0; return x; },
  'n.toFixed(2)': n => { let x = 0; for (let i = 0; i < n; i++) x += (i / 7).toFixed(2).length; return x; },
  'typeof': n => { let x = 0; for (let i = 0; i < n; i++) x += typeof (i & 1 ? str : obj) === 'string' ? 1 : 0; return x; },
  'new Uint8Array(32)': n => { let x = 0; for (let i = 0; i < n; i++) x += new Uint8Array(32).length; return x; },
  'u8.subarray': n => { let x = 0; for (let i = 0; i < n; i++) x += u8.subarray(4, 20).length; return x; },
  'u8.fill': n => { let x = 0; for (let i = 0; i < n; i++) x += u8.fill(i & 255)[3]; return x; },
  'u8.set(u8)': n => { const q = new Uint8Array(128); let x = 0; for (let i = 0; i < n; i++) { q.set(u8, 8); x += q[9]; } return x; },
  'dv.getUint32': n => { let x = 0; for (let i = 0; i < n; i++) x += dv.getUint32(i & 31, true); return x; },
  'Date.now': n => { let x = 0; for (let i = 0; i < n; i++) x += Date.now() & 1; return x; },
  'new Date()': n => { let x = 0; for (let i = 0; i < n; i++) x += new Date(i).getTime() & 1; return x; },
  're.test': n => { let x = 0; for (let i = 0; i < n; i++) x += re.test(str) ? 1 : 0; return x; },
  're.exec': n => { let x = 0; for (let i = 0; i < n; i++) x += re.exec(str).index; return x; },
  'str.match': n => { let x = 0; for (let i = 0; i < n; i++) x += str.match(re).index; return x; },
  'fn.call': n => { let x = 0; for (let i = 0; i < n; i++) x += add.call(null, i, 1); return x; },
  'fn.apply': n => { let x = 0; const a2 = [1, 2]; for (let i = 0; i < n; i++) x += add.apply(null, a2); return x; },
  'bound()': n => { const b = add.bind(null, 1); let x = 0; for (let i = 0; i < n; i++) x += b(i); return x; },
  'Symbol()': n => { let x = 0; for (let i = 0; i < n; i++) x += typeof Symbol() === 'symbol' ? 1 : 0; return x; },
  'new Error': n => { let x = 0; for (let i = 0; i < n; i++) x += new Error('x').message.length; return x; },
  'try/throw': n => { let x = 0; for (let i = 0; i < n; i++) { try { throw obj; } catch (e) { x += e.a; } } return x; },
  'closure make': n => { let x = 0; for (let i = 0; i < n; i++) { const f = () => i; x += f(); } return x; },
  '{} literal': n => { let x = 0; for (let i = 0; i < n; i++) x += ({a: i, b: 2}).a; return x; },
  '[] literal': n => { let x = 0; for (let i = 0; i < n; i++) x += [i, 2, 3].length; return x; },
  'class new': n => { class Q { constructor(a) { this.a = a; } } let x = 0; for (let i = 0; i < n; i++) x += new Q(i).a; return x; },
};
const only = (typeof process !== 'undefined' && process.argv && process.argv[2]) || (typeof scriptArgs !== 'undefined' && scriptArgs[0]) || '';
const out = [];
for (const k in B) {
  if (only && k !== only) continue;
  const f = B[k];
  f(20000);
  let n = 200000, best = 1e9;
  for (let r = 0; r < 5; r++) { const t = now(); f(n); const d = (now() - t) * 1e6 / n; if (d < best) best = d; }
  out.push(k + '\t' + best.toFixed(2));
}
console.log(out.join('\n'));
