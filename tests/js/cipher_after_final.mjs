// What a cipher answers after final, as Bun 1.5.0 has it, and one key used for many messages.
// []
import crypto from 'node:crypto'; const k = Buffer.alloc(32, 1), iv = Buffer.alloc(12, 2); const t = (n, f) => { try { const r = f(); console.log(n, r instanceof Uint8Array ? Buffer.from(r).toString('hex') : r === undefined ? r : typeof r); } catch (e) { console.log(n, e.name, e.code, e.message); } };
for (const [alg, i] of [['aes-256-gcm', iv], ['aes-256-cbc', Buffer.alloc(16, 2)]]) { const c = crypto.createCipheriv(alg, k, i); c.update('hello'); c.final(); t('update', () => c.update('x')); t('final', () => c.final()); t('aad', () => c.setAAD(Buffer.from('x'))); t('pad', () => c.setAutoPadding(false)); t('tag', () => c.getAuthTag()); t('tag', () => c.getAuthTag()); }

// A context is used again for the next cipher of its key: each message has its own nonce, tag and data beside it.
{
    const { createCipheriv, createDecipheriv, createHash } = crypto, h = createHash('sha256');
    for (let i = 0; i < 3000; i++) {
        const bits = [128, 192, 256][i % 3], key = Buffer.alloc(bits / 8, i % 5), nonce = Buffer.alloc(i % 7 === 0 ? 16 : 12, i & 255), aad = Buffer.alloc(i % 4, 3), text = Buffer.alloc(i % 40, i);
        const c = createCipheriv(`aes-${bits}-gcm`, key, nonce), other = createCipheriv(`aes-${bits}-gcm`, key, nonce);
        if (aad.length) c.setAAD(aad);
        other.update('left open');
        const out = Buffer.concat([c.update(text), c.final()]), tag = c.getAuthTag();
        h.update(out).update(tag);
        const d = createDecipheriv(`aes-${bits}-gcm`, key, nonce);
        if (aad.length) d.setAAD(aad);
        d.setAuthTag(tag);
        if (Buffer.compare(Buffer.concat([d.update(out), d.final()]), text) !== 0) console.log('wrong', i);
        const w = createDecipheriv(`aes-${bits}-gcm`, key, nonce);
        tag[i % 16] ^= 1;
        w.setAuthTag(tag);
        w.update(out);
        let refused = false;
        try { w.final(); } catch { refused = true; }
        if (!refused) console.log('taken', i);
    }
    console.log(h.digest('hex'));
}

// A decipher of a kept context without a tag does not take the tag of the message before it.
{
    const { createCipheriv, createDecipheriv } = crypto, key = Buffer.alloc(32, 5), out = [];
    for (let i = 0; i < 40; i++) {
        const nonce = Buffer.alloc(12, i >> 2), c = createCipheriv('aes-256-gcm', key, nonce), text = Buffer.concat([c.update('message'), c.final()]);
        const d = createDecipheriv('aes-256-gcm', key, nonce);
        if (i % 4 !== 3) d.setAuthTag(i % 4 === 2 ? Buffer.alloc(16, 9) : c.getAuthTag());
        const plain = d.update(text).toString();
        try { d.final(); out.push(plain); } catch (e) { out.push(e.name); }
    }
    console.log(new Set(out.map((x, i) => i % 4 + x)));
}
