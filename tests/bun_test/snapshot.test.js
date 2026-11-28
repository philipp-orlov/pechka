// toMatchSnapshot against __snapshots__/snapshot.test.js.snap, which Bun 1.3.0 wrote: the same names, the same text.
import { test, expect, describe } from 'bun:test';
test('obj', () => { expect({ a: 1, b: [1, 'two', { c: null }], d: undefined, e: new Date(0), f: 1n }).toMatchSnapshot(); });
test('str', () => { expect('hello').toMatchSnapshot(); expect(42).toMatchSnapshot('named'); });
describe('group', () => { test('inner', () => { expect([[], {}, 'q`$x']).toMatchSnapshot(); }); });
test('class', () => { class Foo { constructor() { this.x = 1; } } expect(new Foo()).toMatchSnapshot(); expect(() => 1).toMatchSnapshot(); });
test('throws', () => { expect(() => { throw new Error('the message'); }).toThrowErrorMatchingSnapshot(); });
