// node:path: the POSIX functions and the Windows ones (`path.win32`); on Windows the module is the Windows set, as in
// Node and Bun there.
'use strict';

function assertPath(p, name = 'path') {
    if (typeof p !== 'string') {
        const e = new TypeError(`The "${name}" argument must be of type string. Received ${p === null ? 'null' : typeof p}`);
        e.code = 'ERR_INVALID_ARG_TYPE';
        throw e;
    }
}

function isPosixSeparator(code) { return code === 47; }
function isWindowsSeparator(code) { return code === 47 || code === 92; }

/// `path` without its "." and ".." (and with ".." kept above the root when `allowAboveRoot`), its separators `separator`.
function normalizeString(path, allowAboveRoot, separator = '/', isSeparator = isPosixSeparator) {
    let res = '';
    let lastSegmentLength = 0;
    let lastSlash = -1;
    let dots = 0;
    let code = 0;
    for (let i = 0; i <= path.length; ++i) {
        if (i < path.length) code = path.charCodeAt(i);
        else if (isSeparator(code)) break;
        else code = 47;
        if (isSeparator(code)) {
            if (lastSlash === i - 1 || dots === 1) {
                // nothing: an empty segment or "."
            } else if (dots === 2) {
                if (res.length < 2 || lastSegmentLength !== 2 || res.charCodeAt(res.length - 1) !== 46 || res.charCodeAt(res.length - 2) !== 46) {
                    if (res.length > 2) {
                        const lastSlashIndex = res.lastIndexOf(separator);
                        if (lastSlashIndex === -1) {
                            res = '';
                            lastSegmentLength = 0;
                        } else {
                            res = res.slice(0, lastSlashIndex);
                            lastSegmentLength = res.length - 1 - res.lastIndexOf(separator);
                        }
                        lastSlash = i;
                        dots = 0;
                        continue;
                    } else if (res.length !== 0) {
                        res = '';
                        lastSegmentLength = 0;
                        lastSlash = i;
                        dots = 0;
                        continue;
                    }
                }
                if (allowAboveRoot) {
                    res += res.length > 0 ? `${separator}..` : '..';
                    lastSegmentLength = 2;
                }
            } else {
                if (res.length > 0) res += separator + path.slice(lastSlash + 1, i);
                else res = path.slice(lastSlash + 1, i);
                lastSegmentLength = i - lastSlash - 1;
            }
            lastSlash = i;
            dots = 0;
        } else if (code === 46 && dots !== -1) {
            ++dots;
        } else {
            dots = -1;
        }
    }
    return res;
}

/// `path` for path.posix: without empty segments, "." and "..", but for a ".." of a relative path that nothing is left of to go
/// up from. A run of segments that stay is one slice, so a path that is normal already is itself.
function normalPosix(path, absolute) {
    const length = path.length;
    let res = '';
    let start = 0, end = 0;  // what is kept so far: `res`, and after it path.slice(start, end)
    for (let from = 0, i = 0; i <= length; ++i) {
        if (i < length && path.charCodeAt(i) !== 47) continue;
        const size = i - from;
        let keep = size > 0;
        if (keep && size <= 2 && path.charCodeAt(from) === 46 && path.charCodeAt(i - 1) === 46) {
            keep = false;
            if (size === 2) {
                if (end > start && !endsUp(path, start, end)) {
                    do --end; while (end > start && path.charCodeAt(end) !== 47);
                } else if (end === start && res !== '' && !endsUp(res, 0, res.length)) {
                    res = res.slice(0, Math.max(0, res.lastIndexOf('/')));
                } else {
                    keep = !absolute;
                }
            }
        }
        if (keep) {
            if (end === start || from !== end + 1) {
                if (end > start) res = res === '' ? path.slice(start, end) : `${res}/${path.slice(start, end)}`;
                start = from;
            }
            end = i;
        }
        from = i + 1;
    }
    if (end > start) {
        if (res === '') return path.slice(absolute ? start - 1 : start, end);
        res = `${res}/${path.slice(start, end)}`;
    }
    return absolute ? `/${res}` : res;
}

/// Whether the last segment of text.slice(start, end) is "..".
function endsUp(text, start, end) {
    return end - start >= 2 && text.charCodeAt(end - 1) === 46 && text.charCodeAt(end - 2) === 46 &&
        (end - start === 2 || text.charCodeAt(end - 3) === 47);
}

/// The current directory as path.posix sees it: on Windows with "/" and without the drive, as Node has it.
function posixCwd() {
    if (process.platform !== 'win32') return process.cwd();
    const cwd = process.cwd().replace(/\\/g, '/');
    return cwd.slice(cwd.indexOf('/'));
}

const posix = {
    sep: '/',
    delimiter: ':',
    resolve(...args) {
        let resolvedPath = '';
        let resolvedAbsolute = false;
        for (let i = args.length - 1; i >= -1 && !resolvedAbsolute; i--) {
            const path = i >= 0 ? args[i] : posixCwd();
            assertPath(path, `paths[${i}]`);
            if (path.length === 0) continue;
            resolvedPath = `${path}/${resolvedPath}`;
            resolvedAbsolute = path.charCodeAt(0) === 47;
        }
        resolvedPath = normalPosix(resolvedPath, resolvedAbsolute);
        return resolvedPath.length > 0 ? resolvedPath : '.';
    },
    normalize(path) {
        assertPath(path);
        if (path.length === 0) return '.';
        const isAbsolute = path.charCodeAt(0) === 47;
        const trailingSeparator = path.charCodeAt(path.length - 1) === 47;
        path = normalPosix(path, isAbsolute);
        if (path.length === 0) return trailingSeparator ? './' : '.';
        return trailingSeparator && path !== '/' ? `${path}/` : path;
    },
    isAbsolute(path) {
        assertPath(path);
        return path.length > 0 && path.charCodeAt(0) === 47;
    },
    join(...args) {
        if (args.length === 0) return '.';
        let joined;
        for (let i = 0; i < args.length; ++i) {
            const arg = args[i];
            assertPath(arg);
            if (arg.length > 0) joined = joined === undefined ? arg : `${joined}/${arg}`;
        }
        if (joined === undefined) return '.';
        return posix.normalize(joined);
    },
    relative(from, to) {
        assertPath(from, 'from');
        assertPath(to, 'to');
        if (from === to) return '';
        from = posix.resolve(from);
        to = posix.resolve(to);
        if (from === to) return '';
        const fromStart = 1;
        const fromEnd = from.length;
        const fromLen = fromEnd - fromStart;
        const toStart = 1;
        const toLen = to.length - toStart;
        const length = fromLen < toLen ? fromLen : toLen;
        let lastCommonSep = -1;
        let i = 0;
        for (; i < length; i++) {
            const fromCode = from.charCodeAt(fromStart + i);
            if (fromCode !== to.charCodeAt(toStart + i)) break;
            else if (fromCode === 47) lastCommonSep = i;
        }
        if (i === length) {
            if (toLen > length) {
                if (to.charCodeAt(toStart + i) === 47) return to.slice(toStart + i + 1);
                if (i === 0) return to.slice(toStart + i);
            } else if (fromLen > length) {
                if (from.charCodeAt(fromStart + i) === 47) lastCommonSep = i;
                else if (i === 0) lastCommonSep = 0;
            }
        }
        let out = '';
        for (i = fromStart + lastCommonSep + 1; i <= fromEnd; ++i) {
            if (i === fromEnd || from.charCodeAt(i) === 47) out += out.length === 0 ? '..' : '/..';
        }
        return `${out}${to.slice(toStart + lastCommonSep)}`;
    },
    toNamespacedPath(path) { return path; },
    dirname(path) {
        assertPath(path);
        if (path.length === 0) return '.';
        const hasRoot = path.charCodeAt(0) === 47;
        let end = -1;
        let matchedSlash = true;
        for (let i = path.length - 1; i >= 1; --i) {
            if (path.charCodeAt(i) === 47) {
                if (!matchedSlash) {
                    end = i;
                    break;
                }
            } else {
                matchedSlash = false;
            }
        }
        if (end === -1) return hasRoot ? '/' : '.';
        if (hasRoot && end === 1) return '//';
        return path.slice(0, end);
    },
    basename(path, suffix) {
        if (suffix !== undefined) assertPath(suffix, 'suffix');
        assertPath(path);
        let start = 0;
        let end = -1;
        let matchedSlash = true;
        if (suffix !== undefined && suffix.length > 0 && suffix.length <= path.length) {
            if (suffix === path) return '';
            let extIdx = suffix.length - 1;
            let firstNonSlashEnd = -1;
            for (let i = path.length - 1; i >= 0; --i) {
                const code = path.charCodeAt(i);
                if (code === 47) {
                    if (!matchedSlash) {
                        start = i + 1;
                        break;
                    }
                } else {
                    if (firstNonSlashEnd === -1) {
                        matchedSlash = false;
                        firstNonSlashEnd = i + 1;
                    }
                    if (extIdx >= 0) {
                        if (code === suffix.charCodeAt(extIdx)) {
                            if (--extIdx === -1) end = i;
                        } else {
                            extIdx = -1;
                            end = firstNonSlashEnd;
                        }
                    }
                }
            }
            if (start === end) end = firstNonSlashEnd;
            else if (end === -1) end = path.length;
            return path.slice(start, end);
        }
        for (let i = path.length - 1; i >= 0; --i) {
            if (path.charCodeAt(i) === 47) {
                if (!matchedSlash) {
                    start = i + 1;
                    break;
                }
            } else if (end === -1) {
                matchedSlash = false;
                end = i + 1;
            }
        }
        if (end === -1) return '';
        return path.slice(start, end);
    },
    extname(path) {
        assertPath(path);
        let startDot = -1;
        let startPart = 0;
        let end = -1;
        let matchedSlash = true;
        let preDotState = 0;
        for (let i = path.length - 1; i >= 0; --i) {
            const code = path.charCodeAt(i);
            if (code === 47) {
                if (!matchedSlash) {
                    startPart = i + 1;
                    break;
                }
                continue;
            }
            if (end === -1) {
                matchedSlash = false;
                end = i + 1;
            }
            if (code === 46) {
                if (startDot === -1) startDot = i;
                else if (preDotState !== 1) preDotState = 1;
            } else if (startDot !== -1) {
                preDotState = -1;
            }
        }
        if (startDot === -1 || end === -1 || preDotState === 0 || (preDotState === 1 && startDot === end - 1 && startDot === startPart + 1))
            return '';
        return path.slice(startDot, end);
    },
    format(obj) {
        if (obj === null || typeof obj !== 'object') {
            const e = new TypeError(`The "pathObject" argument must be of type object. Received ${obj === null ? 'null' : typeof obj}`);
            e.code = 'ERR_INVALID_ARG_TYPE';
            throw e;
        }
        const dir = obj.dir || obj.root;
        const base = obj.base || `${obj.name || ''}${obj.ext ? (obj.ext[0] === '.' ? '' : '.') + obj.ext : ''}`;
        if (!dir) return base;
        return dir === obj.root ? `${dir}${base}` : `${dir}/${base}`;
    },
    parse(path) {
        assertPath(path);
        const ret = { root: '', dir: '', base: '', ext: '', name: '' };
        if (path.length === 0) return ret;
        const isAbsolute = path.charCodeAt(0) === 47;
        let start;
        if (isAbsolute) {
            ret.root = '/';
            start = 1;
        } else {
            start = 0;
        }
        let startDot = -1;
        let startPart = 0;
        let end = -1;
        let matchedSlash = true;
        let i = path.length - 1;
        let preDotState = 0;
        for (; i >= start; --i) {
            const code = path.charCodeAt(i);
            if (code === 47) {
                if (!matchedSlash) {
                    startPart = i + 1;
                    break;
                }
                continue;
            }
            if (end === -1) {
                matchedSlash = false;
                end = i + 1;
            }
            if (code === 46) {
                if (startDot === -1) startDot = i;
                else if (preDotState !== 1) preDotState = 1;
            } else if (startDot !== -1) {
                preDotState = -1;
            }
        }
        if (end !== -1) {
            const start2 = startPart === 0 && isAbsolute ? 1 : startPart;
            if (startDot === -1 || preDotState === 0 || (preDotState === 1 && startDot === end - 1 && startDot === startPart + 1)) {
                ret.base = ret.name = path.slice(start2, end);
            } else {
                ret.name = path.slice(start2, startDot);
                ret.base = path.slice(start2, end);
                ret.ext = path.slice(startDot, end);
            }
        }
        if (startPart > 0) ret.dir = path.slice(0, startPart - 1);
        else if (isAbsolute) ret.dir = '/';
        return ret;
    },
    matchesGlob(path, pattern) {
        return require('internal/glob').globToRegExp(pattern).test(path);
    },
};

const kReservedNames = ['CON', 'PRN', 'AUX', 'NUL', 'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
    'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9', 'COM¹', 'COM²', 'COM³', 'LPT¹',
    'LPT²', 'LPT³'];
/// Whether `path` up to the colon at `colon` is a device Windows keeps for itself ("CON:", "com1:").
function isWindowsReservedName(path, colon) {
    if (colon < 0) return false;
    const name = path.slice(0, colon).toUpperCase();
    return kReservedNames.includes(name);
}

function isDriveLetter(code) { return (code >= 65 && code <= 90) || (code >= 97 && code <= 122); }

/// The root of a Windows path: its length, the device ("C:", "\\\\server\\share", "\\\\?\\x"), and whether it is
/// absolute. "C:x" has a device and is relative to that drive's directory.
function win32Root(path) {
    const len = path.length;
    if (len === 0) return { rootEnd: 0, device: '', isAbsolute: false };
    const code = path.charCodeAt(0);
    if (len === 1) return isWindowsSeparator(code) ? { rootEnd: 1, device: '', isAbsolute: true } : { rootEnd: 0, device: '', isAbsolute: false };
    if (isWindowsSeparator(code)) {
        if (isWindowsSeparator(path.charCodeAt(1))) {
            // \\server\share\ or \\?\device or \\.\device
            let j = 2;
            let last = j;
            while (j < len && !isWindowsSeparator(path.charCodeAt(j))) j++;
            if (j < len && j !== last) {
                const firstPart = path.slice(last, j);
                last = j;
                while (j < len && isWindowsSeparator(path.charCodeAt(j))) j++;
                if (j < len && j !== last) {
                    last = j;
                    while (j < len && !isWindowsSeparator(path.charCodeAt(j))) j++;
                    if (j === len || j !== last) {
                        if (firstPart === '.' || firstPart === '?') {
                            // \\.\device, \\?\device: the device is the root
                            return { rootEnd: 4, device: `\\\\${firstPart}`, isAbsolute: true };
                        }
                        if (j === len) return { rootEnd: j, device: `\\\\${firstPart}\\${path.slice(last)}`, isAbsolute: true };
                        return { rootEnd: j, device: `\\\\${firstPart}\\${path.slice(last, j)}`, isAbsolute: true };
                    }
                }
            }
            return { rootEnd: 1, device: '', isAbsolute: true };
        }
        return { rootEnd: 1, device: '', isAbsolute: true };
    }
    if (isDriveLetter(code) && path.charCodeAt(1) === 58) {
        const device = path.slice(0, 2);
        if (len > 2 && isWindowsSeparator(path.charCodeAt(2))) return { rootEnd: 3, device, isAbsolute: true };
        return { rootEnd: 2, device, isAbsolute: false };
    }
    return { rootEnd: 0, device: '', isAbsolute: false };
}

/// The end of a Windows path's root as dirname and parse see it: with the separator after a UNC share ("\\\\s\\x\\"),
/// and a device path ("\\\\?\\C:\\") read as a share.
function win32PartRoot(path) {
    const len = path.length;
    const code = path.charCodeAt(0);
    if (len === 1) return isWindowsSeparator(code) ? 1 : 0;
    if (isWindowsSeparator(code)) {
        if (!isWindowsSeparator(path.charCodeAt(1))) return 1;
        let j = 2;
        let last = j;
        while (j < len && !isWindowsSeparator(path.charCodeAt(j))) j++;
        if (j < len && j !== last) {
            last = j;
            while (j < len && isWindowsSeparator(path.charCodeAt(j))) j++;
            if (j < len && j !== last) {
                last = j;
                while (j < len && !isWindowsSeparator(path.charCodeAt(j))) j++;
                if (j === len) return j;
                if (j !== last) return j + 1;
            }
        }
        return 1;
    }
    if (isDriveLetter(code) && path.charCodeAt(1) === 58) return len > 2 && isWindowsSeparator(path.charCodeAt(2)) ? 3 : 2;
    return 0;
}

const win32 = {
    sep: '\\',
    delimiter: ';',
    resolve(...args) {
        let resolvedDevice = '';
        let resolvedTail = '';
        let resolvedAbsolute = false;
        for (let i = args.length - 1; i >= -1; i--) {
            let path;
            if (i >= 0) {
                path = args[i];
                assertPath(path, `paths[${i}]`);
                if (path.length === 0) continue;
            } else if (resolvedDevice.length === 0) {
                path = process.cwd();
            } else {
                // The current directory of that drive ("=C:" in the environment), else its root.
                path = process.env[`=${resolvedDevice}`] || process.cwd();
                if (path === undefined || (path.slice(0, 2).toLowerCase() !== resolvedDevice.toLowerCase() && path.charCodeAt(2) === 92))
                    path = `${resolvedDevice}\\`;
            }
            const { rootEnd, device, isAbsolute } = win32Root(path);
            if (device.length > 0) {
                if (resolvedDevice.length > 0) {
                    if (device.toLowerCase() !== resolvedDevice.toLowerCase()) continue;  // another drive: not this path's
                } else {
                    resolvedDevice = device;
                }
            }
            if (resolvedAbsolute) {
                if (resolvedDevice.length > 0) break;
            } else {
                resolvedTail = `${path.slice(rootEnd)}\\${resolvedTail}`;
                resolvedAbsolute = isAbsolute;
                if (isAbsolute && resolvedDevice.length > 0) break;
            }
        }
        resolvedTail = normalizeString(resolvedTail, !resolvedAbsolute, '\\', isWindowsSeparator);
        return resolvedAbsolute ? `${resolvedDevice}\\${resolvedTail}` : `${resolvedDevice}${resolvedTail}` || '.';
    },
    normalize(path) {
        assertPath(path);
        const len = path.length;
        if (len === 0) return '.';
        if (len === 1) return isPosixSeparator(path.charCodeAt(0)) ? '\\' : path;
        let { rootEnd, device, isAbsolute } = win32Root(path);
        // A UNC root alone ("\\\\server\\share"), not a device root ("\\\\?\\x").
        if (rootEnd === len && device.length > 4 && device.startsWith('\\\\') && !/^\\\\[?.]$/.test(device.slice(0, 3)))
            return `${device}\\`;
        const colon = path.indexOf(':');
        if (!isAbsolute && device === '' && colon > 0 && isWindowsReservedName(path, colon)) {
            device = path.slice(0, colon + 1);  // "CON:", "COM1:": a device of its own
            rootEnd = colon + 1;
        }
        let tail = rootEnd < len ? normalizeString(path.slice(rootEnd), !isAbsolute, '\\', isWindowsSeparator) : '';
        if (tail.length === 0 && !isAbsolute) tail = '.';
        if (tail.length > 0 && isWindowsSeparator(path.charCodeAt(len - 1))) tail += '\\';
        if (!isAbsolute && device === '' && path.includes(':')) {
            // A relative path must not become one that Windows reads as a drive's (CVE-2024-36139), as Node guards.
            if (tail.length >= 2 && isDriveLetter(tail.charCodeAt(0)) && tail.charCodeAt(1) === 58) return `.\\${tail}`;
            for (let i = path.indexOf(':'); i !== -1; i = path.indexOf(':', i + 1))
                if (i === len - 1 || isWindowsSeparator(path.charCodeAt(i + 1))) return `.\\${tail}`;
        }
        if (isWindowsReservedName(path, colon)) return `.\\${device}${tail}`;
        if (device === '') return isAbsolute ? `\\${tail}` : tail;
        return isAbsolute ? `${device}\\${tail}` : `${device}${tail}`;
    },
    isAbsolute(path) {
        assertPath(path);
        const len = path.length;
        if (len === 0) return false;
        const code = path.charCodeAt(0);
        return isWindowsSeparator(code) || (len > 2 && isDriveLetter(code) && path.charCodeAt(1) === 58 && isWindowsSeparator(path.charCodeAt(2)));
    },
    join(...args) {
        if (args.length === 0) return '.';
        let joined;
        let firstPart;
        for (let i = 0; i < args.length; ++i) {
            const arg = args[i];
            assertPath(arg);
            if (arg.length > 0) {
                if (joined === undefined) joined = firstPart = arg;
                else joined += `\\${arg}`;
            }
        }
        if (joined === undefined) return '.';
        // A first part that starts with exactly two separators stays a UNC root ("\\\\server"); more are made two.
        let needsReplace = true;
        let slashCount = 0;
        if (isWindowsSeparator(firstPart.charCodeAt(0))) {
            ++slashCount;
            const firstLen = firstPart.length;
            if (firstLen > 1 && isWindowsSeparator(firstPart.charCodeAt(1))) {
                ++slashCount;
                if (firstLen > 2) {
                    if (isWindowsSeparator(firstPart.charCodeAt(2))) ++slashCount;
                    else needsReplace = false;
                }
            }
        }
        if (needsReplace) {
            while (slashCount < joined.length && isWindowsSeparator(joined.charCodeAt(slashCount))) slashCount++;
            if (slashCount >= 2) joined = `\\${joined.slice(slashCount)}`;
        }
        return win32.normalize(joined);
    },
    relative(from, to) {
        assertPath(from, 'from');
        assertPath(to, 'to');
        if (from === to) return '';
        const fromOrig = win32.resolve(from);
        const toOrig = win32.resolve(to);
        if (fromOrig === toOrig) return '';
        from = fromOrig.toLowerCase();
        to = toOrig.toLowerCase();
        if (from === to) return '';
        // Without the trailing separators.
        let fromStart = 0;
        while (fromStart < from.length && from.charCodeAt(fromStart) === 92) fromStart++;
        let fromEnd = from.length;
        while (fromEnd - 1 > fromStart && from.charCodeAt(fromEnd - 1) === 92) fromEnd--;
        const fromLen = fromEnd - fromStart;
        let toStart = 0;
        while (toStart < to.length && to.charCodeAt(toStart) === 92) toStart++;
        let toEnd = to.length;
        while (toEnd - 1 > toStart && to.charCodeAt(toEnd - 1) === 92) toEnd--;
        const toLen = toEnd - toStart;
        const length = fromLen < toLen ? fromLen : toLen;
        let lastCommonSep = -1;
        let i = 0;
        for (; i < length; i++) {
            const fromCode = from.charCodeAt(fromStart + i);
            if (fromCode !== to.charCodeAt(toStart + i)) break;
            else if (fromCode === 92) lastCommonSep = i;
        }
        if (i !== length) {
            if (lastCommonSep === -1) return toOrig;  // another drive or share: no relative path
        } else {
            if (toLen > length) {
                if (to.charCodeAt(toStart + i) === 92) return toOrig.slice(toStart + i + 1);
                if (i === 2) return toOrig.slice(toStart + i);  // "C:\" and "C:\x"
            }
            if (fromLen > length) {
                if (from.charCodeAt(fromStart + i) === 92) lastCommonSep = i;
                else if (i === 2) lastCommonSep = 3;
            }
            if (lastCommonSep === -1) lastCommonSep = 0;
        }
        let out = '';
        for (i = fromStart + lastCommonSep + 1; i <= fromEnd; ++i) {
            if (i === fromEnd || from.charCodeAt(i) === 92) out += out.length === 0 ? '..' : '\\..';
        }
        toStart += lastCommonSep;
        if (out.length > 0) return `${out}${toOrig.slice(toStart, toEnd)}`;
        if (toOrig.charCodeAt(toStart) === 92) ++toStart;
        return toOrig.slice(toStart, toEnd);
    },
    toNamespacedPath(path) {
        if (typeof path !== 'string' || path.length === 0) return path;
        const resolved = win32.resolve(path);
        if (resolved.length <= 2) return path;
        if (resolved.charCodeAt(0) === 92 && resolved.charCodeAt(1) === 92) {
            const code = resolved.charCodeAt(2);
            if (code !== 63 && code !== 46) return `\\\\?\\UNC\\${resolved.slice(2)}`;  // not \\?\ nor \\.\
            return path;
        }
        if (isDriveLetter(resolved.charCodeAt(0)) && resolved.charCodeAt(1) === 58 && resolved.charCodeAt(2) === 92)
            return `\\\\?\\${resolved}`;
        return path;
    },
    dirname(path) {
        assertPath(path);
        const len = path.length;
        if (len === 0) return '.';
        const rootEnd = win32PartRoot(path);
        if (len === 1) return isWindowsSeparator(path.charCodeAt(0)) ? path : '.';
        if (rootEnd === len && rootEnd > 0) return path;  // the root alone
        let end = -1;
        let matchedSlash = true;
        for (let i = len - 1; i >= rootEnd; --i) {
            if (isWindowsSeparator(path.charCodeAt(i))) {
                if (!matchedSlash) {
                    end = i;
                    break;
                }
            } else {
                matchedSlash = false;
            }
        }
        if (end === -1) {
            if (rootEnd === 0) return '.';
            end = rootEnd;
        }
        return path.slice(0, end);
    },
    basename(path, suffix) {
        if (suffix !== undefined) assertPath(suffix, 'suffix');
        assertPath(path);
        let start = 0;
        if (path.length >= 2 && isDriveLetter(path.charCodeAt(0)) && path.charCodeAt(1) === 58) start = 2;
        let end = -1;
        let matchedSlash = true;
        if (suffix !== undefined && suffix.length > 0 && suffix.length <= path.length) {
            if (suffix === path) return '';
            let extIdx = suffix.length - 1;
            let firstNonSlashEnd = -1;
            for (let i = path.length - 1; i >= start; --i) {
                const code = path.charCodeAt(i);
                if (isWindowsSeparator(code)) {
                    if (!matchedSlash) {
                        start = i + 1;
                        break;
                    }
                } else {
                    if (firstNonSlashEnd === -1) {
                        matchedSlash = false;
                        firstNonSlashEnd = i + 1;
                    }
                    if (extIdx >= 0) {
                        if (code === suffix.charCodeAt(extIdx)) {
                            if (--extIdx === -1) end = i;
                        } else {
                            extIdx = -1;
                            end = firstNonSlashEnd;
                        }
                    }
                }
            }
            if (start === end) end = firstNonSlashEnd;
            else if (end === -1) end = path.length;
            return path.slice(start, end);
        }
        for (let i = path.length - 1; i >= start; --i) {
            if (isWindowsSeparator(path.charCodeAt(i))) {
                if (!matchedSlash) {
                    start = i + 1;
                    break;
                }
            } else if (end === -1) {
                matchedSlash = false;
                end = i + 1;
            }
        }
        if (end === -1) return '';
        return path.slice(start, end);
    },
    extname(path) {
        assertPath(path);
        let start = 0;
        if (path.length >= 2 && path.charCodeAt(1) === 58 && isDriveLetter(path.charCodeAt(0))) start = 2;
        let startDot = -1;
        let startPart = start;
        let end = -1;
        let matchedSlash = true;
        let preDotState = 0;
        for (let i = path.length - 1; i >= start; --i) {
            const code = path.charCodeAt(i);
            if (isWindowsSeparator(code)) {
                if (!matchedSlash) {
                    startPart = i + 1;
                    break;
                }
                continue;
            }
            if (end === -1) {
                matchedSlash = false;
                end = i + 1;
            }
            if (code === 46) {
                if (startDot === -1) startDot = i;
                else if (preDotState !== 1) preDotState = 1;
            } else if (startDot !== -1) {
                preDotState = -1;
            }
        }
        if (startDot === -1 || end === -1 || preDotState === 0 || (preDotState === 1 && startDot === end - 1 && startDot === startPart + 1))
            return '';
        return path.slice(startDot, end);
    },
    format(obj) {
        if (obj === null || typeof obj !== 'object') {
            const e = new TypeError(`The "pathObject" argument must be of type object. Received ${obj === null ? 'null' : typeof obj}`);
            e.code = 'ERR_INVALID_ARG_TYPE';
            throw e;
        }
        const dir = obj.dir || obj.root;
        const base = obj.base || `${obj.name || ''}${obj.ext ? (obj.ext[0] === '.' ? '' : '.') + obj.ext : ''}`;
        if (!dir) return base;
        return dir === obj.root ? `${dir}${base}` : `${dir}\\${base}`;
    },
    parse(path) {
        assertPath(path);
        const ret = { root: '', dir: '', base: '', ext: '', name: '' };
        const len = path.length;
        if (len === 0) return ret;
        const rootEnd = win32PartRoot(path);
        if (rootEnd === len) {
            ret.root = ret.dir = path;
            return ret;
        }
        ret.root = path.slice(0, rootEnd);
        let startDot = -1;
        let startPart = rootEnd;
        let end = -1;
        let matchedSlash = true;
        let i = len - 1;
        let preDotState = 0;
        for (; i >= rootEnd; --i) {
            const code = path.charCodeAt(i);
            if (isWindowsSeparator(code)) {
                if (!matchedSlash) {
                    startPart = i + 1;
                    break;
                }
                continue;
            }
            if (end === -1) {
                matchedSlash = false;
                end = i + 1;
            }
            if (code === 46) {
                if (startDot === -1) startDot = i;
                else if (preDotState !== 1) preDotState = 1;
            } else if (startDot !== -1) {
                preDotState = -1;
            }
        }
        if (end !== -1) {
            if (startDot === -1 || preDotState === 0 || (preDotState === 1 && startDot === end - 1 && startDot === startPart + 1)) {
                ret.base = ret.name = path.slice(startPart, end);
            } else {
                ret.name = path.slice(startPart, startDot);
                ret.base = path.slice(startPart, end);
                ret.ext = path.slice(startDot, end);
            }
        }
        ret.dir = startPart > 0 && startPart !== rootEnd ? path.slice(0, startPart - 1) : ret.root;
        return ret;
    },
    matchesGlob(path, pattern) {
        return require('internal/glob').globToRegExp(pattern).test(path.replace(/\\/g, '/'));
    },
};

posix.posix = win32.posix = posix;
posix.win32 = win32.win32 = win32;
posix.default = posix;
win32.default = win32;

win32._makeLong = win32.toNamespacedPath;
posix._makeLong = posix.toNamespacedPath;
module.exports = process.platform === 'win32' ? win32 : posix;
