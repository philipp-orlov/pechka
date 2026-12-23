// The .env files, as Bun loads them before a program starts: which ones, and what they say.
'use strict';

/// The [name, value] pairs of a .env file, in its order, before $NAME is replaced. As Bun reads it: a value may be in quotes
/// of three kinds and span lines; without quotes it ends at a "#" or the end of the line. A line of another form counts
/// for nothing.
function pairsOf(text) {
    const out = [];
    const line = /^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*=[ \t]*/gm;
    for (let m; (m = line.exec(text)) !== null;) {
        let at = line.lastIndex, value;
        const quote = text[at];
        if (quote === '"' || quote === "'" || quote === '`') {
            let end = at + 1;
            while (end < text.length && text[end] !== quote) end += quote === '"' && text[end] === '\\' ? 2 : 1;
            if (end < text.length) {
                value = text.slice(at + 1, end);
                if (quote === '"') value = value.replace(/\\([nr"])/g, (_, c) => (c === 'n' ? '\n' : c === 'r' ? '\r' : c));
                at = end + 1;
            }
        }
        if (value === undefined) {
            value = /^[^\n\r#]*/.exec(text.slice(at))[0];
            at += value.length;
            value = value.trimEnd();
        }
        out.push([m[1], value]);
        line.lastIndex = at;
    }
    return out;
}

/// `value` with $NAME, ${NAME} and ${NAME:-default} replaced; "\$" is a dollar sign.
function expand(value, lookup) {
    if (!value.includes('$')) return value;
    return value.replace(/\\\$|\$\{(\w+)(?::?-([^}]*))?\}|\$(\w+)/g, (all, braced, other, plain) => {
        if (all === '\\$') return '$';
        const v = lookup(braced || plain);
        return v !== undefined && v !== '' ? v : other !== undefined ? other : '';
    });
}

/// Puts the variables of `files` into process.env, the later file's over the earlier one's. One that the process was
/// started with stays.
function load(files) {
    const found = new Map();
    for (const file of files) {
        const text = native.fs.readFile(require('node/path').resolve(file), true);
        if (typeof text === 'string') for (const [name, value] of pairsOf(text)) found.set(name, value);
    }
    for (const [name, value] of found) if (process.env[name] !== undefined) found.delete(name);
    const lookup = (name) => (process.env[name] !== undefined ? process.env[name] : found.get(name));
    for (const [name, value] of found) {
        const v = expand(value, lookup);
        found.set(name, v);
        process.env[name] = v;
    }
}

/// The files of the working directory that count, the last the strongest. `mode`: development, production or test.
function defaults(mode) {
    return ['.env', '.env.' + mode, ...(mode === 'test' ? [] : ['.env.local']), `.env.${mode}.local`];
}

module.exports = { load, defaults };
