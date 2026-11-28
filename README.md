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
pechka test                     # *.test.ts and the others, with bun:test
pechka build src/index.ts --outdir out [--minify] [--target bun|node|browser] [--format esm|cjs|iife]
pechka install                  # also: add <pkg> [-d] [--exact], remove <pkg>
```

## Size and speed against Bun

Measured on Linux arm64 (2026-11-27), pechka Release build against Bun 1.3.0. `bench/vs_bun/run.sh` runs the
benchmarks: best wall time of three runs and its peak resident memory.

| | pechka | Bun 1.3.0 |
|---|---|---|
| Executable | 11.9 MB (10.1 MB stripped; brotli, libdeflate and the libsql engine built in) | 97.5 MB |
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

Bun's executable also holds its dev server and its S3, Postgres and Redis clients, which pechka does not have yet.

The bundler and the package manager, on the same machine (wall time and peak memory, best of three):

| Task | pechka | Bun 1.3.0 |
|---|---|---|
| `build`: 373 modules (ajv, rxjs, immutable, htmlparser2 and others), 1.1 MB out | 50 ms, **43 MB** | 10 ms, 60 MB |
| `build`: TypeScript, Babel and chalk, 10.9 MB out | 380 ms, 277 MB | 210 ms, 219 MB |
| `install`: 251 packages (express, react, eslint, webpack), empty cache | 0.91 s, **130 MB** | 0.75 s, 160 MB |
| `install`: the same, from the cache, no lockfile | 80 ms, 50 MB | 60 ms, 33 MB |
| `install`: lockfile and cache, no node_modules | 40 ms, 27 MB | 40 ms, 23 MB |
| `install`: nothing to do | 20 ms, 25 MB | 5 ms, 18 MB |
| `bun:sqlite`: 100,000 inserts in a transaction | 71 ms | 50 ms |
| `bun:sqlite`: select the 100,000 rows; whole run peak memory | 27 ms; **53 MB** | 25 ms; 90 MB |
| `bun:sqlite`: 50,000 point queries; a GROUP BY over 100 groups | 46 ms; **7 ms** | 19 ms; 14 ms |

The bundle of the large graph is bound by the parse of one 9 MB file (typescript.js) in the engine's parser; the
other files are read and printed on all cores. A cold install waits mostly on the chain of manifest requests. The
package manager unpacks each package once into its cache and hard-links the files into node_modules, as Bun does.
`bun:sqlite` runs on libsql (its own file format, SQLite's SQL), which opens a read snapshot for every statement:
that is most of a point query's cost.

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
  `zlib` (deflate, gzip, brotli and zstd), `assert`, `tty`, `diagnostics_channel`, `v8`, `readline`, `perf_hooks`,
  `punycode`, `dns`, `dgram`, `vm` (contexts share the program's built-ins), `worker_threads` (and the
  Web `Worker`), `async_hooks` (`AsyncLocalStorage` follows `await`, timers and ticks). Express, Koa and ws run.
- `pechka test`: `bun:test` with `describe`, `test`, the hooks, `expect` and its matchers, `mock`, `spyOn`,
  `mock.module`, snapshots (`toMatchSnapshot` in files of Bun's format, `toMatchInlineSnapshot` written into the test
  as Bun writes it); its output is Bun's.
- `Bun.serve` (fetch, routes with params and methods, static responses answered in C++, `tls`, `websocket` with
  `server.upgrade` and pub/sub topics), the `WebSocket` client (ws and wss), `fetch` (http and https with the system's
  roots, gzip, deflate, brotli and zstd bodies, data:, file:, blob:), `Bun.file`, `Bun.write`, `Bun.spawn`, `Bun.spawnSync`,
  `Bun.$` (the shell), `Bun.password`, `Bun.hash`, `Bun.CryptoHasher`, `Bun.zstdCompress`, `Bun.gzipSync`,
  `Bun.sleep`, `Bun.which`, `Bun.semver`, `Bun.Glob`, `Bun.TOML`, `Bun.YAML`, `Bun.Cookie`, `Bun.CookieMap`,
  `Bun.listen`, `Bun.connect`, `Bun.udpSocket`, `Bun.dns`, the `readableStreamTo*` readers and other members.
- `bun:sqlite` (`Database`, `Statement`, transactions, `SQLiteError`) on libsql: the same output as Bun for the
  common API; libsql files, not SQLite's. `.toml`, `.yaml` and `.yml` files import as modules.
- `pechka build` and `Bun.build`: a bundle of ES modules, CommonJS, TypeScript, JSX, JSON and text files, with live
  bindings, cycles and top-level `await` as at run time; output as `esm`, `cjs` or `iife`, `--minify` (white space),
  `external`, `define` (`process.env.NODE_ENV` is "development" unless `--production`, as in Bun), assets copied with a
  hash in the name; Bun's command line output and `BuildArtifact`s. Each file is
  printed by the engine (`script::transpile`) as the one function it runs, on all cores. `Bun.Transpiler`
  (`transformSync`, `transform`, `scan`, `scanImports`). Not yet: scope hoisting and tree shaking, code splitting,
  source maps, plugins, CSS and HTML entries.
- `pechka install`, `add`, `remove`: npm's registry (and others, from `.npmrc` or `NPM_CONFIG_REGISTRY`, with tokens),
  semver ranges, dist-tags and `npm:` aliases, Bun's node_modules layout, `bun.lock` byte for byte as Bun writes it
  (each reads the other's), `--frozen-lockfile`, `--production`, sha512 integrity, a cache of tarballs and manifests,
  `bin` links, lifecycle scripts for the root and `trustedDependencies`, workspaces (`workspace:` ranges, links to their
  directories, Bun's hoisted layout), `overrides` and `resolutions`, `file:` directories (copied) and `link:` paths
  (linked). Not yet: Bun's isolated layout (its default for workspaces since 1.3), git and tarball-URL dependencies,
  `update`, `outdated`.
- `console.log` and `Bun.inspect` format as Bun does; `util.inspect` as node does. An uncaught error shows the source
  line with a caret, as Bun.
- Web APIs: `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `atob`, `btoa`, `Event`, `EventTarget`,
  `AbortController`, `AbortSignal`, `DOMException`, `structuredClone`, `performance`, `queueMicrotask`, the streams
  (`ReadableStream`, `WritableStream`, `TransformStream`, the text streams), `Blob`, `File`, `FormData`, `Headers`,
  `Request`, `Response`.

Linux only (macOS and Windows later, see D12).
