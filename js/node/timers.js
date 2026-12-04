// node:timers.
'use strict';
const t = require('internal/timers');
const kTimer = Symbol('timer');
module.exports = {
    setTimeout: t.setTimeout, clearTimeout: t.clearTimeout, setInterval: t.setInterval, clearInterval: t.clearInterval,
    setImmediate: t.setImmediate, clearImmediate: t.clearImmediate,
    get promises() { return require('node/timers_promises'); },
    // Node's old way to time an object of the program's own: enroll gives it a time, active starts (or starts again)
    // the wait, after which its _onTimeout runs.
    enroll(item, msecs) { module.exports.unenroll(item); item._idleTimeout = msecs; },
    active(item) {
        if (item && item.refresh) return void item.refresh();
        if (!item || !(item._idleTimeout >= 0)) return;
        t.clearTimeout(item[kTimer]);
        item[kTimer] = t.setTimeout(() => { if (typeof item._onTimeout === 'function') item._onTimeout(); }, item._idleTimeout);
    },
    unenroll(item) {
        if (item && item[kTimer] !== undefined) { t.clearTimeout(item[kTimer]); item[kTimer] = undefined; item._idleTimeout = -1; }
        else t.clearTimeout(item);
    },
};
