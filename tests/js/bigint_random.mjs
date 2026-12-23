// BigInt arithmetic of up to 70 limbs on random values: a hash of the results (equal to Node's), and a / b * b + a % b === a.
let s = Number(7) >>> 0;
const rnd = n => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor(s / 4294967296 * n); };
const big = () => { const n = [0, 1, 1, 2, 3, 4, 4, 5, 8, 9, 16, 63, 64, 65, 70][rnd(15)]; let x = 0n; const mode = rnd(4);
    for (let i = 0; i < n * 2; i++) x = (x << 32n) | BigInt(mode === 0 ? 0xffffffff : mode === 1 ? (rnd(3) ? 0 : 0x80000000) : rnd(4294967296));
    if (rnd(3) === 0) x += BigInt(rnd(5)) - 2n; return rnd(3) === 0 ? -x : x; };
let h = 0; const mix = x => { const t = typeof x === "bigint" ? x.toString(16) : String(x); for (let i = 0; i < t.length; i++) h = (Math.imul(h, 31) + t.charCodeAt(i)) | 0; };
let bad = 0;
for (let i = 0; i < 6000; i++) {
    const a = big(), b = big(), k = BigInt(rnd(5) ? rnd(200) : rnd(5000)) * (rnd(9) ? 1n : -1n);
    mix(a + b); mix(a - b); mix(a * b); mix(a & b); mix(a | b); mix(a ^ b); mix(a >> k); mix(a << k);
    if (b) { const q = a / b, r = a % b; mix(q); mix(r); if (q * b + r !== a) bad++; }
    mix(a < b); mix(a === b); mix(a >= b);
    if (i % 1000 === 999) console.log(i, h);
}
console.log("wrong", bad);
