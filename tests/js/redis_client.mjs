// Bun's RedisClient against a small server written here (tests/services has the tests with a real one): replies as Buffers,
// a subscriber's new connection, why a connection failed, and arguments that cannot be sent.
import net from 'node:net';
const { RedisClient } = Bun;
const seen = [];
let refuse = null;
const sockets = new Set();
const bulk = (s) => `$${Buffer.byteLength(s)}\r\n${s}\r\n`;
const server = net.createServer((s) => {
    sockets.add(s);
    s.on('error', () => {}).on('close', () => sockets.delete(s));
    let text = '';
    s.on('data', (d) => {
        text += d;
        for (;;) {
            const m = /^\*(\d+)\r\n/.exec(text);
            if (!m) return;
            const args = [];
            let at = m[0].length;
            for (let i = 0; i < Number(m[1]); i++) {
                const n = /^\$(\d+)\r\n/.exec(text.slice(at));
                if (!n || text.length < at + n[0].length + Number(n[1]) + 2) return;
                at += n[0].length;
                args.push(text.slice(at, at + Number(n[1])));
                at += Number(n[1]) + 2;
            }
            text = text.slice(at);
            seen.push(args.join(' '));
            const name = args[0].toUpperCase();
            if (name === 'HELLO') s.write(refuse ?? '%1\r\n+server\r\n+redis\r\n');
            else if (name === 'SUBSCRIBE') args.slice(1).forEach((c, i) => s.write(`>3\r\n+subscribe\r\n${bulk(c)}:${i + 1}\r\n`));
            else if (name === 'GET' || name === 'DUMP') s.write(bulk('v-' + args[1]));
            else if (name === 'MGET') s.write(`*${args.length}\r\n${args.slice(1).map(bulk).join('')}_\r\n`);
            else if (name === 'HGETALL') s.write(`%1\r\n${bulk('f')}${bulk('x')}`);
            else s.write('+OK\r\n');
        }
    });
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const url = `redis://127.0.0.1:${server.address().port}`;
const client = new RedisClient(url + '/2');
console.log(await client.get('a'), await client.get('a', { buffer: true }), await client.dump('d'));
console.log(await client.mget('a', 'b', { buffer: true }), await client.hgetall('h', { buffer: true }), await client.send('GET', ['z'], { buffer: true }));
for (const bad of [[undefined], [null], [Bun.file('/etc/hosts')], [new Blob(['x'])]]) {
    try { await client.set('k', ...bad); console.log('sent'); } catch (e) { console.log(e.name, e.code, e.message); }
}
console.log(seen.splice(0));
await new RedisClient(url.replace('//', '//me:secret@') + '/3').connect();
console.log(seen.splice(0));  // the password goes before the database

const sub = new RedisClient(url);
const got = [];
let next;
await sub.subscribe(['one', 'two'], (message, channel) => { got.push([channel, message]); next(); });
const push = async (channel, message) => { const p = new Promise((ok) => { next = ok; }); for (const s of sockets) s.write(`>3\r\n+message\r\n${bulk(channel)}${bulk(message)}`); await p; };
await push('one', 'first');
const lost = new Promise((ok) => { sub.onclose = (e) => { console.log('onclose', e.code); ok(); }; });
const again = new Promise((ok) => { sub.onconnect = ok; });
client.close();
for (const s of sockets) s.destroy();
await lost;
await again;
while (!seen.some((c, i) => i > 1 && c.startsWith('SUBSCRIBE'))) await new Promise((ok) => setTimeout(ok, 1));  // the server has read it
await push('two', 'second');
console.log(got, seen.splice(0));
sub.close();

const failure = async (target, options) => {
    const c = new RedisClient(target, options);
    try { await c.connect(); console.log('connected'); } catch (e) { console.log(e.code, e.message, '|', e.cause && e.cause.code, e.cause && e.cause.message); }
    c.close();
};
refuse = '-WRONGPASS invalid username-password pair or user is disabled.\r\n';
await failure(url.replace('//', '//:secret@'));
refuse = '';  // no answer
await failure(url, { connectionTimeout: 50 });
for (const s of sockets) s.destroy();
server.close();
await failure('redis://127.0.0.1:1');
