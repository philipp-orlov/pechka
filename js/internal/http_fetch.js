// fetch over HTTP: the libhttp client binding comes with match-bun.md T2-03.
'use strict';
async function fetchHttp() {
    throw require('internal/errors').notImplemented('fetch over HTTP');
}
module.exports = { fetchHttp };
