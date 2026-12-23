// Small things a program does in its loops, ns for each, the best of nine rounds: `small_ops.mjs`.
const N = 100000, words = 'the quick brown fox jumps over the lazy dog'.split(' ');
const m = new Map(words.map((w, i) => [w, i])), day = new Date(2026, 5, 1, 12, 30);
const iterable = { [Symbol.iterator]() { let i = 0; return { next: () => (i < 1000 ? { value: i++, done: false } : { value: undefined, done: true }) }; } };
const options = ({ c = 3 } = {}) => c;
const own = { x: 1, get y() { return this.x; } };
const cases = {
    '[a, b] = [b, a]': (n) => { let a = 1, b = 2; for (let i = 0; i < n; i++) [a, b] = [b, a + i]; return a; },
    'f({ c = 3 } = {})': (n) => { let c = 0; for (let i = 0; i < n; i++) c += options(); return c; },
    'a getter of the object': (n) => { let c = 0; for (let i = 0; i < n; i++) c += own.y; return c; },
    'for...of, own iterator': (n) => { let c = 0; for (let k = 0; k < n; k += 1000) for (const x of iterable) c += x; return c; },
    'Array.from({ length }, f)': (n) => { let c = 0; for (let k = 0; k < n; k += 1000) c += Array.from({ length: 1000 }, (_, i) => i * 2).length; return c; },
    'delete o.b': (n) => { let c = 0; for (let i = 0; i < n; i++) { const o = { a: 1, b: 2, c: 3 }; delete o.b; c += o.c; } return c; },
    'map.get(string)': (n) => { let c = 0; for (let i = 0; i < n; i++) c += m.get(words[i & 7]); return c; },
    'map.set(string)': (n) => { for (let i = 0; i < n; i++) m.set(words[i & 7], i); return m.size; },
    'x ** 2': (n) => { let c = 0; for (let i = 0; i < n; i++) c += i ** 2; return c; },
    'x % 1.5': (n) => { let c = 0; for (let i = 0; i < n; i++) c += i % 1.5; return c; },
    'String(i * 1.1)': (n) => { let c = 0; for (let i = 0; i < n; i++) c += String(i * 1.1).length; return c; },
    'x.toPrecision(5)': (n) => { let c = 0; for (let i = 0; i < n; i++) c += (i * 1.1).toPrecision(5).length; return c; },
    'date.getHours()': (n) => { let c = 0; for (let i = 0; i < n; i++) c += day.getHours(); return c; },
    'new Date(ms).getHours()': (n) => { let c = 0; for (let i = 0; i < n; i++) c += new Date(1.7e12 + i * 1e5).getHours(); return c; },
};
let sink;
for (const f of Object.values(cases)) for (let r = 0; r < 5; r++) sink = f(N);
for (const [name, f] of Object.entries(cases)) {
    let best = Infinity;
    for (let r = 0; r < 9; r++) { const s = performance.now(); sink = f(N); best = Math.min(best, performance.now() - s); }
    console.log(`${name}\t${(best * 1e6 / N).toFixed(1)}`);
}
