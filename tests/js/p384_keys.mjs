// The curve P-384: a signature of RFC 6979 (A.2.6), pairs, shared secrets, and what is refused.
import crypto from 'node:crypto';

const hex = (s) => Buffer.from(s, 'hex');
const url = (s) => hex(s).toString('base64url');
const d = '6B9D3DAD2E1B8C1C05B19875B6659F4DE23C3B667BF297BA9AA47740787137D896D5724E4C70A825F872C9EA60D2EDF5';
const x = 'EC3A4E415B4E19A4568618029F427FA5DA9A8BC4AE92E02E06AAE5286B300C64DEF8F0EA9055866064A254515480BC13';
const y = '8015D9B72D7D57244EA8EF9AC0C621896708A59367F9DFB9F54CA84B3F1C9DB1288B231C3AE0D4FE7344FD2533264720';
const jwk = { kty: 'EC', crv: 'P-384', x: url(x), y: url(y) };
const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' }), privateKey = crypto.createPrivateKey({ key: { ...jwk, d: url(d) }, format: 'jwk' });
const known = hex('21B13D1E013C7FA1392D03C5F99AF8B30C570C6F98D4EA8E354B63A21D3DAA33BDE1E888E63355D92FA2B3C36D8FB2CD' +
  'F3AA443FB107745BF4BD77CB3891674632068A10CA67E3D45DB2266FA7D1FEEBEFDC63ECCD1AC42EC0CB8668A4FA0AB0');
const text = Buffer.from('sample'), raw = (key) => ({ key, dsaEncoding: 'ieee-p1363' });
console.log(crypto.verify('sha256', text, raw(publicKey), known), crypto.verify('sha384', text, raw(publicKey), known), crypto.verify('sha256', Buffer.from('test'), raw(publicKey), known));

// Digests that are shorter and longer than the order.
for (const hash of ['sha1', 'sha256', 'sha384', 'sha512']) {
  const der = crypto.sign(hash, text, privateKey), plain = crypto.sign(hash, text, raw(privateKey));
  console.log(hash, der[0], plain.length, crypto.verify(hash, text, publicKey, der), crypto.verify(hash, text, raw(publicKey), plain), crypto.verify(hash, text, privateKey, der));
}
// The point of a number is the one that OpenSSL's text has.
const ecdh = crypto.createECDH('secp384r1');
ecdh.setPrivateKey(d, 'hex');
console.log(ecdh.getPublicKey('hex') === ('04' + x + y).toLowerCase());
for (const n of ['1', '2', 'f', '10', '11', 'ffffffff']) {
  ecdh.setPrivateKey(n.padStart(96, '0'), 'hex');
  console.log(ecdh.getPublicKey('hex', 'compressed'));
}
// Numbers that are none.
const order = 'ffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973';
for (const n of ['00', order, 'ff'.repeat(48)])
  try { ecdh.setPrivateKey(n.padStart(96, '0'), 'hex'); console.log('taken'); } catch { console.log('refused'); }
for (const [r, s] of [['0', '1'], ['1', '0'], [order, '1'], ['1', order]])
  console.log(crypto.verify('sha256', text, raw(publicKey), hex(r.padStart(96, '0') + s.padStart(96, '0'))));

// Any bit that is not the right one, and DER that is not the shortest.
let accepted = 0;
for (let i = 0; i < 768; i += 7) { known[i >> 3] ^= 1 << (i & 7); accepted += crypto.verify('sha256', text, raw(publicKey), known); known[i >> 3] ^= 1 << (i & 7); }
const der = crypto.sign('sha256', text, privateKey);
const longer = Buffer.concat([Buffer.from([0x30, der[1] + 1, 2, der[3] + 1, 0]), der.subarray(4)]);
console.log(accepted, crypto.verify('sha256', text, publicKey, longer), crypto.verify('sha256', text, publicKey, der.subarray(0, -1)), crypto.verify('sha256', text, publicKey, Buffer.concat([der, der])), crypto.verify('sha256', text, publicKey, Buffer.alloc(0)));

const one = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' }), two = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' });
const secrets = [[one, two], [two, one]].map(([a, b]) => crypto.diffieHellman({ privateKey: a.privateKey, publicKey: b.publicKey }));
console.log(secrets[0].length, secrets[0].equals(secrets[1]));
const again = crypto.createPrivateKey(one.privateKey.export({ type: 'sec1', format: 'pem' }));
console.log(again.equals(one.privateKey), crypto.verify('sha384', text, one.publicKey, crypto.sign('sha384', text, again)), crypto.verify('sha384', text, two.publicKey, crypto.sign('sha384', text, again)));
const web = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, true, ['sign', 'verify']);
const made = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-384' }, web.privateKey, text);
console.log(made.byteLength, await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-384' }, web.publicKey, made, text));
