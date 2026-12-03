// DisposableStack, AsyncDisposableStack and SuppressedError (explicit resource management), with JavaScriptCore's
// messages.
'use strict';

function SuppressedError(error, suppressed, message) {
    const e = new.target ? this : Object.create(SuppressedError.prototype);
    Error.captureStackTrace(e, SuppressedError);
    if (message !== undefined) Object.defineProperty(e, 'message', { value: String(message), writable: true, configurable: true, enumerable: false });
    Object.defineProperty(e, 'error', { value: error, writable: true, configurable: true, enumerable: false });
    Object.defineProperty(e, 'suppressed', { value: suppressed, writable: true, configurable: true, enumerable: false });
    return e;
}
Object.setPrototypeOf(SuppressedError, Error);
SuppressedError.prototype = Object.create(Error.prototype, {
    name: { value: 'SuppressedError', writable: true, configurable: true },
    message: { value: '', writable: true, configurable: true },
    constructor: { value: SuppressedError, writable: true, configurable: true },
});
Object.defineProperty(SuppressedError, 'prototype', { writable: false });

// stack -> its callbacks (last added runs first); null when disposed. One map for each class.
const stacks = { DisposableStack: new WeakMap(), AsyncDisposableStack: new WeakMap() };

/// The callbacks of a stack that is not disposed yet.
function pending(stack, kind, method) {
    const list = stacks[kind].get(stack);
    if (list === undefined) throw new TypeError(`${kind}.prototype.${method} requires that |this| be a ${kind} object`);
    if (list === null) throw new ReferenceError(`${kind}.prototype.${method} requires that |this| be a pending ${kind} object`);
    return list;
}
function known(stack, kind, method) {
    if (!stacks[kind].has(stack)) throw new TypeError(`${kind}.prototype.${method} requires that |this| be a ${kind} object`);
    return stacks[kind].get(stack);
}
function callable(fn, kind, method) {
    if (typeof fn !== 'function') throw new TypeError(`${kind}.prototype.${method} requires that ${kind === 'DisposableStack' ? 'onDispose' : 'onAsyncDispose'} argument be a callable`);
}
/// An error thrown after another: the earlier one is its `suppressed`.
const join = (error, state) => state.thrown ? new SuppressedError(error, state.error) : error;

class DisposableStack {
    constructor() { stacks.DisposableStack.set(this, []); }
    adopt(value, onDispose) {
        const list = pending(this, 'DisposableStack', 'adopt');
        callable(onDispose, 'DisposableStack', 'adopt');
        list.push(() => onDispose(value));
        return value;
    }
    defer(onDispose) {
        const list = pending(this, 'DisposableStack', 'defer');
        callable(onDispose, 'DisposableStack', 'defer');
        list.push(onDispose);
    }
    dispose() {
        const list = known(this, 'DisposableStack', 'dispose');
        if (list === null) return;
        stacks.DisposableStack.set(this, null);
        const state = { thrown: false, error: undefined };
        for (let i = list.length - 1; i >= 0; i--) {
            try { list[i](); } catch (e) { state.error = join(e, state); state.thrown = true; }
        }
        if (state.thrown) throw state.error;
    }
    get disposed() { return known(this, 'DisposableStack', 'disposed getter') === null; }
    use(value) {
        const list = pending(this, 'DisposableStack', 'use');
        if (value === null || value === undefined) return value;
        if (typeof value !== 'object' && typeof value !== 'function') throw new TypeError('Disposable value must be an object');
        const method = value[Symbol.dispose];
        if (method === undefined || method === null) throw new TypeError('@@dispose must not be undefined or null');
        if (typeof method !== 'function') throw new TypeError('@@dispose must be callable');
        list.push(() => method.call(value));
        return value;
    }
    move() {
        const list = pending(this, 'DisposableStack', 'move');
        stacks.DisposableStack.set(this, null);
        const to = new DisposableStack();
        stacks.DisposableStack.set(to, list);
        return to;
    }
}
Object.defineProperty(DisposableStack.prototype, Symbol.dispose, { value: DisposableStack.prototype.dispose, writable: true, configurable: true });
Object.defineProperty(DisposableStack.prototype, Symbol.toStringTag, { value: 'DisposableStack', configurable: true });

async function disposeAll(list) {
    const state = { thrown: false, error: undefined };
    for (let i = list.length - 1; i >= 0; i--) {
        try { await list[i](); } catch (e) { state.error = join(e, state); state.thrown = true; }
    }
    if (state.thrown) throw state.error;
}

class AsyncDisposableStack {
    constructor() { stacks.AsyncDisposableStack.set(this, []); }
    adopt(value, onDispose) {
        const list = pending(this, 'AsyncDisposableStack', 'adopt');
        callable(onDispose, 'AsyncDisposableStack', 'adopt');
        list.push(() => onDispose(value));
        return value;
    }
    defer(onDispose) {
        const list = pending(this, 'AsyncDisposableStack', 'defer');
        callable(onDispose, 'AsyncDisposableStack', 'defer');
        list.push(onDispose);
    }
    disposeAsync() {
        let list;
        try { list = known(this, 'AsyncDisposableStack', 'disposeAsync'); } catch (e) { return Promise.reject(e); }
        if (list === null) return Promise.resolve(undefined);
        stacks.AsyncDisposableStack.set(this, null);
        return disposeAll(list);
    }
    get disposed() {
        // (The message names the other class, as JavaScriptCore's does.)
        if (!stacks.AsyncDisposableStack.has(this)) throw new TypeError('AsyncDisposableStack.prototype.disposed getter requires that |this| be a DisposableStack object');
        return stacks.AsyncDisposableStack.get(this) === null;
    }
    move() {
        const list = pending(this, 'AsyncDisposableStack', 'move');
        stacks.AsyncDisposableStack.set(this, null);
        const to = new AsyncDisposableStack();
        stacks.AsyncDisposableStack.set(to, list);
        return to;
    }
    use(value) {
        const list = pending(this, 'AsyncDisposableStack', 'use');
        if (value === null || value === undefined) {
            list.push(() => undefined);
            return value;
        }
        if (typeof value !== 'object' && typeof value !== 'function') throw new TypeError('Disposable value must be an object');
        let method = value[Symbol.asyncDispose];
        if (method === undefined || method === null) {
            // A synchronous disposer serves; what it returns is not awaited.
            const sync = value[Symbol.dispose];
            if (sync === undefined || sync === null) throw new TypeError('@@asyncDispose and @@dispose must not be undefined or null');
            if (typeof sync !== 'function') throw new TypeError('@@dispose must be callable');
            method = function () { sync.call(this); };
        } else if (typeof method !== 'function') throw new TypeError('@@asyncDispose must be callable');
        list.push(() => method.call(value));
        return value;
    }
}
Object.defineProperty(AsyncDisposableStack.prototype, Symbol.asyncDispose, { value: AsyncDisposableStack.prototype.disposeAsync, writable: true, configurable: true });
Object.defineProperty(AsyncDisposableStack.prototype, Symbol.toStringTag, { value: 'AsyncDisposableStack', configurable: true });

module.exports = { DisposableStack, AsyncDisposableStack, SuppressedError };
