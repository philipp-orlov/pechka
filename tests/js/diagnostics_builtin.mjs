// What the built-in modules publish on node:diagnostics_channel: the output is Node 26's.
import dc from 'node:diagnostics_channel';
import http from 'node:http';
import net from 'node:net';
import { execFile, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';

const require = createRequire(import.meta.url);
const lines = [];
const kind = (v) => (v instanceof Error ? 'Error ' + v.code : v === null || typeof v !== 'object' ? JSON.stringify(v) : v.constructor === undefined ? 'object' : v.constructor.name);
const listen = (name, show = (m) => Object.keys(m).map((k) => k + '=' + kind(m[k])).join(' ')) => dc.subscribe(name, (m) => lines.push(name + ': ' + show(m)));
const flush = (title) => { process.stdout.write('# ' + title + '\n' + lines.splice(0).map((l) => l + '\n').join('')); };

for (const m of ['log', 'info', 'debug', 'warn', 'error']) dc.subscribe('console.' + m, (args) => { lines.push(m + ' ' + JSON.stringify(args)); if (args[0] === 'old') args[0] = 'new'; });
console.log('old', 1); console.info('i'); console.debug('d'); console.warn('w'); console.error('e'); console.count('c'); console.assert(false, 'a');
flush('console');

const traced = (name, show) => { for (const e of ['start', 'end', 'asyncStart', 'asyncEnd', 'error']) listen(`tracing:${name}:${e}`, show); };
traced('module.require', (m) => [m.id, typeof m.parentFilename, 'result' in m, m.error?.code].join(' '));
traced('module.import', (m) => [m.url, typeof m.parentURL, 'result' in m, m.error?.code].join(' '));
require('node:os');
try { require('./no_such_file.cjs'); } catch {}
await import('node:path');
await import('./no_such_file.mjs').catch(() => {});
flush('modules');

traced('child_process.spawn', (m) => [typeof m.process.pid === 'number' && 'options' in m, m.options?.args, m.error?.code].join(' '));
listen('child_process');
await new Promise((done) => spawn('true', ['x']).on('close', done));
await new Promise((done) => spawn('/no/such/program').on('error', done));
const more = ({ options }) => { options.args.push('added'); options.envPairs.push('ADDED=yes'); };
dc.subscribe('tracing:child_process.spawn:start', more);
await new Promise((done) => execFile('sh', ['-c', 'echo $0 $ADDED'], (e, out) => { lines.push(out.trim()); done(); }));
flush('child_process');
listen('worker_threads');
await new Promise((done) => new Worker('1', { eval: true }).on('exit', done));
flush('worker_threads');

listen('sqlite.db.query', (m) => [JSON.stringify(m.sql), m.database === db, typeof m.duration].join(' '));
const db = new DatabaseSync(':memory:');
db.exec("create table t(a unique, b); insert into t values (1, ';'); -- comment\n select 1;");
db.exec('create trigger tr after insert on t begin select 1; select 2; end; select 3');
const values = db.prepare('select ?');
for (const v of [1, -0, 1.5, 0.1, 1e14, 1e15, 1e21, 1.5e300, 1e-7, 1 / 3, NaN, -Infinity, 5n, null, "it's", new Uint8Array([1, 171])]) values.get(v);
db.prepare('select * from t').all();
const insert = db.prepare('insert into t values (?, ?)');
insert.run('x', 2);
try { insert.run('x', 2); } catch (e) { lines.push(e.message); }
try { db.exec('insert into nope values (1)'); } catch (e) { lines.push(e.message); }
flush('sqlite');

for (const n of ['net.client.socket', 'net.server.socket', 'tracing:net.server.listen:asyncStart', 'tracing:net.server.listen:asyncEnd', 'tracing:net.server.listen:error']) listen(n);
const server = net.createServer((c) => { lines.push('connection'); c.end(); });
await new Promise((done) => server.listen(0, () => { lines.push('listening'); done(); }));
await new Promise((done) => net.connect(server.address().port, '127.0.0.1').on('close', done).resume());
await new Promise((done) => net.createServer().on('error', done).listen(server.address().port));
await new Promise((done) => server.close(done));
flush('net');

// (The sockets of an HTTP client are Node's own matter.)
for (const n of ['request.created', 'request.start', 'request.error', 'response.finish']) listen('http.client.' + n);
for (const n of ['request.start', 'response.created', 'response.finish']) listen('http.server.' + n);
const web = http.createServer((req, res) => { lines.push('request'); req.resume().on('end', () => res.end('hi')); });
await new Promise((done) => web.listen(0, done));
const send = (options, body) => new Promise((done) => {
    http.request({ host: '127.0.0.1', agent: false, ...options }, (res) => { lines.push('response'); res.resume().on('end', done); }).on('error', done).end(body);
});
const { port } = web.address();
await send({ port });
await send({ port, method: 'POST' }, 'body');
await new Promise((done) => web.close(done));
await send({ port });
lines.splice(0, lines.length, ...lines.filter((l) => l.includes('http') || !l.includes('net.')));
flush('http');
