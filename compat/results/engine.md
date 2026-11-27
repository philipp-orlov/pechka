# Engine feature probe (T0-01)

Run on 2026-11-27: `compat/probe/run.sh <runtime>`. "libscript" is the engine's tool at libscript HEAD with this
work's engine changes; "pechka" is the runtime, with its polyfills (`js/internal/polyfills.js`).

| Probe | libscript | pechka | Owner of a FAIL |
|---|---|---|---|
| private_fields, static_block, new_target, accessors, getter_on_class | PASS | PASS | |
| async_function, async_generator, for_await, symbol_async_iterator | PASS | PASS | |
| labels, tagged_template, optional_chain, bigint, proxy_reflect | PASS | PASS | |
| iterator_helpers, toSorted, object_groupBy, object_hasOwn, promise_withResolvers | PASS | PASS | |
| error_cause, aggregate_error, error_stack_format, error_message_props | PASS | PASS | |
| captureStackTrace, stackTraceLimit | PASS (added by T0-06) | PASS | |
| queueMicrotask, weakref, finalization_registry (constructs) | PASS | PASS | R8: never calls back |
| atomics_wait, date_iso, json_reviver, function_toString | PASS | PASS | |
| regexp_named_groups, regexp_lookbehind, regexp_v_flag, regexp_d_flag | PASS | PASS | |
| string_wellformed, sparse_array, weakmap_symbols, globalThis, top_level_this | PASS | PASS | |
| array_buffer_resizable, array_buffer_transfer | PASS | PASS | |
| hashbang2 (`#!` line) | PASS (added 2026-11-27) | PASS | |
| deep_recursion (5,000 frames) | FAIL at the tool's default of 512 frames | PASS (10,000 frames, T0-05) | |
| array_fromAsync | FAIL | PASS (polyfill) | engine card later; polyfill meanwhile |
| set_methods | FAIL | PASS (polyfill) | engine card later; polyfill meanwhile |
| structuredClone | FAIL (not defined, although the docs say it is) | PASS (`js/web/misc.js`) | T4-09 |
| symbol_dispose | FAIL | PASS (polyfill: the symbols only) | |
| using | FAIL (syntax) | FAIL | new card T0-17: `using` and `await using` in the parser |
| toLocaleString | FAIL | PASS (en-US polyfill) | T4-12 |
| localeCompare | FAIL (code unit order) | FAIL | T4-12 (Intl.Collator) |
| normalize | FAIL (no change) | FAIL | new card T0-18: `String.prototype.normalize` tables |
| intl_datetime, intl_number | FAIL (no `Intl`) | FAIL | T4-12 |
| prepareStackTrace | FAIL | PASS through `Error.captureStackTrace` (polyfill, for depd) | T0-06 step 4 |
| with_statement | PASS (added 2026-11-27, d6d70d0) | PASS | |
| jsx (`.jsx`, `.tsx`) | PASS (added 2026-11-27, T0-11) | PASS | |
| async context (AsyncLocalStorage across `await`) | PASS (added 2026-11-27: `Context::asyncContext`) | PASS | |
| regexp `\p{RGI_Emoji}` (properties of strings, v flag) | FAIL | FAIL | new card T0-21 |
| decorators_ts, class_accessor_keyword | not probed | not probed | T3-03b |

Also found while building, not probes:

- `Function.prototype[Symbol.hasInstance]` does not exist (`instanceof` works). Node's streams call it. Engine card
  later; node/stream.js walks the prototype chain itself.

- A C++ `Error(OutOfMemory, "array too large")` from `JSArray::reserve` leaves the VM as a C++ exception, not as a
  JavaScript `RangeError` a program can catch. Seen through a loop in pechka's loader (fixed there). Engine card later.
