// node:test under the test runner (fixtures/node_test/sample.test.mjs), and outside it.
import { spawnSync } from 'node:child_process';
import test, { describe, it, suite, before, after, beforeEach, afterEach, mock, run, snapshot, getTestContext } from 'node:test';
import * as all from 'node:test';

const r = spawnSync(process.execPath, ['test', './fixtures/node_test/sample.test.mjs'], { encoding: 'utf8' });
console.log(r.stdout.replace(/^\w+ test v.*\n/, '').trimEnd());
// What the runner writes: the failures by their names and messages, and the counts.
console.log(r.stderr.split('\n').filter((l) => /^(\(fail\)|error: | *\d+ (pass|fail|skip|todo)|Ran )/.test(l)).map((l) => l.replace(/ \[[\d.]+ms\]/, '')).join('\n'));
console.log('status', r.status);

console.log(Object.keys(all).sort().join(' '));
const T = (label, f) => { try { console.log(label, typeof f()); } catch (e) { console.log(label, 'throws', e.constructor.name, e.message); } };
T('test', () => test('x', () => {}));
T('it', () => it('x', () => {}));
T('describe', () => describe('x', () => {}));
T('suite', () => suite('x', () => {}));
T('before', () => before(() => {}));
T('after', () => after(() => {}));
T('beforeEach', () => beforeEach(() => {}));
T('afterEach', () => afterEach(() => {}));
T('test.skip', () => test.skip('x', () => {}));
T('test.todo', () => test.todo('x'));
T('test.only', () => test.only('x', () => {}));
T('describe.skip', () => describe.skip('x', () => {}));
T('mock.fn', () => mock.fn(() => 1)());
T('getTestContext', () => getTestContext());
T('run', () => { try { run(); } catch (e) { return e.code; } });
T('snapshot', () => { try { snapshot.setResolveSnapshotPath(() => ''); } catch (e) { return e.code; } });
