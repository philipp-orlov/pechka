// An ES module that uses require, __filename, __dirname and module, as Bun allows (libscript T0-23); its own
// `require` from createRequire shadows nothing it should not.
import { createRequire } from 'module';
const path = require('path');
console.log(path.basename(__filename), path.basename(__dirname), typeof module.exports, require('os').platform());
await null;
console.log('after await', require('util').format('%d', 42));
function local() { const require = createRequire(import.meta.url); return typeof require('fs').readFileSync; }
console.log(local());
