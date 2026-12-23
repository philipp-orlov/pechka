# Bun.serve under load

`bench/serve/run.sh` runs each server of `bench/serve/` under `bench/load.cpp` (keep-alive connections that each send
requests one after another) for 3 s. On Linux the server and the load generator run on separate cpus.
"MB" is the peak resident size. "CPU" is the server's user and system time over the 3 s.

## How to measure

1. Build pechka (see the README).
2. Run `bench/serve/run.sh build/pechka path/to/bun 32`. `NODE=path/to/node` adds Node to the `node:http` servers. `BODY=100` sends
   POST requests with a body of 100 bytes. `THREADS=1` gives the load generator one thread, not one for each connection. The script compiles `bench/load.cpp` when `build/load` is not
   there.
3. Run it again with 64 connections, and with `19` as the fourth argument to give the server one core.

## macOS: pechka, Bun 1.5.0 and Node 26.14

2026-12-22, an M4 Pro with 12 cores, macOS 26.6, 32 connections, the better of two runs. The size is the one at the end of
the run. The load generator and the server share the cores: macOS has no `taskset`. "Last commit" is pechka 7eb64d6 on the
same day.

One thread in the load generator (`THREADS=1`). The server is the limit: it uses one core in each case.

| Server | pechka: requests/s, MB, CPU | Bun 1.5.0: requests/s, MB, CPU | Node 26.14: requests/s, MB, CPU | last commit: requests/s |
|---|--:|--:|--:|--:|
| `hello.mjs`: a fetch handler that answers with text | 309,000, 16, 3.0 s | 290,000, 24, 3.0 s | | 189,000 |
| `json.mjs`: `new URL(req.url)` and `Response.json` | 275,000, 16, 3.0 s | 259,000, 26, 3.0 s | | 189,000 |
| `static.mjs`: a static `Response` in `routes` | 341,000, 12, 3.0 s | 331,000, 12, 3.0 s | | 210,000 |
| `http_hello.mjs` | 253,000, 20, 3.0 s | 212,000, 64, 3.3 s | 209,000, 75, 3.2 s | 101,000 |
| `http_json.mjs` | 228,000, 21, 3.0 s | 207,000, 66, 3.3 s | 199,000, 75, 3.2 s | 95,000 |
| `http_write.mjs` | 229,000, 21, 3.0 s | 200,000, 67, 3.3 s | 177,000, 75, 3.2 s | 94,000 |
| `http_body.mjs` | 200,000, 21, 3.0 s | 207,000, 64, 3.2 s | 189,000, 75, 3.2 s | 81,000 |
| `http_post.mjs` | 183,000, 21, 3.0 s | 173,000, 73, 3.3 s | 153,000, 77, 3.2 s | 58,000 |
| `http_body.mjs`, `BODY=100` | 181,000, 21, 3.0 s | 191,000, 63, 3.3 s | 177,000, 76, 3.2 s | 74,000 |
| `http_post.mjs`, `BODY=100` | 168,000, 21, 3.0 s | 155,000, 73, 3.3 s | 129,000, 77, 3.3 s | 56,000 |

One thread for each connection (the default). The 32 threads of the load generator take the CPU from the server, so the
servers look more alike than they are.

| Server | pechka: requests/s | Bun 1.5.0: requests/s | Node 26.14: requests/s | last commit: requests/s |
|---|--:|--:|--:|--:|
| `hello.mjs` | 172,000 | 169,000 | | 174,000 |
| `json.mjs` | 171,000 | 167,000 | | 173,000 |
| `static.mjs` | 202,000 | 183,000 | | 188,000 |
| `http_hello.mjs` | 171,000 | 158,000 | 176,000 | 103,000 |
| `http_json.mjs` | 181,000 | 157,000 | 173,000 | 100,000 |
| `http_write.mjs` | 178,000 | 157,000 | 159,000 | 99,000 |
| `http_body.mjs` | 179,000 | 156,000 | 174,000 | 86,000 |
| `http_post.mjs` | 163,000 | 163,000 | 142,000 | 62,000 |
| `http_body.mjs`, `BODY=100` | 158,000 | 155,000 | 152,000 | 76,000 |
| `http_post.mjs`, `BODY=100` | 145,000 | 131,000 | 124,000 | 58,000 |

In five more runs of `http_post.mjs` the median was 151,000 for pechka and 145,000 for Bun.

## Linux arm64: pechka and Bun 1.5.0

2026-12-23, 20 cores (Cortex-X925 at cpus 5-9 and 15-19, Cortex-A725 at the others), Release build, pechka 46f1816 with
libscript 35b8531, libhttp c7aa4ee and libcore 850e236. The server runs on cpus 15-19 and the load on cpus 0-14, with a
thread for each connection. Each figure is the better of two runs.

| Server | | 32 connections: requests/s, MB, CPU | 64 connections: requests/s, MB, CPU | one core, 32 connections: requests/s, MB |
|---|---|--:|--:|--:|
| `hello.mjs` | pechka | 581,000, 20, 10.5 s | 836,000, 20, 14.5 s | 200,000, 19 |
| | Bun | 171,000, 27, 3.0 s | 196,000, 27, 3.0 s | 173,000, 27 |
| `json.mjs` | pechka | 442,000, 21, 9.4 s | 569,000, 21, 11.9 s | 164,000, 20 |
| | Bun | 165,000, 29, 3.0 s | 166,000, 29, 3.0 s | 179,000, 29 |
| `static.mjs` | pechka | 1,019,000, 17, 15.0 s | 1,049,000, 17, 14.9 s | 206,000, 17 |
| | Bun | 180,000, 15, 3.0 s | 188,000, 15, 3.0 s | 189,000, 15 |

`node:http`, 32 connections, both runs (requests/s). pechka uses 3.0 s of CPU time and 23 to 25 MB, Bun 3.2 s and 62 to 71
MB.

| Server | pechka | Bun 1.5.0 |
|---|--:|--:|
| `http_hello.mjs` | 150,000, 155,000 | 170,000, 154,000 |
| `http_json.mjs` | 139,000, 145,000 | 153,000, 150,000 |
| `http_write.mjs` | 139,000, 162,000 | 164,000, 171,000 |
| `http_body.mjs` | 130,000, 141,000 | 170,000, 167,000 |
| `http_post.mjs` | 130,000, 144,000 | 154,000, 144,000 |
| `http_body.mjs`, `BODY=100` | 128,000, 126,000 | 138,000, 143,000 |
| `http_post.mjs`, `BODY=100` | 126,000, 116,000 | 158,000, 120,000 |

Memory over time: 24.9 million requests at 831,000 requests/s (64 connections, 30 s). The resident size stays at 21.1
MB from the first sample to the last (15.8 MB on 2026-12-06).

## How a request is served

1. A request costs about 21,000 CPU cycles. The kernel takes 16,000 to 18,500 of them (accept, `recv`, `send`, `epoll`),
   in pechka and in Bun. Both make the same system calls: one `recvfrom` and one `sendto` for each request, and about
   30 requests for each `epoll_wait`.
2. Bun does all of it on one thread. pechka serves the first four connections on the program's thread, as Bun does. The
   next connections go to up to four helper threads (libhttp `Server::attach` with helpers) on Linux. A helper does the kernel's
   part and parses the request. The program's thread runs only the JavaScript handler.
3. A helper passes its requests to the program's thread in batches: a locked inbox, and one task for each batch. The
   answers go back in one task for each helper.
4. A static route is answered on the helper that has the request, with no JavaScript.
5. With one core, the helpers only take turns with the program's thread. pechka starts no helper when the process may
   use one cpu only (`sched_getaffinity`). `PECHKA_SERVE_THREADS` sets the number of helpers (0 for none).
6. On macOS there are no helpers, unless `PECHKA_SERVE_THREADS` asks for them. The wake-up of another thread costs more
   there than it saves: with four helpers `hello.mjs` gives 182,000 to 190,000 requests/s, without them 288,000 to 309,000. A
   handler that works for 5 us is the other way: 121,000 without helpers, 137,000 with four, for more than twice the
   CPU time.

## Limits

1. A `Bun.serve` with a `websocket` option, and a node:http server with `upgrade` listeners, stay on one thread: their
   hooks must answer at once on the program's thread.
2. The largest part of a JSON handler's cost on one core, after the kernel, is the engine: `new URL` of a new text
   (short strings go through the string table, regular expressions are 4 to 7 times slower than JSC's) and
   `JSON.stringify` (82 to 90 ns, JSC 50 ns). See `../../match-bun.md` T0-42 and T0-43.

## History

| Date | Change | pechka, fetch handler, 32 connections |
|---|---|--:|
| 2026-11-27 | First version (node 22: 122,000) | 116,000 |
| 2026-11-28 | Lazy request head, URL and headers | 175,000 to 201,000 |
| 2026-11-29 | Fewer allocations for each request | 168,000 to 177,000 on one core |
| 2026-11-29 | Helper threads for the kernel's part | 508,000 |
| 2026-11-30 | Measured again (no change in pechka's server) | 507,000 |
| 2026-12-06 | Measured again with the libraries of 2026-12-06 | 519,000 |

pechka on 2026-11-30, requests/s and MB: 32 connections, hello 507,000 and 14, json 387,000 and 14, static 992,000 and 12;
64 connections, hello 735,000 and 14, json 480,000 and 15, static 1,018,000 and 12; one core, hello 159,000 and 13, json
146,000 and 14, static 197,000 and 11.
