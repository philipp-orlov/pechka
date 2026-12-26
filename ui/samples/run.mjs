// Runs each sample of the site with pechka and compares its output with the .out file that the site shows.
// usage: pechka samples/run.mjs path/to/pechka [--write]     (--write makes the .out files again)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const pechka = resolve(process.argv[2] ?? 'pechka');
const write = process.argv.includes('--write');
const cwd = import.meta.dirname;

// These need a server, a browser or the user's keychain. Their types are checked, and nothing more.
const typesOnly = ['postgres', 'redis', 's3', 'secrets', 'webview'];
const programs = [
  'archive.ts', 'build.ts', 'cron.ts', 'express.ts', 'ffi.ts', 'files.ts', 'formats.ts', 'html.ts', 'image.ts', 'intl.ts',
  'markdown.ts', 'password.ts', 'react.tsx', 'rewriter.ts', 'run.ts', 'serve.ts', 'shell.ts', 'sockets.ts', 'spawn.ts',
  'sqlite.ts', 'wasm.ts', 'websocket.ts', 'workers.ts',
];
const commands = [
  ...programs.map(file => [file.replace(/\.\w+$/, ''), [file]]),
  ['test', ['test', './basket.test.ts']],
  ['check', ['check', 'check.ts']],
];

// A clean environment: inside a coding agent, `check` and `test` print another form.
const env = { PATH: process.env.PATH, HOME: process.env.HOME, TZ: 'UTC', LANG: 'en_US.UTF-8' };
const run = args => {
  const r = spawnSync(pechka, args, { cwd, env, encoding: 'utf8', timeout: 30_000 });
  return (r.stdout + r.stderr).replace(/\[\d+(\.\d+)?ms\]/g, '[time]').trim() + '\n';
};

let failed = 0;
for (const [name, args] of commands) {
  const out = resolve(cwd, `${name}.out`);
  const actual = run(args);
  if (write) writeFileSync(out, actual);
  else if (!existsSync(out) || readFileSync(out, 'utf8') !== actual) {
    failed++;
    console.error(`FAIL ${name}\n${actual}`);
  }
}
const types = run(['check', '-p', '.']);
if (types.includes('error TS')) {
  failed++;
  console.error(types);
}
console.log(`${commands.length} samples run, ${typesOnly.length} more with their types checked, ${failed} failed`);
process.exit(failed ? 1 : 0);
