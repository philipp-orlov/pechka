// Bun.secrets: get, set and delete a password of (service, name) in the system's store (the Secret Service on Linux,
// the Keychain on macOS, the Credential Manager on Windows), on native.secrets. Each gives a promise.
'use strict';

/// An error with Bun's code, which is not one of its enumerable properties.
function coded(e, code) { return Object.defineProperty(e, 'code', { value: code, writable: true, configurable: true }); }
const invalid = (message, code = 'ERR_INVALID_ARG_TYPE') => coded(new TypeError(message), code);

/// { service, name, value? } checked as Bun checks it; `strings` is how many leading string arguments stand for it.
function optionsOf(args, strings) {
    let options = args[0];
    if (strings && args.length >= strings && Array.prototype.slice.call(args, 0, strings).every((a) => typeof a === 'string')) {
        options = { service: args[0], name: args[1], value: args[2] };
    }
    if (options === null || (typeof options !== 'object' && typeof options !== 'function')) throw invalid('Expected options to be an object');
    const { service, name } = options;
    if (typeof service !== 'string' || typeof name !== 'string') throw invalid('Expected service and name to be strings');
    if (service === '' || name === '') throw invalid('Expected service and name to not be empty');
    return options;
}

function run(op, options, value, local) {
    for (const text of [options.service, options.name, value]) {
        if (text.includes('\0')) throw invalid('Expected service, name, and value to be strings without null bytes', 'ERR_INVALID_ARG_VALUE');
    }
    return new Promise((resolve, reject) => {
        native.secrets(op, options.service, options.name, value, local, (error, result) => {
            if (error === null) return resolve(result);
            reject(coded(new Error(error), 'ERR_SECRETS_PLATFORM_ERROR'));
        });
    });
}

const secrets = {
    get(options) {
        if (arguments.length === 0) throw invalid('secrets.get requires an options object');
        return run(0, optionsOf(arguments, 2), '', false);
    },
    set(options, value) {
        options = optionsOf(arguments, 3);
        value = options.value;
        if (value === undefined || value === null) throw invalid("Expected 'value' to be a string. To delete the secret, call secrets.delete instead.");
        if (typeof value !== 'string') throw invalid("Expected 'value' to be a string");
        const persist = options.persist;
        if (persist !== undefined && persist !== 'local' && persist !== 'enterprise') {
            throw invalid("The property 'options.persist' must be one of: `local`, `enterprise`", 'ERR_INVALID_ARG_VALUE');
        }
        // An empty value takes the secret away, as in Bun.
        if (value === '') return run(2, options, '', false).then(() => undefined);
        return run(1, options, value, persist === 'local');
    },
    delete(options) {
        if (arguments.length === 0) throw invalid('secrets.delete requires an options object');
        return run(2, optionsOf(arguments, 0), '', false);
    },
};

// As in Bun: the three cannot be replaced.
for (const name of Object.keys(secrets)) Object.defineProperty(secrets, name, { writable: false, configurable: false });

module.exports = { secrets };
