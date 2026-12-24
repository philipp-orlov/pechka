// Division of BigInts: moduli of the form 2^k - c (reduced by multiplications), ordinary ones, and the values at the edges.
let seed = 88172645463325252n;
const M64 = (1n << 64n) - 1n;
const next = () => { seed ^= (seed << 13n) & M64; seed ^= seed >> 7n; seed ^= (seed << 17n) & M64; return seed; };
const limbs = n => { let v = 0n; for (let i = 0; i < n; i++) v = v << 64n | next(); return v; };
const edge = n => { let v = 0n; for (let i = 0; i < n; i++) { const k = next() % 4n; v = v << 64n | (k === 0n ? 0n : k === 1n ? M64 : k === 2n ? 1n << 63n : next()); } return v; };
let bad = 0, sum = 0n;
const mix = v => { sum = (sum * 1000003n + v) & M64; };
const check = (a, b) => {
    const q = a / b, r = a % b, m = b < 0n ? -b : b, s = r < 0n ? -r : r;
    if (q * b + r !== a || s >= m || (r !== 0n && r < 0n !== a < 0n)) bad++;
    mix(q); mix(r);
};
const report = name => { console.log(name, bad, sum); };

const special = [2n ** 255n - 19n, 2n ** 256n - 2n ** 32n - 977n, 2n ** 128n - 1n, 2n ** 128n - M64, 2n ** 130n - 5n, 2n ** 127n - 1n,
    2n ** 521n - 1n, 2n ** 2048n - 159n, 2n ** 192n - (1n << 63n), 2n ** 192n - (1n << 64n), 2n ** 64n - 59n];
for (const p of special) {
    const size = Math.ceil(p.toString(2).length / 64);
    for (const a of [0n, 1n, p - 1n, p, p + 1n, 2n * p - 1n, 2n * p, 2n * p + 1n, p * p - 1n, p * p, p * p + 1n, (p - 1n) * (p - 1n),
        2n ** BigInt(64 * size) - 1n, 2n ** BigInt(64 * size), 2n ** BigInt(128 * size) - 1n, 2n ** 4096n - 1n, 2n ** 4096n])
        for (const x of [a, -a]) { check(x, p); check(x, -p); }
    for (let i = 1; i <= 2 * size + 2; i++) for (let k = 0; k < 6; k++) { check(limbs(i), p); check(edge(i), p); }
}
report('2^k - c');
for (let n = 1; n <= 40; n++) for (let m = 0; m <= 26; m += 1 + (n >> 2)) for (let k = 0; k < 3; k++) {
    const b = (k ? edge(n) : limbs(n)) >> (next() % 63n) || 1n;
    check(edge(n + m), b); check(limbs(n + m), b); check(b * limbs(m + 1) - 1n, b); check(b * edge(m + 1), b);
}
report('ordinary');
for (const n of [63, 64, 65, 70, 130]) for (let k = 0; k < 20; k++) { check(edge(2 * n), edge(n) | 1n); check(limbs(n + 1), limbs(n)); }
report('past the limit of the fast path');

const pow = (b, e, m) => { let r = 1n; for (b %= m; e; e >>= 1n) { if (e & 1n) r = r * b % m; b = b * b % m; } return r; };
let fermat = '';
for (const p of [2n ** 255n - 19n, 2n ** 256n - 2n ** 32n - 977n, 2n ** 521n - 1n, 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n])
    for (let k = 0; k < 3; k++) fermat += pow(limbs(3), p - 1n, p) + ' ';
console.log('Fermat', fermat);
