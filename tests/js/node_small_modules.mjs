// node:stream/consumers, constants, domain, trace_events, inspector, the old _http_*, _stream_* names and detect-libc.
import consumers, { text, json, buffer, arrayBuffer, blob, bytes } from 'node:stream/consumers';
import { Readable, Duplex, PassThrough, Transform, Writable } from 'node:stream';
import constants from 'node:constants';
import os from 'node:os';
import fs from 'node:fs';
import domain from 'node:domain';
import EventEmitter from 'node:events';
import traceEvents from 'node:trace_events';
import inspector from 'node:inspector';
import inspectorPromises from 'node:inspector/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const T = async (label, f) => { try { console.log(label, await f()); } catch (e) { console.log(label, 'throws', e.constructor.name, e.code, e.message); } };

// ---- stream/consumers ----
console.log(Object.keys(consumers).sort(), [text, json, buffer, arrayBuffer, blob, bytes].map((f) => f.name + '/' + f.length));
console.log(await text(Readable.from(['he', 'llo ', Buffer.from('wörld')])));
console.log(await json(Readable.from(['{"a":', '[1,2]}'])));
console.log(await buffer(Readable.from([Buffer.from('ab'), Buffer.from('cd')])));
const ab = await arrayBuffer(Readable.from([Buffer.from([1, 2, 3])]));
console.log(ab instanceof ArrayBuffer, ab.byteLength);
const bl = await blob(Readable.from([Buffer.from('blob!')]));
console.log(bl instanceof Blob, bl.size, await bl.text());
const by = await bytes(Readable.from([Buffer.from([9, 8])]));
console.log(by.constructor.name, by);
console.log(await text(new Blob(['from a ', 'web stream']).stream()));
console.log(await text((async function* () { yield 'gen'; yield new TextEncoder().encode('erator'); })()));
// A character split between two chunks.
const euro = Buffer.from('€');
console.log(await text(Readable.from([euro.subarray(0, 1), euro.subarray(1)])));
await T('json of bad text', () => json(Readable.from(['{'])).then(() => 'no', (e) => e.name));
console.log(await text(Readable.from([])), (await buffer(Readable.from([]))).length);

// ---- constants ----
console.log(constants.F_OK, constants.O_RDONLY, constants.O_WRONLY, constants.S_IFMT, constants.S_IFREG, constants.COPYFILE_EXCL);
console.log(constants.SIGINT === os.constants.signals.SIGINT, constants.ENOENT === os.constants.errno.ENOENT, constants.O_CREAT === fs.constants.O_CREAT);
console.log(constants.RSA_PKCS1_PADDING, constants.RSA_PKCS1_OAEP_PADDING, constants.RSA_PKCS1_PSS_PADDING, constants.RSA_PSS_SALTLEN_DIGEST,
    constants.POINT_CONVERSION_COMPRESSED, constants.TLS1_2_VERSION, constants.TLS1_3_VERSION, constants.ENGINE_METHOD_ALL, constants.SSL_OP_NO_TLSv1,
    constants.DH_CHECK_P_NOT_PRIME, constants.PRIORITY_HIGH, constants.RTLD_NOW, constants.EXTENSIONLESS_FORMAT_WASM, constants.OPENSSL_VERSION_NUMBER);
console.log(constants.defaultCoreCipherList === constants.defaultCipherList, constants.defaultCipherList.split(':').length);
console.log(Object.keys(os.constants.signals).every((k) => constants[k] === os.constants.signals[k]),
    Object.keys(os.constants.priority).every((k) => constants[k] === os.constants.priority[k]), 'signals' in constants);

// ---- domain ----
console.log(Object.keys(domain).sort(), domain.active, domain._stack, domain.create === domain.createDomain);
const d = domain.create();
console.log(d instanceof EventEmitter, Object.keys(d).filter((k) => k[0] !== '_'));
const seen = [];
d.on('error', (e) => seen.push([e.message, e.domain === d, e.domainThrown, 'domainEmitter' in e]));
const ee = new EventEmitter();
d.add(ee);
ee.emit('error', new Error('from an emitter'));
console.log(seen.pop(), ee.listenerCount('error'));
d.remove(ee);
console.log(ee.listenerCount('error'));
const calls = [];
const intercepted = d.intercept(function (...a) { calls.push(a); });
console.log(intercepted(null, 1, 2), intercepted(new Error('intercepted')), calls, seen.pop());
const bound = d.bind(function (a) { throw new Error('bound ' + a); });
console.log(bound(7), seen.pop());
console.log(d.run(function (a, b) { return [this === d, a, b, domain.active === d, process.domain === d]; }, 1, 2), domain.active);
console.log(d.run(() => { throw new Error('in run'); }), seen.pop());
console.log(d.enter() === d, d.exit() === d);
await T('no listener', () => domain.create().bind(() => { throw new Error('nobody listens'); })());

// ---- trace_events ----
const tracing = traceEvents.createTracing({ categories: ['node.perf', 'node.async_hooks'] });
console.log(tracing.constructor.name, Object.keys(tracing), tracing.enabled, tracing.categories, traceEvents.getEnabledCategories());
tracing.enable();
console.log(tracing.enabled, traceEvents.getEnabledCategories());
tracing.disable();
console.log(tracing.enabled, traceEvents.getEnabledCategories());
await T('createTracing()', () => traceEvents.createTracing());
await T('createTracing({})', () => traceEvents.createTracing({}));
await T('no category', () => traceEvents.createTracing({ categories: [] }));
await T('a number', () => traceEvents.createTracing({ categories: [1] }));

// ---- inspector ----
console.log(Object.keys(inspector).sort(), Object.keys(inspectorPromises).sort(), inspector.console === inspectorPromises.console);
console.log(inspector.url(), inspector.close());
await T('waitForDebugger', () => inspector.waitForDebugger());
const session = new inspector.Session();
console.log(session instanceof EventEmitter, Object.getPrototypeOf(inspectorPromises.Session) === inspector.Session);
await T('post before connect', () => session.post('Runtime.evaluate'));
console.log(session.connect());
await T('connect twice', () => session.connect());
await T('connectToMainThread', () => new inspector.Session().connectToMainThread());
console.log(await new Promise((r) => session.post('Runtime.evaluate', { expression: '1 + 1' }, (e, v) => r([e.code, e.message, v]))));
console.log(await new Promise((r) => session.post('No.such', (e) => r(e.message))));
await T('post, callback a number', () => session.post('Runtime.evaluate', {}, 5));
await T('post, method a number', () => session.post(5));
console.log(session.disconnect());
const ps = new inspectorPromises.Session();
ps.connect();
await T('promise post', () => ps.post('Runtime.evaluate', { expression: '1' }));

// ---- the old names ----
console.log(require('_stream_duplex') === Duplex, require('_stream_passthrough') === PassThrough, require('_stream_readable') === Readable,
    require('_stream_transform') === Transform, require('_stream_writable') === Writable, require('node:_stream_readable') === Readable);
console.log(require('_http_agent').Agent === http.Agent, require('_http_agent').globalAgent === http.globalAgent,
    require('_http_client').ClientRequest === http.ClientRequest, require('_http_incoming').IncomingMessage === http.IncomingMessage,
    require('_http_outgoing').OutgoingMessage === http.OutgoingMessage, require('_http_server').Server === http.Server,
    require('_http_server').ServerResponse === http.ServerResponse);
const common = require('_http_common');
console.log(JSON.stringify(common.CRLF), common.MAX_HEADER_PAIRS, common._checkIsHttpToken('content-type'), common._checkIsHttpToken('a b'),
    common._checkInvalidHeaderChar('ok value'), common._checkInvalidHeaderChar('bad\nvalue'), common.methods.includes('GET'),
    common.chunkExpression.test('gzip, chunked'), common.continueExpression.test('100-continue'));

// ---- detect-libc, answered from inside ----
const libc = require('detect-libc');
console.log(Object.keys(libc).sort(), libc.GLIBC, libc.MUSL, libc.familySync() === (await libc.family()), libc.versionSync() === (await libc.version()),
    libc.isNonGlibcLinuxSync() === (await libc.isNonGlibcLinux()), [null, 'glibc', 'musl'].includes(libc.familySync()));
