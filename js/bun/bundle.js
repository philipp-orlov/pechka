// bun:bundle: `feature("NAME")` says whether --feature=NAME was given.
'use strict';
module.exports = { feature(name) { return internal.features !== undefined && internal.features.has(name); } };
