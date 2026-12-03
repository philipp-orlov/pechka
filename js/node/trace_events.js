// node:trace_events: the categories a program turns on are recorded; nothing writes a trace file.
'use strict';
const { codes, makeError } = require('internal/errors');

const enabled = new Set();  // the Tracing objects that are on

class Tracing {
    #categories;
    constructor(categories) {
        this.#categories = categories;
        Object.defineProperty(this, 'enabled', { get: () => enabled.has(this), enumerable: true });
        Object.defineProperty(this, 'categories', { get: () => this.#categories.join(','), enumerable: true });
    }
    enable() { enabled.add(this); }
    disable() { enabled.delete(this); }
}

function createTracing(options) {
    if (options === null || typeof options !== 'object') throw codes.ERR_INVALID_ARG_TYPE('options', 'object', options);
    const categories = options.categories;
    if (!Array.isArray(categories)) throw invalidCategories(categories);
    for (const c of categories) if (typeof c !== 'string') throw invalidCategories(c);
    if (categories.length === 0) throw makeError(TypeError, 'ERR_TRACE_EVENTS_CATEGORY_REQUIRED', 'At least one category is required');
    return new Tracing(categories.slice());
}
function invalidCategories(actual) {
    const e = codes.ERR_INVALID_ARG_TYPE('x', 'string[]', actual);
    e.message = e.message.replace('The "x" argument', 'The "options.categories" property');
    return e;
}

function getEnabledCategories() {
    const all = new Set();
    for (const t of enabled) for (const c of t.categories.split(',')) all.add(c);
    return all.size ? Array.from(all).join(',') : undefined;
}

module.exports = { createTracing, getEnabledCategories };
