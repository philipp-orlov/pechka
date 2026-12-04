// node:wasi: a module made here that writes a line to stdout, reads its arguments and a file of a preopened folder,
// and exits with a code.
import { WASI } from 'node:wasi';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const leb = (n) => { const o = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return o; };
const section = (id, body) => [id, ...leb(body.length), ...body];
const vec = (items) => [...leb(items.length), ...items.flat()];
const name = (s) => [...leb(s.length), ...Buffer.from(s)];
const I32 = 0x7f, I64 = 0x7e;
const c = (n) => [0x41, ...sleb(n)];
function sleb(n) { const o = []; for (;;) { const b = n & 0x7f; n >>= 7; if ((n === 0 && !(b & 0x40)) || (n === -1 && (b & 0x40))) { o.push(b); return o; } o.push(b | 0x80); } }
const wasi = (field, type) => [...name('wasi_snapshot_preview1'), ...name(field), 0, type];
// types: 0 (i32 x4)->i32, 1 (i32)->(), 2 ()->(), 3 (i32,i32)->i32, 4 path_open
const types = vec([[0x60, 4, I32, I32, I32, I32, 1, I32], [0x60, 1, I32, 0], [0x60, 0, 0], [0x60, 2, I32, I32, 1, I32],
    [0x60, 9, I32, I32, I32, I32, I32, I64, I64, I32, I32, 1, I32]]);
const imports = vec([wasi('fd_write', 0), wasi('proc_exit', 1), wasi('args_sizes_get', 3), wasi('path_open', 4), wasi('fd_read', 0)]);
// memory: 0 iovec {ptr 64, len 11}; 8 written; 16 argc; 20 argv size; 24 opened fd; 32 iovec {ptr 128, len 32}; 40 read;
// 64 "hello wasi\n"; 96 "data.txt"
const start = [0,
    ...c(1), ...c(0), ...c(1), ...c(8), 0x10, 0, 0x1a,                        // fd_write(1, iov, 1, &written)
    ...c(16), ...c(20), 0x10, 2, 0x1a,                                        // args_sizes_get(&argc, &size)
    ...c(3), ...c(0), ...c(96), ...c(8), ...c(0), 0x42, 2, 0x42, 0, ...c(0), ...c(24), 0x10, 3, 0x1a,  // path_open(3, "data.txt")
    ...c(24), 0x28, 2, 0, ...c(32), ...c(1), ...c(40), 0x10, 4, 0x1a,         // fd_read(fd, iov2, 1, &read)
    ...c(1), ...c(32), ...c(1), ...c(8), 0x10, 0, 0x1a,                       // fd_write(1, iov2, 1, &written): the file's text
    ...c(16), 0x28, 2, 0, ...c(40), 0x28, 2, 0, 0x6a, 0x10, 1,                // proc_exit(argc + read)
    0x0b];
const data = vec([
    [0, ...c(0), 0x0b, ...leb(8), 64, 0, 0, 0, 11, 0, 0, 0],
    [0, ...c(32), 0x0b, ...leb(8), 128, 0, 0, 0, 32, 0, 0, 0],
    [0, ...c(64), 0x0b, ...name('hello wasi\n')],
    [0, ...c(96), 0x0b, ...name('data.txt')],
]);
const bytes = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...section(1, types), ...section(2, imports), ...section(3, vec([[2]])),
    ...section(5, vec([[0, 1]])), ...section(7, vec([[...name('memory'), 2, 0], [...name('_start'), 0, 5]])),
    ...section(10, vec([[...leb(start.length), ...start]])), ...section(11, data)]);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wasi-'));
fs.writeFileSync(path.join(dir, 'data.txt'), 'from a file\n');
const host = new WASI({ version: 'preview1', args: ['prog', 'one', 'two'], env: { A: '1' }, preopens: { '/sandbox': dir } });
const module = new WebAssembly.Module(bytes);
const instance = new WebAssembly.Instance(module, host.getImportObject());
const code = host.start(instance);
console.log('exit code', code, Object.keys(host.getImportObject()).join(), typeof host.wasiImport.fd_write);
try { host.start(instance); } catch (error) { console.log(error.constructor.name); }
try { new WASI({}); } catch (error) { console.log(error.constructor.name); }
fs.rmSync(dir, { recursive: true });
