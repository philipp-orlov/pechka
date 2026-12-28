// Keys, points and signatures that must be refused: a forged signature that passes is worse than a slow one.
import crypto from 'node:crypto';

const hex = (s) => Buffer.from(s, 'hex');
const url = (b) => Buffer.from(b).toString('base64url');
const tag = (t, ...parts) => { const b = Buffer.concat(parts); return Buffer.concat([Buffer.from([t, b.length]), b]); };
const run = (f) => { try { const r = f(); return Buffer.isBuffer(r) ? r.length : typeof r === 'object' ? r.type : r; } catch { return 'refused'; } };
const text = Buffer.from('message');

// Ed25519: keys of small order (canonical or not) with s = 0, which would sign any text; an R of small order.
const edKey = (raw) => crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: url(raw) }, format: 'jwk' });
const small = ['01' + '00'.repeat(31), '01' + '00'.repeat(30) + '80', '00'.repeat(32), '00'.repeat(31) + '80', 'ec' + 'ff'.repeat(30) + '7f', 'ec' + 'ff'.repeat(31),
  'ed' + 'ff'.repeat(30) + '7f', 'ed' + 'ff'.repeat(31), 'ee' + 'ff'.repeat(30) + '7f', 'ee' + 'ff'.repeat(31),
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05', '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a', 'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa'];
let passed = 0;
for (const key of small) for (const r of small) for (let i = 0; i < 8; i++) passed += run(() => crypto.verify(null, Buffer.from('text ' + i), edKey(hex(key)), hex(r + '00'.repeat(32)))) === true;
console.log('ed25519, small order:', passed);
const base = '5866666666666666666666666666666666666666666666666666666666666666';
const order = 'edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010';
const pair = crypto.generateKeyPairSync('ed25519');
for (const s of ['00'.repeat(32), '01' + '00'.repeat(31), order, 'ff'.repeat(32)]) console.log('ed25519, s', s.slice(0, 4), crypto.verify(null, text, pair.publicKey, hex(base + s)));

// X25519: what comes to zero, also with the high bit, which does not count, or a number that is not reduced.
const own = crypto.generateKeyPairSync('x25519').privateKey;
for (const p of ['00', '01', 'ec' + 'ff'.repeat(30) + '7f', 'ed' + 'ff'.repeat(30) + '7f', 'ee' + 'ff'.repeat(30) + '7f', 'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800', '5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157'])
  for (const high of [0, 128]) { const raw = Buffer.alloc(32); hex(p).copy(raw); raw[31] |= high; console.log('x25519', p.slice(0, 4), high, run(() => crypto.diffieHellman({ privateKey: own, publicKey: crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: url(raw) }, format: 'jwk' }) }))); }

for (const [name, size, oid, n, p] of [
  ['P-256', 32, '06082a8648ce3d030107', 'ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551', 'ffffffff00000001000000000000000000000000ffffffffffffffffffffffff'],
  ['P-384', 48, '06052b81040022', 'ff'.repeat(24) + 'c7634d81f4372ddf581a0db248b0a77aecec196accc52973', 'ff'.repeat(31) + 'feffffffff0000000000000000ffffffff'],
  ['P-521', 66, '06052b81040023', '01' + 'ff'.repeat(32) + 'fa51868783bf2f966b7fcc0148f709a5d03bb5c9b8899c47aebb6fb71e91386409', '01' + 'ff'.repeat(65)],
]) {
  const say = (what, f) => console.log(name, what, run(f)), id = tag(0x30, hex('06072a8648ce3d0201'), hex(oid));
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: name });
  const jwk = privateKey.export({ format: 'jwk' }), x = Buffer.from(jwk.x, 'base64url'), y = Buffer.from(jwk.y, 'base64url'), curve = { 'P-256': 'prime256v1', 'P-384': 'secp384r1', 'P-521': 'secp521r1' }[name];
  const zero = Buffer.alloc(size), odd = Buffer.from(y), point = (t, ...b) => Buffer.concat([hex(t), ...b]);
  odd[size - 1] ^= 1;
  // Public points.
  const spki = (b) => { const bits = Buffer.concat([hex('00'), b]), body = Buffer.concat([id, Buffer.from(bits.length < 128 ? [3, bits.length] : [3, 129, bits.length]), bits]); return crypto.createPublicKey({ key: Buffer.concat([Buffer.from(body.length < 128 ? [0x30, body.length] : [0x30, 129, body.length]), body]), format: 'der', type: 'spki' }); };
  const ecdh = crypto.createECDH(curve);
  ecdh.generateKeys();
  for (const [what, b] of Object.entries({ good: point('04', x, y), compressed: point(y[size - 1] & 1 ? '03' : '02', x), infinity: hex('00'), hybrid: point(y[size - 1] & 1 ? '07' : '06', x, y), 'off the curve': point('04', x, odd), zeros: point('04', zero, zero), 'x = p': point('04', hex(p), y), 'y = p': point('04', x, hex(p)), short: point('04', x, y.subarray(1)) })) {
    say(what, () => spki(b));
    say(what + ', ECDH', () => ecdh.computeSecret(b));
    if (b[0] === 4 && what !== 'short') say(what + ', JWK', () => crypto.createPublicKey({ key: { kty: 'EC', crv: name, x: url(b.subarray(1, 1 + size)), y: url(b.subarray(1 + size)) }, format: 'jwk' }));
    console.log(name, what + ', raw', await crypto.subtle.importKey('raw', b, { name: 'ECDH', namedCurve: name }, true, []).then((k) => k.type, (e) => e.name));
  }
  // Private numbers.
  for (const [what, d] of Object.entries({ good: Buffer.from(jwk.d, 'base64url'), zero, order: hex(n), most: Buffer.alloc(size, 255) })) {
    const der = tag(0x30, hex('020100'), id, tag(4, tag(0x30, hex('020101'), tag(4, d))));
    say('private ' + what, () => crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }));
    say('private ' + what + ', JWK', () => crypto.createPrivateKey({ key: { ...jwk, d: url(d) }, format: 'jwk' }));
    say('private ' + what + ', ECDH', () => { const e = crypto.createECDH(curve); e.setPrivateKey(d); return 'taken'; });
    console.log(name, 'private ' + what + ', pkcs8', await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: name }, true, ['sign']).then((k) => k.type, (e) => e.name));
  }
  // Signatures: r and s from 1 to the order less 1, and in DER the one shortest form.
  const raw = crypto.sign('sha384', text, { key: privateKey, dsaEncoding: 'ieee-p1363' }), r = raw.subarray(0, size), s = raw.subarray(size), one = Buffer.alloc(size, 0);
  one[size - 1] = 1;
  for (const [what, a, b] of [['good', r, s], ['r 0', zero, s], ['s 0', r, zero], ['0 0', zero, zero], ['r n', hex(n), s], ['s n', r, hex(n)], ['n n', hex(n), hex(n)], ['1 1', one, one], ['s r', s, r]])
    say(what, () => crypto.verify('sha384', text, { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.concat([a, b])));
  say('p1363, short', () => crypto.verify('sha384', text, { key: publicKey, dsaEncoding: 'ieee-p1363' }, raw.subarray(1)));
  const least = (b) => { let i = 0; while (i < b.length - 1 && !b[i]) i++; b = b.subarray(i); return b[0] & 128 ? Buffer.concat([hex('00'), b]) : b; }, body = [tag(2, least(r)), tag(2, least(s))];
  const wrap = (...parts) => { const b = Buffer.concat(parts); return Buffer.concat([Buffer.from(b.length < 128 ? [0x30, b.length] : [0x30, 129, b.length]), b]); }, good = wrap(...body);
  for (const [what, b] of Object.entries({ good, 'zero before r': wrap(tag(2, hex('00'), least(r)), body[1]), 'zero before s': wrap(body[0], tag(2, hex('00'), least(s))), 'more after it': Buffer.concat([good, hex('00')]), 'more in it': wrap(...body, hex('0500')), cut: good.subarray(0, -1), 'no r': wrap(body[1]), empty: hex(''), 'zero, zero': hex('3006020100020100'), 'negative': hex('30060201ff0201ff'), 'length of no size': Buffer.concat([hex('3080'), ...body, hex('0000')]) }))
    say('DER, ' + what, () => crypto.verify('sha384', text, publicKey, b));
}
