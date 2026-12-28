// An ES module with an export named 'module.exports': what `require` gives (yargs-parser).
const parse = require('./fixtures/esm/whole/index.js');
console.log(typeof parse, parse('a'), parse.camel, parse === require('./fixtures/esm/whole/index.js'));
console.log(require('./fixtures/esm/whole/star.js') === parse);
console.log(Object.keys(require('./fixtures/esm/whole/nothing.js')).sort());
console.log(require.cache[require.resolve('./fixtures/esm/whole/index.js')].exports === parse);
import('./fixtures/esm/whole/index.js').then((ns) => console.log(Object.keys(ns), ns.default === parse, ns.other));
