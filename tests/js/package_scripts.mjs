// package.json scripts and package binaries as Bun runs them: run <script> with pre and post scripts, the arguments
// after it, node_modules/.bin on PATH, a failing script's code and message, a name that is neither a file nor a
// script, and x <bin> from node_modules/.bin. The expected output is Bun 1.4.5's.
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

// On Windows cmd runs a script: it writes a variable %name%, a binary is a .cmd, and echo keeps an argument's quotes.
const win = process.platform === 'win32';
const v = (name) => (win ? `%${name}%` : `$${name}`);
const dir = mkdtempSync(join(tmpdir(), 'package-scripts-'));
mkdirSync(join(dir, 'node_modules', '.bin'), { recursive: true });
const tool = join(dir, 'node_modules', '.bin', win ? 'mytool.cmd' : 'mytool');
writeFileSync(tool, win ? '@echo mytool: %*\r\n' : '#!/bin/sh\necho "mytool: $@"\n');
chmodSync(tool, 0o755);
writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'scripts-test', version: '1.2.3',
    scripts: { prehello: 'echo pre', hello: 'echo hello', posthello: `echo post ${v('npm_lifecycle_event')}`, tool: 'mytool from-script', fail: 'exit 3', name: `echo ${v('npm_package_name')} ${v('npm_package_version')}` },
}));
const run = (...args) => {
    const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8' });
    console.log('>', args.join(' '), '| exit', r.status);
    let { stdout, stderr } = r;
    if (win) {
        stdout = stdout.replace(/\r/g, '').replace(/^hello a "b c"$/m, 'hello a b c');
        stderr = stderr.replace(/\r/g, '').replace(/%(\w+)%/g, '$$$1');
    }
    console.log((stdout + stderr).trim());
};
run('run', 'hello', 'a', 'b c');
run('hello');
run('run', 'tool');
run('run', 'name');
run('run', 'fail');
run('run', 'nope');
run('x', 'mytool', '1', '2');
rmSync(dir, { recursive: true, force: true });
