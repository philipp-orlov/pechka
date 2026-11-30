# pechka

**A JavaScript and TypeScript runtime that runs programs written for Bun: faster, in half the memory, from one
17 MB executable (stripped).**

Pechka (PETCH-ka) is Russian for a little stove: small, and it keeps the house warm for months.

pechka runs your `Bun.serve` servers, your `bun:test` suites, Express, Koa and React on the server, and your `bun.lock`.
It is built on the libscript engine, which is made to hold its memory flat for months of uptime.

## Why pechka

Measured against Bun 1.3.0 on the same machine (Linux arm64, 2026-11-29; both on the same five fast cores):

- **pechka's `Bun.serve` answers 3 to 5 times as many requests as Bun's.** A fetch handler: 508,000 to 741,000 requests/s, Bun 164,000
  to 171,000. A JSON handler: 394,000 to 486,000, Bun 155,000 to 167,000. A static route: 1,013,000, Bun 200,000. In
  half the memory: 20 to 23 MB, Bun 35 to 46 MB.
- **Faster in nine of ten benchmarks, level in the tenth.** File I/O 2.6 times, buffers 1.8 times, shell 1.3 times,
  compression, workers, fetch_loop, hashing and spawn 1.1 to 1.3 times. The closest: websocket (level).
- **Less memory in all ten.** A WebSocket echo: 20 MB against 45 MB. Eight workers: 88 MB against 114 MB.
- **Starts in 3.2 ms** (Bun: 5.4 ms). A server that answers its first request: 5.7 ms (Bun: 9.8 ms). A worker
  round trip: 6.9 ms (Bun: 15.4 ms).
- **Memory that goes back to the system.** After 7 GB of buffers made and freed, pechka holds 26 MB. Bun holds 346
  to 380 MB.
- **Memory that does not grow.** 3.6 million requests in a soak test: the heap stays at 1.8 MB from start to end. 22
  million requests at 736,000 requests/s: the resident size stays at 22.8 MB.
- **Programs compiled to one executable start faster and are 5 times smaller.** `pechka build --compile` puts the
  compiled code of the whole program in the file. TypeScript's compiler starts in 78 ms (Bun 130 ms, 80 ms with
  `--bytecode`). A hello world is 19.7 MB (Bun 97.5 MB). See [examples](examples/README.md).
- **One 17 MB executable (stripped) with nothing to install beside it** (Bun: 97.5 MB). OpenSSL, zlib, zstd, brotli and the
  libsql engine are built in, as Bun has them.
- **Bun's interface.** Bun's APIs, Node's modules, `bun:test` with Bun's output, `bun.lock` byte for byte. What works
  today is listed below.

| Benchmark | pechka: time, memory | Bun 1.3.0: time, memory |
|---|---|---|
| startup (`console.log("hi")`, best of 30) | **3.2 ms**, **14 MB** | 5.6 ms, 29 MB |
| startup (`Bun.serve` and one fetch) | **5.7 ms** | 9.8 ms |
| startup (a WebSocket round trip) | **6.0 ms** | 7.1 ms |
| startup (a worker round trip) | **6.9 ms** | 15.4 ms |
| file_io (64 MB file, 2,000 small files) | **67 ms**, **149 MB** | 175 ms, 172 MB |
| buffers (base64, hex, UTF-8 of 32 MB) | **78 ms**, **259 MB** | 144 ms, 317 MB |
| spawn (400 processes) | **90 ms**, **21 MB** | 101 ms, 70 MB |
| compression (gzip and zstd of 32 MB) | **99 ms**, **153 MB** | 125 ms, 231 MB |
| hashing (64 MB, 200,000 short keys) | **153 ms**, **84 MB** | 175 ms, 145 MB |
| shell (`Bun.$`, 100 commands, a 100 MB pipe) | **71 ms**, **126 MB** | 94 ms, 143 MB |
| fetch_loop (`Bun.serve` and 6,000 fetches) | **109 ms**, **25 MB** | 132 ms, 60 MB |
| websocket (50,000 round trips) | 247 ms, **20 MB** | 248 ms, 45 MB |
| workers (8 workers, 160,000 messages) | **332 ms**, **88 MB** | 404 ms, 114 MB |
| `Bun.serve` fetch handler, 32 / 64 connections | **508,000 / 741,000 requests/s**, **21 MB** | 164,000 / 171,000 requests/s, 42 MB |
| `Bun.serve` JSON handler, 32 / 64 connections | **394,000 / 486,000 requests/s**, **23 MB** | 155,000 / 167,000 requests/s, 45 MB |
| `Bun.serve` static route, 32 connections | **1,013,000 requests/s**, **20 MB** | 200,000 requests/s, 35 MB |
| `Bun.sql` (PostgreSQL 15), 20,000 queries at once | **3.8 us a query**, **0.32 s CPU** | 5.5 us a query, 0.78 s CPU |
| `Bun.sql`, one query at a time | **16 to 19 us**, **34 MB** | 20 to 33 us, 73 MB |
| `Bun.redis` (Redis 7), 100,000 pipelined commands | 0.40 to 0.42 us a command (level: the server is the limit), **0.15 s CPU**, **77 MB** | 0.40 to 0.47 us, 0.24 s CPU, 132 MB |
| Promises: `await` of a value, `queueMicrotask`, `Promise.all` (1,000), `then` chains | **35, 29, 61, 278 ns** | 77-99, 86, 92, 342-353 ns |
| Promises: `new Promise` + resolve + `await`, async call chain (2 deep) | **65, 200 ns** | 93-96, 210 ns |
| `Bun.redis`, one command at a time | **13 to 18 us**, **24 MB** | 17 to 22 us, 51 MB |
| `build --compile` executable, start: hello, lodash, TypeScript `transpileModule` (median) | **5.0, 8.7, 78 ms**; **21, 30** MB, 166 MB | 5.5, 11.9, 130 ms; 29, 39, **98 MB** (`--bytecode`: 5.9, 9.8, 80 ms; 175 MB for TypeScript) |

| | pechka | Bun 1.3.0 |
|---|---|---|
| Executable | **19.4 MB** (16.7 MB stripped; OpenSSL, zlib, zstd, brotli, libdeflate, the libsql engine and the images of its own modules built in) | 97.5 MB |
| `build --compile` of hello world, of TypeScript's compiler | **19.7 MB**, **36.6 MB** | 97.5 MB, 106 MB (146 MB with `--bytecode`) |
| Shared libraries it needs | the C and C++ runtimes only: libc, libm, libresolv, libstdc++, libgcc_s (with `-DPECHKA_STATIC_DEPS=OFF`: also the system's OpenSSL, zlib and zstd, and a 13.5 MB executable) | the C runtime only: libc, libm, libpthread, libdl |

`taskset -c 15-19 bench/vs_bun/run.sh` runs the ten benchmarks: the best wall time of five runs and its peak resident
memory. Without `taskset`, a run can land on the machine's slow cores, and the times then vary by up to 40%.
`bench/vs_bun/startup.py` times the start. `bench/serve/run.sh` loads the servers (`bench/serve.md`). The `Bun.sql` and
`Bun.redis` rows run against the Docker containers of `tests/services/run.sh` on the containers' own addresses: through
Docker's port proxy (127.0.0.1) both runtimes wait longer, and in some runs up to a fifth of pechka's single queries wait
1 to 3 ms more (Bun's do not). `bench/clients/` has the four programs. Run them on your machine.

### Where Bun is still ahead

1. Many fetches at the same time against a server in another process: 6.8 to 7.2 us a fetch, Bun 5.7 to 5.9 us
   (`bench/extra/fetch_remote.mjs`, ten or fifty at a time). The program's thread is the limit: the JavaScript of each
   fetch (a promise, its callbacks, the request and response objects). One at a time pechka is faster: 18 us, Bun
   22.7 us.
2. `Bun.serve` on one core: level (fetch handler 167,000 requests/s against 185,000, JSON 150,000 against 148,000).
   pechka is ahead when it can use a second core for the kernel's part of each request. A `Bun.serve` with a
   `websocket` option stays on one thread.
3. The bundler: 1.4 times slower on the small graph, 1.1 times on the large one (table and causes below).
4. The engine, where pechka's JavaScript meets it: regular expressions 1.5 to 9 times slower than JSC, short strings
   interned when made, `JSON.stringify` 1.7 times slower, structured clone (workers' messages) 2.8 times slower
   (`../match-bun.md` T0-42, T0-43, T13-03d).
5. `new Promise` by itself: 17 to 19 ns, Bun 13 ns; `Promise.withResolvers()` by itself 31 ns, Bun 11 ns. libscript runs
   the executor in place (no closure, no call), but makes the promise and its resolve function as cells and frees them by
   count; JSC frees them in bulk. With a resolve and an `await` pechka is ahead (65 ns, Bun 93 to 96) or level (92 ns,
   Bun 90 to 92, for `withResolvers`) (`../match-bun.md` T0-44).
6. A compiled TypeScript compiler (9 MB of JavaScript) runs in 166 MB, Bun's in 98 MB (175 MB with `--bytecode`):
   pechka's executable holds the compiled code of every function, and loads all of it. Without it
   (`--no-bytecode`) the start is 0.74 s against Bun's 0.13 s: libscript's front end parses 23 MB/s, and JSC parses
   lazily (`../match-bun.md` T0-33). `--compile` does not embed files beside the code yet (T14-05).
7. The dev server reloads the page on a change; Bun's hot module replacement keeps it. MySQL and SQLite through
   `Bun.sql`, and Redis Cluster, are not there yet.

## Build

1. Put `libscript`, `libcore`, `libhttp` and `libsql` next to this directory.
2. Install the static libraries of OpenSSL 3, zlib and zstd (on Debian and Ubuntu: `libssl-dev`, `zlib1g-dev`,
   `libzstd-dev`).
3. Run `cmake -S . -B build -DCMAKE_BUILD_TYPE=Release`. Add `-DPECHKA_STATIC_DEPS=OFF` to link the system's shared
   OpenSSL, zlib and zstd instead: a smaller executable that gets the system's security updates of those libraries.
4. Run `cmake --build build -j`.
5. Run `tests/run_js_tests.sh build/pechka` and `tests/run_compile_test.sh build/pechka`.
6. Run `tests/services/run.sh build/pechka` to test the Redis, PostgreSQL and S3 clients. It needs Docker and the
   images `redis:7-alpine`, `postgres:15-alpine` and `minio/minio:RELEASE.2023-03-20T20-16-18Z`; it starts their
   containers (ports 56379, 55432, 59000 on 127.0.0.1) and leaves them running.

## Use

```
pechka file.js [args...]      # also .mjs, .cjs, .ts, .mts
pechka run file.ts
pechka -e 'console.log(1 + 1)'
pechka -p '[1, 2].map((x) => x * 2)'
pechka test                     # *.test.ts and the others, with bun:test
pechka build src/index.ts --outdir out [--minify] [--target bun|node|browser] [--format esm|cjs|iife]
pechka build --compile src/server.ts --outfile server   # one executable, see examples/
pechka install                  # also: add <pkg> [-d] [--exact], remove <pkg>
```

[examples/](examples/README.md) has small programs: hello, a todo web API on `bun:sqlite` compiled to one
executable, a command line tool, and a WebSocket chat.

## How it is made

pechka is a facade. The engine (libscript), the loop, the file system and the allocator (libcore), HTTP and
WebSockets (libhttp) and SQL (libsql) are sibling libraries, and pechka binds them to JavaScript. The C++ is
thin: its headers are in `include/pechka/` and its sources in `src/`, one folder for each module (`rt` the runtime,
`native` the bindings). The modules a program sees are JavaScript in `js/`, compiled when pechka is built and kept in
the executable as code images. The plan is `../match-bun.md`; what is done is in `PROGRESS.md`.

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

### What made the difference (2026-11-29)

1. `Bun.serve` puts connections past the first four on helper threads (libhttp `Server::attach` with helpers). A helper
   does the kernel's part of a request, which is most of its cost, and the program's thread runs only the JavaScript
   handler. Bun does all of it on one thread (`bench/serve.md`).
2. A worker's loop waits 20 us for the next message after work before it sleeps (libnet `IoLoop::setSpin`): no
   system call wakes either thread while messages flow. The mailboxes hold no counted pointers.
3. `JSON.stringify` keeps the names of each object shape from call to call: 397 ns to 85 ns for a small object.
   `Response.json` makes no `Headers` object. `new URL` reads character codes and keeps its last parse: 509 ns to
   85 ns (Bun 235 ns).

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
- `Bun.redis` and `RedisClient`: Redis and Valkey over RESP3, Bun's 170 command methods, `send`, pub/sub,
  pipelining of the commands of one turn, `rediss://`; Bun's replies and errors.
- `Bun.sql`, `SQL` and `Bun.postgres`: PostgreSQL with SCRAM-SHA-256, TLS, tagged-template queries, `sql(object)` and
  the other helpers, `sql.array`, `unsafe`, `values`, `raw`, transactions with savepoints, `reserve`, prepared
  statements and pipelining on a pool of connections; Bun's result arrays and `PostgresError`.
- `Bun.s3`, `S3Client`, `S3File` and `Bun.file("s3://...")`: AWS, MinIO, R2 and other S3 stores, signed requests and
  presigned URLs, ranges, `stat`, `list`, multipart writers.
- HTML imports and the dev server: `import page from "./index.html"` in `Bun.serve` routes serves the page with its
  scripts bundled, its stylesheets joined and its assets hashed; in development it rebuilds on a change and reloads
  the browser. `pechka index.html` runs such a server.
- `bun:sqlite` (`Database`, `Statement`, transactions, `SQLiteError`) on libsql: the same output as Bun for the
  common API; libsql files, not SQLite's. `.toml`, `.yaml` and `.yml` files import as modules.
- `pechka build` and `Bun.build`: a bundle of ES modules, CommonJS, TypeScript, JSX, JSON and text files, with live
  bindings, cycles and top-level `await` as at run time; output as `esm`, `cjs` or `iife`, `--minify` (white space),
  `external`, `define` (`process.env.NODE_ENV` is "development" unless `--production`, as in Bun), assets copied with a
  hash in the name; Bun's command line output and `BuildArtifact`s. Each file is
  printed by the engine (`script::transpile`) as the one function it runs, on all cores. `Bun.Transpiler`
  (`transformSync`, `transform`, `scan`, `scanImports`). Not yet: scope hoisting and tree shaking, code splitting,
  source maps, plugins, CSS and HTML entries.
- `pechka build --compile`: one executable with the program and the compiled code of all of it (`--no-bytecode`: the
  source only), `process.argv`, `Bun.main` and `import.meta.url` as in Bun's executables, `BUN_BE_BUN=1`. Not yet:
  embedded files, other targets, `--compile-exec-argv`.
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
