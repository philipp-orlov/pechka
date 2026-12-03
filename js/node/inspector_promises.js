// node:inspector/promises: node:inspector with a Session whose post returns a promise.
'use strict';
const inspector = require('node/inspector');

class Session extends inspector.Session {
    post(method, params) {
        return new Promise((resolve, reject) => {
            super.post(method, params, (e, result) => (e ? reject(e) : resolve(result)));
        });
    }
}

module.exports = { console: inspector.console, open: inspector.open, close: inspector.close, url: inspector.url, waitForDebugger: inspector.waitForDebugger, Session };
