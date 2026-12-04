// Bun.WebView on the Chrome backend: navigation, evaluation, input, screenshots, the console, raw CDP and the lifecycle.
// The expected output is Bun's. Run through tests/webview/run.sh, which finds a browser.
const W = Bun.WebView;
const members = (o) => Object.getOwnPropertyNames(o).map((k) => {
    const d = Object.getOwnPropertyDescriptor(o, k);
    return k + ':' + (d.get ? 'get' : '') + (d.set ? 'set' : '') + (typeof d.value === 'function' ? 'fn' + d.value.length : '') + (d.enumerable ? 'E' : '');
}).join(' ');
console.log(W.length, W.name, members(W.prototype));
console.log(Object.getOwnPropertySymbols(W.prototype).map(String), Object.getPrototypeOf(W.prototype) === EventTarget.prototype);

/// Prints what `f` gives: a value, or the error's class, code and message.
async function attempt(label, f) {
    try {
        const r = f();
        console.log(label, '=>', r instanceof Promise ? await r : r);
    } catch (e) {
        console.log(label, 'ERR', e.constructor.name, e.code, JSON.stringify(e.message));
    }
}
for (const o of [{ width: 0 }, { height: 20000 }, { headless: false }, { backend: 'nope' }, { backend: {} }, { backend: { type: 'chrome', url: 'ws://x', path: '/x' } },
    { dataStore: 'x' }, { dataStore: {} }, { console: 5 }, { url: 5 }]) {
    await attempt(JSON.stringify(o), () => new W(o));
}

const pages = {
    '/': '<title>Home</title><h1 id=h>hello</h1><input id=i><button id=b onclick="window.clicked=(window.clicked||0)+1;window.trusted=event.isTrusted">B</button><a id=a href="/two">two</a>',
    '/two': '<title>Two</title><div style="height:3000px">tall</div><p id=f>foot</p>',
    '/form': '<title>Form</title><form onsubmit="window.sent=this.q.value;return false"><input id=q name=q></form><script>window.keys=[];addEventListener("keydown",e=>keys.push([e.key,e.shiftKey,e.isTrusted]))</script>',
};
const server = Bun.serve({ port: 0, fetch(req) { const body = pages[new URL(req.url).pathname]; return body === undefined ? new Response('no', { status: 404 }) : new Response(body, { headers: { 'content-type': 'text/html' } }); } });
const origin = server.url.href.slice(0, -1);
const local = (text) => String(text).replaceAll(origin, '<origin>');

const view = new W({ width: 400, height: 300 });
console.log(view);
console.log(Object.keys(view), String(view), JSON.stringify([view.url, view.title]), view.loading, view.onNavigated, view.onNavigationFailed);
await attempt('cdp before navigate', () => view.cdp('Browser.getVersion'));
const seen = [];
view.onNavigated = (url) => seen.push('ok ' + local(url));
view.onNavigationFailed = (e) => seen.push('failed ' + e.constructor.name + ' ' + e.message);
const first = view.navigate(origin + '/');
console.log(first instanceof Promise, view.loading, JSON.stringify(view.url));
await attempt('second navigate', () => view.navigate('about:blank'));
console.log(await first, view.loading, local(view.url), view.title, seen);

// evaluate: the value by JSON, promises awaited, errors of the page as errors here.
for (const s of ['42', '"s"', '[1,2,3]', '({a:1,b:[true,null]})', 'undefined', 'null', '() => 1', 'Promise.resolve(7)', 'document.title', 'new Date(0)', '1n', 'NaN',
    'Symbol()', 'new Map([[1,2]])', 'throw new Error("boom")', '(() => { throw new TypeError("bad") })()', 'Promise.reject(new Error("rej"))', 'Promise.reject(5)',
    'nope.x', 'let x = 1; x', '(() => { const a = {}; a.a = a; return a })()', '']) {
    await attempt('evaluate ' + s, () => view.evaluate(s));
}
await attempt('evaluate()', () => view.evaluate());
await attempt('evaluate(5)', () => view.evaluate(5));
{
    const a = view.evaluate('1');
    await attempt('second evaluate', () => view.evaluate('2'));
    console.log(await a);
}

// Input: events the page trusts.
console.log('click', await view.click('#b'), await view.evaluate('[window.clicked, window.trusted]'));
await view.click('#b', { clickCount: 2 });
console.log(await view.evaluate('window.clicked'));
await attempt('click missing', () => view.click('#none', { timeout: 200 }));
await attempt('click bad selector', () => view.click('##', { timeout: 200 }));
await view.click('#i');
console.log('type', await view.type('héllo "w"'), await view.evaluate('document.querySelector("#i").value'));
console.log('press', await view.press('Backspace'), await view.evaluate('document.querySelector("#i").value'));
await view.navigate(origin + '/form');
await view.click('#q');
await view.type('ab');
for (const key of ['x', 'Backspace', 'ArrowLeft', 'Home', 'End', 'Delete', 'Escape', 'Space']) await view.press(key);
await view.press('Y', { modifiers: ['Shift'] });
await view.press('Enter');
console.log(JSON.stringify(await view.evaluate('[window.sent, keys]')));
for (const [label, f] of [['press()', () => view.press()], ['press F5', () => view.press('F5')], ['press ab', () => view.press('ab')], ['type()', () => view.type()],
    ['type(5)', () => view.type(5)], ['resize(0, 5)', () => view.resize(0, 5)], ['resize(5)', () => view.resize(5)], ['scroll(1)', () => view.scroll(1)],
    ['scroll(Infinity, 0)', () => view.scroll(Infinity, 0)], ['scrollTo()', () => view.scrollTo()], ['scrollTo block', () => view.scrollTo('#q', { block: 'x' })],
    ['scrollTo missing', () => view.scrollTo('#none', { timeout: 100 })]]) {
    await attempt(label, f);
}
console.log('resize', await view.resize(500, 350), await view.evaluate('[innerWidth, innerHeight]'));

// A link the page follows itself, the history, a reload.
await view.goBack();
await view.click('#a');
for (let i = 0; i < 200 && view.title !== 'Two'; i++) await Bun.sleep(10);
console.log(local(view.url), view.title);
console.log('scroll', await view.scroll(0, 200), await view.scrollTo('#f'), await view.evaluate('scrollY > 200'), await view.scrollTo('#f', { block: 'start' }));
console.log('history', await view.goBack(), view.title, await view.goForward(), view.title, await view.goForward(), view.title, await view.reload(), view.title);
console.log(seen);

// Screenshots.
for (const o of [undefined, { encoding: 'buffer' }, { encoding: 'base64' }, { format: 'jpeg', quality: 50, encoding: 'buffer' }, { format: 'webp', encoding: 'buffer' }]) {
    const shot = await view.screenshot(o);
    console.log(shot.constructor.name, shot instanceof Blob ? shot.type + ' ' + (shot.size > 100) : typeof shot === 'string' ? shot.slice(0, 8) : Buffer.from(shot.subarray(0, 4)).toString('hex'));
}
await attempt('screenshot gif', () => view.screenshot({ format: 'gif' }));
await attempt('screenshot encoding', () => view.screenshot({ encoding: 'x' }));
await attempt('screenshot quality', () => view.screenshot({ format: 'jpeg', quality: 500 }));
if (process.platform === 'linux') {
    const shot = await view.screenshot({ encoding: 'shmem' });
    const fs = await import('node:fs');
    console.log(Object.keys(shot), /^\/bun-chrome-\d+-\d+$/.test(shot.name), fs.statSync('/dev/shm' + shot.name).size === shot.size);
    fs.unlinkSync('/dev/shm' + shot.name);
}

// Raw CDP: commands and events.
console.log('cdp', Object.keys(await view.cdp('Browser.getVersion')).sort().join(), JSON.stringify(await view.cdp('Runtime.evaluate', { expression: '1+1', returnByValue: true })));
await attempt('cdp unknown', () => view.cdp('No.such'));
await attempt('cdp bad params', () => view.cdp('Runtime.evaluate', { expression: 5 }));
await attempt('cdp()', () => view.cdp());
await attempt('cdp(method, 5)', () => view.cdp('Runtime.enable', 5));
await view.cdp('Network.enable', null);
const events = [];
view.addEventListener('Network.responseReceived', (e) => events.push([e.constructor.name, e.type, e.data.response.status, local(e.data.response.url)]));
await view.navigate(origin + '/two');
console.log(JSON.stringify(events));

// Navigations that fail.
await attempt('navigate refused', () => view.navigate('http://127.0.0.1:1/'));
await attempt('navigate invalid', () => view.navigate('not a url'));
await attempt('navigate()', () => view.navigate());
console.log(seen.slice(-3), local(view.url), view.title);

// close: what waits ends with an error; later calls throw.
const waiting = view.evaluate('new Promise(() => {})');
console.log('close', view.close(), view.close());
await attempt('pending evaluate', () => waiting);
for (const [name, f] of [['evaluate', () => view.evaluate('1')], ['navigate', () => view.navigate('about:blank')], ['click', () => view.click(1, 1)],
    ['screenshot', () => view.screenshot()], ['cdp', () => view.cdp('Page.enable')]]) {
    await attempt('closed ' + name, f);
}
console.log(local(view.url), view.title, view.loading);

// The page's console, to a function and to this program's console.
const logs = [];
const second = new W({ console: (type, ...args) => logs.push([type, ...args.map((a) => (a !== null && typeof a === 'object' ? a.type + ':' + (a.subtype || a.className) : a))]), url: origin + '/' });
console.log(second.loading, JSON.stringify(second.url));
await attempt('navigate with the first pending', () => second.navigate('about:blank'));
for (let i = 0; i < 200 && second.loading; i++) await Bun.sleep(10);
console.log(second.title, local(second.url));
await second.evaluate('console.log("a", 1, true, undefined, null, {x:1}, [1,2]), console.warn("w"), console.error(new Error("e")), console.info(1.5), console.debug(-0), 0');
console.log(JSON.stringify(logs));
const third = new W({ console: globalThis.console });
await third.navigate('data:text/html,<title>third</title>');
await third.evaluate('console.log("mirrored", 2, "x"), console.info("i%d", 5), 0');
console.log(third.title, third[Symbol.dispose](), third[Symbol.asyncDispose]());
await attempt('disposed', () => third.evaluate('1'));
console.log('closeAll', W.closeAll());
await attempt('after closeAll', () => second.evaluate('1'));
server.stop(true);
