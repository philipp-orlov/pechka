// node:readline, readline/promises, punycode, perf_hooks, dns (no network), vm and dgram.
import readline from 'node:readline';
import rlp from 'node:readline/promises';
import { Readable, PassThrough } from 'node:stream';
import punycode from 'node:punycode';
import { performance, PerformanceObserver, createHistogram } from 'node:perf_hooks';
import dns from 'node:dns';
import vm from 'node:vm';
import dgram from 'node:dgram';

const rl = readline.createInterface({ input: Readable.from(['one\ntwo\r\nthr', 'ee\rfour\n', 'last']) });
const lines = [];
rl.on('line', (l) => lines.push(l));
await new Promise((r) => rl.on('close', r));
console.log(lines);
const got = [];
for await (const l of readline.createInterface({ input: Readable.from(['a\nb\nc\n']), crlfDelay: Infinity })) got.push(l);
console.log(got);
const input = new PassThrough(), output = new PassThrough();
let shown = '';
output.on('data', (d) => (shown += d));
const rl3 = rlp.createInterface({ input, output });
setTimeout(() => input.write('Ada\n'), 5);
console.log(await rl3.question('Name? '), JSON.stringify(shown));
rl3.close();

console.log(punycode.encode('mañana'), punycode.decode('maana-pta'), punycode.toASCII('münchen.de'), punycode.toUnicode('xn--mnchen-3ya.de'));
console.log(new URL('http://münchen.de/').host);

const h = createHistogram();
h.record(5);
h.record(15);
console.log(h.min, h.max, h.mean, h.count);
await new Promise((r) => {
    const o = new PerformanceObserver((list) => { console.log(list.getEntries().map((e) => e.name + ':' + e.entryType)); o.disconnect(); r(); });
    o.observe({ entryTypes: ['mark'] });
    performance.mark('m1');
});

console.log(await new Promise((r) => dns.lookup('localhost', { family: 4 }, (e, a, f) => r([e, a, f]))));
console.log(await new Promise((r) => dns.lookup('127.0.0.1', (e, a, f) => r([e, a, f]))));
const nf = await new Promise((r) => dns.lookup('no-such-host.invalid', (e) => r(e)));
console.log(nf.code, nf.syscall);
console.log((await dns.promises.lookup('localhost', { all: true })).length > 0);

const ctx = vm.createContext({ a: 1, list: [] });
console.log(vm.runInContext('a + 1', ctx), vm.isContext(ctx), vm.isContext({}));
vm.runInContext('b = a * 10; list.push(typeof b, typeof notThere)', ctx);
console.log(ctx.b, ctx.list, vm.runInNewContext('x + y', { x: 2, y: 3 }));
const script = new vm.Script('count += 1; count');
const c2 = vm.createContext({ count: 0 });
script.runInContext(c2);
console.log(script.runInContext(c2), c2.count, vm.compileFunction('return a + b', ['a', 'b'])(2, 3), vm.runInNewContext('this.q = 5; q', {}));

const server = dgram.createSocket('udp4');
server.on('message', (msg, rinfo) => server.send(Buffer.from('pong:' + msg), rinfo.port, rinfo.address));
await new Promise((r) => server.bind(0, '127.0.0.1', r));
const client = dgram.createSocket('udp4');
const replies = [];
await new Promise((r) => {
    client.on('message', (m) => { replies.push(m.toString()); if (replies.length === 2) r(); });
    client.send('one', server.address().port, '127.0.0.1');
    client.send(['tw', Buffer.from('o')], server.address().port);
});
console.log(replies.sort(), server.address().family);
server.close();
client.close();
