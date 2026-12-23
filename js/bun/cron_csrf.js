// Bun.cron (parse, in-process jobs) and Bun.CSRF (generate, verify) as Bun 1.4.5 makes them. The cron search
// reads the system TZif files itself: the engine has no Intl, and Bun's daylight-saving rules need the transitions.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');

function argError(message, code = 'ERR_INVALID_ARG_TYPE', Ctor = TypeError) {
    const e = new Ctor(message);
    e.code = code;
    return e;
}

/// A primitive string for a string or a String object, else undefined.
function str(v) { return typeof v === 'string' ? v : v instanceof String ? String(v) : undefined; }

// ---------------------------------------------------------------------------------------------------------------
// Cron expressions
// ---------------------------------------------------------------------------------------------------------------

const kNicknames = {
    '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0',
    '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *',
};
const kMonthNames = {};
['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november',
    'december'].forEach((n, i) => { kMonthNames[n] = kMonthNames[n.slice(0, 3)] = i + 1; });
const kDayNames = {};
['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
    .forEach((n, i) => { kDayNames[n] = kDayNames[n.slice(0, 3)] = i; });
const kMonthDays = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const kIntRe = /^[+-]?\d(?:[\d_]*\d)?$/;
const kPrefix = 'Invalid cron expression: ';
const kRangeMsg = kPrefix + 'value out of range for field';

/// An integer as Bun reads it: a sign and '_' between digits are legal. NaN for anything else.
function int(s) {
    if (!kIntRe.test(s)) return NaN;
    const n = Number(s.replace(/_/g, ''));
    return n < 0 ? NaN : n + 0;
}

function fieldValue(s, lo, hi, names) {
    const named = names === undefined ? undefined : names[s.toLowerCase()];
    const v = named === undefined ? int(s) : named;
    if (!(v >= lo && v <= hi)) throw argError(kRangeMsg);
    return v;
}

/// One field as a 0/1 table with indexes 0..hi.
function parseField(text, lo, hi, names) {
    const set = new Uint8Array(hi + 1);
    for (const item of text.split(',')) {
        if (item === '') throw argError(kPrefix + 'unrecognized field syntax');
        let base = item;
        let step = 0;
        const slash = item.indexOf('/');
        if (slash >= 0) {
            step = int(item.slice(slash + 1));
            if (!(step >= 1 && step <= 127)) throw argError(kPrefix + 'step value must be a positive integer');
            base = item.slice(0, slash);
        }
        let a = lo;
        let b = hi;
        if (base !== '*') {
            const dash = base.indexOf('-');
            // '-0' is the number zero, not a range.
            if (dash > 0 && !kIntRe.test(base)) {
                const high = base.slice(dash + 1);
                a = fieldValue(base.slice(0, dash), lo, hi, names);
                if (high[0] === '-') throw argError(kRangeMsg);
                b = fieldValue(high, lo, hi, names);
                if (a > b) {
                    throw argError(kPrefix + "range must be ascending (use 'a,b' or 'a-max,0-b' for wrap-around)");
                }
            } else {
                a = fieldValue(base, lo, hi, names);
                if (step === 0) b = a;
            }
        }
        for (let v = a; v <= b; v += step || 1) set[v] = 1;
    }
    return set;
}

/// next[i] is the smallest member >= i, or -1.
function nextTable(set) {
    const next = new Int8Array(set.length + 1).fill(-1);
    for (let i = set.length - 1; i >= 0; i--) next[i] = set[i] ? i : next[i + 1];
    return next;
}

const exprCache = new Map();

function parseExpr(source) {
    let e = exprCache.get(source);
    if (e !== undefined) return e;
    let text = source.replace(/^[ \t]+|[ \t]+$/g, '');
    if (text[0] === '@') {
        text = kNicknames[text.toLowerCase()];
        if (text === undefined) throw argError(kPrefix + 'unrecognized field syntax');
    }
    const f = text === '' ? [] : text.split(/[ \t]+/);
    if (f.length < 5) {
        throw argError(kPrefix + 'expected 5 space-separated fields (minute hour day month weekday)');
    }
    if (f.length > 5) {
        throw argError(kPrefix + 'too many fields. Bun.cron uses 5 fields (minute hour day month weekday) — ' +
            'seconds are not supported');
    }
    const minutes = parseField(f[0], 0, 59);
    const hours = parseField(f[1], 0, 23);
    const dom = parseField(f[2], 1, 31);
    const months = parseField(f[3], 1, 12, kMonthNames);
    const dow = parseField(f[4], 0, 7, kDayNames);
    if (dow[7]) dow[0] = 1;
    const domStar = f[2] === '*';
    const dowStar = f[4] === '*';
    // Without a weekday rule, a day must exist in one of the months, or the search never ends.
    let possible = domStar || !dowStar;
    for (let m = 1; m <= 12 && !possible; m++) {
        for (let d = 1; d <= kMonthDays[m] && !possible; d++) possible = months[m] === 1 && dom[d] === 1;
    }
    const nextMin = nextTable(minutes);
    const list = (set, lo, hi) => {
        const out = [];
        for (let v = lo; v <= hi; v++) if (set[v] === 1) out.push(v);
        return out.length === hi - lo + 1 ? '*' : out.join(',');
    };
    e = {
        // The expression as Bun writes it for the system: each field is '*' or the list of its values.
        text: [list(minutes, 0, 59), list(hours, 0, 23), list(dom, 1, 31), list(months, 1, 12), list(dow, 0, 6)].join(' '),
        nextMin, nextHour: nextTable(hours), firstMin: nextMin[0], dom, months, dow, possible,
        // 0: every day, 1: weekday only, 2: day of month only, 3: one of the two.
        dayMode: domStar ? (dowStar ? 0 : 1) : dowStar ? 2 : 3,
        // Bun runs a job in both passes of a repeated hour only when it names every minute or every hour.
        wild: !minutes.includes(0) || !hours.includes(0),
    };
    if (exprCache.size >= 512) exprCache.clear();
    exprCache.set(source, e);
    return e;
}

// ---------------------------------------------------------------------------------------------------------------
// Time zones
// ---------------------------------------------------------------------------------------------------------------

const kZoneDir = '/usr/share/zoneinfo/';

function daysFromCivil(y, m, d) {
    if (m <= 2) y--;
    const era = Math.floor(y / 400);
    const yoe = y - era * 400;
    const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1;
    return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
}

function isLeap(y) { return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0); }

/// [+-]hh[:mm[:ss]] at the start of s, as seconds. Returns [seconds, rest].
function posixTime(s) {
    const m = /^([+-]?)(\d+)(?::(\d+))?(?::(\d+))?/.exec(s);
    if (m === null) return null;
    const v = Number(m[2]) * 3600 + Number(m[3] || 0) * 60 + Number(m[4] || 0);
    return [m[1] === '-' ? -v : v, s.slice(m[0].length)];
}

function posixDate(s) {
    const m = /^(?:M(\d+)\.(\d)\.(\d)|(J?)(\d+))(?:\/([+-]?[\d:]+))?$/.exec(s);
    if (m === null) return null;
    const time = m[6] === undefined ? 7200 : posixTime(m[6])[0];
    return m[1] !== undefined ? { month: Number(m[1]), week: Number(m[2]), day: Number(m[3]), time }
        : { julian: m[4] === 'J', n: Number(m[5]), time };
}

/// The rule that a TZif footer gives for the time after the last transition: 'PST8PDT,M3.2.0,M11.1.0'.
function posixRule(text) {
    const name = /^(?:<[^>]*>|[A-Za-z]+)/;
    let m = name.exec(text);
    if (m === null) return null;
    const std = posixTime(text.slice(m[0].length));
    if (std === null) return null;
    const rule = { std: -std[0], dst: 0, start: null, end: null };
    m = name.exec(std[1]);
    if (m === null) return rule;
    let rest = std[1].slice(m[0].length);
    const dst = posixTime(rest);
    rule.dst = dst === null ? rule.std + 3600 : -dst[0];
    if (dst !== null) rest = dst[1];
    const parts = rest.split(',');
    rule.start = parts.length === 3 ? posixDate(parts[1]) : null;
    rule.end = rule.start && posixDate(parts[2]);
    return rule.end ? rule : null;
}

/// The local second of the year at which a rule date takes effect.
function ruleSecond(r, year) {
    let day;
    if (r.month === undefined) {
        day = daysFromCivil(year, 1, 1) + (r.julian ? r.n - 1 + (r.n >= 60 && isLeap(year) ? 1 : 0) : r.n);
    } else {
        const first = daysFromCivil(year, r.month, 1);
        day = first + (r.day - ((first % 7) + 11) % 7 + 7) % 7 + (r.week - 1) * 7;
        const length = r.month === 2 && !isLeap(year) ? 28 : kMonthDays[r.month];
        if (day >= first + length) day -= 7;
    }
    return day * 86400 + r.time;
}

function readInt64(buf, o) { return buf.readInt32BE(o) * 4294967296 + buf.readUInt32BE(o + 4); }

/// A zone from TZif bytes: the transition seconds, the offset after each one, and the footer rule.
function parseTzif(buf) {
    if (buf.length < 88 || buf.toString('latin1', 0, 4) !== 'TZif' || buf[4] < 0x32) return null;
    // Version 2 repeats the data with 64-bit times after the version 1 block.
    const h = 44 + buf.readUInt32BE(32) * 5 + buf.readUInt32BE(36) * 6 + buf.readUInt32BE(40) +
        buf.readUInt32BE(28) * 8 + buf.readUInt32BE(24) + buf.readUInt32BE(20);
    const timeCount = buf.readUInt32BE(h + 32);
    const typeCount = buf.readUInt32BE(h + 36);
    const times = h + 44;
    const indexes = times + timeCount * 8;
    const types = indexes + timeCount;
    const footer = types + typeCount * 6 + buf.readUInt32BE(h + 40) + buf.readUInt32BE(h + 28) * 12 +
        buf.readUInt32BE(h + 24) + buf.readUInt32BE(h + 20);
    const zone = { first: typeCount ? buf.readInt32BE(types) : 0, times: [], offsets: [], rule: null, last: null };
    let offset = zone.first;
    for (let i = 0; i < timeCount; i++) {
        const next = buf.readInt32BE(types + buf[indexes + i] * 6);
        // A change of the name alone is not a transition for the search.
        if (next === offset) continue;
        zone.times.push(readInt64(buf, times + i * 8));
        zone.offsets.push(offset = next);
    }
    const end = buf.indexOf(10, footer + 1);
    if (buf[footer] === 10 && end > footer + 1) zone.rule = posixRule(buf.toString('latin1', footer + 1, end));
    return zone;
}

const kUtc = { first: 0, times: [], offsets: [], rule: null, last: null };

/// The span of one offset around second s: { start, end, offset, before }, where before is the offset that
/// was in effect up to start.
function spanAt(zone, s) {
    let span = zone.last;
    if (span !== null && s >= span.start && s < span.end) return span;
    const times = zone.times;
    const n = times.length;
    let lo = 0;
    let hi = n;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (times[mid] <= s) lo = mid + 1; else hi = mid;
    }
    // lo is the count of transitions at or before s.
    const offset = lo === 0 ? zone.first : zone.offsets[lo - 1];
    span = {
        start: lo === 0 ? -Infinity : times[lo - 1],
        end: lo < n ? times[lo] : Infinity,
        offset,
        before: lo < 2 ? zone.first : zone.offsets[lo - 2],
    };
    const r = zone.rule;
    if (lo === n && r !== null && r.start !== null) {
        const year = Math.floor((s + r.std) / 31556952) + 1970;
        for (let y = year - 1; y <= year + 1; y++) {
            const toDst = ruleSecond(r.start, y) - r.std;
            const toStd = ruleSecond(r.end, y) - r.dst;
            if (toDst > span.start && toDst <= s) { span.start = toDst; span.offset = r.dst; span.before = r.std; }
            if (toStd > span.start && toStd <= s) { span.start = toStd; span.offset = r.std; span.before = r.dst; }
            if (toDst > s && toDst < span.end) span.end = toDst;
            if (toStd > s && toStd < span.end) span.end = toStd;
        }
    }
    zone.last = span;
    return span;
}

const zoneCache = new Map();
let zoneNames;

function readZone(path) {
    try { return parseTzif(fs.readFileSync(path)); } catch { return null; }
}

/// Lower-case zone name to file name, from the zone and link lines of tzdata.zi. null if there is no such file.
function loadZoneNames() {
    let text;
    try { text = fs.readFileSync(kZoneDir + 'tzdata.zi', 'latin1'); } catch { return null; }
    const names = new Map();
    for (const line of text.split('\n')) {
        const p = line.split(' ');
        if (p[0] === 'Z' && p[1] !== 'Factory') names.set(p[1].toLowerCase(), p[1]);
        else if (p[0] === 'L') names.set(p[2].toLowerCase(), [p[2], p[1]]);
    }
    return names;
}

/// A zone as Windows' ICU gives it (src/native/natives_zone.cpp), or null. With no name, the system's zone.
function icuZone(name) {
    const z = native.zone(name);
    return z === undefined ? null : { first: z[0], times: z[1], offsets: z[2], rule: null, last: null };
}

/// The zone for an IANA name in any letter case, or null.
function namedZone(name) {
    const key = name.toLowerCase();
    let zone = zoneCache.get(key);
    if (zone !== undefined) return zone;
    if (zoneNames === undefined) zoneNames = loadZoneNames();
    zone = null;
    if (zoneNames !== null) {
        const hit = zoneNames.get(key);
        if (typeof hit === 'string') zone = readZone(kZoneDir + hit);
        // A system without the legacy links has only the file of the target.
        else if (hit !== undefined) zone = readZone(kZoneDir + hit[0]) || readZone(kZoneDir + hit[1]);
    } else if (native.zone !== undefined) {
        zone = icuZone(name);  // Windows has no zone files
    } else if (/^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+)*$/.test(name) &&
        !/^(Factory|localtime|posixrules|posix\/.*|right\/.*)$/.test(name)) {
        zone = readZone(kZoneDir + name);
    }
    // UTC needs no file: a system without zone data still knows it.
    if (zone === null && /^(etc\/)?(utc|uct|gmt|universal|zulu)$/.test(key)) zone = kUtc;
    zoneCache.set(key, zone);
    return zone;
}

/// The zone of the process: TZ, else /etc/localtime (on Windows the system's zone). UTC when that names no zone, as in Bun.
function localZone() {
    const tz = process.env.TZ;
    const key = tz === undefined ? ':local' : ':' + tz;
    let zone = zoneCache.get(key);
    if (zone === undefined) {
        zone = (tz !== undefined ? namedZone(tz.replace(/^:/, '')) : native.zone !== undefined ? icuZone() : readZone('/etc/localtime')) || kUtc;
        zoneCache.set(key, zone);
    }
    return zone;
}

function zoneOption(options) {
    if (options === undefined || options === null) return localZone();
    if (typeof options !== 'object' && typeof options !== 'function') {
        throw argError('Bun.cron: options must be an object');
    }
    const value = options.tz;
    if (value === undefined || value === null) return localZone();
    const name = str(value);
    if (name === undefined) throw argError('Bun.cron: options.tz must be a string');
    const zone = namedZone(name);
    if (zone === null) throw argError("Bun.cron: unknown time zone '" + name + "'");
    return zone;
}

// ---------------------------------------------------------------------------------------------------------------
// Next run time
// ---------------------------------------------------------------------------------------------------------------

const kMaxSecond = 8.64e12;

/// The first wall-clock second >= c and < limit that the expression matches, or Infinity. Wall-clock seconds count
/// from 1970-01-01 00:00 of the zone, with no offset.
function findWall(e, c, limit) {
    let day = Math.floor(c / 86400);
    let minute = Math.ceil((c - day * 86400) / 60);
    // Civil date of the day number.
    const z = day + 719468;
    const era = Math.floor(z / 146097);
    const doe = z - era * 146097;
    const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    const mp = Math.floor((5 * doy + 2) / 153);
    let d = doy - Math.floor((153 * mp + 2) / 5) + 1;
    let m = mp < 10 ? mp + 3 : mp - 9;
    let y = yoe + era * 400 + (m <= 2 ? 1 : 0);
    let wd = ((day % 7) + 11) % 7;
    let length = m === 2 && !isLeap(y) ? 28 : kMonthDays[m];
    const { months, dom, dow, dayMode, nextHour, nextMin, firstMin } = e;
    for (;;) {
        if (day * 86400 >= limit) return Infinity;
        if (months[m] === 0) {
            const skip = length - d + 1;
            day += skip;
            wd = (wd + skip) % 7;
            d = 1;
            minute = 0;
            if (++m > 12) { m = 1; y++; }
            length = m === 2 && !isLeap(y) ? 28 : kMonthDays[m];
            continue;
        }
        if (dayMode === 0 || (dayMode === 1 ? dow[wd] : dayMode === 2 ? dom[d] : dom[d] | dow[wd]) === 1) {
            let h = minute >= 1440 ? -1 : nextHour[(minute / 60) | 0];
            if (h >= 0) {
                let mi = h * 60 > minute ? firstMin : nextMin[minute % 60];
                if (mi < 0) { h = nextHour[h + 1]; mi = firstMin; }
                if (h >= 0) {
                    const found = day * 86400 + (h * 60 + mi) * 60;
                    return found < limit ? found : Infinity;
                }
            }
        }
        day++;
        minute = 0;
        wd = wd === 6 ? 0 : wd + 1;
        if (++d > length) {
            d = 1;
            if (++m > 12) { m = 1; y++; }
            length = m === 2 && !isLeap(y) ? 28 : kMonthDays[m];
        }
    }
}

/// The next run after fromMs as milliseconds, or null. It walks the offset spans of the zone: a time that
/// a forward jump skips runs once, right after the jump plus its minutes into the gap; a time that a
/// backward jump repeats runs once, unless the job is wild.
function nextRun(e, zone, fromMs) {
    if (!e.possible) return null;
    const s = Math.floor(fromMs / 1000);
    let span = spanAt(zone, s);
    let c = (Math.floor((s + span.offset) / 60) + 1) * 60;
    for (;;) {
        const limit = Math.min(span.end, kMaxSecond + 1) + span.offset;
        if (!e.wild && span.before > span.offset && c < span.start + span.before) c = span.start + span.before;
        let found = findWall(e, c, limit);
        if (found === Infinity) {
            if (span.end > kMaxSecond) return null;
            const next = spanAt(zone, span.end);
            if (next.offset > span.offset) found = findWall(e, limit, span.end + next.offset);
            if (found === Infinity) {
                c = span.end + next.offset;
                span = next;
                continue;
            }
        }
        return (found - span.offset) * 1000;
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Bun.cron
// ---------------------------------------------------------------------------------------------------------------

const kTitleMsg = 'Cron title must contain only alphanumeric characters, hyphens, and underscores';
const kMaxDelay = 2147483647;
const jobs = new WeakMap();

function jobState(job) {
    const state = jobs.get(job);
    if (state === undefined) throw argError('Expected this to be instanceof CronJob', 'ERR_INVALID_THIS');
    return state;
}

function arm(job, state) {
    if (state.stopped) return;
    const at = nextRun(state.expr, state.zone, Date.now());
    if (at === null) return;
    const wait = () => {
        // A timer cannot wait longer than 2^31 ms, and it can fire a little early.
        const delay = at - Date.now();
        if (delay > 0) {
            state.timer = (internal.fakeTimers || { setTimeout }).setTimeout(wait, Math.min(delay, kMaxDelay));
            if (!state.ref) state.timer.unref();
            return;
        }
        state.timer = null;
        let result;
        // The next run starts only after the handler ends, also when it throws or rejects.
        try {
            result = state.handler.call(job);
        } catch (err) {
            arm(job, state);
            throw err;
        }
        if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
            result.then(() => arm(job, state), (err) => { arm(job, state); throw err; });
        } else {
            arm(job, state);
        }
    };
    wait();
}

const cronJobPrototype = Object.defineProperties({}, {
    cron: { get() { return jobState(this).source; }, enumerable: true },
    ref: {
        value: function ref() {
            const state = jobState(this);
            state.ref = true;
            if (state.timer !== null) state.timer.ref();
            return this;
        },
        writable: true, enumerable: true,
    },
    stop: {
        value: function stop() {
            const state = jobState(this);
            state.stopped = true;
            if (state.timer !== null) (internal.fakeTimers || { clearTimeout }).clearTimeout(state.timer);
            state.timer = null;
            return this;
        },
        writable: true, enumerable: true,
    },
    unref: {
        value: function unref() {
            const state = jobState(this);
            state.ref = false;
            if (state.timer !== null) state.timer.unref();
            return this;
        },
        writable: true, enumerable: true,
    },
    [Symbol.dispose]: {
        value: { [Symbol.dispose]() { return this.stop(); } }[Symbol.dispose], writable: true, configurable: true,
    },
    [Symbol.toStringTag]: { value: 'CronJob', configurable: true },
});

function cron(schedule, handler, options) {
    if (typeof handler === 'function') {
        const zone = zoneOption(options);
        const source = str(schedule);
        if (source === undefined) throw argError('Bun.cron() expects a string cron expression');
        const expr = parseExpr(source);
        if (nextRun(expr, zone, Date.now()) === null) {
            throw argError("Cron expression '" + source + "' has no future occurrences");
        }
        const job = Object.create(cronJobPrototype);
        const state = { source, expr, zone, handler, timer: null, ref: true, stopped: false };
        jobs.set(job, state);
        arm(job, state);
        return job;
    }
    // Bun.cron(path, schedule, title) registers a job with the operating system.
    if (str(schedule) === undefined) throw argError('Bun.cron() expects a string path as the first argument');
    if (options === undefined) {
        throw argError('Bun.cron(schedule, handler) expects a function handler as the second argument');
    }
    if (str(handler) === undefined) throw argError('Bun.cron() expects a string schedule as the second argument');
    const title = str(options);
    if (title === undefined) throw argError('Bun.cron() expects a string title as the third argument');
    if (!/^[A-Za-z0-9_-]+$/.test(title)) throw argError(kTitleMsg);
    const period = parseExpr(str(handler)).text;
    // The path is read from the folder of the main script, as a module's name.
    const path = require('node:path');
    let file;
    try {
        file = require('internal/loader').resolve(path.resolve(path.dirname(Bun.main), str(schedule)), Bun.main, true);
    } catch {
        throw argError('Failed to resolve path');
    }
    if (!path.isAbsolute(file)) throw argError('Failed to resolve path');
    return crontab(title, `# bun-cron: ${title}\n${period} '${process.execPath}' run --cron-title=${title} --cron-period='${period}' '${file}'\n`, 'bun-cron-tmp');
}

let crontabCount = 0;
/// The user's crontab without the job `title` (a line "# bun-cron: <title>" and the line after it), with `entry` at
/// its end: read with `crontab -l`, written to a file and installed with `crontab <file>`.
async function crontab(title, entry, suffix) {
    const listed = Bun.spawn(['crontab', '-l'], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' });
    const [text, code] = await Promise.all([new Response(listed.stdout).text(), listed.exited]);
    const lines = code === 0 ? text.split('\n') : [];  // (no crontab yet: an error of `crontab -l`)
    let out = '';
    for (let i = 0; i < lines.length; i++) {
        if (lines[i] === '# bun-cron: ' + title) i++;
        else if (lines[i] !== '') out += lines[i] + '\n';
    }
    const file = require('node:path').join(require('node:os').tmpdir(), `.${crypto.randomBytes(8).toString('hex')}-${crontabCount++}.${suffix}`);
    fs.writeFileSync(file, out + entry);
    try {
        const exit = await Bun.spawn(['crontab', file], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).exited;
        if (exit !== 0) throw new Error('Process exited with code ' + exit);
    } finally {
        fs.unlinkSync(file);
    }
}

/// pechka run --cron-title=<title> --cron-period=<schedule> <file>: what the system's cron starts. The file's default
/// export has scheduled(controller); the process lives until what it returns settles.
function runScheduled(args) {
    let title, period;
    const rest = [];
    for (const a of args) {
        if (a.startsWith('--cron-title=')) title = a.slice(13);
        else if (a.startsWith('--cron-period=')) period = a.slice(14);
        else rest.push(a);
    }
    if (title === undefined || period === undefined || rest.length === 0) {
        native.write(2, 'error: --cron-title and --cron-period must be provided together\n');
        process.exitCode = 1;
        return;
    }
    require('internal/loader').runEval(`const mod = await import(${JSON.stringify(require('node:path').resolve(rest[0]))});
const target = mod.default || mod;
if (typeof target.scheduled !== "function") throw new Error("Module does not export default.scheduled()");
await target.scheduled({ cron: ${JSON.stringify(period)}, type: "scheduled", scheduledTime: Date.now() });`);
}

cron.parse = function parse(expression) {
    const source = str(expression);
    if (source === undefined) {
        throw argError('Bun.cron.parse() expects a string cron expression as the first argument');
    }
    const expr = parseExpr(source);
    let from = arguments[1];
    if (from === undefined || from === null) from = Date.now();
    else if (from instanceof Date) from = from.getTime();
    else if (typeof from !== 'number') {
        throw argError('Bun.cron.parse() expects the second argument to be a Date or number (ms since epoch)');
    }
    if (!(from >= -8.64e15 && from <= 8.64e15)) throw argError('Invalid date value');
    const at = nextRun(expr, zoneOption(arguments[2]), from);
    return at === null ? null : new Date(at);
};

cron.remove = function remove(title) {
    title = str(title);
    if (title === undefined) throw argError('Bun.cron.remove() expects a string title');
    if (!/^[A-Za-z0-9_-]+$/.test(title)) throw argError(kTitleMsg);
    return crontab(title, '', 'bun-cron-rm-tmp');
};

// ---------------------------------------------------------------------------------------------------------------
// Bun.CSRF
// ---------------------------------------------------------------------------------------------------------------

// Token bytes: time in ms (8, big endian), nonce (16), lifetime in ms (8, big endian), then
// HMAC(secret, the 32 bytes before + session id).
const kHead = 32;
const kDay = 86400000;
const kAlgorithms = {
    'sha256': ['sha256', 32], 'sha-256': ['sha256', 32],
    'sha384': ['sha384', 48], 'sha-384': ['sha384', 48],
    'sha512': ['sha512', 64], 'sha-512': ['sha512', 64],
    'sha512-256': ['sha512-256', 32], 'sha-512/256': ['sha512-256', 32], 'sha-512_256': ['sha512-256', 32],
    'blake2b256': ['blake2b256', 32], 'blake2b512': ['blake2b512', 64],
};
const kFormatMsg = "Invalid format: must be 'base64', 'base64url', or 'hex'";
const kHexRe = /^(?:[0-9a-fA-F]{2})+$/;
let defaultSecret;

function received(v) {
    if (v === null) return 'Received null';
    if (typeof v === 'function') return 'Received function ' + v.name;
    if (typeof v === 'object') return 'Received an instance of ' + (v.constructor ? v.constructor.name : 'Object');
    let text = String(v);
    if (typeof v === 'string') text = "'" + (v.length > 28 ? v.slice(0, 25) + '...' : v) + "'";
    else if (typeof v === 'bigint') text += 'n';
    return 'Received type ' + typeof v + ' (' + text + ')';
}

/// A count of milliseconds from the options, checked as Bun checks it.
function milliseconds(value, name) {
    if (typeof value !== 'number') {
        throw argError('The "' + name + '" property must be of type number. ' + received(value));
    }
    const range = !Number.isInteger(value) ? 'an integer'
        : value < 0 || value > Number.MAX_SAFE_INTEGER ? '>= 0 && <= 9007199254740991' : null;
    if (range !== null) {
        let text = String(value);
        if (Number.isInteger(value) && Math.abs(value) > 4294967296) text = text.replace(/\B(?=(\d{3})+$)/g, '_');
        throw argError('The value of "' + name + '" is out of range. It must be ' + range + '. Received ' + text,
            'ERR_OUT_OF_RANGE', RangeError);
    }
    return value;
}

function stringOption(value, name) {
    const text = str(value);
    if (text === undefined) throw argError(name + ' must be a string');
    return text;
}

// Bun checks for empty strings only after it has read the types and the numbers.
function nonEmpty(secret, sessionId) {
    if (secret === '') throw argError('Secret must be a non-empty string');
    if (sessionId === '') throw argError('sessionId must be a non-empty string');
}

function formatOption(value) {
    const name = value === undefined ? '' : String(value).toLowerCase();
    if (name === '') return 'base64url';
    if (name !== 'base64' && name !== 'base64url' && name !== 'hex') throw argError(kFormatMsg);
    return name;
}

function algorithmOption(value, name) {
    if (value === undefined) return kAlgorithms.sha256;
    const text = str(value);
    if (text === undefined) throw argError(name + '.algorithm must be a string');
    const algorithm = kAlgorithms[text.toLowerCase()];
    if (algorithm === undefined) throw argError('Algorithm not supported');
    return algorithm;
}

// The BLAKE2b constants as pairs of 32-bit words, low word first.
const kBlakeIv = new Uint32Array([0xf3bcc908, 0x6a09e667, 0x84caa73b, 0xbb67ae85, 0xfe94f82b, 0x3c6ef372, 0x5f1d36f1,
    0xa54ff53a, 0xade682d1, 0x510e527f, 0x2b3e6c1f, 0x9b05688c, 0xfb41bd6b, 0x1f83d9ab, 0x137e2179, 0x5be0cd19]);
const kBlakeSigma = ['0123456789abcdef', 'ea489fd61c02b753', 'b8c052fdae367194', '7931dcbe265a40f8', '905724afe1bc683d',
    '2c6a0b834d75fe19', 'c51fed4a0763928b', 'db7ec13950f4862a', '6fe9b308c2d714a5', 'a2847615fb9e3cd0']
    .map((row) => Array.from(row, (c) => parseInt(c, 16) * 2));
const kBlakeMix = [0, 8, 16, 24, 2, 10, 18, 26, 4, 12, 20, 28, 6, 14, 22, 30,
    0, 10, 20, 30, 2, 12, 22, 24, 4, 14, 16, 26, 6, 8, 18, 28];
const blakeV = new Uint32Array(32);
const blakeM = new Uint32Array(32);

/// v[a] += v[b] + m[x], on 64-bit values held as two words.
function blakeAdd(a, b, x) {
    const v = blakeV;
    const low = v[a] + v[b] + blakeM[x];
    v[a + 1] += v[b + 1] + blakeM[x + 1] + Math.floor(low / 4294967296);
    v[a] = low;
}

function blakeHalf(a, b, c, d, x, r1, r2) {
    const v = blakeV;
    blakeAdd(a, b, x);
    // v[d] = rotr(v[d] ^ v[a], r1), where r1 is 32 or 16.
    let low = v[d] ^ v[a];
    let high = v[d + 1] ^ v[a + 1];
    if (r1 === 32) { v[d] = high; v[d + 1] = low; } else {
        v[d] = (low >>> 16) | (high << 16);
        v[d + 1] = (high >>> 16) | (low << 16);
    }
    const sum = v[c] + v[d];
    v[c + 1] += v[d + 1] + (sum > 4294967295 ? 1 : 0);
    v[c] = sum;
    // v[b] = rotr(v[b] ^ v[c], r2), where r2 is 24 or 63.
    low = v[b] ^ v[c];
    high = v[b + 1] ^ v[c + 1];
    if (r2 === 24) {
        v[b] = (low >>> 24) | (high << 8);
        v[b + 1] = (high >>> 24) | (low << 8);
    } else {
        v[b] = (low << 1) | (high >>> 31);
        v[b + 1] = (high << 1) | (low >>> 31);
    }
}

/// BLAKE2b with a 32-byte digest and no key (RFC 7693). The engine has only the 64-byte one.
function blake2b256(input) {
    const h = Uint32Array.from(kBlakeIv);
    h[0] ^= 0x01010020;
    const v = blakeV;
    const m = blakeM;
    const block = Buffer.alloc(128);
    let offset = 0;
    do {
        const last = offset + 128 >= input.length;
        block.fill(0);
        input.copy(block, 0, offset, offset + 128);
        for (let i = 0; i < 32; i++) m[i] = block.readUInt32LE(i * 4);
        v.set(h);
        v.set(kBlakeIv, 16);
        v[24] ^= last ? input.length : offset + 128;
        if (last) { v[28] = ~v[28]; v[29] = ~v[29]; }
        for (let round = 0; round < 12; round++) {
            const sigma = kBlakeSigma[round % 10];
            for (let i = 0; i < 8; i++) {
                const a = kBlakeMix[i * 4];
                const b = kBlakeMix[i * 4 + 1];
                const c = kBlakeMix[i * 4 + 2];
                const d = kBlakeMix[i * 4 + 3];
                blakeHalf(a, b, c, d, sigma[2 * i], 32, 24);
                blakeHalf(a, b, c, d, sigma[2 * i + 1], 16, 63);
            }
        }
        for (let i = 0; i < 16; i++) h[i] ^= v[i] ^ v[i + 16];
        offset += 128;
    } while (offset < input.length);
    const out = Buffer.alloc(32);
    for (let i = 0; i < 8; i++) out.writeUInt32LE(h[i], i * 4);
    return out;
}

/// HMAC over head + session id. node:crypto has no HMAC with BLAKE2b-256, so that one is built from the hash.
function sign(algorithm, secret, head, sessionId) {
    if (secret === undefined) secret = defaultSecret || (defaultSecret = crypto.randomBytes(32));
    if (algorithm[0] !== 'blake2b256') {
        const h = crypto.createHmac(algorithm[0], secret).update(head);
        if (sessionId !== undefined) h.update(sessionId);
        return h.digest();
    }
    let key = Buffer.from(secret);
    if (key.length > 128) key = blake2b256(key);
    const pad = Buffer.alloc(128, 0x36);
    for (let i = 0; i < key.length; i++) pad[i] ^= key[i];
    const inner = blake2b256(Buffer.concat([pad, head, Buffer.from(sessionId || '')]));
    for (let i = 0; i < 128; i++) pad[i] ^= 0x6a;
    return blake2b256(Buffer.concat([pad, inner]));
}

// One call for random bytes serves many tokens.
const noncePool = Buffer.allocUnsafe(4096);
let nonceUsed = 4096;

/// Writes n as 8 bytes, big endian, at offset o. n is a safe integer.
function writeUInt64(buf, n, o) {
    const high = Math.floor(n / 4294967296);
    buf[o] = 0;
    buf[o + 1] = high >>> 16;
    buf[o + 2] = high >>> 8;
    buf[o + 3] = high;
    buf[o + 4] = n >>> 24;
    buf[o + 5] = n >>> 16;
    buf[o + 6] = n >>> 8;
    buf[o + 7] = n;
}

function generate() {
    let secret = arguments[0];
    const options = arguments[1];
    if (secret !== undefined) secret = stringOption(secret, 'secret');
    let expiresIn = kDay;
    let sessionId;
    let format = 'base64url';
    let algorithm = kAlgorithms.sha256;
    if (options === null || typeof options !== 'object') {
        nonEmpty(secret);
    } else {
        const name = 'CSRFGenerateOptions';
        let value = options.expiresIn;
        if (value !== undefined) expiresIn = milliseconds(value, name + '.expiresIn');
        value = options.sessionId;
        if (value !== undefined && value !== null) sessionId = stringOption(value, name + '.sessionId');
        nonEmpty(secret, sessionId);
        format = formatOption(options.encoding);
        algorithm = algorithmOption(options.algorithm, name);
    }
    const token = Buffer.allocUnsafe(kHead + algorithm[1]);
    writeUInt64(token, Date.now(), 0);
    if (nonceUsed === 4096) { crypto.randomFillSync(noncePool); nonceUsed = 0; }
    noncePool.copy(token, 8, nonceUsed, nonceUsed += 16);
    writeUInt64(token, expiresIn, 24);
    token.set(sign(algorithm, secret, token.subarray(0, kHead), sessionId), kHead);
    return token.toString(format);
}

function verify(token) {
    const options = arguments[1];
    token = str(token);
    if (token === undefined) throw argError('token must be a string');
    let secret;
    let sessionId;
    let maxAge = kDay;
    let format = 'base64url';
    let algorithm = kAlgorithms.sha256;
    if (options === null || typeof options !== 'object') {
        if (token === '') throw argError('Token must be a non-empty string');
    } else {
        const name = 'CSRFVerifyOptions';
        let value = options.secret;
        if (value !== undefined && value !== null) secret = stringOption(value, name + '.secret');
        value = options.sessionId;
        if (value !== undefined && value !== null) sessionId = stringOption(value, name + '.sessionId');
        value = options.maxAge;
        if (value !== undefined) maxAge = milliseconds(value, name + '.maxAge');
        if (token === '') throw argError('Token must be a non-empty string');
        nonEmpty(secret, sessionId);
        format = formatOption(options.encoding);
        algorithm = algorithmOption(options.algorithm, name);
    }
    let bytes;
    if (format === 'hex') {
        // Buffer stops at the first bad digit; Bun rejects the token.
        if (!kHexRe.test(token)) return false;
        bytes = Buffer.from(token, 'hex');
    } else {
        bytes = Buffer.from(token, 'base64');
    }
    if (bytes.length !== kHead + algorithm[1]) return false;
    const now = Date.now();
    if ((bytes[0] | bytes[1] | bytes[24] | bytes[25]) === 0 && bytes[2] < 16 && bytes[26] < 16) {
        const time = (bytes[2] * 256 + bytes[3]) * 4294967296 + bytes[4] * 16777216 + bytes[5] * 65536 +
            bytes[6] * 256 + bytes[7];
        const life = (bytes[26] * 256 + bytes[27]) * 4294967296 + bytes[28] * 16777216 + bytes[29] * 65536 +
            bytes[30] * 256 + bytes[31];
        if (life > 0 && now > time + life) return false;
        if (maxAge > 0 && now - time > maxAge) return false;
    } else {
        // Bun adds the two 64-bit fields with wrap-around.
        const time = bytes.readBigUInt64BE(0);
        const life = bytes.readBigUInt64BE(24);
        if (life > 0n && BigInt(now) > BigInt.asUintN(64, time + life)) return false;
        if (maxAge > 0 && BigInt(now) - time > BigInt(maxAge)) return false;
    }
    const expected = sign(algorithm, secret, bytes.subarray(0, kHead), sessionId);
    // Reads every byte, so the time does not show where the first difference is.
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ bytes[kHead + i];
    return diff === 0;
}

module.exports = { cron, runScheduled, CSRF: { generate, verify } };
