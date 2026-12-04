// node:util/types: what kind of object a value is, without calling into it.
'use strict';

const toStr = Object.prototype.toString;
const tag = (v) => toStr.call(v);
const fnToString = Function.prototype.toString;
const AsyncFunction = (async () => {}).constructor;
const GeneratorFunction = function* () {}.constructor;
const AsyncGeneratorFunction = async function* () {}.constructor;
const TypedArray = Object.getPrototypeOf(Uint8Array);

function isTypedArrayOf(v, name) { return ArrayBuffer.isView(v) && !(v instanceof DataView) && v[Symbol.toStringTag] === name; }

module.exports = {
    isAnyArrayBuffer: (v) => v instanceof ArrayBuffer || tag(v) === '[object SharedArrayBuffer]',
    isArrayBuffer: (v) => v instanceof ArrayBuffer,
    isSharedArrayBuffer: (v) => tag(v) === '[object SharedArrayBuffer]',
    isArrayBufferView: (v) => ArrayBuffer.isView(v),
    isTypedArray: (v) => v instanceof TypedArray,
    isUint8Array: (v) => isTypedArrayOf(v, 'Uint8Array'),
    isUint8ClampedArray: (v) => isTypedArrayOf(v, 'Uint8ClampedArray'),
    isUint16Array: (v) => isTypedArrayOf(v, 'Uint16Array'),
    isUint32Array: (v) => isTypedArrayOf(v, 'Uint32Array'),
    isInt8Array: (v) => isTypedArrayOf(v, 'Int8Array'),
    isInt16Array: (v) => isTypedArrayOf(v, 'Int16Array'),
    isInt32Array: (v) => isTypedArrayOf(v, 'Int32Array'),
    isFloat16Array: (v) => isTypedArrayOf(v, 'Float16Array'),
    isFloat32Array: (v) => isTypedArrayOf(v, 'Float32Array'),
    isFloat64Array: (v) => isTypedArrayOf(v, 'Float64Array'),
    isBigInt64Array: (v) => isTypedArrayOf(v, 'BigInt64Array'),
    isBigUint64Array: (v) => isTypedArrayOf(v, 'BigUint64Array'),
    isDataView: (v) => v instanceof DataView,
    isDate: (v) => v instanceof Date,
    isRegExp: (v) => v instanceof RegExp,
    isMap: (v) => v instanceof Map,
    isSet: (v) => v instanceof Set,
    isWeakMap: (v) => v instanceof WeakMap,
    isWeakSet: (v) => v instanceof WeakSet,
    isMapIterator: (v) => tag(v) === '[object Map Iterator]',
    isSetIterator: (v) => tag(v) === '[object Set Iterator]',
    isPromise: (v) => native.promiseState(v) !== undefined,
    isProxy: (v) => native.isProxy(v),
    isNativeError: (v) => v instanceof Error,
    isAsyncFunction: (v) => typeof v === 'function' && (v instanceof AsyncFunction || v instanceof AsyncGeneratorFunction),
    isGeneratorFunction: (v) => typeof v === 'function' && (v instanceof GeneratorFunction || v instanceof AsyncGeneratorFunction),
    isGeneratorObject: (v) => tag(v) === '[object Generator]' || tag(v) === '[object AsyncGenerator]',
    isArgumentsObject: (v) => tag(v) === '[object Arguments]',
    isBoxedPrimitive: (v) => v instanceof Number || v instanceof String || v instanceof Boolean || v instanceof Symbol || (typeof BigInt === 'function' && v instanceof BigInt),
    isNumberObject: (v) => v instanceof Number,
    isStringObject: (v) => v instanceof String,
    isBooleanObject: (v) => v instanceof Boolean,
    isBigIntObject: (v) => typeof BigInt === 'function' && v instanceof BigInt,
    isSymbolObject: (v) => v instanceof Symbol,
    isModuleNamespaceObject: (v) => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === null && v[Symbol.toStringTag] === 'Module',
    isExternal: () => false,
    isEventTarget: (v) => v instanceof EventTarget,
    isWeakRef: (v) => typeof WeakRef === 'function' && v instanceof WeakRef,
    isKeyObject: () => false,
    isCryptoKey: () => false,
};
void fnToString;
