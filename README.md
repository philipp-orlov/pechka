# pechka

**A drop-in replacement for Bun: the runtime, the package manager, the test runner, the bundler and the script
runner in one 18 MB executable (stripped). Link it as `bun`, and your projects, scripts and CI keep working. Its
server answers 3 to 6 times as many requests as Bun's, in half the memory.**

Pechka (PETCH-ka) is Russian for a little stove: small, and it keeps the house warm for months.

pechka runs your `Bun.serve` servers, your `bun:test` suites, Express, Koa and React on the server. It installs from
your `package.json` and writes your `bun.lock` as Bun does, runs your `package.json` scripts, bundles, and compiles
programs to one executable. It is built on the libscript engine, which is made to hold its memory flat for months of
uptime.

## Use it in place of Bun

1. Build pechka (see [Build](#build)).
2. Put a link named `bun` (and one named `bunx`) to it ahead of Bun on your PATH:
   `ln -s /path/to/pechka ~/.local/bin/bun && ln -s /path/to/pechka ~/.local/bin/bunx`.
3. Run your project as before: `bun install`, `bun run dev`, `bun test`, `bun build`, `bunx <tool>`.

| Bun | pechka | Status |
|---|---|---|
| `bun file.ts`, `bun run file.ts` | the same | done: JavaScript, TypeScript, JSX, ES modules and CommonJS |
| `bun run <script>`, `bun <script>` | the same | done: pre and post scripts, arguments, `node_modules/.bin` on PATH, Bun's messages |
| `bun install`, `bun add`, `bun remove` | the same | done: `bun.lock` of Bun 1.4.5 (version 2, byte for byte; version 1 is read), workspaces, overrides, `file:` and `link:` |
| `bun test` | the same | done: `bun:test` with Bun's output, snapshots, mocks |
| `bun build`, `bun build --compile` | the same | done: one entry point for `--compile`, no embedded files yet |
| `bunx <bin>`, `bun x <bin>` | the same | done: a binary of `node_modules/.bin`, else the package installed into the cache |
| `bun --version` | `1.4.5` when called as `bun` | the Bun version whose behavior pechka matches (`compat/BUN_VERSION`) |
| `bun -e`, `bun -p` | the same | done |
| `bun init` | the same | done: Bun 1.3.0's files byte for byte (`CLAUDE.md` when Claude Code is in use), then `install` |
| `bun update`, `bun outdated` | the same | done: `update` resolves again within the ranges of package.json; `outdated` lists Current, Update and Latest |
| `bun pm ls [--all]`, `bun pm bin`, `bun pm cache [rm]` | the same | done |
| `bun create`, `bun link`, `bun publish`, `bun upgrade`, `bun pm pack`, `bun pm why`, `bun pm version` | | not yet |

What a program can use (the `Bun` object, `bun:sqlite`, `bun:test` and Node's modules) is listed under
[What works](#what-works-m1-in-progress).

## Why pechka

Measured against Bun 1.4.5 on the same machine (Linux arm64, 2026-11-30; both on the same five fast cores). The
comparison with Bun 1.3.0 of 2026-11-29 is in `PROGRESS.md`. Bun 1.4.5 starts in half the time 1.3.0 took, and its
promises and `install` are faster: those rows moved to "Where Bun is ahead". `bun:sqlite` is level with it again on
inserts and point queries, and ahead on selects.

- **pechka's `Bun.serve` answers 3 to 6 times as many requests as Bun's.** A fetch handler: 507,000 to 735,000
  requests/s, Bun 159,000 to 163,000. A JSON handler: 387,000 to 480,000, Bun 150,000 to 152,000. A static route:
  992,000 to 1,018,000, Bun 172,000 to 184,000. In half the memory: 19 to 23 MB, Bun 25 to 44 MB.
- **Faster in nine of ten benchmarks.** File I/O 2.7 times, shell and buffers 1.7 times, workers 1.4 times, fetch_loop
  1.2 times, hashing 1.1 times; compression, spawn and websocket 3 to 4% (near the noise). Bun starts faster (the tenth).
- **Less memory in all ten.** A WebSocket echo: 15 MB against 52 MB. Eight workers: 71 MB against 194 MB. The shell: 121
  MB against 234 MB.
- **Executables 3 to 5 times smaller.** `pechka build --compile` makes a hello world of 21.0 MB (Bun 109 MB) and
  TypeScript's compiler of 37.8 MB (Bun 118 MB, 130 MB with `--bytecode`). lodash starts in 4.8 ms (Bun 7.0 ms, 4.1 ms
  with `--bytecode`). See [examples](examples/README.md).
- **Memory that does not grow.** 3.6 million requests in a soak test: the heap stays at 1.8 MB from start to end. 22
  million requests at 736,000 requests/s: the resident size stays at 22.8 MB.
- **One 18 MB executable (stripped) with nothing to install beside it** (Bun: 107 MB). OpenSSL, zlib, zstd, brotli,
  the libsql engine and the C++ runtime are built in, as Bun has them.
- **Bun's interface.** Bun's APIs, Node's modules, `bun:test` with Bun's output, `bun.lock` byte for byte. The formats, messages
  and error codes are those of Bun 1.4.5 (`compat/BUN_VERSION`): the expected output of each test in `tests/js` is
  Bun 1.4.5's own output. What works today is listed below.

| Benchmark | pechka: time, memory | Bun 1.4.5: time, memory |
|---|---|---|
| startup (`console.log("hi")`, best of 60) | 2.2 ms, **11 MB** | **1.7 ms**, 20 MB |
| startup (`Bun.serve` and one fetch) | 3.5 ms | **2.5 ms** |
| startup (a WebSocket round trip) | 3.6 ms | **3.0 ms** |
| startup (a worker round trip) | **4.4 ms** | 13.2 ms |
| file_io (64 MB file, 2,000 small files) | **64 ms**, **145 MB** | 171 ms, 162 MB |
| buffers (base64, hex, UTF-8 of 32 MB) | **74 ms**, **257 MB** | 123 ms, 280 MB |
| spawn (400 processes) | **90 ms**, **16 MB** | 94 ms, 31 MB |
| compression (gzip and zstd of 32 MB) | **70 ms**, **144 MB** | 73 ms, 203 MB |
| hashing (64 MB, 200,000 short keys) | **142 ms**, **80 MB** | 161 ms, 131 MB |
| shell (`Bun.$`, 100 commands, a 100 MB pipe) | **70 ms**, **121 MB** | 117 ms, 234 MB |
| fetch_loop (`Bun.serve` and 6,000 fetches) | **98 ms**, **19 MB** | 119 ms, 49 MB |
| websocket (50,000 round trips) | **247 ms**, **15 MB** | 255 ms, 52 MB |
| workers (8 workers, 160,000 messages) | **315 ms**, **71 MB** | 455 ms, 194 MB |
| `Bun.serve` fetch handler, 32 / 64 connections | **507,000 / 735,000 requests/s**, **21 MB** | 163,000 / 159,000 requests/s, 41 MB |
| `Bun.serve` JSON handler, 32 / 64 connections | **387,000 / 480,000 requests/s**, **23 MB** | 152,000 / 150,000 requests/s, 44 MB |
| `Bun.serve` static route, 32 / 64 connections | **992,000 / 1,018,000 requests/s**, **20 MB** | 184,000 / 172,000 requests/s, 25 MB |
| `Bun.sql` (PostgreSQL 15), 20,000 queries at once | 2.7 us a query, 0.26 s CPU, 149 MB | **1.8 us**, 0.23 s CPU, **124 MB** |
| `Bun.sql`, one query at a time | 18.2 us on average (p99 52 us), **33 MB** | 17.8 us (p99 33 us), 59 MB |
| `Bun.redis` (Redis 7), 100,000 pipelined commands | 0.41 us a command, 0.15 s CPU, 75 MB | 0.39 to 0.61 us, 0.14 s CPU, **60 MB** |
| `Bun.redis`, one command at a time | **20.5 us** on average, **24 MB** | 22.8 us, 35 MB |
| Promises: `await` of a value, `queueMicrotask`, `Promise.all` (1,000), `then` chains | 35, 28, 61, 278 ns | **17, 18, 24, 85-102 ns** |
| Promises: `new Promise` + resolve + `await`, async call chain (2 deep) | 66, 200 ns | **27, 49 ns** |
| `build --compile` executable, start: hello, lodash, TypeScript `transpileModule` (best) | 3.1, 4.8, 33 ms; 21, **26**, 94 MB | **2.2**, 7.0, 100 ms; 20, 32, 78 MB (`--bytecode`: 2.3, **4.1, 22 ms**; 21, 32, **68 MB**) |

| | pechka | Bun 1.4.5 |
|---|---|---|
| Executable | **20.9 MB** (17.7 MB stripped; OpenSSL, zlib, zstd, brotli, libdeflate, the libsql engine, the C++ runtime and the images of its own modules built in) | 107 MB |
| `build --compile` of hello world, of TypeScript's compiler | **21.0 MB**, **37.8 MB** | 109 MB, 118 MB (130 MB with `--bytecode`) |
| Shared libraries it needs | the C runtime only: libc, libm, libresolv (with `-DPECHKA_STATIC_DEPS=OFF`: also the system's OpenSSL, zlib and zstd) | the C runtime only: libc, libm, libpthread, libdl |

`taskset -c 15-19 bench/vs_bun/run.sh` runs the ten benchmarks: the best wall time of seven runs and its peak resident
memory. Without `taskset`, a run can land on the machine's slow cores, and the times then vary by up to 40%.
`bench/vs_bun/startup.py` times the start. `bench/serve/run.sh` loads the servers (`bench/serve.md`). The `Bun.sql` and
`Bun.redis` rows run against the Docker containers of `tests/services/run.sh` on the containers' own addresses: through
Docker's port proxy (127.0.0.1) both runtimes wait longer. `bench/clients/` has the four client programs and
`bench/extra/` the others (`bench/extra/README.md`). Run them on your machine.

### Where Bun is ahead

1. The start: 1.7 ms for `console.log("hi")`, pechka 2.2 ms (3.2 ms before 2026-11-30: the dynamic linker resolved
   26,000 relocations; pechka is now linked as Bun is). A compiled hello world 2.2 ms, pechka 3.1 ms. With
   `--bytecode`, Bun's compiled TypeScript compiler starts in 22 ms and 68 MB, pechka's in 33 ms and 94 MB (77 ms and
   165 MB before its functions were read at their first calls). What is left of pechka's start: the engine's
   built-in objects (19%), the dynamic linker (20%), the first memory pools (15%) and pechka's own modules.
2. Promises: Bun 1.4.5 is 1.6 to 4 times faster in each case of `bench/extra/promises.mjs` (table above). libscript makes
   each promise and its resolve function as cells and frees them by count; JSC frees them in bulk (`../match-bun.md`
   T0-44).
3. `install` from the cache: 13.8 ms with a lockfile, pechka 23.3 ms; 17.9 ms without one, pechka 41.7 ms (table below).
   With a lockfile most of pechka's time is the 6,230 hard links of the tree (about 10 ms; Bun's tree has 5,752).
4. The bundler: 1.5 times faster on both bundles of `bench/extra/` (table below).
5. `Bun.gzipSync` of 32 MB of one repeated line: 7.6 ms (196 KB out), pechka 43 ms (99.7 KB out): libdeflate against
   Bun's zlib on input this regular. The whole compression benchmark is pechka's (70 ms against 73 ms): zstd
   decompression in one call (4.8 ms, Bun 5.5 ms) and gunzip (5.2 ms, Bun 10.2 ms).
6. `Bun.sql` with many queries at once: 1.8 us a query, pechka 2.7 us. `bun:sqlite` is level on inserts and point
   queries and ahead on selects (table below).
7. Fetches against a server in another process, ten at a time: 8.3 us a fetch, pechka 9.5 us
   (`bench/extra/fetch_remote.mjs`). One at a time pechka is faster (29 us, Bun 35 us); fifty at a time it is level
   (9.0 us).
8. `Bun.serve` on one core: level (fetch handler 159,000 requests/s against 166,000, JSON 146,000 against 151,000;
   static route 197,000 against 174,000). pechka is ahead when it can use a second core for the kernel's part of each
   request. A `Bun.serve` with a `websocket` option stays on one thread.
9. The engine, where pechka's JavaScript meets it: regular expressions 1.5 to 9 times slower than JSC, short strings
   interned when made, `JSON.stringify` 1.7 times slower, structured clone (workers' messages) 2.8 times slower
   (`../match-bun.md` T0-42, T0-43, T13-03d). Single calls measured on 2026-11-30 (`../ls-progress.md` has the
   list): a typed array is five allocations (`new Uint8Array(32)` 96 ns, JSC 3 ns; `subarray` 116 ns against
   18 ns), `str.slice` copies and interns (33 ns against 2 ns), a native getter such as `byteLength` takes 19 ns.
   pechka's own functions go around these where they can: `buf.readUInt32LE` 6.9 ns (Bun 3.9), `Buffer.write` of
   1 KB 71 ns (48), `crypto.randomUUID` 53 ns (42), `Bun.escapeHTML` of 1 KB 105 ns (Bun 159),
   `crypto.randomBytes(16)` 189 ns (Bun 305). `createHash('sha256')` with a hex digest is 440 ns (224).
10. From Bun 1.4.5's `Bun` object, not there yet: `FFI`, `secrets`, `Terminal`, `WebView`, `Image`,
    `FetchSession`, `ModuleGraph`, `generateHeapSnapshot`, `markdown.ansi`, cron jobs registered with the system,
    and `Temporal` (TOML dates are strings). A `Bun.plugin` callback cannot wait for the event loop while a module
    loads (`await Bun.file(path).text()`); it can read with `node:fs` and be `async`.
11. `--compile` does not embed files beside the code yet (T14-05). The dev server reloads the page on a change; Bun's
    hot module replacement keeps it. MySQL and SQLite through `Bun.sql`, and Redis Cluster, are not there yet.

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
pechka run dev [args...]        # a script of package.json (also: pechka dev)
pechka x prettier --check .     # a package's binary (as bunx)
pechka -e 'console.log(1 + 1)'
pechka -p '[1, 2].map((x) => x * 2)'
pechka test                     # *.test.ts and the others, with bun:test
pechka build src/index.ts --outdir out [--minify] [--target bun|node|browser] [--format esm|cjs|iife]
pechka build --compile src/server.ts --outfile server   # one executable, see examples/
pechka install                  # also: add <pkg> [-d] [--exact], remove <pkg>, update, outdated
pechka init                     # a new project, as bun init
pechka pm ls --all              # the dependency tree of the lockfile (also: pm bin, pm cache [rm])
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
   and zstd outputs of 1 to 30 MB and reads of a 20 MB file. After it pechka's resident size is 25.5 MB, 4.3 MB more
   than before; Bun 1.4.5's is 32.3 MB, 18 MB less than before (Bun 1.3.0 kept 346 to 380 MB).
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

The package manager, `bun:sqlite` and the bundler, on the same machine (2026-11-30, against Bun 1.4.5; best of nine
on the fast cores for `install` and `build`, best of five on one fast core for `bun:sqlite`; the install with an empty cache is the range
of five runs against the registry). The fixtures and the method are in `bench/extra/README.md`:

| Task | pechka | Bun 1.4.5 |
|---|---|---|
| `install`: nothing to do (213 packages: express, react, eslint, webpack) | 2.8 ms, **12 MB** | 2.8 ms, 13 MB |
| `install`: lockfile and cache, no node_modules | 23.3 ms, 20 MB | **13.8 ms**, **15 MB** |
| `install`: from the cache, no lockfile | 41.7 ms, 31 MB | **17.9 ms**, **25 MB** |
| `install`: empty cache | 0.73 to 0.99 s | 0.57 to 1.52 s |
| `bun:sqlite`: select 100,000 rows | **6.8 ms** | 10.4 ms |
| `bun:sqlite`: a GROUP BY over 100 groups | **6.7 ms** | 12.9 ms |
| `bun:sqlite`: 50,000 point queries | 17.1 ms | 16.8 ms |
| `bun:sqlite`: 100,000 inserts in a transaction | 27.3 ms | 26.9 ms |
| `bun:sqlite`: peak memory of the whole run | **47 MB** | 85 MB |
| `build`: ajv, rxjs, immutable, htmlparser2, yaml, date-fns (695 modules) | 19.5 ms, **37 MB**, 1.4 MB out | **13.4 ms**, 54 MB, 0.65 MB out |
| `build`: TypeScript, Babel and chalk (257 modules), 11 MB out | 198 ms, 276 MB | **133 ms**, **173 MB** |

How these got here, and what is left:

1. `install` with nothing to do took 18 ms, and with an empty cache it waited while the main thread parsed 29 MB of
   registry manifests (now on a worker thread). pechka now keeps the state of its last install
   (`node_modules/.pechka-install`: the hashes of package.json and bun.lock, and each package's package.json by size and
   time). When all is the same, nothing is parsed or resolved. A package that was removed, added by hand or changed is
   still put right.
2. `bun:sqlite` runs on libsql (its own file format, SQLite's SQL). Reads that follow each other share one read
   snapshot, kept only while it is the newest. The inserts took 67 ms; libsql alone takes 28 ms of the 42 ms in C++, and
   the rest is the call from JavaScript for each row. Since 2026-11-30 each row object takes the shape of the statement's
   first row with its values in place (`Context::objectLike`), parameters are set straight in the statement, and
   libnosql keeps the path down the right edge of a table for ascending inserts: inserts 30.2 to 27.3 ms, a select of
   100,000 rows 10.4 to 6.8 ms, point queries 20.2 to 17.1 ms. `tests/soak/soak_sqlite.mjs` holds the resident size at
   24 MB over 24 rounds.
3. The bundler walks the module graph in native code since 2026-11-29: each file is read, printed and its imports
   resolved on a pool of threads, one work queue for the whole graph (it was a round for each level, with the
   resolution in JavaScript between rounds). What is left is the engine's printer: 25 to 55 MB/s against Bun's 82
   MB/s. The large bundle waits on one 9 MB file (typescript.js, 153 ms); the small one on its largest files
   (`../match-bun.md` T0-33b). Bun's output of the small bundle is half the size of pechka's (0.65 MB against 1.4 MB);
   the cause is not measured yet (`../match-bun.md` T14-30).
4. A `require()` that does not resolve inside a `try` or `catch` block is left for the run, as Bun does (2026-11-30).
   Before, the bundle of Babel stopped at its optional packages.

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
  `Bun.sleep`, `Bun.which`, `Bun.semver`, `Bun.Glob`, `Bun.TOML` and `Bun.YAML` (parse and stringify), `Bun.XML`,
  `Bun.JSONC`, `Bun.JSON5`, `Bun.JSONL`, `Bun.markdown` (html, render, react), `Bun.Archive` (tar and tar.gz),
  `Bun.cron` (in-process jobs and `cron.parse`), `Bun.CSRF`, `Bun.FileSystemRouter`, `Bun.color`, `Bun.sliceAnsi`,
  `Bun.wrapAnsi`, `Bun.stringWidth`, `Bun.plugin` (run time: `module`, `onLoad`, `onResolve` for path specifiers),
  `Bun.Cookie`, `Bun.CookieMap`,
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
