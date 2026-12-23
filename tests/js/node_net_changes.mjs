// What Bun 1.5 changed in node:net, tty, os and perf_hooks to be as Node; and the built-in modules when a program
// replaces the timers.
import net from 'node:net';
import tty from 'node:tty';
import fs from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import { createHistogram, monitorEventLoopDelay } from 'node:perf_hooks';

const code = (fn) => { try { fn(); return 'no error'; } catch (e) { return `${e.name} ${e.code}`; } };
for (const make of [net.createServer, http.createServer]) {
    for (const port of [{}, 70000, { port: 'abc' }, true]) console.log(code(() => make().listen(port)));
    for (const options of [null, undefined, { port: 0, path: 'not-this' }]) {
        const server = make().listen(options);
        await once(server, 'listening');
        console.log(server.address().port > 0 && server.address().port !== 3000);
        server.close();
    }
}
console.log(code(() => new net.SocketAddress({ address: 'x' })), new net.Socket().encrypted);
console.log(Object.getPrototypeOf(tty.WriteStream.prototype) === net.Socket.prototype, fs.WriteStream.prototype instanceof tty.WriteStream);
const child = Bun.spawnSync({ cmd: [process.execPath, '-p', 'const u = require("os").userInfo(); [u.username, u.homedir].join()'], env: { USER: 'nobody-1', HOME: '/nowhere' } });
console.log(child.stdout.toString().length > 2, /nobody-1|nowhere/.test(child.stdout));

const h = createHistogram();
for (const v of [1, 5, 5000, 5001, 100000, 1234567, 2049, 4097]) h.record(v);
console.log(h.min, h.max, h.mean, h.stddev, h.percentile(50), h.percentiles);
const delay = monitorEventLoopDelay({ resolution: 5 });
delay.enable();
await Bun.sleep(60);
delay.disable();
console.log(delay.min >= 4e6, delay.count > 2);

for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'queueMicrotask']) globalThis[name] = () => { throw new Error('replaced'); };
const socket = new net.Socket();
socket.setTimeout(5, () => { console.log('timeout'); socket.destroy(); });
await (await import('node:timers/promises')).setTimeout(20);
(await import('node:child_process')).execFile('sleep', ['5'], { timeout: 20 }, (e) => console.log('killed', e.killed));
