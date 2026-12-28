// What node:assert says when a check fails: the lines that differ, in Node's words, with or without a message of the program.
import assert from 'node:assert';
import util from 'node:util';
const many = (v) => Object.fromEntries(Array.from({ length: 40 }, (_, k) => [`k${k}`, k === 20 || k === 35 ? v : k]));
const pairs = {
    object: [{ a: 1, b: [1, 2, { c: 3 }], d: 'x' }, { a: 1, b: [1, 2, { c: 4 }], d: 'x' }],
    order: [{ b: 1, a: 2 }, { a: 2, b: 2 }],
    many: [many(1), many(2)],
    text: ['hello world', 'hello there'],
    lines: ['a\nb\nc\nd', 'a\nb\nx\nd'],
    longLines: [{ t: 'line\n'.repeat(20) }, { t: 'line\n'.repeat(19) + 'end\n' }],
    array: [[1, 2, 3, 4], [1, 3, 4, 5]],
    types: [1, 'one'],
    nothing: [null, 0],
    map: [new Map([[1, 2]]), new Map([[1, 3]])],
    set: [new Set([1]), new Set([2])],
    class: [new (class A { x = 1; })(), { x: 1 }],
    error: [new Error('a'), new Error('b')],
    errorWith: [Object.assign(new Error('z'), { code: 5 }), new Error('z')],
    cause: [new TypeError('q', { cause: 5 }), new TypeError('q')],
    zero: [0, -0],
    function: [Math.max, Math.min],
    long: ['x'.repeat(30), `${'x'.repeat(29)}y`],
    same: [{ a: 1 }, { a: 1 }],
    empty: [{}, []],
};
const checks = ['strictEqual', 'deepStrictEqual', 'equal', 'partialDeepStrictEqual', 'notStrictEqual', 'notDeepStrictEqual', 'notDeepEqual', 'notEqual'];
for (const message of [undefined, 'told']) {
    for (const [name, [a, b]] of Object.entries(pairs)) {
        if (message && a instanceof Error) continue;  // (it shows the stack, whose lines differ)
        for (const check of checks) {
            try {
                assert[check](a, check.startsWith('not') ? a : b, message);
                console.log(`# ${name} ${check} holds`);
            } catch (e) {
                console.log(`# ${name} ${check} ${e.generatedMessage} ${e.operator} ${e.code}\n${e.message}|`);
            }
        }
    }
}
const list = (n, f) => Array.from({ length: n }, (_, i) => f(i));
for (const n of [1446, 1447]) {
    try { assert.deepStrictEqual(list(n, (i) => i), list(n, (i) => -i - 1)); } catch (e) { console.log(e.message.length, e.message.slice(0, 80), e.message.slice(-20)); }
}
try { assert.strictEqual(Symbol('a'), Symbol('a')); } catch (e) { console.log(e.message); }
const part = (a, b) => { try { assert.partialDeepStrictEqual(a, b); return 1; } catch { return 0; } };
console.log(part(new Map([[1, { a: 1, b: 2 }], [2, 3]]), new Map([[1, { a: 1 }]])), part(new Set([1, { a: 1, b: 1 }]), new Set([{ a: 1 }])), part([1, 2, 3], [1, 3]), part([1, 2, 3], [3, 1]),
    part({}, { a: undefined }), part({ a: [{ b: 1, c: 2 }] }, { a: [{ b: 1 }] }), part([1], { 0: 1 }), part(new Error('a', { cause: { b: 1, c: 2 } }), new Error('a', { cause: { b: 1 } })), part(new Error('a'), new Error('a', { cause: 1 })), part(new Date(1), new Date(2)));
const two = { a: 1 }, three = { a: 2 };
console.log(part([[two], { z: two }, two], [three, three]));
const same = (a, b) => (util.isDeepStrictEqual(a, b) ? 1 : 0) + (Bun.deepEquals(a, b) ? 2 : 0);
console.log(same(new Error('a', { cause: 1 }), new Error('a')), same(new Error('a', { cause: [1] }), new Error('a', { cause: [1] })), same(new Error('a', { cause: undefined }), new Error('a')));
