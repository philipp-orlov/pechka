# pechka

**A drop-in replacement for Bun: the runtime, the package manager, the test runner, the bundler and the script
runner in one executable. Link it as `bun`, and your projects, scripts and CI keep working. It is 4.2 times smaller
than Bun 1.5, and a `node:http` server needs about a third of the memory.**

<table>
<tr>
<td align="center" width="25%"><h2>4.2× smaller</h2><b>executables.</b><br><sub>pechka itself: 33 MB against 139 MB.<br>A compiled hello world: 33 MB against 139 MB.</sub></td>
<td align="center" width="25%"><h2>3 to 3.5× less memory</h2><b>for a <code>node:http</code> server.</b><br><sub>20 to 21 MB against 63 to 73 MB<br>after 3 s of load.</sub></td>
<td align="center" width="25%"><h2>1.4 to 2× faster</h2><b>to start.</b><br><sub><code>console.log</code>: 4.4 ms against 6.8 ms.<br>A worker: 6.8 ms against 14.2 ms.</sub></td>
<td align="center" width="25%"><h2>0 growth</h2><b>over 22 million requests.</b><br><sub>At 754,000 requests/s the resident size<br>stays at 15.8 MB (Linux arm64).</sub></td>
</tr>
</table>

<sub>Measured against Bun 1.5.0 on the same Mac, 2026-12-22. Every figure, its method and the script that makes it are
<a href="#-the-numbers">below</a>. Bun is faster in gzip of small data, unpacking, buffers, eight workers at once and other places:
<a href="#-where-bun-is-ahead">the list</a>.</sub>

Pechka (PETCH-ka) is Russian for a little stove: small, and it keeps the house warm for months.

pechka runs your `Bun.serve` servers, your `bun:test` suites, Express, Koa and React on the server. It has every
name of Bun 1.5.0's `Bun` object (118), all 157 of its globals, and all 76 of its built-in modules. It installs from
your `package.json` and writes your `bun.lock` as Bun does, runs your `package.json` scripts, bundles, and compiles
programs to one executable. It is built on the [libscript](https://github.com/philipp-orlov/libscript) engine, which
is made to hold its memory flat for months of uptime. On JetStream 3, libscript gives the first result 1.7 times
faster than JavaScriptCore (Bun's engine) and has 5.5 times less memory at its peak (2026-12-01).

**Contents:** [The numbers](#-the-numbers) · [Use it in place of Bun](#-use-it-in-place-of-bun) ·
[Build](#-build) · [Use](#-use) · [What works](#-what-works-m1-in-progress) · [macOS](#-macos) ·
[How it is made](#-how-it-is-made) ·
[The numbers in detail](#-the-numbers-in-detail) · [Where Bun is ahead](#-where-bun-is-ahead)

## 🏁 The numbers

### Against Bun 1.5 and tsc (macOS)

Measured 2026-12-22 on one machine (an M4 Pro with 12 cores, macOS 26.6), with Bun 1.5.0, `tsc` 7.1.2 (the native
compiler) and Node 26.14. "Last commit" is pechka 7eb64d6, measured in the same way on the same day. Bold: the better
of pechka and Bun, where they differ by more than 3%.

**The ten benchmarks.** Best of 7 runs, time and peak memory. The runtimes take turns (`bench/vs_bun/run.sh`;
`bench/vs_bun/startup.py` for the starts, best of 30).

| Benchmark | pechka | Bun 1.5.0 | pechka, last commit |
|---|--:|--:|--:|
| start (`console.log`) | **4.4 ms**, 10 MB | 6.8 ms, **9 MB** | 9 MB |
| start (`Bun.serve` and one fetch) | **5.6 ms** | 7.8 ms | |
| start (a WebSocket round trip) | **5.6 ms** | 8.1 ms | |
| start (a worker round trip) | **6.8 ms** | 14.2 ms | |
| shell | **140 ms**, **118 MB** | 187 ms, 219 MB | 138 ms, 118 MB |
| spawn (400 processes) | 320 ms, **14 MB** | 329 ms, 18 MB | 320 ms, 13 MB |
| file_io | 208 ms, **145 MB** | 212 ms, 210 MB | 206 ms, 144 MB |
| websocket | 825 ms, **15 MB** | **800 ms**, 28 MB | 822 ms, 15 MB |
| fetch_loop | 176 ms, **20 MB** | **169 ms**, 30 MB | 179 ms, 19 MB |
| hashing | 128 ms, **80 MB** | **122 ms**, 115 MB | 127 ms, 79 MB |
| workers (8) | 494 ms, **77 MB** | **414 ms**, 101 MB | 542 ms, 70 MB |
| buffers | 50 ms, 270 MB | **42 ms**, **221 MB** | 65 ms, 257 MB |
| compression | 30 ms, 141 MB | **21 ms**, 142 MB | 71 ms, 110 MB |

**Messages between a program and its workers, and gzip.** `bench/extra/worker_counts.mjs` and
`bench/extra/gzip_files.mjs`.

| Task | pechka | Bun 1.5.0 | pechka, last commit |
|---|--:|--:|--:|
| a round trip, 1 worker | **2.8 us** | 8.3 us | 8.9 us |
| a round trip, 2 workers at once | **1.6 us** | 4.9 us | 6.0 us |
| a round trip, 4 workers at once | **2.2 us** | 3.5 us | 4.3 us |
| a round trip, 8 workers at once | 2.8 us | **2.5 us** | 3.2 us |
| gzip of 32 MB of one repeated line | 2.0 ms | **1.5 ms** | 40.2 ms |
| gzip of 1 MB that does not compress | **0.53 ms** | 0.61 ms | 7.1 ms |
| gzip of TypeScript's `lib.dom.d.ts` (2.4 MB) | **1.9 ms**, 371 KB | 3.7 ms, 367 KB | 10.9 ms, 366 KB |
| gzip of a program file (4.2 MB) | **5.2 ms**, **1.98 MB** | 8.1 ms, 2.07 MB | 34.6 ms, 1.97 MB |
| gzip of 200 KB of the same text | 258 us, 32.5 KB | 255 us, **30.5 KB** | 739 us, 30.4 KB |
| gzip of 64 KB of the same text | 142 us, 10.8 KB | **93 us**, 10.8 KB | 208 us, 10.8 KB |
| gzip of 4 KB of the same text | 7.9 us, 1,009 bytes | **5.8 us**, 1,003 bytes | 19.7 us, 1,010 bytes |
| gzip of 1 KB of the same text | 3.8 us, 404 bytes | **2.2 us**, 404 bytes | 11.1 us, 405 bytes |

- pechka needs less memory in seven of the ten. Bun needs less in buffers and at the start. Compression is level.
- Three times are better than in the last commit: compression, buffers and workers. The others are level. Three sizes
  grew: compression by 31 MB, buffers by 13 MB and workers by 7 MB.
- From 128 KB on, gzip and deflate work in parts on all cores. This takes 2.5 to 4 times the CPU time of Bun, and
  makes the output 1 to 2% larger (up to 7% between 128 KB and 1 MB). Smaller data is packed on one thread. Up to 64 KB
  pechka uses its own encoder there, not libdeflate: the output is as small, and Bun is 1.3 to 1.7 times as fast.
- An earlier version of this table gave Bun 25.7 ms for the repeated line. That was wrong.

**The servers.** 32 connections, requests/s and memory at the end, the better of two runs of 3 s
(`THREADS=1 bench/serve/run.sh`; the last commit: the best of three runs of 0.8 s).

| Server | pechka | Bun 1.5.0 | Node 26.14 | pechka, last commit |
|---|--:|--:|--:|--:|
| `Bun.serve`, text | **309,000**, **16 MB** | 290,000, 24 MB | | 189,000 |
| `Bun.serve`, JSON | **275,000**, **16 MB** | 259,000, 26 MB | | 189,000 |
| `Bun.serve`, static route | **341,000**, 12 MB | 331,000, 12 MB | | 210,000 |
| `node:http`, text | **253,000**, **20 MB** | 212,000, 64 MB | 209,000, 75 MB | 101,000 |
| `node:http`, a header and JSON | **228,000**, **21 MB** | 207,000, 66 MB | 199,000, 75 MB | 95,000 |
| `node:http`, two writes | **229,000**, **21 MB** | 200,000, 67 MB | 177,000, 75 MB | 94,000 |
| `node:http`, a listener on the request's events | 200,000, **21 MB** | **207,000**, 64 MB | 189,000, 75 MB | 81,000 |
| `node:http`, `for await` on the request, two writes | **183,000**, **21 MB** | 173,000, 73 MB | 153,000, 77 MB | 58,000 |
| a listener, and a body of 100 bytes | 181,000, **21 MB** | **191,000**, 63 MB | 177,000, 76 MB | 74,000 |
| `for await`, two writes, and a body of 100 bytes | **168,000**, **21 MB** | 155,000, 73 MB | 129,000, 77 MB | 56,000 |

- The load generator uses one thread here. With a thread for each connection (the default of the script, and the figures
  before) it takes the CPU from the server, and all servers show 150,000 to 200,000 (`bench/serve.md` has both tables).
- `Bun.serve` answers on one thread on macOS now, as Bun does. It uses the same CPU time as Bun: 3.0 s in a run of 3 s.
  Before, its helper threads took 6.1 to 8.8 s and made it slower.
- Helper threads still pay when a handler works for some microseconds. With a handler of 5 us pechka answers 121,000
  requests/s, Bun 115,000, and pechka with `PECHKA_SERVE_THREADS=4` 137,000 for more than twice the CPU time.
- A `node:http` server needs 2 MB more than in the version before, and 2 to 4 MB less than in the last commit.

**The type check.** Best of 15 runs of the whole process (the real project: 30). All three tools report the same errors.
`bench/check/run.py path/to/pechka path/to/bun path/to/tsc` makes the first two projects and measures them. The last
commit has no `check`.

| Project | | `pechka check` | `bun check` | `tsc` |
|---|---|--:|--:|--:|
| One line | time | **11.9 ms** | 41 ms | 65 ms |
| | peak memory | **44 MB** | 69 MB | 73 MB |
| 1,000 modules, 20 errors | time | **72 ms** | 87 ms | 239 ms |
| | CPU time | **660 ms** | 770 ms | 1,280 ms |
| | peak memory | 202 MB | **194 MB** | 372 MB |
| A real project, 113 files and the types of Node | time | **34.6 ms** | 36.2 ms | 80 ms |
| | CPU time | 260 ms | **210 ms** | 370 ms |
| | peak memory | 147 MB | **117 MB** | 152 MB |

- pechka is faster than Bun and `tsc` on all three. On the real project it is ahead of Bun by 4% (in the median 36.3
  against 37.4 ms), with more CPU time and more memory.
- The one line is fast because pechka does not check TypeScript's own library files when the program adds nothing to
  them: they cannot have an error then. `deps/libscript/tests/typescript/library_errors.py` tests this for 261
  combinations of options. Bun and `tsc` check them each time, unless `skipLibCheck` is on.
- **Correctness.** The 13,336 test cases of TypeScript 7.1, against the output of `tsc`:

  | | `pechka check` | `bun check` |
  |---|--:|--:|
  | the same output | **13,336 (100%)** | 13,153 (98.6%) |
  | other output, only for an option that `tsc` does not know | 0 | 129 |
  | other output, only `bun add` in place of `npm i` | 0 | about 30 |
  | other errors, or another text | **0** | about 24 |
  | passes where `tsc` fails, or fails where it passes | **0** | 9 |

  These are the test cases of TypeScript itself, and pechka's checker was corrected against them: code outside them can
  still show a difference. The comparison evens out paths, the order of the errors in library files, and the exit codes 1
  and 2. It leaves out some options and runs one setting for each case. In 139 cases `tsc` stops at an
  option it does not know, so these test no types.

**Databases and promises.** `bench/extra/README.md` has the programs.

| Task | pechka | Bun 1.5.0 |
|---|--:|--:|
| `bun:sqlite` in memory: 100,000 inserts in a transaction | **23.3 ms** | 28.5 ms |
| `bun:sqlite` in memory: select 100,000 rows | **5.9 ms** | 8.1 ms |
| `bun:sqlite` in memory: 50,000 point queries | **13.7 ms** | 21.1 ms |
| `bun:sqlite` in memory: a GROUP BY over 100 groups | **4.5 ms** | 11.0 ms |
| `bun:sqlite` on a file: 50,000 point queries | **19.6 ms** | 201 ms |
| `bun:sqlite` on a file, WAL and `synchronous = NORMAL`: 1,000 inserts, a commit each | **1.9 ms** | 10.6 ms |
| `bun:sqlite` on a file, WAL and `synchronous = NORMAL`: 50,000 point queries | **14.0 ms** | 103 ms |
| `bun:sqlite` on a file, default settings: 1,000 inserts, a commit each | **72 ms** | 164 ms |
| `bun:sqlite` on a file, only `journal_mode = WAL`: 1,000 inserts, a commit each | 71 ms | **11.5 ms** |
| `await` of a value; `new Promise` + resolve + `await` | **4**, **19 ns** | 11, 21 ns |
| async call chain (2 deep), a `then` chain of three | 52, 191 ns | **33, 60 ns** |
| `Promise.all` (1,000), `queueMicrotask`, `new Promise` alone | 38, 23, 17 ns | **17, 11, 9 ns** |

- **What a commit survives.** On macOS a commit ends with a write barrier (`F_BARRIERFSYNC`). A crash of the process or
  of the system loses nothing. A power loss can lose the newest commits, and the file still opens on a whole commit.
  Bun's SQLite calls `fsync`, which can also lose them.
- `PRAGMA fullfsync = ON` makes each commit empty the drive's own cache (`F_FULLFSYNC`): it then survives a power loss
  and takes 2.7 ms. This was the default before 2026-12-22, and 1,000 commits took 2,990 ms. `PRAGMA wal_checkpoint`
  empties that cache one time, for every commit so far.
- With `journal_mode = WAL` alone, SQLite in Bun on macOS does not flush at a commit. pechka still makes the barrier.
  `PRAGMA synchronous = NORMAL` stops it, but then a crash of the process can lose the commits of the last second.

### On Linux arm64

pechka's own figures (2026-12-06; the benchmarks and the starts 2026-12-15), on five fast cores of a 20-core machine.
They are from before the type checker and the changes of Bun 1.5. Bun 1.5 was not measured there yet.

| Benchmark | time | memory |
|---|--:|--:|
| start: `console.log`; `Bun.serve` and one fetch; a WebSocket; a worker | 2.0, 3.1, 3.2, 3.9 ms | 11 MB |
| file_io (64 MB file, 2,000 small files) | 63 ms | 144 MB |
| buffers (base64, hex, UTF-8 of 32 MB) | 51 ms | 254 MB |
| spawn (400 processes) | 89 ms | 14 MB |
| compression (gzip and zstd of 32 MB) | 71 ms | 110 MB |
| hashing (64 MB, 200,000 short keys) | 138 ms | 80 MB |
| shell (`Bun.$`, 100 commands, a 100 MB pipe) | 67 ms | 119 MB |
| fetch_loop (`Bun.serve` and 6,000 fetches) | 98 ms | 19 MB |
| websocket (50,000 round trips) | 238 ms | 15 MB |
| workers (8 workers, 160,000 messages) | 302 ms | 73 MB |
| `Bun.serve` fetch handler, 32 / 64 connections | 519,000 / 756,000 requests/s | 15 MB |
| `Bun.serve` JSON handler, 32 / 64 connections | 407,000 / 507,000 requests/s | 16 MB |
| `Bun.serve` static route, 32 / 64 connections | 918,000 / 948,000 requests/s | 13 MB |
| `Bun.sql` (PostgreSQL 15), 20,000 queries at once; one at a time | 1.5 us; 15.3 to 15.7 us a query | 58; 23 MB |
| `Bun.redis` (Redis 7), 100,000 pipelined commands; one at a time | 0.39 us; 11.7 to 12.0 us a command | 52; 17 MB |
| `build --compile`, start on one core: hello, lodash, TypeScript `transpileModule` | 1.4, 3.3, 20.5 ms | 20, 24, 52 MB |

- **Memory that does not grow.** 3.6 million requests in a soak test: the heap stays at 1.8 MB from start to end. 22.6
  million requests at 754,000 requests/s: the resident size stays at 15.8 MB.
- **Nothing to install beside it.** The executable needs the C runtime only: libc, libm, libresolv (with
  `-DPECHKA_STATIC_DEPS=OFF`: also the system's OpenSSL, zlib and zstd). OpenSSL, zlib, zstd, brotli, libdeflate, the
  libsql engine and the C++ runtime are built in. On Windows the system's CNG and SChannel do OpenSSL's work.
- **Bun's interface.** Bun's APIs, Node's modules, `bun:test` with Bun's output, `bun.lock` byte for byte. The changes of
  Bun 1.5 are made from its release notes (`compat/BUN_VERSION` is 1.5.0). Of these, only `check` and the ways to read a
  request's body were compared with the output of the Bun 1.5.0 executable. The expected output of most tests in
  `tests/js` is an earlier Bun's own output.

`taskset -c 15-19 bench/vs_bun/run.sh` runs the ten benchmarks on the fast cores. Without `taskset`, a run can land on
the slow cores, and the times then vary by up to 40%. `bench/serve.md` has the servers. The `Bun.sql` and
`Bun.redis` rows run against the Docker containers of `tests/services/run.sh` on the containers' own addresses: through
Docker's port proxy (127.0.0.1) a client waits longer. `bench/clients/` has the four client programs and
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
| `bun install`, `bun add`, `bun remove` | the same | done: Bun's `bun.lock` (version 2, byte for byte; version 1 is read), workspaces, overrides, `file:` and `link:` |
| `bun test` | the same | done: `bun:test` with Bun's output, snapshots, mocks |
| `bun build`, `bun build --compile` | the same | done: one entry point for `--compile`, with the files it imports `with { type: "file" }` inside |
| `bun check` | the same | done: the errors of `tsc` 7.1 (all of its own 13,336 test cases give the same output) on all cores, `-p`, files and directories, `-b`, `--incremental`, `--watch`, content mappers; `--check` before a run, `bun test` and `bun build` |
| `bunx <bin>`, `bun x <bin>` | the same | done: a binary of `node_modules/.bin`, else the package installed into the cache |
| `bun --version` | `1.5.0` when called as `bun` | the Bun version whose behavior pechka matches (`compat/BUN_VERSION`) |
| `bun -e`, `bun -p` | the same | done |
| `bun init` | the same | done: Bun's files (`CLAUDE.md` when Claude Code is in use), then `install` |
| `bun update`, `bun outdated` | the same | done: `update` resolves again within the ranges of package.json; `outdated` lists Current, Update and Latest |
| `bun pm ls [--all]`, `bun pm bin`, `bun pm cache [rm]` | the same | done |
| `bun why`, `bun link`, `bun unlink`, `bun pm pack`, `bun pm version`, `bun pm pkg` | the same | done |
| `bun create`, `bun publish`, `bun upgrade`, `bun audit`, `bun patch`, `bun info`, `bun dedupe`, `bun prune` | | not yet |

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

4. Find the executable at `build/pechka` (25.3 MB). Run `strip build/pechka` to make it 21.9 MB.
5. Run the tests:

   ```
   tests/run_js_tests.sh build/pechka        # each program's output against the expected one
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
   `../build/pechka-mac/pechka` (32.7 MB).
5. Run `tests/scripts/mac_test.sh < /dev/null`. It runs the three test scripts, with a stand-in for GNU `timeout`,
   which macOS does not have. Expect all tests to pass.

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
pechka check                    # type check the project (also: -p <dir>, files, -b, --watch); --check file.ts before a run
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
- TypeScript, erased and not checked when it runs. `pechka check` type checks a project, `pechka --check file.ts` a
  program before it runs (libscript's `script/typecheck.hpp`, a port of TypeScript 7.1's checker). Not yet: `--aot` and
  `--explain`.
- The command line's options, `.env` files, `bunfig.toml`, and `pechka run` with `--filter`, `--workspaces`, `--parallel`
  and `--sequential`. `--inspect`, `--cpu-prof` and `--heap-prof` print a note and do nothing.
- CSS modules at run time: `import styles from "./a.module.css"` gives the class names, with Bun's hashes.
- JSX in `.jsx` and `.tsx` files: the automatic runtime (React, Preact, Hono) or the classic one, set by pragmas or by
  `tsconfig.json` (`jsx`, `jsxFactory`, `jsxFragmentFactory`, `jsxImportSource`). React renders to a string.
- The event loop in Node's order: `process.nextTick`, promise jobs, timers, `setImmediate`.
- `console`, `process`, and the modules `fs` (sync, callback, promises, streams), `path`, `events`, `buffer`, `util`,
  `os`, `url`, `stream` (and `stream/promises`, `stream/web`), `child_process`, `timers`, `timers/promises`,
  `string_decoder`, `querystring`, `module`, `net` (TCP sockets and servers), `http` and `https` (servers with
  `upgrade`, and clients), `tls` (clients, STARTTLS, servers, client certificates, a certificate for each server name,
  sessions, `ca`, `ciphers` and the version limits; also in `fetch`, `WebSocket`, `Bun.serve`, `Bun.connect` and
  `Bun.listen`; on Windows without client certificates and server names), `crypto` (hashes, HMAC, random, ciphers, keys and
  certificates; on OpenSSL, and on CNG on Windows),
  `zlib` (deflate, gzip, brotli and zstd), `assert`, `tty`, `diagnostics_channel`, `v8`, `readline`, `perf_hooks`,
  `punycode`, `dns`, `dgram`, `vm` (contexts share the program's built-ins), `worker_threads` (and the
  Web `Worker`; a `SharedArrayBuffer` in a message or in `workerData` is the same memory in both threads, for
  `Atomics`, 2026-12-15), `async_hooks` (`AsyncLocalStorage` follows `await`, timers and ticks). Express, Koa and ws run.
- `pechka test`: `bun:test`, and `vitest` and `@jest/globals` without a package: `test`, `test.extend`, the hooks,
  `expect` with `soft` and `poll`, snapshots, `mock`, `jest` and `vi` with module mocks (hoisted, `__mocks__`) and fake
  timers. `--isolate`, `--parallel`, `--shard`, JUnit reports, the `[test]` section of `bunfig.toml`, happy-dom and jsdom
  when installed. Its output is Bun's. Not yet: code coverage.
- `Bun.serve` (fetch, routes with params and methods, static responses answered in C++, streamed bodies, byte ranges of
  files, `tls`, `websocket` with `server.upgrade`, pub/sub topics, `ping`, `pong` and `terminate`), the `WebSocket` client (ws and wss), `fetch` (http and https with the system's
  roots, gzip, deflate, brotli and zstd bodies, data:, file:, blob:), `Bun.file`, `Bun.write`, `Bun.spawn`, `Bun.spawnSync`,
  `Bun.$` (the shell), `Bun.password`, `Bun.hash`, `Bun.CryptoHasher`, `Bun.zstdCompress`, `Bun.gzipSync`,
  `Bun.sleep`, `Bun.which`, `Bun.semver`, `Bun.Glob`, `Bun.TOML` and `Bun.YAML` (parse and stringify), `Bun.XML`,
  `Bun.JSONC`, `Bun.JSON5`, `Bun.JSONL`, `Bun.markdown` (html, render, react), `Bun.Archive` (tar, tar.gz and zip),
  `Bun.cron` (in-process jobs and `cron.parse`), `Bun.CSRF`, `Bun.FileSystemRouter`, `Bun.color`, `Bun.sliceAnsi`,
  `Bun.wrapAnsi`, `Bun.stringWidth`, `Bun.plugin` (run time: `module`, `onLoad`, `onResolve`),
  `Bun.Cookie`, `Bun.CookieMap`,
  `Bun.listen`, `Bun.connect`, `Bun.udpSocket`, `Bun.dns`, the `readableStreamTo*` readers and other members. Every
  name of Bun 1.5.0's `Bun` object is there.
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
  pipelining of the commands of one turn, `rediss://`; Bun's replies and errors. `{ buffer: true }` as the last argument
  gives Buffers. A subscriber that loses its connection connects again and subscribes to its channels.
- `Bun.sql`, `SQL` and `Bun.postgres`: PostgreSQL with SCRAM-SHA-256, TLS, tagged-template queries, `sql(object)` and
  the other helpers, `sql.array`, `sql.json`, `unsafe`, `file`, `simple`, `values`, `raw`, `cancel`, transactions with
  savepoints and distributed transactions, `reserve`, `listen` and `notify`, prepared statements and pipelining on
  a pool of connections; the options `idleTimeout`, `maxLifetime`, `prepare`, `bigint` and `transform` (`SQL.camel`,
  `pascal`, `kebab`). Not yet: COPY streams, the other URL parameters of libpq. Bun's `SQLResultArray`, parameter types and `PostgresError` (`tests/services/postgres.out` is
  an earlier Bun's output).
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
  (linked, also `link:<name>` of a package that `pechka link` registered). Not yet: Bun's isolated layout (its default
  for workspaces since 1.3), git and tarball-URL dependencies.
- `console.log` and `Bun.inspect` format as Bun does; `util.inspect` as node does. An uncaught error shows the source
  line with a caret, as Bun.
- Web APIs: `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `atob`, `btoa`, `Event`, `EventTarget`,
  `AbortController`, `AbortSignal`, `DOMException`, `structuredClone`, `performance`, `queueMicrotask`, the streams
  (`ReadableStream`, `WritableStream`, `TransformStream`, the text streams), `Blob`, `File`, `FormData`, `Headers`,
  `Request`, `Response`, `crypto.subtle` with `CryptoKey` (digests, HMAC, AES, RSA, ECDSA, ECDH, Ed25519, X25519,
  HKDF, PBKDF2), `MessageChannel`, `MessagePort`, `BroadcastChannel`, `CompressionStream`, `DecompressionStream`,
  the `Performance` classes, `URLPattern`, `DisposableStack`, `AsyncDisposableStack`, `SuppressedError`, `alert`,
  `confirm`, `prompt`, `BuildMessage`, `ResolveMessage`. All of Bun 1.5.0's 157 global names are there. `Temporal` is the engine's (2026-12-15).
- `WebAssembly` on [libwasm](deps/libwasm) (2026-12-04): `validate`, `compile`, `instantiate` and their streaming
  forms, `Module` (`imports`, `exports`, `customSections`), `Instance`, `Memory`, `Table`, `Global`,
  `CompileError`, `LinkError`, `RuntimeError`. WebAssembly 2.0 without vectors: 33,777 of the specification's test
  commands pass, and the 19 that fail use features that are not there. On arm64 and x86-64 (Linux, macOS, Windows)
  each function is compiled to machine code at its first call, with the bodies of small functions built into their callers; other machines run an interpreter (on this arm64 machine the interpreter takes 0.47 s for
  `fib(35)` and the machine code 0.016 s). Instances, tables and globals that refer to each other through JavaScript are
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
  1,282 pass. Of the others, 6 need ICU 78 data and 1 is an engine limit (an array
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
- **Archives.** `Bun.Archive` keeps only the read-only bit of a file mode. It makes no symbolic links, as Bun. It
  replaces the characters that a Windows name cannot have, and a dot at the end of a name, with `_`.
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
- `archive.win32.out` is from before the `Bun.Archive` of Bun 1.5, and `archive_zip` has no Windows output yet. Both must
  be made again on Windows.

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
  `Intl.NumberFormat` takes 5.3 ms (Bun 1.5.0: 7.3 ms), one `Intl.DateTimeFormat` 5.8 ms (Bun 9.0 ms).
- **Not written for macOS.** `Bun.cron` with launchd, the `webkit` backend of `Bun.WebView`, and
  `screenshot({ encoding: "shmem" })`.
- **Tests.** 121 of the 121 JavaScript tests, and the serve and compile tests (2026-12-05). `tests/ffi/run.sh` passes.
  `tests/webview/run.sh` with Chrome gives the expected output without its `shmem` line. `tests/secrets/roundtrip.mjs`
  on the Keychain gives the expected output. Five tests have their macOS output in `<name>.darwin.out`. It is the
  output of an earlier Bun on macOS:
  - `bun_terminal`: the numbers of the terminal flags.
  - `ffi`: the value that the system's `isdigit` returns, and the `snprintf` line, which the test prints without a call.
  - `node_fs_more`: `lchmod` is there, `O_DIRECT` and `O_NOATIME` are not. The `watch` line is the Linux one: Bun
    reports the watched directory there.
  - `node_more_exports`: the signal names, `/etc/hostname`, the error with the number 98.
  - `node_process`: the text of a `dlopen` failure, and the `umask` of the test machine.
- **The libraries.** Their own tests pass too: libscript 56, libcore 54, libhttp 37.

Speed against Bun 1.5.0 and `tsc`: [the numbers](#against-bun-15-and-tsc-macos).

The macOS loopback holds every server at about 165,000 requests/s: a C program with a thread for each connection
gets 171,000. The engine's kernels take the same time as on Linux arm64 on this machine. One gap is not in pechka's
code: the first write to 64 MB of new memory takes 4.3 ms, because macOS has no huge pages for it.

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
   than before (25.5 MB on 2026-11-30). Measured 2026-12-06.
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
8. MD5 is pechka's own (libcore's libhash): 820 MB/s, where OpenSSL 3.0 gives 647 MB/s.
9. The engine learned three things from these benchmarks: stores by a symbol key are cached, a number joins a
   string with no table lookup, and BigInt operators on 64-bit values work on one machine word.

### What made the difference (2026-11-29)

1. On Linux `Bun.serve` puts connections past the first four on helper threads (libhttp `Server::attach` with helpers). A helper
   does the kernel's part of a request, which is most of its cost, and the program's thread runs only the JavaScript
   handler. Bun does all of it on one thread (`bench/serve.md`).
2. A worker's loop waits 20 us for the next message after work before it sleeps (libnet `IoLoop::setSpin`): no
   system call wakes either thread while messages flow. The mailboxes hold no counted pointers.
3. `JSON.stringify` keeps the names of each object shape from call to call: 397 ns to 85 ns for a small object.
   `Response.json` makes no `Headers` object. `new URL` reads character codes and keeps its last parse: 509 ns to
   85 ns.

The package manager, `bun:sqlite` on a file and the bundler on Linux arm64 (2026-12-06; best of nine on the fast cores for
`install` and `build`; the install with an empty cache is the range of three runs against the registry). The `bun:sqlite`
rows: the range of two runs on an NVMe disk (ext4). The fixtures and the method are in `bench/extra/README.md`. For
`bun:sqlite` against Bun 1.5: [the numbers](#against-bun-15-and-tsc-macos).

| Task | pechka |
|---|---|
| `install`: nothing to do (213 packages: express, react, eslint, webpack) | 2.4 ms, 10 MB |
| `install`: lockfile and cache, no node_modules | 21.3 ms, 18 MB |
| `install`: from the cache, no lockfile | 38.8 ms, 30 MB |
| `install`: empty cache | 0.73 to 0.86 s |
| `bun:sqlite` on a file, each commit flushed: 1,000 inserts, a commit each | 1.34 to 1.41 s |
| `bun:sqlite` on a file, each commit flushed: 50,000 point queries | 18.5 to 19.3 ms |
| `bun:sqlite` on a file, `synchronous = NORMAL`: 1,000 inserts, a commit each | 2.4 ms |
| `build`: ajv, rxjs, immutable, htmlparser2, yaml, date-fns (695 modules) | 15.9 ms, 24 MB, 0.68 MB out |
| `build`: TypeScript, Babel and chalk (257 modules) | 126 ms, 173 MB, 10.6 MB out |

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

   2026-12-05, with libsql 1.0.26.1205. The same work in C++ with no JavaScript, in memory: the point queries
   take libsql 9.5 ms and SQLite 3.45.1 13.4 ms, the select 2.7 and 3.4 ms, the GROUP BY 6.5 and 12.5 ms, the inserts
   19.3 and 17.6 ms.
   - One point query is 190 ns in libsql and 120 ns in pechka's call from JavaScript. libsql now reads one row by its whole key with no cursor (204 to 190 ns), which is what moved
     the row from 17.1 to 16.0 ms. The 120 ns have no one large part: the engine's call of a native function with its
     conversion of the arguments 25 ns, the row object and its string 24 ns, their collection 11 ns, the compiled
     JavaScript of the loop and of `get` 24 ns, the native 23 ns, and smaller ones. A shorter `get` in JavaScript
     saved 3 ns and was not kept. The next step is in the engine: a call of a native function that makes no vector of
     arguments.
   - One insert is 193 ns in libsql and 84 ns in the call. Memory is
     SQLite's best case: it has no journal there, and libsql writes checked copy-on-write pages to a file that is not
     flushed. The time in libsql is spread over many small parts of its insert path.

   On a file the two differ much more (`bench/extra/sqlite_file.mjs`). With each commit flushed, libsql needs one
   flush for a commit; SQLite needs a journal file for each, or one flush of its WAL. A read in SQLite takes and
   frees a file lock (two system calls with a journal, a shared-memory lock with WAL); a read in libsql is a snapshot
   with no system call.

   `PRAGMA synchronous` now sets the durability (libnosql `Env::setDurability`). `FULL` flushes each commit.
   `NORMAL` and `OFF` flush the commits together, one time each second, from a thread of the store: 1,000 commits
   take 2.4 ms (1.39 s before). The difference from SQLite: with `NORMAL` in WAL mode SQLite loses commits
   only when the machine loses power; libsql loses the commits of the last second also when the process is killed.
   The file opens on a complete commit in both. `PRAGMA wal_checkpoint` puts every commit on the disk at once.
3. The bundler walks the module graph in native code since 2026-11-29: each file is read, printed and its imports
   resolved on a pool of threads, one work queue for the whole graph (it was a round for each level, with the
   resolution in JavaScript between rounds). Since 2026-11-30: a syntax tree node is 144 bytes (168 before) and the
   tree of a large source comes from huge pages (the large bundle: 73,800 page faults to 16,500, 198 to 124 ms, 276 to
   178 MB); modules and top-level statements that nothing reads are left out (`"sideEffects": false`, namespace reads,
   `/* @__PURE__ */` calls; the small bundle: 1.4 MB to 0.68 MB); the native side numbers the modules and writes the
   bundle from its pieces (the small bundle: 19.5 to 15.1 ms). Builds again and again in one process stay at 45 to 49
   MB after each (83 to 119 MB before). What is left: Bun joins the modules' scopes,
   and the walk's CPU time is in the lexer, parser and printer (`../match-bun.md` T14-30).
4. A `require()` that does not resolve inside a `try` or `catch` block is left for the run, as Bun does (2026-11-30).
   Before, the bundle of Babel stopped at its optional packages.

## 🔍 Where Bun is ahead

pechka states what it has not reached. The figures are of 2026-12-22, macOS, against Bun 1.5.0, unless an item says
something else.

**Whole programs of pure JavaScript.** Over 51 programs of JetStream 3 (2026-12-23), Bun is 3.0 times as fast in later
iterations, 2.2 times in the first iteration and 2.7 times over the whole run (geometric means; best of three rounds,
20 iterations each). In later iterations it is ahead in all 51. In the first iteration pechka is ahead in two
(gaussian-blur, base64). Nearest: base64 1.14, gaussian-blur 1.25, regex-dna 1.4, navier-stokes 1.6. Furthest:
date-format-tofte 7.0, crypto-aes 6.3, splay 6.0, proxy-mobx 5.2, Basic 4.8, js-tokens 4.8, async-fs 4.7. The build of
2026-12-22 (4a30612) was 3.4 times behind in later iterations. Some work is left in compiled code (a read that does not change stays in its
loop), some in objects (each one is counted and freed alone; JSC frees in bulk).

1. Buffers (base64, hex and UTF-8 of 32 MB, and 100,000 short Buffers): 42 ms and 221 MB, pechka 49 ms and 270 MB. The
   short `Buffer.from` calls take most of the difference: 4.3 ms, pechka 10.2 ms.
2. gzip of data below 128 KB: 64 KB of text 93 us, pechka 142 us; 4 KB 5.8 us, pechka 7.9 us; 1 KB 2.2 us, pechka 3.8 us. Unpacking: gzip of 32 MB
   of one repeated line 2.2 ms, pechka 4.2 ms; the same in zstd 1.9 ms, pechka 4.7 ms. Packing with zstd: 2.4 MB of text
   1.7 ms, pechka 3.2 ms. The compression benchmark: 21 ms, pechka 30 ms.
3. Messages with eight workers at once: 160,000 messages in 414 ms, pechka 494 ms. 40% of the time of the program's thread
   is the call that wakes a sleeping worker, 1.3 us each. With one, two and four workers pechka is ahead.
4. The type check's memory and CPU time on a real project of 113 files: 116 MB and 200 ms, pechka 150 MB and 250 ms. Each
   checker makes its own types. The table is [here](#against-bun-15-and-tsc-macos).
5. `node:http` with a listener on the request's events: 207,000 requests/s, pechka 200,000. With a body of 100 bytes:
   191,000, pechka 181,000. (`for await` on the request is the other way.)
6. A `Bun.serve` with a `websocket` option stays on one thread on Linux too.
7. Promises that are kept: a `then` chain of three 60 ns (pechka 191 ns), `Promise.all` 17 ns an element (38 ns),
   `queueMicrotask` 11 ns (23 ns), `new Promise` alone 9 ns (17 ns), an async call chain 33 ns (52 ns). libscript makes
   each promise as a cell from a free list and frees it by count; JSC makes it in line and frees in bulk
   (`../ls-progress.md`). No one place holds the cost. An `await` of a value is the other way: 4 ns against 11 ns.
8. Fetches against a server in another process, ten at a time: 5.0 us a fetch, pechka 5.7 to 6.4 us
   (`bench/extra/fetch_remote.mjs`). One at a time pechka is ahead (28 against 30 us); fifty at a time it is level (4.9
   to 5.5 us against 4.9 to 5.0 us).
9. Single calls into the engine, ns for each, pechka and Bun (`bench/extra/builtins.mjs` has 82 calls; Bun is ahead in 80
   or 81 of them): `str.slice` 8.2, 0.2; `str.charAt` 2.6, 0.9; `str + str` 21, 2.1; `String(n)` 5.5, 0.5; `str.split`
   52, 22; `arr.includes` 8.4, 4.3; `arr.slice` 27, 5.5; `[...arr]` 29, 8.4; `arr.reduce` 15, 5.4; `Object.keys` 23, 0.2;
   `Object.entries` 59, 48; `Object.assign` 40, 30; `JSON.stringify` 44, 34; `JSON.parse` 74, 71; `map.get` 10, 7.2;
   `n.toFixed(2)` 93, 33; `new Date()` 14, 6.1; `new Uint8Array(32)` 18, 3.6; `re.exec` 38, 4.8; `new Error` 143, 61; a new
   object of a class 9.9, 3.2. `try` with `throw` is the other way: 13, 42. Array callbacks over
   16 elements (`bench/extra/array_callbacks.mjs`): `map` 55, 16; `filter` 71, 13; `reduce` 18, 5.5. What they share: a
   native call from compiled code is about 5 ns, and a new cell about 12 ns (JSC allocates in line). Where Bun shows
   under 1 ns it has folded the call away.

   Small things a program does in its loops (`bench/extra/small_ops.mjs`), ns for each:

   | Operation | pechka | Bun 1.5.0 | pechka, before 2026-12-22 |
   |---|--:|--:|--:|
   | `[a, b] = [b, a]` | **0.6** | 5.3 | 9.2 |
   | `x % 1.5` | **1.0** | 10.2 | 10.2 |
   | `f({ c = 3 } = {})` | 0.2 | 0.2 | 4.0 |
   | `x ** 2` | 0.7 | 0.6 | 6.8 |
   | `map.get(string)` | 2.2 | **1.8** | 5.7 |
   | `map.set(string)` | 8.9 | **3.1** | 9.3 |
   | a getter of the object | 1.7 | **0.1** | 4.2 |
   | `for...of` over an iterator of the program | 6.0 | **2.0** | 44 |
   | `Array.from({ length }, f)`, an element | 15 | **1.1** | 37 |
   | `delete o.b` of a new object | 30 | **0.2** | 103 |
   | `String(i * 1.1)` | 34 | **21** | 1,027 |
   | `x.toPrecision(5)` | 217 | **49** | 3,329 |
   | `date.getHours()` | 5.9 | **0.2** | 100 |
   | `new Date(ms).getHours()` | 51 | **13** | 143 |

   Of 113 small kernels, pechka is ahead in 10 and within 1.5 times of Bun in 37. At the median Bun is 2.1 times as fast.
   `Reflect`, `Proxy`, and `trim` and `replace` with a constant text are the furthest behind. A `get` trap of a proxy takes
   16 to 19 ns (Bun 0.8), a `set` trap 26 to 29 (0.7), `new Proxy` 115 (5.3). BigInts of 256 bits: a product 25 ns (Bun 7.3),
   a sum 20 (5.1), a product modulo a prime 87 (17; Node 163).
10. `structuredClone`: 100 objects with a Date and a Map 7.1 us, pechka 9.1 us; a small object 52 ns, pechka 99 ns.
11. `HTMLRewriter` is JavaScript: 1 MB of HTML with 5,000 matches 1.4 ms, pechka 5.9 ms. An FFI call of `abs` takes 3.7
    ns, pechka 4.6 ns (15.4 ns in the last commit).
12. WebAssembly (`bench/extra/wasm.mjs`): a call of an export from JavaScript takes 1.0 ns, pechka 5.7 ns: Bun compiles the
    call into the caller. The compiled code itself is level or ahead: `fib(35)` 12.2 ms (Bun 13.7), a loop of 10^8 turns
    25.3 ms (Bun 24.5). (The last commit took 13.6 ns for a call.) Machine code is made for arm64 and x86-64 (SSE4.1 and POPCNT); other machines run the interpreter.
13. `Intl` loads the system's ICU at its first use; Bun has ICU built in. The text follows the system's ICU, not Bun's.
    With ICU 74, 207 of 3,514 lines of a comparison differed, all from the ICU data (Arabic digits, the day periods, Japanese
    zone names, `Monday 15 January 2024` for en-GB). Four differences are JavaScriptCore's own and are not copied: the tag
    "Segment String Iterator" (the specification says "Segmenter"), `new Intl.Locale("iw").language` ("iw"; pechka
    "he"), the variant of `en-US-posix`, and the source of one part of a currency range. The start with `Intl` is
    pechka's: one `Intl.NumberFormat` 5.3 against 7.3 ms, one `Intl.DateTimeFormat` 5.8 against 9.0 ms.
14. What is there in part. `Bun.Image` has no WebP, AVIF, HEIC or TIFF codec, and its inverse DCT is scalar. `cc` of
    `bun:ffi` is not there. `Bun.WebView` has the Chrome backend only. `Bun.Terminal` on Windows
    has no termios flags. `Bun.generateHeapSnapshot` gives the form with the heap's size and no objects. Macros run when a file
    loads, with literal arguments; `pechka build` does not expand them. `Bun.cron` registers with crontab on Linux
    only. TOML dates are strings. A `Bun.plugin` callback cannot wait for the event loop while a module loads
    (`await Bun.file(path).text()`); it can read with `node:fs` and be `async`.
15. The dev server reloads the page on a change; Bun's hot module replacement keeps it. MySQL through `Bun.sql`,
    Redis Cluster, HTTP/2 (`node:http2` sessions) and ML-KEM and ML-DSA keys (OpenSSL 3.5) are not there yet.
16. The bundler leaves out modules and top-level statements that nothing reads; Bun also joins the modules' scopes, which
    saves a wrapper for each module.
17. Not measured against Bun 1.5 yet: `install`, the speed of the bundler, `Bun.sql`, `Bun.redis`, `Bun.Image`, and all of
    Linux. In earlier measurements Bun was ahead in `install` from the cache, and by a little in single `Bun.redis`
    commands, single `Bun.sql` queries, and the start on Linux.
