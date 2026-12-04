// The names a module lists are Bun's: no helper of pechka's own among them.
import * as zlib from 'node:zlib';
import * as cp from 'node:child_process';
import * as readline from 'node:readline';
import * as cons from 'node:console';
import * as timers from 'node:timers';
import * as events from 'node:events';
import * as stream from 'node:stream';
import * as tls from 'node:tls';
const names = (ns) => Object.keys(ns).filter((k) => k !== 'default').sort().join(' ');
console.log('zlib', names(zlib));
console.log('zlib own', zlib.default.Z_OK, zlib.default.Z_BEST_COMPRESSION, JSON.stringify(Object.getOwnPropertyDescriptor(zlib.default, 'Z_SYNC_FLUSH')));
console.log('zlib codes', JSON.stringify(zlib.codes));
console.log('zlib constants', Object.keys(zlib.constants).filter((k) => k !== 'ZLIB_VERNUM').sort().map((k) => k + '=' + zlib.constants[k]).join(' '));
console.log('child_process', names(cp));
console.log('readline', names(readline), readline.promises.Interface.name, typeof readline.promises.createInterface);
console.log('console', names(cons).split(' ').filter((k) => !['record', 'recordEnd', 'screenshot', 'takeHeapSnapshot'].includes(k)).join(' '));
console.log('timers', names(timers));
console.log('events', names(events).replace(' prototype', ''));
console.log('stream', names(stream));
console.log('tls', names(tls).replace(' setDefaultCACertificates', ''));
console.log(cons.default.write('written ', new Uint8Array([98, 121, 116, 101, 115, 10])));
try { cons.default.write(5); } catch (e) { console.log(e.code, e.message); }
