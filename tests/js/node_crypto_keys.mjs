// node:crypto keys: KeyObject, signatures, RSA encryption, key generation. Each line is what Bun 1.4.5 prints.
import crypto from 'node:crypto';
import fs from 'node:fs';
const fx = (name) => fs.readFileSync(import.meta.dirname + '/fixtures/crypto/' + name);
// (An error of OpenSSL has another text in Bun's BoringSSL: only that it is one is printed.)
const T = (label, f) => { try { console.log(label, '=>', f()); } catch (e) { console.log(label, 'ERR', e?.constructor?.name, String(e?.code).replace(/^ERR_OSSL_.*/, 'ERR_OSSL'), String(e?.code).startsWith('ERR_OSSL') ? '' : JSON.stringify(e?.message)); } };
const names = (o) => Object.getOwnPropertyNames(o).filter((n) => n !== 'length' && n !== 'name' && n !== 'prototype').sort().join();
const desc = (o) => Object.getOwnPropertyNames(o).map((k) => { const d = Object.getOwnPropertyDescriptor(o, k); return k + (typeof d.value === 'function' ? '(' + d.value.length + ')' : d.get ? '<get>' : ''); }).join(' ');
const sha = (b) => crypto.createHash('sha1').update(b).digest('hex');

console.log(Object.keys(crypto).sort().join(' '));
for (const c of ['Hash', 'Hmac', 'Cipheriv', 'Decipheriv', 'KeyObject', 'Sign', 'Verify', 'ECDH', 'DiffieHellman', 'DiffieHellmanGroup', 'X509Certificate', 'Certificate']) {
    const C = crypto[c];
    console.log(c, C.length, '|', names(C), '|', desc(C.prototype), '|', Object.getPrototypeOf(C.prototype)?.constructor?.name);
}

// secret keys
const secret = crypto.createSecretKey(Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex'));
console.log(secret.type, secret.symmetricKeySize, secret.asymmetricKeyType, secret.asymmetricKeyDetails, secret.export(), secret.export({ format: 'jwk' }), Object.keys(secret), Object.prototype.toString.call(secret));
console.log(secret.equals(crypto.createSecretKey('AAECAwQFBgcICQoLDA0ODw', 'base64url')), secret.equals(crypto.createSecretKey('abc')), secret instanceof crypto.KeyObject, names(Object.getPrototypeOf(secret)));
console.log(crypto.createHmac('sha256', secret).update('x').digest('hex'), crypto.createCipheriv('aes-128-ecb', secret, null).update('0123456789abcdef', 'utf8', 'hex'));

// private and public keys from PEM, DER and JWK
const rsa = crypto.createPrivateKey(fx('rsa_pkcs1.pem'));
console.log(rsa.type, rsa.asymmetricKeyType, rsa.asymmetricKeyDetails, rsa.symmetricKeySize, names(Object.getPrototypeOf(rsa)), rsa instanceof crypto.KeyObject, Object.keys(rsa), Object.prototype.toString.call(rsa));
const rsa8 = crypto.createPrivateKey({ key: fx('rsa_pkcs8.pem').toString(), format: 'pem' });
const rsaEnc = crypto.createPrivateKey({ key: fx('rsa_enc.pem'), passphrase: 'secret' });
console.log(rsa.equals(rsa8), rsa.equals(rsaEnc), rsa.export({ type: 'pkcs1', format: 'pem' }) === fx('rsa_pkcs1.pem').toString(), rsa.export({ type: 'pkcs8', format: 'pem' }) === fx('rsa_pkcs8.pem').toString());
const rsaPub = crypto.createPublicKey(fx('rsa_spki.pem'));
console.log(rsaPub.type, rsaPub.asymmetricKeyType, rsaPub.asymmetricKeyDetails, rsaPub.equals(crypto.createPublicKey(rsa)), rsaPub.equals(crypto.createPublicKey(fx('rsa_pub_pkcs1.pem'))), rsaPub.equals(crypto.createPublicKey(fx('rsa_pkcs1.pem'))), rsaPub.equals(crypto.createPublicKey(fx('cert.pem'))));
console.log(rsaPub.export({ type: 'spki', format: 'pem' }) === fx('rsa_spki.pem').toString(), rsaPub.export({ type: 'pkcs1', format: 'pem' }) === fx('rsa_pub_pkcs1.pem').toString(), sha(rsaPub.export({ type: 'spki', format: 'der' })), sha(rsaPub.export({ type: 'pkcs1', format: 'der' })), sha(rsa.export({ type: 'pkcs8', format: 'der' })), sha(rsa.export({ type: 'pkcs1', format: 'der' })));
const jwk = rsa.export({ format: 'jwk' });
console.log(Object.keys(jwk).join(), rsaPub.export({ format: 'jwk' }), crypto.createPrivateKey({ key: jwk, format: 'jwk' }).equals(rsa), crypto.createPublicKey({ key: jwk, format: 'jwk' }).equals(rsaPub));
console.log(crypto.createPrivateKey({ key: rsa.export({ type: 'pkcs8', format: 'der' }), format: 'der', type: 'pkcs8' }).equals(rsa), crypto.createPrivateKey({ key: rsa.export({ type: 'pkcs1', format: 'der' }), format: 'der', type: 'pkcs1' }).equals(rsa),
    crypto.createPublicKey({ key: rsaPub.export({ type: 'spki', format: 'der' }), format: 'der', type: 'spki' }).equals(rsaPub), crypto.createPublicKey({ key: rsaPub.export({ type: 'pkcs1', format: 'der' }), format: 'der', type: 'pkcs1' }).equals(rsaPub));
const enc = rsa.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'pw' });
console.log(enc.split('\n')[0], crypto.createPrivateKey({ key: enc, passphrase: Buffer.from('pw') }).equals(rsa), rsa.export({ type: 'pkcs1', format: 'pem', cipher: 'aes-128-cbc', passphrase: 'pw' }).split('\n').slice(0, 2).join('|').replace(/,[0-9A-F]+$/, ''));
const ec = crypto.createPrivateKey(fx('ec_sec1.pem'));
const ecPub = crypto.createPublicKey(fx('ec_spki.pem'));
console.log(ec.type, ec.asymmetricKeyType, ec.asymmetricKeyDetails, ecPub.asymmetricKeyDetails, ec.equals(crypto.createPrivateKey(fx('ec_pkcs8.pem'))), ecPub.equals(crypto.createPublicKey(ec)), ec.export({ type: 'sec1', format: 'pem' }) === fx('ec_sec1.pem').toString(), ec.export({ type: 'pkcs8', format: 'pem' }) === fx('ec_pkcs8.pem').toString(), ecPub.export({ type: 'spki', format: 'pem' }) === fx('ec_spki.pem').toString());
console.log(Object.keys(ec.export({ format: 'jwk' })).join(), ecPub.export({ format: 'jwk' }).crv, crypto.createPrivateKey({ key: ec.export({ format: 'jwk' }), format: 'jwk' }).equals(ec), crypto.createPrivateKey({ key: ec.export({ type: 'sec1', format: 'der' }), format: 'der', type: 'sec1' }).equals(ec));
const ed = crypto.createPrivateKey(fx('ed25519.pem')), edPub = crypto.createPublicKey(fx('ed25519_pub.pem'));
console.log(ed.asymmetricKeyType, ed.asymmetricKeyDetails, edPub.equals(crypto.createPublicKey(ed)), Object.keys(ed.export({ format: 'jwk' })).join(), edPub.export({ format: 'jwk' }).crv, crypto.createPublicKey({ key: edPub.export({ format: 'jwk' }), format: 'jwk' }).equals(edPub), ed.export({ type: 'pkcs8', format: 'pem' }) === fx('ed25519.pem').toString());
const x = crypto.createPrivateKey(fx('x25519.pem')), xb = crypto.createPrivateKey(fx('x25519_b.pem'));
console.log(x.asymmetricKeyType, crypto.createPublicKey(x).export({ format: 'jwk' }).crv);
T('private from public pem', () => crypto.createPrivateKey(fx('rsa_spki.pem')));
T('private from garbage', () => crypto.createPrivateKey('garbage'));
T('public from garbage', () => crypto.createPublicKey('garbage'));
T('encrypted, no passphrase', () => crypto.createPrivateKey(fx('rsa_enc.pem')));
T('encrypted, wrong passphrase', () => crypto.createPrivateKey({ key: fx('rsa_enc.pem'), passphrase: 'nope' }));
T('private from number', () => crypto.createPrivateKey(5));
T('public from secret', () => crypto.createPublicKey(secret));
T('secret from number', () => crypto.createSecretKey(5));
T('export sec1 of rsa', () => rsa.export({ type: 'sec1', format: 'pem' }));
T('export no options', () => rsa.export());
T('export public no type', () => rsaPub.export({ format: 'pem' }));
T('export bad format', () => rsaPub.export({ type: 'spki', format: 'x' }));
T('der no type', () => crypto.createPrivateKey({ key: Buffer.alloc(4), format: 'der' }));
T('new KeyObject', () => new crypto.KeyObject('secret', {}));
T('new KeyObject bad', () => new crypto.KeyObject('foo', {}));

// KeyObject and CryptoKey
const ck = await crypto.subtle.importKey('raw', new Uint8Array(16), 'AES-GCM', true, ['encrypt']);
const fromCk = crypto.KeyObject.from(ck);
console.log(fromCk.type, fromCk.symmetricKeySize, fromCk.export().length);
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
console.log(crypto.KeyObject.from(pair.privateKey).asymmetricKeyDetails, crypto.KeyObject.from(pair.publicKey).type);
T('from non key', () => crypto.KeyObject.from({}));
console.log(typeof secret.toCryptoKey);

// signatures
const msg = Buffer.from('message');
const sig = crypto.sign('sha256', msg, rsa);
console.log(sig.toString('hex'), crypto.verify('sha256', msg, rsaPub, sig), crypto.verify('sha256', Buffer.from('other'), rsaPub, sig), crypto.verify('sha256', msg, rsa, sig), crypto.verify('sha256', msg, fx('rsa_spki.pem'), sig), crypto.verify('sha256', msg, fx('cert.pem').toString(), sig));
console.log(crypto.sign('RSA-SHA1', msg, fx('rsa_pkcs1.pem')).toString('base64'), crypto.sign('sha512', msg, { key: fx('rsa_enc.pem'), passphrase: 'secret' }).length, crypto.sign(null, msg, rsa).equals(sig), crypto.sign(undefined, new Uint8Array(msg), rsa).equals(sig));
const signer = crypto.createSign('sha256');
console.log(signer instanceof crypto.Sign, typeof signer.write, signer.update('mess') === signer, signer.update(Buffer.from('age')).sign(rsa, 'hex') === sig.toString('hex'));
const verifier = crypto.createVerify('SHA256');
verifier.update('6d657373', 'hex');
verifier.write('age');
verifier.end();
console.log(verifier instanceof crypto.Verify, verifier.verify(rsaPub, sig), crypto.createVerify('RSA-SHA256').update(msg).verify(fx('rsa_spki.pem'), sig.toString('base64'), 'base64'), crypto.createVerify('sha256').update('x').verify(rsaPub, sig));
const pss = crypto.sign('sha256', msg, { key: rsa, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 20 });
console.log(pss.length, crypto.verify('sha256', msg, { key: rsaPub, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 20 }, pss), crypto.verify('sha256', msg, { key: rsaPub, padding: crypto.constants.RSA_PKCS1_PSS_PADDING }, pss), crypto.verify('sha256', msg, { key: rsaPub, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 21 }, pss), crypto.verify('sha256', msg, rsaPub, pss),
    crypto.createVerify('sha256').update(msg).verify({ key: rsaPub, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_AUTO }, crypto.createSign('sha256').update(msg).sign({ key: rsa, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST })));
const ecSig = crypto.sign('sha256', msg, ec), ecRaw = crypto.sign('sha256', msg, { key: ec, dsaEncoding: 'ieee-p1363' });
console.log(ecSig[0], ecRaw.length, crypto.verify('sha256', msg, ecPub, ecSig), crypto.verify('sha256', msg, { key: ecPub, dsaEncoding: 'ieee-p1363' }, ecRaw), crypto.verify('sha256', msg, ecPub, ecRaw), crypto.verify('sha384', msg, ecPub, ecSig), crypto.createVerify('sha256').update(msg).verify(ecPub, crypto.createSign('sha256').update(msg).sign(ec)));
const edSig = crypto.sign(null, msg, ed);
console.log(edSig.toString('hex'), crypto.verify(null, msg, edPub, edSig), crypto.verify(null, msg, ed, edSig), crypto.verify(undefined, Buffer.from('x'), edPub, edSig));
crypto.sign('sha256', msg, rsa, (err, s) => console.log('sign callback', err, s.equals(sig)));
crypto.verify('sha256', msg, rsaPub, sig, (err, ok) => console.log('verify callback', err, ok));
await new Promise((r) => setTimeout(r, 20));
T('sign with public', () => crypto.sign('sha256', msg, rsaPub));
T('sign bad digest', () => crypto.sign('nope', msg, rsa));
T('sign ed with digest', () => crypto.sign('sha256', msg, ed));
T('sign no key', () => crypto.sign('sha256', msg));
T('sign text', () => crypto.sign('sha256', 'text', rsa).length);
T('createSign bad', () => crypto.createSign('nope'));
T('createSign none', () => crypto.createSign());
T('verify garbage key', () => crypto.verify('sha256', msg, 'garbage', sig));
T('verify secret key', () => crypto.verify('sha256', msg, secret, sig));

// RSA encryption
const plain = Buffer.from('secret text');
console.log(crypto.privateDecrypt(rsa, crypto.publicEncrypt(rsaPub, plain)).toString(), crypto.privateDecrypt({ key: rsa, oaepHash: 'sha256', oaepLabel: Buffer.from('l') }, crypto.publicEncrypt({ key: rsaPub, oaepHash: 'sha256', oaepLabel: Buffer.from('l') }, plain)).toString(),
    crypto.privateDecrypt({ key: fx('rsa_pkcs1.pem'), padding: crypto.constants.RSA_PKCS1_OAEP_PADDING }, crypto.publicEncrypt(fx('rsa_spki.pem').toString(), plain)).toString(), crypto.publicEncrypt(rsa, plain).length);
const pe = crypto.privateEncrypt(rsa, plain);
console.log(pe.toString('hex'), crypto.publicDecrypt(rsaPub, pe).toString(), crypto.publicDecrypt(rsa, pe).toString(), crypto.privateDecrypt({ key: rsa, padding: crypto.constants.RSA_NO_PADDING }, crypto.publicEncrypt({ key: rsaPub, padding: crypto.constants.RSA_NO_PADDING }, Buffer.alloc(128, 1))).equals(Buffer.alloc(128, 1)));
T('privateDecrypt garbage', () => crypto.privateDecrypt(rsa, Buffer.alloc(128, 1)));
T('privateDecrypt with public', () => crypto.privateDecrypt(rsaPub, pe));
T('publicEncrypt too long', () => crypto.publicEncrypt(rsaPub, Buffer.alloc(200)));
T('publicEncrypt ec', () => crypto.publicEncrypt(ecPub, plain));
T('wrong label', () => crypto.privateDecrypt({ key: rsa, oaepLabel: Buffer.from('a') }, crypto.publicEncrypt({ key: rsaPub, oaepLabel: Buffer.from('b') }, plain)));

// key generation
const g = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
console.log(Object.keys(g), g.publicKey.type, g.privateKey.type, g.privateKey.asymmetricKeyDetails, crypto.verify('sha256', msg, g.publicKey, crypto.sign('sha256', msg, g.privateKey)));
const g2 = crypto.generateKeyPairSync('rsa', { modulusLength: 1024, publicExponent: 3, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'der' } });
console.log(typeof g2.publicKey, g2.publicKey.split('\n')[0], Buffer.isBuffer(g2.privateKey), crypto.createPublicKey(g2.publicKey).asymmetricKeyDetails);
const g3 = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384', publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'sec1', format: 'pem', cipher: 'aes-128-cbc', passphrase: 'x' } });
console.log(g3.publicKey.length, g3.privateKey.split('\n')[0], crypto.createPrivateKey({ key: g3.privateKey, passphrase: 'x' }).asymmetricKeyDetails);
for (const t of ['ed25519', 'x25519']) T('generate ' + t, () => { const p = crypto.generateKeyPairSync(t, { modulusLength: 1024, divisorLength: 160, group: 'modp14' }); return [p.publicKey.asymmetricKeyType, p.privateKey.asymmetricKeyDetails]; });
T('generate ec prime256v1', () => crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.asymmetricKeyDetails);
T('generate ec bad', () => crypto.generateKeyPairSync('ec', { namedCurve: 'nope' }));
T('generate ec none', () => crypto.generateKeyPairSync('ec', {}));
T('generate rsa no options', () => crypto.generateKeyPairSync('rsa'));
T('generate rsa no length', () => crypto.generateKeyPairSync('rsa', {}));
T('generate unknown', () => crypto.generateKeyPairSync('foo', {}));
T('generate jwk', () => Object.keys(crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { format: 'jwk' }, privateKeyEncoding: { format: 'jwk' } }).privateKey).join());
await new Promise((resolve) => crypto.generateKeyPair('rsa', { modulusLength: 1024 }, (err, publicKey, privateKey) => { console.log('generateKeyPair', err, publicKey.type, privateKey.type); resolve(); }));
await new Promise((resolve) => crypto.generateKeyPair('ec', { namedCurve: 'P-256', publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } }, (err, publicKey, privateKey) => { console.log('generateKeyPair', err, publicKey.split('\n')[0], privateKey.split('\n')[0]); resolve(); }));
await new Promise((resolve) => crypto.generateKeyPair('ec', { namedCurve: 'nope' }, (err, publicKey) => { console.log('generateKeyPair', err?.code, err?.message, publicKey); resolve(); })).catch((e) => console.log('thrown', e.code, e.message));
const aes = crypto.generateKeySync('aes', { length: 256 }), hm = crypto.generateKeySync('hmac', { length: 123 });
console.log(aes.type, aes.symmetricKeySize, hm.symmetricKeySize);
T('generateKey aes 100', () => crypto.generateKeySync('aes', { length: 100 }));
T('generateKey hmac 4', () => crypto.generateKeySync('hmac', { length: 4 }));
T('generateKey foo', () => crypto.generateKeySync('foo', { length: 128 }));
T('generateKey no options', () => crypto.generateKeySync('aes'));
await new Promise((resolve) => crypto.generateKey('hmac', { length: 64 }, (err, key) => { console.log('generateKey', err, key.symmetricKeySize); resolve(); }));
