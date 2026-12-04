// Bun.WebView: a headless browser that the program drives. pechka has the Chrome backend: one Chrome, Chromium, Edge
// or Brave for the process, spoken to in the Chrome DevTools Protocol (CDP) over a pipe (the browser is started with
// --remote-debugging-pipe and gets the pipe as its descriptors 3 and 4) or over a WebSocket to a browser that runs
// already. Each view is a tab of that browser with a session of its own.
'use strict';

const { makeError, codes } = require('internal/errors');
const { EventTarget, kListeners } = require('web/events');
const path = require('node/path');
const io = native.io;

const invalidState = (message) => makeError(Error, 'ERR_INVALID_STATE', 'Invalid state: ' + message);
const invalidValue = (name, rule, value) => makeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument '${name}' ${rule}. Received ${typeof value === 'string' ? `'${value}'` : String(value)}`);
const kSpawnFailed = 'Failed to spawn Chrome (set BUN_CHROME_PATH, backend.path, or install Chrome/Chromium)';

// ---- the browser ----

/// The Chrome to start: the given path, BUN_CHROME_PATH, a browser on PATH, a usual install location, Playwright's cache.
function findChrome(given) {
    if (given) return given;
    if (process.env.BUN_CHROME_PATH) return process.env.BUN_CHROME_PATH;
    const fs = require('node/fs');
    const windows = process.platform === 'win32';
    const names = windows ? ['chrome', 'chromium', 'brave', 'msedge']
        : ['google-chrome-stable', 'google-chrome', 'chromium-browser', 'chromium', 'brave-browser', 'microsoft-edge', 'chrome'];
    for (const name of names) {
        const found = Bun.which(name);
        if (found) return found;
    }
    const home = require('node/os').homedir();
    const places = [];
    if (process.platform === 'darwin') {
        for (const root of ['/Applications', path.join(home, 'Applications')]) {
            for (const app of ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser']) places.push(`${root}/${app}.app/Contents/MacOS/${app}`);
        }
    } else if (windows) {
        for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]) {
            if (!root) continue;
            places.push(path.join(root, 'Google\\Chrome\\Application\\chrome.exe'), path.join(root, 'Chromium\\Application\\chrome.exe'),
                path.join(root, 'Microsoft\\Edge\\Application\\msedge.exe'), path.join(root, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'));
        }
    } else {
        for (const dir of ['/usr/bin', '/snap/bin']) for (const name of names) places.push(path.join(dir, name));
    }
    for (const p of places) if (fs.existsSync(p)) return p;
    // Playwright's chrome-headless-shell, the newest revision first.
    const cache = process.platform === 'darwin' ? path.join(home, 'Library/Caches/ms-playwright')
        : windows ? path.join(process.env.LOCALAPPDATA || home, 'ms-playwright') : path.join(home, '.cache/ms-playwright');
    let revisions = [];
    try { revisions = fs.readdirSync(cache).filter((d) => d.startsWith('chromium_headless_shell-')); } catch {}
    revisions.sort((a, b) => Number(b.slice(b.lastIndexOf('-') + 1)) - Number(a.slice(a.lastIndexOf('-') + 1)));
    for (const revision of revisions) {
        let inner = [];
        try { inner = fs.readdirSync(path.join(cache, revision)); } catch {}
        for (const dir of inner) {
            const p = path.join(cache, revision, dir, windows ? 'chrome-headless-shell.exe' : 'chrome-headless-shell');
            if (fs.existsSync(p)) return p;
        }
    }
    return null;
}

/// The DevTools endpoint of a browser that runs with remote debugging on, from the DevToolsActivePort file of a
/// profile directory (the port, then the path), or null.
function activePort(directory) {
    let text;
    try { text = require('node/fs').readFileSync(path.join(directory, 'DevToolsActivePort'), 'utf8'); } catch { return null; }
    const [port, where] = text.split('\n');
    if (!/^\d+$/.test(port) || !where) return null;
    return `ws://127.0.0.1:${port}${where.trim()}`;
}
/// The same for the usual profile directories of the Chrome family.
function runningBrowser() {
    const home = require('node/os').homedir();
    const dirs = process.platform === 'darwin'
        ? ['Google/Chrome', 'Chromium', 'Microsoft Edge', 'BraveSoftware/Brave-Browser'].map((d) => path.join(home, 'Library/Application Support', d))
        : process.platform === 'win32'
            ? ['Google\\Chrome', 'Chromium', 'Microsoft\\Edge', 'BraveSoftware\\Brave-Browser'].map((d) => path.join(process.env.LOCALAPPDATA || home, d, 'User Data'))
            : ['google-chrome', 'chromium', 'microsoft-edge', 'BraveSoftware/Brave-Browser'].map((d) => path.join(home, '.config', d));
    for (const dir of dirs) {
        const url = activePort(dir);
        if (url) return url;
    }
    return null;
}

let browser = null;  // the one browser of the process
let shmCount = 0;

class Browser {
    constructor(backend, dataStore) {
        this.dead = null;        // the error every later command gets, once the browser is gone
        this.nextId = 0;
        this.replies = new Map();   // command id -> (error, result)
        this.sessions = new Map();  // session id -> the view's state
        this.views = new Set();
        this.held = 0;
        this.pid = -1;
        this.tempDir = null;
        this.socket = null;
        this.queue = null;       // commands that wait for the WebSocket to open
        this.backend = backend;
        this.dataStore = dataStore;
        const connect = typeof backend.url === 'string' ? backend.url
            : backend.url === false || backend.path !== undefined || backend.argv !== undefined ? null : runningBrowser();
        if (connect !== null) this.connect(connect, typeof backend.url !== 'string');
        else this.spawn();
    }

    spawn() {
        const { backend, dataStore } = this;
        if (io.nonblock === undefined) throw makeError(Error, 'ERR_METHOD_NOT_IMPLEMENTED', 'Bun.WebView cannot start a browser on this platform yet; give backend.url of one that runs');
        const program = findChrome(backend.path);
        if (program === null) throw makeError(Error, 'ERR_DLOPEN_FAILED', kSpawnFailed);
        const fs = require('node/fs');
        let profile;
        if (dataStore !== null) {
            profile = path.resolve(dataStore);
        } else {
            profile = this.tempDir = fs.mkdtempSync(path.join(require('node/os').tmpdir(), '.pechka-chrome-'));
        }
        const argv = [program, '--user-data-dir=' + profile, '--remote-debugging-pipe', '--headless', '--no-first-run',
            '--no-default-browser-check', '--disable-gpu', '--disable-extensions', '--disable-background-networking',
            '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
            '--disable-ipc-flooding-protection', '--no-startup-window'];
        if (Array.isArray(backend.argv)) for (const a of backend.argv) argv.push(String(a));
        // The browser reads commands from its descriptor 3 and writes replies and events to 4.
        const down = io.pipe(), up = io.pipe();
        const r = io.spawn({
            argv, file: program, inheritEnv: true, stdio: [2, backend.stdout === 'inherit' ? 0 : 2, backend.stderr === 'inherit' ? 0 : 2],
            // (A session of its own: the browser's helpers are in its process group and end with it.)
            fds: [-1, -1, -1], extra: [down[0], up[1]], detached: true,
        }, (code, signal) => {
            this.pid = -1;
            this.fail(new Error(signal !== null ? 'Chrome killed by signal ' + signal : 'Chrome process closed the pipe'));
        });
        io.close(down[0]);
        io.close(up[1]);
        if (typeof r === 'number') {
            io.close(down[1]);
            io.close(up[0]);
            this.removeProfile();
            throw makeError(Error, 'ERR_DLOPEN_FAILED', kSpawnFailed);
        }
        this.pid = r.pid;
        this.out = down[1];
        this.in = up[0];
        io.nonblock(this.out);
        io.nonblock(this.in);
        // Neither the browser nor its pipe holds the loop: a pending operation of a view does (hold).
        io.childRef(r.pid, false);
        let parts = [];
        io.readStart(this.in, (chunk) => {
            if (chunk === null || typeof chunk === 'number') {
                this.fail(new Error('Chrome process closed the pipe'));
                return;
            }
            // A message ends with a zero byte.
            let from = 0;
            for (;;) {
                const end = chunk.indexOf(0, from);
                if (end < 0) break;
                let bytes = chunk.subarray(from, end);
                if (parts.length > 0) {
                    parts.push(bytes);
                    bytes = Buffer.concat(parts);
                    parts = [];
                }
                from = end + 1;
                this.receive(native.text.decodeUtf8(bytes));
                if (this.dead !== null) return;
            }
            if (from < chunk.length) parts.push(chunk.subarray(from));
        });
        io.readRef(this.in, false);
        onExit();
    }

    /// A browser that runs already. \`fallBack\`: found by itself (a stale file is possible), so start one if it does not answer.
    connect(url, fallBack) {
        this.queue = [];
        const socket = this.socket = new WebSocket(url);
        native.client.wsRef(socket._id, this.held > 0);
        let opened = false;
        socket.onopen = () => {
            opened = true;
            const queue = this.queue;
            this.queue = null;
            for (const text of queue) socket.send(text);
        };
        socket.onmessage = (event) => this.receive(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString());
        socket.onclose = (event) => {
            if (this.socket !== socket) return;
            this.socket = null;
            if (!opened && fallBack) {
                const queue = this.queue;
                this.queue = null;
                try { this.spawn(); } catch (e) { this.fail(e); return; }
                if (this.held > 0) io.readRef(this.in, true);
                for (const text of queue) io.write(this.out, text + '\0');
                return;
            }
            this.fail(new Error(`Chrome WebSocket closed (code ${event.code})`));
        };
        onExit();
    }

    /// One command; \`reply(error, result)\` when the browser answers or is gone.
    send(method, params, sessionId, reply) {
        if (this.dead !== null) {
            reply(this.dead);
            return;
        }
        const id = ++this.nextId;
        this.replies.set(id, reply);
        const message = sessionId === undefined ? { id, method, params } : { id, method, sessionId, params };
        const text = JSON.stringify(message);
        if (this.queue !== null) this.queue.push(text);
        else if (this.socket !== null) this.socket.send(text);
        else io.write(this.out, text + '\0');
    }

    receive(text) {
        const message = JSON.parse(text);
        if (message.id !== undefined) {
            const reply = this.replies.get(message.id);
            if (reply === undefined) return;
            this.replies.delete(message.id);
            if (message.error !== undefined) reply(new Error(message.error.message));
            else reply(null, message.result);
            return;
        }
        const s = this.sessions.get(message.sessionId);
        if (s !== undefined) onEvent(s, message.method, message.params);
    }

    /// While a view waits for the browser, the link to it holds the loop.
    hold() {
        if (this.held++ === 0) this.holdLoop(true);
    }
    release() {
        if (--this.held === 0) this.holdLoop(false);
    }
    holdLoop(on) {
        if (this.dead !== null) return;
        if (this.socket !== null) native.client.wsRef(this.socket._id, on);
        else if (this.in !== undefined) io.readRef(this.in, on);
    }

    /// The browser is gone: every command and every view's operations end with \`error\`.
    fail(error) {
        if (this.dead !== null) return;
        this.dead = error;
        if (browser === this) browser = null;
        if (this.in !== undefined) {
            io.close(this.in);
            io.close(this.out);
        }
        if (this.socket !== null) {
            const socket = this.socket;
            this.socket = null;
            try { socket.close(); } catch {}
        }
        if (this.pid > 0) io.kill(-this.pid, 9);
        this.removeProfile();
        const replies = [...this.replies.values()];
        this.replies.clear();
        for (const reply of replies) reply(error);
        for (const s of [...this.views]) failView(s, error);
    }

    /// Removes the profile of a browser that was started here. The browser's own children can still write for a moment
    /// after it is gone, so the removal is tried again until the directory stays away.
    removeProfile() {
        const dir = this.tempDir;
        if (dir === null) return;
        this.tempDir = null;
        const fs = require('node/fs');
        for (let i = 0; i < 50; i++) {
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
            Bun.sleepSync(2);
            if (!fs.existsSync(dir)) return;
        }
    }
}

let exitHooked = false;
/// No browser outlives the program.
function onExit() {
    if (exitHooked) return;
    exitHooked = true;
    process.on('exit', () => { if (browser !== null) browser.fail(new Error('Chrome process closed the pipe')); });
}

// ---- a view ----

const states = new WeakMap();  // WebView -> its state
function stateOf(view) {
    const s = states.get(view);
    if (s === undefined) throw new TypeError('Expected a WebView');
    return s;
}

/// A command in the view's session, as a promise.
function command(s, method, params) {
    return new Promise((resolve, reject) => {
        s.browser.send(method, params === undefined ? {} : params, s.sessionId, (error, result) => (error ? reject(error) : resolve(result)));
    });
}
function browserCommand(b, method, params) {
    return new Promise((resolve, reject) => b.send(method, params, undefined, (error, result) => (error ? reject(error) : resolve(result))));
}

/// The tab and its session.
async function open(s) {
    const b = s.browser;
    const target = await browserCommand(b, 'Target.createTarget', { url: 'about:blank', newWindow: true, width: s.width, height: s.height });
    s.targetId = target.targetId;
    const attached = await browserCommand(b, 'Target.attachToTarget', { targetId: s.targetId, flatten: true });
    if (s.closed) {
        b.send('Target.closeTarget', { targetId: s.targetId }, undefined, () => {});
        throw new Error('WebView closed');
    }
    s.sessionId = attached.sessionId;
    b.sessions.set(s.sessionId, s);
    await Promise.all([command(s, 'Page.enable'), command(s, 'Runtime.enable')]);
}

/// One operation of the view in its slot: a second one in the same slot is an error at once, not a wait. The promise
/// ends with the work's result, or with the error of a close or of the browser's end, whichever comes first.
function operation(view, name, slot, check, work) {
    const s = stateOf(view);
    if (s.closed) throw invalidState(`WebView.${name}: view is closed`);
    if (s.failed !== null) throw s.failed;
    if (s.slots[slot]) throw invalidState(kBusy[slot]);
    const input = check === undefined ? undefined : check(s);
    return start(s, slot, () => work(s, input));
}
const kBusy = {
    navigate: 'a navigation is already pending', evaluate: 'an evaluate() is already pending', screenshot: 'a screenshot() is already pending',
    cdp: 'a cdp() is already pending', simple: 'a simple operation is already pending',
};
function start(s, slot, work) {
    s.slots[slot] = true;
    s.browser.hold();
    const op = { resolve: null, reject: null, promise: null, done: false };
    op.promise = new Promise((resolve, reject) => { op.resolve = resolve; op.reject = reject; });
    s.ops.add(op);
    const finish = (error, value) => {
        if (op.done) return;
        op.done = true;
        s.ops.delete(op);
        s.slots[slot] = false;
        s.browser.release();
        if (error) op.reject(error);
        else op.resolve(value);
    };
    op.finish = finish;
    s.ready.then(work).then((value) => finish(null, value), (error) => finish(error));
    return op.promise;
}

/// Ends every pending operation of the view with \`error\`. Nothing reports such a rejection as unhandled.
function endOperations(s, error) {
    for (const op of [...s.ops]) {
        op.promise.catch(() => {});
        op.finish(error);
    }
    if (s.load !== null) {
        const load = s.load;
        s.load = null;
        load.reject(error);
    }
}
function failView(s, error) {
    s.failed = error;
    s.loading = false;
    s.browser.views.delete(s);
    // On a later turn, as Bun: a program that ended the browser itself sees the rejections after its own call returns.
    setImmediate(() => endOperations(s, error));
}

function call(fn, a, b) {
    try { fn(a, b); } catch (e) { internal.onUncaught(e); }
}

/// What the page reports. The view's own bookkeeping first, then the program's listeners for the event's name.
function onEvent(s, method, params) {
    switch (method) {
        case 'Page.frameNavigated':
            if (params.frame.parentId === undefined) {
                s.pendingUrl = params.frame.url + (params.frame.urlFragment || '');
                // A page from the back-forward cache has no load event.
                if (params.type === 'BackForwardCacheRestore') loaded(s);
            }
            break;
        case 'Page.navigatedWithinDocument':
            if (s.pendingUrl !== null || s.url !== '') s.url = s.pendingUrl = params.url;
            break;
        case 'Page.loadEventFired':
            loaded(s);
            break;
        case 'Runtime.consoleAPICalled':
            if (s.console !== null) toConsole(s, params);
            break;
    }
    const listeners = s.view[kListeners];
    if (listeners !== undefined && listeners.has(method)) {
        const { MessageEvent } = require('web/websocket');
        s.view.dispatchEvent(new MessageEvent(method, { data: params }));
    }
}

/// The main frame has loaded: the navigation that waits for it goes on; a navigation the page began itself is reported here.
function loaded(s) {
    if (s.load !== null) {
        const load = s.load;
        s.load = null;
        load.resolve();
        return;
    }
    settle(s).then(() => { if (!s.closed && s.onNavigated !== null) call(s.onNavigated, s.url, s.title); }, () => {});
}
/// The URL and the title of the page that has loaded.
async function settle(s) {
    const r = await command(s, 'Runtime.evaluate', { expression: 'document.title', returnByValue: true });
    if (s.pendingUrl !== null) s.url = s.pendingUrl;
    s.title = r.result !== undefined && typeof r.result.value === 'string' ? r.result.value : '';
}
function waitForLoad(s) {
    return new Promise((resolve, reject) => { s.load = { resolve, reject }; });
}

const kConsoleMethods = { warning: 'warn', startGroup: 'group', startGroupCollapsed: 'groupCollapsed', endGroup: 'groupEnd' };
/// A console call of the page: plain values as they are, anything else as the protocol describes it (a RemoteObject).
function toConsole(s, params) {
    const args = params.args.map((a) => {
        switch (a.type) {
            case 'string': case 'boolean': return a.value;
            case 'number': return a.unserializableValue !== undefined ? Number(a.unserializableValue) : a.value;
            case 'undefined': return undefined;
            default: return a;
        }
    });
    if (typeof s.console === 'function') {
        try { s.console(params.type, ...args); } catch (e) { internal.onUncaught(e); }
        return;
    }
    const method = kConsoleMethods[params.type] || params.type;
    const target = typeof s.console[method] === 'function' ? s.console[method] : s.console.log;
    target.apply(s.console, args);
}

/// The message of what a page-side script threw: an error's own message, or the thrown value as text.
function pageError(details) {
    const ex = details.exception;
    let message;
    if (ex === undefined) message = details.text;
    else if (typeof ex.description === 'string') {
        const stack = ex.description.indexOf('\n    at ');
        message = (stack < 0 ? ex.description : ex.description.slice(0, stack)).replace(/^[A-Za-z]*(?:Error|Exception): /, '');
    } else message = ex.value !== undefined ? String(ex.value) : details.text;
    return new Error(message);
}
/// Runs an expression in the page; its value by JSON, a promise awaited.
async function evaluateIn(s, expression) {
    const r = await command(s, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails !== undefined) throw pageError(r.exceptionDetails);
    return r.result.value;
}

// Page-side helpers. Each is called with its arguments written as JSON, so a selector is data and never code.
/// Waits until the element is there, has a size, lies in the viewport, has not moved for two frames and is the top
/// element at its center; gives the center.
const kActionable = String(async (selector, timeout) => {
    const deadline = performance.now() + timeout;
    const nextFrame = () => new Promise((resolve) => { requestAnimationFrame(resolve); setTimeout(resolve, 100); });
    let before = null, still = 0;
    for (;;) {
        const element = document.querySelector(selector);
        let box = null;
        if (element !== null) {
            const r = element.getBoundingClientRect();
            const x = r.left + r.width / 2, y = r.top + r.height / 2;
            if (r.width > 0 && r.height > 0 && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight) box = { left: r.left, top: r.top, width: r.width, height: r.height, x, y };
        }
        if (box !== null && before !== null && box.left === before.left && box.top === before.top && box.width === before.width && box.height === before.height) still++;
        else still = 0;
        before = box;
        if (box !== null && still >= 2) {
            const top = document.elementFromPoint(box.x, box.y);
            if (top === element || element.contains(top)) return [box.x, box.y];
        }
        if (performance.now() >= deadline) throw new Error("timeout waiting for '" + selector + "' to be actionable");
        await nextFrame();
    }
});
/// Waits until the element is there, then scrolls it into view.
const kScrollTo = String(async (selector, block, timeout) => {
    const deadline = performance.now() + timeout;
    for (;;) {
        const element = document.querySelector(selector);
        if (element !== null) {
            element.scrollIntoView({ block, behavior: 'instant' });
            return;
        }
        if (performance.now() >= deadline) throw new Error("timeout waiting for '" + selector + "'");
        await new Promise((resolve) => { requestAnimationFrame(resolve); setTimeout(resolve, 100); });
    }
});
const pageCall = (fn, ...args) => `(${fn})(${args.map((a) => JSON.stringify(a)).join(', ')})`;

// The protocol's modifier bits.
const kModifiers = { Alt: 1, Option: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Command: 4, Shift: 8 };
function modifierBits(options) {
    let bits = 0;
    if (options && Array.isArray(options.modifiers)) for (const m of options.modifiers) bits |= kModifiers[m] || 0;
    return bits;
}
// A named key: its key value, the text it types, its virtual key code.
const kKeys = {
    Enter: ['Enter', '\r', 13], Tab: ['Tab', '\t', 9], Space: [' ', ' ', 32], Backspace: ['Backspace', '', 8], Delete: ['Delete', '', 46],
    Escape: ['Escape', '', 27], ArrowLeft: ['ArrowLeft', '', 37], ArrowUp: ['ArrowUp', '', 38], ArrowRight: ['ArrowRight', '', 39],
    ArrowDown: ['ArrowDown', '', 40], Home: ['Home', '', 36], End: ['End', '', 35], PageUp: ['PageUp', '', 33], PageDown: ['PageDown', '', 34],
};
const waitTime = (options) => (options && typeof options.timeout === 'number' && options.timeout >= 0 ? options.timeout : 30000);
function sizeOf(name, value) {
    const n = typeof value === 'number' ? value : 0;
    if (!(n >= 1 && n <= 16384)) throw codes.ERR_OUT_OF_RANGE(name, '>= 1 and <= 16384', n);
    return Math.floor(n);
}
function stringArgument(name, value) {
    if (typeof value !== 'string') throw codes.ERR_INVALID_ARG_TYPE(name, 'string', value);
    return value;
}

/// A navigation in the history: \`step\` -1 back, 1 forward. Nothing happens at either end.
async function historyStep(s, step) {
    const history = await command(s, 'Page.getNavigationHistory');
    const entry = history.entries[history.currentIndex + step];
    if (entry === undefined) return;
    const load = waitForLoad(s);
    await command(s, 'Page.navigateToHistoryEntry', { entryId: entry.id });
    await finishNavigation(s, load);
}
/// After the browser took a navigation: the load, the new URL and title, then the program's callback.
async function finishNavigation(s, load) {
    await load;
    await settle(s);
    if (s.onNavigated !== null) call(s.onNavigated, s.url, s.title);
}
async function navigateTo(s, url) {
    s.loading = true;
    try {
        const load = waitForLoad(s);
        let r;
        try {
            r = await command(s, 'Page.navigate', { url });
            if (r.errorText) throw new Error(r.errorText);
        } catch (e) {
            s.load = null;
            if (!s.closed && s.failed === null && s.onNavigationFailed !== null) call(s.onNavigationFailed, e);
            throw e;
        }
        // A move inside the document (a fragment) loads nothing.
        if (r.loaderId === undefined) {
            s.load = null;
            await settle(s);
            if (s.onNavigated !== null) call(s.onNavigated, s.url, s.title);
        } else {
            await finishNavigation(s, load);
        }
        s.navigated = true;
    } finally {
        s.loading = false;
    }
}

class WebView extends EventTarget {
    constructor(options) {
        super();
        const o = options !== null && typeof options === 'object' ? options : {};
        const width = typeof o.width === 'number' ? sizeOf('width', o.width) : 800;
        const height = typeof o.height === 'number' ? sizeOf('height', o.height) : 600;
        if (o.headless === false) throw makeError(Error, 'ERR_METHOD_NOT_IMPLEMENTED', 'headless: false is not yet implemented');
        let backend = {};
        if (o.backend !== undefined && o.backend !== null) {
            let type = o.backend;
            if (typeof type === 'object') {
                backend = type;
                type = backend.type;
                if (typeof type !== 'string') throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'backend.type must be a string');
            }
            if (type === 'webkit') {
                throw makeError(Error, 'ERR_METHOD_NOT_IMPLEMENTED', process.platform === 'darwin'
                    ? 'Bun.WebView with backend "webkit" is not in pechka yet; use backend: "chrome"'
                    : 'Bun.WebView with backend "webkit" is only available on macOS; use backend: "chrome"');
            }
            if (type !== 'chrome') throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', 'backend.type must be "webkit" or "chrome"');
            if (typeof backend.url === 'string' && (backend.path !== undefined || backend.argv !== undefined)) {
                throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', 'backend.url (connect mode) cannot be combined with backend.path or backend.argv (spawn mode)');
            }
        }
        let dataStore = null;
        if (o.dataStore !== undefined && o.dataStore !== 'ephemeral') {
            if (o.dataStore === null || typeof o.dataStore !== 'object') throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', 'dataStore must be "ephemeral" or { directory: string }');
            if (typeof o.dataStore.directory !== 'string') throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'dataStore.directory must be a string');
            dataStore = o.dataStore.directory;
        }
        if (o.console !== undefined && typeof o.console !== 'function' && o.console !== globalThis.console) {
            throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'console must be globalThis.console or a function');
        }
        if (o.url !== undefined && typeof o.url !== 'string') throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'url must be a string');
        if (!Bun.isMainThread) throw invalidState('Bun.WebView with backend "chrome" can only be used on the main thread');
        // The first view starts or finds the browser; its options hold for the life of that browser.
        if (browser === null) browser = new Browser(backend, dataStore);
        const s = {
            view: this, browser, width, height, targetId: null, sessionId: undefined, ready: null,
            closed: false, failed: null, navigated: false,
            url: '', title: '', loading: false, pendingUrl: null, load: null,
            onNavigated: null, onNavigationFailed: null, console: o.console === undefined ? null : o.console,
            slots: { navigate: false, evaluate: false, screenshot: false, cdp: false, simple: false },
            ops: new Set(),
        };
        states.set(this, s);
        browser.views.add(s);
        s.ready = open(s);
        s.ready.catch(() => {});
        if (o.url !== undefined) {
            // The navigation's failure goes to onNavigationFailed only.
            s.loading = true;
            start(s, 'navigate', () => navigateTo(s, o.url)).catch(() => {});
        }
    }

    navigate(url) {
        return operation(this, 'navigate', 'navigate', (s) => {
            stringArgument('url', url);
            s.loading = true;
            return url;
        }, navigateTo);
    }
    evaluate(script) {
        return operation(this, 'evaluate', 'evaluate', () => stringArgument('script', script),
            (s, text) => evaluateIn(s, '(async()=>{return await (' + text + '\n)})()'));
    }
    screenshot() {
        const options = arguments[0];
        return operation(this, 'screenshot', 'screenshot', () => {
            const o = options !== null && typeof options === 'object' ? options : {};
            const format = o.format === undefined ? 'png' : o.format;
            if (format !== 'png' && format !== 'jpeg' && format !== 'webp') throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', 'format must be "png", "jpeg", or "webp"');
            const encoding = o.encoding === undefined ? 'blob' : o.encoding;
            if (encoding !== 'blob' && encoding !== 'buffer' && encoding !== 'base64' && encoding !== 'shmem') {
                throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', 'encoding must be "blob", "buffer", "base64", or "shmem"');
            }
            let quality = 80;
            if (typeof o.quality === 'number') {
                if (!(o.quality >= 0 && o.quality <= 100)) throw codes.ERR_OUT_OF_RANGE('quality', '>= 0 and <= 100', o.quality);
                quality = Math.floor(o.quality);
            }
            if (encoding === 'shmem' && process.platform !== 'linux') throw makeError(Error, 'ERR_METHOD_NOT_IMPLEMENTED', 'screenshot({ encoding: "shmem" }) is not in pechka on this platform yet');
            return { format, encoding, quality };
        }, async (s, { format, encoding, quality }) => {
            const r = await command(s, 'Page.captureScreenshot', format === 'png' ? { format } : { format, quality });
            if (encoding === 'base64') return r.data;
            const bytes = Buffer.from(r.data, 'base64');
            if (encoding === 'buffer') return bytes;
            if (encoding === 'blob') return new Blob([bytes], { type: 'image/' + format });
            // A shared-memory segment (on Linux a file of /dev/shm) that the reader unlinks.
            const name = `/bun-chrome-${process.pid}-${++shmCount}`;
            require('node/fs').writeFileSync('/dev/shm' + name, bytes, { mode: 0o600 });
            return { name, size: bytes.length };
        });
    }
    cdp(method) {
        const params = arguments[1];
        return operation(this, 'cdp', 'cdp', (s) => {
            stringArgument('method', method);
            if (params !== undefined && params !== null && typeof params !== 'object') throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'params must be a JSON-serializable object');
            if (!s.navigated) throw invalidState('WebView.cdp(): no session - await navigate() first');
        }, (s) => command(s, method, params === undefined || params === null ? {} : params));
    }
    click(target, second) {
        const third = arguments[2];
        return operation(this, 'click', 'simple', () => {
            const bySelector = typeof target === 'string';
            if (!bySelector && !(Number.isFinite(target) && Number.isFinite(second))) {
                throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'click() takes a selector, or the coordinates x and y as finite numbers');
            }
            const o = bySelector ? second : third;
            const button = o && (o.button === 'right' || o.button === 'middle') ? o.button : 'left';
            const clickCount = o && (o.clickCount === 2 || o.clickCount === 3) ? o.clickCount : 1;
            return { bySelector, button, clickCount, modifiers: modifierBits(o), timeout: waitTime(o) };
        }, async (s, { bySelector, button, clickCount, modifiers, timeout }) => {
            let x = target, y = second;
            if (bySelector) [x, y] = await evaluateIn(s, pageCall(kActionable, target, timeout));
            await command(s, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount, modifiers });
            await command(s, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount, modifiers });
        });
    }
    type(text) {
        return operation(this, 'type', 'simple', () => stringArgument('text', text), async (s) => { await command(s, 'Input.insertText', { text }); });
    }
    press(key) {
        const options = arguments[1];
        return operation(this, 'press', 'simple', () => {
            stringArgument('key', key);
            const named = kKeys[key];
            if (named === undefined && [...key].length !== 1) {
                throw invalidValue('key', 'must be a virtual key name (Enter, Tab, Escape, Arrow*, etc.) or a single character', key);
            }
            return { named: named || [key, key, 0], modifiers: modifierBits(options) };
        }, async (s, { named: [name, text, code], modifiers }) => {
            await command(s, 'Input.dispatchKeyEvent', { type: text === '' ? 'rawKeyDown' : 'keyDown', key: name, text, windowsVirtualKeyCode: code, modifiers });
            await command(s, 'Input.dispatchKeyEvent', { type: 'keyUp', key: name, windowsVirtualKeyCode: code, modifiers });
        });
    }
    scroll(dx, dy) {
        return operation(this, 'scroll', 'simple', () => {
            const x = Number(dx), y = Number(dy);
            if (!Number.isFinite(x)) throw invalidValue('dx/dy', 'must be finite', x);
            if (!Number.isFinite(y)) throw invalidValue('dx/dy', 'must be finite', y);
            return [x, y];
        }, async (s, [x, y]) => {
            // A wheel event at the middle of the viewport.
            await command(s, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: s.width / 2, y: s.height / 2, deltaX: x, deltaY: y });
        });
    }
    scrollTo(selector) {
        const options = arguments[1];
        return operation(this, 'scrollTo', 'simple', () => {
            stringArgument('selector', selector);
            const block = options && options.block !== undefined ? options.block : 'center';
            if (block !== 'start' && block !== 'center' && block !== 'end' && block !== 'nearest') {
                throw invalidValue('block', 'must be "start", "center", "end", or "nearest"', block);
            }
            return block;
        }, async (s, block) => { await evaluateIn(s, pageCall(kScrollTo, selector, block, waitTime(options))); });
    }
    resize(width, height) {
        return operation(this, 'resize', 'simple', () => [sizeOf('width', width), sizeOf('height', height)], async (s, [w, h]) => {
            await command(s, 'Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
            s.width = w;
            s.height = h;
        });
    }
    goBack() { return operation(this, 'goBack', 'navigate', undefined, (s) => historyStep(s, -1)); }
    goForward() { return operation(this, 'goForward', 'navigate', undefined, (s) => historyStep(s, 1)); }
    reload() {
        return operation(this, 'reload', 'navigate', undefined, async (s) => {
            const load = waitForLoad(s);
            await command(s, 'Page.reload');
            await finishNavigation(s, load);
        });
    }
    close() {
        const s = stateOf(this);
        if (s.closed) return;
        s.closed = true;
        s.loading = false;
        const b = s.browser;
        b.views.delete(s);
        if (s.sessionId !== undefined) b.sessions.delete(s.sessionId);
        if (s.targetId !== null && b.dead === null) b.send('Target.closeTarget', { targetId: s.targetId }, undefined, () => {});
        endOperations(s, new Error('WebView closed'));
    }
    get url() { return stateOf(this).url; }
    get title() { return stateOf(this).title; }
    get loading() { return stateOf(this).loading; }
    get onNavigated() { return stateOf(this).onNavigated; }
    set onNavigated(fn) { stateOf(this).onNavigated = typeof fn === 'function' ? fn : null; }
    get onNavigationFailed() { return stateOf(this).onNavigationFailed; }
    set onNavigationFailed(fn) { stateOf(this).onNavigationFailed = typeof fn === 'function' ? fn : null; }

    /// Ends the browser of the process; a later view starts a new one.
    static closeAll() {
        if (browser !== null) browser.fail(new Error('Chrome process closed the pipe'));
    }
}

// The members as Bun has them: enumerable, the constructor last.
const proto = WebView.prototype;
const kOrder = ['navigate', 'evaluate', 'screenshot', 'cdp', 'click', 'type', 'press', 'scroll', 'scrollTo', 'resize', 'goBack', 'goForward',
    'reload', 'close', 'url', 'title', 'loading', 'onNavigated', 'onNavigationFailed'];
const members = kOrder.map((name) => Object.getOwnPropertyDescriptor(proto, name));
for (const name of kOrder) delete proto[name];
delete proto.constructor;
kOrder.forEach((name, i) => Object.defineProperty(proto, name, { ...members[i], enumerable: true }));
Object.defineProperty(proto, 'constructor', { value: WebView, writable: true, enumerable: false, configurable: true });
Object.defineProperty(proto, Symbol.toStringTag, { value: 'WebView', configurable: true });
// (Functions of their own, named close, as in Bun.)
for (const symbol of [Symbol.dispose, Symbol.asyncDispose]) {
    Object.defineProperty(proto, symbol, { value: { close() { return proto.close.call(this); } }.close, writable: true, enumerable: true, configurable: true });
}

/// Bun shows the members of the prototype and of EventTarget.
if (internal.inspectForms === undefined) internal.inspectForms = new WeakMap();
internal.inspectForms.set(proto, (view) => {
    const shown = {};
    for (const name of kOrder) shown[name] = view[name];
    shown['[Symbol(Symbol.dispose)]'] = proto[Symbol.dispose];
    shown['[Symbol(Symbol.asyncDispose)]'] = proto[Symbol.asyncDispose];
    for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent']) shown[name] = view[name];
    return shown;
});

module.exports = { WebView };
