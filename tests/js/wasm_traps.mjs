// A trap below compiled JavaScript: its numbers in registers stay as they were, whatever the functions on the way used.
const leb = n => { const o = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; o.push(b); } while (n); return o; };
const sec = (id, b) => [id, ...leb(b.length), ...b];
const vec = l => [...leb(l.length), ...l.flat()];
const f64 = x => [0x44, ...new Uint8Array(new Float64Array([x]).buffer)];

// (func $deep (param $n i32) (param $d i32) (result i32)): 10 f64 and 10 i32 locals live across a call of itself; at $n = 0 it
// loads from address $d - 1 (past the end), or divides by zero, or returns, or goes on for ever.
const body = [];
for (let i = 0; i < 10; i++) body.push(...f64(i + 0.5), 0x20, 0, 0xb7, 0xa0, 0x21, 2 + i);           // f64 locals = i + .5 + n
for (let i = 0; i < 10; i++) body.push(0x41, i + 1, 0x20, 0, 0x6c, 0x21, 12 + i);                   // i32 locals = (i + 1) * n
body.push(0x20, 0, 0x45, 0x04, 0x40);                                                             // if n == 0
body.push(0x20, 1, 0x41, 0, 0x4e, 0x04, 0x40, 0x20, 1, 0x28, 2, 0, 0x1a, 0x0b);                    //   if d >= 0: load d
body.push(0x20, 1, 0x41, ...[0x7f], 0x46, 0x04, 0x40, 0x41, 1, 0x20, 0, 0x6d, 0x1a, 0x0b);         //   if d == -1: 1 / n
body.push(0x20, 1, 0x41, ...[0x7e], 0x46, 0x04, 0x40, 0x41, 1, 0x20, 1, 0x10, 0, 0x1a, 0x0b);      //   if d == -2: deep(1, d)
body.push(0x41, 1, 0x0f, 0x0b);                                                                  //   return 1
body.push(0x20, 0, 0x41, 1, 0x6b, 0x20, 1, 0x10, 0);                                               // deep(n - 1, d)
for (let i = 0; i < 10; i++) body.push(0x20, 12 + i, 0x6a);
for (let i = 0; i < 10; i++) body.push(0x20, 2 + i, 0xaa, 0x6a);
const code = [...vec([[...leb(10), 0x7c], [...leb(10), 0x7f]]), ...body, 0x0b];
const wasm = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0,
    ...sec(1, vec([[0x60, 2, 0x7f, 0x7f, 1, 0x7f]])), ...sec(3, vec([[0]])), ...sec(5, vec([[0, 1]])),
    ...sec(7, vec([[4, 100, 101, 101, 112, 0, 0]])), ...sec(10, vec([[...leb(code.length), ...code]]))]));
const { deep } = new WebAssembly.Instance(wasm).exports;

function run(turns, d) {
    let a = 1.5, b = 2.5, c = 3.5, e = 4.5, f = 5.5, g = 6.5, h = 7.5, i = 8.5, x = 1, y = 2, z = 3, w = 4, v = 5, caught = 0, sum = 0;
    for (let t = 0; t < turns; t++) {
        a += 0.25; b -= 0.25; c += 0.5; e -= 0.5; f += 0.75; g -= 0.75; h += 1; i -= 1;
        x = (x + 1) | 0; y = (y + 2) | 0; z = (z + 3) | 0; w = (w + 4) | 0; v = (v + 5) | 0;
        try {
            sum = (sum + deep(t % 5, t % 50 ? 16 : d)) | 0;
        } catch (error) {
            caught++;
            if (!(error instanceof WebAssembly.RuntimeError || error instanceof RangeError)) throw error;
        }
    }
    return [a + b, c + e, f + g, h + i, x, y, z, w, v, caught, sum].join(' ');
}
for (const d of [16, 65536, -1, -2]) console.log(d, run(d === -2 ? 1000 : 20000, d));
