# npm package smoke run (T15-01)

Each package installed by npm into a scratch directory, then a short program run with pechka and with Bun 1.3.0, and
the outputs compared byte for byte (the server programs: line by line, as their order across connections is timing).
First pass 2026-11-27 against node 22; this one 2026-11-27 against Bun 1.3.0. 45 of 47 give Bun's output.

| Result | Packages |
|---|---|
| same as Bun | ajv, chalk, commander, cookie, date-fns, dayjs, debug, deepmerge, ejs, eventemitter3, fast-deep-equal, handlebars, hono, iconv-lite, immer, js-yaml, lodash (and `_.template`), lru-cache, markdown-it, marked, minimatch, minimist, moment, ms, mustache, nanoid, p-limit, pako, picocolors, qs, ramda, rxjs, semver, underscore (and templates), uuid, validator, yaml, yup, zod; Koa; ws (its server on node:http's 'upgrade', pechka's WebSocket client); React with react-dom/server (JSX, `renderToString`); Preact with preact-render-to-string |
| runs, not compared with Bun | Express (routes, params, JSON bodies, 18,000 requests/s) |
| differs | yargs: string-width uses `\p{RGI_Emoji}` with the v flag, a property of strings the engine lacks (card T0-21) |
| differs | typescript 7: no JS API in the package; the same TypeError, but the engine's message names no callee (card T0-25) |

What the runs found, fixed since: node:tty, node:diagnostics_channel, node:assert, node:crypto, node:zlib, node:net,
node:v8, node:async_hooks (AsyncLocalStorage on the engine's async context), `Error.prepareStackTrace` through
`Error.captureStackTrace` (depd), the `with` statement (ejs, lodash and underscore templates), Bun's console format
(objects over lines, typed arrays on one line), `util.inspect` as node's (column grouping of long arrays).
