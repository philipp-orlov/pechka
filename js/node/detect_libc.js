// The package detect-libc, answered from inside when none is installed (as Bun does): which C library the system has.
'use strict';

const GLIBC = 'glibc', MUSL = 'musl';
let found;  // [family, version]

function detect() {
    if (found) return found;
    found = [null, null];
    if (process.platform !== 'linux') return found;
    let ldd = '';
    try { ldd = require('node/fs').readFileSync('/usr/bin/ldd', 'latin1'); } catch {}
    if (ldd.includes('musl')) {
        found = [MUSL, null];
    } else if (ldd.includes('GNU C Library') || ldd.includes('GLIBC')) {
        const m = /LIBC[a-z0-9 \-).]*?(\d+\.\d+)/i.exec(ldd);
        found = [GLIBC, m ? m[1] : null];
    }
    if (found[1] === null) {
        // No ldd script to read: the system says it.
        try {
            const out = require('node/child_process').execSync('getconf GNU_LIBC_VERSION 2>&1 || true; ldd --version 2>&1 || true', { encoding: 'utf8' });
            const glibc = /^glibc (\d+\.\d+)/m.exec(out);
            const musl = /musl libc[^]*?Version (\d+\.\d+(?:\.\d+)?)/.exec(out);
            if (glibc) found = [GLIBC, glibc[1]];
            else if (musl) found = [MUSL, musl[1]];
        } catch {}
    }
    return found;
}

const familySync = () => detect()[0];
const versionSync = () => detect()[1];
const isNonGlibcLinuxSync = () => process.platform === 'linux' && familySync() !== GLIBC;

module.exports = {
    GLIBC, MUSL,
    family: async () => familySync(), familySync,
    isNonGlibcLinux: async () => isNonGlibcLinuxSync(), isNonGlibcLinuxSync,
    version: async () => versionSync(), versionSync,
};
