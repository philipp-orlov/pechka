// The built-in modules keep the globals that they use: a program that takes them away has its modules all the same.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'globals-')), later = join(dir, 'later.mjs'), { log } = console;
writeFileSync(later, `import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import util from 'node:util'; import http from 'node:http';
import { createHash } from 'node:crypto'; import { EventEmitter } from 'node:events'; import { Readable } from 'node:stream'; import url from 'node:url'; import zlib from 'node:zlib';
export const text = [path.basename(fs.realpathSync(import.meta.path)), typeof os.cpus().length, util.inspect({ a: [1, 'x'] }), typeof http.createServer().listen, createHash('md5').update('x').digest('hex'),
    new EventEmitter().listenerCount('x'), Readable.from(['a']) instanceof Readable, url.fileURLToPath('file:///a%20b'), zlib.gunzipSync(zlib.gzipSync('zipped')).toString(), typeof process, typeof Buffer].join(' ');`);
for (const name of ['process', 'Buffer', 'Promise', 'Map', 'URL', 'Error', 'Object', 'setTimeout', 'Array', 'Symbol', 'TypeError', 'Uint8Array', 'JSON', 'Headers', 'Response', 'Blob',
    'TextDecoder', 'ReadableStream', 'console', 'Math', 'Date', 'Reflect', 'queueMicrotask', 'fetch', 'Set', 'WeakMap', 'String', 'Number']) globalThis[name] = undefined;
const { text } = await import(later);
log(text);
rmSync(dir, { recursive: true });
