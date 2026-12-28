// Keys read from text and bytes, whole and damaged, and written again; signatures by a key's text: as Bun 1.5.0 has them. (`skip`: BoringSSL refuses some damaged keys that OpenSSL takes.)
import crypto from 'node:crypto';
import fs from 'node:fs';
const fx = (name) => fs.readFileSync(import.meta.dirname + '/fixtures/crypto/' + name, 'utf8');
let s = 5;
const rnd = (n) => { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return (s >>> 0) % n; };
const say = (f) => { try { return f(); } catch (e) { return e.name + ' ' + String(e.code).replace(/^ERR_OSSL_.*/, 'ERR_OSSL'); } };
const h = (x) => crypto.createHash('sha256').update(typeof x === 'string' || x instanceof Uint8Array ? x : JSON.stringify(x)).digest('hex').slice(0, 12);
const skip = new Set(['ec_pkcs8.pem damaged 0 private', 'ec_pkcs8.pem damaged 0 public', 'ec_pkcs8.pem damaged 3 private', 'ec_pkcs8.pem damaged 3 public', 'ec_pkcs8.pem damaged 5 private', 'ec_pkcs8.pem damaged 5 public', 'ec_pkcs8.pem damaged 6 private', 'ec_pkcs8.pem damaged 6 public', 'ec_pkcs8.pem damaged 7 private', 'ec_pkcs8.pem damaged 7 public', 'ec_sec1.pem damaged 1 private', 'ec_sec1.pem damaged 1 public', 'ec_sec1.pem damaged 5 private', 'ec_sec1.pem damaged 5 public', 'ec_sec1.pem damaged 7 private', 'ec_sec1.pem damaged 7 public', 'ed25519.pem damaged 11 private', 'ed25519.pem damaged 11 public', 'rsa_pkcs1.pem damaged 0 private', 'rsa_pkcs1.pem damaged 0 public', 'rsa_pkcs1.pem damaged 1 private', 'rsa_pkcs1.pem damaged 1 public', 'rsa_pkcs1.pem damaged 2 private', 'rsa_pkcs1.pem damaged 2 public', 'rsa_pkcs1.pem damaged 3 private', 'rsa_pkcs1.pem damaged 3 public', 'rsa_pkcs1.pem damaged 5 private', 'rsa_pkcs1.pem damaged 5 public', 'rsa_pkcs1.pem damaged 8 private', 'rsa_pkcs1.pem damaged 8 public', 'rsa_pkcs8.pem damaged 1 private', 'rsa_pkcs8.pem damaged 1 public', 'rsa_pkcs8.pem damaged 2 private', 'rsa_pkcs8.pem damaged 2 public', 'rsa_pkcs8.pem damaged 3 private', 'rsa_pkcs8.pem damaged 3 public', 'rsa_pkcs8.pem damaged 5 private', 'rsa_pkcs8.pem damaged 5 public', 'rsa_pkcs8.pem damaged 6 private', 'rsa_pkcs8.pem damaged 6 public', 'rsa_pkcs8.pem damaged 8 private', 'rsa_pkcs8.pem damaged 8 public']);
const print = (name, text) => { if (!skip.has(name)) console.log(name + ':', text); };
/// All that a key object says of itself.
const all = (k) => [k.type, k.asymmetricKeyType, JSON.stringify(k.asymmetricKeyDetails, (n, v) => (typeof v === 'bigint' ? String(v) : v)),
    ...['pem', 'der', 'jwk'].flatMap((format) => (k.type === 'public' ? ['spki', 'pkcs1'] : ['pkcs8', 'pkcs1', 'sec1']).map((type) => say(() => h(k.export({ format, type })))))].join(' ');
const files = ['ec_pkcs8.pem', 'ec_sec1.pem', 'ec_spki.pem', 'ed25519.pem', 'ed25519_pub.pem', 'x25519.pem', 'rsa_pkcs1.pem', 'rsa_pkcs8.pem', 'rsa_pub_pkcs1.pem', 'rsa_spki.pem'];
for (const file of files) {
    const pem = fx(file), lines = pem.trim().split('\n'), der = Buffer.from(lines.slice(1, -1).join(''), 'base64');
    const type = file.includes('sec1') ? 'sec1' : file.includes('pkcs1') ? 'pkcs1' : file.includes('spki') || file.includes('_pub') ? 'spki' : 'pkcs8';
    const both = (name, arg) => { print(`${file} ${name} private`, say(() => all(crypto.createPrivateKey(arg)))); print(`${file} ${name} public`, say(() => all(crypto.createPublicKey(arg)))); };
    both('pem', pem);
    both('der', { key: der, format: 'der', type });
    // The same text laid out otherwise.
    const forms = [pem.replace(/\n/g, '\r\n'), pem.trim(), 'x\n' + pem, pem + 'junk', pem.replace(/\n/g, ' '), '\n' + pem, pem + pem, pem.replace(/([^\n]{32})([^\n]{32})\n/g, '$1\n$2\n'), pem.replace(/([^\n-]{64})\n([^\n-]{64})\n/g, '$1$2\n')];
    forms.forEach((text, i) => both('form ' + i, text));
    // Damaged: a bit in the first 60 bytes or anywhere, or cut.
    for (let i = 0; i < 12; i++) {
        let bad = Buffer.from(der);
        if (i % 5 === 4) bad = bad.subarray(0, rnd(bad.length));
        else bad[rnd(i % 5 < 3 ? Math.min(60, bad.length) : bad.length)] ^= 1 << rnd(8);
        both('damaged ' + i, { key: bad, format: 'der', type });
    }
    // Signatures by the text, again and again, as a program that signs many tokens does.
    if (type === 'spki' || file === 'rsa_pub_pkcs1.pem' || file === 'x25519.pem') continue;
    const algorithm = file.startsWith('ed') ? null : 'sha256', pub = crypto.createPublicKey(pem).export({ type: 'spki', format: 'pem' });
    let good = 0;
    for (let i = 0; i < 40; i++) {
        const data = Buffer.from('message ' + i), signature = crypto.sign(algorithm, data, i & 1 ? pem : { key: pem }), key = crypto.createPrivateKey(pem);
        good += crypto.verify(algorithm, data, pub, signature) && crypto.verify(algorithm, data, pem, signature) && crypto.verify(algorithm, data, crypto.createPublicKey(key), signature) && !crypto.verify(algorithm, Buffer.from('other'), pub, signature);
        if (file.startsWith('ec')) {
            const raw = crypto.sign(algorithm, data, { key: pem, dsaEncoding: 'ieee-p1363' });
            good += raw.length === 64 && crypto.verify(algorithm, data, { key: pub, dsaEncoding: 'ieee-p1363' }, raw);
        }
    }
    print(file + ' signatures', good);
    print(file + ' sign with public', say(() => crypto.sign(algorithm, Buffer.from('x'), pub).length));
    print(file + ' sign with public object', say(() => crypto.sign(algorithm, Buffer.from('x'), crypto.createPublicKey(pem)).length));
}
