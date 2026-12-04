// node:module.
'use strict';
const loader = require('internal/loader');
const M = loader.Module;
M.default = M;

// What Node's CommonJS loader shows of itself; programs that patch the loader read these.
M._pathCache = Object.create(null);
M.globalPaths = [];
M._initPaths = function _initPaths() {};
M._preloadModules = function _preloadModules() {};
M.runMain = function runMain(main) { loader.runMain(main === undefined ? process.argv[1] : main); };
/// 0 for a file, 1 for a directory, a negative number when there is none.
M._stat = function _stat(filename) {
    const st = require('node/fs').statSync(filename, { throwIfNoEntry: false });
    return st === undefined ? -1 : st.isDirectory() ? 1 : 0;
};
/// The directories a request is looked for in: the parent's own for a relative one, its node_modules chain otherwise.
M._resolveLookupPaths = function _resolveLookupPaths(request, parent) {
    if (loader.builtinId(request) !== null) return null;
    if (/^\.\.?(\/|$)/.test(request)) return [parent && parent.filename ? require('node/path').dirname(parent.filename) : '.'];
    return ((parent && parent.paths) || []).concat(M.globalPaths);
};
/// The file a request names in one of the directories, or false.
M._findPath = function _findPath(request, paths) {
    const path = require('node/path');
    for (const dir of path.isAbsolute(request) ? [''] : paths || []) {
        try { return M._resolveFilename(path.resolve(dir, request), null); } catch {}
    }
    return false;
};
// pechka keeps no compile cache.
M.constants = { compileCacheStatus: { FAILED: 0, ENABLED: 1, ALREADY_ENABLED: 2, DISABLED: 3 } };
M.enableCompileCache = function enableCompileCache(cacheDir) { return { status: 3 }; };
M.flushCompileCache = function flushCompileCache() {};
M.getCompileCacheDir = function getCompileCacheDir() {};

// Node's loaders by file ending. pechka's loader does not go through them: they are here to be called.
const compile = (module, filename) => module._compile(require('node/fs').readFileSync(filename, 'utf8'), filename);
for (const ext of ['.js', '.ts', '.cts', '.mjs', '.mts']) M._extensions[ext] ??= compile;
M._extensions['.json'] ??= (module, filename) => { module.exports = JSON.parse(require('node/fs').readFileSync(filename, 'utf8')); };
M._extensions['.node'] ??= (module, filename) => process.dlopen(module, filename);

const kBase64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/// A source map (version 3): where a position of the generated code came from.
M.SourceMap = class SourceMap {
    #payload; #lineLengths; #entries = [];
    constructor(payload, options) {
        this.#payload = payload;
        this.#lineLengths = options && options.lineLengths;
        // "mappings": lines apart by ';', segments by ',', each segment base64 VLQ numbers that add to the ones before.
        let source = 0, line = 0, column = 0, name = 0, generatedLine = 0;
        for (const text of String(payload.mappings).split(';')) {
            let generatedColumn = 0;
            for (const segment of text.split(',')) {
                if (!segment) continue;
                const n = [];
                for (let i = 0, shift = 0, value = 0; i < segment.length; i++) {
                    const digit = kBase64.indexOf(segment[i]);
                    value += (digit & 31) << shift;
                    if (digit & 32) { shift += 5; continue; }
                    n.push(value & 1 ? -(value >> 1) : value >> 1);
                    shift = value = 0;
                }
                generatedColumn += n[0];
                const entry = { generatedLine, generatedColumn };
                if (n.length > 1) {
                    source += n[1]; line += n[2]; column += n[3];
                    entry.originalLine = line; entry.originalColumn = column; entry.originalSource = payload.sources[source];
                    if (n.length > 4) { name += n[4]; entry.name = payload.names[name]; }
                }
                this.#entries.push(entry);
            }
            generatedLine++;
        }
    }
    /// The entry at, or the last one before, a line and column of the generated code (both from 0).
    findEntry(lineOffset, columnOffset) {
        let found = {};
        for (const e of this.#entries) {
            if (e.generatedLine > lineOffset || (e.generatedLine === lineOffset && e.generatedColumn > columnOffset)) break;
            found = e;
        }
        return found;
    }
    /// The same for a line and column from 1, as an error's stack has them.
    findOrigin(lineNumber, columnNumber) {
        const e = this.findEntry(lineNumber - 1, columnNumber - 1);
        if (e.originalSource === undefined) return {};
        const out = { line: e.originalLine + 1, column: e.originalColumn, fileName: e.originalSource };
        if (e.name !== undefined) out.name = e.name;
        return out;
    }
    get lineLengths() { return this.#lineLengths; }
    get payload() { return this.#payload; }
};
module.exports = M;
