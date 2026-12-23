// Powers and Math.clz32 in hot loops: the compiled code gives what the interpreter and the built-in functions give.
const values = [0, -0, 1, -1, 2, 0.5, -0.5, 3, 7, 1e-320, 5e-324, 1e200, -1e200, 2 ** 31, -(2 ** 31), 2 ** 32, 2 ** 53, 4294967295, 0.1, 123.456, Infinity, -Infinity, NaN];
const text = (x) => (Object.is(x, -0) ? '-0' : String(x));
const square = (x) => x ** 2, root = (x) => x ** 0.5, power = (x, y) => x ** y;
const mathSquare = (x) => Math.pow(x, 2), mathRoot = (x) => Math.pow(x, 0.5), zeros = (x) => Math.clz32(x);
function run(f, ...more) {
    const cold = values.map((x) => text(f(x, ...more)));
    let hot = 0;
    for (let i = 0; i < 30000; i++) hot += f(i % 100, ...more);
    const late = values.map((x) => text(f(x, ...more)));
    console.log(cold.join() === late.join() ? late.join(' ') : `differs: ${cold} / ${late}`, hot);
}
run(square); run(root); run(mathSquare); run(mathRoot); run(zeros);
for (const y of [0, -0, 1, 3, -1, -2, 0.25, Infinity, NaN]) run(power, y);
// In a loop's own code, the results used as whole numbers, as doubles and as indexes.
function loop(n) {
    const a = new Array(200).fill(1);
    let ints = 0, doubles = 0.5, bits = 0, picked = 0;
    for (let i = 0; i < n; i++) {
        ints = (ints + i ** 2) % 1000003; doubles += (i + 0.5) ** 2 + i ** 0.5; bits += Math.clz32(i * 65537) + Math.clz32(-i) + Math.clz32(i / 3);
        picked += a[(i % 14) ** 2] + a[Math.pow(i % 14, 2)]; a[(i % 10) ** 2] = i & 3;
    }
    return [ints, doubles, bits, picked].join(' ');
}
console.log(loop(100), loop(50000));
// What is no number: converted, or an error, also after the code is hot.
console.log(square('3'), root({ valueOf: () => 16 }), String(power(3n, 4n)), String(power(12n, 2n)), zeros('8'), zeros(undefined));
try { power(2n, 3); } catch (e) { console.log(e.name); }
let sum = 0; for (let i = 0; i < 20000; i++) sum += square(i & 7) + power(i & 3, 3); console.log(sum);
