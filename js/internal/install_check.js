// What `pechka install` looks at first: the state of the last install.
//
// node_modules/.pechka-install holds, after an install that succeeded: a line with the hashes of package.json and
// bun.lock as they were, the mode and the number of packages, then the text of `native.zip.packageList` (every
// package in node_modules with the size and the time of change of its package.json). When all of it is the same at
// the next `install`, that lockfile still answers that package.json and every package is in place: nothing is to do,
// and nothing is parsed or resolved. (npm keeps node_modules/.package-lock.json for the same.) The package manager
// itself (internal/install) is not loaded for this. Not with workspaces: their package.json files count too, so no
// state is written for them.
'use strict';

const kStateFile = '/node_modules/.pechka-install';
// The options with which an unchanged project still has nothing to do.
const kQuiet = new Set(['--production', '-p', '--frozen-lockfile', '--ignore-scripts', '--save', '--no-save', '--no-progress', '--silent', '--verbose']);

function readText(file) {
    const r = native.fs.readFile(file, true);
    return typeof r === 'string' ? r : null;
}
function stateKey(pkgText, lockText, production) {
    const { hash } = native.hashes();
    return `${hash(pkgText)}:${hash(lockText)}:${production ? 'p' : 'a'}`;
}
/// The text to keep in the state file after an install of `total` packages, or null when one of the files is gone.
function stateText(root, production, total) {
    const pkgText = readText(root + '/package.json'), lockText = readText(root + '/bun.lock');
    if (pkgText === null || lockText === null) return null;
    return `${stateKey(pkgText, lockText, production)} ${total}\n${native.zip.packageList(root + '/node_modules')}`;
}
/// `install` with `args` in the directory `root`: when the state says that nothing is to do, the line that says so is
/// written and the result is true.
function nothingToDo(root, args, started) {
    let production = false;
    for (const a of args) {
        if (!kQuiet.has(a)) return false;
        if (a === '--production' || a === '-p') production = true;
    }
    const state = readText(root + kStateFile);
    if (state === null) return false;
    const end = state.indexOf(' ', state.indexOf(':'));
    const line = state.indexOf('\n');
    if (end < 0 || line < end) return false;
    const total = Number(state.slice(end + 1, line));
    if (state !== stateText(root, production, total)) return false;
    native.write(1, `pechka install v${process.versions.pechka}\n\nChecked ${total} install${total === 1 ? '' : 's'} across ${total + 1} packages (no changes) [${(native.now() - started).toFixed(2)}ms]\n`);
    return true;
}

module.exports = { nothingToDo, stateText, kStateFile };
