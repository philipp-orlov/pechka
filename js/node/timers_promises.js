// node:timers/promises.
'use strict';
const t = require('internal/timers');

function abortError(signal) {
    const e = new Error('The operation was aborted');
    e.name = 'AbortError';
    e.code = 'ABORT_ERR';
    if (signal && signal.reason !== undefined) e.cause = signal.reason;
    return e;
}

function setTimeout(delay, value, options = {}) {
    const { signal, ref = true } = options;
    if (signal && signal.aborted) return Promise.reject(abortError(signal));
    return new Promise((resolve, reject) => {
        const timer = t.setTimeout(() => {
            if (signal) signal.removeEventListener('abort', onAbort);
            resolve(value);
        }, delay);
        if (!ref) timer.unref();
        const onAbort = () => { t.clearTimeout(timer); reject(abortError(signal)); };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
}
function setImmediate(value, options = {}) {
    const { signal, ref = true } = options;
    if (signal && signal.aborted) return Promise.reject(abortError(signal));
    return new Promise((resolve, reject) => {
        const im = t.setImmediate(() => {
            if (signal) signal.removeEventListener('abort', onAbort);
            resolve(value);
        });
        if (!ref) im.unref();
        const onAbort = () => { t.clearImmediate(im); reject(abortError(signal)); };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
}
async function* setInterval(delay, value, options = {}) {
    const { signal, ref = true } = options;
    if (signal && signal.aborted) throw abortError(signal);
    let pending = 0;
    let wake = null;
    const timer = t.setInterval(() => {
        pending++;
        if (wake) { wake(); wake = null; }
    }, delay);
    if (!ref) timer.unref();
    let aborted = false;
    const onAbort = () => { aborted = true; if (wake) { wake(); wake = null; } };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
        for (;;) {
            if (pending === 0) await new Promise((r) => { wake = r; });
            if (aborted) throw abortError(signal);
            pending--;
            yield value;
        }
    } finally {
        t.clearInterval(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
    }
}
const scheduler = {
    wait: (delay, options) => setTimeout(delay, undefined, options),
    yield: () => setImmediate(),
};
module.exports = { setTimeout, setImmediate, setInterval, scheduler };
