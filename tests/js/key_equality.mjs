// Keys in deep equality, the names of the digests, and Error.captureStackTrace of a proxy.
import { createSecretKey, generateKeyPairSync, createPublicKey, getHashes, createHash } from 'node:crypto';
import assert from 'node:assert';

const key = (text) => createSecretKey(Buffer.from(text));
console.log(Bun.deepEquals(key('abc'), key('abc')), Bun.deepEquals({ k: key('abc') }, { k: key('abd') }));
assert.deepStrictEqual(key('abc'), key('abc'));
assert.throws(() => assert.deepStrictEqual(key('abc'), key('abd')));
const pair = generateKeyPairSync('ed25519');
console.log(Bun.deepEquals(createPublicKey(pair.privateKey), pair.publicKey), Bun.deepEquals(pair.publicKey, pair.privateKey));
const web = (text, usages) => crypto.subtle.importKey('raw', Buffer.from(text), { name: 'HMAC', hash: 'SHA-256' }, true, usages);
const [a, b, c, d] = await Promise.all([web('abc', ['sign']), web('abc', ['sign']), web('abd', ['sign']), web('abc', ['verify'])]);
console.log(Bun.deepEquals(a, b), Bun.deepEquals(a, c), Bun.deepEquals(a, d));

const names = getHashes();
console.log(['RSA-SHA256', 'sha256', 'sha256WithRSAEncryption', 'sha512-256', 'blake2b512'].every((n) => names.includes(n)));
console.log(createHash('RSA-SHA512').update('x').digest('hex') === createHash('sha512').update('x').digest('hex'));
try { Error.captureStackTrace(new Proxy({}, {})); } catch (e) { console.log(e.name); }
