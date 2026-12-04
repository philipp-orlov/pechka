// node:stream/web.
'use strict';
const streams = require('web/streams');
const web = {};
for (const name of Object.keys(streams)) if (/^[A-Z]/.test(name)) web[name] = streams[name];
for (const name of ['CompressionStream', 'DecompressionStream'])
    Object.defineProperty(web, name, { enumerable: true, get: () => require('web/compression')[name] });
module.exports = web;
