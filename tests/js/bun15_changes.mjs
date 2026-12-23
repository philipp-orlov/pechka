// What Bun 1.5 changed in calls that Bun 1.4 had already.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import util from 'node:util';
const code = (fn) => { try { fn(); return 'no error'; } catch (e) { return e.name + ' ' + e.code; } };

console.log(['currentColor', 'Canvas', 'light-dark(red, blue)'].map((c) => [Bun.color(c, 'css'), Bun.color(c, 'hex'), Bun.color(c, 'rgb'), Bun.color(c, 'number')].join(' | ')).join('\n'));
console.log(Bun.color('red', 'hex'));
console.log(Bun.JSON5.parse('0x10000000000000000') === 2 ** 64, Bun.JSON5.parse('-0X1' + '0'.repeat(30)) === -(2 ** 120), Bun.JSON5.parse('0x1' + '0'.repeat(256)));
console.log(util.format('%s|%s', Buffer.from('hi'), [1]));
console.log(code(() => http.createServer().listen('')), code(() => net.createServer().listen('')));

console.log(['color(srgb 0.2 0.4 0.6)', 'color(srgb 1 0 0 / 0.5)', 'color(srgb none 0 1)', 'color(display-p3 0.2 0.2 0.2)'].map((c) => Bun.color(c, '[rgba]').join()).join(' '));
for (const pair of ['a=b%20c', 'q="b%20c"', 'a=x%%20y', 'a=b c', 'a="b c"', 'a=b%20c d']) console.log(new Bun.Cookie(pair).value + ' => ' + Bun.Cookie.parse(pair).toString());
const cookie = Bun.Cookie.parse('a=b%20c');
console.log(new Bun.Cookie(cookie).toString());
cookie.value = cookie.value;
console.log(cookie.toString());
for (const space of ['x', ' x', ' \t']) try { console.log(JSON.stringify(Bun.XML.stringify({ a: { b: '1' } }, null, space))); } catch (e) { console.log(e.message); }
for (const [format, level] of [['brotli', 12], ['gzip', 10], ['zstd', 0], ['brotli', 4.5]]) try { new CompressionStream(format, { level }); } catch (e) { console.log(e.name, e.message); }
const text = 'some text, '.repeat(2000);
const packed = await Promise.all([0, 9].map((level) => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip', { level }))).bytes()));
console.log(packed[0].length > text.length, packed[1].length < 1000, packed.every((b) => Buffer.from(Bun.gunzipSync(b)).toString() === text));
console.log(https.createServer({}) instanceof http.Server, http.createServer() instanceof http.Server);
