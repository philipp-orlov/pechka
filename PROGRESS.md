# pechka progress

One line for each card: date, card, commit, gates. Engine changes are also in `../ls-progress.md`.

| Date | Card | Commit | Result |
|---|---|---|---|
| 2026-11-27 | T0-01..T0-07, T1-01..T1-08 (partial), T2-07, T3-01, T3-02, T4-01..T4-03, T5-02, T5-05 | a34a604 | tests/js 8/8; soak 8 natives flat; startup 9 ms, 11.4 MB |
| 2026-11-27 | T5-08 node:stream, fs streams | d96ca0a | same output as node 22 |
| 2026-11-27 | T2-04 (FdWatcher), T2-06 (libsys child), T5-09 child_process, stdin | 1c70ab8 | libsys sys_test_child 6/6; same output as node 22 |
| 2026-11-27 | T4-05 web streams | e4f7cd6 | same output as node 22 |
| 2026-11-27 | T4-04, T4-06 without the network | 71bfd6b | as node 22 but for Bun's differences |
| 2026-11-27 | T13-01 (part), T13-02, T13-04 without Bun.$ | 54778e9 | tests/js 13/13 |
| 2026-11-27 | T2-05 (libhttp Server::attach), T13-03 without WebSockets and TLS | 3773c87 | static route 223,000 req/s, fetch handler 116,000 (node http 122,000), 24 MB |
| 2026-11-27 | T2-03 (libhttp http::Client, plain http), T4-06 | ddc7e93 | libhttp 37/37; 14,500 fetches/s; heap flat 80,000 to 200,000 fetches |
| 2026-11-27 | T5-13 crypto (OpenSSL), assert, tty, diagnostics_channel | de56183 | same output as node 22 |
| 2026-11-27 | T2-01 (libzip, zlib only), T5-11 node:http, T5-12 node:zlib | 3d7d377 | Express 18,000 req/s; npm smoke 38/43 |
| 2026-11-27 | T14-04 bun:test and `pechka test` (no snapshots, no mock.module) | 0db36ae | tests/bun_test 17 tests; tests/js 18/18 |
| 2026-11-27 | T0-11 JSX, T0-22 async context, T0-23 script names in ES modules (engine); T2-03b TLS client, T4-07 WebSocket client (libhttp); T5-10 net and tls client sockets (libnet TcpConnect); https and gzip in fetch, node:https, node:http upgrade; Bun.serve tls and websocket; node:async_hooks, node:v8; T13-06 CryptoHasher, SHA classes, Bun.password (libcore libpass) | libscript 666b4ab, 77222ed, 7efc76b; this | tests/js 27/27; React renderToString, Koa, ws as node; https fetch flat over 3,000 requests; WebSocket echo 155,000 round trips/s, 19 MB |
| 2026-11-27 | T0-24, T0-25, T0-26 and the `@jsxDev` form (engine); T13-04 `Bun.$`; T13-06 `Bun.hash` (libcore libhash); T13-07 zstd (libzip) in `Bun.zstd*`, node:zlib and fetch; T13-03 `unix`; T5-10 tls servers and unix sockets (libnet, libsys); T14-04 snapshots, `mock.module`, Bun's output; Bun's console format, uncaught-error excerpt, Headers order; `Bun.which` fix | libcore bebb94b, afc8550, 97b9fd7, fa2bb31; libscript (see ../ls-progress.md); this | tests/js 32/32 (outputs compared with Bun 1.3.0); 45 of 47 npm smoke packages as Bun; `$` 100 MB pipe 66 ms, 124 MB (Bun 80 ms, 140 MB); startup 15 ms, 15.4 MB (Bun 13 ms, 31 MB) |
| 2026-11-27 | T5-14 workers (`worker_threads`, Web `Worker`, `v8.serialize`); T14-04 `toMatchInlineSnapshot`; speed and memory against Bun (bench/vs_bun): vfork (libcore), copy-free text and file natives on libscript's T0-31 API, Buffer pooling as node, URL fast path, lazy console formatters, fast exit; fixes: appendFileSync options, invalid UTF-8 text reads, WebSocket per-message URL parse | libcore 78bd3d3; libscript 118bfa4; this | tests/js 34/34; memory below Bun in 9 of 10 benchmarks; file_io faster than Bun |
| 2026-11-28 | Speed and memory against Bun, second pass. Engine: huge pages for large payload blocks, `repeat` in one allocation (T0-30), a code image for JavaScript (T0-27), strings kept as bytes (T0-28 first stage). libcore: libmem pool options, huge pages for large file reads and one-shot decoders. pechka: NEON base64 and hex, UTF-8 decoded with no checked copy, the built-in modules from images, a lazy fetch body and headers, reused worker message buffers, fixed limits for the C++ allocator; two memory soaks and `bench/vs_bun/startup.py` | libscript e4dc5e7, 720949c, 6db405b, 9a7f330; libcore 9780766, 5fe6cfa, 5920c46; this e720baf to 911f997 | tests/js 47/47; engine gate 21/21, fuzz 186000 to 192000, binab later -0.02%; faster than Bun in 7 of 10 benchmarks and level in workers (faster in 2 of 10 before), less memory in 10 of 10 (9 before); start 3.5 ms (Bun 4.9 ms); 26 MB resident after 7 GB of large buffers made and freed (Bun 380 MB) |
