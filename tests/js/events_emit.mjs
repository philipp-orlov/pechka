// EventEmitter.emit: listeners get all arguments, also when compiled; errors nobody hears; captured rejections.
import { EventEmitter, errorMonitor } from 'node:events';

const e = new EventEmitter();
const seen = [];
let sum = 0;
e.on('one', function (...a) { sum += a.length; if (this !== e) throw new Error('this'); });
e.on('two', (a, b) => { sum += a; });
e.on('two', (a, b) => { sum += b; });
for (let i = 0; i < 20000; i++) {
    e.emit('one');
    e.emit('one', i);
    e.emit('one', i, 1, 2);
    e.emit('two', i & 3, 1);
    e.emit('none', i);
}
console.log(sum, e.emit('one', 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12), sum, e.emit('none'));

// A listener that removes another one while the event is on its way.
const f = new EventEmitter();
const second = () => seen.push('second');
f.on('x', () => { seen.push('first'); f.off('x', second); });
f.on('x', second);
f.emit('x'); f.emit('x');
console.log(seen.join());

function emitting(...a) { try { f.emit('error', ...a); } catch (err) { return err; } }
const own = new TypeError('mine');
console.log(emitting(own) === own);
for (const a of [[], ['text'], [undefined], [{ toString: () => 'obj' }]]) {
    const err = emitting(...a);
    console.log(err.name, err.code, err.message, err.context === a[0], /emit/.test(err.stack.split('\n')[1]), /unhandled/i.test(err.stack.split('\n')[1]));
}
f.on(errorMonitor, (...a) => console.log('monitor', ...a));
console.log(emitting('a', 'b').message);

const c = new EventEmitter({ captureRejections: true });
c.on('go', async (a) => { throw new Error('late ' + a); });
c.on('error', (err) => console.log('caught', err.message));
c.emit('go', 5, 6);
const s = new EventEmitter({ captureRejections: true });
s[Symbol.for('nodejs.rejection')] = (err, type, ...args) => console.log(err.message, type, args.join());
s.on('go', async () => { throw new Error('own'); });
s.emit('go', 5, 6);
