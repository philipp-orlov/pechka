// A callback that a native keeps runs in the async context in which it was given: files, crypto, sockets, requests, servers,
// children, workers and ports. (What Bun gives in each place.)
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { MessageChannel, Worker } from 'node:worker_threads';

const als = new AsyncLocalStorage();
const seen = new Set();
const note = (what) => seen.add(`${what}: ${als.getStore()}`);
const until = (store, start) => new Promise((done) => als.run(store, start, done));
const later = (ms) => new Promise((done) => setTimeout(done, ms));
const here = import.meta.filename;

await until('stat', (done) => fs.stat(here, () => { note('fs.stat'); done(); }));
await until('stream', (done) => fs.createReadStream(here).on('data', () => note('stream data')).on('close', () => { note('stream close'); done(); }));
await until('pbkdf2', (done) => crypto.pbkdf2('a', 'b', 1, 8, 'sha1', () => { note('pbkdf2'); done(); }));
await until('scrypt', (done) => crypto.scrypt('a', 'b', 8, () => { note('scrypt'); done(); }));
await until('pair', (done) => crypto.generateKeyPair('ed25519', () => { note('generateKeyPair'); done(); }));
await until('lookup', (done) => dns.lookup('localhost', () => { note('dns.lookup'); done(); }));
await until('execFile', (done) => execFile('true', () => { note('execFile'); done(); }));
await until('spawn', (done) => spawn('true').on('exit', () => { note('exit'); done(); }));
await until('onExit', (done) => Bun.spawn(['true'], { onExit() { note('Bun.spawn'); done(); } }));

const server = als.run('listen', () => net.createServer((c) => {
    note('connection');
    c.on('data', () => { note('server data'); c.end('b'); });
}).listen(0));
await later(10);
await until('connect', (done) => {
    const c = net.connect(server.address().port, () => { note('connect'); c.write('a'); });
    c.on('data', () => note('client data')).on('close', () => { note('client close'); done(); });
});
server.close();

const web = als.run('http listen', () => http.createServer((request, response) => { note('request'); response.end('ok'); }).listen(0));
await later(10);
const request = als.run('request', () => http.request({ port: web.address().port, method: 'POST' }));
request.on('response', (r) => { note('response'); r.on('data', () => note('response data')); });
als.run('end', () => request.end('x'));
await later(50);
web.close();
web.closeAllConnections();

const serve = als.run('serve', () => Bun.serve({
    port: 0,
    fetch(r, s) { note('fetch'); return s.upgrade(r) ? undefined : new Response('x'); },
    websocket: { open() { note('open'); }, message(w, m) { note('message'); w.send(m); }, close() { note('close'); } },
}));
await (await fetch(serve.url)).text();
await until('WebSocket', (done) => {
    const w = new WebSocket(serve.url.href.replace('http', 'ws'));
    w.onopen = () => { note('onopen'); w.send('a'); };
    w.onmessage = () => { note('onmessage'); w.close(); };
    w.onclose = () => { note('onclose'); done(); };
});
await later(20);
serve.stop(true);

const { port1, port2 } = als.run('channel', () => new MessageChannel());
await until('listener', (done) => {
    port1.on('message', () => { note('port'); done(); });
    als.run('post', () => port2.postMessage(1));
});
port1.close();
await until('worker', (done) => new Worker('', { eval: true }).on('online', () => note('worker online')).on('exit', () => { note('worker exit'); done(); }));
await until('socket', (done) => {
    const u = dgram.createSocket('udp4').on('message', () => { note('datagram'); u.close(done); });
    u.bind(0, () => { note('bind'); u.send('a', u.address().port); });
});
console.log([...seen].join('\n'));
console.log(als.getStore());
