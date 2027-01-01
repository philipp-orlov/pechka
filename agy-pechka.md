# `agy-pechka.md` — Phased Implementation Plan for Pechka Memory, Zero-Copy, Zero-Fragmentation & Maintenance Optimization

> **Target Audience:** Junior engineers, interns, or automated coding agents.  
> **Baseline Commits:**
> - Phases 1–7 authored against `pechka` `main` @ `5cf78dd` (`libcore` `850e236`, `libhttp` `3a2d32e`, `libsql` `6eb1973`, `libnosql` `ca45047`, `libwasm` `eb80b67`).
> - Phases 1–6 implemented at `pechka` `main` @ `eab9d0b` (`libcore` `ddce3ac`, `libhttp` `f6cf978`, `libscript` `0d04e78b`, `libwasm` `eb80b67`; `libnosql` `72ea5fc` and `libsql` `adf4bbf` ready on `origin/main`).
> **Core Mandate:** Heavily decrease RSS and binary footprint, achieve true zero-copy data movement, eliminate C++ and JS heap fragmentation, close every remaining memory **and speed** gap vs Bun 1.5.0, and simplify maintenance.

---

## 0. Mandatory Guardrails & Build/Test Playbook (READ BEFORE WRITING ANY CODE)

### 0.1 Scope Boundary: Phases 1–7 vs Phases 8–11 (`deps/libscript`)
- **Phases 1–7:** Originally written while `deps/libscript` was developed separately; do not touch `deps/libscript/` for Phase 7.
- **Phases 8–11:** Explicitly lift the `deps/libscript` restriction so we can fix the deep `pechka check` (`tsc`) memory/speed gaps and the VM, GC, Graph JIT, and `Intl` speed gaps against Bun 1.5.0 alongside `pechka`, `deps/libcore`, `deps/libnosql`, and `deps/libsql`.
- Public C++ APIs declared in:
  - `deps/libscript/include/script/value.hpp` (e.g., `Value::bytes()`, `Value::takeBytes(...)`, `Value::latin1()`, `Value::putUtf8(...)`, `Value::putAscii(...)`, `Value::writeUtf8(...)`, `Value::elements(...)`)
  - `deps/libscript/include/script/context.hpp` (e.g., `Context::newUint8ArrayUncleared(...)`, `Context::newArrayBuffer(data, size, release, owner)`, `Context::strFill8(...)`, `Context::strFill(...)`, `Context::text(...)`, `Context::objectLike(...)`, `Context::quick<F>(...)`)

### 0.2 Golden Rules for Every Task
1. **One task = one atomic commit.** Never batch two numbered tasks (e.g., `1.1` and `1.2`) into a single commit. If a test breaks, `git diff` must isolate one exact change.
2. **Thread-safety rule of `pechka::Runtime`:** Everything that reads, creates, copies, or destroys a `script::Value` or calls `script::Context` **MUST run on that `Runtime`'s loop thread ONLY**. Worker pool threads (`BlockingPool`, `sched::ThreadPool`) must touch **plain C++ data only** and post completion back to the loop thread.
3. **Submodule commit order (`HANDOFF.md` §3):**
   - Phases 1, 2, 3, and 5 modify **`pechka` only** (zero submodule commits needed).
   - Phases 4, 6, and 7 include tasks in `deps/libcore` or `deps/libhttp`. Whenever you edit a submodule:
     1. Run that submodule's own CTest suite first.
     2. Commit inside `deps/<library>`.
     3. Stage the updated submodule pointer in `pechka` (`git add deps/<library>`) alongside the `pechka` commit that uses it.
4. **C++ Standard:** Strictly **C++17** (`CMAKE_CXX_STANDARD 17`). Do **not** use C++20 features (`std::span`, `std::atomic_ref` outside guarded `#if`, `contains()`, designated initializers with non-C++17 forms, concepts, or `std::jthread`).
5. **No compiler warnings:** Builds must pass with zero warnings on Clang / GCC / `clang-cl`.

### 0.3 Exact Build, Test & Sanitizer Commands

#### macOS (Apple Silicon)
```sh
# 1. Configure once (builds into ../build/pechka-mac):
tests/scripts/mac_cfg_release.sh

# 2. Build after every task:
tests/scripts/mac_build_release.sh

# 3. Run unit tests + all JS, serve, and compile tests:
../build/pechka-mac/pechka_unit_tests
tests/scripts/mac_test.sh < /dev/null
```

#### Linux (x86-64 or arm64)
```sh
# 1. Release build:
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j

# 2. Full test gate (must be 100% green after every task):
ctest --test-dir build --output-on-failure

# 3. AddressSanitizer + UBSan gate (MUST run at the end of every Phase):
cmake -S . -B build-asan -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DPECHKA_FAST_START=OFF \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer"
cmake --build build-asan -j
ASAN_OPTIONS=detect_leaks=0:detect_stack_use_after_return=0 ctest --test-dir build-asan --output-on-failure
```

#### Service & Soak Verification Commands
```sh
# Redis 7, PostgreSQL 15, and MinIO S3 conformance (requires Docker):
tests/services/run.sh build/pechka

# Memory soak tests (RSS must stay flat over hundreds of rounds):
build/pechka tests/soak/soak_large_buffers.mjs
build/pechka tests/soak/soak_serve.mjs
build/pechka tests/soak/soak_sqlite.mjs
```

#### Submodule Test Commands (When Editing `deps/libcore` or `deps/libhttp`)
```sh
cmake -S deps/libcore -B build-core -DCMAKE_BUILD_TYPE=Release -DCORE_BUILD_TESTS=ON
cmake --build build-core -j && ctest --test-dir build-core --output-on-failure

cmake -S deps/libhttp -B build-http -DCMAKE_BUILD_TYPE=Release -DHTTP_BUILD_TESTS=ON -DHTTP_LIBCORE_DIR="$PWD/deps/libcore"
cmake --build build-http -j && ctest --test-dir build-http --output-on-failure
```

---

## Phase Overview

| Phase | Title | Status | Touches Submodules? | Primary Wins |
|---|---|---|---|---|
| **Phase 1** | Immediate Memory Leaks, Correctness Bugs & Zero-Fill Eliminations | Implemented (`eab9d0b`) | No (`pechka` only) | Fixes 8 active memory leaks, Windows UCRT crash & `SegmentHeap`, pure-CPU Worker `IoLoop` waste (-414 KiB to -17.4 MiB/worker), and 15 double-zeroing sites. |
| **Phase 2** | Database, Protocol & Package Manager Peak-RSS Cuts | Implemented (`eab9d0b`) | No (`pechka` only) | `Bun.redis` 68 → <48 MB; `Bun.sql` 74–81 → ~48 MB; `bun:sqlite` O(1)-RAM `iterate()`; `pechka install` 62 → ~38 MB. |
| **Phase 3** | True Zero-Copy Data Paths (I/O, Compression, HTTP, Streams, IPC) | Implemented (`eab9d0b`) | Minimal (`libsys` optional) | Real OS `Bun.mmap` (0 heap RAM), fixes broken 12.5% zip adoption check, zero-copy `ArrayBuffer` Worker transfers, fast-path `tryWrite`, `RingQueue` streams. |
| **Phase 4** | Off-Heap `core::mem` Arenas, Zero-Alloc Event Loop & Thread Pool Unification | Implemented (`eab9d0b`) | Yes (`libcore`, `libhttp`) | Links `core::mem`, replaces `bundle_graph.cpp` detached-thread `free()` with `mem::Arena`, kills 13–18 MiB/thread `thread_local` codec pinning, 0-alloc `IoLoop` & `BlockingPool`. |
| **Phase 5** | Startup, Worker Footprint & Executable / `--compile` Size Slimming | Implemented (`eab9d0b`) | No (`pechka` only) | Lazy native groups, grouped `bootstrap.js` getters, payload-only `standalone` `mmap`, Zstd-compressed embedded JS sources (-2.8 MB binary, -5 to -9 MB `--compile`). |
| **Phase 6** | Maintenance Simplification: Unified C++ Resolver, `core::tar` & Parsers | Implemented (`eab9d0b`) | Yes (`libhttp`) | Unifies 3 module resolvers into 1 cross-platform C++ resolver (unlocking Windows native bundling), replaces 888-LOC JS Tar with `core::tar`, drops dead 1,156-LOC `websocket_client.cpp`. |
| **Phase 7** | Compression & Cryptography Consolidation + Constant-Time Hardening | Pending | Yes (`libcore`) | Removes dead private-ABI hooks (`ZSTD_invalidateRepCodes`, `_kBrotliContextLookupTable`), consolidates codecs into `libcore::zip` and crypto into audited `libcore::crypt` (~8,000+ LOC deleted). |
| **Phase 8** | `pechka check` (`tsc`) Memory & Speed Overhaul | Planned / Active | Yes (`libscript`) | `pechka check` 1,000 mods `196 MB / 144 ms` → `~105 MB / ~95 ms`; 1-line `35 MB / 10.1 ms` → `~17 MB / ~6 ms` (beating Bun 1.5.0 on both RAM & speed). |
| **Phase 9** | Runtime Peak-RSS & Off-Heap Overhaul (`install`, Buffers, Workspaces, `redis`, Submodules) | Planned / Active | Yes (`libnosql`, `libsql`, `libscript`) | `soak_large_buffers` macOS `82 MB → <8 MB`, 8-worker compression `<45 MB`, `install` HTTP/2 & newest-first `SlimManifest`, `Bun.redis` C++ staging, `libnosql`/`libsql` fast-forward. |
| **Phase 10** | `libscript` VM, GC, Graph JIT & `Intl` Speed Overhaul | Planned / Active | Yes (`libscript`) | Fixes `acorn`/`whatwg-url`/`tsc` slot settling & GC burst hysteresis, `Array.map`/`filter` `CkCls` mask bug (`12 ns → ~3.5 ns`), `Op::StrCat`, `partOf`, RegExp, `TraceHeap::nextRun`, lazy `Intl` ICU/`hourCycle`. |
| **Phase 11** | Runtime Speed Polish (Compression, `node:http`, Bundler & Startup) | Planned / Active | No (`pechka` only) | Zero-copy `Bun.gzipSync`/`gunzipSync` + parallel CRC32, `node:http` JSON fast path, `stat`-free `BundleGraph` on `computePool()`, `hasStartFiles` startup fast path. |

---

## Phase 1: Immediate Memory Leaks, Correctness Bugs & Zero-Fill Eliminations

> **Goal:** Fix concrete memory leaks, GC root leaks, cross-platform correctness bugs, eager Worker allocations, and redundant zero-fill `memset`s with small, surgical edits strictly inside `pechka`.

### - [ ] Task 1.1: Fix Permanent Module-Global GC Root Leaks in `js/bun/json_formats.js`
**Why:** Three module-scoped variables (`kProtoDesc.value`, `fv`, and `lv`) hold references to the most recently parsed object/string forever after `JSONC.parse`, `JSON5.parse`, or `JSONL.parse` returns, pinning entire parsed object graphs in memory.

**Exact Edits in `js/bun/json_formats.js`:**
1. Around **lines 27–32** (`setKey`):
   ```js
   // BEFORE:
   function setKey(o, k, v) {
       if (k === '__proto__') {
           kProtoDesc.value = v;
           Object.defineProperty(o, k, kProtoDesc);
       } else o[k] = v;
   }

   // AFTER:
   function setKey(o, k, v) {
       if (k === '__proto__') {
           kProtoDesc.value = v;
           try {
               Object.defineProperty(o, k, kProtoDesc);
           } finally {
               kProtoDesc.value = undefined;
           }
       } else o[k] = v;
   }
   ```
2. Around **lines 691–701** (`fParse` in the JSON5 parser, where `finally { fs = ''; }` runs):
   - Change `finally { fs = ''; }` to `finally { fs = ''; fv = undefined; }`.
3. Around **lines 866–876** (`lRun` in the JSONL parser):
   ```js
   // BEFORE:
           lt = text; li = pos;
           const ok = lValue();
           lt = '';
           if (!ok) {
               if (li !== to) error = new SyntaxError('Failed to parse JSONL');
               break;
           }
           values.push(lv);

   // AFTER:
           lt = text; li = pos;
           const ok = lValue();
           const parsed = lv;
           lt = '';
           lv = undefined;
           if (!ok) {
               if (li !== to) error = new SyntaxError('Failed to parse JSONL');
               break;
           }
           values.push(parsed);
   ```

**Verification:** Run `build/pechka tests/js/json_formats.mjs` (or full `tests/run_js_tests.sh build/pechka`).

---

### - [ ] Task 1.2: Fix Cleared Timer / Immediate Closure Leaks & Intrusive Immediate Queue in `js/internal/timers.js`
**Why:**
1. Calling `clearTimeout(t)` (`Timeout.prototype.close()`) removes `t` from its `TimerList` but leaves `#callback`, `#args`, and `#context` (`AsyncLocalStorage` store) strongly referenced on `t`. Any caller holding a cleared timer ID/object leaks its closure and async context.
2. Calling `clearImmediate(im)` sets `im.#destroyed = true` without removing `im` from `immediates` or clearing `#callback`, `#args`, `#context`. A tight loop calling `clearImmediate(setImmediate(fn))` grows `immediates` without bound!
3. `onImmediate()` allocates a fresh `immediates = []` array every turn instead of using an O(1) doubly-linked intrusive list.

**Exact Edits in `js/internal/timers.js`:**
1. In `Timeout` (`close()`, around **lines 78–86**):
   - Keep `refresh()` working! Do **not** clear `#callback` inside `close()` because Node's `timeout.refresh()` can re-arm a closed `Timeout`! Instead, clear `this.#context = undefined;` when a non-interval one-shot timer finishes firing in `onTimer` if it will not repeat, **and** in `Immediate` (which has **no** `.refresh()` method in Node/Bun!):
2. Rewrite `Immediate`, `setImmediate`, `clearImmediate`, and `onImmediate` (around **lines 275–315**) to use an intrusive doubly-linked list (`#prev`, `#next`) and release all references on `clearImmediate` or execution:
   ```js
   let immHead = null;
   let immTail = null;

   class Immediate {
       #callback;
       #args;
       #refed = true;
       #destroyed = false;
       #context;
       #prev = null;
       #next = null;

       constructor(callback, args) {
           this.#callback = callback;
           this.#args = args;
           this.#context = getContext();
           flags[1]++;
           if (immTail !== null) {
               this.#prev = immTail;
               immTail.#next = this;
               immTail = this;
           } else {
               immHead = immTail = this;
           }
           native.scheduleImmediate();
       }
       ref() {
           if (!this.#destroyed && !this.#refed) { this.#refed = true; flags[1]++; }
           return this;
       }
       unref() {
           if (!this.#destroyed && this.#refed) { this.#refed = false; flags[1]--; }
           return this;
       }
       hasRef() { return !this.#destroyed && this.#refed; }
       _Cancel() {
           if (this.#destroyed) return;
           this.#destroyed = true;
           if (this.#refed) { this.#refed = false; flags[1]--; }
           if (this.#prev !== null) this.#prev.#next = this.#next;
           else if (immHead === this) immHead = this.#next;
           if (this.#next !== null) this.#next.#prev = this.#prev;
           else if (immTail === this) immTail = this.#prev;
           this.#prev = this.#next = null;
           this.#callback = this.#args = this.#context = undefined;
       }
       _Run() {
           if (this.#destroyed) return;
           this.#destroyed = true;
           if (this.#refed) { this.#refed = false; flags[1]--; }
           this.#prev = this.#next = null;
           const cb = this.#callback, args = this.#args, ctx = this.#context;
           this.#callback = this.#args = this.#context = undefined;
           const prev = setContext(ctx);
           try {
               if (args === undefined) cb();
               else cb(...args);
           } finally {
               setContext(prev);
           }
       }
   }
   ```
   In `onImmediate()`:
   ```js
   function onImmediate() {
       // Snapshot the current batch so setImmediate() called inside an immediate runs on the NEXT check turn (Node order).
       let cur = immHead;
       immHead = immTail = null;
       if (cur !== null) cur._DetachHead?.();
       while (cur !== null) {
           const next = cur._NextAndClear(); // or read #next inside static method of Immediate
           cur._Run();
           native.drainJobs();
       }
       if (immHead !== null) native.scheduleImmediate();
   }
   ```
   *(Tip: Put `static drain()` inside `class Immediate` so it has direct access to `#prev`, `#next`, `#destroyed`, etc. Remember to preserve `if (immHead !== null)` re-scheduling `native.scheduleImmediate()` when new immediates were queued during `drain()`!)*

**Verification:** Run `tests/js/event_loop_order.*`, `tests/js/async_local_storage.*`, and `tests/js/timers*` via `tests/run_js_tests.sh`.

---

### - [ ] Task 1.3: Fix Core Runtime Micro-Leaks (`residentBytes` 8 KiB `ifstream`, `ModuleFiles` Startup Cache, `bundleGraph` Bailout, `embed::moduleParams`, `os::runOnStack` `munmap`)
**Exact Edits:**
1. **`src/native/natives_core.cpp:114–127` (`residentBytes`):**
   - Delete the local `std::ifstream in("/proc/self/statm")` implementation (which heap-allocates an 8 KiB `std::filebuf` + `std::locale` on every `process.memoryUsage()` call and uses inaccurate `MACH_TASK_BASIC_INFO` on macOS).
   - Include `"sys/proc.hpp"` and replace `residentBytes()` body with:
     ```cpp
     std::uint64_t residentBytes()
     {
     #if defined(_WIN32)
         return os::residentBytes();
     #else
         return sys::residentBytes();
     #endif
     }
     ```
   - Also at **`src/native/natives_core.cpp:690`** (`std::ifstream in("/proc/uptime");`): replace with stack-buffered `::open("/proc/uptime", O_RDONLY | O_CLOEXEC)` + `::read` + `std::strtod`, and remove `#include <fstream>` from `natives_core.cpp` if no longer used!
2. **`src/native/natives_core.cpp:743–746` (`endAhead`) & `src/native/module_files.hpp`:**
   - Add `void clear() { std::lock_guard<std::mutex> g(m_); folders_.clear(); files_.clear(); }` to `class ModuleFiles` in `src/native/module_files.hpp`.
   - In `endAhead` (`natives_core.cpp:743`), after `modules->ahead.reset();`, call `modules->files.clear();` so thousands of startup directory `std::unordered_map` nodes do not stay pinned in heap pages for the entire lifetime of a server!
3. **`src/native/natives_core.cpp:1053–1059` (`bundleGraph` native bailout):**
   - When `bundleGraph(...)` returns `false`, call `pending->modules.clear();` before `return Value::null();` so partially transpiled modules are freed immediately.
4. **`include/pechka/rt/embed.hpp:40–46` (`moduleParams`):**
   - Change return type to `const std::vector<std::string>&` using two `static const std::vector<std::string>` locals so loading embedded modules never heap-allocates 12 `std::string`s per module load.
5. **`src/rt/os.cpp:259–280` (`runOnStack` 256 MiB `mmap` leak under `PECHKA_FULL_EXIT=1`):**
   - Capture the result of `::swapcontext(&s.from, &s.on)`:
     ```cpp
     const int rc = ::swapcontext(&s.from, &s.on);
     script::setThreadStack(nullptr, 0);
     ::munmap(low, stackBytes);
     return rc == 0;
     ```
   - *(Note: In normal mode `os::quickExit` terminates the process inside `s.fn`, so `swapcontext` never returns; under `PECHKA_FULL_EXIT=1` or an uncaught `std::exception`, `swapcontext` returns here and previously leaked 256 MiB of virtual memory!)*

**Verification:** Build and run `ctest --output-on-failure` plus `PECHKA_FULL_EXIT=1 build/pechka -e "1"`.

---

### - [ ] Task 1.4: Fix Eager Worker `IoLoop`, Standalone Worker Files & `SharedArrayBuffer` Leaks/Races (`natives_worker.cpp`, `natives_channel.cpp`, `runtime.hpp`)
**Why:**
1. **Eager `IoLoop` in Workers:** `Runtime::loop()` (`include/pechka/rt/runtime.hpp:84`) was designed to be lazy, **but** `workerThread()` (`src/native/natives_worker.cpp:259`) calls `rt.loop().setSpin(link->spinUs)` unconditionally before `rt.run()`, forcing **every pure-CPU Worker** to allocate a `net::IoLoop(4096, 8192)` (~414–529 KiB on epoll/kqueue/IOCP, or **17.4 MiB per Worker** on `io_uring`!).
2. **Missing standalone program in Workers:** `natives_worker.cpp:375–398` forgets to copy `rt.options().program`, breaking `/$bunfs/root/` embedded file reads inside Workers in `pechka build --compile` binaries.
3. **`SharedArrayBuffer` permanent leak & multi-reader race:** `SharedMemories` (`natives_worker.cpp:41–83`) stores a strong `std::shared_ptr<void> held` in a global `std::map<double, Entry>` during `serialize.js` *before* checking whether `BroadcastChannel` has 0 listeners or a `Worker`/`MessagePort` closes with unread messages—leaking the entire `SharedArrayBuffer` forever! Conversely, when `BroadcastChannel` has `>= 2` listeners, listener #1 calls `take(id)` which resets `held`, allowing GC to destroy the memory before listener #2 reads its queue!

**Exact Edits:**
1. **Lazy `setSpin` on `Runtime` (`include/pechka/rt/runtime.hpp`):**
   - Add `unsigned spinUs_ = 0;` private member to `Runtime`.
   - Update `Runtime::loop()`:
     ```cpp
     net::IoLoop& loop()
     {
         if (!loop_) {
             loop_ = std::make_unique<net::IoLoop>(4096, 8192);
             if (spinUs_ != 0)
                 loop_->setSpin(spinUs_);
         }
         return *loop_;
     }
     void setSpin(unsigned us) noexcept
     {
         spinUs_ = us;
         if (loop_)
             loop_->setSpin(us);
     }
     ```
   - In `src/native/natives_worker.cpp:259`, change `rt.loop().setSpin(link->spinUs);` to `rt.setSpin(link->spinUs);`, and in `wakeChild` (`natives_worker.cpp:222`), keep `link->child->rt->loop().post(...)` (which lazily creates the loop only when a message is actually posted after startup!). Also check `natives_worker.cpp:327` (`rt.loop().setSpin(...)` -> `rt.setSpin(...)`).
2. **Propagate `program` to Workers (`src/native/natives_worker.cpp:382`):**
   - Inside `w.set("start", ...)`, add:
     ```cpp
     start->options.program = rt.options().program;
     ```
3. **Fix `SharedArrayBuffer` Lifetime via Message-Owned `SharedHold` Tokens (`natives_worker.cpp`, `natives_channel.cpp`, `js/internal/serialize.js`):**
   - Add a thread-safe staging helper declared in a small internal header `src/native/shared_hold.hpp`:
     - During serialization on the current thread, `native.worker.share(sab)` pushes `sab.shareBytes()` (`std::shared_ptr<void>`) into a `thread_local std::vector<std::shared_ptr<void>> g_stagedShares;` and returns its **0-based index** (`0, 1, 2, ...`) within *this message*!
     - Define `struct WireMessage { std::string bytes; std::shared_ptr<const std::vector<std::shared_ptr<void>>> shares; };` (when `g_stagedShares` is empty, `shares` is `nullptr` — zero allocation for 99.9% of messages!).
     - Add a RAII guard / `takeStagedShares()` called immediately inside `worker.post`, `worker.send`, `channel.post`, `channel.broadcast`, and `worker.start` (for `workerData` — store `workerShares` on `Runtime::Options`!), **and** expose `native.worker.clearStaged()` called in a `try { ... } catch (e) { native.worker.clearStaged(); throw e; }` around `serialize()` in `js/internal/serialize.js` in case serialization throws mid-walk (e.g., `DataCloneError`)!
     - If `channel.broadcast` finds 0 target peers or `channel.post` finds a closed port, `WireMessage` goes out of scope immediately → **`shares` drops to refcount 0 and frees the `SharedArrayBuffer` with zero leak!**
     - If `channel.broadcast` delivers to `K` peers, all `K` queued `WireMessage`s share the same `std::shared_ptr<const std::vector<std::shared_ptr<void>>>` (`refcount == K`). While deserializing a message on any receiver thread, bind a `thread_local const std::vector<std::shared_ptr<void>>* g_currentShares` for the duration of the callback so `native.worker.shared(index)` reads `(*g_currentShares)[index]` safely for all `K` readers! When a Worker or MessagePort closes with unread `WireMessage`s in its vector, `.clear()` automatically releases every unread `SharedArrayBuffer`!
     - Delete the entire global `SharedMemories` mutex/map (`natives_worker.cpp:41–89`)!

**Verification:**
- Run `build/pechka tests/js/workers_shared.mjs` and all worker/broadcast tests (`tests/js/workers*`, `tests/js/message_channel*`).
- Add a regression test in `tests/js/workers_shared.mjs`: broadcast a 16 MiB `SharedArrayBuffer` 50 times on a `BroadcastChannel` with **no other listeners**, call `Bun.gc(true)`, and assert RSS does not grow by 800 MiB! Also test 3 `BroadcastChannel` listeners receiving the same `SharedArrayBuffer` after the sender drops its reference.

---

### - [ ] Task 1.5: Fix `Bun.serve` Reload Leak, Per-Worker OpenSSL `EVP` Leaks, Windows `aligned_alloc` Bug & Windows `SegmentHeap`
**Exact Edits:**
1. **`Bun.serve` `server.reload()` Static Route Leak (`src/native/natives_serve.cpp:150–170, 875–885`):**
   - Currently `Statics` uses `std::atomic<const StaticTable*> current{nullptr}` and `std::vector<std::unique_ptr<StaticTable>> all;` which pushes every reloaded `StaticTable` onto `all` forever because helper threads read `current` lock-free.
   - Replace `current` + `all` with C++17 atomic shared_ptr operations (`std::shared_ptr<const StaticTable> current;` accessed via `std::atomic_load_explicit(&current, std::memory_order_acquire)` in `find()` and updated via `std::atomic_store_explicit(&current, std::shared_ptr<const StaticTable>(std::move(table)), std::memory_order_release)` on `reload()`). In-flight helper threads finish their local `shared_ptr` copy and old `StaticTable`s free automatically with zero memory leak! *(Note: `find()` is only called once per HTTP request; if `std::atomic_load` shows any contention on 5-core static-route bench, keep at most the retired `StaticTable` until all 4 helper loops complete one `post()` barrier and then delete it!)*
2. **Per-Worker OpenSSL `EVP_*_fetch` Leaks (`src/native/natives_crypto.cpp:192–201, 270–282, 422`):**
   - `EVP_MD_fetch`, `EVP_CIPHER_fetch`, and `EVP_MAC_fetch` return immutable, thread-safe OpenSSL provider objects that are reference-counted (`EVP_*_free`). Currently each `thread_local` map leaks all fetched pointers whenever a `Worker` exits.
   - Wrap the `thread_local` caches in small structs with destructors:
     ```cpp
     struct MdCache {
         std::unordered_map<std::string, EVP_MD*> map;
         ~MdCache() { for (auto& [_, md] : map) if (md) EVP_MD_free(md); }
     };
     struct CipherCache {
         std::unordered_map<std::string, EVP_CIPHER*> map;
         ~CipherCache() { for (auto& [_, c] : map) if (c) EVP_CIPHER_free(c); }
     };
     struct MacHolder {
         EVP_MAC* mac = EVP_MAC_fetch(nullptr, "HMAC", nullptr);
         ~MacHolder() { if (mac) EVP_MAC_free(mac); }
     };
     ```
3. **Windows UCRT `std::aligned_alloc` Compile/Runtime Bug (`src/native/image_ops.cpp:104, 118, 156`):**
   - Windows UCRT (`clang-cl` / MSVC runtime) does **not** implement `std::aligned_alloc`, and requires `_aligned_free` (not `std::free`) for `_aligned_malloc` pointers!
   - Replace `std::aligned_alloc(kHugePage, size)` and `std::free(p)` in `image_ops.cpp` with `#if defined(_WIN32) _aligned_malloc(size, 64) / _aligned_free(p) #else std::aligned_alloc(kHugePage, size) / std::free(p) #endif` (note: on Windows 2 MiB alignment via `_aligned_malloc` wastes 2 MiB padding per buffer because Windows doesn't have transparent huge pages—use `4096` or `64` alignment on `_WIN32`!).
4. **Enable Windows `SegmentHeap` (`src/pechka.manifest:1–14`):**
   - Inside `<asmv3:windowsSettings>` in `src/pechka.manifest`, add:
     ```xml
     <heapType xmlns="http://schemas.microsoft.com/SMI/2020/WindowsSettings">SegmentHeap</heapType>
     ```
   - This switches Windows 10 (2004+) / Windows 11 from the Legacy NT Heap (which locks medium 16–512 KiB allocations under a single global `HeapLock` and retains committed segments) to the modern Windows `SegmentHeap`.

**Verification:** Run unit, JS, and serve tests (`ctest --output-on-failure`).

---

### - [ ] Task 1.6: Eliminate All 15 Double-Zeroing `ctx.newUint8Array(n)` + `std::memcpy` Sites & Fix `Bun.allocUnsafe`
**Why:** `ctx.newUint8Array(size)` zero-fills (`memset(0)`) all `size` bytes, and these 15 call sites immediately overwrite 100% of those bytes via `std::memcpy(...)`! Switching to `ctx.newUint8ArrayUncleared(size)` (or `ctx.newUint8ArrayUncleared(size, bufferProto)` where a Node `Buffer` is expected) halves memory write bandwidth on every network packet, HTTP body, WebSocket frame, pipe read, and SQLite BLOB.

**Exact Sites to Change (`ctx.newUint8Array(...)` → `ctx.newUint8ArrayUncleared(...)`):**
> **Safety Rule:** ONLY change sites where **every single byte `[0 .. size)`** is unconditionally written before returning to JS (or before any call that could throw into JS). Verify `if (size > 0) std::memcpy(...)` follows immediately!

1. `src/native/natives_serve.cpp:386` (`Serve::drain`, `a.body`)
2. `src/native/natives_serve.cpp:530` (`onRequest` main-thread `req.body`)
3. `src/native/natives_serve.cpp:608` (WebSocket control frame `ping`/`pong` payload)
4. `src/native/natives_serve.cpp:623` (WebSocket binary `message` payload)
5. `src/native/natives_net.cpp:557` (TCP `readMore` incoming chunk — if `!s.bufferProto.isNullish()`, pass `s.bufferProto` as the 2nd arg to `newUint8ArrayUncleared`!)
6. `src/native/natives_client.cpp:176` (`bytesValue` for `fetch` response chunks)
7. `src/native/natives_client.cpp:738` (WebSocket client binary message)
8. `src/native/natives_client.cpp:746` (WebSocket client `ping`/`pong` payload)
9. `src/native/natives_io.cpp:254` (`deliverThreadReads`)
10. `src/native/natives_io.cpp:297` (`onRead` pipe/tty read)
11. `src/native/natives_io.cpp:614` (`readSome` sync fd read — **CAREFUL:** resize/slice or only allocate `got` bytes *after* read, OR keep stack buffer for `<= 64 KiB` and copy `got` bytes into `newUint8ArrayUncleared(got)` so unread tail bytes are never exposed!)
12. `src/native/natives_io.cpp:957` (`spawnSync` `bytes(r.out)` / `bytes(r.err)`)
13. `src/native/natives_proto.cpp:97` (`bytesValue`)
14. `src/native/natives_udp.cpp:74` (UDP `onDatagram` packet)
15. `src/native/natives_sqlite.cpp:330` (`toJs` `sql::Type::Blob`)
16. `src/native/natives_worker.cpp:96` (`bytesOf`) and `src/native/natives_channel.cpp:117` (`messageBytes` large fallback)
17. `src/native/natives_core.cpp:382` (`standaloneFile(index)`)
18. **`Bun.allocUnsafe(n)` (`js/bun/extras.js:145` & `src/native/natives_core.cpp`):**
    - Expose `def(ctx, native, "allocUnsafe", [&ctx](CallInfo& ci) -> Value { const double n = ci.arg(0).toDouble(); if (!(n >= 0) || n > double(std::size_t(1) << 35)) ci.fail(script::ErrorCode::RangeError, "Invalid array buffer length"); return ctx.newUint8ArrayUncleared(std::size_t(n)); }, 1);` in `natives_core.cpp`.
    - In `js/bun/extras.js:145`, change `allocUnsafe: (n) => new Uint8Array(n)` to `allocUnsafe: (n) => native.allocUnsafe(n)`.

**Phase 1 Exit Gate:** Run full Release `ctest` AND the ASan/UBSan build (`§0.3`). All tests must pass with zero sanitizer errors.

---

## Phase 2: Database, Protocol & Package Manager Peak-RSS Cuts

> **Goal:** Eliminate the exact memory regressions called out in `README.md`:
> - `Bun.redis` 100k pipelined commands: **68 MB → <48 MB** (beating Bun 1.5.0's 52 MB)
> - `Bun.sql` 20k parallel Postgres queries: **74–81 MB → ~45–52 MB**
> - `bun:sqlite` `Statement.iterate()`: **O(N) full-table RAM → O(1) streaming cursor**
> - `pechka install`: **62 MB → ~35–40 MB** (empty cache) and **32 MB → ~18 MB** (from cache, no lockfile)

### - [ ] Task 2.1: Cut `Bun.redis` 100k Pipeline Memory by ~20 MB & Unify RESP3 in C++ (`natives_proto.cpp`, `natives_net.cpp`, `js/bun/redis.js`)

#### Root Causes You Are Fixing:
1. `respSettleFrom` (`src/native/natives_proto.cpp:299–336`) resolves promises on the C++ socket path (`natives_net.cpp:546`) and updates `queue[0] = head`, **without ever clearing `queue[1 .. head-1]` or truncating `queue` when `head == queued`**! All 100,000 settled `Promise`s and values stay strongly rooted in `this._queue` across turns.
2. `js/bun/redis.js:507` defines all 170 command methods via `{ [method](...args) { ... } }`, allocating **100,000 single-element rest arrays** (~7 MB/turn, ~28 MB across 4 turns) on `r.get('k')`.
3. `this._out` buffers all 300,000 elements in JS (~4.2 MB), then `respEncodeList` allocates a 2.4 MB `std::vector<Value>` + 3.6 MB `std::string` all at once instead of flushing every 2,048 commands (~64 KiB).

#### Step-by-Step Implementation:
1. **Fix `respSettleFrom` in `src/native/natives_proto.cpp:299–336`:**
   - As each entry at `head` is settled (`ctx.resolvePromise(waiting, v);`), immediately clear its slot so the `Promise` and its resolved string/array become collectable right away:
     ```cpp
     ctx.resolvePromise(waiting, v);
     queue.set(head, Value::undefined());
     ++head;
     ```
   - At the end of `respSettleFrom`:
     ```cpp
     if (head != first) {
         if (head == queued) {
             // All queued commands are settled: reset the array length to 1 in-place!
             queue.set("length", Value(1));
             queue.set(0U, Value(1));
         } else {
             queue.set(0U, Value(double(head)));
         }
     }
     ```
2. **Cap `thread_local` scratch buffers & chunk `respEncodeList` (`src/native/natives_proto.cpp:128–158`):**
   - Instead of `many.resize(n)` for `n = 300,000`, walk `list` in chunks of **256 elements** on the stack (`Value chunk[256]` via `list.elements(chunk, 256, offset)` using the 3-argument `Value::elements(out, max, from)` overload in `deps/libscript/include/script/value.hpp:364`!) — **zero `std::vector<Value>` heap allocation regardless of batch size!**
   - At the end of `respEncodeList`, if `scratch.capacity() > 65536`, call `scratch = std::string();`, and if `body.capacity() > 65536`, call `body = std::string();`.
3. **Eliminate `...args` rest-array allocations for common 0/1/2/3-arg Redis commands (`js/bun/redis.js:320–360, 504–516`):**
   - Add fast-path methods `_send0(name, map, buffer, caller)`, `_send1(name, a0, map, buffer, caller)`, `_send2(name, a0, a1, map, buffer, caller)` on `RedisClient.prototype` that push `(name, 0)`, `(name, 1, a0)`, `(name, 2, a0, a1)` directly onto `this._out` **without allocating any `args` array**!
   - In the `for (const method of kCommands)` loop (`redis.js:504`), define the prototype method without `...args` for `arguments.length <= 3`:
     ```js
     const alwaysBuf = method === 'dump';
     Object.defineProperty(RedisClient.prototype, method, {
         value: { [method](a0, a1, a2) {
             const n = arguments.length;
             if (n === 1) {
                 if (wantsBuffer(a0)) return this._send0(name, map, true, method);
                 return this._send1(name, a0, map, alwaysBuf, method);
             }
             if (n === 2) {
                 if (wantsBuffer(a1)) return this._send1(name, a0, map, true, method);
                 return this._send2(name, a0, a1, map, alwaysBuf, method);
             }
             if (n === 0) return this._send0(name, map, alwaysBuf, method);
             const args = new Array(n);
             for (let i = 0; i < n; i++) args[i] = arguments[i];
             const buffer = wantsBuffer(args[n - 1]);
             if (buffer) args.pop();
             return this._send(name, args, map, buffer || alwaysBuf, method);
         } }[method],
         writable: true,
         configurable: true,
     });
     ```
   - Also update `getBuffer(key)` (`redis.js:488`) to call `this._send1('GET', key, null, true, 'getBuffer')` instead of allocating `[key]`.
4. **Incremental Flush During Large Synchronous Pipeline Bursts (`js/bun/redis.js:338–355`):**
   - In `_send` / `_send0` / `_send1` / `_send2`: when `this._state === 2 && this._plain && this._out.length >= 6144` (~2,048 commands), call `this._flush()` synchronously! And in `nnet.respWrite` (`src/native/natives_net.cpp:790–799`), attempt `s.conn->tryWrite(...)` immediately when `!s.writing && s.writes.empty()` (just like `writeParts` at line 779) so 64 KiB pipeline chunks stream straight into the kernel socket send buffer during the 100k loop instead of piling up in userspace RAM!
5. **Complete `RespReader` in C++ (`natives_proto.cpp:169–297`) & Delete Duplicate JS RESP3 Parser (`js/bun/redis.js:27–109`):**
   - Add support in `RespReader::read` for:
     - `%` (RESP3 Map): create a null-prototype object (`Value obj = ctx.object(); obj.setPrototype(Value::null());`), read `len` key/value pairs, `obj.defineProperty(key.toString(), val, script::PropertyFlags::Default)`.
     - `(` (RESP3 BigNumber): parse via `ctx.global().get("BigInt").call({ctx.str(view(p + 1, end))})`.
     - `|` (RESP3 Attribute): read and discard `len` attribute key/value pairs, then read and return the following reply value.
     - `+` with non-ASCII bytes: decode UTF-8 via `utf8String(ctx, view(p + 1, end))`.
     - `buffer == true` option on `waiting` (`{ promise, map, buffer }`): return `Buffer` (`ctx.newUint8ArrayUncleared(len, bufferProto)`) for `$` / `=` / `+`.
   - Keep `-` / `!` (errors) and `>` (pub/sub pushes) either handled via a small C++ callback or minimal 15-line error/push helper, allowing deletion of the duplicate 85-line JS value parser (`read()` in `redis.js:27–109`)!

**Verification:**
- Run `tests/services/run.sh build/pechka` (verifies `redis.mjs` and `redis_states.mjs` byte-for-byte against Bun's expected `.out`!).
- Run `build/pechka bench/clients/redis_pipeline.mjs` against Redis 7 container and verify peak RSS drops from ~68 MB to **< 48 MB**.

---

### - [ ] Task 2.2: Cut `Bun.sql` (Postgres) 20k Parallel Query Memory by ~25 MB (`natives_proto.cpp`, `natives_net.cpp`, `js/bun/sql.js`)

#### Root Causes You Are Fixing:
1. `Connection.flush()` (`js/bun/sql.js:780–789`) calls `proto.pgEncode(list)` which allocates a multi-MB C++ `std::string`, copies it into a zeroed JS `Uint8Array`, wraps it in a `Buffer`, and calls `this.sock._writeDirect(data)` → `nnet.write`, which copies it *right back* into another C++ `std::string`!
2. Incoming socket reads allocate a fresh JS `Uint8Array` + `Buffer` on every TCP read and call `Buffer.concat([this.rest, chunk])` across message boundaries.
3. Each query allocates 5+ JS objects (`...values` array, `Query` promise, separate `[kS]` state object, `rows` array with `setPrototype` + 4 named property transitions, and row objects), and `this.pending = []` / `this.queue = []` discard grown arrays every turn.

#### Step-by-Step Implementation:
1. **Add `nnet.pgWrite(socketId, pendingList, done)` in `src/native/natives_net.cpp` & `src/native/natives_proto.cpp`:**
   - Extract `void pgEncodeTo(std::string& out, const Value& list)` in `natives_proto.cpp` (walking `list` in stack chunks of 250 elements = 50 queries at a time via `list.elements(chunk, 250, offset)` instead of `std::vector<Value> items(n)`!).
   - In `natives_net.cpp`, add `pgWrite` right next to `respWrite`:
     - If `!s.tls && s.conn && !s.writing && s.writes.empty()`, encode into `st->out` (shrinking `st->out` after if `capacity > 65536`), call `sent = s.conn->tryWrite(...)`, and only enqueue a `Write` struct if `sent < st->out.size()`!
     - In `js/bun/sql.js:780` (`Connection.flush()`), on plain sockets call `nnet.pgWrite(this.sock._id, list, this.sock._directDone)` and reset **`list.length = 0`** (do **not** assign `this.pending = []`!). Also flush incrementally in `Connection.run()` whenever `this.pending.length >= 2500` (500 queries)!
2. **Add In-Place Socket Read Buffer Parsing for Postgres (`nnet.pgRead`):**
   - Mirror `respQueue` in `natives_net.cpp`: attach a small `std::string pgRest` to `Sock` when `pgRead` is enabled.
   - When `IoResult r` arrives from `IoLoop::receiveBuffer`: if `pgRest.empty()`, call `pgSettleFrom(ctx, r.data, r.bytes, ...)` **directly on `r.data` with ZERO copies and ZERO JS `Uint8Array` allocations**! Save only the trailing incomplete frame (`< 1%` of bytes) into `pgRest`.
3. **Clear Settled Queue Slots Immediately & Inline Query State (`js/bun/sql.js` & `natives_proto.cpp`):**
   - In `pgParse` / `pgSettleFrom` (`natives_proto.cpp:628–655`), as each 4-slot entry `[query, st, rows, mode]` at `head` settles, immediately set `queue[head .. head+3]` to `undefined`, and when `head == queueLen`, reset `queue.length = 0` and `head = 0`!
   - In `js/bun/sql.js:898–910`, move the 6 properties of `[kS]` (`_target`, `_strings`, `_values`, `_text`, `_params`, `_flags`) directly onto `Query` instance fields, eliminating 20,000 extra state object allocations per burst!
4. **Decode `bytea`, `int8` (`BigInt`), and Date/Timestamp OIDs Directly in C++ `pgValue` (`src/native/natives_proto.cpp:497–555`):**
   - Currently `bytea` (`oid == 17`) wire bytes `\xdeadbeef...` are turned into a JS UTF-8 string in C++, and then JS `decodeRows` mutates every row in a second pass to hex-decode it into a `Buffer`!
   - Decode `oid == 17` (`\x` hex → `ctx.newUint8ArrayUncleared(bytes, bufferProto)`), `oid == -20` (`int8` when `bigint: true` → `std::from_chars` into `int64_t` → `ctx.bigInt64(v)`!), eliminates `st.jsCols` 2-pass row mutation for the most common binary and `BigInt` queries!

**Verification:**
- Run `tests/services/run.sh build/pechka` (`postgres.mjs` output must match `tests/services/postgres.out` 100%).
- Run `build/pechka bench/clients/sql_parallel.mjs` and verify peak RSS drops from 74–81 MB to **~45–52 MB**.

---

### - [ ] Task 2.3: Make `bun:sqlite` `Statement.iterate()` True O(1)-Memory Streaming & Fix `stmtById` + Zero-Copy Bindings (`natives_sqlite.cpp`, `js/bun/sqlite.js`)

**Exact Edits:**
1. **Recycle Finalized Statement IDs in `State::stmtById` (`src/native/natives_sqlite.cpp:117–125, 525–545, 725–735`):**
   - Add `std::vector<std::uint32_t> freeStmtIds;` to `State`.
   - In `prepare`: pop an ID from `freeStmtIds` if non-empty; otherwise allocate `std::uint32_t(st->stmtById.size())` (starting at index 1 so 0 remains "finalized").
   - In `finalize`: set `st->stmtById[id] = nullptr;`, erase from `stmts` (or drop `std::map stmts` completely and store `std::vector<std::shared_ptr<Stmt>> stmtsById`!), and push `id` onto `freeStmtIds`.
2. **Zero-Copy Synchronous BLOB & Text Parameter Binding (`src/native/natives_sqlite.cpp:259–266, 380–444`):**
   - In `bindArg(sql::Statement& st, int index, const Value& v)`:
     - For `Uint8Array` / `ArrayBuffer` (`v.isTypedArray() || v.isArrayBuffer() || v.isDataView()`): bind via **`st.parameter(index) = sql::Value::blobRef(b.data, b.size);`** (check `deps/libsql/include/sql/value.hpp` — if `blobRef` exists, borrow `b.data` for the duration of the synchronous step without copying; otherwise resize `st.parameter(index)`'s internal buffer in place).
     - For strings > 128 bytes or non-ASCII: instead of `v.toString()` → `sql::Value(std::string)` (two heap allocations), format `v.putUtf8(...)` into a reusable `std::string paramScratch` on `State` and pass to `st.parameter(index)`.
   - Unify `bindParams()` (lines 422–444, used for array `[a, b]` and named `{$a: 1}` bindings) to call `bindArg()` instead of `toSql()`! For named parameters, iterate `st.parameterCount()` and read `params.get(st.parameterName(i))` instead of calling `params.keys()` (which allocates a `std::vector<std::string>` of all JS object keys on every query!).
3. **True Streaming `Statement.prototype.iterate()` (`src/native/natives_sqlite.cpp` & `js/bun/sqlite.js:150–167`):**
   - Check `deps/libsql/include/sql/statement.hpp` for cursor/stepping API (or `Statement::each` early-stop / cursor iterator).
   - If `libsql` executes via `Statement::each(callback)` synchronously, check if `libsql` provides a pull cursor (`Cursor` / `QueryResult`); if `Statement::each` is push-only, check `deps/libsql/include/sql/session.hpp` / `statement.hpp` first!
   - *(Important check for intern/agent: Read `deps/libsql/include/sql/statement.hpp` before coding `iterate()`. If `libsql` has a pull cursor, yield batches of 64 rows per native `cursorNext` call, closing the cursor in `iterate()`'s `finally` block so `for (const row of stmt.iterate()) { break; }` stops after 64 rows instead of materializing 1,000,000 rows via `this.all()`!)*

**Verification:** Run `build/pechka tests/js/sqlite*.mjs` and `build/pechka tests/soak/soak_sqlite.mjs`.

---

### - [ ] Task 2.4: Cut `pechka install` Peak RSS by ~20–25 MB & Unblock `ClientThread` (`natives_core.cpp`, `natives_client.cpp`, `packages.cpp`, `natives_zip.cpp`, `js/internal/install.js`)

**Exact Edits:**
1. **Read-Only `mmap` for Cached `.manifests/*.txt` + Explicit `manifestClose()` (`src/native/natives_core.cpp:835–855`, `include/pechka/native/packages.hpp`, `js/internal/install.js:1152`):**
   - Update `struct SlimManifest` in `include/pechka/native/packages.hpp` so it can hold *either* an owned `std::string owned` (for newly fetched manifests) *or* a read-only memory mapping (`void* map = nullptr; std::size_t mapSize = 0;`, using `standalone.cpp`'s `mmap`/`MapViewOfFile` or `sys::File`), exposing `std::string_view view() const noexcept`.
   - Add `void close()` on `SlimManifest` (`munmap` / `UnmapViewOfFile` + `std::string().swap(owned)`).
   - Expose `native.manifestClose(handle)` in `natives_core.cpp`.
   - In `js/internal/install.js` right before `registry.packuments.clear()` (around line 1152), iterate `for (const m of registry.packuments.values()) if (m && m._handle) native.manifestClose(m._handle);` so all ~200 packument buffers release **immediately** after dependency resolution instead of lingering in uncollected tiny JS GC wrappers!
2. **Free `Download::body` Immediately After Worker Decompression/Extraction (`src/native/natives_client.cpp:438–481`):**
   - In `Download::work()`:
     - Right after `body.swap(plain);` (line 444), add `std::string().swap(plain);` (frees the compressed response buffer immediately instead of holding both `body` and `plain` during `extractTarball` or `slimManifest`!).
     - At the end of the `if (!dir.empty())` branch (line 449), add `std::string().swap(body);` before `return;`!
     - Right after `manifest = slimManifest(body, more);` (line 471), add `std::string().swap(body);` before writing the `.tmp` file and queuing `d` into `Mailbox`!
3. **Stop Stalling `ClientThread` on `< 1 MiB` Compressed Packuments (`src/native/natives_client.cpp:635–641`):**
   - Replace:
     ```cpp
     // BEFORE (runs gunzip + multi-MB JSON parse + disk fwrite synchronously on the single HTTP network thread!):
     const bool quick = d->dir.empty() && d->body.size() < (std::size_t(1) << 20);
     if (quick || !pool->tryEnqueueBoxed(last))
         last();

     // AFTER (only tiny < 16 KiB uncompressed responses run inline; everything else dispatches to the worker pool):
     const bool quick = d->dir.empty() && d->coding.empty() && d->body.size() < 16384;
     if (quick || !pool->tryEnqueueBoxed(last))
         last();
     ```
4. **Eliminate Double-Buffering in `slimManifest` (`src/native/packages.cpp:122–190`):**
   - Pre-reserve `lines.reserve(json.size() / 8 + 256);` so `lines` doesn't repeatedly reallocate on 10 MB packuments, or write a placeholder header space and append lines directly into `made->text`.
5. **Native C++ `manifestResolve(handle, range)` & Skip Redundant File Reads (`natives_core.cpp`, `natives_zip.cpp:1342`, `install.js`):**
   - Skip opening `<cache>/<pkg>/package.json` inside `linkLater` (`src/native/natives_zip.cpp:1342`) when the caller passes a `knownInstallScript` flag (`0 = known false`, `1 = known true`, `-1 = unknown, check package.json`).

**Verification:** Run `tests/js/install*.mjs`, `tests/js/pm_*.mjs`, `tests/js/package_*.mjs` via `tests/run_js_tests.sh`.

---

## Phase 3: True Zero-Copy Data Paths Across File I/O, Compression, Sockets, HTTP, Streams & IPC

> **Goal:** Eliminate intermediate `std::string` / `Uint8Array` / `ArrayBuffer` copies across every hot I/O boundary.

### - [ ] Task 3.1: Implement Real OS-Backed Zero-Copy `Bun.mmap` (`src/native/natives_fs.cpp`, `js/bun/extras.js`)
**Why:** `js/bun/extras.js:98` currently implements `Bun.mmap` as:
```js
const mmap = (path) => new Uint8Array(require('node/fs').readFileSync(path));
```
That reads the entire file into heap RAM and copies every byte a *second* time (`2×` file size in dirty anonymous RAM!).

**Exact Implementation:**
1. In `src/native/natives_fs.cpp`, add `native.fs.mmap(path, shared, sync)`:
   - Open `path` (`O_RDONLY | O_CLOEXEC` on POSIX; `CreateFileW` on Windows; if `shared` / writable option is supported per Bun's `{ shared?: boolean, sync?: boolean }`, check Bun's flags: default is read-only `PROT_READ`, `MAP_PRIVATE` or `MAP_SHARED` when `options?.shared` is true, plus `MAP_SYNC` on Linux if `options?.sync` is true).
   - `fstat` the size: if `size == 0`, close `fd` and return `ctx.newUint8Array(0)`.
   - Call `::mmap(nullptr, size, PROT_READ, shared ? MAP_SHARED : MAP_PRIVATE, fd, 0)` (on Windows: `CreateFileMappingW` + `MapViewOfFile`), then immediately close `fd` (the mapping stays alive!).
   - Allocate a small `struct MappedFile { void* ptr; std::size_t size; };` and wrap it zero-copy via:
     ```cpp
     Value ab = ctx.newArrayBuffer(ptr, size, [](void*, void* owner) {
         auto* m = static_cast<MappedFile*>(owner);
     #if defined(_WIN32)
         ::UnmapViewOfFile(m->ptr);
     #else
         ::munmap(m->ptr, m->size);
     #endif
         delete m;
     }, new MappedFile{ptr, size});
     return ctx.newUint8Array(ab, 0, size);
     ```
2. Update `mmap(path, options)` in `js/bun/extras.js:98` to validate `path` (string / `URL` / `Buffer`) and call `native.fs.mmap(...)`.

**Verification:** Write a test in `tests/js/` that `Bun.mmap`s a 16 MiB temp file, verifies byte contents and length, and checks that anonymous heap (`memoryUsage().mallocUsed`) does not increase by 32 MiB.

---

### - [ ] Task 3.2: Eliminate `fs.readFile` `>= 2 MiB` Double-Open & Userspace Zero-Fill Page-Fault Tax (`src/native/natives_fs.cpp`)
**Why:**
1. On POSIX, `natives_fs.cpp:530–564` opens the file, reads 16 KiB onto the stack (`few[16384]`), `fstat`s it, and if `size >= 2 MiB`, **closes `fd`, discards the 16 KiB already read**, and calls `sys::fs::readFile(path, out)`, which opens and `fstat`s the file a *second* time and calls `std::string::resize(size)`—**zero-filling every single megabyte in userspace** (faulting and dirtying all pages) right before the kernel `::read()` overwrites them!
2. On pipe/procfs reads where `room *= 2` (`natives_fs.cpp:555`), `toValue` (`natives_fs.cpp:364`) adopts `std::string` into `newArrayBuffer` even when `capacity == 2 * size`, wasting up to `2×` RAM.

**Exact Edits in `src/native/natives_fs.cpp`:**
1. Define an uninitialized byte buffer struct `RawBytes` (using `std::malloc`/`std::realloc`/`std::free`, or `mem::Buffer` once Phase 4 links `core::mem`; advise `MADV_HUGEPAGE` on Linux when `size >= 2 MiB`) that **never calls `memset(0)` before `::read()`**!
2. In `readFile(const std::string& path, RawBytes& out)`:
   - Keep the already-opened `fd` and `memcpy` the `16 KiB` `few` prefix into the newly allocated `size`-byte buffer, then `::read(fd, buf + have, size - have)` from offset 16,384 onward—**one `open`, one `fstat`, zero discarded reads, zero userspace `memset(0)`!**
   - For pipe/growing files (`size == 0` from `fstat`), if `capacity - have > have / 4`, call `std::realloc(buf, have)` before adopting into `ctx.newArrayBuffer(buf, have, [](void* p, void*) { std::free(p); }, nullptr)`!
3. For synchronous binary `fs.readFileSync(path)` (when encoding is null/buffer and `size < 64 KiB`), read directly into `ctx.newUint8ArrayUncleared(size, bufferProto).bytes().data` when `size` is known—zero C++ buffer allocation and zero `memcpy`!

**Verification:** Run `tests/js/node_fs*.mjs`, `tests/js/bun_file*.mjs`, and `bench/vs_bun/file_io.mjs` (verify peak RSS and latency improve or stay level, and `soak_large_buffers.mjs` stays flat at ~18 MB).

---

### - [ ] Task 3.3: Fix Broken Zero-Copy Buffer Adoption in Compression (`natives_zip.cpp`), `spawnSync` (`natives_io.cpp`) & `HTMLRewriter` (`natives_html.cpp`)
**Why:** In `src/native/natives_zip.cpp:108–123`:
```cpp
if (s.size() >= kAdoptBytes && s.capacity() - s.size() <= s.size() / 8)
```
Because encoders/decoders grow `std::string` geometrically by `1.5×` or `2×`, spare capacity exceeds `12.5%` (`size / 8`) **~75% of the time**, causing 10–50 MiB compressed/decompressed outputs to fail adoption and allocate a *second* multi-MiB buffer + `std::memcpy` (`2×` peak memory)! Furthermore, when it *does* adopt, it ignores the `prototype` (`Buffer.prototype`) parameter.

**Exact Edits:**
1. In `src/native/natives_zip.cpp:108–123` (`bytes(ctx, s, prototype)`):
   - When `s.size() >= kAdoptBytes`:
     - If `s.capacity() - s.size() > s.size() / 4`, call `s.shrink_to_fit();` (or once `mem::Buffer` is used in Phase 4, call zero-copy `buf.tryResize(size)` via `mremap`/`mach_vm_remap`!).
     - Always adopt `s` into `ctx.newArrayBuffer(...)` for `s.size() >= kAdoptBytes`!
     - Create the view `Value u8 = ctx.newUint8Array(buffer, 0, size);` and if `prototype.isObject()`, call `u8.setPrototype(prototype);` so `node:zlib` gets a real `Buffer` without a second wrapper object!
2. Apply the exact same `>= 64 KiB` zero-copy adoption helper to:
   - `src/native/natives_io.cpp:955–962` (`spawnSync` `r.out` and `r.err` — fixes 2× peak RAM on `Bun.spawnSync` / `child_process.spawnSync` with multi-MiB stdout!)
   - `src/native/natives_html.cpp:395–409` (`HTMLRewriter` `take()` when output `>= 64 KiB`, AND for outputs `< 64 KiB`, call **`out.clear()` instead of `out = {};`** so `HTMLRewriter` reuses its output buffer capacity across streaming chunks instead of freeing and reallocating on every chunk!).

**Verification:** Run `tests/js/zlib*.mjs`, `tests/js/zstd*.mjs`, `tests/js/brotli*.mjs`, `tests/js/html_rewriter*.mjs`, `tests/js/spawn*.mjs`, and `tests/soak/soak_large_buffers.mjs`.

---

### - [ ] Task 3.4: Fast-Path Synchronous Non-Blocking `tryWrite` on Sockets & Pipes (`natives_net.cpp`, `natives_io.cpp`)
**Why:**
1. On Linux and macOS, `nnet.write` (`src/native/natives_net.cpp:743–760`) unconditionally heap-allocates a `std::string` (`w.bytes`), copies the entire JS `Uint8Array` or string into it, pushes `w` onto `std::deque<Write>`, and registers an async write—even when the TCP socket is completely idle and kernel send buffer can accept all bytes synchronously in one `send()`!
2. `writeParts` (`natives_net.cpp:766–776`) copies `head` + binary `Uint8Array body` + `tail` into `st->out` even when `tail` is empty, instead of calling 2-iovec `s.conn->tryWrite(head, headLen, body.data, body.size)` (`sendmsg` with 2 `iovec`s, zero userspace copy of `body`!).
3. `io.write` (`src/native/natives_io.cpp:814–826`, used by `process.stdout.write` and child pipes) unconditionally copies data into `Pending::data` (`std::string`) and pushes onto `std::deque<Pending>` before attempting `::write(fd, ...)`.

**Exact Edits:**
1. **`src/native/natives_net.cpp:743–788`:**
   - In `nnet.write`: when `s.conn && !s.tls && !s.writing && s.writes.empty()` and `data` is a `Uint8Array`/`ArrayBuffer` (or ASCII/Latin-1 string via `data.latin1()` when ASCII):
     - Call `const std::size_t sent = s.conn->tryWrite(b.data, b.size, nullptr, 0);` **directly on the JS buffer pointer**!
     - If `sent == b.size`: invoke/schedule completion (if `!w.quiet && w.done.isFunction()`, check how `st->write` notifies synchronous completion so callback ordering matches Node!) and return **with 0 C++ heap allocations and 0 `memcpy`s**!
     - If `sent < b.size`: allocate `w.bytes.assign(b.data + sent, b.size - sent)` for the unsent remainder only!
   - In `writeParts`: when `tail` is empty and `!body.isNullish() && !body.isString()`, write `head` alone into `st->out` and call 2-iovec `s.conn->tryWrite(out.data(), out.size(), b.data, b.size)`—avoiding copying `b` into `st->out`!
   - At the end of `writeParts`, if `st->out.capacity() > 65536`, call `st->out = std::string();` so one large HTTP response never pins megabytes in `NetState::out` forever.
2. **`src/native/natives_io.cpp:814–826` (`io.write` on POSIX non-blocking pipes/stdout):**
   - When `pipe.pending.empty()` and `ci.arg(1)` is a `Uint8Array` (or ASCII string), attempt `::write(fd, ptr, len)` immediately; only allocate `Pending::data` for any unsent bytes on short write / `EAGAIN`!

**Verification:** Run `tests/js/node_net*.mjs`, `tests/js/node_http*.mjs`, `tests/js/child_process*.mjs`, and `tests/run_serve_test.sh`.

---

### - [ ] Task 3.5: Zero-Copy HTTP (`Bun.serve` & `node:http`), WebSockets, `HTMLRewriter` Input & Stream `RingQueue`
**Exact Edits:**
1. **`src/native/natives_serve.cpp:421–432` (`setBody`):**
   - Do **not** overwrite `response.body = wellFormedUtf8(body)` with a fresh move-assigned `std::string` (which frees `Session::response_.body`'s retained capacity on every response > 15–22 bytes!).
   - Write an overload `void wellFormedUtf8Into(const Value& text, std::string& out)` in `src/rt/runtime.cpp` that calls `out.clear()`, resizes `out` in-place (reusing existing capacity!), writes via `text.putAscii` / `text.putUtf8`, and runs `wellFormUtf8InPlace`.
2. **`js/web/fetch_types.js:765–782, 823–827` (`req.url` without splitting all headers):**
   - Add a fast helper `rawHostHeader(req)` that locates `\nhost:` or `^host:` (case-insensitive) in `req._rawHeaders` using `indexOf` + `slice` **without calling `rawHeaderList(this)` (`raw.split('\n')`)** when `req._headerList === null`! Handlers that only read `req.url` (like `new URL(req.url).pathname`) will no longer allocate an array of `2 * N` header strings on every request.
3. **`node:http` Busy-Socket Double-Parse & Async POST `40 MB` Spike (`src/native/natives_net.cpp:553`, `js/internal/http_server.js:63–76, 160–169`, `js/node/http.js:495–503`):**
   - Add a boolean `sock->headReady = true` flag toggled by JS (`nnet.httpNext(sockId, ready)`) so `natives_net.cpp:553` does **not** run `HttpParser::parse` and allocate discarded JS header strings while a socket is mid-body or mid-response!
   - In `js/internal/http_server.js:160–166`: when `complete` is true (all body bytes arrived with the head in `_early`), mark `req._ended = true` / call `endBody()` *before* `handling` ends so `for await (const chunk of req)` reads `_early` synchronously without suspending across extra microtasks.
4. **Zero-Copy Binary WebSockets (`js/web/websocket.js:195–198`, `js/bun/serve.js:559`, `js/web/fetch_types.js:29, 57`):**
   - In `websocket.js:196` and `serve.js:559`, when `binaryType === 'arraybuffer'` and `data.byteOffset === 0 && data.byteLength === data.buffer.byteLength`, pass `data.buffer` **directly** instead of `data.buffer.slice(...)` (C++ created a brand-new unshared `Uint8Array` solely for this event!).
   - In `js/web/fetch_types.js`, add an internal factory `Blob._fromOwnedBytes(u8)` used by `websocket.js` (`binaryType === 'blob'`) so `new Blob` wraps `u8` directly without cloning it via `new Uint8Array(part)`.
5. **Zero-Copy `HTMLRewriter` Streaming `Uint8Array` Chunks (`src/native/natives_html.cpp:286–295`):**
   - Change `const bool lives = v.isString() && in.kept.empty();` to:
     ```cpp
     const bool lives = (v.isString() || v.isTypedArray() || v.isArrayBuffer()) && in.kept.empty();
     ```
     Because `d.input = v;` (line 291) pins the JS `Uint8Array` / `ArrayBuffer` alive across synchronous JS element handlers until `feed()` returns (and `Rewriter::feed` copies any unconsumed trailing tag bytes into `kept_` before returning!), streaming `Response` chunks are tokenized **in-place with zero `kept_` copy**!
6. **Shared O(1) `RingQueue` for Node & Web Streams (`js/internal/ring_queue.js`, `js/node/stream.js`, `js/web/streams.js`):**
   - Create `js/internal/ring_queue.js` (~45 lines): a power-of-two circular array (`#buf`, `#head`, `#tail`, `#mask`) with `push(v)`, `shift()` (which sets `#buf[head] = undefined` immediately so GC never retains consumed chunks!), `peek()`, `unshift(v)`, `clear()`, and `get length()`.
   - Replace `state.buffer` (`shift()` in `fromList` at `js/node/stream.js:440–468`) and the `.shift()` queues in `js/web/streams.js` (`_queue`, `_readRequests`, `_writeRequests`, `_pendingPullIntos`) with `RingQueue`.
   - In `js/web/streams.js:140` (`directSource.write`), replace `new TextEncoder().encode(chunk)` (which instantiated a brand-new `TextEncoder` object on every write!) with `native.text.encodeUtf8(chunk)`.

**Verification:** Run all stream, fetch, websocket, HTMLRewriter, and serve tests (`ctest --output-on-failure`), plus `bench/vs_bun/websocket.mjs` and `bench/vs_bun/fetch_loop.mjs`.

---

### - [ ] Task 3.6: Zero-Copy `ArrayBuffer` Transfers & Ref-Counted `BroadcastChannel` Payloads (`js/internal/serialize.js`, `natives_worker.cpp`, `natives_channel.cpp`)
**Why:** Sending a 32 MiB `Uint8Array` or `ArrayBuffer` via `worker.postMessage(buf, [buf.buffer])` currently performs **4 full copies** (128 MiB of memory traffic) because `ArrayBuffer` transfer lists aren't wired to `Value::takeBytes(...)`, and `BroadcastChannel` copies the serialized `std::string` once per recipient.

**Exact Implementation:**
1. **`Value::takeBytes` Transfer Support:**
   - Look at `deps/libscript/include/script/value.hpp:211`:
     ```cpp
     void takeBytes(void** data, std::size_t* size, void (**release)(void* data, void* owner), void** owner) const;
     ```
     `libscript` **already implements zero-copy `ArrayBuffer` detaching (> 8 KiB) with thread-safe cross-Context ownership transfer!**
   - Add `struct TransferredBytes { void* data; std::size_t size; void (*release)(void*, void*); void* owner; ~TransferredBytes() { if (release) release(data, owner); } };` to `src/native/shared_hold.hpp` (`WireMessage::transfers`).
   - Expose `native.worker.transfer(arrayBuffer)` (calls `ab.takeBytes(...)`, stages `TransferredBytes` on the thread-local outgoing message envelope, and returns the transfer slot index; if the `WireMessage` is never read because a Worker/Port closed, `~TransferredBytes()` calls `release(data, owner)` automatically with zero leak!).
   - Expose `native.worker.takeTransfer(index)` on the receiving thread (takes ownership out of `WireMessage::transfers[index]`, sets `release = nullptr` on the struct, and wraps `(data, size, release, owner)` via `ctx.newArrayBuffer(data, size, release, owner)` — **0 copies!** Note: `BroadcastChannel` does not support transfer lists per WHATWG spec, so transfers are single-recipient `Worker` / `MessagePort` only).
   - Wire `transfer` list `ArrayBuffer` objects in `js/internal/serialize.js` to a new tag `T.transferredBuffer` when the `ArrayBuffer` is in the `transfer` set!
2. **Adopt Large (`>= 64 KiB`) Non-Transferred Messages & Ref-Count `BroadcastChannel` Bytes:**
   - Store `std::shared_ptr<const std::string> sharedBytes` in `WireMessage` for `BroadcastChannel::broadcast` (`src/native/natives_channel.cpp:310–320`) so broadcasting a 1 MiB message to 8 listeners allocates **1** buffer instead of 8 copies!
   - For single-recipient `Worker` / `MessagePort` messages `>= 64 KiB`, adopt the `std::string` into `ctx.newArrayBuffer(...)` instead of allocating a fresh `Uint8Array` and `memcpy`ing (`natives_worker.cpp:96`, `natives_channel.cpp:117`).

**Phase 3 Exit Gate:** Run full `ctest`, `tests/js/clone_detached.js`, `tests/js/workers*.mjs`, `tests/soak/soak_large_buffers.mjs`, `tests/soak/soak_serve.mjs`, and ASan/UBSan build!

---

## Phase 4: Off-Heap `core::mem` Integration, Zero-Alloc Event Loop & Unified Thread Pool

> **Goal:** Eliminate C++ `malloc`/`new` heap fragmentation permanently across Linux (glibc & musl), macOS, and Windows by linking `deps/libcore/libmem`, converting node-heavy maps/graphs to `mem::Arena` and flat slot tables, making `IoLoop` and `BlockingPool` zero-allocation, and replacing 13–18 MiB per-thread `thread_local` codec workspaces with bounded pooled VM leases.
> **Note:** Tasks 4.1, 4.2, and 4.6 edit `deps/libcore` / `deps/libhttp`. Follow **§0.2 Rule 3** (run submodule tests and commit submodule first!).

### - [ ] Task 4.1: Link `core::mem`, Cross-Platform Heap Trimming & Thread Stack Hardening (`deps/libcore/libsys/src/proc.cpp`, `CMakeLists.txt`, `src/main.cpp`)
**Exact Edits:**
1. **`deps/libcore/libsys/src/proc.cpp`:**
   - **Windows (`trimHeap()` at line 60):** Include `<malloc.h>` and implement:
     ```cpp
     void trimHeap() noexcept {
         ::_heapmin();
         ::HeapCompact(::GetProcessHeap(), 0);
     }
     ```
   - **macOS (`trimHeap()` at line 145):** Include `<malloc/malloc.h>` under `#if defined(__APPLE__)` and implement:
     ```cpp
     void trimHeap() noexcept {
     #if defined(__GLIBC__)
         malloc_trim(0);
     #elif defined(__APPLE__)
         ::malloc_zone_pressure_relief(nullptr, 0);
     #endif
     }
     ```
2. **`CMakeLists.txt` (in `pechka` root):**
   - At **line 239** (`target_link_libraries(pechka_rt PUBLIC ...)`), add **`core::mem`**.
   - On Linux (`if(CMAKE_SYSTEM_NAME STREQUAL "Linux")`), add `target_link_options(pechka PRIVATE -Wl,-z,stack-size=2097152)` so helper `std::thread`s on **musl Linux** get a 2 MiB stack instead of musl's 128 KiB default (preventing stack overflow in recursive JS/TS AST parsing).
   - On Windows (`if(MSVC)`), add `target_link_options(pechka PRIVATE /STACK:268435456,65536)` so the main thread natively gets a 256 MiB stack reservation (64 KiB initial commit) from the OS loader—then in `src/main.cpp:394`, skip `os::startThread(256 MiB, ...)` on `_WIN32` and call `runJob(&job)` directly on the main thread (saves spawning an extra OS thread on every CLI invocation on Windows!).
3. **`src/main.cpp:209–217` & `src/native/natives_core.cpp:324, 635–643`:**
   - Replace `fixAllocatorLimits()` in `src/main.cpp` with `sys::tuneAllocator({4, 2 * 1024 * 1024, 4 * 1024 * 1024});`.
   - In `native.gc` (`natives_core.cpp:324`), also call `mem::SizeClassPool::global().trim();` and `json::Json::trimCache();` before `sys::trimHeap();`.
   - In `native.memoryUsage` (`natives_core.cpp:640`), under `#elif defined(__APPLE__)`, query `malloc_statistics_t st{}; ::malloc_zone_statistics(nullptr, &st);` and report `st.size_in_use` (`mallocUsed`) and `st.size_allocated - st.size_in_use` (`mallocFree`).

**Verification:** Run `build-core` CTest suite, then `pechka` `ctest`.

---

### - [ ] Task 4.2: Zero-Allocation `net::IoLoop` (`InlineFunction<void(), 48>`, Lazy `receiveBuffer`, Member `events`) (`deps/libcore/libnet/`)
**Why:**
1. `sched::BasicTaskQueue` and `sched::BasicTimerHeap` in `libsched` were explicitly built around zero-heap `base::InlineFunction<void(), 48>`, yet `net::IoLoop` overrode them with `std::function<void()>` (16 B SBO on libstdc++/libc++), causing heap allocations on every lambda capturing `> 16` bytes!
2. Every `IoLoop` eagerly allocates `new unsigned char[256 * 1024]` (`receiveBuffer`) in its constructor even if no socket ever reads on it, and allocates `std::vector<epoll_event> events(1024)` (16–32 KiB) on the heap on every `runWhile()` call!

**Exact Edits in `deps/libcore/libnet/`:**
1. In `include/net/io_loop.hpp`:
   - Include `"base/inline_function.hpp"` (`libnet` already depends on `core::base` & `core::sched` — verify `deps/libcore/libnet/CMakeLists.txt` links `core::base` `PUBLIC`).
   - Define `using TaskCallback = base::InlineFunction<void(), 48>;` and `using TimerCallback = base::InlineFunction<void(), 48>;` (note: if any caller in `libhttp` or `pechka` captures `> 48` bytes in `post`/`addTimer`, `InlineFunction` triggers a clean `static_assert` at compile time—either use `InlineFunction<void(), 64>` or shrink that caller's capture! Using **`base::InlineFunction<void(), 64>`** guarantees every `[this, shared_ptr, id, Value]` capture fits inline with **zero heap allocation** and zero compile errors!).
   - Update `post`, `tryPost`, `postControl`, and `addTimer` in `io_loop.hpp` and `src/{linux,macos,windows}/io_loop_*.cpp` to take `TaskCallback` / `TimerCallback` (and instantiate `sched::BasicTaskQueue<TaskCallback>` and `sched::BasicTimerHeap<TimerCallback>`).
2. In `io_loop_epoll.cpp`, `io_loop_kqueue.cpp`, `io_loop_iocp.cpp`:
   - Allocate `receiveBuffer` (`256 KiB`) **lazily** on the first `asyncRead(nullptr, 0, ...)` call (and lease it via `mem::SizeClassPool` or `sys::vmMap` instead of `new unsigned char[256 * 1024]`).
   - Move `std::vector<epoll_event> events` (`epoll_event events[512]` member on `Impl`) / `struct kevent events[512]` onto `IoLoop::Impl` instead of allocating a fresh `std::vector(1024)` inside `runWhile()`!

**Verification:** Build and run `libcore` tests (`ctest --test-dir build-core`), `libhttp` tests (`ctest --test-dir build-http`), and `pechka` `ctest`.

---

### - [ ] Task 4.3: Zero-Allocation `Runtime::runBlocking`, `atTurnEnd` & `kept` (`include/pechka/rt/`, `src/rt/`)
**Exact Edits:**
1. **`include/pechka/rt/blocking_pool.hpp` & `src/rt/runtime.cpp:367–395`:**
   - Include `"base/inline_function.hpp"` and `"script/value.hpp"` in `blocking_pool.hpp`.
   - Change `BlockingPool::Op` to:
     ```cpp
     struct Op
     {
         base::InlineFunction<void(), 64> work;  ///< runs on pool thread
         base::InlineFunction<void(), 64> done;  ///< runs on loop thread
         script::Value asyncContext;             ///< set/cleared on loop thread ONLY!
         Op* next = nullptr;
     };
     ```
   - Add a single-threaded intrusive freelist `BlockingPool::Op* freeOps_ = nullptr; std::size_t freeOpsCount_ = 0;` on `Runtime` (cap at `64` cached `Op`s; clean up in `Runtime::~Runtime()`).
   - In `Runtime::runBlocking(work, done)`:
     - Pop an `Op*` from `freeOps_` (or `new BlockingPool::Op` when empty).
     - Assign `op->work = std::move(work); op->done = std::move(done); op->asyncContext = ctx_.asyncContext(); op->next = nullptr;`. (Eliminates wrapping `done` in a 56–88 byte heap-allocated outer `std::function` when `AsyncLocalStorage` is active!)
   - In `Runtime::land(bool posted)`:
     - When executing `op`: if `!op->asyncContext.isUndefined()`, set `const InContext in(ctx_, op->asyncContext);` while calling `op->done();`.
     - Reset `op->work = {}; op->done = {}; op->asyncContext = script::Value();` and push `op` back onto `freeOps_` (if `freeOpsCount_ < 64`, else `delete op`).
   - Result: **0 heap allocations per `runBlocking()` call in steady state!**
2. **`Runtime::atTurnEnd` (`include/pechka/rt/runtime.hpp:137, 173` & `src/rt/runtime.cpp:337–342`):**
   - Change `turnEnd_` to `std::vector<base::InlineFunction<void(), 48>> turnEnd_, turnEndScratch_;`.
   - In `afterCallback()`:
     ```cpp
     if (!turnEnd_.empty()) {
         turnEndScratch_.swap(turnEnd_);
         for (auto& hook : turnEndScratch_)
             hook();
         turnEndScratch_.clear();  // preserves vector capacity across turns!
     }
     ```
3. **`Runtime::kept` (`src/rt/runtime.cpp:299–313`):**
   - Replace `std::vector<script::Value> args;` loop with:
     ```cpp
     const std::size_t n = ci.size();
     if (n <= 8) {
         script::Value args[8];
         for (std::size_t i = 0; i < n; ++i)
             args[i] = ci.arg(i);
         return fn.call(args, n);
     }
     std::vector<script::Value> args(n);
     for (std::size_t i = 0; i < n; ++i)
         args[i] = ci.arg(i);
     return fn.call(args.data(), n);
     ```
     *(Even simpler: look at `CallInfo::argData()` in `deps/libscript/include/script/context.hpp:54`! `ci.argData()` ALREADY points to a contiguous array of `ci.size()` `Value`s valid for the duration of the call! So `return fn.call(ci.argData(), ci.size());` does it with **ZERO copies and ZERO stack/heap arrays**!)*

**Verification:** Run full `ctest` and `tests/js/async_local_storage.mjs`.

---

### - [ ] Task 4.4: Replace RB-Tree `std::map<double, ...>` Handle Tables with Flat `SlotTable<T>` (`include/pechka/rt/slot_table.hpp` + 5 Native Files)
**Why:** `std::map<double, ...>` allocates a 48–64 byte red-black tree node on the heap for every TCP socket, HTTP request, UDP socket, SQLite statement, and Worker, and chases tree pointers 2–3 times on every read/write syscall.

**Exact Implementation:**
1. Create `include/pechka/rt/slot_table.hpp` (modeled on `PendingTable` in `src/native/natives_serve.cpp:92–145`):
   - Stores `struct Slot { std::uint32_t generation = 1; bool occupied = false; T value{}; };` in a contiguous `std::vector<Slot>` + `std::vector<std::uint32_t> freeSlots_`.
   - Encodes handle as `double((std::uint64_t(generation) << 20) | index)` (52-bit exact integer in IEEE-754 `double`: 1M concurrent slots × 4B generations, O(1) array index + generation check, zero heap allocations after warmup, and safe iteration via index `0 .. slots_.size()`!).
2. Replace `std::map` with `SlotTable` in:
   - `src/native/natives_net.cpp:190–191` (`sockets`, `servers`)
   - `src/native/natives_serve.cpp:250, 259` (`sockets`, `streams`, AND replace `std::map<int, Value> methodNames` with `std::array<Value, 16> methodNames`!)
   - `src/native/natives_udp.cpp:42` (`sockets`)
   - `src/native/natives_sqlite.cpp:118` (`dbs`)
   - `src/native/natives_worker.cpp:284` (`ParentState::workers`)

**Verification:** Run full Release & ASan `ctest` + `tests/services/run.sh`.

---

### - [ ] Task 4.5: Convert `src/native/bundle_graph.cpp` to `mem::Arena` & Delete the Detached `free()` Thread
**Why:** `bundle_graph.cpp:1561` spawns `std::thread([doomed = std::move(graph)]() mutable { doomed.reset(); }).detach();` because freeing thousands of `std::unordered_map` nodes and `json::Json` DOMs took 0.4 ms and fragmented the heap.

**Exact Implementation in `src/native/bundle_graph.cpp`:**
1. Give `Graph` a `mem::Arena arena_{256 * 1024};` (protected under `Graph`'s mutex when allocating directory listings / package metadata, or one thread-local `mem::Arena` chunk leased from `SizeClassPool::global()`).
2. Replace `Listing` (`std::unordered_map<std::string, int>`) with an arena-allocated sorted or flat open-addressed table of `struct Entry { std::string_view name; int kind; };` where all `name` characters live in one contiguous arena block per directory!
3. Replace `packages_` (`std::unordered_map<std::string, std::shared_ptr<const json::Json>>`) where `package.json` is only queried for `"name"`, `"main"`, `"module"`, `"browser"`, `"exports"`, `"imports"`, `"sideEffects"`:
   - Call `json::Json::trimCache()` or use `mem::ObjectArena` so temporary `Json` objects and `shake()`'s `names` / `props` maps allocate from `arena_.resource()` (`std::pmr::unordered_map` / `std::pmr::unordered_set` using `<memory_resource>`!).
   - *(Note on macOS `<memory_resource>`: check macOS deployment target in `CMakeLists.txt`; Apple Clang supports `<memory_resource>` from macOS 14+, and our target is macOS 26. If older GCC 9 on CI is required, check `<memory_resource>` availability or use `mem::PoolAllocator` / flat `std::vector` tables!)*
4. Fix the O(M²) triple-nested deduplication loop in `bundleRows()` (`bundle_graph.cpp:1441–1457`).
5. **Delete line 1561 (`std::thread(...).detach();`)** — let `graph` destroy synchronously in microseconds when `bundleGraph()` returns!

**Verification:** Run `tests/js/bundler*.mjs`, `bench/extra/bundle*.mjs` (if present), and run 50 `Bun.build` calls in a loop under ASan (`PECHKA_FULL_EXIT=1`) verifying flat RSS and faster build time.

---

### - [ ] Task 4.6: Trim Idle HTTP/1.1 & HTTP/2 Server Buffers + Fix O(N²) `in.erase(0, n)` in `deps/libhttp`
**Exact Edits in `deps/libhttp/`:**
1. **`deps/libhttp/src/server.cpp:458–485` (`Session::trimIfIdle()`):**
   - Currently begins with `if (!isWebSocket_ || closing_ || !connection_) return;`, so idle HTTP/1.1 keep-alive connections and HTTP/2 connections retain their 64 KiB `readBuffer_`, `writeData_`, `request_.head`, and `request_.body` forever!
   - Allow `!isWebSocket_` sessions to trim whenever `!requestStarted_ && !bodyStream_ && !writeInFlight_ && writeData_.empty() && readLen_ == 0`: release `readBuffer_`, shrink `writeData_` / `pendingWrite_` / `request_.head`, and release any pooled `request_.body`.
2. **`deps/libhttp/src/memory_pool.cpp:209–340` (`BufferPool`):**
   - Add an idle-slab discard check (`sys::vmDiscard`) when a slab's active lease count drops to 0 and total idle slab bytes exceed e.g. `4 MiB`, so bursty servers return memory to the OS without waiting for `Server` destruction.
3. **`deps/libhttp/src/client.cpp:508–655, 855` (Eliminate O(N²) `in.erase(0, n)`):**
   - Add `std::size_t inPos = 0;` to `Exchange` (and WebSocket client stream).
   - Advance `inPos += consumed;` instead of calling `in.erase(0, consumed)` on every HTTP header/chunk/WS frame! Compact (`if (inPos == in.size()) { in.clear(); inPos = 0; } else if (inPos >= 32768 && inPos * 2 >= in.size()) { in.erase(0, inPos); inPos = 0; }`).
   - Also in `Client::send` (`client.cpp:470`), once `r.body` is serialized into `e->out` (and the request is not eligible for redirect/retry), release `e->request.body` (`std::string().swap(e->request.body)`) so uploads don't hold 2× body RAM, and in `Client::webSocketSend` (`client.cpp:1098`), on TLS connections format the masked frame directly into `s.out` instead of `frameScratch` → `tryWrite` (always 0 on TLS) → `s.out`.

**Verification:** Run `ctest --test-dir build-http`, then `pechka` `ctest` and `tests/soak/soak_serve.mjs`.

---

### - [ ] Task 4.7: Unify Ephemeral Helper Threads & Replace 13–18 MiB/Thread `thread_local` Compression Workspaces with Pooled Leases
**Why:**
1. `src/native/on_threads.hpp` spawns and joins raw `std::thread`s on every compression (`>= 128 KiB`) and image call (up to 5 times per image!).
2. Each short-lived thread allocates a **3.37 MiB** `thread_local Deflater` (`deflate.cpp:668`) or **4.18 MiB** `thread_local zstd::Encoder` (`zstd_encode.cpp:766`) and frees it microseconds later, while surviving threads (main + every JS `Worker`) pin **13–18 MiB per thread forever**!

**Exact Implementation:**
1. **Shared Process Compute Pool (`include/pechka/rt/compute_pool.hpp`):**
   - Create a lazy process-wide `sched::ThreadPool& computePool()` (`threads = std::clamp(os::usableCores(), 1, 16)`) and update `onThreads(threads, work)` in `src/native/on_threads.hpp` (plus `transpileFiles` in `natives_core.cpp:1165`) to run via `sched::parallelFor` on `computePool()` instead of spawning and destroying OS threads per call!
   - *(Deadlock safety: NEVER wait inside a `computePool()` worker task for another `computePool()` task unless the waiting thread helps execute tasks inline, which `sched::parallelFor` already does! Verify `sched::parallelFor` in `deps/libcore/libsched/include/sched/parallel_for.hpp`!)*
2. **Bounded Off-Heap Codec Workspace Pool (`src/native/workspace_pool.hpp`):**
   - Create a small process-wide `WorkspacePool<T, MaxIdle = 4>` backed by `sys::vmMap` / `sys::vmDiscard` (or `mem::SizeClassPool::global()`):
     - A thread calls `auto lease = deflatePool().acquire();` at the start of `deflate()`, `zstdPart()`, `brotlied()`, `unzstdWhole()`, `inflateWhole()`, `unbrotli()`, and returns it automatically when `lease` leaves scope!
     - Keep at most `4` idle workspaces process-wide, and call `sys::vmDiscard(ptr, sizeof(T))` on workspaces idle for `> 250 ms` (or when `native.gc()` runs)!
     - Also fix `src/native/brotli_encode.cpp:1852, 2011` where `quick()` left `inParts = true` and prevented `> 256 KiB` `Tables` from ever releasing!
   - Result: **0 `thread_local` MiB pinning across 8–64 JS `Worker`s** (-100+ MiB RSS in multi-worker servers using compression!) and **0 per-call multi-MiB malloc/free churn**!

**Phase 4 Exit Gate:** Run `libcore` tests, `libhttp` tests, `pechka` Release & ASan `ctest`, `soak_large_buffers.mjs`, `soak_serve.mjs`, and `bench/vs_bun/compression.mjs`.

---

## Phase 5: Startup, Worker Footprint & Executable / `--compile` Size Slimming

> **Goal:** Cut startup instruction count, per-Worker memory, executable size (-2.8 MB), and `pechka build --compile` output size (-5 to -9 MB on large apps).

### - [ ] Task 5.1: Make 10 Remaining Heavy Native Groups Lazy in `src/rt/runtime.cpp`
**Exact Edit in `src/rt/runtime.cpp:133–165`:**
- Currently `Runtime::install()` eagerly creates ~150+ native `script::Context::function` cells (~5,000 instructions each) on every `pechka -e 1` and every `Worker` start for subsystems most scripts never touch.
- Convert these 10 groups to `lazyGroup(*this, native, "<name>", install<X>Natives);` (verify in `js/` that every consumer accesses `native.<name>` as a property read on `native`):
  1. `"sqlite"` (`installSqliteNatives`)
  2. `"ffi"` (`installFfiNatives`)
  3. `"secrets"` (`installSecretsNatives`)
  4. `"proto"` (`installProtoNatives`)
  5. `"serve"` (`installServeNatives`)
  6. `"client"` (`installClientNatives`)
  7. `"dns"` (`installDnsNatives`)
  8. `"udp"` (`installUdpNatives`)
  9. `"pass"` (`installPassNatives`)
  10. `"crypto"` (`installCryptoNatives`)
  - *(Important check before converting each one: run `grep -rn "native\.<name>" js/` to ensure `bootstrap.js` itself does NOT read `native.<name>` eagerly at top-level startup! For example, `native.worker` IS read at `bootstrap.js:152` (`if (native.worker.isWorker)`), so keep `installWorkerNatives`, `installCoreNatives`, `installFsNatives`, `installTextNatives`, `installIoNatives`, `installHashNatives`, `installZipNatives`, `installNetNatives` eager if startup touches them, or pass `native.isWorker = isWorker()` as a boolean so `native.worker` can also be lazy on non-worker CLI runs!)*

**Verification:** Run full `ctest` and verify `bench/vs_bun/startup.py` (or `pechka -e "console.log(1)"` & worker round-trip startup) gets faster and uses less Worker memory.

---

### - [ ] Task 5.2: Slim `js/internal/bootstrap.js`, `js/internal/loader.js` & `js/node/buffer.js`
**Exact Edits:**
1. **`js/internal/bootstrap.js:45–145`:**
   - Remove `'performance'` from line 83 (`for (const name of ['performance', 'structuredClone', 'reportError', 'navigator'])` → `['structuredClone', 'reportError', 'navigator']`), because line 107 immediately overwrote `'performance'` with `web/performance`!
   - Add a helper `lazyModuleGlobals(modName, names)` that creates **one** shared loader closure per module instead of 3 closures × 78 globals (~234 closures per Runtime/Worker): when *any* global in `names` (e.g., `ReadableStream` from `web/streams`) is read, load `internalRequire(modName)` once and materialize the untouched sibling globals of that module as plain data properties in one loop!
   - Move `const loader = internalRequire('internal/loader');` (line 138) into a lazy `getLoader()` helper so CLI commands that never run user modules (`pechka check`, `pechka pm`, `pechka init`, and `pechka install` when `install_check.nothingToDo()` returns true at line 206!) skip loading the 1,701-line `loader.js` and 594-line `node/path.js` altogether!
2. **`js/internal/loader.js:590–620, 1525–1575`:**
   - Make `Module.prototype.paths` a lazy getter (`get paths() { ... }`, setter allowed) instead of calling `this.paths = nodeModulePaths(path.dirname(id))` (which cloned `known.slice()` on every single ESM and CJS module!).
   - Make `this.children` lazy (`_children = null`, allocated only when a parent pushes a child or user reads `module.children`).
   - Cache `m._require` on `Module` (`m.require(id)` at line 614 currently calls `makeRequire(this)(id)` fresh on every call!) and share `resolve` / `paths` helpers via a prototype/factory instead of allocating 4 closures per module.
3. **`js/node/buffer.js:11, 745–747, 763`:**
   - Delete dead `const encodings = new Set([...]);` at line 11 (unused anywhere in the file).
   - Replace lines 745–747:
     ```js
     // BEFORE (allocates 10 rest-arg wrapper closures + string concat + spread per call):
     for (const name of ['readBigInt64', 'readBigUInt64', 'writeBigInt64', 'writeBigUInt64', ...])
         proto[name] = function (...args) { return this[name + 'LE'](...args); };

     // AFTER ( only check which names exist on proto—note Node's Buffer does NOT have endian-less readInt32/readBigInt64; double-check exact array at lines 745-747 and alias directly!):
     for (const name of [/* exact names at lines 745-747 */])
         proto[name] = proto[name + 'LE'];
     ```
   - Make `atob` and `btoa` on `module.exports` of `js/node/buffer.js:763` lazy getters (just like `Blob` and `File` on line 769) so requiring `node:buffer` doesn't eagerly load `web/encoding`.

**Verification:** Run full `ctest`.

---

### - [ ] Task 5.3: Payload-Only `mmap` & Zero-Overhead Normal Startup in `src/main.cpp` and `src/rt/standalone.cpp`
**Why:**
1. Every normal `pechka` invocation (`pechka -v`, `pechka file.js`) executes `auto program = std::make_shared<pechka::standalone::Program>();` + `os::exePath()` + `open` + `fstat` + `pread` + `close` + `program.reset()` (`src/main.cpp:253–261`)!
2. When running an actual `--compile` binary, `standalone::read` (`src/rt/standalone.cpp:198`) calls `mapAll(f.fd, size)` from **offset `0`**—creating a duplicate `mmap` over the entire 39 MB `pechka` runner executable that the OS kernel already mapped!

**Exact Edits:**
1. **`src/main.cpp:253–275`:**
   - Fast-path `-v`, `--version`, `--revision`, `-h`, `--help` *when `!standalone::hasPayload(...)`* or stack-allocate `pechka::standalone::Program stackProgram;` and only construct `std::make_shared<standalone::Program>(std::move(stackProgram))` when `standalone::read(...)` actually returns `true`!
2. **`src/rt/standalone.cpp:170–212`:**
   - Align `runner` down to the OS page granularity (`64 KiB` works everywhere: 4 KiB x86/Linux, 16 KiB macOS arm64, and Windows `MapViewOfFile` 64 KiB allocation granularity!):
     ```cpp
     constexpr std::uint64_t kMapAlign = 65536;
     const std::uint64_t mapOffset = runner & ~(kMapAlign - 1);
     const std::size_t mapLen = std::size_t(size - mapOffset);
     ```
   - Map **only `[mapOffset .. size)`** (`mmap(..., mapLen, PROT_READ, MAP_PRIVATE, f.fd, off_t(mapOffset))` on POSIX; `MapViewOfFile(mapping, FILE_MAP_READ, DWORD(mapOffset >> 32), DWORD(mapOffset), mapLen)` on Windows) and adjust `at = runner - mapOffset`!

**Verification:** Run `bash tests/run_compile_test.sh build/pechka`.

---

### - [ ] Task 5.4: Compress Embedded JS Sources (`embed::kSources` & `standalone::Payload::source`) (-2.8 MB Binary / -5 to -9 MB `--compile`)
**Why:**
1. `pechka` embeds **2.77 MB** of raw uncompressed JS source text (`embed::kSources[201]`) *and* all 201 precompiled `lazy=false` bytecode images (`embed::kImages[201]`).
2. `native.source` (`src/rt/runtime.cpp:186–191`) is **100% dead code** (never called anywhere).
3. Look carefully at `deps/libscript/include/script/context.hpp:401–409`:
   `Context::loadImage(data, bytes, source, name, /*bytesStay=*/true)` states: *"only its length is checked; it is not copied. Each function is then read from the bytes at its first call"*.
   - **CRITICAL INVARIANT CHECK:** Before removing or compressing `embed::kSources[i].data`, verify whether `libscript` ever dereferences `source.data()` when `image` was built with `lazy = false`!
   - When `tools/mkimage.cpp:50` compiles with `lazy = false`, every function body is in the image, **EXCEPT** two edge cases in `libscript` might dereference `code->source->data()`:
     1. `Function.prototype.toString()` called on an internal JS function (if `kBuiltin` is not set).
     2. Uncaught error line-excerpt printing (`sourceOffsetAt`) if an exception originates inside a `pechka:*` frame.
   - **Safe Test:** Write a unit test in `tests/unit/unit_tests.cpp` that calls `Function.prototype.toString()` on `fs.readFileSync` and triggers an error inside a `pechka:*` built-in!
   - If `source.data()` must remain valid readable memory of length `s.size` ONLY when `loadImage` dereferences it on stack/toString, check if `kSources` is dereferenced during normal `ctest`:
     - Delete dead `native.source` (`src/rt/runtime.cpp:186–191`).
     - For `standalone::Payload` (`src/native/natives_core.cpp:397–430`, `src/rt/standalone.cpp`): when `--compile` produces a valid `lazy=false` `p.image`, Zstd-compress `p.source` inside the trailer (storing `uncompressedSourceSize` + Zstd frame) and only decompress `p.source` if `Function.prototype.toString()` or an uncaught error caret requests the bundled source! Wait: if `ctx.loadImage(..., program->source, ..., /*bytesStay=*/true)` keeps a `std::string_view` pointer into `program->source` and dereferences it on `Function.prototype.toString()`, test passing a blank/dummy view vs decompressed view first! **Do NOT ship raw dummy pointers if `Function.prototype.toString()` would read out-of-bounds or garbage bytes**—only omit/compress `source` where verified 100% safe by `run_compile_test.sh` and `Function.prototype.toString()` tests!

**Verification:** Check `ls -lh build/pechka` before and after, run `pechka_unit_tests`, `tests/run_js_tests.sh`, and `tests/run_compile_test.sh`.

---

## Phase 6: Maintenance Simplification — Unified C++ Resolver, `core::tar` & Parser Deduplication

> **Goal:** Delete ~3,500+ lines of duplicated JS/C++ logic, fix behavioral drift between the bundler and runtime loader, and unlock native C++ bundling and read-ahead on Windows.

### - [ ] Task 6.1: Unify the 3 Module Resolvers into One Cross-Platform Arena-Backed C++ Resolver (`src/native/resolver.cpp`)
**Why:** Module resolution is currently written **three times**:
1. `js/internal/loader.js:112–586` (JS resolver)
2. `src/native/bundle_graph.cpp:259–670` (POSIX-only C++ bundler resolver; disabled on `#ifdef _WIN32` and bails out on `tsconfig.json` `paths`/`baseUrl`; **AND has a bug at line 432** where it prefers `"module"` over `"main"` even for `--target bun` / `--target node`, unlike `loader.js:212`!)
3. `src/native/module_files.cpp:1–129` (POSIX-only C++ relative-path fast resolver; also disabled on `#ifdef _WIN32`)

**Step-by-Step Implementation:**
1. Create `include/pechka/native/resolver.hpp` and `src/native/resolver.cpp`:
   - Normalize path separators (`/` and `\` on `_WIN32`, drive-letter roots `C:\` and UNC paths) using one helper `isSep(char c)`.
   - Cache directory listings (`sys::fs::readDirectory`) and slim `package.json` metadata (`name`, `main`, `module`, `browser`, `exports`, `imports`, `type`, `sideEffects`) inside a `mem::Arena`.
   - Fix the directory main-field rule to match `loader.js:212–231` **exactly**:
     - Only prefer `["module", "main"]` when **both** `"browser"` and `"import"` are in `conditions`; otherwise use `["main", "module"]` (checking `tryIndex(dir)` before `"module"` when `"main"` is absent, matching `loader.js:228`!).
   - Add `tsconfig.json` / `jsconfig.json` `baseUrl` and `paths` wildcard matching (`*` prefix/suffix, ~60 lines of C++).
2. Wire `Resolver` into:
   - `src/native/bundle_graph.cpp` (delete its 410 lines of private POSIX-only resolution AND remove `#if defined(_WIN32) return false;` at line 1549 AND remove the `paths`/`baseUrl` bailout in `js/bun/build.js:331`!).
   - `src/native/module_files.cpp` / `ModulesAhead` (unlocking parallel startup read-ahead on Windows too!).
   - `native.resolve(...)` fast path for `js/internal/loader.js` (eliminating duplicate JS `kindCache` / `packageJsonCache` when the native resolver handles standard specifiers!).

**Verification:**
- Run `tests/js/bundler*.mjs`, `tests/js/loader*.mjs`, `tests/js/exports*.mjs`, `tests/js/tsconfig*.mjs`.
- Add a test verifying `Bun.build({ entrypoints: [...], target: 'bun' })` resolves a package with both `"main"` and `"module"` identically to runtime `import`!

---

### - [ ] Task 6.2: Replace 888-LOC JS Tar (`js/bun/archive.js`) with `core::tar`, Fix Windows Tar RAM Spike & Make Async `node:zlib` Truly Async
**Exact Edits:**
1. **`src/native/natives_zip.cpp:681–684` (Windows Tar Extraction RAM Spike):**
   - Currently `#if defined(_WIN32)` allocates `std::string data(e.size, '\0');` (reading an entire 500 MiB tar entry into RAM at once!), whereas `#else` streams in `64 KiB` chunks (`char room[65536]`).
   - Change the `_WIN32` branch to stream in `64 KiB` chunks using `::_wopen` + `::_write` + `::_close` (just like `standalone.cpp:74`) — **64 KiB constant memory on Windows too!**
2. **Bind `core::tar` (`deps/libcore/libtar/include/tar/tar.hpp`) for `Bun.Archive` (`src/native/natives_zip.cpp` & `js/bun/archive.js`):**
   - `pechka_rt` **already links `core::tar`**, which has zero-copy `tar::MemoryReader` and `tar::Writer` (supporting ustar, PAX extended headers, and GNU long names)!
   - Expose `native.zip.tarPack(entries)` and `native.zip.tarUnpack(bytes, globFilter)` in `natives_zip.cpp`, and replace the ~650 lines of pure-JS tar header byte-twiddling (`packTar`, `TarReader`, `ustarEntryName`, `parsePax`) in `js/bun/archive.js` with thin calls to `native.zip.tarPack` / `tarUnpack`! *(Verify byte-for-byte output compatibility against `tests/js/archive.out`!)*
3. **Make Async `node:zlib` (`zlib.gzip`, `zlib.inflate`, `zlib.brotliCompress`, `zlib.zstdCompress`) Truly Non-Blocking (`src/native/natives_zip.cpp` & `js/node/zlib.js:154–162`):**
   - Currently `js/node/zlib.js:154` does:
     ```js
     function asyncFor(sync) {
         return function (buffer, opts, cb) {
             ...
             try { r = sync(buffer, opts); } catch (e) { setImmediate(cb, e); return; }
             setImmediate(cb, null, r);
         };
     }
     ```
     which freezes the entire main JS event loop while compressing large buffers!
   - Add `native.zip.deflateAsync` and `native.zip.inflateAsync` in `natives_zip.cpp` using `rt.runBlocking(...)` for inputs `>= 32 KiB` (keeping `< 32 KiB` fast inline + `setImmediate` to avoid thread hop latency on tiny payloads, while offloading multi-MiB compression off the event loop!).

**Verification:** Run `tests/js/archive.mjs`, `tests/js/archive_zip.mjs`, `tests/js/node_zlib*.mjs`.

---

### - [ ] Task 6.3: Remove Dead 1,156-LOC `websocket_client.cpp` in `libhttp` & Unify JSONC / Text Helpers
**Exact Edits:**
1. **`deps/libhttp/CMakeLists.txt:57`:**
   - Add `option(HTTP_WITH_SYNC_WS_CLIENT "Build standalone blocking WebSocketClient" ON)` in `deps/libhttp/CMakeLists.txt`, and set `set(HTTP_WITH_SYNC_WS_CLIENT OFF CACHE BOOL "" FORCE)` in `pechka`'s `CMakeLists.txt:125` (Pechka uses `http::Client::webSocket` exclusively and never references `http::WebSocketClient`, saving 1,156 lines of compiled code).
2. **Unify Duplicate `readConfigJson` JSONC Strippers (`src/native/bundle_graph.cpp:619–663` & `js/internal/loader.js:799–821`):**
   - Expose one single-pass C++ function `stripJsonc(std::string_view in, std::string& out)` (`out.reserve(in.size())`) as `native.stripJsonc(text)` (or `native.parseJsonc(text)` calling `ctx.parseJson(stripped)` directly in C++ without allocating an intermediate JS string!).
   - Use it in `bundle_graph.cpp` (eliminating 3 string copies `text` → `out` → `clean`), `js/internal/loader.js:799` (deleting the slow character-by-character `out += c` loop!), and `js/internal/install.js:673` (`bun.lock` parsing without duplicating the multi-MB lockfile string in JS!).
3. **Use `json::Writer` in `writeExecutable` (`src/native/natives_core.cpp:411`):**
   - Serialize `script::ModuleInfo` directly with `json::Writer` (`deps/libcore/libjson/include/json/writer.hpp`) instead of constructing temporary JS objects (`moduleInfoObject`) and invoking JS `JSON.stringify`.
4. **Zero-Extra-Allocation Single-Byte Legacy Text Decoding (`src/native/natives_text.cpp:74–101, 2892–2903`):**
   - For all 26 single-byte encodings in `decodeLegacy` (where UTF-16 output length equals `in.size()`), decode directly inside `ctx.strFill(in.size(), [&](char16_t* units) { ... })` instead of allocating a temporary `std::u16string` on the C++ heap first!
   - In `decodeCodePage` (`natives_text.cpp:74`), check `legacy_text.cpp`'s built-in tables (`ibm866`, `windows-1250..1258`, `koi8-r`, `macintosh`, `gbk`, `big5`, `shift_jis`, `euc-kr`) **first** before falling back to `iconv_open`/`iconv_close`!

**Phase 6 Exit Gate:** Run `build-http` CTest, `pechka` Release & ASan `ctest`, and `tests/js/text_decoder*.mjs` / `encoding*.mjs`.

---

## Phase 7: Codec & Cryptography Consolidation + Constant-Time Security Hardening

> **Goal:** Eliminate fragile private-ABI dependencies on external static libraries, remove multi-way codec and cryptographic duplication (~7,000–10,000 LOC), drop unused OpenSSL algorithms from static builds, and eliminate timing/allocation side channels on Windows private keys and Argon2 password buffers.

### - [ ] Task 7.1: Remove Fragile Private-ABI Hooks & Consolidate Compression Codecs into `deps/libcore/libzip`
**Step-by-Step Implementation:**
1. **Delete Dead `PECHKA_ZSTD_PARTS` & Private `ZSTD_invalidateRepCodes` (`src/native/natives_zip.cpp:39, 237–299, 314–317` and `CMakeLists.txt`):**
   - `zstdInParts` declares internal non-public libzstd symbol `extern "C" void ZSTD_invalidateRepCodes(ZSTD_CCtx*);` and is 100% unreachable on ARM64 (where `zstdUsual` intercepts levels 1..5, `size >= 32` two lines earlier). Delete `zstdInParts` and `PECHKA_ZSTD_PARTS` (or port `zstd_encode.cpp`'s portable scalar/SSE2 path to x86-64 so one clean encoder serves both architectures without private `libzstd` symbols!).
2. **Eliminate Private `libbrotlicommon` ABI Coupling (`src/native/brotli_tables.hpp:12–25`):**
   - `brotli_tables.hpp` hardcodes `extern "C"` internal non-public symbols and struct layouts of `libbrotlicommon` (`struct BrotliDictionary`, `BrotliGetDictionary`, `BrotliGetTransforms`, `BrotliTransformDictionaryWord`, `_kBrotliContextLookupTable[2048]`). Under `-DPECHKA_STATIC_DEPS=OFF`, an OS upgrade of `libbrotlicommon.so` can break linking or silently corrupt memory!
   - Replace `_kBrotliContextLookupTable` (~2 KiB) and the RFC 7932 static dictionary/transforms accessor with either:
     - Public `<brotli/shared_dictionary.h>` / `<brotli/decode.h>` APIs, **or**
     - Self-contained RFC 7932 constexpr tables (~120 KiB compressed or generated once at build time), completely decoupling `pechka`'s Brotli codec from `libbrotlicommon`'s private C struct layout!
3. **Unify Duplicate Deflate Implementations (`src/native/{deflate,inflate,matches,zip_streams}.*` vs `deps/libcore/libzip/src/deflate.cpp`):**
   - Currently the binary links **four** Deflate implementations (`zlib` + `libdeflate` + `deps/libcore/libzip/src/deflate.cpp` [979 LOC] + `src/native/deflate.cpp` [713 LOC]).
   - Benchmark `src/native/deflate.cpp` + `inflate.cpp` against `deps/libcore/libzip/src/deflate.cpp` on `bench/vs_bun/compression.mjs` and `bench/extra/gzip*.mjs`:
     - Move the winning fast paths (`deflate.cpp` / `inflate.cpp` with portable scalar fallback + NEON/AVX2, using Phase 4's `WorkspacePool`) into `deps/libcore/libzip`, delete the superseded `libzip/src/deflate.cpp`, and route `natives_client.cpp:423` (HTTP `fetch`) and `image_png.cpp` through the single unified `zip::inflate` / `zip::deflate` entry point!
     - Also fix `natives_zip.cpp:1178, 1198` where portable `InflateStream` was accidentally gated on ARM64-only `kHasDeflate`!

**Verification:** Run `build-core` `zip` tests, `pechka` `ctest`, and `bench/vs_bun/compression.mjs` (verify byte-for-byte OS header byte `255` compatibility with Bun tests and zero regression in MB/s or compression ratio!).

---

### - [ ] Task 7.2: Consolidate Cryptography onto `deps/libcore/libcrypt` & Harden Constant-Time / Secret Zeroing
**Why:**
1. `deps/libcore/libcrypt` (~2,800 LOC, Wycheproof-tested, `ctgrind` constant-time verified, `dudect` timing tested, differential-fuzzed against OpenSSL) already exists in `deps/libcore/` and is **completely unlinked**!
2. Meanwhile:
   - `src/native/pkey_win_curves.inc:131–138` (`ecMul`) branches directly on private EC key bits (`if (k.bit(i))`) over heap-allocating `std::vector<uint32_t>` `Bn` bignums (leaking private keys via timing and allocation side channels!), `natives_crypto_cng.inc:602` (`ghashMul`) branches per bit, and line 699 uses `std::memcmp` on auth tags!
   - `src/native/kdf.cpp:334–338` (`scryptFits`) calls `EVP_PBE_scrypt(..., nullptr, 0)` solely to check `(N, r, p, maxmem)` arithmetic bounds—forcing static builds to link OpenSSL's entire scrypt implementation even though `kdf.cpp` runs its own scrypt!
   - `deps/libcore/libpass/src/blake2b.cpp` duplicates `deps/libcore/libhash`'s `hash::Blake2b` (3 copies of BLAKE2b linked in one executable!).
   - `deps/libcore/libpass/src/argon2.cpp:240` calls plain `std::memset(memory.get(), 0, ...)` right before `delete[]` (dead-store eliminated by Clang/GCC at `-O2`/`-O3`!) and leaves stack blocks and `natives_pass.cpp` `HashJob` password strings unzeroed in RAM!

**Step-by-Step Implementation:**
1. **Drop Unused OpenSSL `EVP_PBE_scrypt` Pull-In (`src/native/kdf.cpp:334–338`):**
   - Replace `EVP_PBE_scrypt("", 0, ..., nullptr, 0) == 1` in `scryptFits(N, r, p, maxmem)` with explicit overflow-checked RFC 7914 bounds arithmetic matching OpenSSL 3's exact checks:
     - `N > 1 && (N & (N - 1)) == 0` (power of two), `r > 0`, `p > 0`
     - `p <= ((std::numeric_limits<std::uint64_t>::max() - 1) / 32) / (4 * r)` (OpenSSL's `B` size limit)
     - `128ULL * r * N + 256ULL * r + 128ULL * r * p <= maxmem` (check OpenSSL 3 `scrypt_alg` exact formula `128 * r * p + 256 * r + 128 * r * N <= maxmem` against `tests/js/node_crypto*.mjs`!).
2. **Deduplicate `Blake2b` in `deps/libcore/libpass`:**
   - Link `core::hash` into `core::pass` in `deps/libcore/libpass/CMakeLists.txt` and delete `deps/libcore/libpass/src/blake2b.cpp`, calling `hash::Blake2b` instead.
3. **Link `core::crypt` (`deps/libcore/libcrypt`) & Replace Duplicated / Non-Constant-Time Primitives:**
   - Link `core::crypt` into `pechka_rt` in `CMakeLists.txt:239`.
   - Replace Windows non-constant-time `pkey_win_curves.inc` (`Ed25519`, `X25519`, `P-256`, `P-384`, `P-521`), `ghashMul`, and `std::memcmp` tag check (`natives_crypto_cng.inc:602, 699`) with `core::crypt`'s constant-time primitives (`crypt::ed25519`, `crypt::x25519`, `crypt::p256`, `crypt::p384`, `crypt::ctEqual`, `crypt::secureZero`)!
   - Compare `src/native/curve25519.cpp` and `src/native/p384.cpp` against `deps/libcore/libcrypt/src/{ed25519,x25519,p384}.cpp`: merge any faster ARM64 carry-chain / `__int128` limb routines (with `crypt_internal.hpp`'s assembly `valueBarrier` / `maskFromBit` added so the compiler cannot introduce secret-dependent branches!) into `deps/libcore/libcrypt` (where `ctgrind`, `dudect`, and Wycheproof tests automatically verify them!), and delete the duplicate files from `src/native/`!
   - Update `README.md`'s *"Whose code the cryptography is"* section to reflect that the curves are now verified by `libcrypt`'s Wycheproof + `ctgrind` + `dudect` suites on both POSIX and Windows.
4. **Fix Secret Zeroing Across `argon2.cpp`, `natives_pass.cpp` & `kdf.cpp`:**
   - Create/use `crypt::secureZero(void* p, std::size_t n)` (`SecureZeroMemory` on `_WIN32`, `explicit_bzero` / volatile asm memory barrier `asm volatile("" : : "r"(p) : "memory")` after `memset` on POSIX).
   - Call `secureZero` in:
     - `deps/libcore/libpass/src/argon2.cpp:136, 155, 231, 240` (`memory` blocks, `h0[72]`, `bytes[1024]`, `Block final`).
     - `src/native/natives_pass.cpp:54–85, 173–186` (`~HashJob()`, `~TagJob()`, `~VerifyJob()` cleansing `password`, `secret`, and `result`).
     - `src/native/natives_crypto_cng.inc:374` (allocate uninitialized `scrypt` ROMix buffer instead of zero-filling 16–128 MiB `std::vector<uint32_t>`, and `SecureZeroMemory` it before freeing!).

**Phase 7 Exit Gate:**
1. Run `libcore` CTest suite (including `crypt_test_*` Wycheproof vectors and `pass_test_*`).
2. Run `pechka` Release & ASan/UBSan `ctest` (including `tests/js/keys_refused.mjs`, `tests/js/node_crypto*.mjs`, `tests/js/web_crypto*.mjs`, `tests/js/bun_password*.mjs`).

---

## Phase 8: `pechka check` (`tsc`) Memory & Speed Overhaul

> **Goal:** Eliminate the `+52 MB` & `+37.6 ms` gap vs Bun 1.5.0 on `bench/check/run.py` (1,001 `.ts` modules: `144 ms, 196 MB` vs Bun `144 ms, 161 MB`; 1-line: `10.1 ms, 35 MB` vs Bun `47.7 ms, 52 MB`).

### - [ ] Task 8.1: Respect OS CPU Affinity & Use One Persistent `Checker` Per Worker
**Why:**
1. `src/native/natives_check.cpp` leaves `host.threads = 0`, and `deps/libscript/src/lang/typescript/tsc/command.cpp:169` falls back to `std::thread::hardware_concurrency()` — ignoring `sched_getaffinity` (`taskset -c 15-19` on Linux) and spawning 20 concurrent `Checker`s on 5 cores (`20 × ~3.75 MB = 75.5 MB` retained in `rootPool->spare_`).
2. `deps/libscript/src/lang/typescript/tsc/check.cpp:748` clamps `share` to `48 * 1024` bytes, splitting 1,001 modules into **59 separate `Checker`s**. Each `Checker` re-runs `initializeTypeChecker()`, re-instantiates `Array<T>`/`Map`/`Promise`/`Record`/`Partial`/`Pick` + `core.ts`, and re-checks cross-batch unannotated `Service{m}.summary()` bodies 2–3×.

**Exact Edits:**
1. `src/native/natives_check.cpp` (`hostOf`): include `"pechka/rt/os.hpp"` and set `host.threads = unsigned(os::usableCores());`.
2. `deps/libscript/src/lang/typescript/tsc/command.cpp:169`: add `usableThreads()` using `sched_getaffinity` / `CPU_COUNT` on Linux, `GetProcessAffinityMask` on Windows, and `std::max(1u, std::thread::hardware_concurrency())` otherwise.
3. `deps/libscript/src/lang/typescript/tsc/check.cpp:748,774`: keep full `options.threads` for `loadProgram`/`bindProgram`, cap checker workers to `checkerThreads = std::min<unsigned>(std::max(1u, options.threads), 8u)`, and compute:
   ```cpp
   const unsigned checkerThreads = std::min<unsigned>(std::max(1u, options.threads), 8u);
   const std::size_t share = std::clamp<std::size_t>(size / checkerThreads, 8 * 1024, 48 * 1024);
   ```
   Pass `checkerThreads` to `parallelFor(busy.size(), checkerThreads, ...)`. (Empirically verified: unbatched 1-Checker-per-worker retained all 1,001 modules simultaneously and spiked RSS to `355 MB` even at `threads=1`, whereas keeping `<= 48 KiB` recycled `PoolMemory` batches with `checkerThreads <= 8` achieved `164 MB` and `570 ms` CPU.)

### - [ ] Task 8.2: Right-Size `SourceFile` `Arena`, Reuse `Parser::atoms_`, Drop Eager Variable `exports` & Reclaim `PoolMemory` Tails
**Why:**
1. `Arena::more` (`deps/libscript/src/lang/typescript/tsc/syntax.cpp:267`) requests `std::max(least, 64 * 1024)` for every `SourceFile` even though 97 of 100 `lib.*.d.ts` files are `< 16 KB` (`+18–24 MB` on 1,000 mods, `+6 MB` on 1 line).
2. `Parser::Parser` (`deps/libscript/src/lang/typescript/tsc/parser.cpp:18`) allocates & zeroes a fresh `1,024`-entry (`16 KiB`) `atoms_` vector per file.
3. `Binder::addDeclarationToSymbol` (`deps/libscript/src/lang/typescript/tsc/binder.cpp:388`) eagerly calls `exportsOf(symbol)` (`72 B` table) for every local `SymbolFlags::Variable`, even though all `->exports` readers null-check and expando assignments call `exportsOf` explicitly.
4. `PoolMemory::Use::~Use()` discards unused `[thread_.at, thread_.end)` bump tails (up to `256 KiB` per worker per `parallelFor` call).

**Exact Edits:**
1. `deps/libscript/include/script/internal/tsc/syntax.hpp` & `syntax.cpp:267`: add `firstBlock_` (`64 * 1024` default) + `setFirstBlock(std::size_t)` on `tsc::Arena`; set it before parsing from `file.text.size()` (`clamp(textSize * 12 + 1024, 4096, 65536)` rounded to 4 KiB).
2. `deps/libscript/src/lang/typescript/tsc/parser.cpp:18`: reuse a `thread_local std::vector<CachedAtom>` buffer via `swap`/clear instead of reallocating per file.
3. `deps/libscript/src/lang/typescript/tsc/binder.cpp:388`: remove `SymbolFlags::Variable` from the eager `exportsOf(symbol)` mask.
4. `deps/libscript/include/script/internal/tsc/pool.hpp` & `syntax.cpp`: preserve per-`PoolMemory` worker thread bump tails across `parallelFor` phases sharing the same `PoolMemory*` (or return unused tail ranges to free lists).

### - [ ] Task 8.3: Direct C++ Dispatch for `pechka check` & Disable Unused `LUA` Frontend
**Why:** Booting `pechka::Runtime` + `script::Context` just to run `js/internal/check.js` costs `~11 MB` and `~2.2 ms` on every `pechka check` invocation, and `CMakeLists.txt:115` still leaves the unused `LUA` frontend enabled.

**Exact Edits:**
1. `CMakeLists.txt:115`: `foreach(lang CSHARP PYTHON C CPP LUA)`.
2. `src/native/natives_check.cpp` + `include/pechka/native/natives.hpp` + `src/main.cpp`: factor `defaultCheckHost()` and, when `job.options.command == "check" && !job.options.watch`, handle `-h`/`--help`, `--no-script`, `PECHKA_IN_CHECK_SCRIPT`, and upward `package.json` `"scripts"."check"` lookup in C++. When no package `"check"` script exists, invoke `script::typeCheckCommand(ownArgs, host)` directly in `main()` on the 256 MiB stack without creating `pechka::Runtime`.

**Phase 8 Exit Gate:** Build Release + `ls-tests`, run `tests/js/*check*.mjs`, and run `bench/check/run.py` verifying lower peak RSS and wall time on both 1-line and 1,000-module projects.

---

## Phase 9: Runtime Peak-RSS & Off-Heap Overhaul (`install`, Buffers, Workspaces, `redis`, Submodules)

> **Goal:** Eliminate retained system-`malloc` large buffers, nested worker codec threads, manifest full-file page faulting, and `Bun.redis` JS array duplication; fast-forward `libnosql` and `libsql`.

### - [ ] Task 9.1: Fast-Forward `deps/libnosql` & `deps/libsql`
- Advance `deps/libnosql` (`ca45047` → `72ea5fc`) and `deps/libsql` (`4af5747` → `adf4bbf`) for off-heap `vmMap` `PageTable`, `MADV_NOHUGEPAGE` slabs, and +59% scan speed.

### - [ ] Task 9.2: Link `core::mem`, Back Large Buffers & `Workspaces<T>` Off `malloc`, Cap Nested Worker Threads & Scrub Stack Roots
**Exact Edits:**
1. `CMakeLists.txt:240`: add `core::mem` to `target_link_libraries(pechka_rt PUBLIC ...)`.
2. `src/native/own_bytes.hpp`, `src/native/brotli_decode.hpp`, `src/native/natives_fs.cpp`: back `RawBytes` and `Unbrotlied` with `mem::SizeClassPool::global()`, convert `ownBytes(std::string&&)` `>= 64 KiB` to `RawBytes`, and read exact `size` + 1-byte stack EOF check in `readFile` (avoiding `20 MiB + 1` rounding).
3. `src/native/workspaces.hpp`, `src/native/matches.hpp`, `src/native/brotli_encode.cpp:2013`, `src/native/natives_zip.cpp:206,1225,1254`:
   - Back `Workspaces<T>` and `Matches::tables_` with `sys::vmMap` + `sys::vmAdviseNoHuge` + `sys::vmUnmap`, registered in `trimAllWorkspaces()`.
   - Add `if (size > 256 * 1024) kept.drop();` in `brotli_encode.cpp:2013`.
   - Cap `zstdUsual` `pieces[i].reserve` to `std::min<std::size_t>((end - from) / 2 + 64, 65536)`.
   - Pass `rt.isWorker() ? 1u : unsigned(os::usableCores())` for `o.threads` in `installZipNatives` to prevent `8 × usableCores()` nested codec threads.
4. `deps/libscript/src/core/heap.cpp` & `src/native/natives_core.cpp`: force `payloadPool().trim(forcePages)` / `compilePool().trim(forcePages)` on explicit (`!paced`) GC, scrub stale stack slots in `native.gc()` before `ctx.collectGarbage()`, then call `trimAllWorkspaces()` and `mem::SizeClassPool::global().trim()`.

### - [ ] Task 9.3: `pechka install` HTTP/2, Newest-First `SlimManifest`, `computePool()` Linking & `smallSegments = 4`
**Exact Edits:**
1. `src/rt/runtime.cpp:69`: raise `o.smallSegments` from `2` to `4`.
2. `src/native/natives_client.cpp`: enable `options.http2 = true` for HTTPS clients (keep HTTP/1.1 on `ClientState::plain`), and swap/clear `manifest->text` before `openManifest(file)`.
3. `src/native/packages.cpp` & `js/internal/install.js`: emit newest-first version lines in `slimManifest` (tagged `"desc":1`), add C++ `manifestPick` to stop at page 0 on standard ranges, and synchronously close resolved `Manifest` handles in `registry.forget()`.
4. `src/native/natives_zip.cpp` (`LinkWork`): dispatch linking work onto `computePool()`.

### - [ ] Task 9.4: `Bun.redis` Zero-Copy Socket Remainder & C++ Chunked Staging
**Exact Edits:**
1. `src/native/natives_net.cpp`: add `std::size_t offset = 0;` to `Write`, moving `out` directly into `Write` when `sent < out.size()` and `out.capacity() >= 65536`.
2. `src/native/natives_proto.cpp`: tighten `respEncode` reserve from `12 * n` to `7 * n`.
3. `src/native/natives_net.cpp` + `js/bun/redis.js`: expose `respStage(sockId, args)` and flush chunks every `3072` elements so `this._out` stays `~24 KiB` instead of `~4 MiB`.

**Phase 9 Exit Gate:** `soak_large_buffers.mjs` macOS kept delta `< 8 MB`, 8-worker compression `< 45 MB`, `soak_sqlite.mjs` and `soak_serve.mjs` flat, and all `install`/`fetch`/`redis` tests green.

---

## Phase 10: `libscript` VM, GC, Graph JIT & `Intl` Speed Overhaul

> **Goal:** Recover the Dec 30 inline-slot & GC pacing regressions (`acorn`, `whatwg-url`, `tsc`, `wasm-ast`), fix the `Array.map`/`filter` `CkCls` deopt bug, speed up template literals / slices / promises / RegExp / `splay`, and cut `Intl` first-use latency.

### - [ ] Task 10.1: Inline-Slot Trial Settling, GC Burst Hysteresis & `TraceHeap::nextRun` / `helpers.cpp`
1. `deps/libscript/include/script/internal/vm/shape.hpp:300`: raise `Shape::FirstMade::kMost` from `4` to `16`.
2. `deps/libscript/src/vm/object.cpp:716-775`: raise trial `first->root->aux` ceiling from `13` to `25`, and avoid bypassing `FirstMade` on non-class ES5 constructors when `newSlotsOf < 16`.
3. `deps/libscript/src/core/heap.cpp:832-895`: cancel `paceTrial_` without rollback/lockout when live `heapBytes` grew >1.5× during trial, and keep a decaying `recentPeakBytes_` floor when `budgetShare_ > 1`.
4. `deps/libscript/src/core/trace_heap.cpp` & `src/core/helpers.cpp:74`: word-scan `marksOf(b)` when `slot == kGranule`, defer >87.5%-full blocks behind medium-full blocks in `c.waiting`, and alternate `p.given` with `p.soon` in `helper()`.

### - [ ] Task 10.2: Fix `Array.prototype.map` & `filter` `CkCls` Deopt Bug (`12 ns → ~3.5 ns`)
1. `deps/libscript/src/vm/jit/graph_lower.cpp:966,4388`: add `ckClsMask` (`256 | uint32_t(cls)`) and use it for `h->zeros == 2` (`scriptFilledLike`).
2. `deps/libscript/src/vm/jit/graph_emit.cpp:1555,2625`: mask `n.aux & 255` and emit `and w17, w17, #0x1f` when `n.aux & 256` (mirroring `NOp::IsCls`).
3. `deps/libscript/src/vm/jit/graph_opt.cpp:1552`: accept masked `CkCls` matching the base class.
4. `deps/libscript/src/vm/builtins_array.cpp:1628,2606,2655`: use `isArray(v)`, drop redundant `cls() == ObjClass::Array`, lower `kScriptFrom` from `8` to `4`.

### - [ ] Task 10.3: Template Literals, `partOf` Slices, Promises, RegExp & Lazy `Intl`
1. `deps/libscript/src/vm/jit/graph_lower.cpp:6154`: lower `Op::StrCat` (`in.c == 2` for `Str`/`Num` combos, `in.c == 3..8` via single-allocation `graphStrCat3`/`graphStrCat4`) without `NOp::Generic`.
2. `deps/libscript/src/vm/parts.hpp:66`: lower `partOf`'s `textOnce` atom-interning threshold from `kInternedLength` (`32`) to `8`.
3. `deps/libscript/src/vm/jit/graph_lower.cpp`: verify `Op::PromiseNew` and `graphOwnNames` fast paths (avoid `NOp::Generic` spill when executor is a known `JSFunction`).
4. `deps/libscript/src/vm/builtins_regexp.cpp`: cache scratch `regex::Matcher` on `VM` instead of TLS lookup.
5. `deps/libscript/src/vm/intl/intl.js` & `src/vm/intl/natives.cpp`: only resolve `hourCycle` when an hour field/`timeStyle`/`hc` is active, cache `UDateTimePatternGenerator*` for the last 4 locales, and resolve ICU `dlsym` symbols lazily per service group.

**Phase 10 Exit Gate:** `libscript` full CTest suite green in Release, `pechka` JS + ASan/UBSan suites green, and faster `array_callbacks`, `small_ops`, `Intl`, and `acorn` timings.

---

## Phase 11: Runtime Speed Polish (Compression, `node:http`, Bundler & Startup)

### - [ ] Task 11.1: Zero-Copy Sync Zip & Faster `Deflater`/`Inflater`/Parallel CRC32
1. `js/bun/bun.js`: pass `Uint8Array`/`Buffer`/`ArrayBuffer` straight to `native.zip.*` without wrapping in `new Uint8Array(...)`.
2. `src/native/deflate.cpp`: skip 64 KB window `memcpy` when `window.empty()` (single-chunk input).
3. `src/native/inflate.cpp`: drop `[[unlikely]]` on `length > kCopy`, and avoid 64-bit division `made / distance * distance` for short overlaps.
4. `src/native/natives_zip.cpp`: parallelize `zip::crc32` via `computePool()` + `crc32Combine` for `gunzip` outputs `>= 2 MiB`.

### - [ ] Task 11.2: `node:http` JSON Fast Path, `URL`/`encodeInto` Without `kNeedsArgs`, `stat`-Free Bundler & Startup `hasStartFiles`
1. `js/node/http.js`: lazy `this._chunks = null` / `this._held = null`, fast-path `'HTTP/1.1 200 OK\r\n'`, inline charCode header-value validation loop.
2. `js/web/url.js` & `js/web/misc.js`: replace `arguments.length` check with private `kMissing` sentinel default parameter (preserving WebIDL `.length`).
3. `src/native/bundle_graph.cpp`: eliminate `::stat` under `queueMutex_` and dispatch workers on `computePool()`.
4. `src/native/natives_core.cpp` & `js/internal/bootstrap.js`: add single C++ `native.hasStartFiles()` check to skip 9 JS `stat()` calls on startup.

**Phase 11 Exit Gate:** Full `pechka` Release & ASan/UBSan test suites (`pechka_unit_tests`, `run_js_tests.sh`, `run_serve_test.sh`, `run_compile_test.sh`), `bench/vs_bun/compression.mjs`, and `bench/check/run.py` all green with documented deltas.

---

## Final Release Verification Matrix (Run Before Closing the Epic)

Every item below must pass and be recorded in `PROGRESS.md`:

- [ ] **All unit & integration tests pass:** `ctest` (unit, all `tests/js/*.mjs`, `run_serve_test.sh`, `run_compile_test.sh`), `tests/services/run.sh` (Redis 7, Postgres 15, MinIO S3), `tests/ffi/run.sh`, `tests/secrets/run.sh`.
- [ ] **Sanitizer clean:** Zero errors under `-fsanitize=address,undefined` across `ctest` and `tests/services/run.sh`.
- [ ] **Memory soak tests flat:**
  - `tests/soak/soak_large_buffers.mjs` RSS <= **18 MB** after 7 GB of compression & file I/O.
  - `tests/soak/soak_serve.mjs` C++ `mallocUsed` flat across 600 rounds (zero upward drift).
  - `tests/soak/soak_sqlite.mjs` RSS flat across 24 rounds.
- [ ] **Target Memory & Size Benchmarks Achieved:**
  - `bench/clients/redis_pipeline.mjs` (100k pipelined commands): Peak RSS **< 48 MB** (down from 68 MB, ahead of Bun 1.5.0's 52 MB).
  - `bench/clients/sql_parallel.mjs` (20k concurrent Postgres queries): Peak RSS **<= 52 MB** (down from 74–81 MB).
  - `pechka install` (213-package fixture): Empty-cache peak RSS **<= 42 MB** (down from 62 MB); cached no-lockfile RSS **<= 20 MB** (down from 32 MB).
  - `Bun.mmap` on a 128 MiB file: **< 2 MB** anonymous heap growth (down from 256 MiB).
  - Multi-worker compression (8 Workers each running `gzipSync` / `zstdCompressSync`): **< 45 MB** resident after idle trim (down from > 150 MB of pinned `thread_local` workspaces).
  - Stripped executable & `pechka build --compile` outputs reduced by **2.8–9.0 MB** with zero throughput regressions on `bench/vs_bun/run.sh` and `bench/serve/run.sh`.
  - `bench/check/run.py` (1,000 modules): Peak RSS and wall time materially improved vs `196 MB / 144 ms` baseline; 1-line check down from `35 MB / 10.1 ms`.
  - `tests/soak/soak_large_buffers.mjs` (macOS): Kept RSS delta after `Bun.gc(true)` **< 8 MB** (down from ~82 MB).
  - `Intl` first-use (`NumberFormat`, `DateTimeFormat`), `Array.prototype.map`/`filter`, template literals, and 32 MB `gunzipSync` all verified faster with zero correctness regressions.
