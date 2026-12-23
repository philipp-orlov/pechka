// x % y of doubles in hot code, against a remainder made with BigInt from the bits (exact), and the special values.
const f = new Float64Array(1), u = new BigUint64Array(f.buffer);
const parts = (x) => { f[0] = Math.abs(x); const e = Number(u[0] >> 52n), m = u[0] & ((1n << 52n) - 1n); return e ? [m | (1n << 52n), e - 1] : [m, 0]; };
const pow = (m, e) => { let r = 1n, b = 2n % m; while (e) { if (e & 1) r = r * b % m; b = b * b % m; e >>= 1; } return r % m; };
const exact = (x, y) => { // finite, y not 0
    const [mx, ex] = parts(x), [my, ey] = parts(y); let r, e;
    if (Math.abs(x) < Math.abs(y)) return x;
    e = Math.min(ex, ey); const Y = my << BigInt(ey - e);
    r = mx % Y * pow(Y, ex - e) % Y;
    // r * 2^(e) in units of the least subnormal: back to a double
    let v = 0; if (r) { let s = r.toString(2).length; let m = r, k = e; while (s > 53) { m >>= 1n; k++; s--; } while (s < 53 && k > 0) { m <<= 1n; k--; s++; } u[0] = m >= (1n << 52n) ? (BigInt(k + 1) << 52n) | (m & ((1n << 52n) - 1n)) : m; v = f[0]; }
    return x < 0 || Object.is(x, -0) ? -v : v; };
let seed = 12345; const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
const bitsd = () => { u[0] = (BigInt(Math.floor(rnd() * 4294967296)) << 32n) | BigInt(Math.floor(rnd() * 4294967296)); return f[0]; };
const next = (x, d) => { f[0] = x; u[0] += BigInt(d); return f[0]; };
const kinds = [
    () => [rnd() * 1000 - 500, rnd() * 10 + 0.001], () => [bitsd(), bitsd()], () => [rnd() * 1e15, rnd()], () => { const y = rnd() * 100, k = Math.floor(rnd() * 1e6); return [y * k, y]; },
    () => { const y = rnd() * 100, k = Math.floor(rnd() * 1e9) + 1; return [next(y * k, rnd() < 0.5 ? -1 : 1), y]; }, () => { const y = rnd(); return [next(y, rnd() < 0.5 ? -1 : 1), y]; },
    () => [rnd() * 2 ** 60, 3 + Math.floor(rnd() * 9)], () => [rnd() * 5e-320, rnd() * 5e-321], () => [-(Math.floor(rnd() * 100)), 1 + Math.floor(rnd() * 9)], () => [rnd() * 9007199254740992, 1], () => [next(9007199254740992 * (1 + rnd()), 0), 1 + rnd()]];
const mod = (a, b) => a % b, mod7 = (a) => a % 7, mod8 = (a) => a % 8, mod1 = (a) => a % 1;
let bad = 0, n = 0;
const check = (x, y, r) => { n++; const e = exact(x, y); if (!Object.is(e, r)) { if (bad++ < 5) console.log('BAD', x, y, r, e); } };
for (let i = 0; i < 4000; i++) for (const k of kinds) { const [x, y] = k(); if (!Number.isFinite(x) || !Number.isFinite(y) || y === 0) continue; check(x, y, mod(x, y)); check(x, 7, mod7(x)); check(-x, 8, mod8(-x)); check(x, 1, mod1(x)); check(-x, y, mod(-x, y)); }
const sp = [0, -0, 1, -1, 5, -5, 7, 8, 0.5, NaN, Infinity, -Infinity, 1e308, 5e-324, 2 ** 53, 2 ** 31, -(2 ** 31)];
let line = ''; for (let r = 0; r < 300; r++) { line = ''; for (const a of sp) { for (const b of sp) { const v = mod(a, b); line += (Object.is(v, -0) ? '-0' : v) + ' '; } line += (Object.is(mod7(a), -0) ? '-0' : mod7(a)) + ' ' + (Object.is(mod8(a), -0) ? '-0' : mod8(a)) + ' ' + (Object.is(mod1(a), -0) ? '-0' : mod1(a)) + '\n'; } }
console.log(n, bad);
console.log(line);
