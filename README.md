# pechka

**A drop-in replacement for Bun: the runtime, the package manager, the test runner, the bundler and the script
runner in one 22 MB executable (stripped). Link it as `bun`, and your projects, scripts and CI keep working. Its
server answers 2.5 to 5.5 times as many requests as Bun's, in half the memory or less.**

<table>
<tr>
<td align="center" width="25%"><h2>2.5 to 5.5×</h2><b>the requests of Bun's server.</b><br><sub><code>Bun.serve</code>, static route:<br>948,000 requests/s against 171,000.</sub></td>
<td align="center" width="25%"><h2>Up to 3.7× less memory</h2><b>and less in all ten benchmarks.</b><br><sub>A WebSocket echo: 14 MB against 52 MB.<br>A hello world: 11 MB against 20 MB.</sub></td>
<td align="center" width="25%"><h2>3.5 to 4.4× smaller</h2><b>executables.</b><br><sub>pechka itself: 25.0 MB against 107 MB.<br>A compiled hello world: 25.0 MB against 109 MB.</sub></td>
<td align="center" width="25%"><h2>0 growth</h2><b>over 22 million requests.</b><br><sub>At 754,000 requests/s the resident size<br>stays at 15.8 MB.</sub></td>
</tr>
</table>

<sub>Measured against Bun 1.4.5 on the same machine (Linux arm64). Every figure, its method and the script that
makes it are <a href="#-the-numbers">below</a>. Where Bun is ahead is <a href="#-where-bun-is-ahead">listed too</a>.</sub>

Pechka (PETCH-ka) is Russian for a little stove: small, and it keeps the house warm for months.

pechka runs your `Bun.serve` servers, your `bun:test` suites, Express, Koa and React on the server. It has every
name of Bun 1.4.5's `Bun` object (`Bun.Terminal`, `Bun.WebView`, `Bun.Image`, `bun:ffi` and `Bun.secrets` since
2026-12-03), 153 of Bun's 157 globals, and all 76 of its built-in modules. It installs from
your `package.json` and writes your `bun.lock` as Bun does, runs your `package.json` scripts, bundles, and compiles
programs to one executable. It is built on the [libscript](https://github.com/philipp-orlov/libscript) engine, which
is made to hold its memory flat for months of uptime. On JetStream 3, libscript gives the first result 1.7 times
faster than JavaScriptCore (Bun's engine) and has 5.5 times less memory at its peak (2026-12-01).

**Contents:** [The numbers](#-the-numbers) · [Use it in place of Bun](#-use-it-in-place-of-bun) ·
[Build](#-build) · [Use](#-use) · [What works](#-what-works-m1-in-progress) · [macOS](#-macos) ·
[How it is made](#-how-it-is-made) ·
[The numbers in detail](#-the-numbers-in-detail) · [Where Bun is ahead](#-where-bun-is-ahead)

## 🏁 The numbers

Measured against Bun 1.4.5 on the same machine (Linux arm64, 2026-12-06, with libscript 83a9ce0 and libsql fd70468;
both on the same five fast cores). Rows with another date say so. pechka's figures of the ten benchmarks and of the
four starts are of 2026-12-15, with libscript ce3bc07 (the engine's `Intl` and `Temporal`); Bun's are of 2026-12-06. The comparison with Bun 1.3.0 of 2026-11-29 is in
`PROGRESS.md`. Against Bun 1.4.5, pechka is ahead or level in the ten benchmarks, the servers, `Bun.sql`,
`bun:sqlite`, the bundler and compiled executables. Bun is ahead by 0.2 to 0.3 ms at the start, in `then` chains and
`Promise.all`, in `install` from the cache, and in the single calls listed under
[Where Bun is ahead](#-where-bun-is-ahead).

- **pechka's `Bun.serve` answers 2.5 to 5.5 times as many requests as Bun's.** A fetch handler: 519,000 to 756,000
  requests/s, Bun 155,000 to 175,000. A JSON handler: 407,000 to 507,000, Bun 147,000 to 169,000. A static route:
  918,000 to 948,000, Bun 171,000 to 180,000. In a third to a half of the memory: 13 to 16 MB, Bun 25 to 44 MB.
- **Faster in eight of ten benchmarks, level in two.** File I/O 2.5 times, buffers 2.3 times, shell 1.7 times,
  workers 1.5 times, fetch_loop 1.2 times, hashing 1.2 times; spawn and websocket 4 to 6%; compression is level. The
  start is 2.0 ms against 1.9 ms.
- **Less memory in all ten.** A WebSocket echo: 15 MB against 52 MB. Eight workers: 73 MB against 194 MB. The shell: 119
  MB against 235 MB. A hello world: 11 MB against 20 MB.
- **Executables 3.5 to 4.4 times smaller that start as fast or faster.** `pechka build --compile` makes a hello world
  of 25.0 MB (Bun 109 MB) and TypeScript's compiler of 37.6 MB (Bun 130 MB with `--bytecode`). The compiled TypeScript
  compiler starts in 20.5 ms and 52 MB on one core (Bun with `--bytecode`: 31.3 ms and 67 MB). See
  [examples](examples/README.md).
- **`Bun.sql` in half the CPU and memory.** 20,000 queries at once: 1.5 us a query, 0.12 s of CPU and 58 MB (Bun: 1.8
  us, 0.22 s, 129 MB).
- **The bundler: faster, in less memory.** TypeScript, Babel and chalk in 126 ms (Bun 135 ms); six libraries in 15.9 ms
  and 24 MB (Bun 16.5 ms and 54 MB).
- **Memory that does not grow.** 3.6 million requests in a soak test: the heap stays at 1.8 MB from start to end. 22.6
  million requests at 754,000 requests/s: the resident size stays at 15.8 MB.
- **One 22 MB executable (stripped) with nothing to install beside it** (Bun: 107 MB). OpenSSL, zlib, zstd, brotli,
  the libsql engine and the C++ runtime are built in, as Bun has them. On Windows the system's CNG and SChannel do
  OpenSSL's work.
- **Bun's interface.** Bun's APIs, Node's modules, `bun:test` with Bun's output, `bun.lock` byte for byte. The formats, messages
  and error codes are those of Bun 1.4.5 (`compat/BUN_VERSION`): the expected output of each test in `tests/js` is
  Bun 1.4.5's own output. What works today is listed below.

| Benchmark | pechka: time, memory | Bun 1.4.5: time, memory |
|---|---|---|
| startup (`console.log("hi")`, best of 60) | 2.0 ms, **11 MB** | **1.9 ms**, 20 MB |
| startup (`Bun.serve` and one fetch) | 3.1 ms | **2.7 ms** |
| startup (a WebSocket round trip) | 3.2 ms | **2.9 ms** |
| startup (a worker round trip) | **3.9 ms** | 13.4 ms |
| file_io (64 MB file, 2,000 small files) | **63 ms**, **144 MB** | 161 ms, 161 MB |
| buffers (base64, hex, UTF-8 of 32 MB) | **51 ms**, **254 MB** | 115 ms, 279 MB |
| spawn (400 processes) | **89 ms**, **14 MB** | 95 ms, 31 MB |
| compression (gzip and zstd of 32 MB) | 71 ms, **110 MB** | 71 ms, 203 MB |
| hashing (64 MB, 200,000 short keys) | **138 ms**, **80 MB** | 160 ms, 130 MB |
| shell (`Bun.$`, 100 commands, a 100 MB pipe) | **67 ms**, **119 MB** | 114 ms, 234 MB |
| fetch_loop (`Bun.serve` and 6,000 fetches) | **98 ms**, **19 MB** | 115 ms, 49 MB |
| websocket (50,000 round trips) | **238 ms**, **15 MB** | 248 ms, 52 MB |
| workers (8 workers, 160,000 messages) | **308 ms**, **73 MB** | 450 ms, 194 MB |
| `Bun.serve` fetch handler, 32 / 64 connections | **519,000 / 756,000 requests/s**, **15 MB** | 161,000 to 167,000 / 155,000 to 175,000 requests/s, 41 MB |
| `Bun.serve` JSON handler, 32 / 64 connections | **407,000 / 507,000 requests/s**, **16 MB** | 155,000 to 169,000 / 147,000 to 157,000 requests/s, 43 MB |
| `Bun.serve` static route, 32 / 64 connections | **918,000 / 948,000 requests/s**, **13 MB** | 178,000 to 180,000 / 171,000 to 174,000 requests/s, 25 MB |
| `Bun.sql` (PostgreSQL 15), 20,000 queries at once | **1.5 us** a query, **0.12 s** CPU, **58 MB** | 1.8 us, 0.22 s CPU, 129 MB |
| `Bun.sql`, one query at a time (five runs) | 15.3 to 15.7 us on average (median 15, p99 16 us), **23 MB** | 15.1 to 25.9 us (median 13 to 25, p99 30 to 184 us), 61 MB |
| `Bun.redis` (Redis 7), 100,000 pipelined commands | 0.39 us a command, 0.12 s CPU, **52 MB** | 0.39 us, 0.13 s CPU, 64 MB |
| `Bun.redis`, one command at a time (five runs) | 11.7 to 12.0 us (median), **17 MB** | **11.4 to 11.8 us**, 36 MB |
| Promises: `await` of a value, async call chain (2 deep), `new Promise` + resolve + `await` | **5**, 57, **23 ns** | 17, **51**, 27 ns |
| Promises: `queueMicrotask`, `Promise.all` (1,000), `then` chains, `new Promise` alone | 23, 55, 257, 19 ns | **18, 26, 83, 9 ns** |
| Memory of promises (2026-12-01): 1,000,000 kept; 300,000 async calls that wait | 140 MB; **112 MB** | 131 to 139 MB; 139 MB |
| `build --compile` executable, start on one core: hello, lodash, TypeScript `transpileModule` (best of 60) | 1.4, 3.3, **20.5 ms**; 20, **24**, **52 MB** | with `--bytecode`: 1.4, **3.1**, 31.3 ms; 20, 31, 67 MB |

| | pechka | Bun 1.4.5 |
|---|---|---|
| Executable | **25.0 MB** (21.6 MB stripped; OpenSSL, zlib, zstd, brotli, libdeflate, the libsql engine, the C++ runtime and the images of its own modules built in) | 107 MB |
| `build --compile` of hello world, of TypeScript's compiler | **25.0 MB**, **37.6 MB** | 109 MB, 118 MB (130 MB with `--bytecode`) |
| Shared libraries it needs | the C runtime only: libc, libm, libresolv (with `-DPECHKA_STATIC_DEPS=OFF`: also the system's OpenSSL, zlib and zstd) | the C runtime only: libc, libm, libpthread, libdl |

`taskset -c 15-19 bench/vs_bun/run.sh` runs the ten benchmarks: the best wall time of seven runs and its peak resident
memory. Without `taskset`, a run can land on the machine's slow cores, and the times then vary by up to 40%.
`bench/vs_bun/startup.py` times the start. `bench/serve/run.sh` loads the servers (`bench/serve.md`). The `Bun.sql` and
`Bun.redis` rows run against the Docker containers of `tests/services/run.sh` on the containers' own addresses: through
Docker's port proxy (127.0.0.1) both runtimes wait longer. `bench/clients/` has the four client programs and
`bench/extra/` the others (`bench/extra/README.md`). Run them on your machine.

## 🔁 Use it in place of Bun

1. Build pechka (see [Build](#-build)).
2. Put a link named `bun` (and one named `bunx`) to it ahead of Bun on your PATH:
   `ln -s /path/to/pechka ~/.local/bin/bun && ln -s /path/to/pechka ~/.local/bin/bunx`.
3. Run your project as before: `bun install`, `bun run dev`, `bun test`, `bun build`, `bunx <tool>`.

| Bun | pechka | Status |
|---|---|---|
| `bun file.ts`, `bun run file.ts` | the same | done: JavaScript, TypeScript, JSX, ES modules and CommonJS |
| `bun run <script>`, `bun <script>` | the same | done: pre and post scripts, arguments, `node_modules/.bin` on PATH, Bun's messages |
| `bun install`, `bun add`, `bun remove` | the same | done: `bun.lock` of Bun 1.4.5 (version 2, byte for byte; version 1 is read), workspaces, overrides, `file:` and `link:` |
| `bun test` | the same | done: `bun:test` with Bun's output, snapshots, mocks |
| `bun build`, `bun build --compile` | the same | done: one entry point for `--compile`, with the files it imports `with { type: "file" }` inside |
| `bunx <bin>`, `bun x <bin>` | the same | done: a binary of `node_modules/.bin`, else the package installed into the cache |
| `bun --version` | `1.4.5` when called as `bun` | the Bun version whose behavior pechka matches (`compat/BUN_VERSION`) |
| `bun -e`, `bun -p` | the same | done |
| `bun init` | the same | done: Bun 1.3.0's files byte for byte (`CLAUDE.md` when Claude Code is in use), then `install` |
| `bun update`, `bun outdated` | the same | done: `update` resolves again within the ranges of package.json; `outdated` lists Current, Update and Latest |
| `bun pm ls [--all]`, `bun pm bin`, `bun pm cache [rm]` | the same | done |
| `bun create`, `bun link`, `bun publish`, `bun upgrade`, `bun pm pack`, `bun pm why`, `bun pm version` | | not yet |

What a program can use (the `Bun` object, `bun:sqlite`, `bun:test` and Node's modules) is listed under
[What works](#-what-works-m1-in-progress).

## 🔧 Build

pechka builds on Linux with GCC or Clang (C++17), on Windows x64 with clang-cl ([Build on
Windows](#build-on-windows)), and on macOS arm64 with Apple clang ([Build on macOS](#build-on-macos)). The figures in this document come from GCC 13.3 on arm64. The libraries it is made of
are git submodules in `deps/`: you need no other checkout.

### What you need

1. Linux, `git`, CMake 3.16 or later, and a C++17 compiler.
2. The development packages of OpenSSL 3, zlib, zstd, brotli and libdeflate, with their static libraries. On Debian
   and Ubuntu:

   ```
   sudo apt install build-essential cmake git libssl-dev zlib1g-dev libzstd-dev libbrotli-dev libdeflate-dev
   ```

### Build pechka

1. Get the source with its submodules:

   ```
   git clone --recurse-submodules https://github.com/philipp-orlov/pechka.git
   cd pechka
   ```

   If you cloned without `--recurse-submodules`, run `git submodule update --init`.
2. Configure a release build:

   ```
   cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
   ```

3. Build. This takes less than a minute on 20 cores:

   ```
   cmake --build build -j
   ```

4. Find the executable at `build/pechka` (25.0 MB). Run `strip build/pechka` to make it 21.2 MB.
5. Run the tests:

   ```
   tests/run_js_tests.sh build/pechka        # 128 programs; the expected output of each is Bun 1.4.5's
   tests/run_serve_test.sh build/pechka
   bash tests/run_compile_test.sh build/pechka
   ```

   `ctest` in the `build` directory runs the same three.
6. To use pechka in place of Bun, put links named `bun` and `bunx` ahead of Bun on your PATH:

   ```
   ln -s "$PWD/build/pechka" ~/.local/bin/bun
   ln -s "$PWD/build/pechka" ~/.local/bin/bunx
   ```

### Build options

| Option | Default | What it does |
|---|---|---|
| `-DPECHKA_STATIC_DEPS=OFF` | `ON` | Links the system's shared OpenSSL, zlib and zstd: a smaller executable that gets the system's security updates of those libraries. `ON` builds them in, as Bun has them. |
| `-DPECHKA_FAST_START=OFF` | `ON` | Builds a position-independent executable. `ON` links pechka position-dependent with the C++ runtime inside: the dynamic linker then resolves a few hundred relocations at the start, not 26,000. |
| `-DPECHKA_BUILD_TESTS=OFF` | `ON` | Leaves the three tests out of `ctest`. |
| `-DPECHKA_SCRIPT_DIR=<dir>`, `-DPECHKA_CORE_DIR=<dir>`, `-DPECHKA_HTTP_DIR=<dir>`, `-DPECHKA_SQL_DIR=<dir>`, `-DPECHKA_NOSQL_DIR=<dir>`, `-DPECHKA_WASM_DIR=<dir>` | `deps/<library>` | Builds against another checkout of libscript, libcore, libhttp, libsql, libnosql or libwasm. |

### Build on Windows

Tested on Windows 11 x64 with Visual Studio 2022, LLVM 23.1.7 and Git for Windows. The libraries are the git
submodules in `deps/`, as on Linux. Run the scripts from Git Bash. They build into `../build`.

1. Install Visual Studio 2022 or its Build Tools with the C++ workload and a Windows 11 SDK.
2. Install CMake, Ninja 1.10 or later and Git for Windows.
3. Install LLVM, or unpack it into `../build/llvm`. MSVC's own compiler cannot build libscript.
4. Run `git submodule update --init`.
5. Run `tests/scripts/win_deps.sh`. It gets zlib, zstd, brotli and libdeflate and builds them as static libraries into
   `../build/winprefix-mt`. You need no OpenSSL.
6. Run `tests/scripts/win_cfg_release.sh`. Run it again after a change of a `CMakeLists.txt`. To build against your
   own checkout of a library, add its `PECHKA_*_DIR` option.
7. Run `tests/scripts/win_build_release.sh`. Find the executable at `../build/pechka-win64/pechka.exe` (18.9 MB).
8. Run `tests/scripts/win_test.sh`. It runs the JavaScript, serve and compile tests. See [Windows](#-windows).

Without Git Bash, open the "x64 Native Tools Command Prompt for VS 2022". Configure with `-G Ninja
-DCMAKE_BUILD_TYPE=Release -DCMAKE_C_COMPILER=clang-cl -DCMAKE_CXX_COMPILER=clang-cl -DCMAKE_LINKER=lld-link
-DCMAKE_AR=llvm-lib -DCMAKE_PREFIX_PATH=<the prefix of the four libraries>` and build as on Linux.

### Build on macOS

Tested on macOS 26 on Apple silicon with Apple clang 21. The libraries are the git submodules in `deps/`, as on Linux.
The scripts build into `../build`.

1. Install the Xcode command line tools, and then CMake, Ninja and OpenSSL 3: `brew install cmake ninja openssl@3`.
2. Get the source with its submodules, as in [Build pechka](#build-pechka). In a clone without them, run
   `git submodule update --init`.
3. Run `tests/scripts/mac_deps.sh`. It gets zlib, zstd, brotli and libdeflate and builds them as static libraries into
   `../build/macprefix`.
4. Run `tests/scripts/mac_cfg_release.sh`, and then `tests/scripts/mac_build_release.sh`. Find the executable at
   `../build/pechka-mac/pechka` (20.7 MB).
5. Run `tests/scripts/mac_test.sh < /dev/null`. It runs the three test scripts, with a stand-in for GNU `timeout`,
   which macOS does not have. Expect the 118 tests to pass.

`mac_cfg_release.sh` passes its arguments to CMake: to build against another checkout of a library, give it a
`-DPECHKA_*_DIR` option. Without the scripts, configure with
`-DCMAKE_PREFIX_PATH="<the prefix of the four libraries>;$(brew --prefix openssl@3)"` and build as on Linux. See
[macOS](#-macos) for what differs.

### Tests that need services

1. Install Docker and get the images `redis:7-alpine`, `postgres:15-alpine` and
   `minio/minio:RELEASE.2023-03-20T20-16-18Z`.
2. Run `tests/services/run.sh build/pechka` to test the Redis, PostgreSQL and S3 clients. It starts the containers
   (ports 56379, 55432, 59000 on 127.0.0.1) and leaves them running.
3. Install Chrome, Chromium or a Playwright `chrome-headless-shell` (or set `BUN_CHROME_PATH`). Run
   `tests/webview/run.sh build/pechka` to test `Bun.WebView`. Set `PECHKA_WEBVIEW_NO_SANDBOX=1` where Chrome cannot
   make its sandbox (a container, or a kernel that restricts user namespaces).
4. Run `tests/ffi/run.sh build/pechka` to test `bun:ffi`. It needs a C compiler for its test library.
5. Run `tests/secrets/run.sh build/pechka` to test `Bun.secrets`. On Linux it needs libsecret and `dbus-run-session`;
   it uses a keyring of its own, not yours.

### A build with the address sanitizer

1. Run `cmake -S . -B build-dbg -DCMAKE_BUILD_TYPE=RelWithDebInfo -DCMAKE_CXX_FLAGS="-fsanitize=address -fno-omit-frame-pointer"`.
2. Run `cmake --build build-dbg -j`.
3. Run the tests with `ASAN_OPTIONS=detect_leaks=0:detect_stack_use_after_return=0`. Two tests that depend on
   timing (`async_local_storage`, `event_loop_order`) can differ under it.

### Update

1. Run `git pull`.
2. Run `git submodule update --init`. It moves each library to the commit this version of pechka was tested with.
3. Run `cmake --build build -j`.

### Work on a library

1. Change the library in `deps/<library>`, or point the build at your checkout with a `PECHKA_*_DIR` option.
2. Build and test pechka.
3. Commit in the library and push it.
4. In pechka, move the submodule to that commit and record it: `git -C deps/<library> checkout <commit>`, then
   `git add deps/<library>` and commit.

## ⚡ Use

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

## ✅ What works (M1, in progress)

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
  `upgrade`, and clients), `tls` (clients, STARTTLS, servers), `crypto` (hashes, HMAC, random, ciphers, keys and
  certificates; on OpenSSL, and on CNG on Windows),
  `zlib` (deflate, gzip, brotli and zstd), `assert`, `tty`, `diagnostics_channel`, `v8`, `readline`, `perf_hooks`,
  `punycode`, `dns`, `dgram`, `vm` (contexts share the program's built-ins), `worker_threads` (and the
  Web `Worker`; a `SharedArrayBuffer` in a message or in `workerData` is the same memory in both threads, for
  `Atomics`, 2026-12-15), `async_hooks` (`AsyncLocalStorage` follows `await`, timers and ticks). Express, Koa and ws run.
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
  `Bun.listen`, `Bun.connect`, `Bun.udpSocket`, `Bun.dns`, the `readableStreamTo*` readers and other members. Every
  name of Bun 1.4.5's `Bun` object is there.
- `Bun.Terminal` and the `terminal` option of `Bun.spawn`: a child on a pseudo-terminal, with `write`, `resize`,
  `setRawMode`, the mode flags and the `data`, `exit` and `drain` callbacks. On Windows the terminal is a pseudo
  console (ConPTY).
- `Bun.WebView` on the Chrome backend: a headless browser over the DevTools pipe or a WebSocket; `navigate`,
  `evaluate`, `click`, `type`, `press`, `scroll`, `screenshot`, `resize`, the console, and raw `cdp` calls and
  events. The `webkit` backend (macOS) is not there.
- `bun:ffi` and `Bun.FFI`: `dlopen`, `linkSymbols`, `CFunction`, `JSCallback`, pointers, `read`, `CString`,
  `toArrayBuffer`, with Bun's conversions and errors (arm64 and x86-64; no code is generated). Not yet: `cc`.
- `Bun.secrets`: `get`, `set` and `delete` in the system's store (the Secret Service on Linux, with Bun's schema;
  the Keychain on macOS; the Credential Manager on Windows is written and not tested).
- `Bun.Image`: PNG, JPEG, GIF and BMP decoded and PNG and JPEG encoded by pechka's own codecs, with `resize` (Bun's
  ten filters), `rotate`, `flip`, `flop`, `modulate`, `placeholder` and `metadata`; the pixels are Bun's, and a
  baseline JPEG is byte for byte Bun's. Not yet: WebP, AVIF, HEIC and TIFF (no codec).
- `HTMLRewriter`: a streaming tokenizer, lol-html's selectors, the element, text, comment, doctype and end handlers
  (sync and async), on a string, bytes or a `Response`.
- `Bun.FetchSession`, `Bun.ModuleGraph`, `Bun.markdown.ansi`, `Bun.registerMacro` and macro imports
  (`with { type: "macro" }`, at load time), `Bun.generateHeapSnapshot` (the form only: the engine has no heap walk),
  the `Bun.unsafe` members, `Bun.cron(path, schedule, title)` in the user's crontab (Linux), `bun:jsc`.
- `Bun.redis` and `RedisClient`: Redis and Valkey over RESP3, Bun's 170 command methods, `send`, pub/sub,
  pipelining of the commands of one turn, `rediss://`; Bun's replies and errors.
- `Bun.sql`, `SQL` and `Bun.postgres`: PostgreSQL with SCRAM-SHA-256, TLS, tagged-template queries, `sql(object)` and
  the other helpers, `sql.array`, `sql.json`, `unsafe`, `file`, `simple`, `values`, `raw`, `cancel`, transactions with
  savepoints and distributed transactions, `reserve`, `listen` and `notify`, prepared statements and pipelining on
  a pool of connections; the options `idleTimeout`, `maxLifetime`, `prepare`, `bigint` and `transform` (`SQL.camel`,
  `pascal`, `kebab`); Bun's `SQLResultArray`, parameter types and `PostgresError` (`tests/services/postgres.out` is
  Bun 1.4.5's output).
- `Bun.s3`, `S3Client`, `S3File` and `Bun.file("s3://...")`: AWS, MinIO, R2 and other S3 stores, signed requests and
  presigned URLs, ranges, `stat`, `list`, multipart writers.
- HTML imports and the dev server: `import page from "./index.html"` in `Bun.serve` routes serves the page with its
  scripts bundled, its stylesheets joined and its assets hashed; in development it rebuilds on a change and reloads
  the browser. `pechka index.html` runs such a server.
- `bun:sqlite` (`Database`, `Statement`, transactions, `SQLiteError`) on libsql: the same output as Bun for the
  common API; libsql files, not SQLite's. `node:sqlite` and the SQLite adapter of `Bun.sql` (`sqlite://`,
  `:memory:`, `{ adapter: "sqlite" }`) run on it. `.toml`, `.yaml` and `.yml` files import as modules.
- `pechka build` and `Bun.build`: a bundle of ES modules, CommonJS, TypeScript, JSX, JSON and text files, with live
  bindings, cycles and top-level `await` as at run time; output as `esm`, `cjs` or `iife`, `--minify` (white space),
  `external`, `define` (`process.env.NODE_ENV` is "development" unless `--production`, as in Bun), assets copied with a
  hash in the name; Bun's command line output and `BuildArtifact`s. Each file is
  printed by the engine (`script::transpile`) as the one function it runs, on all cores. `Bun.Transpiler`
  (`transformSync`, `transform`, `scan`, `scanImports`). Not yet: scope hoisting and tree shaking, code splitting,
  source maps, plugins, CSS and HTML entries.
- `pechka build --compile`: one executable with the program and the compiled code of all of it (`--no-bytecode`: the
  source only), `process.argv`, `Bun.main` and `import.meta.url` as in Bun's executables, `BUN_BE_BUN=1`; the files
  a program imports `with { type: "file" }` are inside it (`Bun.embeddedFiles`, and `Bun.file`, `node:fs`, `fetch`
  and `Bun.serve` read them under `/$bunfs/root/`). Not yet: other targets, `--compile-exec-argv`.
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
  `Request`, `Response`, `crypto.subtle` with `CryptoKey` (digests, HMAC, AES, RSA, ECDSA, ECDH, Ed25519, X25519,
  HKDF, PBKDF2), `MessageChannel`, `MessagePort`, `BroadcastChannel`, `CompressionStream`, `DecompressionStream`,
  the `Performance` classes, `URLPattern`, `DisposableStack`, `AsyncDisposableStack`, `SuppressedError`, `alert`,
  `confirm`, `prompt`, `BuildMessage`, `ResolveMessage`. Of Bun 1.4.5's 157 global names, one is not there:
  `ShadowRealm` (the engine has none). `Temporal` is the engine's (2026-12-15).
- `WebAssembly` on [libwasm](deps/libwasm) (2026-12-04): `validate`, `compile`, `instantiate` and their streaming
  forms, `Module` (`imports`, `exports`, `customSections`), `Instance`, `Memory`, `Table`, `Global`,
  `CompileError`, `LinkError`, `RuntimeError`. WebAssembly 2.0 without vectors: 33,777 of the specification's test
  commands pass, and the 19 that fail use features that are not there. On arm64 and x86-64 (Linux, macOS, Windows)
  each function is compiled to machine code at its first call, with the bodies of small functions built into their callers; other machines run an interpreter (on this arm64 machine the interpreter takes 0.47 s for
  `fib(35)` and the machine code 0.016 s; Bun 0.026 s). Instances, tables and globals that refer to each other through JavaScript are
  freed when nothing else holds them (2026-12-06). Not there: SIMD, threads, exceptions, tail calls, garbage-collected types, 64-bit memories, and the import
  of a `.wasm` file as a module. Against Bun: see [Where Bun is ahead](#-where-bun-is-ahead), 12.
- `Intl` on the system's ICU (2026-12-05; the engine's own since 2026-12-15, and `Temporal` with it): `Collator`, `DateTimeFormat`, `DisplayNames`, `DurationFormat`,
  `ListFormat`, `Locale` (with its week, hour cycle and time zone data), `NumberFormat`, `PluralRules`,
  `RelativeTimeFormat`, `Segmenter`, `getCanonicalLocales` and `supportedValuesOf`, and the locale methods of
  `Number`, `BigInt`, `Date`, `String`, `Array` and the typed arrays. `Date`'s `toString` shows the long zone name
  ("Pacific Standard Time"), as Bun. The engine loads ICU when a program first uses it: `libicuuc` and `libicui18n` of
  version 68 or later on Linux, `libicucore` on macOS (tested, see the macOS section), `icu.dll` on Windows (tested, see the Windows section). The
  text follows the system's ICU data: 74 on Ubuntu 24.04, where Bun has 78.3 built in. With no ICU, `Intl` is
  `undefined` and the locale methods give the engine's en-US text. test262 `intl402` without `Temporal`: 1,237 of
  1,282 pass (Bun 1,239). Of the 7 that only Bun passes, 6 need ICU 78 data and 1 is an engine limit (an array
  length past 2^32 - 2). Those figures, and the timings of `Intl` in the Windows and macOS sections, are of pechka's
  own `Intl`, before the move to the engine's. The engine's tool passes 3,391 of the 3,421 tests of `intl402`, `Temporal` included.
  The error messages of `Intl` and of `DisposableStack` are the engine's, not JavaScriptCore's.
  The six WebAssembly workloads of JetStream 3 against Node 22 (V8), ms for an iteration after the first: hashset
  7.1 (Node 9.0), zlib 29.9 (31.2), tsf 14.1 (14.1), quicksort 8.2 (7.2 to 8.1), gccloops 15.2 (13.8), richards
  53.0 (17.6). `node:wasi` runs preview 1 programs on it: arguments, the environment, clocks, random numbers, the
  standard streams and files below the `preopens` folders; no sockets and no `poll_oneoff`.
- Every module of Bun's `builtinModules` loads, with Bun's export names but for a few internal ones. New since
  2026-12-03: `node:test`, `node:sqlite`, `node:cluster` and `child_process.fork` with an IPC channel, `node:repl`,
  `node:domain`, `node:inspector`, `node:constants`, `stream/consumers`, `ws` and `undici` from inside, the whole
  of `node:crypto` (`KeyObject`, sign and verify, key generation, Diffie-Hellman, `X509Certificate`). In part:
  `node:http2` (constants and settings; no sessions), `node:wasi` (preview 1 without sockets), `vm.SourceTextModule`.

Linux (arm64 and x64), Windows x64 and macOS arm64.

## 🪟 Windows

pechka runs on Windows x64 since 2026-12-01. It is the same program: the JIT writes the same code as on Linux x64, and
the event loop is IOCP.

- **No OpenSSL.** `crypto` is on CNG, with libcore's libhash for the digests that CNG does not have. TLS is on SChannel
  and checks certificates against the Windows certificate store. Ciphers, HMACs, PBKDF2, scrypt and digests give the
  bytes that OpenSSL gives on Linux, and certificate errors have the same codes.
- **Keys and certificates without OpenSSL.** `KeyObject`, `sign` and `verify`, RSA encryption, key generation,
  `diffieHellman`, ECDH, HKDF, primes, `X509Certificate`, SPKAC and Web Crypto's RSA, ECDSA, ECDH, Ed25519 and X25519
  work on Windows too (`src/native/pkey_win_*.inc`). CNG does the private operations of RSA and of P-256, P-384, P-521
  and secp256k1, and makes keys of RSA with the exponent 65537. pechka's own code does the formats (DER, PEM,
  encrypted PKCS#8, X.509), the paddings of RSA, Ed25519 and X25519, and keys of RSA with other exponents. OpenSSL reads
  the keys that it writes. DSA, Ed448, X448 and secp224r1 are not there. An error has a code `ERR_OSSL_...` as on
  Linux, but not OpenSSL's message. AES key wrap, and AES-GCM with a nonce that is not 12 bytes or a tag shorter than
  12 bytes, are done over CNG's AES.
- **One executable.** `pechka.exe` is 18.9 MB and needs nothing beside it: the C++ runtime is built in, and the C
  runtime is the one in Windows 10 and later. The crypto, TLS and DNS libraries of Windows load at their first use.
- **Windows behavior.** `process.platform` is `win32`, `path` is `path.win32`, and file names are UTF-8. The shell of
  `child_process` and of package scripts is `cmd.exe`. `build --compile` makes a `.exe`.
- **A TLS server's key.** SChannel uses the key in another process (LSASS), so the key goes into the user's key store
  while the server runs, and is deleted after. If pechka crashes, the key stays there as `libhttp-tls-<pid>-...`.
- **Package binaries and workspaces.** Windows gives symbolic links only with Developer Mode. `install` writes
  `node_modules/.bin/<name>.cmd` for each binary. For a `node` or `bun` shebang, the `.cmd` runs pechka. A workspace is
  a junction. `fs.symlink` makes a junction for the type `junction`.
- **Time zones.** `Bun.cron` reads named time zones from the system's ICU (`icu.dll`, Windows 10 1903 and later). So
  does `Date`: a named `TZ` (`America/New_York`), given at start or set in `process.env.TZ`, and `setTimeZone` of
  `bun:jsc` work as on Linux. Git Bash removes `TZ` from the environment of a Windows program; use `cmd` or
  PowerShell to give it.
- **`Intl`.** It runs on the system's `icu.dll` (ICU 72.1 and the zone data 2022g on Windows 11), which pechka loads at
  the first use. `icu.dll` exports only the functions that ICU calls stable. Thus `PluralRules.prototype.selectRange`
  reads CLDR's plural ranges from ICU's data itself. `Date`'s text shows the long zone name, as on Linux. test262
  `intl402` without `Temporal`: 1,235 of 1,284 pass. Two failures come from ICU 72: it has no `Asia/Urumqi` and no
  `Asia/Kashgar`, and it gives the era "AH" to a year before the Hijra. pechka sets ICU's default locale from the
  user's locale name. Else `icu.dll` reads the user's settings for it, which takes 7 ms. A process that makes one
  `Intl.NumberFormat` takes 4 ms more than `-e 1`, and one `Intl.DateTimeFormat` 5 to 7 ms more.
- **WebAssembly.** libwasm makes the same machine code as on Linux x64. The six WebAssembly workloads of JetStream 3
  against Node 26 (V8) on the same machine (i7-1165G7), ms for the best iteration after the first: hashset 28.2 (Node
  25.2), zlib 52.2 (46.5), tsf 18.8 (15.7), quicksort 27.5 (23.9), gccloops 23.1 (18.5), richards 83.0 (16.7).
  Inlining changed none of them by more than 5%: their time is in loops, not in calls of small functions. richards
  is calls from JavaScript into WebAssembly (see [Where Bun is ahead](#-where-bun-is-ahead), 12).
- **bun:ffi.** Calls and callbacks use the Windows x64 convention. `long` has 32 bits, and a function of the C library
  has its UCRT name: `_strtoui64`, not `strtoul`, for a number of 64 bits.
- **Unix sockets.** `net.listen` and `net.connect` take a path (`C:\x\y.sock`) on an `AF_UNIX` socket (Windows 10
  1803 and later), and `fs.stat` shows the socket as a socket.
- **Archives.** `Bun.Archive` keeps only the read-only bit of a file mode. It makes symbolic links only with Developer
  Mode. Windows removes a dot at the end of a name, so extraction of an entry named `...` fails.
- **`fs.watch`.** A watcher is a thread that waits on `ReadDirectoryChangesW`. A recursive watcher gets the names below
  the directory with `\`, as Node gives them on Windows. A file is watched through its directory.
- **`Bun.Terminal`.** The terminal is a pseudo console (ConPTY, Windows 10 1809 and later). A child on it gets the
  console's size, and `resize` changes it. What the child prints comes back as the console draws it, with escape
  sequences. The console has no termios: the four flag members are 0, and `setRawMode` and a flag set do nothing.
  The stream ends when the last child on the console exits after `close` of the terminal's slave, as on POSIX, and
  `close` ends the children. `\x03` reaches a child as Ctrl+C, but not when pechka itself was started with Ctrl+C
  ignored (as under Git Bash's `timeout`): Windows gives that state to each child.
- **Not done yet.** The bundler walks the module graph in JavaScript, not in C++. `Bun.cron` in the system's scheduler
  is not written for Windows.
- **Not tested yet.** `tests/webview/run.sh` (`Bun.WebView` with Chrome) and `tests/secrets/run.sh` (`Bun.secrets` in
  the Credential Manager) were not run on Windows.
- **Tests.** All 117 JavaScript tests that the runner runs on Windows pass, and the serve and compile tests pass
  (2026-12-04). The runner skips `bun_terminal` and `cron_os` (POSIX only); `bun_terminal_conpty` runs on Windows
  only. Five tests have their Windows output in `<name>.win32.out`:
  - `archive`: file modes, symbolic links and names with a dot at the end.
  - `fs_router`: a directory name with a dot at the end.
  - `node_fs_more`: file modes, `\` in the paths of directory entries, and the POSIX constants.
  - `node_more_exports`: Windows paths in `url` and `path`, and the error numbers of Windows.
  - `node_process`: no `setuid` and its group, and `umask`.
- `archive.win32.out` is correct for an account without Developer Mode.

Speed against Linux x64 on the same machine (an i7-1165G7 laptop, Linux in WSL 2):

| | Windows x64 | Linux x64 |
|---|---|---|
| JIT: numbers, floats, method calls (ms) | 58, 46, 34 | 58, 46, 34 |
| JIT: arrays, JSON, regular expressions, Map (ms) | 138, 15, 39, 143 | 188, 83, 37, 133 |
| hashing, compression, buffers (ms) | 251, 130, 163 | 228, 109, 127 |
| fetch_loop, websocket (ms) | 315, 1,232 | 204, 481 |
| file_io, spawn (ms) | 1,458, 8,040 | 121, 242 |
| workers (ms) | 1,710 | 5,338 |

Most of the gap is in Windows itself, measured without pechka. A loopback TCP round trip takes 15.7 us, more than
pechka's whole WebSocket round trip on Linux (9.6 us). Creating 2,000 small files takes 470 to 1,200 ms with Defender
on, from C++ and from Node alike. One Git for Windows `true` or `echo` costs about 19 ms to start, in Node too.

## 🍎 macOS

pechka runs on macOS arm64 since 2026-12-02. It is the same program: the JIT writes the code of Linux arm64, and the
event loop is kqueue.

- **The JIT's memory.** macOS does not let a page be writable and executable at once. The code region is mapped two
  times: one view to write, one to run. The hardened runtime refuses this, so a notarized build needs another way
  (`MAP_JIT`) that is not written yet.
- **macOS behavior.** `process.platform` is `darwin`. Children start with `posix_spawn`, and a child's exit comes
  through kqueue. Memory that is given back leaves the footprint at once (`MADV_FREE_REUSABLE`).
- **Not done yet.** `PECHKA_FAST_START` does nothing on macOS. A worker's loop does not wait for its next message
  before it sleeps: that wait makes round trips slower there.
- **`fs.watch`.** A watcher is one FSEvents stream. CoreServices is loaded at the first watch, not at every start.
  FSEvents also gives what happened shortly before the watch began: pechka drops an event for a file whose change
  time is older than the watch.
- **`Intl`.** It runs on the system's `/usr/lib/libicucore.dylib` (ICU 78.1 on macOS 26.6), which pechka loads at the
  first use. A comparison of 344 lines (12 locales, every `Intl` class, the locale methods, `TZ` and `LANG`) gives
  Bun's text but for Apple's data: `Intl.supportedValuesOf` has the currency `LSM` and 8 regional calendars
  (`bangla`, `gujarati`, `kannada`, `marathi`, `odia`, `tamil`, `telugu`, `vikram`) that Bun does not have. Two more
  calendars of Apple's, `malayalam` and `vietnamese`, are left out: a tag cannot name them. After a change of
  `process.env.TZ`, `toLocaleString` uses the new zone; Bun keeps the first one. A process that makes one
  `Intl.NumberFormat` takes 5.8 ms (Bun 5.4 ms), one `Intl.DateTimeFormat` 6.2 ms (Bun 6.9 ms).
- **Not written for macOS.** `Bun.cron` with launchd, the `webkit` backend of `Bun.WebView`, and
  `screenshot({ encoding: "shmem" })`.
- **Tests.** 121 of the 121 JavaScript tests, and the serve and compile tests (2026-12-05). `tests/ffi/run.sh` passes.
  `tests/webview/run.sh` with Chrome gives the expected output without its `shmem` line. `tests/secrets/roundtrip.mjs`
  on the Keychain gives the expected output. Five tests have their macOS output in `<name>.darwin.out`. It is the
  output of Bun 1.4.5 on macOS:
  - `bun_terminal`: the numbers of the terminal flags.
  - `ffi`: the value that the system's `isdigit` returns, and the `snprintf` line, which the test prints without a call.
  - `node_fs_more`: `lchmod` is there, `O_DIRECT` and `O_NOATIME` are not. The `watch` line is the Linux one: Bun
    reports the watched directory there.
  - `node_more_exports`: the signal names, `/etc/hostname`, the error with the number 98.
  - `node_process`: the text of a `dlopen` failure, and the `umask` of the test machine.
- **The libraries.** Their own tests pass too: libscript 56, libcore 54, libhttp 37.

Speed against Bun 1.4.5 on the same machine (an M4 Pro, macOS 26.6, 2026-12-02; best of 7 runs, ms):

| | pechka | Bun 1.4.5 |
|---|--:|--:|
| start (`console.log`) | **4.1** | 5.1 |
| shell | **144** | 192 |
| spawn (400 processes) | 332 | 334 |
| file_io | 209 | 213 |
| fetch_loop | 182 | 183 |
| websocket | 846 | 835 |
| hashing | 133 | 124 |
| buffers | 69 | **50.5** |
| compression | 67.5 | **38.6** |
| workers | 551 | **473** |
| `Bun.serve`, 32 connections (requests/s) | 164,000 | 164,000 |

The macOS loopback holds every server at about 165,000 requests/s: a C program with a thread for each connection
gets 171,000. The engine's kernels take the same time as on Linux arm64 on this machine. Two gaps are not in
pechka's code: libdeflate's gzip takes 38 ms from Apple clang and 27 ms from GCC, and the first write to 64 MB of new
memory takes 4.3 ms, because macOS has no huge pages for it.

## 🧱 How it is made

pechka is a facade. The engine (libscript), the loop, the file system and the allocator (libcore), HTTP and
WebSockets (libhttp), SQL (libsql, on libnosql) and WebAssembly (libwasm) are libraries of their own, held as git submodules in `deps/`, and
pechka binds them to JavaScript. The C++ is
thin: its headers are in `include/pechka/` and its sources in `src/`, one folder for each module (`rt` the runtime,
`native` the bindings). The modules a program sees are JavaScript in `js/`, compiled when pechka is built and kept in
the executable as code images. The plan is `../match-bun.md`; what is done is in `PROGRESS.md`.

## 📊 The numbers in detail

### Memory that does not grow

1. Large buffers that are freed go back to the OS. `tests/soak/soak_large_buffers.mjs` makes and frees 7 GB of gzip
   and zstd outputs of 1 to 30 MB and reads of a 20 MB file. After it pechka's resident size is 18.1 MB, 3.4 MB more
   than before (25.5 MB on 2026-11-30); Bun 1.4.5's is 32.2 MB, 17.9 MB less than before (Bun 1.3.0 kept 346 to 380
   MB). Measured 2026-12-06.
2. `tests/soak/soak_serve.mjs` runs `Bun.serve`, fetch, a WebSocket and a worker in rounds. Over 600 rounds (3.6
   million requests, 900,000 WebSocket messages, 900,000 worker messages) the engine's heap stays at 1.8 MB, the C++
   allocator's bytes in use at 4.6 to 5.2 MB, and the resident size without compiled code at 25.3 to 26.3 MB (35.4 MB
   on 2026-11-28). The compiled code grows from 7.0 MB to 10.3 MB in the first 200 rounds and is flat after: the engine
   compiles a few functions late (match-bun.md T0-34). With it the resident size goes from 39.3 MB to 46.9 MB and stays
   there (2026-12-06).
3. The causes (2026-11-28): the C++ allocator has fixed limits, so a block of 2 MiB or more always has a mapping of
   its own (`src/main.cpp`); the engine's pool gives the pages of a freed block back after 250 ms; base64, hex and
   latin1 text take one byte a character.

### What made the difference (2026-11-28)

1. Large buffers are filled through huge pages (2 MiB), not pages of 4 KiB: the engine's pool, file reads and
   decompression ask for them. 128 MiB of first writes take 3.3 ms, not 28 ms.
2. pechka's own modules start from images of their compiled code, made when pechka is built (libscript
   `Context::loadImage`, T0-27): no parse and no compile at the start.
3. base64 and hex are encoded and decoded 48 and 16 bytes at a time (NEON), into and from strings of one byte a
   character (T0-28). On x86-64 with AVX2, hex goes 32 bytes at a time, UTF-8 is checked 32 bytes at a time and
   text of one to four bytes a character is written 16 bytes at a time (runs of three-byte characters, as in Chinese,
   24 bytes at a time). With AVX-512 (BW, VL, VBMI2) UTF-8 is checked 64 bytes at a time and written 32 at a time;
   `PECHKA_NO_AVX512` in the environment keeps to AVX2 (2026-12-06). `Buffer.compare`, `equals`, `indexOf`,
   `lastIndexOf` and `includes` over long ranges are one native call.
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

The package manager, `bun:sqlite` and the bundler, on the same machine (2026-12-06, against Bun 1.4.5; best of nine
on the fast cores for `install` and `build`; the install with an empty cache is the range of three runs against the
registry). The `bun:sqlite` rows: best of five on one fast core in memory, and the range of two runs on a file on an
NVMe disk (ext4). The fixtures and the method are in `bench/extra/README.md`:

| Task | pechka | Bun 1.4.5 |
|---|---|---|
| `install`: nothing to do (213 packages: express, react, eslint, webpack) | **2.4 ms**, **10 MB** | 2.8 ms, 13 MB |
| `install`: lockfile and cache, no node_modules | 21.3 ms, 18 MB | **15.0 ms**, **14 MB** |
| `install`: from the cache, no lockfile | 38.8 ms, 30 MB | **18.6 ms**, **26 MB** |
| `install`: empty cache | 0.73 to 0.86 s | **0.61 to 0.74 s** |
| `bun:sqlite` in memory: select 100,000 rows | **6.5 ms** | 10.4 ms |
| `bun:sqlite` in memory: a GROUP BY over 100 groups | **6.6 ms** | 13.0 ms |
| `bun:sqlite` in memory: 50,000 point queries | **16.1 ms** | 16.8 ms |
| `bun:sqlite` in memory: 100,000 inserts in a transaction | **26.4 ms** | 27.0 ms |
| `bun:sqlite` in memory: peak memory of the whole run | **43 MB** | 85 MB |
| `bun:sqlite` on a file, each commit flushed: 1,000 inserts, a commit each | **1.34 to 1.41 s** | 13.9 to 14.3 s; 4.9 to 5.0 s with WAL |
| `bun:sqlite` on a file, each commit flushed: 1,000 updates, a commit each | **1.37 to 1.39 s** | 14.1 to 14.3 s; 4.8 to 4.9 s with WAL |
| `bun:sqlite` on a file, each commit flushed: 50,000 point queries | **18.5 to 19.3 ms** | 154 to 155 ms; 76 ms with WAL |
| `bun:sqlite` on a file, each commit flushed: 100,000 inserts in a transaction | 34.9 to 36.2 ms | 57.3 to 57.5 ms; 34.9 to 35.8 ms with WAL |
| `bun:sqlite` on a file: select 100,000 rows | **7.7 ms** | 9.5 to 10.9 ms |
| `bun:sqlite` on a file: a GROUP BY over 100 groups | **6.9 to 7.0 ms** | 13.8 to 14.0 ms |
| `bun:sqlite` on a file, WAL and `synchronous = NORMAL`: 1,000 inserts, a commit each | **2.4 ms** | 24.4 to 27.3 ms |
| `bun:sqlite` on a file, WAL and `synchronous = NORMAL`: 1,000 updates, a commit each | **2.6 ms** | 20.8 to 22.4 ms |
| `bun:sqlite` on a file, WAL and `synchronous = NORMAL`: 50,000 point queries | **17.2 ms** | 75 to 76 ms |
| `bun:sqlite` on a file, WAL and `synchronous = NORMAL`: 100,000 inserts in a transaction | **26.6 to 26.8 ms** | 30.3 ms |
| `build`: ajv, rxjs, immutable, htmlparser2, yaml, date-fns (695 modules) | **15.9 ms**, **24 MB**, 0.68 MB out | 16.5 ms, 54 MB, 0.65 MB out |
| `build`: TypeScript, Babel and chalk (257 modules) | **126 ms**, 173 MB, **10.6 MB out** | 135 ms, 172 MB, 11.2 MB out |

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

   2026-12-05, with libsql 1.0.26.1205. In memory, pechka and Bun are level on the point queries and the inserts,
   and the cause is not libsql's speed against SQLite. The same work in C++ with no JavaScript: the point queries
   take libsql 9.5 ms and SQLite 3.45.1 13.4 ms, the select 2.7 and 3.4 ms, the GROUP BY 6.5 and 12.5 ms, the inserts
   19.3 and 17.6 ms.
   - One point query is 190 ns in libsql and 120 ns in pechka's call from JavaScript; Bun has 268 ns in SQLite and
     60 ns in its call. libsql now reads one row by its whole key with no cursor (204 to 190 ns), which is what moved
     the row from 17.1 to 16.0 ms. The 120 ns have no one large part: the engine's call of a native function with its
     conversion of the arguments 25 ns, the row object and its string 24 ns, their collection 11 ns, the compiled
     JavaScript of the loop and of `get` 24 ns, the native 23 ns, and smaller ones. A shorter `get` in JavaScript
     saved 3 ns and was not kept. The next step is in the engine: a call of a native function that makes no vector of
     arguments.
   - One insert is 193 ns in libsql and 84 ns in the call; Bun has 176 ns in SQLite and 96 ns in its call. Memory is
     SQLite's best case: it has no journal there, and libsql writes checked copy-on-write pages to a file that is not
     flushed. The time in libsql is spread over many small parts of its insert path.

   On a file the two differ much more (`bench/extra/sqlite_file.mjs`). With each commit flushed, libsql needs one
   flush for a commit; SQLite needs a journal file for each, or one flush of its WAL. A read in SQLite takes and
   frees a file lock (two system calls with a journal, a shared-memory lock with WAL); a read in libsql is a snapshot
   with no system call.

   `PRAGMA synchronous` now sets the durability (libnosql `Env::setDurability`). `FULL` flushes each commit.
   `NORMAL` and `OFF` flush the commits together, one time each second, from a thread of the store: 1,000 commits
   take 2.4 ms (1.39 s before; Bun 24 to 27 ms). The difference from SQLite: with `NORMAL` in WAL mode SQLite loses commits
   only when the machine loses power; libsql loses the commits of the last second also when the process is killed.
   The file opens on a complete commit in both. `PRAGMA wal_checkpoint` puts every commit on the disk at once.
3. The bundler walks the module graph in native code since 2026-11-29: each file is read, printed and its imports
   resolved on a pool of threads, one work queue for the whole graph (it was a round for each level, with the
   resolution in JavaScript between rounds). Since 2026-11-30: a syntax tree node is 144 bytes (168 before) and the
   tree of a large source comes from huge pages (the large bundle: 73,800 page faults to 16,500, 198 to 124 ms, 276 to
   178 MB); modules and top-level statements that nothing reads are left out (`"sideEffects": false`, namespace reads,
   `/* @__PURE__ */` calls; the small bundle: 1.4 MB to 0.68 MB); the native side numbers the modules and writes the
   bundle from its pieces (the small bundle: 19.5 to 15.1 ms). Builds again and again in one process stay at 45 to 49
   MB after each (83 to 119 MB before; Bun 54 to 57 MB). What is left: Bun joins the modules' scopes (0.65 MB out),
   and the walk's CPU time is in the lexer, parser and printer (`../match-bun.md` T14-30).
4. A `require()` that does not resolve inside a `try` or `catch` block is left for the run, as Bun does (2026-11-30).
   Before, the bundle of Babel stopped at its optional packages.

## 🔍 Where Bun is ahead

pechka states what it has not reached. Each item has the measured figure of both.

1. The start: 1.9 ms for `console.log("hi")`, pechka 2.1 ms (2026-12-06; 2.0 ms on 2026-12-03, 1.8 ms on 2026-11-30,
   and 3.2 ms before that: the dynamic linker resolved 26,000 relocations, and the memory pools made 136 mappings where
   they now make 34). `Bun.serve` and one fetch: 2.7 ms, pechka 3.0 ms. The start of a file is 9.2 M instructions (8.2 M
   before the rest of Bun's names went in; Bun 3.4 M for `-e`). The 1.0 M more: larger images of `process`, `fs`
   and the loader to read (0.6 M in the reader and the string table), and about 60 properties that load their module
   at the first read (5,000 instructions for each `Object.defineProperty` with a getter and a setter). Natives of
   seldom used groups are made at their first read. A hello world takes 10.8 MB (9.5 MB before): 1.15 MB of that is
   pages of the larger executable, 0.14 MB is the program's own memory. Eight workers under load take 71 MB (60 MB
   before) and a worker round trip starts in 3.9 ms (3.3 ms before); the cause is not found yet. What is left of pechka's start: the
   engine's built-in objects, the dynamic linker and pechka's own modules.
2. Promises that are kept: a `then` chain of three 83 ns (pechka 257 ns), `Promise.all` 26 ns an element (55 ns),
   `queueMicrotask` 18 ns (23 ns), `new Promise` alone 9 ns (19 ns). libscript makes each promise as a cell from a
   free list and frees it by count (about 95 and 100 instructions); JSC makes it in line and frees in bulk
   (`../ls-progress.md`). The cost is spread over the call of `then`, the new promise, the job and the free: no one
   place holds it. A promise is a cell of 96 bytes since 2026-12-01 (144 before): 1,000,000 kept promises take 140
   MB (in libscript's own tool 181 MB before and 138 MB now; Bun 131 to 139 MB). An `await` is the other way: 5 ns against 17 ns for a value, and a chain
   of async calls is near level (57 against 51 ns), because an `await` whose job would run next goes on in place.
3. `install` from the cache: 15.0 ms with a lockfile, pechka 21.3 ms; 18.6 ms without one, pechka 38.8 ms (table below).
   With an empty cache: 0.61 to 0.74 s, pechka 0.73 to 0.86 s.
   With a lockfile most of pechka's time is the 6,230 hard links of the tree (about 10 ms; Bun's tree has 5,752).
4. The bundler's output: 0.65 MB for the six libraries, pechka 0.68 MB (1.4 MB before). pechka leaves out modules and
   top-level statements that nothing reads; Bun also joins the modules' scopes, which saves a wrapper for each module.
   pechka is ahead in time on both bundles (15.9 against 16.5 ms, 126 against 135 ms).
5. `Bun.gzipSync` of 32 MB of one repeated line: 7.6 ms (196 KB out), pechka 43 ms (99.7 KB out): libdeflate against
   Bun's zlib on input this regular. The whole compression benchmark is pechka's (69 ms against 71 ms).
6. `Bun.redis` one command at a time: 11.4 to 11.8 us (median of five runs), pechka 11.7 to 12.0 us (in 17 MB
   against 36 MB; the CPU time is equal, and a bare `node:net` loop takes 11.6 us). Pipelined commands are level, in
   52 MB against 64 MB. `Bun.sql` one query at a time: Bun's median is 13 us in three runs of five and 25 us in the
   others; pechka's is 15 us in each (2026-12-06; Bun was 22 us on 2026-11-30).
7. Fetches against a server in another process, ten at a time: 8.6 to 8.8 us a fetch, pechka 9.0 to 9.4 us
   (`bench/extra/fetch_remote.mjs`). One at a time pechka is faster (30 to 35 us, Bun 47 to 96 us); fifty at a time
   it is level (8.5 to 8.6 us, Bun 8.4 to 8.5 us).
8. `Bun.serve` on one core: level (fetch handler 162,000 requests/s against 168,000, JSON 156,000 against 151,000;
   static route 180,000 against 177,000). pechka is ahead when it can use a second core for the kernel's part of each
   request. A `Bun.serve` with a `websocket` option stays on one thread.
9. Single calls into the engine, ns for each (pechka before this work, now, Bun; `../ls-progress.md` has the causes):
   `new Uint8Array(32)` 97, 25, 2.3; `subarray` 120, 22, 18; `Buffer.alloc(32)` 137, 43, 14; `str.slice` 30, 28,
   2.7; `JSON.parse` of a small object 183, 130, 96; a regular expression `exec` with one group 75, 66, 26;
   `matchAll` 921, 412, 143; `replace` with `/g` 116, 100, 57; `crypto.randomUUID` 62, 63, 31. What they share: a
   native call from compiled code is about 5 ns (8 ns before 2026-12-01; JSC 0.5) and a new cell about 12 ns (JSC
   allocates in line). Most of the 6 ns is compiled code around the call (the callee and the arguments go through
   the frame), not the native. `str.slice` keeps a short result once (it looks it up in the table of short
   strings): slower than a new string for each call, and less memory when results repeat. Level
   or ahead now: `JSON.stringify` of a small object 144, 87, 81; `byteLength` 18, 1.0, 0.7; `Buffer.from` of a short
   string 162, 58, 77; `structuredClone` of a small object 1,112, 114, 1,068; `Bun.escapeHTML` of 1 KB 105 (Bun 159).
    Built-in functions by profile (2026-12-01; `bench/extra/builtins.mjs` has 82 calls; ns in the engine's own tool
    before, pechka now, Bun): `toFixed(2)` 4,567, 119, 43; `new Error` 666, 264, 95; `Array.from` of 16 elements 196,
    46, 15; `Object.assign({}, o)` 192, 56, 35; `{...o}` 107, 42, 9; `Object.keys` 92, 33; `parseInt` 32, 12;
    `arr.slice` 59, 37, 5; `isNaN` 6.8, 5.4 (pechka's figures measured again 2026-12-06). Array callbacks (`bench/extra/array_callbacks.mjs`): a loop written in JavaScript takes an array of 8
    elements or more once the program is warm, and a hot caller runs that loop and the callback in place; 16 elements,
    ns before, now, Bun: `map` 291, 72, 12; `filter` 274, 92, 13; `reduce` 240, 38, 7; `findIndex` 242, 31, 5;
    `forEach` with a captured variable 232, 127, 33; 4096 elements, ns for each element: `findIndex` 1.05, `reduce`
    1.7, `map` 2.3 (Bun 0.27 to 0.65). A method read on a number keeps its cache: `n.valueOf()` 18, 6.0, 9.9;
    `n.toString()` 40, 24, 2.2; `n.toFixed(0)` 56, 42, 34; a template of one number 48, 30, 0.5. Still far: the
    text of a number (Bun keeps small ones), `str.slice` 28 (1.7; short strings are not kept, by choice, for memory). Ahead: `try` with `throw` 13 (69), `Symbol()` 29 (40). Where Bun shows under 1 ns (`Object.keys`,
    `parseInt`, `isNaN`) it has folded the call away.
10. Every name of Bun 1.4.5's `Bun` object is there (2026-12-03). What is there in part: `Bun.Image` has no WebP,
    AVIF, HEIC or TIFF codec, and its JPEG paths take 1.4 to 1.8 times Bun's time (20 against 36 ms for a 2000x2000
    JPEG to half size; scalar inverse DCT) in less memory (21 against 29 MB); a PNG encode is faster (272 against
    400 ms). `HTMLRewriter` is JavaScript: 18.5 ms for 1 MB of HTML with 5,000 matches, Bun 3.8 ms (lol-html);
    a 51 MB stream peaks at 24 MB (Bun 49 MB). An FFI call of `abs` takes 19 ns, Bun 4 ns (Bun compiles a stub
    for each function), and `cc` is not there. `Bun.WebView` has the Chrome backend only. `Bun.Terminal` on Windows
    has no termios flags. `Bun.generateHeapSnapshot` gives the form with the heap's size and no objects. Macros run when a file
    loads, with literal arguments; `pechka build` does not expand them. `Bun.cron` registers with crontab on Linux
    only. `ShadowRealm` waits for the engine. TOML dates are strings. A `Bun.plugin` callback cannot wait for the event loop while a module loads
    (`await Bun.file(path).text()`); it can read with `node:fs` and be `async`.
11. The dev server reloads the page on a change; Bun's hot module replacement keeps it. MySQL through `Bun.sql`,
    Redis Cluster, HTTP/2 (`node:http2` sessions) and ML-KEM and ML-DSA keys (OpenSSL 3.5) are not there yet.
    `structuredClone` of a graph with a Date or a Map takes a slower way (125 us for 100 objects, Bun 35 us).
12. WebAssembly (`bench/extra/wasm.mjs`, 2026-12-06): a call of an export from JavaScript takes 17.9 ns (Bun 2.4 ns,
    Node 22 1.9 ns: they compile the call into the caller). The compiled code itself is level or ahead: `fib(35)`
    15.7 ms (Bun 25.9, Node 42.7), a loop of 10^8 turns 25.7 ms (Bun 25.7, Node 27.5). Measured 2026-12-04 against
    Node only: a call of an export took 17 ns (Node 1.9 ns), so the richards workload, which
    is such calls and little else, takes 53 ms an iteration (Node 17.6 ms). Of about 490 instructions for one call,
    130 are in the compiled loop and the engine's call of a native function, 95 in the engine's conversion of the
    arguments, 90 in pechka's and 110 in libwasm's entry (`../ls-progress.md`). Machine code is made for arm64
    and x86-64 (SSE4.1 and POPCNT); other machines run the interpreter. Windows x86-64 runs machine code (2026-12-04); the macOS and Windows arm64
    parts of libwasm are written and were not run. The start of a file: 13,400 instructions more (9.098 to 9.111 M) for the lazy global.
13. `Intl` loads the system's ICU at its first use; Bun has ICU built in. Since 2026-12-15 `Intl` is the engine's,
    and its first use costs more: the engine compiles the text of its `Intl` then, where pechka's own `Intl` was a
    built-in image. A whole process that makes one `Intl.NumberFormat` takes 12.1 ms (4.5 ms before; Bun 2.6 ms), one
    `Intl.DateTimeFormat` 13.9 ms (6.6 ms before; Bun 5.3 ms), and `String(new Date())` 4.9 ms (Bun 4.3 ms); medians of
    300 runs. One `Intl.NumberFormat`: 96 M instructions, 26 M before. `-e 1`: 9.5 M instructions, 8.2 M before. The text follows the system's ICU, not Bun's 78.3: with ICU 74, 207 of 3,514 lines
    of a comparison differ from Bun, all from the ICU data (Arabic digits, the day periods, Japanese zone names,
    `Monday 15 January 2024` for en-GB). Four differences are JavaScriptCore's own and are not copied: the tag
    "Segment String Iterator" (the specification says "Segmenter"), `new Intl.Locale("iw").language` ("iw"; pechka
    "he"), the variant of `en-US-posix`, and the source of one part of a currency range.
