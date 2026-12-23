// Map and Set lookups in optimized code, with objects as keys: what an object holds must never make it look like a string.
const N = 20000;
const values = [0, 1, 255, 256, 257, 512, 65536, 0x1000000, -1, 0.5, 2 ** 40, 1e300, "", "a", "a longer text than others", null, undefined, true, false, {}, [], 10n, Symbol.iterator];
const keys = [];
for (const b of values)
    for (const c of [0, 1, 256, "x", null]) {
        keys.push({ a: 1, b, c });
        keys.push({ a: 256, b, c, d: 4, e: 5 });
        keys.push([1, b, c]);
        keys.push(Object.assign(() => b, { a: 1, b, c }));
        keys.push(new Date(256));
    }
const strings = ["a", "b", "name", "x".repeat(50), "", "a" + String(keys.length)];
const all = [...keys, ...strings, 1, 256, 0.5, null, undefined, true, 7n];
const map = new Map(all.map((k, i) => [k, i + 1]));
const set = new Set(all);
const get = (m, k) => m.get(k);
const hasKey = (m, k) => m.has(k);
const inSet = (s, k) => s.has(k);
let wrong = 0, seen = 0;
for (let i = 0; i < N * 5; i++) {
    const at = i % all.length;
    if (get(map, all[at]) !== at + 1) wrong++;
    if (!hasKey(map, all[at])) wrong++;
    if (!inSet(set, all[at])) wrong++;
    seen++;
}
console.log("present", seen, "wrong", wrong);
wrong = 0;
for (let i = 0; i < N; i++) {
    const k = { a: 1, b: 256, c: i };
    if (get(map, k) !== undefined || hasKey(map, k) || inSet(set, k)) wrong++;
}
for (const k of ["zz", "y".repeat(50), 3, 2.5, false, 8n])
    if (get(map, k) !== undefined || hasKey(map, k) || inSet(set, k)) wrong++;
console.log("absent wrong", wrong);
for (const k of keys) { map.delete(k); set.delete(k); }
wrong = 0;
for (let i = 0; i < N; i++) if (hasKey(map, keys[i % keys.length]) || inSet(set, keys[i % keys.length])) wrong++;
for (const k of strings) if (!hasKey(map, k) || get(map, k) === undefined) wrong++;
console.log("deleted wrong", wrong, map.size, set.size);
