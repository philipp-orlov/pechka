// --disallow-code-generation-from-strings: the engine refuses eval and new Function itself (Context::setRuntimeCode).
// Here: what `=strict` refuses besides them, and the way for the built-in modules that compile a string.
'use strict';

function error() { return new EvalError('Code generation from strings disallowed for this context'); }

/// For an API that runs a string of the program: an EvalError with `=strict`.
function refuse() { if (native.refuseStrings === 2) throw error(); }

/// `fn()`, which may use eval and new Function.
const allowed = native.refuseStrings === 0 ? (fn) => fn() : native.withStrings;

module.exports = { refuse, allowed };
