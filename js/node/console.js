// node:console.
'use strict';
const { console, Console } = require('web/console');
console.Console = Console;
module.exports = console;
