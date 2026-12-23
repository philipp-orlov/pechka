// node:crypto: Diffie-Hellman, ECDH, HKDF, primes, certificates, and the lists. Each line is what Bun 1.4.5 prints.
import crypto from 'node:crypto';
import fs from 'node:fs';
const fx = (name) => fs.readFileSync(import.meta.dirname + '/fixtures/crypto/' + name);
const T = (label, f) => { try { console.log(label, '=>', f()); } catch (e) { console.log(label, 'ERR', e?.constructor?.name, String(e?.code).replace(/^ERR_OSSL_.*/, 'ERR_OSSL'), String(e?.code).startsWith('ERR_OSSL') ? '' : JSON.stringify(e?.message)); } };
const sha = (b) => crypto.createHash('sha1').update(b).digest('hex');

// Diffie-Hellman. The public key of a random private key is a byte shorter once in 256 times.
const full = (key) => (key.length === 255 || key.length === 95 ? key.length + 1 : key.length);
const prime = Buffer.from('ffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b139b22514a08798e3404ddef9519b3cd3a431b302b0a6df25f14374fe1356d6d51c245e485b576625e7ec6f44c42e9a63a3620ffffffffffffffff', 'hex');
const a = crypto.createDiffieHellman(prime), b = crypto.createDiffieHellman(prime.toString('hex'), 'hex', 2);
a.setPrivateKey(Buffer.alloc(32, 3));
b.setPrivateKey('0505050505', 'hex');
console.log(a.getPrime().equals(prime), a.getGenerator(), b.getGenerator('hex'), a.verifyError, a.generateKeys('hex'), b.generateKeys().length, a.getPrivateKey('hex'), a.getPublicKey('base64') === a.generateKeys('base64'));
console.log(a.computeSecret(b.getPublicKey()).toString('hex'), b.computeSecret(a.getPublicKey('hex'), 'hex', 'hex'));
const c = crypto.createDiffieHellman(prime, Buffer.from([5]));
console.log(c.getGenerator(), full(c.generateKeys()), c.getPrivateKey().length > 0, c.computeSecret(a.getPublicKey()).equals(a.computeSecret(c.getPublicKey())), Object.keys(c));
const small = crypto.createDiffieHellman(64);
console.log(small.getPrime().length, small.getGenerator(), small.verifyError, crypto.checkPrimeSync(small.getPrime()));
const m14 = crypto.getDiffieHellman('modp14'), m14b = crypto.createDiffieHellmanGroup('modp14');
console.log(m14 instanceof crypto.DiffieHellmanGroup, sha(m14.getPrime()), m14.getGenerator('hex'), m14.verifyError, full(m14.generateKeys()), full(m14b.generateKeys()), m14.computeSecret(m14b.getPublicKey()).equals(m14b.computeSecret(m14.getPublicKey())), typeof m14.setPrivateKey);
for (const g of ['modp1', 'modp2', 'modp5', 'modp15']) T(g, () => sha(crypto.getDiffieHellman(g).getPrime()));
console.log(crypto.DiffieHellman(prime) instanceof crypto.DiffieHellman, crypto.DiffieHellmanGroup('modp5') instanceof crypto.DiffieHellmanGroup, new crypto.ECDH('prime256v1') instanceof crypto.ECDH);
T('dh group unknown', () => crypto.getDiffieHellman('nope'));
T('dh bad prime arg', () => crypto.createDiffieHellman({}));
T('dh secret before keys', () => crypto.createDiffieHellman(prime).computeSecret(a.getPublicKey()).length);
T('dh public before keys', () => crypto.createDiffieHellman(prime).getPublicKey());
T('dh bad public', () => a.computeSecret(Buffer.alloc(0)));
T('dh big public', () => a.computeSecret(Buffer.concat([prime, Buffer.from([1])])));
T('dh size small', () => crypto.createDiffieHellman(1));

// ECDH
const e1 = crypto.createECDH('prime256v1'), e2 = crypto.createECDH('prime256v1');
e1.setPrivateKey(Buffer.alloc(32, 7));
e2.setPrivateKey('09'.repeat(32), 'hex');
console.log(e1.getPublicKey('hex'), e1.getPublicKey('hex', 'compressed'), e1.getPrivateKey('hex'));
console.log(e1.computeSecret(e2.getPublicKey()).toString('hex'), e2.computeSecret(e1.getPublicKey('base64', 'compressed'), 'base64', 'hex'));
const e3 = crypto.createECDH('secp384r1');
console.log(e3.generateKeys().length, e3.generateKeys('hex', 'compressed').length, e3.getPrivateKey().length, e3.computeSecret(crypto.createECDH('secp384r1').generateKeys()).length, crypto.ECDH('secp521r1').generateKeys().length, Object.keys(e3));
console.log(crypto.ECDH.convertKey(e1.getPublicKey(), 'prime256v1', undefined, 'hex', 'compressed'), crypto.ECDH.convertKey(e1.getPublicKey('hex', 'compressed'), 'prime256v1', 'hex', 'hex') === e1.getPublicKey('hex'));
T('ecdh bad curve', () => crypto.createECDH('nope'));
T('ecdh bad public', () => e1.computeSecret(Buffer.alloc(65, 1)));
T('ecdh other curve', () => e1.computeSecret(e3.getPublicKey()));
T('ecdh no keys', () => crypto.createECDH('prime256v1').getPublicKey());
T('ecdh no private', () => crypto.createECDH('prime256v1').getPrivateKey());
T('ecdh bad private', () => crypto.createECDH('prime256v1').setPrivateKey(Buffer.alloc(32, 0xff)));
T('ecdh bad format', () => e1.getPublicKey('hex', 'nope'));
T('convertKey bad', () => crypto.ECDH.convertKey(Buffer.alloc(3), 'prime256v1'));

// diffieHellman with key objects
const x = crypto.createPrivateKey(fx('x25519.pem')), xb = crypto.createPrivateKey(fx('x25519_b.pem'));
const ec = crypto.createPrivateKey(fx('ec_sec1.pem'));
console.log(crypto.diffieHellman({ privateKey: x, publicKey: crypto.createPublicKey(xb) }).toString('hex'), crypto.diffieHellman({ privateKey: xb, publicKey: crypto.createPublicKey(x) }).toString('hex'), sha(crypto.diffieHellman({ privateKey: ec, publicKey: crypto.createPublicKey(ec) })));
T('diffieHellman mixed', () => { try { crypto.diffieHellman({ privateKey: x, publicKey: crypto.createPublicKey(ec) }); } catch (e) { return [e.name, e.code]; } });
T('diffieHellman no public', () => crypto.diffieHellman({ privateKey: x }));
T('diffieHellman public as private', () => crypto.diffieHellman({ privateKey: crypto.createPublicKey(x), publicKey: crypto.createPublicKey(xb) }));
T('diffieHellman rsa', () => { try { crypto.diffieHellman({ privateKey: crypto.createPrivateKey(fx('rsa_pkcs1.pem')), publicKey: crypto.createPublicKey(fx('rsa_spki.pem')) }); } catch (e) { return [e.name, e.code]; } });

// HKDF, PBKDF2, scrypt
const hk = crypto.hkdfSync('sha256', Buffer.alloc(22, 0x0b), Buffer.from('000102030405060708090a0b0c', 'hex'), Buffer.from('f0f1f2f3f4f5f6f7f8f9', 'hex'), 42);
console.log(hk instanceof ArrayBuffer, Buffer.from(hk).toString('hex'), Buffer.from(crypto.hkdfSync('sha512', 'key', 'salt', 'info', 16)).toString('hex'), Buffer.from(crypto.hkdfSync('sha1', crypto.createSecretKey(Buffer.from('key')), new Uint8Array(0), '', 8)).toString('hex'));
await new Promise((resolve) => crypto.hkdf('sha256', 'key', 'salt', 'info', 16, (err, out) => { console.log('hkdf', err, out instanceof ArrayBuffer, Buffer.from(out).toString('hex')); resolve(); }));
T('hkdf bad digest', () => crypto.hkdfSync('nope', 'key', 'salt', 'info', 16));
T('hkdf too long', () => crypto.hkdfSync('sha256', 'key', 'salt', 'info', 255 * 32 + 1));
T('hkdf bad key', () => crypto.hkdfSync('sha256', 5, 'salt', 'info', 16));
T('hkdf no callback', () => crypto.hkdf('sha256', 'key', 'salt', 'info', 16));
T('hkdf negative', () => crypto.hkdfSync('sha256', 'key', 'salt', 'info', -1));
await new Promise((resolve) => crypto.pbkdf2('pw', 'salt', 10, 16, 'sha256', (err, out) => { console.log('pbkdf2', err, out.toString('hex')); resolve(); }));
await new Promise((resolve) => crypto.scrypt('pw', 'salt', 16, { N: 16 }, (err, out) => { console.log('scrypt', err, out.toString('hex')); resolve(); }));
T('pbkdf2 bad digest', () => crypto.pbkdf2Sync('pw', 'salt', 10, 16, 'nope'));
T('pbkdf2 no digest', () => crypto.pbkdf2Sync('pw', 'salt', 10, 16));
T('pbkdf2 iterations 0', () => crypto.pbkdf2Sync('pw', 'salt', 0, 16, 'sha1'));
T('scrypt bad N', () => { try { crypto.scryptSync('pw', 'salt', 16, { N: 3 }); } catch (e) { return [e.name, e.code]; } });

// primes
const p = crypto.generatePrimeSync(64);
console.log(p instanceof ArrayBuffer, p.byteLength, crypto.checkPrimeSync(p), typeof crypto.generatePrimeSync(32, { bigint: true }), crypto.checkPrimeSync(97n), crypto.checkPrimeSync(91n), crypto.checkPrimeSync(Buffer.from([0, 97])), crypto.checkPrimeSync(new Uint8Array([4]), { checks: 3 }));
const safe = crypto.generatePrimeSync(48, { safe: true, bigint: true });
console.log(crypto.checkPrimeSync((safe - 1n) / 2n), crypto.generatePrimeSync(32, { add: 12n, rem: 11n, bigint: true }) % 12n);
await new Promise((resolve) => crypto.generatePrime(40, (err, out) => { console.log('generatePrime', err, out.byteLength); resolve(); }));
await new Promise((resolve) => crypto.checkPrime(13n, (err, ok) => { console.log('checkPrime', err, ok); resolve(); }));
T('generatePrime 0', () => crypto.generatePrimeSync(0));
T('generatePrime text', () => crypto.generatePrimeSync('a'));
T('generatePrime bad add', () => crypto.generatePrimeSync(8, { add: 1000n }));

// certificates
const cert = new crypto.X509Certificate(fx('cert.pem')), leaf = new crypto.X509Certificate(fx('leaf.pem').toString());
for (const k of ['subject', 'issuer', 'subjectAltName', 'infoAccess', 'validFrom', 'validTo', 'fingerprint', 'fingerprint256', 'fingerprint512', 'serialNumber', 'ca', 'keyUsage', 'signatureAlgorithm', 'signatureAlgorithmOid', 'issuerCertificate']) console.log(k, JSON.stringify(cert[k]), JSON.stringify(leaf[k]));
console.log(cert.validFromDate instanceof Date, cert.validToDate.getTime() - cert.validFromDate.getTime(), sha(cert.raw), cert.raw.length, cert.publicKey.type, cert.publicKey.asymmetricKeyType, leaf.publicKey.asymmetricKeyDetails, cert.publicKey.equals(crypto.createPublicKey(fx('rsa_spki.pem'))));
console.log(cert.checkHost('example.com'), cert.checkHost('a.example.org'), cert.checkHost('a.b.example.org'), cert.checkHost('other.com'), cert.checkHost('EXAMPLE.com'), cert.checkHost('a.example.org', { wildcards: false }), cert.checkEmail('admin@example.com'), cert.checkEmail('x@example.com'), cert.checkIP('127.0.0.1'), cert.checkIP('127.0.0.2'), leaf.checkHost('leaf.example.com'), leaf.checkHost('leaf.example.com', { subject: 'never' }));
// A certificate with no subject alternative name: the email address of its subject.
const mail = new crypto.X509Certificate(fx('mail.pem'));
console.log(mail.checkEmail('user@example.com'), mail.checkEmail('other@example.com'), mail.checkEmail('user@example.com', { subject: 'never' }), mail.checkHost('mail.example.com'));
console.log(cert.verify(cert.publicKey), leaf.verify(cert.publicKey), leaf.verify(leaf.publicKey), leaf.checkIssued(cert), cert.checkIssued(leaf), cert.checkIssued(cert), cert.checkPrivateKey(crypto.createPrivateKey(fx('rsa_pkcs1.pem'))), cert.checkPrivateKey(crypto.createPrivateKey(fx('ec_sec1.pem'))));
console.log(cert.toString() === fx('cert.pem').toString(), cert.toJSON() === cert.toString(), Object.keys(cert), Object.prototype.toString.call(cert), new crypto.X509Certificate(cert.raw).fingerprint === cert.fingerprint);
const legacy = cert.toLegacyObject();
console.log(Object.keys(legacy).join(), legacy.subject, legacy.issuer.CN, legacy.subjectaltname, legacy.infoAccess, legacy.ca, legacy.bits, legacy.exponent, legacy.valid_from, legacy.valid_to, legacy.fingerprint === cert.fingerprint, legacy.serialNumber, legacy.ext_key_usage, legacy.modulus?.length, legacy.pubkey?.length, legacy.raw.equals(cert.raw));
const leafLegacy = leaf.toLegacyObject();
console.log(Object.keys(leafLegacy).join(), leafLegacy.subject, leafLegacy.bits, leafLegacy.asn1Curve, leafLegacy.nistCurve, leafLegacy.pubkey?.length);
T('x509 garbage', () => { try { new crypto.X509Certificate('garbage'); } catch (e) { return [e.name, e.code]; } });
T('x509 number', () => new crypto.X509Certificate(5));
T('x509 call', () => crypto.X509Certificate(fx('cert.pem')));
T('x509 verify private', () => { try { cert.verify(crypto.createPrivateKey(fx('rsa_pkcs1.pem'))); } catch (e) { return [e.name, e.code]; } });
T('x509 verify text', () => cert.verify('x'));
T('x509 checkIssued text', () => cert.checkIssued('x'));
T('x509 checkPrivateKey public', () => { try { cert.checkPrivateKey(cert.publicKey); } catch (e) { return [e.name, e.code]; } });
T('x509 checkHost number', () => cert.checkHost(5));
T('x509 checkHost bad subject', () => cert.checkHost('a', { subject: 'x' }));

// SPKAC
const spkac = fx('spkac.txt').toString().trim();
console.log(crypto.Certificate.verifySpkac(Buffer.from(spkac)), crypto.Certificate.verifySpkac(Buffer.from('garbage')), crypto.Certificate.exportChallenge(spkac).toString(), crypto.Certificate.exportChallenge(spkac, 'utf8') , crypto.Certificate.exportPublicKey(spkac).toString() === fx('rsa_spki.pem').toString(), crypto.Certificate.exportPublicKey('garbage'), crypto.Certificate.exportChallenge(Buffer.from('garbage')));
const legacyCert = new crypto.Certificate(), calledCert = crypto.Certificate();
console.log(typeof legacyCert.verifySpkac, typeof calledCert.exportChallenge, legacyCert.verifySpkac(Buffer.from(spkac)), legacyCert instanceof crypto.Certificate, Object.keys(legacyCert));
T('spkac number', () => crypto.Certificate.verifySpkac(5));

// the lists and the small functions
console.log(crypto.getCurves(), ['md5', 'sha1', 'sha256', 'sha384', 'sha512', 'sha3-256'].every((h) => crypto.getHashes().includes(h)), ['aes-128-cbc', 'aes-256-gcm', 'aes-128-ctr', 'des-ede3-cbc'].every((c) => crypto.getCiphers().includes(c)));
for (const n of ['aes-256-gcm', 'AES-128-CBC', 'aes-128-ctr', 'aes-192-ecb', 'des-ede3-cbc', 'aes-128-cfb', 'aes-256-ofb', 'nope', 419, 1, 'aes128']) T('getCipherInfo ' + n, () => crypto.getCipherInfo(n));
T('getCipherInfo keyLength', () => [crypto.getCipherInfo('aes-128-gcm', { ivLength: 16 }), crypto.getCipherInfo('aes-128-gcm', { keyLength: 32 }), crypto.getCipherInfo('aes-128-cbc', { ivLength: 12 }), crypto.getCipherInfo('aes-128-cbc', { keyLength: 16 })]);
T('getCipherInfo none', () => crypto.getCipherInfo());
console.log(crypto.secureHeapUsed(), crypto.getFips(), crypto.fips, crypto.setFips(false), Object.keys(crypto.constants).length, crypto.constants.RSA_PKCS1_PSS_PADDING, crypto.constants.POINT_CONVERSION_COMPRESSED, Object.getPrototypeOf(crypto.constants), crypto.constants.defaultCoreCipherList.split(':').length);
T('setEngine', () => { try { crypto.setEngine('x'); } catch (e) { return [e.name, e.code]; } });
T('setFips true', () => crypto.setFips(true));
console.log(crypto.hash('sha1', 'abc'), crypto.hash('sha256', Buffer.from('abc'), 'base64'), crypto.hash('md5', 'abc', 'buffer'), crypto.hash('sha1', 'abc', 'base64url'));
T('hash bad', () => crypto.hash('nope', 'abc'));
T('hash bad data', () => crypto.hash('sha1', 5));
T('hash bad encoding', () => crypto.hash('sha1', 'a', 'nope'));
console.log(crypto.randomUUIDv7().length, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(crypto.randomUUIDv7()), crypto.randomUUID({ disableEntropyCache: true }).length, crypto.randomFillSync(new Uint32Array(4)).length, crypto.randomFillSync(Buffer.alloc(8), 4).subarray(0, 4), crypto.randomFillSync(Buffer.alloc(8), 2, 2).subarray(4), crypto.randomInt(3) < 3, crypto.randomBytes(0).length, crypto.prng === crypto.randomBytes, crypto.rng === crypto.randomBytes, crypto.pseudoRandomBytes === crypto.randomBytes);
await new Promise((resolve) => crypto.randomFill(new Uint8Array(4), 1, 2, (err, buf) => { console.log('randomFill', err, buf.length, buf[0], buf[3]); resolve(); }));
await new Promise((resolve) => crypto.randomInt(5, 6, (err, n) => { console.log('randomInt', err, n); resolve(); }));
await new Promise((resolve) => crypto.randomBytes(4, (err, buf) => { console.log('randomBytes', err, buf.length); resolve(); }));
T('randomFill bad', () => crypto.randomFillSync('x'));
T('randomFill offset', () => crypto.randomFillSync(Buffer.alloc(4), 5));
T('randomFill size', () => crypto.randomFillSync(Buffer.alloc(4), 1, 5));
T('randomInt range', () => crypto.randomInt(5, 5));
T('randomInt unsafe', () => crypto.randomInt(2 ** 53));
T('randomInt text', () => crypto.randomInt('a'));
T('randomBytes negative', () => crypto.randomBytes(-1));
T('randomBytes text', () => crypto.randomBytes('a'));
T('randomUUID bad', () => crypto.randomUUID(5));
T('timingSafeEqual', () => [crypto.timingSafeEqual(Buffer.from('ab'), new Uint16Array([0x6261])), crypto.timingSafeEqual(new ArrayBuffer(2), new DataView(new ArrayBuffer(2)))]);
T('timingSafeEqual length', () => crypto.timingSafeEqual(Buffer.alloc(1), Buffer.alloc(2)));
T('timingSafeEqual text', () => crypto.timingSafeEqual('a', 'a'));
T('getRandomValues', () => crypto.getRandomValues(new Uint8Array(3)).length);
T('argon2', () => typeof crypto.argon2Sync === 'function' && crypto.argon2Sync('argon2id', { message: 'password', nonce: Buffer.alloc(16, 1), parallelism: 1, tagLength: 16, memory: 64, passes: 2 }).toString('hex'));
T('argon2d', () => crypto.argon2Sync('argon2d', { message: Buffer.from('password'), nonce: Buffer.alloc(8, 2), parallelism: 2, tagLength: 8, memory: 32, passes: 1, secret: Buffer.from('k'), associatedData: Buffer.from('ad') }).toString('hex'));
T('argon2 bad', () => crypto.argon2Sync('nope', {}));
T('argon2 no nonce', () => crypto.argon2Sync('argon2i', { message: 'p', parallelism: 1, tagLength: 16, memory: 64, passes: 2 }));
await new Promise((resolve) => crypto.argon2('argon2i', { message: 'password', nonce: Buffer.alloc(16, 1), parallelism: 1, tagLength: 16, memory: 64, passes: 2 }, (err, out) => { console.log('argon2', err, out.toString('hex')); resolve(); }));

// Hash, Hmac and the ciphers as streams and classes
const h = crypto.createHash('sha256');
h.write('ab');
h.end('c');
console.log(h.read().toString('hex'), crypto.createHash('sha1') instanceof crypto.Hash, crypto.createHmac('sha1', 'k') instanceof crypto.Hmac);
const hs = crypto.createHmac('sha1', 'k');
hs.end('abc');
console.log(hs.read().toString('hex'), crypto.createHash('sha1').update('abc').digest('latin1').length, crypto.createHash('sha1').update('abc').copy().digest('hex'), crypto.createHash('shake128').update('').digest('hex'), crypto.createHash('sha512-256').update('').digest('hex').length);
T('digest twice', () => { const d = crypto.createHash('sha1'); d.digest(); return d.digest(); });
T('update after digest', () => { const d = crypto.createHash('sha1'); d.digest(); return d.update('a'); });
T('hmac digest twice', () => { const d = crypto.createHmac('sha1', 'k'); d.digest(); return d.digest('hex'); });
T('createHash bad', () => crypto.createHash('nope'));
T('createHash none', () => crypto.createHash());
T('createHmac bad', () => crypto.createHmac('nope', 'k'));
T('createHmac no key', () => crypto.createHmac('sha1'));
T('hash update number', () => crypto.createHash('sha1').update(5));
const ci = crypto.createCipheriv('aes-128-cbc', Buffer.alloc(16, 1), Buffer.alloc(16, 2));
console.log(ci instanceof crypto.Cipheriv, crypto.createDecipheriv('aes-128-cbc', Buffer.alloc(16, 1), Buffer.alloc(16, 2)) instanceof crypto.Decipheriv, ci.setAutoPadding(false) === ci);
ci.write('0123456789abcdef');
ci.end();
const ct = ci.read();
const de = crypto.createDecipheriv('aes-128-cbc', Buffer.alloc(16, 1), Buffer.alloc(16, 2)).setAutoPadding(false);
console.log(ct.toString('hex'), de.update(ct, null, 'utf8') + de.final('utf8'));
const chunks = [];
await new Promise((resolve) => { const s = crypto.createCipheriv('aes-128-ctr', Buffer.alloc(16, 1), Buffer.alloc(16, 2)); s.on('data', (d) => chunks.push(d)); s.on('end', resolve); s.write('hello '); s.end('world'); });
console.log(Buffer.concat(chunks).toString('hex'));
T('cipher bad name', () => crypto.createCipheriv('nope', Buffer.alloc(16), Buffer.alloc(16)));
T('cipher bad key', () => crypto.createCipheriv('aes-128-cbc', Buffer.alloc(15), Buffer.alloc(16)));
T('cipher bad iv', () => crypto.createCipheriv('aes-128-cbc', Buffer.alloc(16), Buffer.alloc(15)));
T('cipher final twice', () => { const k = crypto.createCipheriv('aes-128-cbc', Buffer.alloc(16), Buffer.alloc(16)); k.final(); return k.final(); });
T('cipher getAuthTag early', () => crypto.createCipheriv('aes-128-gcm', Buffer.alloc(16), Buffer.alloc(12)).getAuthTag());
T('decipher bad tag', () => crypto.createDecipheriv('aes-128-gcm', Buffer.alloc(16), Buffer.alloc(12)).setAuthTag(Buffer.alloc(3)));
T('decipher bad final', () => { const k = crypto.createDecipheriv('aes-128-cbc', Buffer.alloc(16), Buffer.alloc(16)); k.update(Buffer.alloc(16)); return k.final(); });
T('gcm tag length', () => { const k = crypto.createCipheriv('aes-128-gcm', Buffer.alloc(16), Buffer.alloc(12), { authTagLength: 8 }); k.update('x'); k.final(); return k.getAuthTag().length; });
