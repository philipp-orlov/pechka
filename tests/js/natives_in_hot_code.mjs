// Natives that compiled code calls the short way: the same answers cold and hot, for every kind of argument.
import zlib from 'node:zlib';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';

const long = 'x'.repeat(600), bytes = Buffer.from('hello world, hello'), wide = new Uint16Array([1, 256, 65535]), view = new DataView(new Uint8Array([9, 8, 7, 6]).buffer, 1, 2);
const texts = ['hello', '', long, 'h\u00e9llo', '\u65e5\u672c', '\ud83d\ude00!', '\ud800', 'a' + long + '\u00e9'];
const shown = (v) => typeof v + ' ' + String(v);
function check(name, f, inputs) {
    const out = [];
    for (const input of inputs) {
        const run = (n) => { let v; for (let i = 0; i < n; i++) { try { v = f(input); } catch (e) { v = e.code ?? e.name; } } return v; };
        const cold = shown(run(1)), hot = shown(run(3000));
        if (cold !== hot) console.log(name, 'differs', input, cold, hot);
        out.push(cold.length > 80 ? cold.length : cold);
    }
    console.log(name, JSON.stringify(out));
}
check('width', (s) => Bun.stringWidth(s), [...texts, '\x1b[31mred\x1b[39m plain', 'e\u0301a', 'ab\u0301', '1234567\u0301', 5, undefined]);
check('width counted', (s) => Bun.stringWidth(s, { countAnsiEscapeCodes: true }), ['\x1b[31mred\x1b[39m plain', 'plain']);
check('escape', (s) => Bun.escapeHTML(s), [...texts, '<a href="x">\'&\'</a>', long + '<', 5]);
for (const name of ['hash', 'wyhash', 'crc32', 'adler32', 'cityHash32', 'cityHash64', 'xxHash32', 'xxHash64', 'xxHash3', 'murmur32v2', 'murmur32v3', 'murmur64v2'])
    check(name, name === 'hash' ? (s) => Bun.hash(s) : (s) => Bun.hash[name](s), [...texts, bytes, wide, wide.buffer, view]);
check('seeds', (s) => Bun.hash('hello', s), [undefined, 0, 1, 2 ** 32, 2 ** 53 - 1, 5n]);
check('crc32', (s) => zlib.crc32(s), [...texts, bytes, wide, view]);
check('crc32 goes on', (s) => zlib.crc32(s, 0x12345678), ['hello', bytes]);
check('last', (v) => bytes.lastIndexOf(v), [104, 108, 0, 104 + 256, 'hello', 'x']);
check('last of 1000', ((b) => (v) => b.lastIndexOf(v))(Buffer.concat([Buffer.from('ab'), Buffer.alloc(1000, 97)])), [98, 97, 99]);
check('last from', (at) => bytes.lastIndexOf(104, at), [0, 5, 12, 13, -1, -7, 100, NaN]);
check('line', (at) => Bun.indexOfLine(Buffer.from('ab\n' + long + '\nc'), at), [0, 2, 3, 700, 5000]);
check('ip', (s) => net.isIP(s), ['1.2.3.4', '255.255.255.255', '256.1.1.1', '01.2.3.4', '1.2.3', '1.2.3.4.', '::', '::1', '1::', '1:2:3:4:5:6:7:8', '1:2:3:4:5:6:7::', '::2:3:4:5:6:7:8',
    '1::3:4:5:6:7:8', '1:2:3:4:5:6:7:8:9', '1::2::3', '::1.2.3.4', '1:2:3:4:5:6:1.2.3.4', '1:2:3:4:5:6:7:1.2.3.4', '::ffff:1.2.3.256', 'fe80::1%eth0', 'fe80::1%', '::1%\u00e9', '12345::', ':1', '1:', '', '\u0661.2.3.4', long, undefined, 1.5]);
check('header name', (s) => http.validateHeaderName(s), ['a', 'content-type', "!#$%&'*+-.^_`|~", 'x-0123456789', '', 'a b', 'content type', 'abcdefgh:', ':abcdefgh', 'content-t\u00fdpe', 'content-t\u0179pe', 'a\u0141', 5, undefined]);
check('windows path', (s) => path.win32.normalize(s), ['a\\..\\b', 'C:\\a\\..\\..\\b\\', '..\\..\\a/./b', '\\\\server\\share\\..\\x', 'a//b\\\\c', '.', 'c:', '\\..\\..', 'a\\b\\..\\..\\..\\c']);
check('windows join', (s) => path.win32.join('x', s, '..', 'y'), ['a\\..\\b', '..', '\\\\a', '']);
check('same bytes', (b) => crypto.timingSafeEqual(b, bytes), [Buffer.from(bytes), Buffer.from('hello world, hellO'), Buffer.from('Hello world, hello'), Buffer.from('x')]);

const room = new Uint8Array(32), seen = new Set();
for (let i = 0; i < 5000; i++) seen.add(Buffer.from(crypto.getRandomValues(room)).toString('hex'));
console.log(seen.size, crypto.getRandomValues(room) === room);
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const first = crypto.createPublicKey(privateKey), second = crypto.createPublicKey({ key: privateKey });
console.log(first === second, first.equals(second), first.equals(publicKey), first.type, second.asymmetricKeyType, privateKey.type);
