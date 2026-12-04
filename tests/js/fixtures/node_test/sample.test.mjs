// Run by ../../node_test.mjs under the test runner.
import test, { describe, it, suite, before, after, beforeEach, afterEach, mock, getTestContext } from 'node:test';
import nodeTest from 'node:test';
import assert from 'node:assert';

const T = async (label, f) => { try { console.log(label, await f()); } catch (e) { console.log(label, 'throws', e.constructor.name, e.code, e.message); } };

console.log(test === it, test.test === test, nodeTest === test, suite === describe, getTestContext());
console.log(Object.keys(test).sort().join(' '));
console.log(mock.constructor.name, Object.getOwnPropertyNames(Object.getPrototypeOf(mock)).sort().join(' '));

before(() => console.log('before all'));
after(() => console.log('after all'));

test('mock.fn', () => {
    const add = mock.fn(function add(a, b) { return a + b; });
    console.log(add.name, add.length, Object.getOwnPropertyNames(Object.getPrototypeOf(add.mock)).sort().join(' '));
    add(1, 2);
    add.call({ x: 1 }, 3, 4);
    const call = add.mock.calls[1];
    console.log(Object.keys(call).sort(), call.arguments, call.result, call.error, call.this, call.target, typeof call.stack);
    console.log(add.mock.callCount(), add.mock.calls.length);
    add.mock.mockImplementationOnce(() => 'once');
    console.log(add(), add(1, 1));
    add.mock.mockImplementation(() => 'always');
    console.log(add());
    add.mock.resetCalls();
    console.log(add.mock.callCount());
    add.mock.restore();
    console.log(add(5, 5));
    const empty = mock.fn();
    console.log(empty(1), empty.mock.calls[0].result);
    const thrower = mock.fn(() => { throw new Error('boom'); });
    try { thrower(); } catch {}
    console.log(thrower.mock.calls[0].error.message, 'result' in thrower.mock.calls[0]);
    const twice = mock.fn(() => 'original', () => 'replaced', { times: 1 });
    console.log(twice(), twice());
    const later = mock.fn(() => 0);
    later.mock.mockImplementationOnce(() => 2, 2);
    console.log(later(), later(), later(), later());
    const Made = mock.fn(class A { constructor(v) { this.v = v; } });
    const made = new Made(3);
    console.log(made.v, made.constructor.name, Made.mock.calls[0].this === made, Made.mock.calls[0].result === made);
    const counted = mock.fn({ times: 1 });
    console.log(counted(), counted.mock.callCount());
});

test('mock.method, getter, setter, property', async () => {
    const obj = { m(a) { return 'orig' + a; }, get g() { return 1; }, _v: 0, set v(x) { this._v = x; }, get v() { return this._v; }, p: 1 };
    const mocked = mock.method(obj, 'm', () => 'mocked');
    console.log(obj.m(1), mocked === obj.m, obj.m.mock.callCount());
    obj.m.mock.restore();
    console.log(obj.m(2));
    const spy = mock.method(obj, 'm');
    console.log(obj.m(3), spy.mock.calls[0].result);
    mock.restoreAll();
    console.log(obj.m(4), 'mock' in obj.m);
    await T('not a method', () => mock.method(obj, 'nope'));
    const getter = mock.getter(obj, 'g', () => 42);
    console.log(obj.g, getter.mock.callCount());
    const setter = mock.setter(obj, 'v', function (x) { this._v = x * 2; });
    obj.v = 4;
    console.log(obj._v, setter.mock.callCount());
    mock.reset();
    obj.v = 4;
    console.log(obj.g, obj._v);
    const property = mock.property(obj, 'p', 2);
    console.log(obj.p, property.mock.accessCount(), Object.getOwnPropertyNames(Object.getPrototypeOf(property.mock)).sort().join(' '));
    property.mock.restore();
    console.log(obj.p);
    await T('mock.module', () => { try { mock.module('node:os', {}); } catch (e) { return e.code; } });
});

test('mock.timers', () => {
    console.log(mock.timers.constructor.name, Object.getOwnPropertyNames(Object.getPrototypeOf(mock.timers)).sort().join(' '));
    mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const seen = [];
    setTimeout(() => seen.push('t1000'), 1000);
    setTimeout(() => seen.push('t500'), 500);
    const every = setInterval(() => seen.push('i400'), 400);
    const never = setTimeout(() => seen.push('never'), 100);
    clearTimeout(never);
    mock.timers.tick(999);
    console.log(seen.join(' '));
    mock.timers.tick(1);
    console.log(seen.join(' '));
    clearInterval(every);
    setTimeout(() => seen.push('last'), 5000);
    mock.timers.runAll();
    console.log(seen.join(' '));
    mock.timers.reset();
});

test('the context', async (t) => {
    console.log(t.name, t.fullName, t.filePath.split(/[\\/]/).pop(), t.signal.aborted, t.passed, t.error, t.attempt, t.workerId, t.tags);
    console.log(Object.getOwnPropertyNames(Object.getPrototypeOf(t)).sort().join(' '));
    console.log(getTestContext() === t, t.mock.constructor.name, t.mock === mock, typeof t.assert.equal, t.assert.equal === assert.equal);
    t.plan(2);
    t.assert.ok(true);
    t.assert.strictEqual(1, 1);
    t.diagnostic('a diagnostic');
    console.log(await t.waitFor(() => 5), t.skip('why'), t.todo('later'));
    await T('runOnly', () => { try { t.runOnly(true); } catch (e) { return e.code; } });
    await T('assert.snapshot', () => { try { t.assert.snapshot({}); } catch (e) { return e.code; } });
    t.after(() => console.log('t.after ran'));
    const sub = t.test('child', (t2) => { console.log('child:', t2.name, '|', t2.fullName); });
    console.log(sub instanceof Promise, await sub);
    await t.test('skipped child', { skip: true }, () => console.log('NEVER'));
    await t.test('child with no function');
    await t.test('level 1', async (t1) => { await t1.test('level 2', (t2) => console.log(t2.fullName)); });
    console.log(typeof test('a test inside a test', () => console.log('inside ran')));
});

test('done callback', (t, done) => { setTimeout(done, 1); });
test('options first', { timeout: 1000 }, async () => {});
test(function namedFunction() {});
test('skipped by an option', { skip: true }, () => console.log('NEVER'));
test('todo by an option', { todo: true }, () => console.log('NEVER'));
test.skip('test.skip', () => console.log('NEVER'));
test.todo('test.todo');

describe('a suite', () => {
    before(() => console.log('suite before'));
    after(() => console.log('suite after'));
    beforeEach((t) => console.log('beforeEach', typeof t, t.name));
    afterEach((t) => console.log('afterEach', t.name, t.passed));
    it('one', () => console.log('one'));
    it('two', async () => { console.log('two'); });
    it.skip('three', () => console.log('NEVER'));
    describe('nested', () => {
        beforeEach(() => console.log('nested beforeEach'));
        it('deep', (t) => console.log(t.name, '|', t.fullName));
    });
});
describe('a skipped suite', { skip: true }, () => { it('never', () => console.log('NEVER')); });
describe.skip('skipped by describe.skip', () => { it('never', () => console.log('NEVER')); });
describe('a todo suite', { todo: true }, () => { console.log('the todo suite is read'); it('not yet', () => console.log('NEVER')); });
test('ends as todo', (t) => { t.todo('later'); });
test('ends as skipped', (t) => { t.skip(); throw new Error('not seen'); });
test('no function');
suite('by suite()', () => { test('in it', () => {}); });

test('plan not met', (t) => { t.plan(2); t.assert.ok(1); });
test('too slow', { timeout: 20 }, async () => { await new Promise((r) => setTimeout(r, 300)); });
test('done with an error', (t, done) => { done(new Error('given to done')); });
test('fails', () => { assert.strictEqual(1, 2, 'one is not two'); });
