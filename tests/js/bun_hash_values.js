// Bun.hash and each member: types, strings as UTF-8, buffers and views, and seeds as Bun 1.3.0 reads them (BigInts,
// numbers within 2^51, everything else 0; xxHash3 keeps 32 bits). bun_hash_values.out is what Bun 1.3.0 prints.
for (const n of ["wyhash","xxHash32","xxHash64","xxHash3","murmur32v3","murmur32v2","murmur64v2","cityHash32","cityHash64","rapidhash","crc32","adler32"]) {
  const f = Bun.hash[n]; let r = [typeof f("héllo"), String(f("héllo")), String(f("x", 5n)), String(f("x", -1)), String(f("x", 2**40)), String(f(new Uint16Array([1,2]).buffer)), String(f(new DataView(new ArrayBuffer(3))))];
  console.log(n, r.join(" | "));
}
console.log(typeof Bun.hash("a"), String(Bun.hash("a", 7)), String(Bun.hash(new Blob(["abc"]))), String(Bun.hash("")));
for (const n of ["wyhash","xxHash32","xxHash3","cityHash64","rapidhash","murmur32v2"]) {
  const f = Bun.hash[n];
  console.log(n, [1.9, -1.9, 2**53+2, 2**53-1, -(2**53-1), 2**64, Infinity, NaN, "7", 2n**40n, -5n, 2n**64n+9n, null, true].map((s) => String(f("seed test", s))).join(" "));
}
