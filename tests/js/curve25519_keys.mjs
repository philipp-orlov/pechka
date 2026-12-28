// Ed25519 (RFC 8032, 7.1) and X25519 (RFC 7748, 5.2), and what is refused.
import crypto from 'node:crypto';

const hex = (s) => Buffer.from(s, 'hex');
const url = (s) => hex(s).toString('base64url');
const edPrivate = (seed) => crypto.createPrivateKey({ key: Buffer.concat([hex('302e020100300506032b657004220420'), hex(seed)]), format: 'der', type: 'pkcs8' });
const edPublic = (raw) => crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: url(raw) }, format: 'jwk' });
const xPrivate = (raw) => crypto.createPrivateKey({ key: Buffer.concat([hex('302e020100300506032b656e04220420'), hex(raw)]), format: 'der', type: 'pkcs8' });
const xPublic = (raw) => crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: url(raw) }, format: 'jwk' });
const rawOf = (key) => Buffer.from(key.export({ format: 'jwk' }).x, 'base64url').toString('hex');

for (const [seed, pub, message, signature] of [
  ['9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a', '',
    'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b'],
  ['4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb', '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c', '72',
    '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00'],
  ['c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7', 'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025', 'af82',
    '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a'],
]) {
  const key = edPrivate(seed);
  const signed = crypto.sign(null, hex(message), key);
  console.log(rawOf(key) === pub, signed.toString('hex') === signature, crypto.verify(null, hex(message), edPublic(pub), signed));
}

const alice = xPrivate('77076d0a7318a57d3c16c17251b26645' + 'df4c2f87ebc0992ab177fba51db92c2a');
const bob = xPrivate('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb');
console.log(rawOf(alice), rawOf(bob));
console.log(crypto.diffieHellman({ privateKey: alice, publicKey: crypto.createPublicKey(bob) }).toString('hex'));
console.log(crypto.diffieHellman({ privateKey: bob, publicKey: crypto.createPublicKey(alice) }).toString('hex'));
// RFC 7748, 5.2: the high bit of the second point does not count.
for (const [k, u] of [['a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4', 'e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c'],
  ['4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d', 'e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493']])
  console.log(crypto.diffieHellman({ privateKey: xPrivate(k), publicKey: xPublic(u) }).toString('hex'));
// One thousand times: the number and the point of a turn come from the one before.
let k = '09' + '00'.repeat(31), u = k;
for (let i = 0; i < 1000; i++) [k, u] = [crypto.diffieHellman({ privateKey: xPrivate(k), publicKey: xPublic(u) }).toString('hex'), k];
console.log(k);
// A public key of small order gives nothing.
for (const raw of ['00'.repeat(32), '01' + '00'.repeat(31), 'ec' + 'ff'.repeat(30) + '7f'])
  try { console.log(crypto.diffieHellman({ privateKey: alice, publicKey: xPublic(raw) }).length); } catch { console.log('refused'); }

// Any bit that is not the right one.
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const text = Buffer.from('what is signed'), good = crypto.sign(null, text, privateKey);
let accepted = 0;
for (let i = 0; i < 512; i++) { good[i >> 3] ^= 1 << (i & 7); accepted += crypto.verify(null, text, publicKey, good); good[i >> 3] ^= 1 << (i & 7); }
console.log(accepted, crypto.verify(null, text, publicKey, good), crypto.verify(null, text, privateKey, good), crypto.verify(null, Buffer.from('what is not'), publicKey, good),
  crypto.verify(null, text, publicKey, good.subarray(1)), crypto.verify(null, text, publicKey, Buffer.alloc(0)));
// S and the order of the base are no S: one signature has one form.
const order = [0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14, ...Array(15).fill(0), 0x10];
const other = Buffer.from(good);
for (let i = 0, over = 0; i < 32; i++) { over += other[32 + i] + order[i]; other[32 + i] = over & 255; over >>= 8; }
console.log(crypto.verify(null, text, publicKey, other));
// A public key that is no point.
console.log(crypto.verify(null, text, edPublic('02' + '00'.repeat(31)), good));

// The pairs of both, over their texts, and with Web Crypto.
for (const type of ['ed25519', 'x25519']) {
  const pair = crypto.generateKeyPairSync(type, { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const own = crypto.createPrivateKey(pair.privateKey);
  console.log(own.asymmetricKeyType, crypto.createPublicKey(own).export({ type: 'spki', format: 'pem' }) === pair.publicKey, own.export({ type: 'pkcs8', format: 'pem' }) === pair.privateKey);
}
const web = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
const made = await crypto.subtle.sign('Ed25519', web.privateKey, text);
console.log(made.byteLength, await crypto.subtle.verify('Ed25519', web.publicKey, made, text), await crypto.subtle.verify('Ed25519', web.publicKey, made, Buffer.from('no')));
const [one, two] = [await crypto.subtle.generateKey('X25519', true, ['deriveBits']), await crypto.subtle.generateKey('X25519', true, ['deriveBits'])];
const bits = await Promise.all([[one, two], [two, one]].map(([a, b]) => crypto.subtle.deriveBits({ name: 'X25519', public: b.publicKey }, a.privateKey, 256)));
console.log(Buffer.from(bits[0]).equals(Buffer.from(bits[1])));
