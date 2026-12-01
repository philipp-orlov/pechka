# Bun.serve under load

2026-11-30, Linux arm64 (20 cores: Cortex-X925 at cpus 5-9 and 15-19, Cortex-A725 at the others), Release build,
Bun 1.4.5. `bench/serve/run.sh` runs each server of `bench/serve/` under `bench/load.cpp` (keep-alive connections
that each send GET requests one after another) for 3 s. The server runs on cpus 15-19 and the load on cpus 0-14.
"MB" is the peak resident size. "CPU" is the server's user and system time over the 3 s.

## How to measure

1. Build pechka (see the README).
2. Run `bench/serve/run.sh build/pechka path/to/bun 32`. The script compiles `bench/load.cpp` when `build/load` is not
   there.
3. Run it again with 64 connections, and with `19` as the fourth argument to give the server one core.

## Results

Bun 1.4.5, 2026-11-30. The tables of Bun 1.3.0 (2026-11-29) are in the History below. The memory column is of the
evening of 2026-11-30: libcore's pools map their tables once and have classes from 16 bytes (libcore b913ae9, 990d162),
which took 6 to 8 MB off each server. The requests/s were the same that evening within the noise of a busy machine.

32 connections:

| Server | pechka: requests/s, MB, CPU | Bun 1.4.5: requests/s, MB, CPU |
|---|--:|--:|
| `hello.mjs`: a fetch handler that answers with text | **507,000**, **14**, 10.4 s | 163,000, 41, 3.0 s |
| `json.mjs`: `new URL(req.url)` and `Response.json` | **387,000**, **14**, 9.0 s | 152,000, 44, 3.0 s |
| `static.mjs`: a static `Response` in `routes` | **992,000**, **12**, 15.0 s | 184,000, 25, 3.0 s |

64 connections:

| Server | pechka: requests/s, MB, CPU | Bun 1.4.5: requests/s, MB, CPU |
|---|--:|--:|
| `hello.mjs` | **735,000**, **14**, 14.2 s | 159,000, 41, 3.0 s |
| `json.mjs` | **480,000**, **15**, 10.8 s | 150,000, 43, 3.0 s |
| `static.mjs` | **1,018,000**, **12**, 14.9 s | 172,000, 25, 3.0 s |

One core for the server (cpu 19), 32 connections:

| Server | pechka: requests/s, MB | Bun 1.4.5: requests/s, MB |
|---|--:|--:|
| `hello.mjs` | 159,000, **13** | 166,000, 41 |
| `json.mjs` | 146,000, **14** | 151,000, 44 |
| `static.mjs` | **197,000**, **11** | 174,000, 25 |

Memory over time: 22 million requests at 736,000 requests/s (64 connections, 30 s). The resident size stays at 22.8 MB
from the first sample to the last.

## Why pechka is faster

1. A request costs about 21,000 CPU cycles. The kernel takes 16,000 to 18,500 of them (accept, `recv`, `send`, `epoll`),
   in pechka and in Bun. Both make the same system calls: one `recvfrom` and one `sendto` for each request, and about
   30 requests for each `epoll_wait`.
2. Bun does all of it on one thread. pechka serves the first four connections on the program's thread, as Bun does. The
   next connections go to up to four helper threads (libhttp `Server::attach` with helpers). A helper does the kernel's
   part and parses the request. The program's thread runs only the JavaScript handler.
3. A helper passes its requests to the program's thread in batches: a locked inbox, and one task for each batch. The
   answers go back in one task for each helper.
4. A static route is answered on the helper that has the request, with no JavaScript.
5. With one core, the helpers only take turns with the program's thread. pechka starts no helper when the process may
   use one cpu only (`sched_getaffinity`). `PECHKA_SERVE_THREADS` sets the number of helpers (0 for none).

## Limits

1. A `Bun.serve` with a `websocket` option, and a node:http server with `upgrade` listeners, stay on one thread: their
   hooks must answer at once on the program's thread.
2. A JSON handler on one core is level with Bun, not ahead. The rest of its cost is the engine: `new URL` of a new text
   (short strings go through the string table, regular expressions are 4 to 7 times slower than JSC's) and
   `JSON.stringify` (82 to 90 ns, JSC 50 ns). See `../../match-bun.md` T0-42 and T0-43.

## History

| Date | Change | pechka, fetch handler, 32 connections |
|---|---|--:|
| 2026-11-27 | First version (node 22: 122,000) | 116,000 |
| 2026-11-28 | Lazy request head, URL and headers | 175,000 to 201,000 |
| 2026-11-29 | Fewer allocations for each request | 168,000 to 177,000 on one core |
| 2026-11-29 | Helper threads for the kernel's part | 508,000 |
| 2026-11-30 | Measured again against Bun 1.4.5 (no change in pechka's server) | 507,000 |

Bun 1.3.0 on 2026-11-29, requests/s and MB: 32 connections, hello 164,000 and 42, json 155,000 and 45, static 200,000 and
35; 64 connections, hello 171,000 and 42, json 167,000 and 46, static 205,000 and 35; one core, hello 185,000 and 42,
json 148,000 and 45, static 204,000 and 35. Bun 1.4.5 is level with it or up to 16% slower (static, 64 connections),
and uses 10 MB less on the static route.
