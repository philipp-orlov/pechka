// The comparisons of values that are no numbers, in optimized code: each kind against each, forward and in a loop's test.
const values = [undefined, null, true, false, 0, -0, 1, -1, 2.5, NaN, Infinity, "", "1", "2.5", "a", "b", "10", 0n, 1n, -3n, 10n ** 30n, {}, [2], { valueOf: () => 1 }, { valueOf: () => 2n }, new Date(5)];
const ops = {
    lt: (a, b) => { if (a < b) return 1; return 0; },
    le: (a, b) => { if (a <= b) return 1; return 0; },
    gt: (a, b) => { if (a > b) return 1; return 0; },
    ge: (a, b) => { if (a >= b) return 1; return 0; },
    notLt: (a, b) => { if (!(a < b)) return 1; return 0; },
    notLe: (a, b) => { if (!(a <= b)) return 1; return 0; },
    notGt: (a, b) => { if (!(a > b)) return 1; return 0; },
    notGe: (a, b) => { if (!(a >= b)) return 1; return 0; },
    seq: (a, b) => { if (a === b) return 1; return 0; },
    sne: (a, b) => { if (a !== b) return 1; return 0; },
    eq: (a, b) => { if (a == b) return 1; return 0; },
    lt3: a => { if (a < 3) return 1; return 0; },
    ge1: a => { if (a >= 1) return 1; return 0; },
    notGt0: a => { if (!(a > 0)) return 1; return 0; },
    either: (a, b) => { if (a < b || a > b) return 1; return 0; },
};
for (const [name, f] of Object.entries(ops)) {
    let last = "";
    for (let round = 0; round < 60; round++) {
        let row = "";
        for (const a of values) for (const b of values) row += f(a, b);
        if (round && row !== last) console.log(name, "changed in round", round);
        last = row;
    }
    let hash = 0;
    for (const c of last) hash = (hash * 31 + c.charCodeAt(0)) | 0;
    console.log(name, hash, last.slice(0, values.length));
}
// The missing argument of a method, and BigInts in a loop.
function within(t, near, far) { if (t < near || t > far) return null; return t; }
let n = 0;
for (let i = 0; i < 200000; i++) n += within(i, undefined, i % 3 ? undefined : 100) === null ? 0 : 1;
let k = 0n, turns = 0;
for (let r = 0; r < 200; r++) for (k = 0n; k < 100n; k++) if (k >= 50n) turns++;
console.log(n, turns);
const symbol = f => { try { f(); } catch (e) { return e.constructor.name; } };
console.log(symbol(() => ops.lt(Symbol(), 1)), symbol(() => ops.ge(1n, Symbol())));
