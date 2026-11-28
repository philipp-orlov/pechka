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

Measured on Linux arm64 (2026-11-27), pechka Release build against Bun 1.3.0. `bench/vs_bun/run.sh` runs the
benchmarks: best wall time of three runs and its peak resident memory.

| | pechka | Bun 1.3.0 |
|---|---|---|
| Executable | 9.2 MB (7.8 MB stripped; brotli and libdeflate built in) | 97.5 MB |
| Shared libraries it needs | system OpenSSL, zlib, zstd (6.2 MB, shared with other programs) | none (all built in) |

| Benchmark | pechka: time, memory | Bun: time, memory |
|---|---|---|
| startup (`console.log("hi")`) | 9 ms, 14 MB | 7 ms, 30 MB |
| file_io (64 MB file, 2,000 small files) | **124 ms**, **149 MB** | 193 ms, 172 MB |
| spawn (400 processes) | **146 ms**, **21 MB** | 169 ms, 65 MB |
| shell (`Bun.$`, 100 commands, a 100 MB pipe) | 162 ms, **125 MB** | 156 ms, 142 MB |
| fetch_loop (`Bun.serve` and 6,000 fetches) | 227 ms, **31 MB** | 195 ms, 58 MB |
| websocket (50,000 round trips) | 294 ms, **20 MB** | 256 ms, 45 MB |
| workers (8 workers, 160,000 messages) | 821 ms, **99 MB** | 629 ms, 199 MB |
| hashing (64 MB, 200,000 short keys) | 217 ms, **82 MB** | 176 ms, 145 MB |
| compression (gzip and zstd of 32 MB) | 212 ms, **188 MB** | 129 ms, 230 MB |
| buffers (base64, hex, UTF-8 of 32 MB) | 271 ms, 399 MB | 154 ms, 317 MB |
| `Bun.serve` fetch handler, 32 connections | 155,000 requests/s, **22 MB** | 185,000 requests/s, 46 MB |

pechka uses less memory than Bun in every benchmark but buffers. Where Bun is faster, the cause is one of these:

1. The engine keeps strings in UTF-16; JavaScriptCore keeps ASCII text in one byte a character, so text codecs write
   half as much (libscript card T0-28; also the buffers memory).
2. The engine compiles pechka's built-in modules at each start (T0-27).
3. `String.prototype.repeat` makes a flat string; JavaScriptCore makes a rope and flattens it later (T0-30). In the
   compression benchmark this is 60 ms of the 83 ms difference. One-shot gzip and gunzip use libdeflate: gzip of 32 MB
   takes 50 ms, Bun 42 ms.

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
  `zlib` (deflate, gzip, brotli and zstd), `assert`, `tty`, `diagnostics_channel`, `v8`, `worker_threads` (and the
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

Not yet: the bundler, the package manager. Linux only (macOS and Windows later, see D12).
