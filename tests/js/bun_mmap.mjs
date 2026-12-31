// Bun.mmap: the file itself as bytes, not a copy of it.
import { writeFileSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'pechka-mmap-')), f = join(dir, 'f'), empty = join(dir, 'empty');
const t = (name, run) => { try { console.log(name, run()); } catch (e) { console.log(name, e.name, e.code, e.message.replace(dir, '<dir>')); } };
writeFileSync(f, 'hello world');
writeFileSync(empty, '');
t('plain', () => Bun.mmap(f));
t('part', () => Bun.mmap(f, { offset: 3, size: 4 }));
t('size past the end', () => Bun.mmap(f, { size: 4000 }).length);
t('no path', () => Bun.mmap(5));
t('no options', () => Bun.mmap(f, 5));
t('offset', () => Bun.mmap(f, { offset: -1 }));
t('missing', () => Bun.mmap(join(dir, 'no')));
t('empty', () => Bun.mmap(empty));
const shared = Bun.mmap(f), own = Bun.mmap(f, { shared: false });
shared[0] = 72;
own[1] = 69;
t('file', () => readFileSync(f, 'utf8') + ' ' + String.fromCharCode(shared[1], own[1]));

// 16 MiB; and views let go of their files.
const large = new Uint8Array(16 << 20);
for (let i = 0; i < large.length; i += 4096) large[i] = i >> 12;
writeFileSync(f, large);
const m = Bun.mmap(f);
let same = m.length === large.length;
for (let i = 0; i < m.length; i += 4096) same = same && m[i] === (i >> 12 & 255);
t('large', () => same);
t('a page in the middle', () => Bun.mmap(f, { offset: 4096 * 77, size: 1 })[0]);
for (let i = 0; i < 2000; i++) Bun.mmap(f)[5];
rmSync(dir, { recursive: true });
