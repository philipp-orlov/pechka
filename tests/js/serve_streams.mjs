// Bun.serve with a stream as the body of an answer: sent as it comes (chunked), whole with its length when it ends at
// once; cancel() and request.signal when the client goes; and what a file as the body answers to Range, If-Range and
// If-Modified-Since. Values as measured on Bun 1.4.5 (If-Range: Bun 1.5).
import { writeFileSync, utimesSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let log = [];
const until = async (n) => { for (let i = 0; i < 100 && log.length < n; i++) await wait(10); const l = log.join(' | '); log = []; return l; };
console.error = (e) => log.push('console.error ' + e.message);
const S = (o, i) => new Response(new ReadableStream(o), i);
const dir = mkdtempSync(os.tmpdir() + '/serve-streams-');
const file = dir + '/a.txt', big = dir + '/big.bin';
writeFileSync(file, 'abcdef');
utimesSync(file, 1700000000, 1700000000);
writeFileSync(big, new Uint8Array(3 << 20).fill(65));
const modified = new Date(1700000000000).toUTCString();
let go;
const s = Bun.serve({
    port: 0,
    error(e) { return new Response('error ' + e.code, { status: 500 }); },
    routes: {
        '/parts': () => S({ async start(c) { c.enqueue('one'); await new Promise((r) => { go = r; }); c.enqueue(new Uint8Array([116, 119, 111])); c.close(); } }),
        '/at-once': () => S({ start(c) { c.enqueue('a'); c.enqueue('b'); c.close(); } }),
        '/length': () => S({ async start(c) { c.enqueue('12'); await wait(10); c.enqueue('345'); c.close(); } }, { headers: { 'content-length': '5' } }),
        '/generator': () => new Response((async function* () { yield 'x'; await wait(10); yield 'y'; })()),
        '/direct': () => S({ type: 'direct', async pull(c) { c.write('d1'); await c.flush(); await wait(10); c.write('d2'); c.close(); } }),
        '/head': () => S({ start(c) { c.enqueue('text'); }, cancel() { log.push('cancel'); } }, { headers: { 'x-a': '1' } }),
        '/fails': () => S({ async start(c) { c.enqueue('ab'); await wait(10); c.error(new Error('late')); } }),
        '/fails-first': () => S({ start(c) { c.error(new Error('first')); } }),
        '/bad-chunk': () => S({ start(c) { c.enqueue(5); c.close(); } }),
        '/left': (r) => { r.signal.addEventListener('abort', () => log.push('signal ' + r.signal.reason)); return S({ start(c) { c.enqueue('s'); }, cancel(x) { log.push('cancel ' + x); } }); },
        '/left-early': async (r) => { r.signal.addEventListener('abort', () => log.push('early signal ' + r.signal.reason.name)); await wait(100); return new Response('p'); },
        '/slow': () => { let n = 0; return S({ pull(c) { c.enqueue(new Uint8Array(1 << 20)); if (++n === 20) c.close(); } }); },
        '/file': Bun.file(file), '/no-file': Bun.file(dir + '/none'),
    },
    fetch(r) {
        const p = new URL(r.url).pathname;
        return p === '/f' ? new Response(Bun.file(file)) : p === '/tag' ? new Response(Bun.file(file), { headers: { etag: '"1"' } }) : p === '/slice' ? new Response(Bun.file(file).slice(1, 5)) :
            p === '/big' ? new Response(Bun.file(big)) : p === '/missing' ? new Response(Bun.file(dir + '/none')) : new Response('fetch');
    },
});
/// One raw exchange; `leave`: go away after that text has come.
const raw = (path, headers = [], { method = 'GET', leave = null, version = '1.1' } = {}) => new Promise((resolve) => {
    let out = '';
    const c = net.connect(s.port, '127.0.0.1', () => c.write(`${method} ${path} HTTP/${version}\r\nhost: x\r\n${['connection: close', ...headers].map((h) => h + '\r\n').join('')}\r\n`));
    c.on('data', (d) => { out += d; if (path === '/parts' && out.endsWith('one\r\n')) { out += '<wait>'; go(); } if (leave !== null && out.includes(leave)) c.destroy(); });
    if (leave === '') setTimeout(() => c.destroy(), 20);
    c.on('error', () => {});
    c.on('close', () => {
        const at = out.indexOf('\r\n\r\n');
        if (at < 0) { resolve('no answer'); return; }
        const [first, ...lines] = out.slice(0, at).split('\r\n');
        const kept = lines.filter((l) => !/^(date|server|connection|content-type):/i.test(l)).map((l) => l.replace(/^[^:]*/, (k) => k.toLowerCase()).replace(modified, '<modified>')).sort();
        const body = out.slice(at + 4);
        resolve([first.slice(9), ...kept, body.length > 100 ? body.length + ' bytes' : JSON.stringify(body)].join(' ; '));
    });
});
for (const p of ['/parts', '/at-once', '/length', '/generator', '/direct']) console.log(p, await raw(p));
console.log('1.0', await raw('/generator', [], { version: '1.0' }));
console.log('HEAD', await raw('/head', [], { method: 'HEAD' }), await until(1));
for (const p of ['/fails', '/fails-first', '/bad-chunk']) console.log(p, await raw(p), '|', await until(1));
console.log('/left', await raw('/left', [], { leave: 's\r\n' }), '|', await until(2));
console.log('/left-early', await raw('/left-early', [], { leave: '' }), '|', await until(1));
console.log('/slow', (await (await fetch(s.url + 'slow')).bytes()).length);
await wait(150);
console.log('requests', s.pendingRequests >= 0);

const range = (r) => 'range: bytes=' + r;
for (const [p, h, o] of [['/f'], ['/f', [range('1-2')]], ['/f', [range('4-')]], ['/f', [range('-2')]], ['/f', [range('2-99')]], ['/f', [range('9-')]], ['/f', [range('-0')]], ['/f', [range('3-1')]], ['/f', [range('0-1,3-4')]],
    ['/f', [range('1-2')], { method: 'HEAD' }], ['/f', [range('1-2')], { method: 'POST' }], ['/slice'], ['/slice', [range('1-1')]], ['/missing'],
    ['/file'], ['/file', [range('1-2')]], ['/file', ['if-modified-since: ' + modified]], ['/file', ['if-modified-since: Thu, 01 Jan 2015 00:00:00 GMT']], ['/no-file'],
    ['/file', ['if-range: ' + modified, range('1-2')]], ['/file', ['if-range: Thu, 01 Jan 2015 00:00:00 GMT', range('1-2')]], ['/tag', ['if-range: "1"', range('1-2')]], ['/tag', ['if-range: "2"', range('1-2')]], ['/tag', ['if-range: W/"1"', range('1-2')]],
    ['/big'], ['/big', [range('0-2097151')]], ['/big', [range('-3')]]]) console.log(p, JSON.stringify(h ?? []).replace(modified, '<modified>'), o?.method ?? '', '=>', await raw(p, h, o));

// stop(): no new connection, and the open answer still ends.
const open = await fetch(s.url + 'parts');
const reader = open.body.getReader();
console.log(new TextDecoder().decode((await reader.read()).value));
let stopped = false;
const stopping = s.stop().then(() => { stopped = true; });
await wait(20);
console.log('stopped', stopped, await fetch(s.url).then(() => 'answered', () => 'refused'));
go();
console.log(new TextDecoder().decode((await reader.read()).value), (await reader.read()).done);
await stopping;
console.log('stopped', stopped);
rmSync(dir, { recursive: true });
