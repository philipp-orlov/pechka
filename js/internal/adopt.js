// A byte array that native code just made, as a Buffer: the same object with Buffer's prototype. No second view is
// made (Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength) costs a typed array more).
'use strict';

let proto;

module.exports = (u8) => Object.setPrototypeOf(u8, proto || (proto = require('node/buffer').Buffer.prototype));
