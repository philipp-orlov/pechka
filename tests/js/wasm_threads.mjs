// A shared memory: the atomic operations, its buffer, waiting, growing.
/*
(module
  (import "env" "memory" (memory 1 4 shared))
  (func (export "add") (param i32 i32) (result i32) (i32.atomic.rmw.add (local.get 0) (local.get 1)))
  (func (export "count") (param $at i32) (param $n i32)
    (loop $l
      (drop (i32.atomic.rmw.add (local.get $at) (i32.const 1)))
      (br_if $l (local.tee $n (i32.sub (local.get $n) (i32.const 1))))))
  (func (export "countShort") (param $at i32) (param $n i32) (local $old i32)
    (loop $l
      (loop $again
        (local.set $old (i32.atomic.load16_u (local.get $at)))
        (br_if $again (i32.ne (local.get $old)
          (i32.atomic.rmw16.cmpxchg_u (local.get $at) (local.get $old) (i32.add (local.get $old) (i32.const 1))))))
      (br_if $l (local.tee $n (i32.sub (local.get $n) (i32.const 1))))))
  (func (export "lock") (param $at i32)
    (block $done
      (loop $l
        (br_if $done (i32.eqz (i32.atomic.rmw.cmpxchg (local.get $at) (i32.const 0) (i32.const 1))))
        (drop (memory.atomic.wait32 (local.get $at) (i32.const 1) (i64.const -1)))
        (br $l))))
  (func (export "unlock") (param $at i32)
    (i32.atomic.store (local.get $at) (i32.const 0))
    (drop (memory.atomic.notify (local.get $at) (i32.const 1))))
  (func (export "wait") (param i32 i32 i64) (result i32) (memory.atomic.wait32 (local.get 0) (local.get 1) (local.get 2)))
  (func (export "notify") (param i32 i32) (result i32) (memory.atomic.notify (local.get 0) (local.get 1)))
  (func (export "load64") (param i32) (result i64) (i64.atomic.load (local.get 0)))
  (func (export "grow") (param i32) (result i32) (memory.grow (local.get 0)))
  (func (export "load") (param i32) (result i32) (i32.load (local.get 0))))
*/
const bytes = Uint8Array.from(atob('AGFzbQEAAAABIQZgAn9/AX9gAn9/AGABfwBgA39/fgF/YAF/AX5gAX8BfwIQAQNlbnYGbWVtb3J5AgMBBAMLCgABAQICAwAEBQUHUwoDYWRkAAAFY291' +
  'bnQAAQpjb3VudFNob3J0AAIEbG9jawADBnVubG9jawAEBHdhaXQABQZub3RpZnkABgZsb2FkNjQABwRncm93AAgEbG9hZAAJCrkBCgoAIAAgAf4eAgAL' +
  'FwADQCAAQQH+HgIAGiABQQFrIgENAAsLLQEBfwNAA0AgAP4TAQAhAiACIAAgAiACQQFq/ksBAEcNAAsgAUEBayIBDQALCyIAAkADQCAAQQBBAf5IAgBF' +
  'DQEgAEEBQn/+AQIAGgwACwsLEwAgAEEA/hcCACAAQQH+AAIAGgsMACAAIAEgAv4BAgALCgAgACAB/gACAAsIACAA/hEDAAsGACAAQAALBwAgACgCAAs=' +
  ''), (c) => c.charCodeAt(0));

const threw = (f) => {
  try {
    return f();
  } catch (e) {
    return e.name;
  }
};
const compiled = new WebAssembly.Module(bytes);
const memory = new WebAssembly.Memory({ initial: 1, maximum: 4, shared: true });
const { exports: x } = new WebAssembly.Instance(compiled, { env: { memory } });
const { buffer } = memory;
console.log(buffer instanceof SharedArrayBuffer, Object.isFrozen(buffer), buffer.byteLength, memory.buffer === buffer);
console.log(threw(() => new WebAssembly.Memory({ initial: 1, shared: true })), threw(() => new WebAssembly.Instance(compiled, { env: { memory: new WebAssembly.Memory({ initial: 1, maximum: 4 }) } })));
console.log(threw(() => x.add(2, 1)), threw(() => x.add(65536, 1)), threw(() => x.load64(4)), x.wait(32, 1, -1n), x.wait(32, 0, 1000n), x.notify(32, 1));
x.count(0, 20000);
x.countShort(8, 80000);
x.lock(16);
x.unlock(16);
const ints = new Int32Array(buffer);
console.log(x.add(0, 5), ints[0], new Uint16Array(buffer)[4], ints[2], ints[4], Atomics.add(ints, 0, 1), x.add(0, 0));
console.log(memory.grow(1), buffer.byteLength, memory.buffer.byteLength, memory.buffer !== buffer, x.load(65536), new Int32Array(memory.buffer)[0], threw(() => memory.grow(3)));
