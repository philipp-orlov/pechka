// The mocks of the file before are gone, also in the modules that saw them.
import { test, expect } from 'bun:test';
import { add } from './sum.js';
import { late } from './late.js';
test('nothing is mocked', () => { expect([add(1, 2), late()]).toEqual([3, 'real']); });
