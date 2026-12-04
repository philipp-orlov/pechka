// The package undici from inside (request on fetch, the shape of the rest), and node:http2's settings functions.
import undici, { request, Agent, Pool, Client, Dispatcher, ProxyAgent, errors, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import * as all from 'undici';
import http2 from 'node:http2';
import http from 'node:http';
import EventEmitter from 'node:events';

const T = async (label, f) => { try { console.log(label, await f()); } catch (e) { console.log(label, 'throws', e.constructor.name, e.message); } };

console.log(Object.keys(all).sort().join(' '));
console.log(all.Headers === Headers, all.Request === Request, all.Response === Response, all.FormData === FormData, all.File === File, undici.request === request);
console.log(Object.keys(errors).sort().join(' '));
console.log(new errors.ConnectTimeoutError() instanceof errors.UndiciError, new errors.UndiciError('m') instanceof Error, new errors.UndiciError('m').message);
console.log(new Agent() instanceof Dispatcher, new Pool('http://localhost') instanceof Dispatcher, new Dispatcher() instanceof EventEmitter,
    new ProxyAgent('http://localhost') instanceof EventEmitter, new ProxyAgent('http://localhost') instanceof Dispatcher);
const agent = new Agent();
console.log(getGlobalDispatcher().constructor.name, setGlobalDispatcher(agent), getGlobalDispatcher() === agent);
console.log(Object.keys(all.util), Object.keys(all.interceptors), Object.keys(all.mockErrors), Object.keys(all.caches), all.getGlobalOrigin(), all.setGlobalOrigin('http://x.test'));
for (const name of ['stream', 'pipeline', 'connect', 'upgrade', 'getCookies', 'parseMIMEType'])
    await T(name, () => { try { all[name]('http://localhost'); return 'no error'; } catch (e) { return e instanceof Error; } });

const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
        res.writeHead(req.url === '/missing' ? 404 : 200, { 'content-type': 'application/json', 'x-method': req.method, 'set-cookie': ['a=1; Path=/', 'b=2'] });
        res.end(JSON.stringify({ url: req.url, method: req.method, body, h: req.headers['x-test'] }));
    });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;
await T('request', async () => {
    const r = await request(base + '/a?x=1');
    return [Object.keys(r), r.statusCode, r.headers['content-type'], r.headers['x-method'], r.headers['set-cookie'], r.trailers, r.opaque, r.context,
        r.body.constructor.name, r.body.bodyUsed, await r.body.json()];
});
await T('post', async () => { const r = await request(base + '/b', { method: 'POST', body: 'payload', headers: { 'x-test': 't' } }); return [r.statusCode, await r.body.text()]; });
await T('404', async () => { const r = await request(base + '/missing'); return [r.statusCode, (await r.body.arrayBuffer()).byteLength]; });
await T('throwOnError', () => request(base + '/missing', { throwOnError: true }));
await T('a URL and a query', async () => (await (await request(new URL(base + '/u'), { query: { q: 'v' } })).body.json()).url);
await T('the body as a stream', async () => { const chunks = []; for await (const c of (await request(base + '/s')).body) chunks.push(c); return [Buffer.isBuffer(chunks[0]), JSON.parse(Buffer.concat(chunks)).url]; });
await T('blob', async () => { const b = await (await request(base + '/s')).body.blob(); return [b.constructor.name, b.size]; });
await T('an object for the URL', () => request({ origin: base, path: '/o' }));
await T('refused', () => request('http://127.0.0.1:1/').then(() => 'connected', (e) => e.constructor.name));
await T('aborted', () => request(base + '/x', { signal: AbortSignal.abort() }).then(() => 'answered', (e) => [e.constructor.name, e.name]));
server.close();

// ---- node:http2: the names, the constants and the settings ----
console.log(Object.keys(http2).sort().join(' '));
const c = http2.constants;
console.log(Object.keys(c).length, c.NGHTTP2_NO_ERROR, c.NGHTTP2_CANCEL, c.HTTP2_HEADER_STATUS, c.HTTP2_HEADER_METHOD, c.HTTP2_HEADER_PATH, c.HTTP2_HEADER_CONTENT_TYPE,
    c.HTTP2_METHOD_POST, c.HTTP_STATUS_OK, c.HTTP_STATUS_NOT_FOUND, c.NGHTTP2_SETTINGS_MAX_FRAME_SIZE, c.DEFAULT_SETTINGS_INITIAL_WINDOW_SIZE, c.MAX_MAX_FRAME_SIZE,
    c.NGHTTP2_FLAG_END_STREAM, c.PADDING_STRATEGY_NONE, String(http2.sensitiveHeaders));
console.log(http2.getDefaultSettings());
const settings = { headerTableSize: 1, enablePush: false, initialWindowSize: 2, maxFrameSize: 16384, maxConcurrentStreams: 3, maxHeaderListSize: 4, enableConnectProtocol: true };
console.log(http2.getPackedSettings().length, http2.getPackedSettings(settings).toString('hex'), http2.getPackedSettings({ maxHeaderSize: 9 }).toString('hex'),
    http2.getPackedSettings({ customSettings: { 16: 5 } }).toString('hex'));
console.log(http2.getUnpackedSettings(http2.getPackedSettings(settings)), http2.getUnpackedSettings(Buffer.alloc(0)), http2.getUnpackedSettings(Buffer.from('00ff00000001', 'hex')));
const E = (label, f) => { try { f(); console.log(label, 'no error'); } catch (e) { console.log(label, e.constructor.name, e.code, e.message); } };
E('maxFrameSize', () => http2.getPackedSettings({ maxFrameSize: 1 }));
E('enablePush', () => http2.getPackedSettings({ enablePush: 5 }));
E('headerTableSize', () => http2.getPackedSettings({ headerTableSize: -1 }));
E('initialWindowSize', () => http2.getPackedSettings({ initialWindowSize: 2 ** 31 }));
E('settings a number', () => http2.getPackedSettings(5));
E('a length not of six', () => http2.getUnpackedSettings(Buffer.alloc(5)));
E('validate', () => http2.getUnpackedSettings(Buffer.from('000500000001', 'hex'), { validate: true }));
console.log(['Http2ServerRequest', 'Http2ServerResponse', 'ClientHttp2Session', 'createServer', 'createSecureServer', 'connect', 'performServerHandshake']
    .map((k) => typeof http2[k] + '/' + http2[k].length).join(' '));
