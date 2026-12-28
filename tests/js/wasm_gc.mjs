// Structures, arrays and small integers of WebAssembly: they go to JavaScript and back as the same object, they live while
// something has them, and what an externref in one refers to lives as long.
/*
(module
  (type $point (struct (field (mut i32)) (field (mut externref)) (field (mut anyref))))
  (type $chars (array (mut i16)))
  (type $list (array (mut (ref null $point))))
  (type $fn (func (param i32) (result i32)))
  (type $box (struct (field (ref $fn))))
  (import "env" "f" (func $f (type $fn)))
  (global $kept (export "kept") (mut anyref) (ref.null any))
  (table $t (export "table") 4 anyref)
  (elem declare func $f $twice)
  (func $twice (type $fn) (i32.mul (local.get 0) (i32.const 2)))
  (func (export "point") (param i32 externref anyref) (result (ref $point))
    (struct.new $point (local.get 0) (local.get 1) (local.get 2)))
  (func (export "x") (param (ref null $point)) (result i32) (struct.get $point 0 (local.get 0)))
  (func (export "label") (param (ref $point)) (result externref) (struct.get $point 1 (local.get 0)))
  (func (export "next") (param (ref $point)) (result anyref) (struct.get $point 2 (local.get 0)))
  (func (export "setX") (param (ref $point) i32) (struct.set $point 0 (local.get 0) (local.get 1)))
  (func (export "same") (param anyref) (result anyref) (local.get 0))
  (func (export "small") (param i32) (result i31ref) (ref.i31 (local.get 0)))
  (func (export "extern") (param anyref) (result externref) (extern.convert_any (local.get 0)))
  (func (export "any") (param externref) (result anyref) (any.convert_extern (local.get 0)))
  (func (export "isPoint") (param anyref) (result i32) (ref.test (ref $point) (local.get 0)))
  (func (export "asPoint") (param anyref) (result (ref $point)) (ref.cast (ref $point) (local.get 0)))
  (func (export "box") (param i32) (result (ref $box))
    (if (result (ref $box)) (local.get 0) (then (struct.new $box (ref.func $f))) (else (struct.new $box (ref.func $twice)))))
  (func (export "callBox") (param (ref $box) i32) (result i32)
    (call_ref $fn (local.get 1) (struct.get $box 0 (local.get 0))))
  (func (export "chain") (param $n i32) (param $label externref) (result (ref null $point)) (local $head (ref null $point))
    (loop $again
      (local.set $head (struct.new $point (local.get $n) (local.get $label) (local.get $head)))
      (br_if $again (local.tee $n (i32.sub (local.get $n) (i32.const 1)))))
    (local.get $head))
  (func (export "sum") (param $p (ref null $point)) (result i32) (local $s i32)
    (block $end
      (loop $again
        (local.set $s (i32.add (local.get $s) (struct.get $point 0 (br_on_null $end (local.get $p)))))
        (local.set $p (ref.cast (ref null $point) (struct.get $point 2 (local.get $p))))
        (br $again)))
    (local.get $s))
  (func (export "churn") (param $n i32) (result i32) (local $l (ref null $list)) (local $i i32) (local $s i32)
    (local.set $l (array.new_default $list (i32.const 1000)))
    (loop $again
      (array.set $list (local.get $l) (i32.rem_u (local.get $i) (i32.const 1000))
        (struct.new $point (local.get $i) (ref.null extern) (array.new_default $chars (i32.and (local.get $i) (i32.const 63)))))
      (br_if $again (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1))) (local.get $n))))
    (local.set $i (i32.const 0))
    (loop $again
      (local.set $s (i32.add (local.get $s) (struct.get $point 0 (array.get $list (local.get $l) (local.get $i)))))
      (br_if $again (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1))) (i32.const 1000))))
    (local.get $s))
)
*/
const bytes = Uint8Array.from(atob('AGFzbQEAAAABbRNfA38BbwFuAV53AV5jAAFgAX8Bf18BZAMAYAN/b24BZABgAWMAAX9gAWQAAW9gAWQAAW5gAmQAfwBgAW4BbmABfwFsYAFuAW9gAW8B' +
  'bmABbgF/YAFuAWQAYAF/AWQEYAJkBH8Bf2ACf28BYwACCQEDZW52AWYAAwMSEQMFBgcICQoLDA0ODxAREgYDBAQBbgAEBgYBbgHQbgsHigESBGtlcHQD' +
  'AAV0YWJsZQEABXBvaW50AAIBeAADBWxhYmVsAAQEbmV4dAAFBHNldFgABgRzYW1lAAcFc21hbGwACAZleHRlcm4ACQNhbnkACgdpc1BvaW50AAsHYXNQ' +
  'b2ludAAMA2JveAANB2NhbGxCb3gADgVjaGFpbgAPA3N1bQAQBWNodXJuABEJBgEDAAIAAQqrAhEHACAAQQJsCwsAIAAgASAC+wAACwgAIAD7AgAACwgA' +
  'IAD7AgABCwgAIAD7AgACCwoAIAAgAfsFAAALBAAgAAsGACAA+xwLBgAgAPsbCwYAIAD7GgsHACAA+xQACwcAIAD7FgALEwAgAARkBNIA+wAEBdIB+wAE' +
  'CwsMACABIAD7AgQAFAMLHgEBYwADQCAAIAEgAvsAACECIABBAWsiAA0ACyACCyYBAX8CQANAIAEgANUB+wIAAGohASAA+wIAAvsXACEADAALCyABC14C' +
  'AWMCAn9B6Af7BwIhAQNAIAEgAkHoB3AgAtBvIAJBP3H7BwH7AAD7DgIgAkEBaiICIABJDQALQQAhAgNAIAMgASAC+wsC+wIAAGohAyACQQFqIgJB6AdJ' +
  'DQALIAML'), (c) => c.charCodeAt(0));

const { exports: x } = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { f: (n) => n + 1000 } });
const threw = (f) => {
  try {
    return f();
  } catch (e) {
    return e.name;
  }
};
const o = { n: 1 };
const p = x.point(7, o, 5);
console.log(typeof p, x.x(p), x.label(p) === o, x.next(p), x.same(p) === p, x.isPoint(p), x.asPoint(p) === p);
console.log(Object.getPrototypeOf(p), Object.keys(p).length, p.x, threw(() => { 'use strict'; p.x = 1; }));
x.setX(p, -3);
console.log(x.x(p), x.next(x.point(1, null, p)) === p);
console.log(x.small(5), x.small(-(2 ** 30)), x.small(2 ** 30), x.small(null >>> 0));
console.log(x.same(null), x.same(12), x.same(2 ** 40), x.same(1.5), x.same('text'), x.same(o) === o, x.same(undefined), x.same(-0));
console.log(x.extern(p) === p, x.any(p) === p, x.any(p) === x.extern(x.same(p)), x.any('s'), x.extern(9));
console.log(x.isPoint(3), x.isPoint(null), x.isPoint(o), x.isPoint('s'));
console.log(threw(() => x.asPoint(3)), threw(() => x.asPoint(null)), threw(() => x.x(null)), threw(() => x.x({})), threw(() => x.label(null)));
x.table.set(0, p);
x.table.set(1, 'one');
x.table.set(2, 2);
console.log(x.table.get(0) === p, x.table.get(1), x.table.get(2), x.table.get(3));
x.kept.value = p;
console.log(x.kept.value === p, x.x(x.kept.value));
console.log(x.callBox(x.box(1), 5), x.callBox(x.box(0), 5));
// A list outlives many collections, also with labels that only it has.
const list = x.chain(20000, { label: 'kept' });
x.kept.value = x.chain(1000, 'text');
x.table.set(3, x.box(1));
for (let i = 0; i < 40; i++) x.churn(100000);
console.log(x.sum(list), x.label(list).label, x.sum(x.kept.value), x.label(x.kept.value), x.callBox(x.table.get(3), 1), x.churn(5000));
// What nothing has goes: labels of objects that are garbage do not pile up.
let gone = 0;
const seen = new FinalizationRegistry(() => gone++);
for (let i = 0; i < 2000; i++) {
  const label = { i };
  seen.register(label, i);
  x.chain(1000, label);
}
for (let i = 0; i < 20 && !gone; i++) {
  x.churn(200000);
  globalThis.gc?.();
  globalThis.Bun?.gc(true);
  await new Promise((r) => setTimeout(r, 1));
}
console.log(x.sum(list), x.label(list).label, gone > 0, seen.unregister(o));
