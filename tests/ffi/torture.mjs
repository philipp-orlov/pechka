// bun:ffi against tests/ffi/torture.c: every type there and back, more arguments than registers, callbacks from C.
// usage: tests/ffi/run.sh path/to/pechka (builds the library and compares the output with torture.out, which is Bun's)
import { dlopen, JSCallback, CFunction, ptr, toArrayBuffer, suffix } from 'bun:ffi';

const identity = {};
for (const type of ['char', 'i8', 'u8', 'i16', 'u16', 'i32', 'u32', 'i64', 'u64', 'f32', 'f64', 'bool', 'ptr', 'cstring']) identity['id_' + type] = { args: [type], returns: type };
const many = (type, count) => Array(count).fill(type);
const mixed = ['i8', 'f64', 'u16', 'f32', 'i32', 'f64', 'i64', 'f32', 'u8', 'f64', 'i16', 'f32', 'u32', 'f64', 'i64', 'f32', 'i8', 'f64', 'i16', 'f32', 'i32', 'f64', 'bool', 'f32'];
const { symbols: T } = dlopen(import.meta.dir + '/libtorture.' + suffix, {
    ...identity,
    raw: { args: ['i8'], returns: 'u64' },
    nothing: {},
    sum12: { args: many('i64', 12), returns: 'i64' },
    dsum12: { args: many('f64', 12), returns: 'f64' },
    fsum12: { args: many('f32', 12), returns: 'f32' },
    mixed24: { args: mixed, returns: 'f64' },
    call_i32: { args: ['function', 'i32'], returns: 'i32' },
    call_i64: { args: ['function', 'i64'], returns: 'i64' },
    call_u64: { args: ['function', 'u64'], returns: 'u64' },
    call_f64: { args: ['function', 'f64', 'f64'], returns: 'f64' },
    call_f32: { args: ['function', 'f32', 'f32'], returns: 'f32' },
    call_bool: { args: ['function', 'bool'], returns: 'bool' },
    call_void: { args: ['function'] },
    call_ptr: { args: ['function', 'ptr'], returns: 'ptr' },
    call_cstring: { args: ['function', 'cstring'], returns: 'u64' },
    call_i8: { args: ['function', 'i8', 'u8', 'i16', 'u16', 'char'], returns: 'i8' },
    call_mixed24: { args: ['function'], returns: 'f64' },
    call_twice: { args: ['function', 'function', 'i32'], returns: 'i32' },
    call_on_thread: { args: ['function', 'i32'] },
    get_text: { returns: 'cstring' },
    fill: { args: ['buffer', 'buffer_length', 'u8'] },
    take_len: { args: ['buffer', 'buffer_length'], returns: 'u64_fast' },
    on_free: { args: ['ptr', 'ptr'] },
    get_freed: { returns: 'i32' },
    get_freed_context: { returns: 'ptr' },
});
const text = (a) => a.map((x) => (typeof x === 'bigint' ? x + 'n' : Object.is(x, -0) ? '-0' : String(x))).join(' ');

// Each type there and back, at the ends of its range.
const values = {
    char: [0, 65, -128, 127, 200], i8: [0, -1, -128, 127, 255], u8: [0, 255, 256, -1], i16: [-32768, 32767, 65535], u16: [65535, 65536, -1],
    i32: [-2147483648, 2147483647, 4294967295], u32: [4294967295, -1, 2 ** 32], i64: [-(2n ** 63n), 2n ** 63n - 1n, -1, 2 ** 53],
    u64: [2n ** 64n - 1n, 0, -1], f32: [1.5, -0, 3.4e38, 1e-45, Infinity, NaN, 16777217], f64: [1.5, -0, 1.7976931348623157e308, 5e-324, -Infinity, NaN],
    bool: [true, false, 2, 0, 'x', ''], ptr: [null, 1, 2 ** 47, 2n ** 60n], cstring: ['text', '', 'héllo 世界'],
};
for (const type in values) console.log(type, text(values[type].map((v) => T['id_' + type](v))));
console.log(text([T.raw(-1), T.raw(127), T.raw(128), T.nothing(), T.get_text()]));

// More arguments than registers.
console.log(T.sum12(1, -2, 3, -4, 5, -6, 7, -8, 9, -10, 11n, -12n), T.sum12(2n ** 40n, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2n ** 40n));
console.log(T.dsum12(0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9.5, 10.5, 11.5), T.fsum12(0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9.5, 10.5, 11.5));
console.log(T.mixed24(-1, 2.5, 3, 4.5, -5, 6.5, -7, 8.5, 9, 10.5, -11, 12.5, 13, 14.5, -15, 16.5, -17, 18.5, -19, 20.5, -21, 22.5, true, 24.5));

// Callbacks from C.
const seen = [];
const callback = (args, returns, fn) => new JSCallback((...a) => { seen.push(text(a.map((x) => typeof x + ':' + x))); return fn(...a); }, { args, returns });
console.log(T.call_i32(callback(['i32'], 'i32', (x) => x * 2), 21), T.call_i64(callback(['i64'], 'i64', (x) => x - 1n), -(2n ** 63n) + 1n), T.call_u64(callback(['u64'], 'u64', (x) => x), 2n ** 64n - 1n));
console.log(T.call_f64(callback(['f64', 'f64'], 'f64', (x, y) => x / y), 1, 4), T.call_f32(callback(['f32', 'f32'], 'f32', (x, y) => x + y), 1.5, 0.25), T.call_bool(callback(['bool'], 'bool', (x) => !x), false));
console.log(T.call_void(callback([], 'void', () => 5)), T.call_ptr(callback(['ptr'], 'ptr', (p) => p + 8), 4096), T.call_ptr(callback(['ptr'], 'ptr', (p) => p), null), T.call_cstring(callback(['cstring'], 'u64', (s) => s.length), 'héllo'));
console.log(T.call_i8(callback(['i8', 'u8', 'i16', 'u16', 'char'], 'i8', (a, b, c, d, e) => a + e), -1, 255, -2, 65535, -3));
console.log(T.call_mixed24(callback(mixed, 'f64', (...a) => a.reduce((s, x, i) => s + Number(x) * (i + 1), 0))));
console.log(T.call_twice(callback(['i32'], 'i32', (x) => x + 1), callback(['i32'], 'i32', (x) => x * 10), 4));
console.log(T.call_i32(callback(['i32'], 'i32', (x) => T.id_i32(x) + T.call_i32(callback(['i32'], 'i32', (y) => y * 3), x)), 5), T.call_i32(T.id_i32, 77));
console.log(seen.join('\n'));
try { T.call_i32(new JSCallback(() => { throw new Error('thrown in the callback'); }, { args: ['i32'], returns: 'i32' }), 1); } catch (e) { console.log('caught:', e.message); }

// C functions called through a callback's address, and a callback through a CFunction.
console.log(CFunction({ ptr: T.sum12.ptr, args: many('i64', 12), returns: 'i64_fast' })(1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1));

// Buffers.
const bytes = new Uint8Array(new ArrayBuffer(16));
T.fill(bytes.subarray(4, 8), bytes.subarray(4, 8), 7);
console.log(bytes.join(), T.take_len(bytes, bytes), T.take_len(new DataView(bytes.buffer, 6, 4), new DataView(bytes.buffer, 6, 4)));

// A callback from another thread comes with the loop, and a threadsafe one always does.
let fromThread = 0;
const threaded = new JSCallback((i, x) => { fromThread++; console.log('from the thread:', i, x); }, { args: ['i32', 'f64'], returns: 'void', threadsafe: true });
T.call_on_thread(threaded, 3);
console.log('right after the call:', fromThread);
setTimeout(() => { console.log('later:', fromThread); threaded.close(); }, 300);
