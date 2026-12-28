// Errors as Node makes them: a system call's (`code`, `errno`, `syscall`, `path`) and the ERR_* kinds.
'use strict';

/// `err` is a negative errno from a native.
function uvException(err, syscall, path, dest) {
    const [code, text] = native.fs.errname(err);
    let message = `${code}: ${text}, ${syscall}`;
    if (path !== undefined) message += ` '${path}'`;
    if (dest !== undefined) message += ` -> '${dest}'`;
    const e = new Error(message);
    e.errno = err;
    e.code = code;
    e.syscall = syscall;
    if (path !== undefined) e.path = path;
    if (dest !== undefined) e.dest = dest;
    Error.captureStackTrace(e, uvException);
    return e;
}

function makeError(Base, code, message) {
    const e = new Base(message);
    e.code = code;
    return e;
}

/// "A, B or C".
function orList(names) {
    return names.length < 3 ? names.join(' or ') : names.slice(0, -1).join(', ') + ', or ' + names[names.length - 1];
}
/// The expected types of an argument as Node writes them: a name with a capital letter is a class.
function expectedText(expected) {
    const types = expected.filter((n) => /^[a-z]/.test(n)), classes = expected.filter((n) => !/^[a-z]/.test(n));
    const parts = [];
    if (types.length) parts.push((types.length > 1 ? 'one of type ' : 'of type ') + orList(types));
    if (classes.length) parts.push('an instance of ' + orList(classes));
    return parts.join(' or ');
}

function describe(value) {
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';
    if (typeof value === 'function') return `function ${value.name}`;
    if (typeof value === 'object') {
        if (value.constructor && value.constructor.name) return `an instance of ${value.constructor.name}`;
        return 'an object';
    }
    let shown = String(value);
    if (typeof value === 'string') shown = `'${shown.length > 28 ? shown.slice(0, 25) + '...' : shown}'`;
    return `type ${typeof value} (${shown}${typeof value === 'bigint' ? 'n' : ''})`;
}

const codes = {
    ERR_INVALID_ARG_TYPE(name, expected, actual) {
        return makeError(TypeError, 'ERR_INVALID_ARG_TYPE',
            `The "${name}" ${name.includes('.') ? 'property' : 'argument'} must be ${expectedText([].concat(expected))}. Received ${describe(actual)}`);
    },
    ERR_INVALID_ARG_VALUE(name, value, reason = 'is invalid') {
        return makeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument '${name}' ${reason}. Received ${require('internal/inspect').inspect(value)}`);
    },
    ERR_OUT_OF_RANGE(name, range, value) {
        // A large integer is written in groups of three digits, as Node writes it.
        let received = String(value);
        const n = typeof value === 'bigint' ? 'n' : '';
        if (typeof value === 'bigint' ? (value > 2n ** 32n || value < -(2n ** 32n)) : Number.isInteger(value) && Math.abs(value) > 2 ** 32)
            received = received.replace(/\B(?=(\d{3})+$)/g, '_');
        return makeError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be ${range}. Received ${received}${n}`);
    },
    ERR_METHOD_NOT_IMPLEMENTED(name) {
        return makeError(Error, 'ERR_METHOD_NOT_IMPLEMENTED', `The ${name} method is not implemented`);
    },
    ERR_NOT_IMPLEMENTED(what) {
        return makeError(Error, 'ERR_NOT_IMPLEMENTED', `${what} is not implemented in pechka yet`);
    },
    ERR_UNKNOWN_ENCODING(enc) {
        return makeError(TypeError, 'ERR_UNKNOWN_ENCODING', `Unknown encoding: ${enc}`);
    },
};

function notImplemented(what) { return codes.ERR_NOT_IMPLEMENTED(what); }

module.exports = { uvException, makeError, codes, notImplemented, describe };
