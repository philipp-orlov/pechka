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

Measured on Linux arm64 (2026-11-28), pechka Release build against Bun 1.3.0. `bench/vs_bun/run.sh` runs the
benchmarks: best wall time of five runs and its peak resident memory. `bench/vs_bun/startup.py` times the start.

| | pechka | Bun 1.3.0 |
|---|---|---|
| Executable | 13.2 MB (11.3 MB stripped; brotli, libdeflate, the libsql engine and the images of its own modules built in) | 97.5 MB |
| Shared libraries it needs | system OpenSSL, zlib, zstd (6.2 MB, shared with other programs) | none (all built in) |

| Benchmark | pechka: time, memory | Bun: time, memory |
|---|---|---|
| startup (`console.log("hi")`, best of 40) | **3.5 ms**, **14 MB** | 4.9 ms, 29 MB |
| startup (`Bun.serve` and one fetch, best of 40) | **5.3 ms** | 10.0 ms |
| file_io (64 MB file, 2,000 small files) | **73 ms**, **149 MB** | 192 ms, 172 MB |
| spawn (400 processes) | **142 ms**, **20 MB** | 188 ms, 61 MB |
| shell (`Bun.$`, 100 commands, a 100 MB pipe) | **128 ms**, **124 MB** | 140 ms, 142 MB |
| fetch_loop (`Bun.serve` and 6,000 fetches) | **125 ms**, **24 MB** | 150 ms, 58 MB |
| websocket (50,000 round trips) | 250 ms, **20 MB** | 247 ms, 45 MB |
| workers (8 workers, 160,000 messages; 8 runs) | 617 to 697 ms, **86 MB** | 619 to 698 ms, 122 MB |
| hashing (64 MB, 200,000 short keys) | 187 ms, **84 MB** | 174 ms, 144 MB |
| compression (gzip and zstd of 32 MB) | **106 ms**, **152 MB** | 138 ms, 231 MB |
| buffers (base64, hex, UTF-8 of 32 MB) | **81 ms**, **261 MB** | 155 ms, 317 MB |
| `Bun.serve` fetch handler, 32 connections | 167,000 requests/s, **21 MB** | 207,000 to 239,000 requests/s, 44 MB |

pechka uses less memory than Bun in every benchmark. It is faster in seven of the ten of `run.sh` and in the start;
workers and websocket are level (websocket within 2%). Where Bun is faster:

1. `Bun.serve` under load: both runtimes make the same system calls (one `send` and one `recv` for each request),
   which are 68% of the time. The rest is the work for each request in JavaScript and in the engine, where
   JavaScriptCore is faster. websocket is the same case: for a round trip the kernel takes 12,300 cycles in pechka and
   14,500 in Bun, the user side 6,400 and 4,100. libhttp's part of the user side is about 5%.
2. hashing: the system's OpenSSL 3.0 MD5 on arm64 gives 647 MB/s, Bun's 770 MB/s (match-bun.md T2-09b), which is
   21 ms of 64 MB. The 200,000 short keys take 9 ms more than Bun's: the engine makes `'key' + i` in 50 to 110 ns
   (Bun 26 ns, T0-36) and a BigInt `^` in 58 ns (Bun 9 ns, T0-37).
3. Ten fetches at a time take 16 us each, Bun's 8 us: Bun's HTTP client has a thread of its own (T2-03c). One at a
   time pechka takes 20 us, Bun 22 us.

### Memory that does not grow

1. Large buffers that are freed go back to the OS. `tests/soak/soak_large_buffers.mjs` makes and frees 7 GB of gzip
   and zstd outputs of 1 to 30 MB and reads of a 20 MB file. After it pechka's resident size is 26 MB, 4.5 MB more
   than before; Bun 1.3.0's is 380 MB, 189 MB more than before.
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

Bun's executable also holds its dev server and its S3, Postgres and Redis clients, which pechka does not have yet.

The bundler and the package manager, on the same machine (wall time and peak memory, best of three). The first
`build` row and the `bun:sqlite` rows are of 2026-11-28 (best of five); the others are of 2026-11-27:

| Task | pechka | Bun 1.3.0 |
|---|---|---|
| `build`: 373 modules (ajv, rxjs, immutable, htmlparser2 and others), 1.0 MB out | 43 ms, **41 MB** | 13 ms, 57 MB |
| `build`: TypeScript, Babel and chalk, 10.9 MB out | 380 ms, 277 MB | 210 ms, 219 MB |
| `install`: 251 packages (express, react, eslint, webpack), empty cache | 0.91 s, **130 MB** | 0.75 s, 160 MB |
| `install`: the same, from the cache, no lockfile | 80 ms, 50 MB | 60 ms, 33 MB |
| `install`: lockfile and cache, no node_modules | 40 ms, 27 MB | 40 ms, 23 MB |
| `install`: nothing to do | 20 ms, 25 MB | 5 ms, 18 MB |
| `bun:sqlite`: 100,000 inserts in a transaction | 70 ms | 39 ms |
| `bun:sqlite`: select the 100,000 rows; whole run peak memory | 26 ms; **53 MB** | 25 ms; 88 MB |
| `bun:sqlite`: 50,000 point queries; a GROUP BY over 100 groups | 47 ms; **7 ms** | 19 ms; 14 ms |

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
