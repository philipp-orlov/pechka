// console.log's line breaks as Bun's formatter makes them: one estimate of the line's length runs through the whole
// print (cases from Bun 1.3.0's output).
const r = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const nums = [11111, 22222, 33333, 44444, 55555, 66666, 77777, 88888, 99999, 12345, 54321];
const long = ['some longer text here', undefined, true, null, 123456, null, 1, 'xxxxxxxxxxxxxxxxxxxx'];
console.log([['a', '127.0.0.1', true], ['client ack:a'], ['client ack:hello'], ['hello', '127.0.0.1', true]]);
console.log([['error', 'ModuleNotFound resolving "./nope.ts" (entry point)', 'BuildMessage']]);
console.log(['x'.repeat(30), 'y'.repeat(30), 'z'.repeat(30)]);
console.log(['aaaaaaaaaaaa', 'bbbbbbbbbbbbbbb', 'cccccccccccccc', 'dddddddddddddd', 'eeeeeeeeeeeeee', 'fffffffffffffff', 'ggg']);
console.log({ list: ['aaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbb', 'ccccccccccccccccccccc', 'dddd'], n: 1 });
console.log(r(10, (i) => i), r(26, (i) => i), r(12, () => true), r(30, () => 'ab'));
console.log([[long, true, [true, 1], 5]]);
for (const n of [60, 75, 100]) console.log([['x'.repeat(n)], ...nums.slice(0, 9)]);
for (const n of [10, 70]) console.log([1, ['x'.repeat(n)], ...nums]);
console.log([1, { kkkkkkkkkkkkkkkkkkkk: 'vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv' }, ...nums.slice(0, 8)]);
console.log({ k3: [1, { k0: undefined, k1: 123456, k2: undefined }, {}, [1, 123456, null, [], [undefined, undefined, -2.5, -2.5]]] });
console.log([1, { k2: 1 }, [1, 123456, null, [], [undefined, undefined, undefined, undefined, -2.5, -2.5]]]);
const deep = { a: { b: 1 } };
console.log({ x: { y: [deep, deep, deep, deep, ...nums] } });
