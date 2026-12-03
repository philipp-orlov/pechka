// Bun.$: quoting, interpolation (a value is one word, an array several, nothing in them expands), pipes, && || ;,
// redirects to files and from a Buffer, cd, env, $VAR, NAME=value, quiet, nothrow, ShellError, text, json, lines.
// Bun 1.3.0 prints the same but for 'err' (its echo ignores 1>&2).
import { $ } from 'bun';
import { tmpdir } from 'node:os';
// (Windows has no /tmp: the system's temporary folder stands for it.)
const tmp = process.platform === 'win32' ? tmpdir() : '/tmp';
const name = "a b'c";
console.log(JSON.stringify(await $`echo hello ${name}`.text()));
console.log(JSON.stringify(await $`echo ${['x y', 'z']} | tr a-z A-Z`.text()));
const r = await $`echo out; echo err 1>&2`.quiet();
console.log(r.exitCode, JSON.stringify(r.stdout.toString()), JSON.stringify(r.stderr.toString()));
console.log(await $`printf '{"a":[1,2]}'`.json());
console.log(await Array.fromAsync($`printf 'l1\nl2\n'`.lines()));
try { await $`false`.quiet(); } catch (e) { console.log(e.constructor.name, e.exitCode, e.message); }
console.log((await $`exit 3`.nothrow().quiet()).exitCode);
console.log(JSON.stringify(await $`echo one && echo two || echo three; echo four`.text()));
console.log(JSON.stringify(await $`false || echo fallback`.text()));
await $`echo written > out.txt && echo more >> out.txt`;
console.log(JSON.stringify(await $`cat < out.txt`.text()));
console.log(JSON.stringify((await $`pwd`.cwd(tmp).text()).replace(tmp, '/tmp')));
console.log(JSON.stringify(await $`echo $FOO-$HOME_NOT_SET-end`.env({ FOO: 'bar' }).text()));
console.log(JSON.stringify(await $`FOO=inline sh -c 'echo $FOO'`.text()));
console.log(JSON.stringify((await $`cd ${tmp} && pwd`.text()).replace(tmp, '/tmp')));
console.log(JSON.stringify($.escape("it's $HOME")));
console.log(JSON.stringify(await $`echo ${'$(rm -rf /)'} ${1 + 1}`.text()));
console.log(JSON.stringify(await $`echo "double $FOO" 'single $FOO'`.env({ FOO: 'v' }).text()));
const buf = Buffer.from('piped in\n');
console.log(JSON.stringify(await $`cat < ${buf}`.text()));
console.log(typeof $`echo`.then, (await $`echo x`).stdout instanceof Buffer);
await $`rm out.txt`;
