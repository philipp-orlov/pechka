// node:timers.
'use strict';
const t = require('internal/timers');
module.exports = {
    setTimeout: t.setTimeout, clearTimeout: t.clearTimeout, setInterval: t.setInterval, clearInterval: t.clearInterval,
    setImmediate: t.setImmediate, clearImmediate: t.clearImmediate,
    get promises() { return require('node/timers_promises'); },
    active(timer) { if (timer && timer.refresh) timer.refresh(); },
    unenroll(timer) { t.clearTimeout(timer); },
};
