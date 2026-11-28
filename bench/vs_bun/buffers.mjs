// Buffer and text work: base64 and hex of 32 MB, TextEncoder/TextDecoder over 16 MB, Buffer.concat of 100,000 pieces.
const b = Buffer.alloc(32 << 20, 0x41);
const b64 = b.toString('base64'), hex = b.toString('hex');
const back = Buffer.from(b64, 'base64').length + Buffer.from(hex, 'hex').length;
const s = 'héllo wörld '.repeat(1 << 20);
const enc = new TextEncoder().encode(s);
const dec = new TextDecoder().decode(enc);
const parts = [];
for (let i = 0; i < 100000; i++) parts.push(Buffer.from('piece' + i));
console.log(back, dec.length === s.length, Buffer.concat(parts).length);
