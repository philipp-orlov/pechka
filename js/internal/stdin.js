// process.stdin: reads fd 0 on the pool while something listens, as a minimal readable stream.
'use strict';

const EventEmitter = require('node/events');

function makeStdin() {
    const s = new EventEmitter();
    s.fd = 0;
    s.isTTY = native.isatty(0);
    s.readable = true;
    let flowing = false, reading = false, ended = false, encoding = null, refed = false;
    const buffered = [];
    const pump = () => {
        if (reading || ended || !flowing) return;
        reading = true;
        if (!refed) { native.ref(); refed = true; }
        const buf = Buffer.allocUnsafeSlow(65536);
        native.fs.read(0, buf, 0, buf.length, null, (err, n) => {
            reading = false;
            if (err !== null && err !== undefined) {
                release();
                s.emit('error', require('internal/errors').uvException(err, 'read'));
                return;
            }
            if (n === 0) {
                ended = true;
                release();
                s.readable = false;
                s.emit('end');
                s.emit('close');
                return;
            }
            const chunk = buf.subarray(0, n);
            s.emit('data', encoding ? chunk.toString(encoding) : chunk);
            pump();
        });
    };
    const release = () => { if (refed) { native.unref(); refed = false; } };
    s.setEncoding = (enc) => { encoding = enc || 'utf8'; return s; };
    s.resume = () => { flowing = true; pump(); return s; };
    s.pause = () => { flowing = false; release(); return s; };
    s.isPaused = () => !flowing;
    s.setRawMode = () => s;
    s.ref = () => s;
    s.unref = () => { release(); return s; };
    s.on('newListener', (event) => { if (event === 'data' || event === 'readable' || event === 'end') process.nextTick(s.resume); });
    s.read = () => (buffered.length ? buffered.shift() : null);
    s.pipe = (dest) => {
        s.on('data', (c) => dest.write(c));
        s.on('end', () => { if (dest !== process.stdout && dest !== process.stderr && dest.end) dest.end(); });
        s.resume();
        return dest;
    };
    s[Symbol.asyncIterator] = async function* () {
        const queue = [];
        let wake = null, done = false;
        s.on('data', (c) => { queue.push(c); if (wake) { wake(); wake = null; } });
        s.on('end', () => { done = true; if (wake) { wake(); wake = null; } });
        for (;;) {
            if (queue.length) { yield queue.shift(); continue; }
            if (done) return;
            await new Promise((r) => { wake = r; });
        }
    };
    return s;
}

module.exports = { makeStdin };
