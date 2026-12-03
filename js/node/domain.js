// node:domain, as far as Bun has it: a domain is an EventEmitter that gets the errors of the functions bound to it and
// of the emitters added to it. An error thrown later (in a timer, after an await) does not reach the domain.
'use strict';
const EventEmitter = require('node/events');

const domain = { _stack: [], active: null };

function createDomain() {
    const d = new EventEmitter();
    function emitError(e, emitter) {
        if (e !== null && (typeof e === 'object' || typeof e === 'function')) {
            e.domain = d;
            e.domainEmitter = emitter;
            e.domainThrown = false;
        }
        d.emit('error', e);
    }
    const handlers = new Map();  // emitter -> its 'error' listener
    d.add = function (emitter) {
        const onError = (e) => emitError(e, emitter);
        emitter.on('error', onError);
        handlers.set(emitter, onError);
    };
    d.remove = function (emitter) {
        const onError = handlers.get(emitter);
        if (onError) emitter.removeListener('error', onError);
        handlers.delete(emitter);
    };
    d.bind = function (fn) {
        return function () {
            try { fn.apply(null, arguments); } catch (e) { emitError(e); }
        };
    };
    d.intercept = function (fn) {
        return function () {
            const args = Array.prototype.slice.call(arguments);
            const e = args.shift();
            if (e) return emitError(e);
            try { fn.apply(null, args); } catch (thrown) { emitError(thrown); }
        };
    };
    d.run = function (fn) {
        const before = domain.active;
        domain.active = process.domain = d;
        try { return fn.apply(d, Array.prototype.slice.call(arguments, 1)); }
        catch (e) { emitError(e); }
        finally { domain.active = process.domain = before; }
    };
    d.dispose = function () { d.removeAllListeners(); return d; };
    d.enter = function () { return d; };
    d.exit = function () { return d; };
    return d;
}

domain.create = domain.createDomain = createDomain;
module.exports = domain;
