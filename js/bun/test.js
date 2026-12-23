// bun:test (match-bun.md T14-04). The parts are in internal/: test_api registers tests, test_expect has the matchers,
// test_mocks and test_utils what `mock`, `jest` and `vi` do; `pechka test` (internal/test_runner) runs what a file registered.
'use strict';

const state = require('internal/test_state');
const { makeApi } = require('internal/test_api');
const { makeExpect, ExpectError } = require('internal/test_expect');
const { makeJest, makeVi, expectTypeOf } = require('internal/test_utils');

const { onTestFailed, ...api } = makeApi(false);
const { test, describe } = api;
const jest = makeJest(), vi = makeVi(false);

function mock(implementation) { return jest.fn(implementation); }
mock.restore = () => { jest.restoreAllMocks(); };
mock.clearAllMocks = () => { jest.clearAllMocks(); };
/// mock.module(specifier, factory): imports of the module get what the factory returns, those made already too.
mock.module = (specifier, factory) => require('internal/module_mocks').setMock(specifier, factory, { api: 'module', inPlace: true });

module.exports = {
    ...api, it: test, expect: makeExpect(false), mock, spyOn: jest.spyOn, jest, vi, setSystemTime: jest.setSystemTime, setDefaultTimeout: jest.setTimeout, expectTypeOf,
    xit: test.skip, xtest: test.skip, xdescribe: describe.skip,
};
// Jest's two more names, and what node:test uses: not names of Bun's, so not listed.
for (const [name, value] of Object.entries({ fit: test.only, fdescribe: describe.only, _state: state, ExpectError })) {
    Object.defineProperty(module.exports, name, { value });
}
