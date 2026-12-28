// Exceptions between WebAssembly and JavaScript: WebAssembly.Tag, Exception and JSTag.
/*
(module
  (type $one (func (param i32 externref)))
  (import "env" "f" (func $f (param i32) (result i32)))
  (import "env" "tag" (tag $t (param i32 externref)))
  (import "env" "js" (tag $js (param externref)))
  (tag $own (export "own") (param f64))
  (func (export "throw") (param i32 externref) (throw $t (local.get 0) (local.get 1)))
  (func (export "throwOwn") (param f64) (throw $own (local.get 0)))
  (func (export "throwJs") (param externref) (throw $js (local.get 0)))
  (func (export "pass") (param i32) (result i32) (call $f (local.get 0)))
  ;; what `f` does: 1000 + its result, the number of a $t, 2000 for another exception of JavaScript's, 3000 for the rest
  (func (export "catch") (param i32) (result i32) (local $e externref)
    (block $all
      (block $h2 (result externref)
        (block $h1 (result i32 externref)
          (try_table (catch $t $h1) (catch $js $h2) (catch_all $all)
            (return (i32.add (i32.const 1000) (call $f (local.get 0)))))
          (unreachable))
        (drop) (return))
      (drop) (return (i32.const 2000)))
    (i32.const 3000))
  (func (export "value") (param i32) (result externref)
    (block $h (result externref)
      (try_table (catch $js $h) (drop (call $f (local.get 0))))
      (ref.null extern)))
  (func (export "again") (param i32) (result i32)
    (block $h (result exnref)
      (try_table (catch_all_ref $h) (return (call $f (local.get 0))))
      (unreachable))
    (throw_ref))
)
*/
const bytes = Uint8Array.from(atob('AGFzbQEAAAABHQZgAn9vAGABfwF/YAFvAGABfABgAX8Bb2AAAn9vAh4DA2VudgFmAAEDZW52A3RhZwQAAANlbnYCanMEAAIDCAcAAwIBAQQBDQMBAAMH' +
  'QwgDb3duBAIFdGhyb3cAAQh0aHJvd093bgACB3Rocm93SnMAAwRwYXNzAAQFY2F0Y2gABQV2YWx1ZQAGBWFnYWluAAcKdAcIACAAIAEIAAsGACAACAIL' +
  'BgAgAAgBCwYAIAAQAAstAQFvAkACbwIFH0ADAAAAAAEBAgJB6AcgABAAag8LAAsaDwsaQdAPDwtBuBcLEwACbx9AAQABACAAEAAaC9BvCwsSAAJpH0AB' +
  'AwAgABAADwsACwoL'), (c) => c.charCodeAt(0));

const { Tag, Exception, JSTag } = WebAssembly;
const tag = new Tag({ parameters: ['i32', 'externref'] });
let act;
const { exports: x } = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { f: (n) => act(n), tag, js: JSTag } });
const caught = (f) => {
  try {
    return f();
  } catch (e) {
    return e;
  }
};
const o = { n: 1 };
let e = caught(() => x.throw(7, o));
console.log(e instanceof Exception, e.is(tag), e.is(x.own), e.getArg(tag, 0), e.getArg(tag, 1) === o, e.stack);
console.log(caught(() => e.getArg(x.own, 0)).name, caught(() => e.getArg(tag, 2)).name, caught(() => new Exception(JSTag, [1])).name);
e = caught(() => x.throwOwn(1.5));
console.log(e.is(x.own), e.getArg(x.own, 0), x.own instanceof Tag);
console.log(caught(() => x.throwJs(o)) === o, caught(() => x.throwJs('text')));
// What JavaScript throws goes through a program that does not catch it as it is.
const error = new RangeError('mine');
act = () => { throw error; };
console.log(caught(() => x.pass(1)) === error, x.catch(1), x.value(1) === error, caught(() => x.again(1)) === error);
act = () => { throw 'text'; };
console.log(caught(() => x.pass(1)), x.catch(1), x.value(1), caught(() => x.again(1)));
// Exceptions made here, and ones of the program that JavaScript throws again.
const mine = new Exception(tag, [42, null]);
act = () => { throw mine; };
console.log(caught(() => x.pass(1)) === mine, x.catch(1), caught(() => x.value(1)) === mine, caught(() => x.again(1)) === mine);
act = (n) => x.throw(n, null);
console.log(x.catch(5), caught(() => x.pass(6)).getArg(tag, 0), caught(() => x.again(7)).getArg(tag, 0));
act = () => x.throwOwn(2.5);
console.log(x.catch(5), caught(() => x.again(7)).getArg(x.own, 0));
act = (n) => (n ? x.catch(n - 1) : 1);
console.log(x.catch(0), x.catch(5));
// A trap is no exception that a program catches.
act = () => { throw new WebAssembly.RuntimeError('trap'); };
console.log(x.catch(1));
act = (n) => n;
let sum = 0;
for (let i = 0; i < 20000; i++) {
  act = i & 1 ? (n) => n : () => { throw i & 2 ? mine : o; };
  sum += x.catch(i);
}
console.log(sum);
console.log(WebAssembly.Module.imports(new WebAssembly.Module(bytes)).map((i) => i.kind).join(), WebAssembly.Module.exports(new WebAssembly.Module(bytes))[0].kind);
console.log(caught(() => new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { f: act, tag: {}, js: JSTag } })).name,
  caught(() => new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: { f: act, tag: JSTag, js: JSTag } })).name);
