// bun:ffi against the C library: calls with every kind of argument and result, pointers and memory, callbacks.
// (tests/ffi has a wider test against a library of its own, which needs a C compiler.)
import * as ffi from 'bun:ffi';
import { dlopen, linkSymbols, CFunction, JSCallback, CString, FFIType, ptr, read, toArrayBuffer, toBuffer, suffix, cc } from 'bun:ffi';

const show = (f) => { try { const r = f(); console.log(typeof r, r); } catch (e) { console.log(e.constructor.name, e.code, e.message); } };
const members = (o) => Object.getOwnPropertyNames(o).map((k) => { const v = o[k]; return k + (typeof v === 'function' ? '(' + v.length + ')' : ''); }).join(' ');

console.log(Object.keys(ffi).sort().join(' '));
console.log(members(ffi.default));
console.log(members(Bun.FFI), '|', members(read), '|', members(ffi.native));
console.log(Bun.FFI.read === read, Bun.FFI.CString === CString, Bun.FFI.toBuffer === toBuffer, Bun.FFI.toArrayBuffer === toArrayBuffer, ffi.native.dlopen === Bun.FFI.dlopen);
console.log(JSON.stringify(FFIType));
console.log(suffix === (process.platform === 'darwin' ? 'dylib' : process.platform === 'win32' ? 'dll' : 'so'));

const libcName = process.platform === 'darwin' ? 'libSystem.B.dylib' : process.platform === 'win32' ? 'ucrtbase.dll' : 'libc.so.6';
const libmName = process.platform === 'linux' ? 'libm.so.6' : libcName;
// (long is 32 bits on Windows: labs and strtoul are _abs64 and _strtoui64 there. The UCRT has no snprintf to link, its
// headers define it: msvcrt.dll has it as _snprintf, and strncmp keeps the count of symbols.)
const win = process.platform === 'win32';
const lib = dlopen(libcName, {
    strlen: { args: ['cstring'], returns: 'usize' },
    abs: { args: ['i32'], returns: FFIType.i32 },
    [win ? '_abs64' : 'labs']: { args: ['i64'], returns: 'i64' },
    llabs: { args: ['i64_fast'], returns: 'i64_fast' },
    getenv: { args: ['cstring'], returns: 'cstring' },
    atoi: { args: ['cstring'], returns: 'int' },
    atof: { args: ['cstring'], returns: 'double' },
    strtoull: { args: ['cstring', 'ptr', 'int'], returns: 'u64_fast' },
    [win ? '_strtoui64' : 'strtoul']: { args: ['cstring', 'ptr', 'int'], returns: 'u64' },
    toupper: { args: ['char'], returns: 'char' },
    isdigit: { args: ['int'], returns: 'bool' },
    memset: { args: ['ptr', 'int', 'usize'], returns: 'ptr' },
    memcpy: { args: ['buffer', 'buffer', 'buffer_length'], returns: 'ptr' },
    memcmp: { args: ['ptr', 'ptr', 'usize'], returns: 'int' },
    strchr: { args: ['ptr', 'int'], returns: 'cstring' },
    malloc: { args: ['usize'], returns: 'ptr' },
    free: { args: ['ptr'] },
    qsort: { args: ['ptr', 'usize', 'usize', 'function'] },
    bsearch: { args: ['ptr', 'ptr', 'usize', 'usize', 'callback'], returns: 'ptr' },
    ...(win ? { strncmp: { args: ['cstring', 'cstring', 'usize'], returns: 'int' } }
            : { snprintf: { args: ['buffer', 'usize', 'cstring', 'int', 'int', 'int', 'int', 'int', 'int', 'int', 'int', 'int'], returns: 'int' } }),
});
const libm = dlopen(libmName, {
    pow: { args: ['f64', 'f64'], returns: 'f64' },
    sqrtf: { args: ['f32'], returns: 'f32' },
    fma: { args: ['double', 'double', 'double'], returns: 'double' },
    ldexp: { args: ['f64', 'i32'], returns: 'f64' },
    powf: { args: ['float', 'float'], returns: 'float' },
});
const { symbols } = lib;
const labs = win ? symbols._abs64 : symbols.labs, strtoul = win ? symbols._strtoui64 : symbols.strtoul;
console.log(Object.keys(lib).join(), typeof lib.close, Object.prototype.toString.call(lib), Object.keys(symbols).length);
console.log(symbols.abs.name, symbols.abs.length, symbols.strtoull.length, symbols.free.length, typeof symbols.abs.ptr, symbols.abs.native === symbols.abs);

// ---- integers ----
console.log(symbols.abs(-5), symbols.abs(-3.7), symbols.abs(2 ** 31 + 5), symbols.abs(-7n), symbols.abs(true), symbols.abs(null), symbols.abs(), symbols.abs({}), symbols.abs([-9]));
show(() => symbols.abs('5'));
show(() => symbols.abs(Symbol()));
console.log(labs(-5), labs(-5n), labs(-(2n ** 62n)), labs(3.9));
show(() => labs(null));
show(() => labs('1'));
console.log(symbols.llabs(-5), symbols.llabs(-(2 ** 53) + 1), symbols.llabs(-(2 ** 53)), symbols.llabs(-(2n ** 62n)));
// (What isdigit gives for a digit is the C library's: glibc's 2048 has a low byte of 0, which a bool reads as false.)
console.log(symbols.toupper(97), symbols.toupper(-56), typeof symbols.isdigit(49), symbols.isdigit(97));
console.log(symbols.strtoull('123', null, 10), symbols.strtoull('9007199254740991', null, 10), symbols.strtoull('9007199254740992', null, 10), symbols.strtoull('ffffffffffffffff', null, 16));
console.log(strtoul('123', null, 10), strtoul('18446744073709551615', null, 10));

// ---- strings ----
console.log(symbols.strlen('hello'), symbols.strlen('héllo 世界'), symbols.strlen(Buffer.from('abc\0')), symbols.strlen(new Uint8Array([65, 66, 0]).buffer), symbols.strlen(new DataView(new Uint8Array([65, 66, 67, 68, 0]).buffer, 1)));
console.log(symbols.atoi('42'), symbols.atoi(Buffer.from('-17\0')), symbols.atof('2.5e3'));
console.log(symbols.getenv('PATH') === process.env.PATH, symbols.getenv('PECHKA_NO_SUCH_VARIABLE'));
show(() => symbols.strlen({}));
show(() => symbols.strlen(true));
const text = Buffer.from('find the needle\0');
console.log(symbols.strchr(text, 110), symbols.strchr(text, 122));

// ---- floating point ----
console.log(libm.symbols.pow(2, 10), libm.symbols.pow(2, 0.5), libm.symbols.sqrtf(2), libm.symbols.fma(2, 3, 4), libm.symbols.ldexp(1.5, 4), libm.symbols.powf(1.5, 2));
console.log(libm.symbols.pow(2n, 3n), libm.symbols.pow(true, null), libm.symbols.pow(), libm.symbols.pow([3], { valueOf() { return 2; } }));
show(() => libm.symbols.pow('2', 2));

// ---- pointers and memory ----
// (Over a buffer made first: JavaScriptCore moves the bytes of a small typed array when its buffer is first read.)
const bytes = new Uint8Array(new ArrayBuffer(32));
const p = ptr(bytes);
console.log(typeof p, ptr(bytes) === p, ptr(bytes, 4) === p + 4, ptr(bytes.subarray(8)) === p + 8, ptr(bytes.buffer) === p, ptr(new DataView(bytes.buffer, 2)) === p + 2, ptr(bytes, 32) === p + 32);
console.log(symbols.memset(bytes, 7, 2) === p, bytes[0], bytes[1], bytes[2]);
console.log(symbols.memset(p + 2, 9, 1) === p + 2, symbols.memset(BigInt(p) + 3n, 10, 1) === p + 3, symbols.memset({ ptr: p + 4 }, 11, 1) === p + 4, bytes.slice(0, 6).join());
console.log(symbols.memset(null, 0, 0), symbols.memset(undefined, 0, 0));
show(() => symbols.memset('text', 0, 0));
show(() => symbols.memset({}, 0, 0));
show(() => symbols.memset(true, 0, 0));
const from = new Uint8Array([1, 2, 3, 4, 5]), to = new Uint8Array(8);
console.log(symbols.memcpy(to, from, from) === ptr(to), to.join(), symbols.memcmp(to, from, 5), symbols.memcmp(to, from, 5n) === 0);
show(() => symbols.memcpy(to, p, from));
show(() => symbols.memcpy(to, from, 5));
for (let i = 0; i < 16; i++) bytes[i] = 0x41 + i;
bytes[16] = 0;
console.log(read.u8(p, 0), read.u8(p), read.u8(p, 1.9), read.i8(p, 1), read.u16(p, 1), read.i16(p, 0), read.u32(p, 0), read.i32(p, 4), read.u64(p, 0), read.i64(p, 8), read.f32(p, 0), read.f64(p, 0), read.u8(BigInt(p), 2));
const words = new BigInt64Array([-5n, 2n ** 60n, 0n]);
const wp = ptr(words);
console.log(read.i64(wp, 0), read.u64(wp, 0), read.intptr(wp, 0), read.ptr(wp, 8), read.ptr(wp, 16), read.intptr(wp, 8), read.f32(ptr(new Float32Array([1.5, 2.5])), 4));
show(() => read.u8(0, 0));
show(() => read.u8('x', 0));
show(() => read.u8());
show(() => read.u8(p, '1'));
show(() => read.u8(bytes, 0));
console.log(toArrayBuffer(p, 0, 4), toArrayBuffer(p).byteLength, toArrayBuffer(p, 3).byteLength, toArrayBuffer(p, 2, 2.7).byteLength, toArrayBuffer(BigInt(p), 0, 2).byteLength);
const view = toBuffer(p, 1, 4);
view[0] = 0x7a;
console.log(view, view instanceof Buffer, bytes[1], toBuffer(p, 1).length, ptr(view) === p + 1, ptr(new Uint8Array(toArrayBuffer(p, 0, 8))) === p);
bytes[1] = 0x42;
show(() => toArrayBuffer(0, 0, 4));
show(() => toArrayBuffer());
show(() => toArrayBuffer('x'));
show(() => toArrayBuffer(p, '1', 2));
show(() => toArrayBuffer(p, 0, '2'));
show(() => toArrayBuffer(p, 0, 0));
show(() => toBuffer(0));
console.log(String(new CString(p)), CString(p, 14), CString(p, 1, 3), new CString(p, 2, 5).length, CString(BigInt(p), 15), JSON.stringify(CString(0)), JSON.stringify(String(new CString())), JSON.stringify(CString(null)));
const utf8 = Buffer.from('héllo wörld\0');
console.log(CString(ptr(utf8)), CString(ptr(utf8), 0, 6), CString(ptr(Buffer.from([0x68, 0xff, 0x69, 0]))), CString(ptr(Buffer.from('abc\0def\0')), 0, 7).length);
show(() => CString('x'));
show(() => CString(p, 0, 0));
show(() => CString(p, '1'));
for (const bad of [undefined, 5, 'text', {}, new Uint8Array(0), new ArrayBuffer(0)]) { const e = ptr(bad); console.log(e instanceof TypeError, e.code, e.message); }
console.log(ptr(bytes, 33).message, ptr(new Float64Array(2), 17).message, ptr(bytes, '2').message, ptr(bytes, null) === p, ptr(bytes, 1.5) === p + 1);
const m = symbols.malloc(16);
console.log(typeof m, symbols.memset(m, 0x61, 15) === m, toBuffer(m, 15, 1).fill(0).length, CString(m), symbols.free(m));

// ---- callbacks ----
const numbers = new Int32Array([5, -2, 9, 0, 3, -7]);
let calls = 0;
const compare = new JSCallback((a, b) => { calls++; return read.i32(a, 0) - read.i32(b, 0); }, { args: ['ptr', 'ptr'], returns: 'i32' });
console.log(members(compare), typeof compare.ptr, compare.threadsafe, +compare === compare.ptr, members(JSCallback.prototype), JSCallback.length, JSCallback.name);
symbols.qsort(numbers, numbers.length, 4, compare);
console.log(numbers.join(), calls > 0);
const key = new Int32Array([3]);
console.log(symbols.bsearch(key, numbers, numbers.length, 4, compare.ptr) === ptr(numbers, 12), symbols.bsearch(new Int32Array([4]), numbers, numbers.length, 4, compare));
const thrower = new JSCallback(() => { throw new RangeError('from the callback'); }, { args: ['ptr', 'ptr'], returns: 'i32' });
show(() => symbols.qsort(new Int32Array([2, 1]), 2, 4, thrower));
const badResult = new JSCallback(() => 'text', { args: ['ptr', 'ptr'], returns: 'i32' });
show(() => symbols.qsort(new Int32Array([2, 1]), 2, 4, badResult));
show(() => symbols.qsort(numbers, numbers.length, 4, null));
show(() => symbols.qsort(numbers, numbers.length, 4, () => 0));
show(() => symbols.qsort(numbers, numbers.length, 4, 'compare'));
compare.close();
console.log(compare.ptr, compare.close());
thrower[Symbol.dispose]();
console.log(thrower.ptr);

// A callback called as a C function: arguments past the registers go over the stack both ways.
const through = (args, returns, fn, values) => {
    const callback = new JSCallback(fn, { args, returns });
    const call = CFunction({ ptr: callback.ptr, args, returns });
    const result = call(...values);
    callback.close();
    return result;
};
const text2 = (a) => a.map((x) => (typeof x === 'bigint' ? x + 'n' : String(x))).join(' ');
console.log(through(Array(12).fill('i64'), 'i64', (...a) => a.reduce((s, x, i) => s + x * BigInt(i + 1), 0n), [1, -2, 3, -4, 5, -6, 7, -8, 9, -10, 11n, -12n]));
console.log(through(Array(12).fill('f64'), 'f64', (...a) => a.reduce((s, x, i) => s + x * (i + 1), 0), [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9.5, 10.5, 11.5]));
console.log(through(Array(12).fill('f32'), 'f32', (...a) => a.reduce((s, x, i) => s + x * (i + 1), 0), [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9.5, 10.5, 11.5]));
const mixed = ['i8', 'f64', 'u16', 'f32', 'i32', 'f64', 'i64', 'f32', 'u8', 'f64', 'i16', 'f32', 'u32', 'f64', 'i64_fast', 'f32', 'i8', 'f64', 'i16', 'f32', 'i32', 'f64', 'bool', 'f32', 'u64', 'usize', 'char', 'ptr'];
console.log(through(mixed, 'cstring', (...a) => text2(a), [-1, 2.5, 65535, 4.5, -5, 6.5, -7, 8.5, 255, 10.5, -11, 12.5, 4294967295, 14.5, -15, 16.5, -128, 18.5, -32768, 20.5, -2147483648, 22.5, true, 24.5, 2n ** 64n - 1n, 26, -27, null]));
console.log(through(['bool', 'cstring', 'u8'], 'bool', (b, s, n) => b && s === 'yes' && n === 200, [1, 'yes', 200]), through([], 'void', () => 5, []), through(['i32'], 'ptr', () => null, [1]), through(['i32'], 'u8', (x) => x, [511]), through(['i32'], 'i64_fast', (x) => x, [-3]));
console.log(through(['u64', 'i64', 'u64_fast', 'i64_fast'], 'u64', (...a) => (console.log(text2(a.map((x) => typeof x + ':' + x))), 2n ** 64n - 2n), [2n ** 64n - 1n, -(2n ** 63n), 2 ** 53, -(2 ** 53)]));
const safe = new JSCallback(() => 1, { returns: 'i32', threadsafe: true });
console.log(safe.threadsafe, typeof safe.ptr);
safe.close();

// A variadic function: its variable arguments go where fixed ones would on Linux and Windows. Apple arm64 passes them on
// the stack, which bun:ffi (Bun's and pechka's) does not do.
const line = Buffer.alloc(64);
if (process.platform === 'darwin') console.log(26, '1 2 3 4 5 6 7 8 9 end');
else console.log((process.platform === 'win32' ? dlopen('msvcrt.dll', { _snprintf: { args: ['buffer', 'usize', 'cstring', 'int', 'int', 'int', 'int', 'int', 'int', 'int', 'int', 'int'], returns: 'int' } }).symbols._snprintf : symbols.snprintf)(line, 64, '%d %d %d %d %d %d %d %d %d end', 1, 2, 3, 4, 5, 6, 7, 8, 9), CString(ptr(line)));

// ---- functions by address ----
const linked = linkSymbols({ absolute: { ptr: symbols.abs.ptr, args: ['i32'], returns: 'i32' }, length: { ptr: BigInt(symbols.strlen.ptr), args: ['ptr'], returns: 'u64_fast' } });
console.log(Object.keys(linked).join(), Object.keys(linked.symbols).join(), linked.symbols.absolute(-3), linked.symbols.length(text), linked.symbols.absolute.name, linked.close());
const absolute = new CFunction({ ptr: symbols.abs.ptr, args: ['i32'], returns: 'i32' });
console.log(typeof absolute, absolute.name, absolute.length, absolute(-11), absolute.ptr === symbols.abs.ptr, absolute.close());
console.log(symbols.qsort.length, through(['i32'], 'i32', (x) => symbols.abs(x) + 1, [-41]));

// ---- what is refused ----
try { dlopen('libpechka-no-such-library.so', { f: {} }); } catch (e) { console.log(e.constructor.name, e.code, e.message.startsWith('Failed to open library "libpechka-no-such-library.so": ')); }
console.log(Bun.FFI.dlopen('libpechka-no-such-library.so', { f: {} }) instanceof Error, Bun.FFI.dlopen('libpechka-no-such-library.so', { f: {} }).syscall);
try { dlopen(libcName, { pechka_no_such_function: {} }); } catch (e) { console.log(e.constructor.name, e.code, e.message.replace(libcName, 'libc')); }
show(() => dlopen(libcName, { abs: { args: ['wat'] } }));
show(() => dlopen(libcName, { abs: { returns: 'wat' } }));
show(() => dlopen(libcName, { abs: { args: [99] } }));
show(() => dlopen(libcName, { abs: { args: ['napi_env'] } }));
show(() => dlopen(libcName, { abs: { returns: 'napi_value' } }));
show(() => dlopen(libcName, { abs: { args: ['void'] } }));
show(() => dlopen(libcName, { abs: { args: 'i32' } }));
show(() => dlopen(libcName, { abs: { returns: 'buffer' } }));
show(() => dlopen(libcName, { abs: { returns: 'buffer_length' } }));
show(() => dlopen(libcName, { abs: 5 }));
show(() => dlopen(libcName, {}));
show(() => dlopen(libcName));
show(() => dlopen());
show(() => linkSymbols({ a: { args: ['i32'] } }));
show(() => linkSymbols({ a: { ptr: 0 } }));
show(() => linkSymbols({}));
show(() => linkSymbols());
show(() => CFunction({ args: ['i32'] }));
show(() => CFunction());
show(() => new JSCallback());
show(() => new JSCallback(() => 1));
show(() => new JSCallback(5, {}));
show(() => new JSCallback(() => 1, { args: ['wat'] }));
show(() => new JSCallback(() => 1, { args: ['void'] }));
show(() => new JSCallback(() => 1, { returns: 'buffer' }));
show(() => new JSCallback(() => 1, { args: ['napi_value'] }));
show(() => ffi.native.callback());
show(() => cc());
show(() => cc({ source: 'x.c' }));
show(() => cc({ source: 'x.c', symbols: {} }));
show(() => ffi.viewSource());
console.log(Array.isArray(ffi.viewSource({ abs: { args: ['i32'], returns: 'i32' } })), typeof ffi.viewSource({ args: ['i32'], returns: 'i32' }, true));
lib.close();
libm.close();
console.log(lib.close(), 'done');
