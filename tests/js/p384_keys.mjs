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

// NIST's vectors: SigVer (CAVP), of each digest one that is right, also with a bit of the text changed, and one of ECC CDH.
for (const [hash, message, qx, qy, signature] of [
  ['sha1', '3f0783a58e66f3d2c0ccfb5fac3f09db6f8609d0592bc77fdffed9cf0e137d26a867057665f3ad81beebbbdb723d5a47c580828f10f7347ab8a9c24d195f736dfae6eae37d88fe3b4735e7c669a80ac1913e5c24c8c1d5cdb15f994f3ec2f1c774752e14f596b38c2fbf037616d608244d3da7d4badf351330f947e04cc350e7',
    '0874a2e0b8ff448f0e54321e27f4f1e64d064cdeb7d26f458c32e930120f4e57dc85c2693f977eed4a8ecc8db981b4d9', '1f69446df4f4c6f5de19003f45f891d0ebcd2fffdb5c81c040e8d6994c43c7feedb98a4a31edfb35e89a30013c3b9267',
    '8d9d3e3d0b2b2871ea2f03f27ba8699f214be8d875c0d770b0fff1c4ce341f0c834ac11f9ec12bfdb8320b1724c8c220' +
    '62150dfba8e65c0c7be7ef81c87241d2c37a83c27eb31ccc2b3c3957670a744c81be6d741340b5189cc0c547df81b0d2'],
  ['sha224', '5ad75a561dfbf320a9c0ea8d51caa9268aa855020f16c2f99dd46e42142a5a3b930f5f7a7f76ac9aca5bf659bddf096c94ab3b2a43dad7f97e12803bba79a396a1782e3b72891ecb18d3e37caed5481d3f8ee32af62a3d3ac8a50ccf855b398fcc7930d1ec201494f5357254aa4de5f27de6261ed0c45e255c420ebc3c7cd4f5',
    'b4ab83a4ded7d76aa15eaecb1bafe59427d3cfc38564af9123cb707da2405184acd40a6c093ba29e321ba0f67c1e0c6a', '26e2902499495f8550e798617a44ac9990c4c1cc3527dc0dd003a15aee3cbd3955151f7863de1692a94aafd3730e7665',
    '61e48d5a100049578e820768ea57f30f27ffd1a1f839fabc55e8f4816c9b95d042619cd3bcc7180fd99834e344f53e7f' +
    '977b81d43216f31d8bedc3ffe873047817de3441df8b80a321aa0a80931f25a15c6628f43cf8e48d5c6aeca7626b0a18'],
  ['sha256', '862cf14c65ff85f4fdd8a39302056355c89c6ea1789c056262b077dab33abbfda0070fce188c6330de84dfc512744e9fa0f7b03ce0c14858db1952750d7bbe6bd9c8726c0eae61e6cf2877c655b1f0e0ce825430a9796e7420e5c174eab7a50459e291510bc515141738900d390217c5a522e4bde547e57287d8139dc916504e',
    '86ac12dd0a7fe5b81fdae86b12435d316ef9392a3f50b307ab65d9c6079dd0d2d819dc09e22861459c2ed99fbab66fae', 'ac8444077aaed6d6ccacbe67a4caacee0b5a094a3575ca12ea4b4774c030fe1c870c9249023f5dc4d9ad6e333668cc38',
    '798065f1d1cbd3a1897794f4a025ed47565df773843f4fa74c85fe4d30e3a394783ec5723b530fc5f57906f946ce15e8' +
    'b57166044c57c7d9582066805b5885abc06e0bfc02433850c2b74973205ca357a2da94a65172086f5a1580baa697400b'],
  ['sha384', '9dd789ea25c04745d57a381f22de01fb0abd3c72dbdefd44e43213c189583eef85ba662044da3de2dd8670e6325154480155bbeebb702c75781ac32e13941860cb576fe37a05b757da5b5b418f6dd7c30b042e40f4395a342ae4dce05634c33625e2bc524345481f7e253d9551266823771b251705b4a85166022a37ac28f1bd',
    'cb908b1fd516a57b8ee1e14383579b33cb154fece20c5035e2b3765195d1951d75bd78fb23e00fef37d7d064fd9af144', 'cd99c46b5857401ddcff2cf7cf822121faf1cbad9a011bed8c551f6f59b2c360f79bfbe32adbcaa09583bdfdf7c374bb',
    '33f64fb65cd6a8918523f23aea0bbcf56bba1daca7aff817c8791dc92428d605ac629de2e847d43cee55ba9e4a0e83ba' +
    '4428bb478a43ac73ecd6de51ddf7c28ff3c2441625a081714337dd44fea8011bae71959a10947b6ea33f77e128d3c6ae'],
  ['sha512', 'd497dfe02aa5e4fa13178dc1ebda8807f9ef1656c1abc448619f2e22a809d05551526a0e9706febd9e0f7ec9b791bdabc5989cb1957377110cc53006bece1a025c5bc7e9e64eb1517a6fbfff058e0ae85d67adee20fe536caaaa9928bf7afc52fe8cc662037dcafcdae4e57630b0c15aa1552372b5bf22f500cacfdaf52e7b89',
    'c665feccf51e6bca31593087df60f65b9fe14a12022814615deb892eedb99d86069a82aa91319310b66588185282dad6', '1e6e25bb8ae7714415b94f89def0f75dcb81d4af6b78d61f277b74b990c11aff51bd12fc88d691c99f2afde7fbd13e51',
    '0e18c4063137468fe864fdc405ad4e120176eb91b4538b28ce43a22ae1a310cc22a2f7a2b3a0f3d15e0f82038b4a4301' +
    '5a1620e42041ce4357daf824befbb2ed65596bcd8214e88726149b26b1f416b9472a8877413f1c3705fc2edf4731943b'],
]) {
  const key = raw(crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-384', x: url(qx), y: url(qy) }, format: 'jwk' })), what = hex(message);
  const right = crypto.verify(hash, what, key, hex(signature));
  what[9] ^= 4;
  console.log(hash, right, crypto.verify(hash, what, key, hex(signature)));
}
const cdh = crypto.createECDH('secp384r1');
cdh.setPrivateKey('3cc3122a68f0d95027ad38c067916ba0eb8c38894d22e1b15618b6818a661774ad463b205da88cf699ab4d43c9cf98a1', 'hex');
console.log(cdh.computeSecret('04a7c76b970c3b5fe8b05d2838ae04ab47697b9eaf52e764592efda27fe7513272734466b400091adbf2d68c58e0c50066' +
  'ac68f19f2e1cb879aed43a9969b91a0839c4c38a49749b661efedf243451915ed0905a32b060992b468c64766fc8437a', 'hex', 'hex'));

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
