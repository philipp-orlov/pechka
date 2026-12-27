// A hash or an HMAC of one text is made by one native, any other keeps its state from call to call; a cipher uses the
// state of one that is done. Neither may show.
import { createHash, createHmac, createCipheriv, createDecipheriv, createSecretKey, hash, getHashes } from 'node:crypto';

const names = ['md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512', 'SHA256', 'Sha1', 'RSA-SHA256', 'sha512-256', 'ripemd160'];
const texts = ['', 'a', 'h\u00e9llo \u{1F600}', 'x'.repeat(55), 'x'.repeat(64), 'y'.repeat(111), 'z'.repeat(1000)];
for (const name of names)
    for (const t of texts) {
        const once = createHash(name).update(t).digest('hex');
        const parts = createHash(name).update(t.slice(0, 3)).update(t.slice(3)).digest('hex');
        const bytes = createHash(name).update(Buffer.from(t)).digest('hex');
        const mac = createHmac(name, 'key').update(t).digest('base64');
        const macs = createHmac(name, Buffer.from('key')).update(t.slice(0, 1)).update(Buffer.from(t.slice(1))).digest('base64');
        // (Two halves of a pair are not cut here.)
        console.log(name, t.length, once, parts === once || t.length === 8, bytes === once, hash(name, t) === once, mac, macs === mac);
    }
for (const size of [0, 1, 63, 64, 65, 127, 128, 129, 300]) {
    const key = 'k'.repeat(size);
    console.log(size, ['md5', 'sha1', 'sha256', 'sha512'].map((n) => createHmac(n, key).update('text').digest('hex').slice(0, 16)).join(),
        createHmac('sha256', Buffer.from(key)).update('text').digest('hex') === createHmac('sha256', key).update('text').digest('hex'));
}
const tries = (what, f) => { try { const r = f(); console.log(what, typeof r === 'string' ? r : Buffer.isBuffer(r) ? r.toString('hex') : typeof r); } catch (e) { console.log(what, e.name, e.code); } };
tries('no update', () => createHash('sha256').digest('hex'));
tries('no update, hmac', () => createHmac('sha256', 'k').digest('hex'));
tries('Buffer', () => createHash('md5').update('a').digest());
tries('latin1', () => createHash('md5').update('a').digest('latin1').length + '');
tries('buffer', () => createHash('md5').update('a').digest('buffer'));
tries('base64url', () => createHash('sha1').update('a').digest('base64url'));
tries('latin1 text', () => createHash('sha1').update('\u00e9', 'latin1').digest('hex'));
tries('hex text', () => createHash('sha1').update('00ff', 'hex').digest('hex'));
tries('utf8 text', () => createHash('sha1').update('\u00e9', 'utf8').digest('hex'));
tries('again', () => { const h = createHash('sha256').update('a'); h.digest(); return h.digest(); });
tries('update after', () => { const h = createHash('sha256').update('a'); h.digest(); return h.update('b'); });
tries('hmac again', () => { const h = createHmac('sha256', 'k').update('a'); h.digest(); return h.digest('hex') + '.'; });
tries('hmac update after', () => { const h = createHmac('sha256', 'k').update('a'); h.digest(); return h.update('b'); });
tries('no name', () => createHash('sha257'));
tries('number', () => createHash('sha256').update(5));
tries('no hmac name', () => createHmac('sha257', 'k'));
tries('no key', () => createHmac('sha256', undefined));
tries('copy', () => { const h = createHash('sha256').update('a'), c = h.copy(); c.update('b'); return h.digest('hex') + c.digest('hex'); });
tries('copy with no update', () => { const h = createHash('sha256'), c = h.copy(); return h.update('q').digest('hex') + c.digest('hex'); });
tries('copy after', () => { const h = createHash('sha256'); h.digest(); return h.copy(); });
tries('secret key', () => createHmac('sha256', createSecretKey(Buffer.from('key'))).update('a').digest('hex'));
{
    const key = Buffer.from('key'), h = createHmac('sha256', key).update('a');
    key[0] = 0;
    console.log(h.digest('hex') === createHmac('sha256', 'key').update('a').digest('hex'));
    const a = createHash('sha256').update('a'), b = createHash('sha256').update('b');
    a.update('1');
    const c = createHash('sha256').update('c').digest('hex');
    b.update('2');
    console.log(a.digest('hex') === createHash('sha256').update('a1').digest('hex'), b.digest('hex') === createHash('sha256').update('b2').digest('hex'), c.slice(0, 8));
    // As a stream, also after an update.
    const s = createHash('sha1').update('ab');
    s.end('cd');
    const parts = [];
    for await (const d of s) parts.push(d);
    console.log(Buffer.concat(parts).toString('hex') === createHash('sha1').update('abcd').digest('hex'));
    const m = createHmac('sha1', 'k');
    m.write('ab');
    m.end();
    console.log((await new Promise((done) => m.on('data', done))).equals(createHmac('sha1', 'k').update('ab').digest()));
    console.log(getHashes().includes('sha256'));
}
{
    const key = Buffer.alloc(32, 7), iv = Buffer.alloc(16, 9), pack = (t, name = 'aes-256-cbc', k = key, v = iv, enc = 'hex') => { const c = createCipheriv(name, k, v); return c.update(t, 'utf8', enc) + c.final(enc); };
    const open = (t, name = 'aes-256-cbc', k = key, v = iv) => { const d = createDecipheriv(name, k, v); return d.update(t, 'hex', 'utf8') + d.final('utf8'); };
    for (const t of texts.slice(0, 5)) console.log(pack(t).slice(0, 64), open(pack(t)) === t, pack(t, 'aes-128-cbc', key.subarray(16)).slice(0, 32), pack(t, 'aes-256-ctr').slice(0, 32), pack(t, 'aes-256-ecb', key, null).slice(0, 32));
    // Two at once, one that failed, one with no padding, and a new one after each.
    const a = createCipheriv('aes-256-cbc', key, iv), b = createCipheriv('aes-256-cbc', key, Buffer.alloc(16));
    const x = a.update('one', 'utf8', 'hex'), y = b.update('two', 'utf8', 'hex');
    console.log(x + a.final('hex'), y + b.final('hex'));
    tries('bad', () => open(pack('text').slice(0, 30) + '00'));
    tries('after bad', () => open(pack('text')));
    tries('no padding', () => { const c = createCipheriv('aes-256-cbc', key, iv); c.setAutoPadding(false); return c.update('0123456789abcdef', 'utf8', 'hex') + c.final('hex'); });
    tries('padding again', () => pack('0123456789abcdef'));
    tries('update after', () => { const c = createCipheriv('aes-256-cbc', key, iv); c.final(); try { c.update('a'); } catch (e) { return e.name; } return 'no error'; });
    tries('final after', () => { const c = createCipheriv('aes-256-cbc', key, iv); c.final(); return c.final(); });
    tries('key', () => createCipheriv('aes-256-cbc', key.subarray(1), iv));
    tries('iv', () => createCipheriv('aes-256-cbc', key, iv.subarray(1)));
    tries('gcm', () => { const c = createCipheriv('aes-256-gcm', key, iv.subarray(4)); const t = c.update('gcm', 'utf8', 'hex') + c.final('hex'); const d = createDecipheriv('aes-256-gcm', key, iv.subarray(4)); d.setAuthTag(c.getAuthTag()); return t + c.getAuthTag().toString('hex') + d.update(t, 'hex', 'utf8') + d.final('utf8'); });
}
