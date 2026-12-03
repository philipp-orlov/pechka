// Web Crypto with fixed keys: each line is what Bun 1.4.5 prints. A signature made with random bytes is verified, not printed.
import K from './fixtures/crypto_keys.json';
const s = crypto.subtle;
const hex = (b) => Buffer.from(b).toString('hex');
const unhex = (t) => new Uint8Array(Buffer.from(t, 'hex'));
const text = (t) => new TextEncoder().encode(t);
const desc = (o) => Object.getOwnPropertyNames(o).map((k) => { const d = Object.getOwnPropertyDescriptor(o, k); return k + (typeof d.value === 'function' ? '(' + d.value.length + ')' : d.get ? '<get>' : ''); }).join(' ');

console.log(typeof Crypto, typeof SubtleCrypto, typeof CryptoKey, crypto instanceof Crypto, s instanceof SubtleCrypto, crypto.subtle === s);
console.log(desc(Crypto.prototype));
console.log(desc(SubtleCrypto.prototype));
console.log(desc(CryptoKey.prototype));
console.log(Object.prototype.toString.call(crypto), Object.prototype.toString.call(s), Object.keys(crypto), Object.keys(s));
for (const C of [Crypto, SubtleCrypto, CryptoKey]) { try { new C(); } catch (e) { console.log(C.name, C.length, e.name, e.message); } }
console.log(crypto.timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2])), crypto.timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3])));
console.log(crypto.getRandomValues(new Uint8Array(70000)).length, crypto.randomUUID().length);

// digests
for (const h of ['SHA-1', 'SHA-224', 'SHA-256', 'SHA-384', 'SHA-512', 'SHA3-256', 'SHA3-384', 'SHA3-512'])
    console.log(h, hex(await s.digest(h, text('abc'))));
console.log((await s.digest({ name: 'sha-256' }, new ArrayBuffer(3))) instanceof ArrayBuffer, hex(await s.digest('sha-1', new DataView(new ArrayBuffer(2)))));

// HMAC
const hk = await s.importKey('raw', text('key'), { name: 'HMAC', hash: 'SHA-256' }, true, ['verify', 'sign']);
console.log(hk);
const mac = await s.sign('HMAC', hk, text('The quick brown fox jumps over the lazy dog'));
console.log(hex(mac), await s.verify('HMAC', hk, mac, text('The quick brown fox jumps over the lazy dog')), await s.verify('HMAC', hk, mac, text('x')));
console.log(await s.exportKey('jwk', hk), hex(await s.exportKey('raw', hk)));
for (const h of ['SHA-1', 'SHA-384', 'SHA-512', 'SHA3-256']) {
    const k = await s.importKey('jwk', { kty: 'oct', k: 'a2V5' }, { name: 'HMAC', hash: h }, false, ['sign']);
    console.log(h, k.algorithm.length, k.extractable, hex(await s.sign('HMAC', k, text('data'))));
}
const hg = await s.generateKey({ name: 'HMAC', hash: 'SHA-512' }, true, ['sign']);
console.log(hg.algorithm, (await s.exportKey('raw', hg)).byteLength, (await s.exportKey('jwk', hg)).alg);

// AES
const raw = unhex('000102030405060708090a0b0c0d0e0f');
const gcm = await s.importKey('raw', raw, 'AES-GCM', true, ['decrypt', 'encrypt']);
console.log(gcm, gcm.algorithm === gcm.algorithm, gcm.usages === gcm.usages, Object.keys(gcm), JSON.stringify(gcm), String(gcm));
const iv = unhex('101112131415161718191a1b');
let ct = await s.encrypt({ name: 'AES-GCM', iv, additionalData: text('aad') }, gcm, text('hello world'));
console.log(hex(ct), new TextDecoder().decode(await s.decrypt({ name: 'AES-GCM', iv, additionalData: text('aad') }, gcm, ct)));
ct = await s.encrypt({ name: 'AES-GCM', iv: unhex('01'), tagLength: 96 }, gcm, text('hello world'));
console.log(hex(ct), new TextDecoder().decode(await s.decrypt({ name: 'AES-GCM', iv: unhex('01'), tagLength: 96 }, gcm, ct)));
console.log(await s.exportKey('jwk', gcm));
for (const bits of [192, 256]) {
    const k = await s.importKey('raw', new Uint8Array(bits / 8).fill(7), 'AES-CBC', true, ['encrypt', 'decrypt']);
    ct = await s.encrypt({ name: 'AES-CBC', iv: new Uint8Array(16).fill(1) }, k, text('sixteen byte msg'));
    console.log(bits, hex(ct), new TextDecoder().decode(await s.decrypt({ name: 'AES-CBC', iv: new Uint8Array(16).fill(1) }, k, ct)), (await s.exportKey('jwk', k)).alg);
}
const ctr = await s.importKey('jwk', { kty: 'oct', k: 'AAECAwQFBgcICQoLDA0ODw', alg: 'A128CTR', ext: true }, { name: 'AES-CTR' }, true, ['encrypt', 'decrypt']);
const counter = new Uint8Array(16).fill(0xff);
for (const length of [128, 64, 4, 2]) {
    ct = await s.encrypt({ name: 'AES-CTR', counter, length }, ctr, new Uint8Array(50));
    console.log('ctr', length, hex(ct), hex(await s.decrypt({ name: 'AES-CTR', counter, length }, ctr, ct)) === '00'.repeat(50));
}
// AES-KW (RFC 3394, 4.1)
const kek = await s.importKey('raw', raw, 'AES-KW', true, ['wrapKey', 'unwrapKey']);
const inner = await s.importKey('raw', unhex('00112233445566778899aabbccddeeff'), 'AES-CBC', true, ['encrypt']);
const wrapped = await s.wrapKey('raw', inner, kek, 'AES-KW');
const back = await s.unwrapKey('raw', wrapped, kek, 'AES-KW', 'AES-CBC', true, ['decrypt']);
console.log(hex(wrapped), back, hex(await s.exportKey('raw', back)));
const jw = await s.wrapKey('jwk', inner, kek, { name: 'AES-KW' });
console.log(hex(jw), await s.exportKey('jwk', await s.unwrapKey('jwk', jw, kek, 'AES-KW', 'AES-CBC', true, ['encrypt'])));
const gw = await s.importKey('raw', raw, 'AES-GCM', false, ['wrapKey', 'unwrapKey']);
const w2 = await s.wrapKey('jwk', hk, gw, { name: 'AES-GCM', iv });
console.log(hex(w2), (await s.unwrapKey('jwk', w2, gw, { name: 'AES-GCM', iv }, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])).usages);

// RSA
const msg = text('message');
const rs = await s.importKey('jwk', K.rsa, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, true, ['sign']);
console.log(rs, rs.algorithm.publicExponent, rs.algorithm.hash);
const rsPub = await s.importKey('jwk', { kty: 'RSA', n: K.rsa.n, e: K.rsa.e, alg: 'RS256' }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, true, ['verify']);
const rsSig = await s.sign('RSASSA-PKCS1-v1_5', rs, msg);
console.log(hex(rsSig), await s.verify('RSASSA-PKCS1-v1_5', rsPub, rsSig, msg), await s.verify('RSASSA-PKCS1-v1_5', rsPub, rsSig, text('other')));
const spki = await s.exportKey('spki', rsPub), pkcs8 = await s.exportKey('pkcs8', rs);
console.log(hex(spki), hex(await s.digest('SHA-256', pkcs8)), spki instanceof ArrayBuffer);
console.log(await s.exportKey('jwk', rsPub), Object.keys(await s.exportKey('jwk', rs)).join(), JSON.stringify(await s.exportKey('jwk', rs)) === JSON.stringify({ alg: 'RS256', ...K.rsa, ext: true, key_ops: ['sign'] }));
const ps = await s.importKey('pkcs8', pkcs8, { name: 'RSA-PSS', hash: 'SHA-256' }, false, ['sign']);
const psPub = await s.importKey('spki', spki, { name: 'RSA-PSS', hash: 'SHA-256' }, true, ['verify']);
console.log(ps, psPub, await s.verify({ name: 'RSA-PSS', saltLength: 32 }, psPub, await s.sign({ name: 'RSA-PSS', saltLength: 32 }, ps, msg), msg),
    await s.verify({ name: 'RSA-PSS', saltLength: 32 }, psPub, unhex(K.pssSig), msg), await s.verify({ name: 'RSA-PSS', saltLength: 20 }, psPub, unhex(K.pssSig), msg), (await s.exportKey('jwk', psPub)).alg);
const oa = await s.importKey('pkcs8', pkcs8, { name: 'RSA-OAEP', hash: 'SHA-256' }, true, ['decrypt', 'unwrapKey']);
const oaPub = await s.importKey('spki', spki, { name: 'RSA-OAEP', hash: 'SHA-256' }, true, ['encrypt', 'wrapKey']);
console.log(new TextDecoder().decode(await s.decrypt({ name: 'RSA-OAEP', label: unhex('010203') }, oa, unhex(K.oaepCt))),
    new TextDecoder().decode(await s.decrypt({ name: 'RSA-OAEP' }, oa, await s.encrypt({ name: 'RSA-OAEP' }, oaPub, text('round trip')))), (await s.exportKey('jwk', oa)).alg, (await s.exportKey('jwk', oaPub)).key_ops);
const ow = await s.wrapKey('raw', gcm, oaPub, 'RSA-OAEP');
console.log(ow.byteLength, hex(await s.exportKey('raw', await s.unwrapKey('raw', ow, oa, { name: 'RSA-OAEP' }, 'AES-GCM', true, ['encrypt']))));
const made = await s.generateKey({ name: 'RSA-OAEP', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-1' }, false, ['encrypt', 'decrypt']);
console.log(made, (await s.exportKey('spki', made.publicKey)).byteLength);

// ECDSA and ECDH
for (const curve of ['P-256', 'P-384', 'P-521']) {
    const jwk = K[curve];
    const priv = await s.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: curve }, true, ['sign']);
    const pub = await s.importKey('jwk', { kty: 'EC', crv: curve, x: jwk.x, y: jwk.y }, { name: 'ECDSA', namedCurve: curve }, true, ['verify']);
    const sig = await s.sign({ name: 'ECDSA', hash: 'SHA-384' }, priv, msg);
    console.log(curve, priv.algorithm, sig.byteLength, await s.verify({ name: 'ECDSA', hash: 'SHA-384' }, pub, sig, msg), await s.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, sig, msg),
        await s.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, unhex(K[curve + 'sig']), msg));
    const point = await s.exportKey('raw', pub);
    console.log(hex(point), hex(await s.exportKey('spki', pub)), hex(await s.digest('SHA-1', await s.exportKey('pkcs8', priv))));
    console.log(JSON.stringify(await s.exportKey('jwk', priv)) === JSON.stringify({ ...jwk, ext: true, key_ops: ['sign'] }), await s.exportKey('jwk', await s.importKey('raw', point, { name: 'ECDSA', namedCurve: curve }, true, ['verify'])));
    const a = await s.importKey('jwk', jwk, { name: 'ECDH', namedCurve: curve }, false, ['deriveBits', 'deriveKey']);
    const other = K[curve + 'b'];
    const b = await s.importKey('pkcs8', await s.exportKey('pkcs8', await s.importKey('jwk', other, { name: 'ECDH', namedCurve: curve }, true, ['deriveBits'])), { name: 'ECDH', namedCurve: curve }, false, ['deriveBits']);
    const aPub = await s.importKey('spki', await s.exportKey('spki', pub), { name: 'ECDH', namedCurve: curve }, true, []);
    const bPub = await s.importKey('jwk', { kty: 'EC', crv: curve, x: other.x, y: other.y }, { name: 'ECDH', namedCurve: curve }, true, []);
    console.log(hex(await s.deriveBits({ name: 'ECDH', public: bPub }, a, null)), hex(await s.deriveBits({ name: 'ECDH', public: aPub }, b, 128)), a, bPub);
    const dk = await s.deriveKey({ name: 'ECDH', public: bPub }, a, { name: 'AES-GCM', length: 256 }, true, ['encrypt']);
    console.log(dk.algorithm, hex(await s.exportKey('raw', dk)));
}
const eg = await s.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, true, ['sign', 'verify']);
console.log(eg, await s.verify({ name: 'ECDSA', hash: 'SHA-1' }, eg.publicKey, await s.sign({ name: 'ECDSA', hash: 'SHA-1' }, eg.privateKey, msg), msg), await s.getPublicKey(eg.privateKey, ['verify']));

// Ed25519 (RFC 8032, 7.1, test 2) and X25519 (RFC 7748, 6.1)
const edJwk = { kty: 'OKP', crv: 'Ed25519', d: Buffer.from('4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb', 'hex').toString('base64url'), x: Buffer.from('3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c', 'hex').toString('base64url') };
const ed = await s.importKey('jwk', edJwk, 'Ed25519', true, ['sign']);
const edPub = await s.importKey('raw', unhex('3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c'), { name: 'Ed25519' }, true, ['verify']);
const edSig = await s.sign('Ed25519', ed, unhex('72'));
console.log(ed, edPub, hex(edSig), await s.verify({ name: 'Ed25519' }, edPub, edSig, unhex('72')), await s.verify('Ed25519', edPub, edSig, unhex('73')));
console.log(await s.exportKey('jwk', ed), await s.exportKey('jwk', edPub), hex(await s.exportKey('pkcs8', ed)), hex(await s.exportKey('spki', edPub)), hex(await s.exportKey('raw', edPub)));
const edBack = await s.importKey('pkcs8', await s.exportKey('pkcs8', ed), 'Ed25519', false, ['sign']);
console.log(hex(await s.sign('Ed25519', edBack, unhex('72'))) === hex(edSig), (await s.importKey('spki', await s.exportKey('spki', edPub), 'Ed25519', true, ['verify'])).type);
const xa = await s.importKey('jwk', { kty: 'OKP', crv: 'X25519', d: Buffer.from('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a', 'hex').toString('base64url'), x: Buffer.from('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a', 'hex').toString('base64url') }, 'X25519', true, ['deriveBits', 'deriveKey']);
const xb = await s.importKey('raw', unhex('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f'), 'X25519', true, []);
console.log(xa, xb, hex(await s.deriveBits({ name: 'X25519', public: xb }, xa, null)), hex(await s.deriveBits({ name: 'X25519', public: xb }, xa, 64)));
console.log(await s.exportKey('jwk', xa), hex(await s.exportKey('pkcs8', xa)), hex(await s.exportKey('spki', xb)));
const xg = await s.generateKey('X25519', false, ['deriveKey']), eg2 = await s.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
console.log(xg, eg2);

// HKDF (RFC 5869, A.1) and PBKDF2
const ikm = await s.importKey('raw', new Uint8Array(22).fill(0x0b), 'HKDF', false, ['deriveKey', 'deriveBits']);
console.log(ikm, hex(await s.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: unhex('000102030405060708090a0b0c'), info: unhex('f0f1f2f3f4f5f6f7f8f9') }, ikm, 336)));
console.log(hex(await s.deriveBits({ name: 'HKDF', hash: 'SHA-512', salt: new Uint8Array(0), info: new Uint8Array(0) }, ikm, 64)));
const pw = await s.importKey('raw', text('password'), { name: 'PBKDF2' }, false, ['deriveBits', 'deriveKey']);
console.log(pw, hex(await s.deriveBits({ name: 'PBKDF2', hash: 'SHA-1', salt: text('salt'), iterations: 2 }, pw, 160)), hex(await s.deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt: text('salt'), iterations: 1000 }, pw, 128)));
const derived = await s.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: text('salt'), iterations: 100 }, pw, { name: 'AES-CBC', length: 192 }, true, ['encrypt', 'decrypt']);
const dh = await s.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: text('salt'), info: text('info') }, ikm, { name: 'HMAC', hash: 'SHA-1' }, true, ['sign']);
console.log(derived, hex(await s.exportKey('raw', derived)), dh.algorithm, hex(await s.exportKey('raw', dh)));
