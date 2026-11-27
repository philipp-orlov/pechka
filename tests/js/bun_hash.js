// Bun.CryptoHasher (copy, HMAC, a TypedArray target), the fixed hashers, Bun.sha, and Bun.hash.crc32 and adler32:
// the same values as node:crypto and zlib, and the published ones (adler32 of "Wikipedia" is 0x11E60398).
const h = new Bun.CryptoHasher('sha256');
h.update('hello ');
const c = h.copy();
h.update('world');
console.log(h.digest('hex'), c.update('there').digest('base64'));
console.log(Bun.CryptoHasher.hash('sha1', 'abc', 'hex'), new Bun.CryptoHasher('sha512', 'key').update('msg').digest('hex').slice(0, 16));
console.log(Bun.SHA256.hash('abc', 'hex'), Bun.MD5.hash('abc', 'hex'), Bun.sha('abc', 'hex'));
const out = new Uint8Array(32);
console.log(Bun.SHA256.hash('abc', out) === out, out[0], Bun.SHA256.byteLength, new Bun.SHA512().byteLength);
console.log(Bun.hash.crc32('hello'), Bun.hash.adler32('Wikipedia'), Bun.hash.crc32(new Uint8Array(0)));
console.log(Bun.CryptoHasher.hash('sha3-256', '', 'hex'), Bun.CryptoHasher.hash('blake2b512', 'abc', 'hex').slice(0, 16));
