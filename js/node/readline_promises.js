// node:readline/promises: the Interface whose question gives a promise, and Readline.
'use strict';

const readline = require('node/readline');

class Interface extends readline.Interface {
    question(query, options) {
        return new Promise((resolve, reject) => {
            const signal = options && options.signal;
            if (signal && signal.aborted) {
                reject(signal.reason || new DOMException('The operation was aborted', 'AbortError'));
                return;
            }
            if (signal) signal.addEventListener('abort', () => reject(signal.reason || new DOMException('The operation was aborted', 'AbortError')), { once: true });
            super.question(query, options || {}, resolve);
        });
    }
}

function createInterface(input, output, completer, terminal) { return new Interface(input, output, completer, terminal); }

module.exports = { Interface, createInterface, Readline: readline.Readline };
