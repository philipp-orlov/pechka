// The engine's async context (Context::asyncContext): one value that promise jobs carry on their own, and that
// pechka's timers, immediates and nextTicks carry here. The value is a frozen Map from each AsyncLocalStorage to its
// store, replaced (never changed) on each `run`. Nothing is done until the first AsyncLocalStorage is made.
'use strict';

const state = {
    used: false,
    /// Makes `context` current; gives the one that was, to set back after.
    enter(context) {
        const around = native.getAsyncContext();
        native.setAsyncContext(context);
        return around;
    },
    get: () => native.getAsyncContext(),
    set: (context) => native.setAsyncContext(context),
};

module.exports = state;
