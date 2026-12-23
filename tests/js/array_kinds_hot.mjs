// Hot loops over arrays with missing elements, and of another kind or shape than the ones the loop was compiled for.
const add = (x, y) => { const l = (x & 0xffff) + (y & 0xffff); return (((x >> 16) + (y >> 16) + (l >> 16)) << 16) | (l & 0xffff); };
function mix(x, length) {                          // as SHA-1: words past the text are missing
  x[length >> 5] |= 0x80 << (24 - (length % 32));
  x[(((length + 64) >> 9) << 4) + 15] = length;
  const w = Array(80);
  let a = 1732584193, b = -271733879;
  for (let i = 0; i < x.length; i += 16)
    for (let j = 0; j < 80; j++) {
      w[j] = j < 16 ? x[i + j] : w[j - 3] ^ w[j - 8] ^ w[j - 16];
      const t = add(add((a << 5) | (a >>> 27), w[j]), b);
      b = a;
      a = t;
    }
  return [a, b];
}
let last;
for (let r = 0; r < 300; r++) last = mix([1, 2, 3, r % 7], 120);
console.log(last.join(), mix([1.5, 2, 3], 90).join(), mix(['7', 2, 3], 90).join());
function reads(x, i) { return add(x[i], x[i + 1]) + add(x[i + 2], x[i + 3]) + add(x[i + 4], x[i + 5]) + (x[i + 6] | 0); }
let sum = 0;
for (let r = 0; r < 20000; r++) sum += reads([1, 2, 3, , 5], r & 3);
console.log(sum, reads([1.5, 2.5, 'x', {}, null], 0), reads([], 0));
Array.prototype[3] = 100;                          // a missing element is read through the prototype
console.log(reads([1, 2, 3, , 5], 0));
delete Array.prototype[3];
console.log(reads([1, 2, 3, , 5], 0));
function copy(src) { const dst = {}; for (const u in src) { dst[u] = {}; for (const p in src[u]) dst[u][p] = src[u][p]; } return dst; }
const kinds = [{ a: { x: 1 } }, { b: { y: 2, z: 3 } }, { a: { x: 1 }, c: { q: 4 } }, { d: {} }];
let text = '';
for (let r = 0; r < 8000; r++) text = JSON.stringify(copy(kinds[r & 3])) + (r > 7996 ? text : '');
console.log(text);
