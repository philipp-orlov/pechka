// mock.module: a module imported already changes in place, a later import() and require() get the mock.
import { test, expect, mock } from 'bun:test';
import { value, greet } from './mocked/dep.js';
test('before and after', async () => {
    expect(value).toBe('real');
    mock.module('./mocked/dep.js', () => ({ value: 'mocked', greet: (n) => `hi ${n}`, default: 'mocked default' }));
    expect(value).toBe('mocked');
    expect(greet('x')).toBe('hi x');
    const again = await import('./mocked/dep.js');
    expect(again.value).toBe('mocked');
    expect(again.default).toBe('mocked default');
    mock.module('./mocked/cjsdep.cjs', () => ({ kind: 'mocked cjs' }));
    expect(require('./mocked/cjsdep.cjs').kind).toBe('mocked cjs');
});
