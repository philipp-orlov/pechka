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

## Size and speed against Bun

Measured on Linux arm64 (2026-11-27), pechka Release build against Bun 1.3.0.

| | pechka | Bun 1.3.0 |
|---|---|---|
| Executable | 8.3 MB (6.9 MB stripped) | 97.5 MB |
| Shared libraries it needs | system OpenSSL, zlib, zstd (6.2 MB, shared with other programs) | none (all built in) |
| `console.log("hi")`: time, peak memory | 15 ms, 15.4 MB | 13 ms, 31 MB |
| `` $`cat < ${buf} \| wc -c` `` with 100 MB: time, peak memory | 66 ms, 124 MB | 80 ms, 140 MB |

Bun's executable also holds its bundler, package manager and SQLite, which pechka does not have yet.

## What works (M1, in progress)

- ES modules and CommonJS in one loader: `import`/`export` with live bindings, top-level `await`, `import()`,
  `import.meta`, `require` of an ES module and `require` inside one (as Bun), JSON modules, named imports from
  CommonJS, package `exports`/`imports` maps, Bun's extension order, `./x.js` written for `./x.ts`.
- TypeScript, erased and not checked.
- JSX in `.jsx` and `.tsx` files: the automatic runtime (React, Preact, Hono) or the classic one, set by pragmas or by
  `tsconfig.json` (`jsx`, `jsxFactory`, `jsxFragmentFactory`, `jsxImportSource`). React renders to a string.
- The event loop in Node's order: `process.nextTick`, promise jobs, timers, `setImmediate`.
- `console`, `process`, and the modules `fs` (sync, callback, promises, streams), `path`, `events`, `buffer`, `util`,
  `os`, `url`, `stream` (and `stream/promises`, `stream/web`), `child_process`, `timers`, `timers/promises`,
  `string_decoder`, `querystring`, `module`, `net` (TCP sockets and servers), `http` and `https` (servers with
  `upgrade`, and clients), `tls` (clients, STARTTLS, servers), `crypto` (hashes, HMAC, random, ciphers on OpenSSL),
  `zlib` (deflate, gzip and zstd, not brotli), `assert`, `tty`, `diagnostics_channel`, `v8`, `worker_threads` (and the
  Web `Worker`), `async_hooks` (`AsyncLocalStorage` follows `await`, timers and ticks). Express, Koa and ws run.
- `pechka test`: `bun:test` with `describe`, `test`, the hooks, `expect` and its matchers, `mock`, `spyOn`,
  `mock.module`, snapshots (`toMatchSnapshot` in files of Bun's format, `toMatchInlineSnapshot` written into the test
  as Bun writes it); its output is Bun's.
- `Bun.serve` (fetch, routes with params and methods, static responses answered in C++, `tls`, `websocket` with
  `server.upgrade` and pub/sub topics), the `WebSocket` client (ws and wss), `fetch` (http and https with the system's
  roots, gzip, deflate and zstd bodies, data:, file:, blob:), `Bun.file`, `Bun.write`, `Bun.spawn`, `Bun.spawnSync`,
  `Bun.$` (the shell), `Bun.password`, `Bun.hash`, `Bun.CryptoHasher`, `Bun.zstdCompress`, `Bun.gzipSync`,
  `Bun.sleep`, `Bun.which` and other members.
- `console.log` and `Bun.inspect` format as Bun does; `util.inspect` as node does. An uncaught error shows the source
  line with a caret, as Bun.
- Web APIs: `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `atob`, `btoa`, `Event`, `EventTarget`,
  `AbortController`, `AbortSignal`, `DOMException`, `structuredClone`, `performance`, `queueMicrotask`, the streams
  (`ReadableStream`, `WritableStream`, `TransformStream`, the text streams), `Blob`, `File`, `FormData`, `Headers`,
  `Request`, `Response`.

Not yet: brotli, the bundler, the package manager. Linux only (macOS and Windows later, see D12).
