import { dlopen, FFIType, suffix } from "bun:ffi";

const libc = process.platform === "darwin" ? "libSystem.B" : "libc";
const { symbols } = dlopen(`${libc}.${suffix}`, {
  abs: { args: [FFIType.i32], returns: FFIType.i32 },
  strlen: { args: [FFIType.cstring], returns: FFIType.u64_fast },
});

console.log(symbols.abs(-18));
console.log(symbols.strlen(Buffer.from("izrazets\0")));
