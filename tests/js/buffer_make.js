// Buffer.alloc, allocUnsafe, from and concat: each buffer has its bytes to itself, as in Bun (the expected output is Bun's).
const a = Buffer.allocUnsafe(32), b = Buffer.allocUnsafe(32), c = Buffer.from('hello'), d = Buffer.from('world'), e = Buffer.alloc(8), f = Buffer.from([1, 2, 3]), g = Buffer.from(new Uint8Array([1, 2])), h = Buffer.concat([c, d]);
console.log(a.buffer.byteLength, a.byteOffset, b.byteOffset, a.buffer === b.buffer, c.buffer.byteLength, c.byteOffset, d.byteOffset, c.buffer === d.buffer, e.buffer.byteLength, f.buffer.byteLength, f.byteOffset, g.buffer.byteLength, h.buffer.byteLength, h.byteOffset);
console.log(Buffer.poolSize, Buffer.from('x'.repeat(5000)).buffer.byteLength, Buffer.from('aGk=', 'base64').buffer.byteLength, Buffer.from('6869', 'hex').buffer.byteLength, Buffer.allocUnsafe(0).buffer.byteLength, Buffer.from('').buffer.byteLength, Buffer.allocUnsafeSlow(5).buffer.byteLength);
console.log(Object.getPrototypeOf(a) === Buffer.prototype, a instanceof Uint8Array, a.constructor === Buffer, Buffer.from('\u00e9\u4e2d\ud83d\ude00x').toString('hex'), Buffer.from('\ud83d').toString('hex'), Buffer.from('abc', 'latin1').buffer.byteLength, Buffer.from('abc', 'utf16le').length, Buffer.from('abc', 'UTF8').length);
for (const bad of [() => Buffer.alloc(-1), () => Buffer.allocUnsafe('5'), () => Buffer.alloc(NaN), () => Buffer.from('ab', 'nope'), () => Buffer.from(5), () => Buffer.from(null)]) {
    try { bad(); console.log('no error'); } catch (err) { console.log(err.code, err.name); }
}
console.log(Buffer.alloc(1.5).length, Buffer.allocUnsafe(2.9).length, Buffer.alloc(4, 'ab').toString(), Buffer.alloc(3, 7)[2], Buffer.alloc(4, 'YQ==', 'base64').toString(), Buffer.alloc(2, 0)[1], Buffer.alloc(3, '')[0]);
// Every encoding makes a Buffer of its own size.
for (const [s, enc] of [['h\u00e9llo \u4e16', 'utf8'], ['h\u00e9llo \u4e16', 'latin1'], ['h\u00e9llo \u4e16', 'binary'], ['h\u00e9llo \u4e16', 'ascii'], ['h\u00e9llo \u4e16', 'utf16le'], ['h\u00e9llo', 'ucs2'], ['aGVsbG8gd29ybGQ=', 'base64'], ['aGVsbG8gd29ybGQ', 'base64'],
    [' aGVs bG8\ngd29y*bGQ= ', 'base64'], ['aGVsbG8-d29ybGQ_', 'base64url'], ['68656c6c6f', 'hex'], ['68656c6c6', 'hex'], ['6865zz6c', 'hex'], ['', 'hex'], ['', 'base64'], ['', 'latin1'], ['x'.repeat(3000), 'latin1'], ['QUJD'.repeat(700), 'base64'], ['ab'.repeat(2000), 'hex'], ['abc', 'LATIN1'], ['abc', 'Base64'], ['abc', 'UTF-16LE']]) {
    const buf = Buffer.from(s, enc);
    console.log(enc, buf.length, buf.buffer.byteLength, buf.byteOffset, buf instanceof Buffer, buf.toString('hex').slice(0, 40));
}
// Bytes, arrays and array-likes.
const u16 = new Uint16Array([1, 258, 65535]);
const weird = [1, 2, 3]; weird.valueOf = () => 'xyz';
console.log(Buffer.from(new Uint8Array([9, 8, 7])).toString('hex'), Buffer.from(Buffer.from('ab')).toString(), Buffer.from(u16).toString('hex'), Buffer.from(u16.buffer).toString('hex'), Buffer.from(u16.buffer, 2, 2).toString('hex'),
    Buffer.from([257, -1, 3.7, '5', 'x']).toString('hex'), Buffer.from({ length: 2, 0: 65, 1: 66 }).toString(), Buffer.from({ type: 'Buffer', data: [104, 105] }).toString(), Buffer.from(new String('wrapped')).toString(), Buffer.from(weird).toString(),
    Buffer.from([]).length, Buffer.of(1, 2, 300).toString('hex'));
const src = new Uint8Array([1, 2, 3]); const copy = Buffer.from(src); src[0] = 99;
console.log(copy[0], copy.buffer !== src.buffer, Buffer.concat([Buffer.from('ab'), new Uint8Array([99]), Buffer.from('d')]).toString(), Buffer.concat([Buffer.from('abc'), Buffer.from('def')], 4).toString(), Buffer.concat([Buffer.from('a')], 3).toString('hex'), Buffer.concat([]).length);
try { Buffer.concat([Buffer.from('a'), 'b']); } catch (err) { console.log(err.code); }
// Many buffers kept: none reads another's bytes.
const kept = []; for (let i = 0; i < 2000; i++) { const k = i & 1 ? Buffer.allocUnsafe(1 + (i & 63)) : Buffer.from('n' + i); if (i & 1) k.fill(i & 255); kept.push(k); }
let ok = 0; for (let i = 0; i < 2000; i++) ok += i & 1 ? (kept[i][0] === (i & 255) && kept[i][kept[i].length - 1] === (i & 255)) : kept[i].toString() === 'n' + i;
console.log(ok);
// A size with a fraction is rounded down, also with a fill; the places of a fill are whole numbers in the buffer.
console.log(Buffer.alloc(3.7, 65), Buffer.alloc(4.5, 'ab'), Buffer.alloc(0.5, 1));
for (const places of [[1, 3], [undefined, 2], ['hex'], [1.5], [0, 2.5], ['1'], [NaN], [-1], [0, 5], [null]])
    try { console.log(Buffer.alloc(4).fill(places[0] === 'hex' ? 'ff' : 7, ...places)); } catch (err) { console.log(err.name, err.code, err.message); }
