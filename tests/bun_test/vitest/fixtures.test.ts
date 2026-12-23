// test.extend and the hooks of vitest: fixtures, cleanups, the order around a test, retry, for and each.
import { test as base, describe, expect, afterAll, beforeAll, beforeEach, afterEach, aroundEach, aroundAll, onTestFinished, onTestFailed, vi } from 'vitest';
const log: string[] = [];
const test = base.extend<{ db: { id: number }; user: string; auto: void; plain: number }>({
  plain: 5,
  db: async ({}, use) => { log.push('db up'); await use({ id: 1 }); log.push('db down'); },
  user: async ({ db }, use) => { log.push('user up'); await use('u' + db.id); log.push('user down'); },
  auto: [async ({}, use) => { log.push('auto'); await use(); }, { auto: true }],
});
describe('fixtures', () => {
  test('a fixture and what it needs', ({ user, plain }) => { log.push('test'); expect(user).toBe('u1'); expect(plain).toBe(5); });
  test('only what is asked for', () => { expect(log).toEqual(['auto', 'db up', 'user up', 'test', 'user down', 'db down', 'auto']); });
  const builder = base.extend('port', { scope: 'file' }, async ({}, { onCleanup }) => { onCleanup(() => { log.push('port down'); }); return 80; }).extend('url', ({ port }) => `http://x:${port}`);
  builder('the builder form', ({ url, port }) => { expect(url).toBe('http://x:80'); expect(port).toBe(80); });
  builder('a file fixture stays', ({ port }) => { expect(port).toBe(80); expect(log).not.toContain('port down'); });
  describe('override', () => {
    test.override({ plain: 9 });
    test('in this block', ({ plain }) => { expect(plain).toBe(9); });
  });
  test.for([[1, 2], [3, 4]])('for %i %i', ([a, b], { plain }) => { expect(b - a).toBe(1); expect(plain).toBe(5); });
  test.each([[1, 2], [3, 4]])('each %i %i', (a, b) => { expect(b - a).toBe(1); });
});
describe('hooks', () => {
  const order: string[] = [];
  aroundAll(async (runSuite) => { order.push('aroundAll'); await runSuite(); order.push('/aroundAll'); expect(order).toEqual(['aroundAll', 'beforeAll', 'around1', 'around2', 'each', 'test',
    'after2', 'after1', 'cleanup', 'finished', '/around2', '/around1', 'all cleanup', '/aroundAll']); });
  beforeAll(() => { order.push('beforeAll'); return () => { order.push('all cleanup'); }; });
  aroundEach(async (runTest) => { order.push('around1'); await runTest(); order.push('/around1'); });
  aroundEach(async (runTest, { task }) => { expect(task.name).toBe('one'); order.push('around2'); await runTest(); order.push('/around2'); });
  beforeEach(() => { order.push('each'); return () => { order.push('cleanup'); }; });
  afterEach(() => { order.push('after1'); });
  afterEach(() => { order.push('after2'); });
  base('one', () => { onTestFinished(() => { order.push('finished'); }); onTestFailed(() => { order.push('never'); }); order.push('test'); });
  base.runIf(false)('hook order', () => {});
});
describe('more', () => {
  let n = 0;
  base('retry', { retry: 3 }, () => { if (++n < 3) throw new Error('again'); });
  base('fails', { fails: true }, () => { throw new Error('as expected'); });
  base.for([{ a: 1 }, { a: 2 }])('$a of $#', ({ a }, { expect }) => { expect(a).toBeLessThan(3); });
  base.concurrent('c1', async ({ expect }) => { await new Promise((r) => setTimeout(r, 40)); expect(1).toBe(1); expect.assertions(1); });
  base.concurrent('c2', async ({ expect }) => { expect.assertions(1); await new Promise((r) => setTimeout(r, 1)); expect(1).toBe(1); });
  base('signal and meta', ({ signal, task }) => { expect(signal.aborted).toBe(false); expect(task.meta).toEqual({}); });
  describe.for([1, 2])('block %i', (x) => { base('in it', () => { expect(x).toBeGreaterThan(0); }); });
  base('no function');
});
