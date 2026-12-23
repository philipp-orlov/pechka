// node:repl: a read-eval-print loop on node:readline and node:vm. The code of each line runs in the context object;
// since a vm context here does not keep a run's declarations, a top-level const, let, var, function or class is
// turned into an assignment to the context first.
'use strict';
const { Interface } = require('node/readline');
const vm = require('node/vm');

const REPL_MODE_SLOPPY = Symbol('repl-sloppy'), REPL_MODE_STRICT = Symbol('repl-strict');

class Recoverable extends SyntaxError {
    constructor(err) { super(); this.err = err; }
}

/// The index after the string, template or comment that starts at `i`, `i` itself when none does, and -1 when a
/// template or a block comment does not end in `code` (more lines are needed).
function skipLiteral(code, i) {
    const c = code[i];
    if (c === '/' && code[i + 1] === '/') { const end = code.indexOf('\n', i); return end < 0 ? code.length : end; }
    if (c === '/' && code[i + 1] === '*') { const end = code.indexOf('*/', i + 2); return end < 0 ? -1 : end + 2; }
    if (c !== '"' && c !== "'" && c !== '`') return i;
    for (let j = i + 1; j < code.length; j++) {
        if (code[j] === '\\') j++;
        else if (code[j] === c) return j + 1;
        else if (code[j] === '\n' && c !== '`') return j;
    }
    return c === '`' ? -1 : code.length;
}

/// Whether `code` stops inside a bracket, a template or a block comment.
function isIncomplete(code) {
    let depth = 0;
    for (let i = 0; i < code.length; i++) {
        const next = skipLiteral(code, i);
        if (next < 0) return true;
        if (next !== i) { i = next - 1; continue; }
        if ('([{'.includes(code[i])) depth++;
        else if (')]}'.includes(code[i])) depth--;
    }
    return depth > 0;
}

/// The end of the statement that starts at `from`: for a declaration with a body, after its closing brace; else at
/// the ";" or the line end outside all brackets.
function statementEnd(code, from, body) {
    let depth = 0;
    for (let i = from; i < code.length; i++) {
        const next = skipLiteral(code, i);
        if (next > i) { i = next - 1; continue; }
        const c = code[i];
        if ('([{'.includes(c)) depth++;
        else if (')]}'.includes(c)) { if (--depth === 0 && body && c === '}') return i + 1; }
        else if (depth === 0 && !body && (c === ';' || (c === '\n' && !/[,=+\-*/%&|^<>?:(.[{]\s*$/.test(code.slice(from, i))))) return i;
    }
    return code.length;
}

/// `code` with its top-level declarations as assignments (their names become properties of the context).
function declarationsAsAssignments(code) {
    let out = '', depth = 0, atStart = true;
    for (let i = 0; i < code.length; i++) {
        const next = skipLiteral(code, i);
        if (next > i) { out += code.slice(i, next); i = next - 1; atStart = false; continue; }
        const c = code[i];
        if (depth === 0 && atStart) {
            const m = /^(?:(const|let|var)\s+|((?:async\s+)?function\s*\*?\s*|class\s+)([A-Za-z_$][\w$]*))/.exec(code.slice(i));
            if (m) {
                const end = statementEnd(code, i, !m[1]);
                const text = m[1] ? code.slice(i + m[0].length, end) : code.slice(i, end);
                out += `void (${m[1] ? text : m[3] + ' = ' + text});`;
                i = end - 1;
                continue;
            }
        }
        if ('([{'.includes(c)) depth++;
        else if (')]}'.includes(c)) depth--;
        if (!/\s/.test(c)) atStart = c === ';' || c === '}';
        out += c;
    }
    return out;
}

function isValidSyntax(code) {
    try { require('internal/code_strings').allowed(() => new Function(code)); return true; } catch { return false; }
}

const kBuiltins = ['assert', 'async_hooks', 'buffer', 'child_process', 'cluster', 'constants', 'crypto', 'dgram', 'diagnostics_channel', 'dns',
    'domain', 'events', 'fs', 'http', 'http2', 'https', 'inspector', 'net', 'os', 'path', 'perf_hooks', 'punycode', 'querystring', 'readline',
    'repl', 'stream', 'string_decoder', 'sys', 'timers', 'tls', 'trace_events', 'tty', 'url', 'util', 'v8', 'vm', 'wasi', 'worker_threads', 'zlib'];

function writer(value) { return require('node/util').inspect(value, writer.options); }
writer.options = {
    showHidden: false, depth: 2, colors: false, customInspect: true, showProxy: true, maxArrayLength: 100, maxStringLength: 10000,
    breakLength: 80, compact: 3, sorted: false, getters: false, numericSeparator: false,
};

class REPLServer extends Interface {
    constructor(prompt, stream, eval_, useGlobal, ignoreUndefined, replMode) {
        require('internal/code_strings').refuse();
        const options = prompt !== null && typeof prompt === 'object' ? Object.assign({}, prompt)
            : { prompt, stream, eval: eval_, useGlobal, ignoreUndefined, replMode };
        const input = options.input || (options.stream && options.stream.stdin) || process.stdin;
        const output = options.output || (options.stream && options.stream.stdout) || process.stdout;
        super({ input, output, terminal: options.terminal, completer: options.completer, prompt: options.prompt === undefined ? '> ' : options.prompt });
        this.input = input;
        this.output = output;
        this.useGlobal = Boolean(options.useGlobal);
        this.ignoreUndefined = Boolean(options.ignoreUndefined);
        this.replMode = options.replMode || REPL_MODE_SLOPPY;
        this.useColors = Boolean(options.useColors);
        this.writer = options.writer || writer;
        this.eval = options.eval || defaultEval;
        this.editorMode = false;
        this.underscoreAssigned = false;
        this.last = undefined;
        this.lastError = undefined;
        this.lines = [];
        this.commands = Object.create(null);
        this._buffered = '';
        this._prompt0 = this.getPrompt();
        defineDefaultCommands(this);
        this.resetContext();
        this.on('line', (line) => this._onLine(line));
        this.on('close', () => this.emit('exit'));
        this.displayPrompt();
    }
    setupHistory(historyConfig, cb) { if (typeof historyConfig === 'function') cb = historyConfig; if (cb) process.nextTick(cb, null, this); }
    clearBufferedCommand() { this._buffered = ''; }
    _handleError(e) {
        this.lastError = e;
        this.context._error = e;
        this.output.write('Uncaught ' + (e instanceof Error ? `${e.name}: ${e.message}` : this.writer(e)) + '\n');
    }
    createContext() {
        if (this.useGlobal) return globalThis;
        const context = vm.createContext({});
        context.global = context;
        context.console = console;
        context.require = (id) => require('internal/loader').makeRequire(new (require('internal/loader').Module)(require('node/path').join(process.cwd(), '<repl>'), null))(id);
        for (const name of kBuiltins) {
            Object.defineProperty(context, name, {
                configurable: true, enumerable: false,
                get: () => { const lib = context.require('node:' + name); Object.defineProperty(context, name, { value: lib, writable: true, configurable: true }); return lib; },
                set: (value) => Object.defineProperty(context, name, { value, writable: true, configurable: true, enumerable: true }),
            });
        }
        return context;
    }
    resetContext() {
        this.context = this.createContext();
        this.underscoreAssigned = false;
        this.lines = [];
        this.emit('reset', this.context);
    }
    displayPrompt(preserveCursor) {
        super.setPrompt(this._buffered ? '| ' : this._prompt0);
        this.prompt(preserveCursor);
    }
    setPrompt(prompt) {
        this._prompt0 = prompt;
        super.setPrompt(prompt);
    }
    complete() { this.completer.apply(this, arguments); }
    completeOnEditorMode(callback) { return callback; }
    defineCommand(keyword, command) {
        if (typeof command === 'function') command = { action: command };
        else if (typeof command.action !== 'function') throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('cmd.action', 'Function', command.action);
        this.commands[keyword] = command;
    }
    _onLine(line) {
        const trimmed = line.trim();
        if (trimmed[0] === '.' && trimmed[1] !== '.' && Number.isNaN(Number.parseFloat(trimmed))) {
            const m = /^\.([^\s]+)\s*(.*)$/.exec(trimmed);
            const command = m && this.commands[m[1]];
            if (command) return void command.action.call(this, m[2]);
            if (!this._buffered) {
                this.output.write('Invalid REPL keyword\n');
                return this.displayPrompt();
            }
        }
        const code = this._buffered + line + '\n';
        if (!trimmed && !this._buffered) return this.displayPrompt();
        this.eval(code, this.context, 'REPL' + (this.lines.length + 1), (e, result) => {
            if (e instanceof Recoverable) {
                this._buffered = code;
                return this.displayPrompt();
            }
            this._buffered = '';
            this.lines.push(code);
            if (e) this._handleError(e);
            else {
                if (result !== undefined && !this.underscoreAssigned) this.last = this.context._ = result;
                if (result !== undefined || !this.ignoreUndefined) this.output.write(this.writer(result) + '\n');
            }
            this.displayPrompt();
        });
    }
}

function defaultEval(code, context, file, cb) {
    if (isIncomplete(code)) return cb(new Recoverable(new SyntaxError('Unexpected end of input')));
    let source = declarationsAsAssignments(code);
    const awaits = /\bawait\b/.test(source);
    if (awaits) {
        const expression = source.trim().replace(/;$/, '');
        source = isValidSyntax(`(async () => (${expression}\n))`) ? `(async () => (${expression}\n))()` : `(async () => { ${source}\n })()`;
    } else if (/^\s*\{/.test(source) && isValidSyntax(`(${source.trim().replace(/;$/, '')}\n)`)) {
        source = `(${source.trim().replace(/;$/, '')}\n)`;  // an object literal, not a block
    }
    let result;
    try {
        result = context === globalThis ? vm.runInThisContext(source, file) : vm.runInContext(source, context, file);
    } catch (e) {
        return cb(e);
    }
    if (awaits) return void result.then((value) => cb(null, value), (e) => cb(e));
    cb(null, result);
}

function defineDefaultCommands(repl) {
    repl.defineCommand('break', {
        help: 'Sometimes you get stuck, this gets you out',
        action() { this.clearBufferedCommand(); this.displayPrompt(); },
    });
    repl.defineCommand('clear', {
        help: 'Break, and also clear the local context',
        action() {
            this.clearBufferedCommand();
            if (!this.useGlobal) { this.output.write('Clearing context...\n'); this.resetContext(); }
            this.displayPrompt();
        },
    });
    repl.defineCommand('exit', { help: 'Exit the REPL', action() { this.close(); } });
    repl.defineCommand('help', {
        help: 'Print this help message',
        action() {
            const names = Object.keys(this.commands).sort();
            const width = Math.max(...names.map((n) => n.length));
            for (const name of names) this.output.write(`.${name}${' '.repeat(width - name.length + 3)}${this.commands[name].help || ''}\n`);
            this.output.write('\nPress Ctrl+C to abort current expression, Ctrl+D to exit the REPL\n');
            this.displayPrompt();
        },
    });
    repl.defineCommand('save', {
        help: 'Save all evaluated commands in this REPL session to a file',
        action(file) {
            try {
                require('node/fs').writeFileSync(file, this.lines.join(''));
                this.output.write(`Session saved to: ${file}\n`);
            } catch { this.output.write(`Failed to save: ${file}\n`); }
            this.displayPrompt();
        },
    });
    repl.defineCommand('load', {
        help: 'Load JS from a file into the REPL session',
        action(file) {
            let text;
            try { text = require('node/fs').readFileSync(file, 'utf8'); } catch { this.output.write(`Failed to load: ${file}\n`); return this.displayPrompt(); }
            for (const line of text.split('\n')) this._onLine(line);
        },
    });
}

function start(prompt, stream, eval_, useGlobal, ignoreUndefined, replMode) {
    const server = new REPLServer(prompt, stream, eval_, useGlobal, ignoreUndefined, replMode);
    module.exports.repl = server;
    return server;
}

module.exports = { start, Recoverable, REPL_MODE_SLOPPY, REPL_MODE_STRICT, isValidSyntax, REPLServer, writer, repl: undefined, builtinModules: kBuiltins, _builtinLibs: kBuiltins };
