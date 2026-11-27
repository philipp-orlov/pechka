# npm package smoke run (T15-01, first pass)

2026-11-27: each package installed by npm into a scratch directory, then a short program run with pechka and with
node 22 and the outputs compared (quote style aside). 44 of 46 pass.

| Result | Packages |
|---|---|
| pass | lodash (and `_.template`), underscore (and templates), ramda, dayjs, date-fns, uuid, nanoid, zod, yup, ajv, immer, rxjs, commander, chalk, picocolors, minimist, debug, semver, minimatch, js-yaml, yaml, marked, markdown-it, handlebars, ejs, qs, cookie, iconv-lite, pako, mustache, moment, validator, deepmerge, fast-deep-equal, lru-cache, eventemitter3, p-limit, ms, hono, express (routes, params, JSON bodies, 18,000 requests/s), koa, react and react-dom/server (JSX, `renderToString`), preact with preact-render-to-string, ws (its server on node:http's 'upgrade', pechka's WebSocket client) |
| fail | yargs: string-width uses `\p{RGI_Emoji}` with the v flag, a property of strings the engine lacks (card T0-21) |
| fail | typescript: the test program was wrong (node fails it too); to be rewritten |

What the first run found, fixed since: node:tty, node:diagnostics_channel, node:assert, node:crypto, node:zlib,
node:net's address helpers, `Error.prepareStackTrace` through `Error.captureStackTrace` (depd), the `with`
statement (engine; ejs and the template functions of lodash and underscore), node:v8 and node:async_hooks with
AsyncLocalStorage on the engine's new async context (koa).
