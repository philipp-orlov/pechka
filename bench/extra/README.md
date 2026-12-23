# Extra benchmarks

The programs and fixtures behind the README's second table and its promise rows. Run each one with pechka and with Bun,
pinned to the fast cores (`taskset -c 15-19`), with nothing else running.

| Item | What it measures | How to run |
|---|---|---|
| `sqlite.mjs` | `bun:sqlite`: 100,000 inserts in a transaction, a select of all rows, 50,000 point queries, a GROUP BY (best of 3) | `build/pechka bench/extra/sqlite.mjs` |
| `sqlite_file.mjs` | `bun:sqlite` on a database file in DIR: the same parts, and 1,000 inserts and 1,000 updates with a commit each (best of 3). DIR must be on a disk, not on tmpfs. The mode is `default`, `wal` (`PRAGMA journal_mode = WAL`) or `wal-normal` (also `synchronous = NORMAL`, where neither flushes each commit); libsql has no journal modes, so `default` and `wal` are the same for pechka | `build/pechka bench/extra/sqlite_file.mjs DIR [mode]` |
| `promises.mjs` | promises: time per operation of eight cases | `build/pechka bench/extra/promises.mjs` |
| `fetch_remote.mjs` | fetches against a server in another process, 1, 10 and 50 at a time | start `bench/serve/hello.mjs` with `PORT=39111` on other cores, then `build/pechka bench/extra/fetch_remote.mjs 39111` |
| `worker_counts.mjs` | round trips with 1, 2, 4 and 8 workers at once (best of 3) | `build/pechka bench/extra/worker_counts.mjs` |
| `gzip_files.mjs` | `Bun.gzipSync` of files: time and size (best of 15) | `build/pechka bench/extra/gzip_files.mjs FILE...` |
| `small_ops.mjs` | small things a program does in its loops, 14 of them, ns for each (best of 9) | `build/pechka bench/extra/small_ops.mjs` |
| `wasm.mjs` | WebAssembly: a function that calls itself, a loop, and a call of an export from JavaScript (best of 5) | `build/pechka bench/extra/wasm.mjs` |
| `install-app/` | `install` of express, react, eslint and webpack (213 packages with the versions of 2026-11-30) | copy `package.json` to an empty folder; set `BUN_INSTALL_CACHE_DIR` (pechka reads it too) to an empty folder; run `install` |
| `bundle-small/` | `build` of ajv, rxjs, immutable, htmlparser2, yaml and date-fns | run `bun install` in the folder once, then `build entry.mjs --outfile out.js` |
| `bundle-large/` | `build` of TypeScript's compiler, Babel and chalk | as `bundle-small/` |

The install cases of the README:

1. Empty cache: remove `node_modules`, `bun.lock` and the cache before each run. Give the range of five runs.
2. From the cache, no lockfile: remove `node_modules` and `bun.lock`. Give the best of nine.
3. Lockfile and cache, no `node_modules`: remove `node_modules`. Give the best of nine.
4. Nothing to do: run `install` again. Give the best of nine.

The `bun.lock` files here have `lockfileVersion` 2. They pin the versions for the bundles; `node_modules` is
not kept in the repository.
