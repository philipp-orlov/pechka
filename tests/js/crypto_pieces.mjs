// A cipher's update gives as many bytes as the mode makes of a piece, whatever its length.
import c from 'node:crypto';
// each mode, with pieces of many sizes: the same as in one piece, and it reads back
const key = (n) => Buffer.from(Array.from({ length: n }, (_, i) => i * 7 + 1 & 255));
const data = Buffer.from(Array.from({ length: 9000 }, (_, i) => i * i >> 3 & 255));
const pieces = [0, 1, 15, 16, 17, 1007, 1008, 1009, 1024, 1500, 2048, 2352];
const run = (x, input, form) => { const out = []; let at = 0; for (const n of pieces) { out.push(x.update(input.subarray(at, at + n), undefined, form)); at += n; } out.push(x.update(input.subarray(at), undefined, form)); return [out, x]; };
const md5 = (b) => c.createHash('md5').update(b).digest('hex');
for (const name of ['aes-256-ctr', 'aes-256-cbc', 'aes-128-cbc', 'aes-128-ecb', 'aes-256-gcm', 'aes-128-cfb', 'aes-128-ofb', 'des-ede3-cbc']) {
    const { keyLength, ivLength } = c.getCipherInfo(name);
    const k = key(keyLength), iv = ivLength ? key(ivLength) : null;
    for (const padding of [true, false]) {
        const input = padding ? data : data.subarray(0, 8992);
        const enc = c.createCipheriv(name, k, iv);
        if (!padding) enc.setAutoPadding(false);
        const [out] = run(enc, input);
        const all = Buffer.concat([...out, enc.final()]);
        const one = c.createCipheriv(name, k, iv);
        if (!padding) one.setAutoPadding(false);
        const whole = Buffer.concat([one.update(input), one.final()]);
        const dec = c.createDecipheriv(name, k, iv);
        if (name.endsWith('gcm')) dec.setAuthTag(enc.getAuthTag());
        if (!padding) dec.setAutoPadding(false);
        const [back] = run(dec, all);
        const read = Buffer.concat([...back, dec.final()]);
        const twice = c.createDecipheriv(name, k, iv);
        if (name.endsWith('gcm')) twice.setAuthTag(enc.getAuthTag());
        if (!padding) twice.setAutoPadding(false);
        const text = twice.update(all, undefined, 'latin1') + twice.final('latin1');
        console.log(name, padding, out.map((b) => b.length).join(), back.map((b) => b.length).join(), md5(all), whole.equals(all), read.equals(input), Buffer.from(text, 'latin1').equals(input), out[8] instanceof Buffer);
    }
}
for (const bits of [128, 96]) {
    const k = await crypto.subtle.importKey('raw', key(32), 'AES-GCM', false, ['encrypt', 'decrypt']);
    const p = { name: 'AES-GCM', iv: key(12), tagLength: bits, additionalData: key(5) };
    const sealed = await crypto.subtle.encrypt(p, k, data);
    console.log(sealed.byteLength, md5(Buffer.from(sealed)), Buffer.from(await crypto.subtle.decrypt(p, k, sealed)).equals(data));
}
