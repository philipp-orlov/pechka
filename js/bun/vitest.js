// The module "vitest" in `pechka test`: bun:test with Vitest's behavior where the two differ. No package is needed.
'use strict';

const path = require('node/path');
const state = require('internal/test_state');
const { makeExpect } = require('internal/test_expect');
const { makeVi, expectTypeOf } = require('internal/test_utils');

const api = require('internal/test_api').makeApi(true);
const vi = makeVi(true);

/// `assert` and `should` are of the chai that is installed.
function chai() { return require('internal/loader').makeRequire(new (require('internal/loader').Module)(state.currentFile || path.join(process.cwd(), '[test]'), null))('chai'); }

module.exports = {
    ...api, it: api.test, suite: api.describe, expect: makeExpect(true), vi, vitest: vi, expectTypeOf, assertType() {}, inject() { return undefined; },
    TestRunner: { getCurrentTest() { return state.running().task || undefined; } },
};
for (const name of ['assert', 'should']) {
    Object.defineProperty(module.exports, name, { get() { const c = chai(); return name === 'should' ? c.should() : c.assert; }, enumerable: false });
}
