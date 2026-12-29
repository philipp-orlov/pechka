// (func (export "add") (param i32 i32) (result i32) ...)
const bytes = Uint8Array.fromHex(
  "0061736d0100000001070160027f7f017f030201000707010361646400000a09010700200020016a0b",
);

const { instance } = await WebAssembly.instantiate(bytes);
const add = instance.exports.add as (a: number, b: number) => number;
console.log(add(19, 23));
