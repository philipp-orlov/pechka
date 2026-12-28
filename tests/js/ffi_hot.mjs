// Calls of C functions from hot code: each kind of number as an argument and a result, arguments that are no numbers,
// and callbacks that are open while the calls run.
import { dlopen, JSCallback, ptr } from 'bun:ffi';
const win = process.platform === 'win32';
const libc = process.platform === 'darwin' ? 'libSystem.B.dylib' : win ? 'ucrtbase.dll' : 'libc.so.6';
// (Of 0 to 127: true. What isdigit gives for a digit is the C library's, see ffi.mjs; this one gives 0 or 1.)
const asciiName = win ? '__isascii' : 'isascii';
const { symbols: c } = dlopen(libc, {
    abs: { args: ['i32'], returns: 'i32' },
    toupper: { args: ['char'], returns: 'char' },
    [asciiName]: { args: ['int'], returns: 'bool' },
    llabs: { args: ['i64_fast'], returns: 'i64_fast' },
    srand: { args: ['u32'] },
    memcmp: { args: ['ptr', 'ptr', 'usize'], returns: 'int' },
    qsort: { args: ['ptr', 'usize', 'usize', 'function'] },
});
const { symbols: m } = dlopen(process.platform === 'linux' ? 'libm.so.6' : libc, {
    pow: { args: ['f64', 'f64'], returns: 'f64' },
    sqrtf: { args: ['f32'], returns: 'f32' },
    fma: { args: ['f64', 'f64', 'f64'], returns: 'f64' },
    ldexp: { args: ['f64', 'i32'], returns: 'f64' },
});
const { abs, toupper, [asciiName]: isascii, llabs, srand, memcmp } = c;
// The same C function with other types: how its register is read.
const { symbols: as } = dlopen(libc, { abs: { args: ['i32'], returns: 'u32' } });
const { symbols: small } = dlopen(libc, { abs: { args: ['i16'], returns: 'u8' } });
const { symbols: signed } = dlopen(libc, { abs: { args: ['u8'], returns: 'i8' } });

const run = (f, n, arg) => { let s = 0; for (let i = 0; i < n; i++) s += f(arg(i)); return s; };
for (const n of [100, 100000]) {
    console.log(run(abs, n, (i) => -i), run(abs, n, (i) => i * 1.5), run(abs, n, (i) => -i - 2 ** 32), run(toupper, n, (i) => 97 + i % 26));
    console.log(run(as.abs, n, (i) => -i), run(as.abs, 3, () => -(2 ** 31)), run(small.abs, n, (i) => i * 7), run(signed.abs, n, (i) => i));
    console.log(run((x) => llabs(-x), n, (i) => i * 2 ** 20), run(m.sqrtf, n, (i) => i).toFixed(3), run((x) => m.pow(x, 2), n, (i) => i / 4), run((x) => m.fma(x, 0.5, 1), n, (i) => i), run((x) => m.ldexp(x, 3), n, (i) => i));
    let yes = 0, last;
    for (let i = 0; i < n; i++) { last = isascii(113 + i % 30); if (last === true) yes++; else if (last !== false) yes = NaN; }
    console.log(yes, typeof last, String(srand(5)));
    const a = new Uint8Array(64), b = new Uint8Array(64), pa = ptr(a), pb = ptr(b);
    let differ = 0;
    for (let i = 0; i < n; i++) { b[i % 64] = i & 1; if (memcmp(pa, pb, 64) !== 0) differ++; }  // (C reads what the loop wrote)
    console.log(differ);
}
// More arguments than one kind of register, with values that live across the call.
const { symbols: { ldexp, memcmp: compare, [asciiName]: ascii } } = { symbols: { ...m, ...dlopen(libc, { memcmp: { args: ['ptr', 'ptr', 'i32'], returns: 'i32' }, [asciiName]: { args: ['i32'], returns: 'bool' } }).symbols } };
const across = (n) => { const a = new Uint8Array(8), b = new Uint8Array(8), pa = ptr(a), pb = ptr(b); let x = 0.5, y = 3, k = 7, words = 0, t = ''; for (let i = 0; i < n; i++) { x += ldexp(y, i & 3); y = y * 0.5 + 1; k = (k * 31 + i) | 0; a[i & 7] = k; b[i & 7] = k & 0xfe; words += Math.sign(compare(pa, pb, 8)) + (ascii(93 + i % 70) ? 2 : 0); if (i % 5000 === 0) t += ascii(65) + ','; } return [x.toFixed(3), y, k, words, t].join(' '); };
console.log(across(50), across(60000));
// Not numbers, in a loop that has seen only numbers.
const mixed = (f, n, odd) => { const out = []; let s = 0; for (let i = 0; i < n; i++) { const x = i > n - 1 - odd.length ? odd[i - (n - odd.length)] : i; try { const r = f(x); if (i >= n - odd.length) out.push(r); else s += r; } catch (e) { out.push(e.constructor.name); } } return [s, ...out].join(' '); };
const odd = [NaN, Infinity, -0, 1e20, true, null, undefined, 7n, '5', {}, [-9]];
console.log(mixed(abs, 50000, odd));
console.log(mixed(llabs, 50000, odd));
console.log(mixed((x) => m.pow(x, 1), 50000, odd));
console.log(mixed((x) => abs(x, 1), 50000, [1]), mixed(() => abs(), 50000, [1]), Object.is(m.pow(-0, 1), -0), m.pow(-8, 1 / 3));
// A callback in the middle of it.
const sortAll = (n) => {
    const order = new JSCallback((x, y) => { const v = new DataView(memory.buffer); return v.getInt32(Number(x) - base, true) - v.getInt32(Number(y) - base, true); }, { args: ['ptr', 'ptr'], returns: 'i32' });
    const memory = new Int32Array(new ArrayBuffer(32)), base = ptr(memory);
    let sum = 0;
    for (let i = 0; i < n; i++) { memory.set([5, 3, 8, 1, 7, 2, 6, 4]); c.qsort(base, 8, 4, order.ptr); sum += abs(-memory[7]) + memory[0]; }
    order.close();
    for (let i = 0; i < n; i++) sum += abs(-1);
    return [sum, memory.join()].join(' ');
};
console.log(sortAll(3000));
