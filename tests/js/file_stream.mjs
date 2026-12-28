import { writeFileSync, mkdtempSync, rmSync, readdirSync, existsSync } from 'node:fs'; import { tmpdir } from 'node:os';
// The stream of a Bun.file: its parts, slices, faults, and that no file is left open.
const d = mkdtempSync(tmpdir() + '/file-stream-'), F = d + '/a';
const all = async (s) => { const l = []; for await (const c of s) l.push(c); return l; };
const sizes = async (s) => (await all(s)).map((c) => c.length).reduce((a, b) => a + b, 0);
const fail = async (f) => { try { await f(); return 'no error'; } catch (e) { return [e.code, e.syscall, String(e.path).replace(d, '')].join(); } };
writeFileSync(F, '');
console.log((await all(Bun.file(F).stream())).length, await new Response(Bun.file(F).stream()).text() === '');
for (const n of [1, 1000, 65535, 65536, 65537, 200000, 131072]) {
  writeFileSync(F, 'abcdefghij'.repeat(20000).slice(0, n)); const l = await all(Bun.file(F).stream());
  console.log(n, Buffer.concat(l).length, Buffer.concat(l).toString() === 'abcdefghij'.repeat(20000).slice(0, n), l[0] instanceof Uint8Array, l[0].byteOffset);
}
for (const [a, b] of [[0, 5], [3, 9], [10, 10], [131070, 131080], [70000, 140000], [900000, 900010]]) console.log(a, b, (await new Response(Bun.file(F).slice(a, b).stream()).text()).length, (await new Response(Bun.file(F).slice(a, b).stream()).text()).slice(0, 5));
console.log(await fail(() => all(Bun.file(d + '/none').stream())), await fail(() => all(Bun.file(d).stream())));
const s = Bun.file(F).stream(), r = s.getReader(); const one = await r.read(); console.log(one.done, one.value.length > 0); await r.cancel(); console.log((await r.read()).done);
const s2 = Bun.file(F).stream().getReader(), p = s2.read(); await s2.cancel(); console.log((await p).done);
if (existsSync('/proc/self/maps')) { const t = await new Response(Bun.file('/proc/self/maps').stream()).text(); console.log(t.length > 5000, t.endsWith('\n')); } else console.log(true, true);
{ const r = Bun.file(F).stream().getReader({ mode: 'byob' }); const { value, done } = await r.read(new Uint8Array(10)); console.log(value.length, done, String.fromCharCode(...value)); await r.cancel(); }
await new Promise((r) => setTimeout(r, 20));
if (existsSync('/proc/self/fd')) { const { readlinkSync } = await import('node:fs'); console.log(readdirSync('/proc/self/fd').filter((f) => { try { return readlinkSync('/proc/self/fd/' + f).startsWith(d); } catch { return false; } }).length); } else console.log(0);
rmSync(d, { recursive: true });
// A pipe has no positions; many files at once are more than the loop's queue holds.
if (process.platform !== 'win32') {
  const p = Bun.spawn([process.execPath, '-e', 'let n = 0; for await (const c of Bun.stdin.stream()) n += c.length; console.log(n)'], { stdin: 'pipe', stdout: 'pipe' });
  p.stdin.write('x'.repeat(100000)); await p.stdin.flush(); p.stdin.write('end'); await p.stdin.end(); console.log(await p.stdout.text());
}
{ const { stat } = await import('node:fs/promises'); console.log((await Promise.all(Array.from({ length: 10000 }, () => stat('.')))).every((s) => s.isDirectory())); }
