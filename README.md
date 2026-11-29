# pechka

**A JavaScript and TypeScript runtime that runs programs written for Bun: faster, in half the memory, from one
13 MB executable.**

Pechka (PETCH-ka) is Russian for a little stove: small, and it keeps the house warm for months.

pechka runs your `Bun.serve` servers, your `bun:test` suites, Express, Koa and React on the server, and your `bun.lock`.
It is built on the libscript engine, which is made to hold its memory flat for months of uptime.

## Why pechka

Measured against Bun 1.3.0 on the same machine (Linux arm64, 2026-11-28):

- **Faster in nine of ten benchmarks, level in the tenth.** File I/O 2.5 times, buffers 1.9 times, spawn 1.3 times,
  compression and hashing 1.2 times. The closest: websocket (3% faster) and workers (level).
- **Less memory in all ten.** A server holds 20 MB where Bun holds 44 MB. A WebSocket echo: 20 MB against 45 MB.
- **Starts in 3.7 ms** (Bun: 4.9 ms). A server that answers its first request: 5.3 ms (Bun: 10.0 ms). A worker
  round trip: 6.8 ms (Bun: 15.4 ms).
- **Memory that goes back to the system.** After 7 GB of buffers made and freed, pechka holds 26 MB. Bun holds 346
  to 380 MB.
- **Memory that does not grow.** 3.6 million requests in a soak test: the heap stays at 1.8 MB from start to end.
- **One 13 MB executable** (Bun: 97.5 MB).
- **Bun's interface.** Bun's APIs, Node's modules, `bun:test` with Bun's output, `bun.lock` byte for byte. What works
  today is listed below.

| Benchmark | pechka: time, memory | Bun 1.3.0: time, memory |
|---|---|---|
| startup (`console.log("hi")`, best of 60) | **3.7 ms**, **14 MB** | 4.9 ms, 29 MB |
| startup (`Bun.serve` and one fetch) | **5.3 ms** | 10.0 ms |
| startup (a WebSocket round trip) | **5.3 ms** | 7.3 ms |
| startup (a worker round trip) | **6.8 ms** | 15.4 ms |
| file_io (64 MB file, 2,000 small files) | **74 ms**, **149 MB** | 185 ms, 172 MB |
| buffers (base64, hex, UTF-8 of 32 MB) | **81 ms**, **261 MB** | 157 ms, 317 MB |
| spawn (400 processes) | **144 ms**, **21 MB** | 182 ms, 61 MB |
| compression (gzip and zstd of 32 MB) | **112 ms**, **152 MB** | 131 ms, 230 MB |
| hashing (64 MB, 200,000 short keys) | **154 ms**, **84 MB** | 177 ms, 144 MB |
| shell (`Bun.$`, 100 commands, a 100 MB pipe) | **119 ms**, **126 MB** | 136 ms, 143 MB |
| fetch_loop (`Bun.serve` and 6,000 fetches) | **122 ms**, **23 MB** | 138 ms, 58 MB |
| websocket (50,000 round trips) | **247 ms**, **20 MB** | 254 ms, 45 MB |
| workers (8 workers, 160,000 messages) | **622 ms**, **85 MB** | 624 ms, 158 MB |
| `Bun.serve` fetch handler, 32 connections | 175,000 to 201,000 requests/s, **20 MB** | 184,000 to 210,000 requests/s, 44 MB |

| | pechka | Bun 1.3.0 |
|---|---|---|
| Executable | **13.2 MB** (11.4 MB stripped; brotli, libdeflate, the libsql engine and the images of its own modules built in) | 97.5 MB |
| Shared libraries it needs | system OpenSSL, zlib, zstd (6.2 MB, shared with other programs) | none (all built in) |

`bench/vs_bun/run.sh` runs the ten benchmarks: the best wall time of five runs and its peak resident memory.
`bench/vs_bun/startup.py` times the start. `bench/load.cpp` loads the server. Run them on your machine.

### Where Bun is still ahead

1. `Bun.serve` under load: 5 to 10% more requests in a second. Both runtimes make the same system calls, and the
   kernel takes 16,000 to 18,500 of the about 21,000 CPU cycles of a request in each. pechka's own part is 3,550
   cycles (3,900 before 2026-11-29), Bun's 3,050; what is left is the engine's speed at running JavaScript. The next
   steps are in `../match-bun.md` (T2-03d: static routes on several threads, an io_uring loop).
2. Fetches against a server in another process: ten at a time take 9.6 to 10.0 us each, Bun's 8.8 to 9.2 us (13.7
   us before pechka's client got a thread of its own). One at a time pechka is faster (26 to 28 us, Bun 29 to 30 us),
   and fifty at a time level (8.0 us).
3. The bundler: 1.4 times slower on the small graph, 1.1 times on the large one (table and causes below).
4. Bun has a dev server and S3, Postgres and Redis clients. pechka does not have them yet.

## Build

1. Put `libscript`, `libcore`, `libhttp` and `libsql` next to this directory.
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

## How it is made

pechka is a facade. The engine (libscript), the loop, the file system and the allocator (libcore), HTTP and
WebSockets (libhttp) and SQL (libsql) are sibling libraries, and pechka binds them to JavaScript. The C++ in `src/` is
thin. The modules a program sees are JavaScript in `js/`, compiled when pechka is built and kept in the executable as
code images. The plan is `../match-bun.md`; what is done is in `PROGRESS.md`.

## The numbers in detail

### Memory that does not grow

1. Large buffers that are freed go back to the OS. `tests/soak/soak_large_buffers.mjs` makes and frees 7 GB of gzip
   and zstd outputs of 1 to 30 MB and reads of a 20 MB file. After it pechka's resident size is 26 MB, 4.5 MB more
   than before; Bun 1.3.0's is 346 to 380 MB, 158 to 189 MB more than before.
2. `tests/soak/soak_serve.mjs` runs `Bun.serve`, fetch, a WebSocket and a worker in rounds. Over 600 rounds (3.6
   million requests, 900,000 WebSocket messages, 900,000 worker messages) the engine's heap stays at 1.8 MB, the C++
   allocator's bytes in use at 6.9 to 7.0 MB, and the resident size without compiled code at 35.4 to 35.5 MB. The
   compiled code grows from 7.0 MB to 8.0 MB in the first 300 rounds and is flat after: the engine compiles a few
   functions late (match-bun.md T0-34). With it the resident size goes from 49.4 MB to 51.5 MB and stays there.
3. The causes (2026-11-28): the C++ allocator has fixed limits, so a block of 2 MiB or more always has a mapping of
   its own (`src/main.cpp`); the engine's pool gives the pages of a freed block back after 250 ms; base64, hex and
   latin1 text take one byte a character.

### What made the difference (2026-11-28)

1. Large buffers are filled through huge pages (2 MiB), not pages of 4 KiB: the engine's pool, file reads and
   decompression ask for them. 128 MiB of first writes take 3.3 ms, not 28 ms.
2. pechka's own modules start from images of their compiled code, made when pechka is built (libscript
   `Context::loadImage`, T0-27): no parse and no compile at the start.
3. base64 and hex are encoded and decoded 48 and 16 bytes at a time (NEON), into and from strings of one byte a
   character (T0-28).
4. A fetch response makes its stream and its Headers object only when the program reads them.
5. Worker messages reuse one writer, one reader and one receive buffer.
6. A server request costs little until the handler asks: the header lines cross to JavaScript as one string, and the
   URL, the Headers object and the client's address are made when they are read. A `Response` made of a string is
   sent as that string.
7. A WebSocket message makes three system calls and no more (one `send`, one `recv`, one `epoll`), on the client
   side too: a frame goes to the socket at once, with no queue and no callback.
8. MD5 is pechka's own (libcore's libhash): 820 MB/s, where OpenSSL 3.0 gives 647 MB/s and Bun 770 MB/s.
9. The engine learned three things from these benchmarks: stores by a symbol key are cached, a number joins a
   string with no table lookup, and BigInt operators on 64-bit values work on one machine word.

The package manager, `bun:sqlite` and the bundler, on the same machine (2026-11-28; best of nine on the fast cores for
`install` and `build`, best of three for `bun:sqlite`, `bench/extra/sqlite.mjs`; the install with an empty cache is
the range of five runs against the registry):

| Task | pechka | Bun 1.3.0 |
|---|---|---|
| `install`: nothing to do (251 packages) | **4.6 ms**, **15 MB** | 5.1 ms, 17 MB |
| `install`: lockfile and cache, no node_modules | **35 ms**, 26 MB | 46 ms, 23 MB |
| `install`: from the cache, no lockfile | 52 ms, 38 MB | 52 ms, 32 MB |
| `install`: 251 packages (express, react, eslint, webpack), empty cache | 0.74 to 0.83 s | 0.72 to 0.90 s |
| `bun:sqlite`: select 100,000 rows | **10.8 ms** | 23.7 ms |
| `bun:sqlite`: a GROUP BY over 100 groups | **6.9 ms** | 13.6 ms |
| `bun:sqlite`: 50,000 point queries | **23.5 ms** | 26.2 ms |
| `bun:sqlite`: 100,000 inserts in a transaction | 42 ms | 42 ms |
| `bun:sqlite`: peak memory of the whole run | **53 MB** | 108 MB |
| `build`: 373 modules (ajv, rxjs, immutable, htmlparser2 and others), 1.0 MB out | 18.2 ms, **41 MB** | 13.2 ms, 60 MB |
| `build`: TypeScript, Babel and chalk, 10.9 MB out | 208 ms, 291 MB | 186 ms, 218 MB |

How these got here, and what is left:

1. `install` with nothing to do took 18 ms, and with an empty cache it waited while the main thread parsed 29 MB of
   registry manifests (now on a worker thread). pechka now keeps the state of its last install
   (`node_modules/.pechka-install`: the hashes of package.json and bun.lock, and each package's package.json by size and
   time). When all is the same, nothing is parsed or resolved. A package that was removed, added by hand or changed is
   still put right.
2. `bun:sqlite` runs on libsql (its own file format, SQLite's SQL). Reads that follow each other share one read
   snapshot, kept only while it is the newest. The inserts took 67 ms; libsql alone takes 28 ms of the 42 ms in C++, and
   the rest is the call from JavaScript for each row. `tests/soak/soak_sqlite.mjs` holds the resident size at 29 MB over 24 rounds.
3. The bundler walks the module graph in native code since 2026-11-29: each file is read, printed and its imports
   resolved on a pool of threads, one work queue for the whole graph (it was a round for each level, with the
   resolution in JavaScript between rounds). What is left is the engine's printer: 25 to 55 MB/s against Bun's 82
   MB/s. The large bundle waits on one 9 MB file (typescript.js, 153 ms); the small one on its largest files
   (`../match-bun.md` T0-33b).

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
