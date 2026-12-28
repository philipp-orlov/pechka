// The functions of wasm:js-string and the string constants that the engine gives a program (compile options).
/*
(module
  (type $chars (array (mut i16)))
  (import "wasm:js-string" "cast" (func $cast (param externref) (result (ref extern))))
  (import "wasm:js-string" "test" (func $test (param externref) (result i32)))
  (import "wasm:js-string" "fromCharCodeArray" (func $from (param (ref null $chars) i32 i32) (result (ref extern))))
  (import "wasm:js-string" "intoCharCodeArray" (func $into (param externref (ref null $chars) i32) (result i32)))
  (import "wasm:js-string" "fromCharCode" (func $code (param i32) (result (ref extern))))
  (import "wasm:js-string" "fromCodePoint" (func $point (param i32) (result (ref extern))))
  (import "wasm:js-string" "charCodeAt" (func $at (param externref i32) (result i32)))
  (import "wasm:js-string" "codePointAt" (func $pointAt (param externref i32) (result i32)))
  (import "wasm:js-string" "length" (func $length (param externref) (result i32)))
  (import "wasm:js-string" "concat" (func $concat (param externref externref) (result (ref extern))))
  (import "wasm:js-string" "substring" (func $sub (param externref i32 i32) (result (ref extern))))
  (import "wasm:js-string" "equals" (func $equals (param externref externref) (result i32)))
  (import "wasm:js-string" "compare" (func $compare (param externref externref) (result i32)))
  (import "'" "hello, " (global $hello externref))
  (import "'" "\c3\a9" (global $e (ref extern)))
  (export "cast" (func $cast)) (export "test" (func $test)) (export "fromCharCode" (func $code))
  (export "fromCodePoint" (func $point)) (export "charCodeAt" (func $at)) (export "codePointAt" (func $pointAt))
  (export "length" (func $length)) (export "concat" (func $concat)) (export "substring" (func $sub))
  (export "equals" (func $equals)) (export "compare" (func $compare))
  (func (export "hello") (param externref) (result externref) (call $concat (global.get $hello) (call $concat (local.get 0) (global.get $e))))
  (func (export "reverse") (param $s externref) (result externref) (local $a (ref null $chars)) (local $i i32) (local $j i32) (local $c i32)
    (local.set $a (array.new_default $chars (call $length (local.get $s))))
    (local.set $j (call $into (local.get $s) (local.get $a) (i32.const 0)))
    (block $end (loop $again
      (local.set $j (i32.sub (local.get $j) (i32.const 1)))
      (br_if $end (i32.ge_s (local.get $i) (local.get $j)))
      (local.set $c (array.get_u $chars (local.get $a) (local.get $i)))
      (array.set $chars (local.get $a) (local.get $i) (array.get_u $chars (local.get $a) (local.get $j)))
      (array.set $chars (local.get $a) (local.get $j) (local.get $c))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $again)))
    (call $from (local.get $a) (i32.const 0) (array.len (local.get $a))))
  (func (export "build") (param $n i32) (result externref) (local $s externref)
    (local.set $s (global.get $hello))
    (loop $again
      (local.set $s (call $concat (call $sub (local.get $s) (i32.const 1) (i32.const 40)) (call $code (i32.add (i32.const 97) (i32.rem_u (local.get $n) (i32.const 26))))))
      (br_if $again (local.tee $n (i32.sub (local.get $n) (i32.const 1)))))
    (local.get $s))
)
*/
const bytes = Uint8Array.from(atob('AGFzbQEAAAABSwxedwFgAW8BZG9gAW8Bf2ADYwB/fwFkb2ADb2MAfwF/YAF/AWRvYAJvfwF/YAJvbwFkb2ADb39/AWRvYAJvbwF/YAFvAW9gAX8BbwL7' +
  'Ag8Od2FzbTpqcy1zdHJpbmcEY2FzdAABDndhc206anMtc3RyaW5nBHRlc3QAAg53YXNtOmpzLXN0cmluZxFmcm9tQ2hhckNvZGVBcnJheQADDndhc206' +
  'anMtc3RyaW5nEWludG9DaGFyQ29kZUFycmF5AAQOd2FzbTpqcy1zdHJpbmcMZnJvbUNoYXJDb2RlAAUOd2FzbTpqcy1zdHJpbmcNZnJvbUNvZGVQb2lu' +
  'dAAFDndhc206anMtc3RyaW5nCmNoYXJDb2RlQXQABg53YXNtOmpzLXN0cmluZwtjb2RlUG9pbnRBdAAGDndhc206anMtc3RyaW5nBmxlbmd0aAACDndh' +
  'c206anMtc3RyaW5nBmNvbmNhdAAHDndhc206anMtc3RyaW5nCXN1YnN0cmluZwAIDndhc206anMtc3RyaW5nBmVxdWFscwAJDndhc206anMtc3RyaW5n' +
  'B2NvbXBhcmUACQEnB2hlbGxvLCADbwABJwLDqQNkbwADBAMKCgsHlAEOBGNhc3QAAAR0ZXN0AAEMZnJvbUNoYXJDb2RlAAQNZnJvbUNvZGVQb2ludAAF' +
  'CmNoYXJDb2RlQXQABgtjb2RlUG9pbnRBdAAHBmxlbmd0aAAIBmNvbmNhdAAJCXN1YnN0cmluZwAKBmVxdWFscwALB2NvbXBhcmUADAVoZWxsbwANB3Jl' +
  'dmVyc2UADgVidWlsZAAPCp4BAwwAIwAgACMBEAkQCQthAgFjAAN/IAAQCPsHACEBIAAgAUEAEAMhAwJAA0AgA0EBayEDIAIgA04NASABIAL7DQAhBCAB' +
  'IAIgASAD+w0A+w4AIAEgAyAE+w4AIAJBAWohAgwACwsgAUEAIAH7DxACCy0BAW8jACEBA0AgAUEBQSgQCkHhACAAQRpwahAEEAkhASAAQQFrIgANAAsg' +
  'AQs='), (c) => c.charCodeAt(0));

const threw = (f) => {
  try {
    return f();
  } catch (e) {
    return e.name;
  }
};
const options = { builtins: ['js-string'], importedStringConstants: "'" };
const module = new WebAssembly.Module(bytes, options);
console.log(WebAssembly.Module.imports(module).length, WebAssembly.Module.imports(new WebAssembly.Module(bytes)).length);
const { exports: x } = new WebAssembly.Instance(module, {});
const { instance } = await WebAssembly.instantiate(bytes, {}, options);
console.log(x.hello('w\u00f6rld '), instance.exports.hello('\u{1F600}'), x.reverse('abcdef'), x.reverse('\u4e00\u4e01x'), x.reverse(''));
console.log(x.cast('s'), threw(() => x.cast(1)), threw(() => x.cast(null)), x.test('s'), x.test(''), x.test(1), x.test(null), x.test({}));
console.log(x.fromCharCode(65), x.fromCharCode(0x10041), x.fromCodePoint(0x1f600), x.fromCodePoint(0xe9), threw(() => x.fromCodePoint(0x110000)));
console.log(x.charCodeAt('abc', 1), x.charCodeAt('\u4e00', 0), threw(() => x.charCodeAt('abc', 3)), threw(() => x.charCodeAt('abc', -1)));
console.log(x.codePointAt('a\u{1F600}', 1), x.codePointAt('a\u{1F600}', 2), x.codePointAt('\ud83d', 0), threw(() => x.codePointAt('', 0)));
console.log(x.length('abc'), x.length(''), threw(() => x.length(null)), x.concat('a', '\u4e00'), threw(() => x.concat('a', null)));
console.log([x.substring('abcdef', 1, 3), x.substring('abcdef', 4, 100), x.substring('abcdef', 3, 2), x.substring('abcdef', 7, 9), x.substring('\u4e00bc', 0, 2)]);
console.log(x.equals('a', 'a'), x.equals('a', 'b'), x.equals('ab', 'a' + 'b'), x.equals(null, null), x.equals('a', null), threw(() => x.equals(1, null)));
console.log(x.compare('a', 'b'), x.compare('b', 'a'), x.compare('a', 'a'), x.compare('a', 'ab'), x.compare('\uffff', '\u{1F600}'), threw(() => x.compare('a', null)));
console.log(x.build(100000));
// Without the options the imports are the program's own.
const own = { 'wasm:js-string': { cast: 1 } };
console.log(threw(() => new WebAssembly.Instance(new WebAssembly.Module(bytes), own)), WebAssembly.validate(bytes), WebAssembly.validate(bytes, options));
