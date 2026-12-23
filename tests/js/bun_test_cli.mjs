// The command line of `pechka test`, bunfig.toml, module mocks of packages, a DOM environment: a project in a temporary folder.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'pechka-test-cli-')));
const write = (files) => { for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text); } };
function run(dir, ...args) {
    const env = { ...process.env, ...(typeof args[0] === 'object' ? args.shift() : {}) };
    for (const k of ['CLAUDECODE', 'AGENT', 'REPL_ID', 'CI', 'GITHUB_ACTIONS', 'NODE_ENV', 'TZ']) delete env[k];
    const r = spawnSync(process.execPath, ['test', ...args], { cwd: join(root, dir), env, encoding: 'utf8' });
    const clean = (s) => s.replaceAll(root, '<root>').replace(/ \[[\d.]+ms\]/g, '').replace(/^pechka test v\S+ \(bun:test\)/m, 'pechka test');
    let text = clean(r.stdout + r.stderr);
    // (Files that run at the same time are printed as they finish: here always b first.)
    if (args[0] === '--parallel=2') text = text.replace(/(\na\.test\.js:\n(?:\(.*\n)*)(\nb\.test\.js:\n)/, '$2$1');
    console.log(`--- ${dir}: pechka test ${args.join(' ')}\n${text}exit ${r.status}`);
}

write({
    'flags/a.test.js': `import { test, expect, describe } from 'bun:test';
globalThis.count = (globalThis.count || 0) + 1;
test('own global', () => { expect(count).toBe(1); });
describe('block', () => { test('nested', () => {}); test.skip('skipped', () => {}); test.todo('to do'); });`,
    'flags/b.test.js': `globalThis.count = (globalThis.count || 0) + 1;
test('own global', () => { expect(count).toBe(1); });
let n = 0;
test('flaky', () => { if (n++ < 1) throw new Error('first time'); }, { retry: 1 });`,
    'flags/list.txt': './b.test.js\n',
});
run('flags');
run('flags', '--isolate');
run('flags', '--isolate=modules', './a.test.js', './b.test.js');
run('flags', '--parallel=2', '--no-isolate', '-t', 'nested');
run('flags', '--files-from=list.txt', '--only-failures');
run('flags', '--shard=2/2');
run('flags', '--dots', 'a.test');
run('flags', '--bail', '--rerun-each=2', 'a.test');
run('flags', '-t', 'nothing');
run('flags', 'nothing');
run('flags', '--reporter=junit', '--reporter-outfile=out/r.xml', '--reporter-junit-suites=flat', '--isolate', '-t', 'flaky|nested');
console.log(readFileSync(join(root, 'flags/out/r.xml'), 'utf8').replace(/(time|timestamp|hostname)="[^"]*"/g, '$1=""').replace(/ {4}<properties>[^]*?<\/properties>\n/g, ''));

write({
    'config/bunfig.toml': `preload = ["./one.js"]
[test]
preload = ["./two.js"]
timeout = 300
globals = "vitest"
pathIgnorePatterns = ["ignored/**"]
restoreMocks = true
unstubEnvs = true
`,
    'config/one.js': 'globalThis.one = 1;',
    'config/two.js': `import { mock, beforeAll, afterAll } from 'bun:test';
globalThis.two = one + 1; mock.module('./dep.js', () => ({ dep: 'from preload' }));
beforeAll(() => { console.log('before all files'); }); afterAll(() => { console.log('after all files'); });`,
    'config/dep.js': `export const dep = 'real';`,
    'config/ignored/x.test.js': `throw new Error('ignored')`,
    'config/a.test.js': `import { dep } from './dep.js';
const o = { f: () => 1 };
test('preloaded', () => { expect([two, dep, typeof jest, typeof suite]).toEqual([2, 'from preload', 'undefined', 'function']); });
test('spy', () => { vi.spyOn(o, 'f').mockReturnValue(2); vi.stubEnv('STUB', '1'); expect(o.f()).toBe(2); });
test('no spy', () => { expect(o.f()).toBe(1); expect(process.env.STUB).toBeUndefined(); });
test('environment', () => { expect([process.env.NODE_ENV, new Date(0).getHours(), import.meta.env.MODE, import.meta.env.DEV]).toEqual(['test', 0, 'test', true]); });
test('slow', async () => { await new Promise((r) => setTimeout(r, 5000)); });`,
    'config/b.test.js': `import { dep } from './dep.js'; test('still mocked', () => { expect(dep).toBe('from preload'); });`,
    'config/c.test.js': `await new Promise(() => {});`,
});
run('config');

write({
    'mocks/node_modules/pkg/index.js': `module.exports = () => 'real pkg';`,
    'mocks/node_modules/user/index.js': `const pkg = require('pkg'); exports.viaPkg = () => pkg();`,
    'mocks/node_modules/esm/package.json': '{"name":"esm","type":"module","exports":"./i.js"}',
    'mocks/node_modules/esm/i.js': 'export const e = 1; export default 2;',
    'mocks/__mocks__/esm.js': `export const e = 'from __mocks__'; export default 'the default';`,
    'mocks/setup.js': `import { vi } from 'bun:test'; vi.mock('./star.js', () => ({ q: 'helper' }));`,
    'mocks/star.js': 'export const q = 9;',
    'mocks/a.test.js': `import pkg from 'pkg';
import { viaPkg } from 'user';
import { test, expect, vi } from 'vitest';
import other, { e } from 'esm';
import './setup.js';
import { q } from './star.js';
vi.mock('pkg', () => ({ default: () => 'mocked' })); // "vi.mock('x')" in a comment
vi.mock('esm');
vi.mock('not-installed', () => ({ a: 1 }));
test('vi mocks a package for the program only', () => { expect([pkg(), viaPkg(), other, e, q]).toEqual(['mocked', 'real pkg', 'the default', 'from __mocks__', 'helper']); });
test('a module that does not exist', async () => { expect((await import('not-installed')).a).toBe(1); });
test('lines stay', () => { expect(new Error().stack).toContain(':12:'); });
test('a factory that fails', async () => { vi.doMock('./star.js', () => { throw new Error('x'); }); await expect(import('./star.js')).rejects.toThrow('error when mocking a module'); });`,
    'mocks/b.test.cjs': `const { test, expect, jest } = require('@jest/globals');
const pkg = require('pkg'), { viaPkg } = require('user');
jest.mock('pkg', () => jest.fn(() => 'jest mock'));
test('jest mocks it for all', () => { expect([pkg(), viaPkg(), require('./star.js').q]).toEqual(['jest mock', 'jest mock', 9]); });`,
});
run('mocks');

// (A package that looks like happy-dom: the real one is not installed here.)
write({
    'dom/node_modules/happy-dom/index.js': `class Element {} class HTMLElement extends Element {}
exports.Window = class Window { constructor(o) { this.location = { href: o.url }; this.document = { body: new HTMLElement() }; } get HTMLElement() { return HTMLElement; } getName() { return this.location.href; } };`,
    'dom/a.test.js': `// @vitest-environment happy-dom
// @vitest-environment-options { "url": "https://a.b/" }
test('a window', () => { expect(document.body instanceof HTMLElement).toBe(true); expect(window).toBe(globalThis); expect(getName()).toBe('https://a.b/'); });`,
    'dom/b.test.js': `test('no window', () => { expect(typeof document).toBe('undefined'); });`,
    'dom/c.test.js': `/** @jest-environment jsdom */
test('without the package', () => { expect(typeof document).toBe('undefined'); });`,
});
run('dom');
run('dom', '--environment=jsdom', 'b.test');

write({
    'crash/a.test.js': `test('ends the process', () => { process.kill(process.pid, 'SIGKILL'); });`,
    'crash/b.test.js': `test('goes on', () => {});`,
    'crash/c.test.js': `test('late error', async () => { setTimeout(() => { throw new Error('late'); }, 1); await Bun.sleep(1e4); });
test('rejection', () => { Promise.reject(new Error('lost')); });
test('after it', () => {});`,
});
run('crash', '--isolate');
run('crash', '--nope');
rmSync(root, { recursive: true });
