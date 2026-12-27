// The engine's async context (Context::asyncContext): one value that promise jobs carry on their own, and that
// pechka's timers, immediates and nextTicks carry here. The value is a list of each AsyncLocalStorage and its store
// after it, replaced (never changed) on each `run`. Nothing is done until the first AsyncLocalStorage is made.
'use strict';

const state = {
    used: false,
    /// Makes `context` current; gives the one that was, to set back after.
    enter: native.asyncContext,
    get: native.asyncContext,
    set: native.asyncContext,
};

module.exports = state;
