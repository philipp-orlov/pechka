# pechka

A JavaScript and TypeScript runtime in the manner of Bun, on the libscript engine.

Pechka (PETCH-ka): Russian for a little stove.

The plan is `../match-bun.md`; what is done is in `PROGRESS.md`. pechka is a facade: the engine, the loop, the file
system and the rest are the sibling libraries (libscript, libcore, later libhttp and libsql), and pechka binds them to
JavaScript. The C++ in `src/` is thin, and the modules a program sees are JavaScript in `js/`, embedded in the binary
and compiled on first use.

## Build

1. Put `libscript` and `libcore` next to this directory.
2. Run `cmake -S . -B build -DCMAKE_BUILD_TYPE=Release`.
3. Run `cmake --build build -j`.
4. Run `tests/run_js_tests.sh build/pechka`.

## Use

```
pechka file.js [args...]      # also .mjs, .cjs, .ts, .mts
pechka run file.ts
pechka -e 'console.log(1 + 1)'
pechka -p '[1, 2].map((x) => x * 2)'
```

## What works (M1, in progress)

- ES modules and CommonJS in one loader: `import`/`export` with live bindings, top-level `await`, `import()`,
  `import.meta`, `require` of an ES module, JSON modules, named imports from CommonJS, package `exports`/`imports`
  maps, Bun's extension order, `./x.js` written for `./x.ts`.
- TypeScript, erased and not checked.
- The event loop in Node's order: `process.nextTick`, promise jobs, timers, `setImmediate`.
- `console`, `process`, and the modules `fs` (sync, callback, promises, streams), `path`, `events`, `buffer`, `util`,
  `os`, `url`, `stream` (and `stream/promises`, `stream/web`), `child_process`, `timers`, `timers/promises`,
  `string_decoder`, `querystring`, `module`, `http` (server and client), `crypto` (hashes, HMAC, random, ciphers on
  OpenSSL), `zlib` (deflate and gzip, not brotli), `assert`, `tty`, `diagnostics_channel`. Express runs.
- `pechka test`: `bun:test` with `describe`, `test`, the hooks, `expect` and its matchers, `mock`, `spyOn`.
- `Bun.serve` (fetch, routes with params and methods, static responses answered in C++), `fetch` (http, data:,
  file:, blob:), `Bun.file`, `Bun.write`, `Bun.spawn`, `Bun.spawnSync`, `Bun.sleep`, `Bun.which` and other members.
- Web APIs: `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `atob`, `btoa`, `Event`, `EventTarget`,
  `AbortController`, `AbortSignal`, `DOMException`, `structuredClone`, `performance`, `queueMicrotask`, the streams
  (`ReadableStream`, `WritableStream`, `TransformStream`, the text streams), `Blob`, `File`, `FormData`, `Headers`,
  `Request`, `Response`.

Not yet: JSX, https and TLS, WebSockets, `node:net` sockets, brotli, workers, snapshots and `mock.module` in the
test runner, the bundler, the package manager. Linux only (macOS and Windows later, see D12).
