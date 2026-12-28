// node:util/types: what kind of object a value is, without calling into it.
'use strict';

const { kind } = native.kinds;  // a function of the engine, see Context::kindFunctions
const AsyncFunction = (async () => {}).constructor;
const GeneratorFunction = function* () {}.constructor;
const AsyncGeneratorFunction = async function* () {}.constructor;
const typedTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;

function isTypedArrayOf(v, name) { return kind(v) === 17 && typedTag.call(v) === name; }

module.exports = {
    isAnyArrayBuffer: (v) => kind(v) === 16 || kind(v) === 23,
    isArrayBuffer: (v) => kind(v) === 16,
    isSharedArrayBuffer: (v) => kind(v) === 23,
    isArrayBufferView: (v) => ArrayBuffer.isView(v),
    isTypedArray: (v) => kind(v) === 17,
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
    isDataView: (v) => kind(v) === 18,
    isDate: (v) => kind(v) === 9,
    isRegExp: (v) => kind(v) === 10,
    isMap: (v) => kind(v) === 11,
    isSet: (v) => kind(v) === 12,
    isWeakMap: (v) => kind(v) === 13,
    isWeakSet: (v) => kind(v) === 14,
    isMapIterator: (v) => kind(v) === 24,
    isSetIterator: (v) => kind(v) === 25,
    isPromise: (v) => kind(v) === 15,
    isProxy: (v) => native.isProxy(v),
    isNativeError: (v) => kind(v) === 3,
    isAsyncFunction: (v) => typeof v === 'function' && (v instanceof AsyncFunction || v instanceof AsyncGeneratorFunction),
    isGeneratorFunction: (v) => typeof v === 'function' && (v instanceof GeneratorFunction || v instanceof AsyncGeneratorFunction),
    isGeneratorObject: (v) => kind(v) === 22,
    isArgumentsObject: (v) => kind(v) === 21,
    isBoxedPrimitive: (v) => kind(v) >= 4 && kind(v) <= 8,
    isNumberObject: (v) => kind(v) === 5,
    isStringObject: (v) => kind(v) === 6,
    isBooleanObject: (v) => kind(v) === 4,
    isBigIntObject: (v) => kind(v) === 8,
    isSymbolObject: (v) => kind(v) === 7,
    isModuleNamespaceObject: (v) => v !== null && typeof v === 'object' && v[Symbol.toStringTag] === 'Module' && [null, require('internal/loader').kRequired].includes(Object.getPrototypeOf(v)),
    isExternal: () => false,
    isEventTarget: (v) => v instanceof EventTarget,
    isWeakRef: (v) => typeof WeakRef === 'function' && v instanceof WeakRef,
    isKeyObject: () => false,
    isCryptoKey: () => false,
};
