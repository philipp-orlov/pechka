// transform of a Response: handlers that wait, errors of handlers and of the input, bytes that split a character, when
// the input is read and what a read gets.

const J = JSON.stringify;
function logger(log) {
  return new HTMLRewriter().on('*', {
    element(e) { log('E ' + e.tagName + ' ' + J([...e.attributes]) + ' ns=' + e.namespaceURI.split('/').pop() + (e.selfClosing ? ' SC' : '') + (e.canHaveContent ? '' : ' NOCONTENT')); try { e.onEndTag(t => log('/E ' + t.name)); } catch (x) { log('  onEndTag: ' + x.message) } },
    text(t) { log('T ' + J(t.text) + (t.lastInTextNode ? ' LAST' : '')) },
    comments(c) { log('C ' + J(c.text)) },
  }).onDocument({
    doctype(d) { log('D ' + J([d.name, d.publicId, d.systemId])) },
    text(t) { log('dT ' + J(t.text) + (t.lastInTextNode ? ' LAST' : '')) },
    comments(c) { log('dC ' + J(c.text)) },
    end(e) { log('END') },
  });
}
function run(html) {
  const lines = [];
  let out;
  try { out = logger(l => lines.push(l)).transform(html); } catch (e) { out = 'THROW ' + e.name + ': ' + e.message; }
  console.log('=== ' + J(html)); for (const l of lines) console.log(l); console.log('=> ' + J(out));
}
async function runBytes(html, size = 1) {
  const lines = [];
  const bytes = typeof html === 'string' ? new TextEncoder().encode(html) : html;
  const stream = new ReadableStream({ start(c) { for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size)); c.close(); } });
  let out;
  try { out = new Uint8Array(await logger(l => lines.push(l)).transform(new Response(stream)).arrayBuffer()); out = Buffer.from(out).toString('latin1'); } catch (e) { out = 'THROW ' + e.name + ': ' + e.message; }
  console.log('=== bytes ' + size + ' ' + J(Buffer.from(bytes).toString('latin1'))); for (const l of lines) console.log(l); console.log('=> ' + J(out));
}

{
const J = JSON.stringify;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const H = '<div>one<b>two</b>three</div>!';
const show = (label, e) => console.log(label, 'ERR', e?.name, '|', e?.message, '|', e?.code, '|', e?.constructor?.name);
// sync string with errors
try { new HTMLRewriter().on('b', { element() { throw new RangeError('boom') } }).transform(H) } catch (e) { show('sync throw', e) }
try { new HTMLRewriter().on('b', { element() { throw 5 } }).transform(H) } catch (e) { console.log('sync throw 5', e) }
try { new HTMLRewriter().on('b', { element() { throw undefined } }).transform(H); console.log('no throw undefined') } catch (e) { show('sync throw undefined', e) }
try { new HTMLRewriter().on('b', { element() { throw null } }).transform(H); console.log('no throw null') } catch (e) { show('sync throw null', e) }
try { console.log(new HTMLRewriter().on('b', { async element(e) { e.setAttribute('a', '1') } }).transform(H)) } catch (e) { show('async immediate', e) }
try { console.log(new HTMLRewriter().on('b', { async element(e) { await null; await null; e.setAttribute('a', '1') } }).transform(H)) } catch (e) { show('async 2 ticks', e) }
try { console.log(new HTMLRewriter().on('b', { async element(e) { await new Promise(r => process.nextTick(r)); e.setAttribute('a', '1') } }).transform(H)) } catch (e) { show('async nextTick', e) }
try { console.log(new HTMLRewriter().on('b', { async element(e) { await new Promise(r => queueMicrotask(r)); e.setAttribute('a', '1') } }).transform(H)) } catch (e) { show('async qm', e) }
try { console.log(new HTMLRewriter().on('b', { async element(e) { await sleep(1); e.setAttribute('a', '1') } }).transform(H)) } catch (e) { show('async sleep', e) }
try { console.log(new HTMLRewriter().on('b', { async element(e) { throw new Error('areject') } }).transform(H)) } catch (e) { show('async reject', e) }
try { console.log(new HTMLRewriter().on('b', { element(e) { return { then(r) { e.setAttribute('th', '1'); r() } } } }).transform(H)) } catch (e) { show('thenable', e) }
try { console.log(new HTMLRewriter().on('b', { element(e) { return 5 } }).transform(H)) } catch (e) { show('ret 5', e) }
try { console.log(new HTMLRewriter().on('b', { async element(e) { await sleep(1) } }).transform(new TextEncoder().encode(H))) } catch (e) { show('async sleep bytes', e) }
// Response
const R = (h) => new Response(h);
try { const r = new HTMLRewriter().on('b', { element() { throw new RangeError('boom') } }).transform(R(H)); console.log('got response'); try { console.log(await r.text()) } catch (e) { show('resp throw', e) } } catch (e) { show('resp throw at transform', e) }
try { const r = new HTMLRewriter().on('b', { async element() { await sleep(1); throw new RangeError('boom2') } }).transform(R(H)); try { console.log(await r.text()) } catch (e) { show('resp async throw', e) } } catch (e) { show('resp throw at transform', e) }
try { const r = new HTMLRewriter().on('b', { element() { throw 'str' } }).transform(R(H)); try { console.log(await r.text()) } catch (e) { console.log('resp throw str', e) } } catch (e) { show('resp throw at transform', e) }
{ const r = new HTMLRewriter().on('b', { element() { throw new RangeError('boom3') } }).transform(R(H)); const rd = r.body.getReader(); try { for (;;) { const x = await rd.read(); console.log('read', x.done, x.value && new TextDecoder().decode(x.value)); if (x.done) break; } } catch (e) { show('reader', e) } }
{ const order = []; const r = new HTMLRewriter().on('*', { async element(e) { order.push('start ' + e.tagName); await sleep(5); e.setAttribute('x', '1'); order.push('end ' + e.tagName) }, async text(t) { if (t.text) { await sleep(2); order.push('text ' + t.text) } } }).onDocument({ async end(e) { await sleep(1); e.append('END') } }).transform(R(H)); order.push('returned'); console.log(await r.text(), order); }
// stream errors
{ const s = new ReadableStream({ pull(c) { c.error(new Error('src fail')) } }); try { const r = new HTMLRewriter().transform(new Response(s)); try { await r.text() } catch (e) { show('src error', e) } } catch (e) { show('src error at transform', e) } }
{ let n = 0; const s = new ReadableStream({ async pull(c) { n++; if (n > 3) c.close(); else c.enqueue(new TextEncoder().encode('<p>' + n + '</p>')) } }); const r = new HTMLRewriter().on('p', { element(e) { e.setAttribute('n', '1') } }).transform(new Response(s)); const rd = r.body.getReader(); for (;;) { const x = await rd.read(); if (x.done) break; console.log('chunk', J(new TextDecoder().decode(x.value)), x.value.constructor.name); } }
// rewriter reuse and concurrent
{ const rw = new HTMLRewriter().on('b', { async element(e) { await sleep(2); e.setAttribute('q', '1') } }); const [a, b] = await Promise.all([rw.transform(R(H)).text(), rw.transform(R(H)).text()]); console.log(a, b); }
// transform inside handler
// on() after transform
{ const rw = new HTMLRewriter().on('b', { element(e) { e.setAttribute('a', '1') } }); rw.transform(H); rw.on('div', { element(e) { e.setAttribute('d', '1') } }); console.log(rw.transform(H)); }
// handler this
new HTMLRewriter().on('b', { element(e) { console.log('this', this === globalThis, this === undefined, typeof this, Object.keys(this ?? {})) }, x: 1 }).transform(H);
// handler order across registrations
console.log(new HTMLRewriter().on('b', { element(e) { e.before('1') } }).on('*', { element(e) { e.before('2') } }).on('div b', { element(e) { e.before('3') } }).transform(H));
// getter read time
{ const h = { get element() { console.log('get element'); return (e) => {} } }; const rw = new HTMLRewriter().on('b', h); rw.transform(H); rw.transform(H); }
// unhandled: response not read
{ const r = new HTMLRewriter().on('b', { element(e) { console.log('ran unread') } }).transform(R(H)); await sleep(5); console.log('after wait'); }
{ const r = new HTMLRewriter().on('b', { element(e) { e.before('X', {html: 'yes'}); e.before('<', {html: 0}); e.before('<', {html: 1}); e.before('<', {html: 'x'}); e.before('<', {html: null}); e.before('<', 'html'); e.before('<', true) } }).transform(H); console.log(r) }
{ const r = new HTMLRewriter().on('b', { element(e) { for (const n of [true, () => 1, ['id'], 5n]) try { console.log(e.setAttribute(n, 'x') === e) } catch (x) { console.log(x.message) } } }).transform(H); console.log(r) }
}
{
await runBytes('ab<p c="d">h\xe9\u{1F600}!</p><!--xy--><script>a<b</script>&amp;');
await runBytes('ab<p c="d">h\xe9\u{1F600}!</p><!--xy-->', 3);
await runBytes(new Uint8Array([0x61, 0xff, 0xfe, 0x3c, 0x70, 0x20, 0x61, 0x3d, 0xff, 0x3e, 0xe9, 0x3c, 0x2f, 0x70, 0x3e, 0xc3]), 100);
await runBytes(new Uint8Array([0x61, 0xc3]), 100);
await runBytes(new Uint8Array([0x61, 0xc3, 0x3c, 0x62, 0x3e, 0xa9]), 100);
// modifications with text in 1-byte chunks
const enc = new TextEncoder();
const one = (s, n = 1) => new Response(new ReadableStream({ start(c) { const b = enc.encode(s); for (let i = 0; i < b.length; i += n) c.enqueue(b.slice(i, i + n)); c.close() } }));
console.log(await new HTMLRewriter().on('p', { text(t) { t.before('[').after(']') } }).transform(one('<p>h\xe9\u{1F600}!</p>')).text());
console.log(await new HTMLRewriter().on('p', { text(t) { if (t.text === '\xe9') t.replace('E') } }).transform(one('<p>h\xe9\u{1F600}!</p>')).text());
{ const r = new HTMLRewriter().on('p', { element(e) { e.setAttribute('z', '1') } }).transform(one('ab<p c="d">hello</p>tail<b', 4)); const rd = r.body.getReader(); const got = []; for (;;) { const x = await rd.read(); if (x.done) break; got.push(new TextDecoder().decode(x.value)); } console.log(J(got)); }
{ const r = new HTMLRewriter().transform(one('ab<p c="d">hello</p>tail<b', 4)); const rd = r.body.getReader(); const got = []; for (;;) { const x = await rd.read(); if (x.done) break; got.push(new TextDecoder().decode(x.value)); } console.log(J(got)); }
{ const r = new HTMLRewriter().on('p', {text(t){}}).transform(one('ab<p c="d">hello</p>tail<b', 4)); const rd = r.body.getReader(); const got = []; for (;;) { const x = await rd.read(); if (x.done) break; got.push(new TextDecoder().decode(x.value)); } console.log(J(got)); }
console.log(J(new HTMLRewriter().on('p', { text(t) { console.log(J(t.text)) } }).transform(String.fromCharCode(0xd800) + '<p>' + String.fromCharCode(0xdc00) + 'x' + String.fromCharCode(0xd83d) + '</p>')));
}
{
const enc = new TextEncoder();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
{ let pulls = 0, seen = 0; const s = new ReadableStream({ pull(c) { pulls++; if (pulls > 50) c.close(); else c.enqueue(enc.encode('<p>' + pulls + '</p>')) } }, { highWaterMark: 0 });
  const r = new HTMLRewriter().on('p', { element() { seen++ } }).transform(new Response(s));
  await sleep(30); console.log('unread: pulls', pulls, 'seen', seen);
  const rd = r.body.getReader(); const a = await rd.read(); console.log('first read', new TextDecoder().decode(a.value).length > 0, 'pulls', pulls > 1 ? '>1' : pulls, 'seen', seen > 1 ? '>1' : seen);
  await sleep(30); console.log('after one read: pulls', pulls, 'seen', seen);
  let n = 1; for (;;) { const x = await rd.read(); if (x.done) break; n++; } console.log('chunks', n > 3 ? 'many' : n, 'pulls', pulls, 'seen', seen); }
{ let pulls = 0, seen = 0; const s = new ReadableStream({ async pull(c) { pulls++; await sleep(1); if (pulls > 5) c.close(); else c.enqueue(enc.encode('<p>' + pulls + '</p>')) } });
  const r = new HTMLRewriter().on('p', { element() { seen++ } }).transform(new Response(s));
  await sleep(250); console.log('unread async: pulls', pulls, 'seen', seen); console.log(await r.text()); }
{ const r = new HTMLRewriter().transform(new Response('abc')); console.log(r.body === r.body, r.bodyUsed); const rd = r.body.getReader(); console.log(await rd.read(), await rd.read()); }
{ const src = new Response('<p>x</p>', { headers: { 'x-a': '1' } }); const r = new HTMLRewriter().transform(src); r.headers.set('x-b', '2'); console.log([...src.headers], [...r.headers], src.bodyUsed, src.body === null); try { await src.text() } catch (e) { console.log(e.message) } }
{ const r = new HTMLRewriter().transform(new Response(null)); console.log(r.body.locked, await r.text()); }
{ const res = new HTMLRewriter().on('p', { element(e) { e.remove() } }).transform(new Response('<p>x</p>y')); const c = res.clone(); console.log(await res.text(), await c.text()); }
}
