// Calls of WebAssembly functions from hot code: every kind of number, conversions, traps (the function must not run twice),
// memory that a typed array shows, a memory that grows, an import that calls back, and functions that change under a call site.
const leb = (n) => { const out = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; out.push(b); } while (n); return out; };
const str = (s) => [...leb(s.length), ...Buffer.from(s)];
const section = (id, items) => { const body = [...leb(items.length), ...items.flat()]; return [id, ...leb(body.length), ...body]; };
const I = 0x7f, F = 0x7d, D = 0x7c;
// functions: [name, params, results, code]; the import is function 0, of type () -> i32
const build = (fns) => new WebAssembly.Module(Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, [[0x60, 0, 1, I], ...fns.map(([, p, r]) => [0x60, p.length, ...p, r.length, ...r])]),
    ...section(2, [[...str('m'), ...str('back'), 0, 0]]),
    ...section(3, fns.map((_, i) => leb(i + 1))),
    ...section(5, [[0, 1]]),
    ...section(7, [...fns.map(([n], i) => [...str(n), 0, ...leb(i + 1)]), [...str('memory'), 2, 0]]),
    ...section(10, fns.map(([, , , code]) => { const body = [0, ...code, 0x0b]; return [...leb(body.length), ...body]; }))]));
// memory[0]++ (an i32), to count the runs
const count = [0x41, 0, 0x41, 0, 0x28, 2, 0, 0x41, 1, 0x6a, 0x36, 2, 0];
const wasm = build([
    ['add', [I, I], [I], [0x20, 0, 0x20, 1, 0x6a]],
    ['mulAdd', [D, D, D], [D], [0x20, 0, 0x20, 1, 0xa2, 0x20, 2, 0xa0]],
    ['half', [F], [F], [0x20, 0, 0x43, 0, 0, 0, 0x3f, 0x94]],
    ['mixed', [I, F, D], [D], [0x20, 0, 0xb7, 0x20, 1, 0xbb, 0xa0, 0x20, 2, 0xa0]],
    ['div', [I, I], [I], [...count, 0x20, 0, 0x20, 1, 0x6d]],
    ['store', [I, I], [], [0x20, 0, 0x20, 1, 0x36, 2, 0]],
    ['grow', [I], [I], [0x20, 0, 0x40, 0]],
    ['ask', [I], [I], [0x10, 0, 0x20, 0, 0x6a]],
    ['deep', [I], [I], [0x20, 0, 0x45, 0x04, I, 0x41, 0, 0x05, 0x20, 0, 0x41, 1, 0x6b, 0x10, 9, 0x41, 1, 0x6a, 0x0b]],
    ['nan', [], [D], [0x44, 1, 0, 0, 0, 0, 0, 0xfc, 0xff]],
    ['sum8', [I, I, I, I, I, I, I, I], [I], [0x20, 0, 0x20, 1, 0x6a, 0x20, 2, 0x6a, 0x20, 3, 0x6a, 0x20, 4, 0x6a, 0x20, 5, 0x6a, 0x20, 6, 0x6a, 0x20, 7, 0x6a]],
]);
let depth = 0;
const e = new WebAssembly.Instance(wasm, { m: { back: () => { depth++; let s = 0; for (let i = 0; i < 3; i++) s += e.add(i, depth & 1); depth--; return s; } } }).exports;
const { add, mulAdd, half, mixed, div, store, grow, ask, deep, nan, sum8 } = e;
const view = () => new Int32Array(e.memory.buffer);

const numbers = (n) => { let s = 0, d = 0.5, f = 0, m = 0; for (let i = 0; i < n; i++) { s = add(s, i); d = mulAdd(d, 0.5, i); f += half(i); m += mixed(i, 0.25, i / 3); } return [s, d, f, m]; };
console.log(numbers(10), numbers(200000));
const odd = (n) => { let s = 0; const args = [1, 2.75, -1.5, 4294967297, NaN, Infinity, 1e20, '7', null, undefined, true, { valueOf: () => 5 }]; for (let i = 0; i < n; i++) s = add(s, args[i % args.length]) | 0; return s; };
console.log(odd(12), odd(120000));
const wide = (n) => { let s = 0; for (let i = 0; i < n; i++) s = (s + sum8(i, 1, 2, 3, 4, 5, 6, i)) | 0; return s; };
console.log(wide(5), wide(100000), add(1), add(1, 2, 3), String(store(8, 1)));

// a trap in hot code: caught, thrown once, and the function has run once for each call
const traps = (n) => { let bad = 0, s = 0; for (let i = 0; i < n; i++) { try { s = (s + div(100, i % 1000 === 999 ? 0 : 7)) | 0; } catch (x) { bad++; if (!(x instanceof WebAssembly.RuntimeError)) return x; } } return [bad, s]; };
view()[0] = 0;
console.log(traps(50000), view()[0]);
const late = (n) => { for (let i = 0; i < n; i++) div(1, n - 1 - i); };
view()[0] = 0;
try { late(60000); } catch (x) { console.log(x.constructor.name, view()[0]); }
console.log(deep(100)); for (let i = 0; i < 3000; i++) deep(3);
try { deep(1e8); } catch (x) { console.log(x.name); }
console.log(deep(200));

// a store by the function is seen by the next read of the view
const seen = (n) => { const v = view(); let bad = 0; for (let i = 0; i < n; i++) { const a = v[4]; store(16, i); const b = v[4]; if (b !== i || (i > 0 && a !== i - 1)) bad++; } return bad; };
console.log(seen(100), seen(100000));
const grown = (n) => { let v = view(), bad = 0; for (let i = 0; i < n; i++) { if (i % 20000 === 19999) { const before = v.length; grow(1); if (v.length !== 0 || v[4] !== undefined) bad++; v = view(); if (v.length !== before + 16384) bad++; } store(16, i); if (v[4] !== i) bad++; } return bad; };
console.log(grown(100000), e.memory.buffer.byteLength);
const last = e.memory.buffer.byteLength - 4;
for (let i = 0; i < 1000; i++) store(last, i);
console.log(view()[last / 4]);
try { store(last + 4, 1); } catch (x) { console.log(x.constructor.name); }

const asks = (n) => { let s = 0; for (let i = 0; i < n; i++) s = (s + ask(i)) | 0; return s; };
console.log(asks(10), asks(50000));
const nans = (n) => { let x; const a = [0]; for (let i = 0; i < n; i++) { x = nan(); a[0] = x; } return [x, a[0], typeof x, Object.is(x, NaN)]; };
console.log(nans(20000));
const pick = (f, n) => { let s = 0; for (let i = 0; i < n; i++) s = (s + f(i, 3)) | 0; return s; };
console.log(pick(add, 20000), pick(div, 20000), pick(Math.max, 20000), pick((a, b) => a * b, 20000), pick(add, 20000), pick(e.add, 5));

// calls that fail between values that live across them, from the thread's own code and from a function the module calls
const across = (n) => {
    const out = []; let a = 1, b = 2, c = 0.5, d = 1.25, x = 3, y = 0.75;
    for (let i = 0; i < n; i++) {
        try { a = (a * 5 + div(i, i % 97 === 96 ? 0 : 3)) | 0; c = c * 0.5 + mulAdd(d, y, i); store(i % 701 === 700 ? 65533 : 16, i); }
        catch (e) { b = (b * 3 + e.message.length % 1) | 0; x ^= i; y = -y; }
        d = d * 0.25 + (x & 7);
    }
    return [a, b, c.toFixed(3), d.toFixed(3), x, y];
};
console.log(across(50).join(), across(100000).join());
let inside = 0;
const nested = new WebAssembly.Instance(wasm, { m: { back: () => { try { inside += div(9, inside % 5) + add(inside & 1, 1); } catch { inside += 100; } return inside & 3; } } }).exports;
let total = 0;
for (let i = 0; i < 60000; i++) { total = (total + nested.ask(i) + nested.add(i, 1)) | 0; if (i % 1000 === 0) try { nested.div(1, 0); } catch { total++; } }
console.log(total, inside);
// more instances than have room for a way in of their own
let many = 0;
for (let k = 0; k < 60; k++) { const x = new WebAssembly.Instance(wasm, { m: { back: () => 1 } }).exports; for (let i = 0; i < 3000; i++) many = (many + x.div(i, 7) + x.add(k, i)) | 0; many += x.deep(5) + x.sum8(1, 2, 3, 4, 5, 6, 7, 8); }
console.log(many);
