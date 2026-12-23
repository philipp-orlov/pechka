// `pechka check` and `--check`: the type checker (libscript's port of TypeScript 7.1, native.checker).
'use strict';
const fs = require('node/fs');
const path = require('node/path');

function host() {
    const terminal = native.isatty(1);
    const { FORCE_COLOR, NO_COLOR } = process.env;
    return {
        name: /(^|[\\/])bunx?(\.exe)?$/i.test(process.argv0) ? 'bun' : 'pechka',
        version: process.versions.pechka + ' ' + process.versions.typescript,
        terminal,
        colors: FORCE_COLOR !== undefined ? FORCE_COLOR !== '0' : terminal && !NO_COLOR,
        program: process.execPath,
    };
}

/// The arguments after `check`; the exit code. A script `check` of package.json comes first, as in Bun, but not in that
/// script and what it starts: so "check": "pechka check" works.
function command(args) {
    const own = args.filter((a) => a !== '--no-script');
    if (own.length === args.length && process.env.PECHKA_IN_CHECK_SCRIPT === undefined && !args.some((a) => a === '-h' || a === '--help')) {
        const code = require('internal/scripts').runScript('check', args);
        if (code !== undefined) return code;
    }
    return native.checker.command(own, host());
}

/// The file that runs under `name`, with the extension the loader finds; the name itself when there is none.
function fileOf(name) {
    for (const ext of ['', '.tsx', '.jsx', '.ts', '.mts', '.cts', '.js', '.mjs', '.cjs']) {
        try { if (fs.statSync(name + ext).isFile()) return path.resolve(name + ext); } catch {}
    }
    return path.resolve(name);
}

let watched;  // `--watch`: takes the files that were read

/// Checks { entries, sources, wholeProject, ... } and prints the errors: whether there are none.
function passes(request) {
    const sources = request.sources || [];
    const entries = (request.entries || []).map((name) => {
        const file = fileOf(name);
        // A file without an extension runs as TSX.
        if (path.extname(file) === '' && fs.existsSync(file)) sources.push(file, fs.readFileSync(file, 'utf8'));
        return file;
    });
    const start = Date.now();
    const result = native.checker.check({ print: true, runExternalCode: native.checkRunsExternalCode, ...request, entries, sources }, host());
    if (watched !== undefined) for (const file of result.files) watched(file, start);
    return result.ok;
}

/// The type errors of a build as its messages.
function buildErrors(request) {
    const { buildMessage } = require('internal/messages');
    const messageOf = (e, level) => buildMessage(`${e.code}: ${e.message}`, level, e.file ? {
        lineText: e.lineText, file: e.file, namespace: 'file', line: e.line, column: e.column, length: e.length, offset: 0,
    } : null);
    return native.checker.check({ print: false, ...request }, host()).errors.map((e) => {
        const message = messageOf(e, 'error');
        message.notes.push(...e.related.map((r) => messageOf(r, 'note')));
        return message;
    });
}

module.exports = { watchReads(fn) { watched = fn; }, command, passes, buildErrors };
