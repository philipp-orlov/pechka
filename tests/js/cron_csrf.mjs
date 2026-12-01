// Bun.cron (parse, in-process jobs, argument checks) and Bun.CSRF (generate, verify) against Bun 1.4.5.
import crypto from 'node:crypto';

process.env.TZ = 'America/Los_Angeles';
const show = (r) => r instanceof Date ? r.toISOString() : typeof r === 'string' ? r : JSON.stringify(r);
const t = (label, f) => {
    try { console.log(label, 'OK', show(f())); } catch (e) { console.log(label, 'ERR', e.name, e.code, e.message); }
};

// --- Bun.cron: shape -------------------------------------------------------------------------------------------
console.log(typeof Bun.cron, Bun.cron.name, Bun.cron.length, Object.keys(Bun.cron).sort().join());
console.log(Bun.cron.parse.name, Bun.cron.parse.length, Bun.cron.remove.name, Bun.cron.remove.length);

// --- Bun.cron.parse: expressions -------------------------------------------------------------------------------
const kStart = Date.UTC(2025, 0, 1, 0, 0, 30, 500);
const P = (e, d = kStart, o = { tz: 'UTC' }) => t(JSON.stringify(e), () => Bun.cron.parse(e, d, o));
for (const e of ['* * * * *', '*/15 * * * *', '0 * * * *', '0 0 * * *', '0 0 1 * *', '0 0 1 1 *', '0 0 * * 0',
    '0 0 * * 7', '0 0 * * 8', '0 0 * * SUN', '0 0 * * sun', '0 0 * * Sunday', '0 0 * * MON-FRI', '0 0 * * 1-5',
    '0 0 * * 5-1', '0 0 * * FRI-MON', '0 0 * * 6-7', '0 0 * * 0-7', '0 0 13 * 5', '0 0 13 * *', '0 0 * * 5',
    '0 0 */2 * 5', '0 0 * * */2', '0 0 1-31 * 5', '0 0 13 * 0-6', '0 0 13 * 0-7', '0 0 ? * *', '0 0 L * *',
    '0 0 * * 5L', '0 0 * * 5#2', '0 0 15W * *', '@yearly', '@annually', '@monthly', '@weekly', '@daily',
    '@midnight', '@hourly', '@reboot', '@every 5m', '@DAILY', '@Daily', '@foo', '@', '60 * * * *', '* 24 * * *',
    '* * 0 * *', '* * 32 * *', '* * * 0 *', '* * * 13 *', '* * * * -1', '-1 * * * *', '1.5 * * * *', 'a * * * *',
    '*/0 * * * *', '*/60 * * * *', '*/61 * * * *', '*/127 * * * *', '*/128 * * * *', '5/15 * * * *',
    '5-10/2 * * * *', '10-5 * * * *', '5-5 * * * *', '1,2,3 * * * *', '1,,2 * * * *', ',1 * * * *', '1, * * * *',
    '1-2-3 * * * *', '*/5/2 * * * *', '*/ * * * *', '/5 * * * *', '1- * * * *', '-1-5 * * * *', '** * * * *',
    '*5 * * * *', '5* * * * *', '0 0 1 JAN *', '0 0 1 jan *', '0 0 1 January *', '0 0 1 JAN-MAR *',
    '0 0 1 JAN,FEB *', '0 0 1 jan/2 *', '0 0 1 DEC-FEB *', '0 0 * * MON,WED', '0 0 * * MON/2', '0 0 * * mon-7',
    '0 0 JAN * *', 'MON * * * *', '  * * * * *  ', '*  *  *  *  *', '*\t*\t*\t*\t*', '*\n* * * *', '', '   ',
    '* * * *', '* * * * * *', '* * * * * * *', '0 0 30 2 *', '0 0 29 2 *', '0 0 31 4,6,9,11 *', '0 0 31 * *',
    '59 23 31 12 *', '0 0 29 2 1', '0 12 * * *', '30 2 * * *', '0 0 1 1 1', '00 00 01 01 *', '007 * * * *',
    '+5 * * * *', '0x5 * * * *', '5-59/100 * * * *', '0-59/1 * * * *', '*/1 * * * *', '1-5/0 * * * *',
    '*/-1 * * * *', '0 0 * * 7-7', '0 0 * * 7/2', '0 0 * * 0,7', '0 0 * * 1-7/2', '0 0 * * SAT-SUN',
    '0 0 * * SUN-SAT', '* * * * *\0', '0 0 * * THU', '0 0 * * TUES', '0 0 * SEPT *', '0 0 * 1-12 *',
    '0 0 * 12-1 *', '99999999999999999999 * * * *', '1e1 * * * *', '0 0 *,13 * 5', '0 0 13,* * 5',
    '0 0 13 * *,5', '0 0 * * *,5', '0 0 */1 * 5', '0 0 13 * */1', '0 0 *-5 * *', '1_0 * * * *', '*/1_0 * * * *',
    '* *\r* * *', '*\v* * * *', '*\f* * * *', '60 * * * * *', '60 24 * * *', '* * * 13 8', 'a,60 * * * *',
    '1,a * * * *', '5-a * * * *', '5-70 * * * *', '70-5 * * * *', '0-60 * * * *', '*/a * * * *', '*/1.5 * * * *',
    '*/+5 * * * *', '*/ 5 * * * *', '*/9999999999999 * * * *', '*/5,*/7 * * * *', '*,* * * * *',
    '1-3,7-9/2,*/20 * * * *', '* * * janu *', '* * * JANUARY *', '* * * * Mond', '* * * * MONDAY',
    '* * * * mon-fri/2', '* * * * sat,sun', '* * * 1/3 *', '* * 31/2 * *', '* * * * 6/1', '0 0 * * 7-0',
    '0 0 * * 0-0', '@yearly x', '@daily ', ' @daily', '@daily@', '@daily *', '0 0 * * sun-7', '0 0 * * 7-sun',
    '0 0 * * 6-sun', '0 0 * * sunday-saturday', '0 0 * * *\n', '\n* * * * *', '* * * * *\t', '59-59/1 23 * * *',
    '0 0 1 2-2 *', '- * * * *', '1-/2 * * * *', '*-*/2 * * * *', '5-10/ * * * *', '@ daily', '@yearly\t',
    '0 0 1 jan-december/5 *', '0 0 1 Jan,feb,MAR *', '-0-5 * * * *', '0--0 * * * *', '-0 * * * *', '5--0 * * * *',
    '1-+5 * * * *', '+1-+5 * * * *', '* * * * -0', '* * * * +7', '* * * * 07', '0-0_5 * * * *', '* * * +1 *',
    '* * * * 1-+7', '*/+1_0 * * * *', '0 0 * * 1,mon,MONDAY', '0 0 31 2,4 *', '0 0 30,31 2 *', '0 0 29-31 2 *',
    '0 0 31 2 1', '0 0 31 4 *', '0 0 30 2,3 *', '*/0 60 * * *', '60 */0 * * *', '5-1 60 * * *', '60,,1 * * * *',
    '1,,60 * * * *', 'a/0 * * * *', '5-1/0 * * * *', '60-1 * * * *', '5-1,60 * * * *', '* * * * * 60',
    '_0 * * * *', '0_ * * * *', '1__0 * * * *', '+ * * * *', '+-1 * * * *', '1+ * * * *', '+_1 * * * *']) P(e);
t('names', () => ['sun', 'SUNDAY', 'sUnDaY', 'sund', 'sundays', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'tuesday',
    'wednesday', 'thursday', 'friday', 'saturday', 'thur', 'tues', 'weds'].map((x) => {
    try { Bun.cron.parse('* * * * ' + x, 0); return x + ':ok'; } catch { return x + ':E'; }
}));
t('months', () => ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'january',
    'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december', 'sept',
    'janu'].map((x) => {
    try { Bun.cron.parse('* * * ' + x + ' *', 0); return x + ':ok'; } catch { return x + ':E'; }
}));

// --- Bun.cron.parse: arguments ---------------------------------------------------------------------------------
t('no args', () => Bun.cron.parse());
t('expr number', () => Bun.cron.parse(5));
t('expr null', () => Bun.cron.parse(null, 0));
t('expr String', () => Bun.cron.parse(new String('* * * * *'), 0));
t('from Date', () => Bun.cron.parse('* * * * *', new Date(5)));
t('from none', () => typeof Bun.cron.parse('* * * * *').getTime());
t('from null', () => typeof Bun.cron.parse('* * * * *', null).getTime());
t('from undefined', () => typeof Bun.cron.parse('* * * * *', undefined).getTime());
t('from string', () => Bun.cron.parse('* * * * *', '2025-01-01'));
t('from boolean', () => Bun.cron.parse('* * * * *', true));
t('from object', () => Bun.cron.parse('* * * * *', {}));
t('from bigint', () => Bun.cron.parse('* * * * *', 5n));
t('from NaN', () => Bun.cron.parse('* * * * *', NaN));
t('from bad Date', () => Bun.cron.parse('* * * * *', new Date(NaN)));
t('from Infinity', () => Bun.cron.parse('* * * * *', Infinity));
t('from 1e300', () => Bun.cron.parse('* * * * *', 1e300));
t('from 1.5', () => Bun.cron.parse('* * * * *', 1.5));
t('result', () => {
    const r = Bun.cron.parse('* * * * *', 0);
    return [Object.prototype.toString.call(r), r.getTime()];
});
t('options string', () => Bun.cron.parse('0 0 * * *', 0, 'UTC'));
t('options number', () => Bun.cron.parse('0 0 * * *', 0, 5));
t('options null', () => Bun.cron.parse('0 12 * * *', 0, null));
t('options function', () => Bun.cron.parse('0 12 * * *', 0, () => {}));
t('options other keys', () => Bun.cron.parse('0 12 * * *', 0, { timezone: 'Asia/Tokyo', timeZone: 'Asia/Tokyo' }));
t('tz null', () => Bun.cron.parse('0 12 * * *', 0, { tz: null }));
t('tz number', () => Bun.cron.parse('0 12 * * *', 0, { tz: 5 }));
t('tz String', () => Bun.cron.parse('0 12 * * *', 0, { tz: new String('UTC') }));
t('order 1', () => Bun.cron.parse('bad', 0, { tz: 'Nope' }));
t('order 2', () => Bun.cron.parse('bad', 0, 5));
t('order 3', () => Bun.cron.parse('* * * * *', 'x', { tz: 'Nope' }));
t('order 4', () => Bun.cron.parse(5, 'x', 5));
t('order 5', () => Bun.cron.parse('* * * * *', NaN, { tz: 'Nope' }));
t('order 6', () => Bun.cron.parse('* * * * *', 'x', 5));
t('order 7', () => Bun.cron.parse('bad', NaN, {}));

// --- Bun.cron.parse: time zones --------------------------------------------------------------------------------
for (const z of ['UTC', 'utc', 'Etc/UTC', 'GMT', 'Zulu', 'Universal', 'GMT0', 'UCT', 'Asia/Tokyo', 'asia/tokyo',
    'Japan', 'AMERICA/NEW_YORK', 'America/Indiana/Indianapolis', 'america/port-AU-prince', 'Asia/Kolkata',
    'Asia/Calcutta', 'Australia/Lord_Howe', 'Pacific/Apia', 'Etc/GMT-14', 'Etc/GMT+12', 'EST', 'EST5EDT', 'CET',
    'PST8PDT', 'NZ-CHAT', 'Europe/Kyiv', 'Antarctica/Troll', 'Nope/Zone', '', ' UTC', 'UTC ', '+05:00', 'GMT+5',
    'UTC+5', 'UTC0', 'Z', 'local', 'localtime', 'posixrules', 'Factory', 'posix/UTC', 'right/UTC', '../UTC',
    'Etc/../UTC', '/usr/share/zoneinfo/UTC', 'America', 'America//New_York', 'zone.tab', 'tzdata.zi',
    'Etc/Unknown']) {
    t('zone ' + JSON.stringify(z), () => Bun.cron.parse('0 12 * * *', kStart, { tz: z }));
}

// --- Bun.cron.parse: sequences ---------------------------------------------------------------------------------
const local = (ms, o) => {
    // The wall-clock time in America/Los_Angeles, from the offset that the two rules of 2025 give.
    const dst = ms >= Date.UTC(2025, 2, 9, 10) && ms < Date.UTC(2025, 10, 2, 9);
    return o ? new Date(ms - (dst ? 7 : 8) * 3600000).toISOString().slice(5, 16) + (dst ? ' PDT' : ' PST')
        : new Date(ms).toISOString();
};
const N = (label, e, d, n, o, wall) => t(label + ' ' + JSON.stringify(e), () => {
    const out = [];
    let x = d;
    for (let i = 0; i < n; i++) {
        x = Bun.cron.parse(e, x, o);
        if (!x) { out.push(null); break; }
        out.push(local(x.getTime(), wall));
    }
    return out;
});
const utc = { tz: 'UTC' };
const la = { tz: 'America/Los_Angeles' };
N('utc', '*/20 * * * *', Date.UTC(2025, 0, 1, 0, 20), 4, utc);
N('utc', '0 0 29 2 *', Date.UTC(2025, 0, 1), 4, utc);
N('utc', '0 0 29 2 *', Date.UTC(2096, 2, 1), 3, utc);
N('utc', '0 0 31 * *', Date.UTC(2025, 0, 1), 5, utc);
N('utc', '0 0 13 * 5', Date.UTC(2025, 0, 1), 6, utc);
N('utc', '0 0 29 2 1', Date.UTC(2025, 0, 1), 4, utc);
N('utc', '* * * * *', Date.UTC(2025, 0, 1, 0, 0, 59, 999), 2, utc);
N('utc', '* * * * *', Date.UTC(2025, 0, 1, 0, 1), 2, utc);
N('utc', '* * * * *', -1, 2, utc);
N('utc', '* * * * *', -60001, 2, utc);
N('utc', '*/5 * * * *', -86400000 * 3, 2, utc);
N('utc', '* * * * *', 8.64e15, 2, utc);
N('utc', '* * * * *', 8.64e15 - 60000, 2, utc);
N('utc', '* * * * *', -8.64e15, 2, utc);
N('utc', '0 0 1 1 *', 8.64e15 - 86400000 * 400, 3, utc);
N('utc', '0 0 1 1 *', -8.64e15, 2, utc);
N('utc', '0 0 29 2 *', Date.UTC(-5, 0, 1), 3, utc);
N('default zone', '0 0 * * *', Date.UTC(2025, 0, 1), 2);
N('default zone', '0 0 31 * *', Date.UTC(2025, 0, 1), 4);
N('default zone', '30 2 9 3 *', Date.UTC(2025, 0, 1), 3);
N('default zone', '0 12 * * *', Date.UTC(1883, 10, 17), 3);
N('default zone', '0 0 1 1 *', Date.UTC(-1, 11, 1), 3);
N('tokyo', '0 0 * * *', Date.UTC(2025, 0, 1), 3, { tz: 'Asia/Tokyo' });
N('lord howe', '*/30 1-2 * * *', Date.UTC(2025, 3, 5, 14), 6, { tz: 'Australia/Lord_Howe' });
N('lord howe', '*/30 1-2 * * *', Date.UTC(2025, 9, 4, 14), 6, { tz: 'Australia/Lord_Howe' });
N('apia', '0 12 * * *', Date.UTC(2011, 11, 29), 4, { tz: 'Pacific/Apia' });
N('kolkata', '15 */6 * * *', Date.UTC(2025, 0, 1), 5, { tz: 'Asia/Kolkata' });
N('london 2040', '30 1 * * *', Date.UTC(2040, 2, 24), 3, { tz: 'Europe/London' });
N('london 2040', '30 1 * * *', Date.UTC(2040, 9, 27), 3, { tz: 'Europe/London' });
N('sydney 2040', '30 2 * * *', Date.UTC(2040, 8, 29), 4, { tz: 'Australia/Sydney' });
N('sydney 2040', '30 2 * * *', Date.UTC(2040, 2, 30), 4, { tz: 'Australia/Sydney' });
N('la 2100', '30 1,2 * * *', Date.UTC(2100, 2, 13), 5, la);
N('la 2100', '30 1,2 * * *', Date.UTC(2100, 10, 6), 5, la);

// Clocks go forward in America/Los_Angeles at 2025-03-09 10:00Z.
const kGap = Date.UTC(2025, 2, 9, 8, 30);
for (const e of ['0 * * * *', '30 2 * * *', '*/30 2 * * *', '* 2 * * *', '0 2,3 * * *', '0 */2 * * *',
    '0 0-23/2 * * *', '0 */1 * * *', '30 2-3 * * *', '0 2 * * 0', '45 2 * * *', '15 3 * * *', '0 1/1 * * *',
    '0 3 * * *', '59 2 * * *']) N('gap', e, kGap, 6, la, true);
for (const e of ['* * * * *', '* 2 * * *', '* 2,3 * * *', '*/2 2 * * *', '1-59 2 * * *', '5 2 * * *', '* 3 * * *',
    '59 1,2 * * *', '* 1-2 * * *', '58,59 1-3 * * *', '30 2 * * *', '30 * * * *', '0 0-23 * * *',
    '0 1-23 * * *']) N('gap 01:58', e, Date.UTC(2025, 2, 9, 9, 58), 5, la, true);
for (const e of ['* 2 * * *', '30 2 * * *', '30 2,3 * * *', '*/15 2 * * *']) {
    N('gap 03:00', e, Date.UTC(2025, 2, 9, 10, 0), 3, la, true);
    N('gap 03:10', e, Date.UTC(2025, 2, 9, 10, 10), 3, la, true);
    N('gap 01:59:59', e, Date.UTC(2025, 2, 9, 9, 59, 59, 999), 3, la, true);
}
N('gap default zone', '30 2 * * *', kGap, 3, undefined, true);

// Clocks go back in America/Los_Angeles at 2025-11-02 09:00Z.
const kFold = Date.UTC(2025, 10, 2, 7, 30);
for (const e of ['0 * * * *', '0 */1 * * *', '0 0-23 * * *', '0 1,2 * * *', '0 1-2 * * *', '0 1/1 * * *',
    '0 *,1 * * *', '0 */2 * * *', '* 1 * * *', '30 1 * * 0', '*/30 1 * * *', '*/30 0-3 * * *', '0,30 * * * *',
    '15 * 2 11 *', '0 1 * * *', '30 1 * * *', '0 2 * * *']) N('fold', e, kFold, 6, la, true);
for (const e of ['*/2 1 * * *', '*/5 1 * * *', '0-59 1 * * *', '0-58 1 * * *', '1-59 1 * * *', '*/1 1 * * *',
    '58,59,0,1 1 * * *', '59,0 1 * * *', '*/2 1,3 * * *', '* 1,3 * * *', '* 0-22 * * *', '* 1-23 * * *',
    '59,0 1-23 * * *', '59,0 * * * *', '59,0 0-23 * * *', '59,0 */1 * * *', '* * * * *', '59 */1 * * *',
    '30 1 * * *']) N('fold 01:57', e, Date.UTC(2025, 10, 2, 8, 57), 5, la, true);
for (const e of ['*/20 1 * * *', '30 1 * * *', '* 1 * * *', '30 * * * *', '30 1-2 * * *', '*/2 1 * * *']) {
    N('fold second 01:10', e, Date.UTC(2025, 10, 2, 9, 10), 3, la, true);
}
for (const e of ['0 1 * * *', '0 * * * *', '* 1 * * *', '0 1-2 * * *']) {
    N('fold 01:59:30', e, Date.UTC(2025, 10, 2, 8, 59, 30), 3, la, true);
}
N('fold default zone', '0,30 * * * *', kFold, 5, undefined, true);

// --- Bun.cron: jobs in the process -----------------------------------------------------------------------------
const J = (label, ...a) => t(label, () => {
    const j = Bun.cron(...a);
    j.stop();
    return j.cron + '|' + Object.keys(j).join();
});
J('job', '* * * * *', () => {});
J('job async', '* * * * *', async () => {});
J('job class', '* * * * *', class A {});
J('job source kept', '  */5   *\t* * *  ', () => {});
J('job nickname', ' @DAILY ', () => {});
J('job names', '0 0 * jan mon', () => {});
J('job String', new String('* * * * *'), () => {});
J('job bad', 'bad', () => {});
J('job 6 fields', '* * * * * *', () => {});
J('job never', '0 0 30 2 *', () => {});
J('job never tz', '0 0 30 2 *', () => {}, { tz: 'UTC' });
J('job number', 5, () => {});
J('job undefined', undefined, () => {});
J('job tz', '0 0 * * *', () => {}, { tz: 'Asia/Tokyo' });
J('job tz lower', '0 0 * * *', () => {}, { tz: 'asia/tokyo' });
J('job tz bad', '0 0 * * *', () => {}, { tz: 'Nope/Zone' });
J('job tz number', '0 0 * * *', () => {}, { tz: 5 });
J('job tz null', '0 0 * * *', () => {}, { tz: null });
J('job tz empty', '0 0 * * *', () => {}, { tz: '' });
J('job tz offset', '0 0 * * *', () => {}, { tz: '+05:00' });
J('job options null', '0 0 * * *', () => {}, null);
J('job options number', '0 0 * * *', () => {}, 5);
J('job options string', '0 0 * * *', () => {}, 'x');
J('job options function', '0 0 * * *', () => {}, () => {});
J('job options array', '0 0 * * *', () => {}, []);
J('job 4 args', '* * * * *', () => {}, {}, 5);
J('job bad + tz bad', 'bad', () => {}, { tz: 'Nope' });
J('job bad + options bad', 'bad', () => {}, 5);
J('job bad + tz number', 'bad', () => {}, { tz: 5 });
J('job number + tz bad', 5, () => {}, { tz: 'Nope' });
J('job never + tz bad', '0 0 30 2 *', () => {}, { tz: 'Nope' });
{
    const j = Bun.cron('*/5 * * * *', () => { console.log('must not run'); });
    const proto = Object.getPrototypeOf(j);
    console.log(Object.prototype.toString.call(j), String(j), JSON.stringify(j), Object.getOwnPropertyNames(j).length);
    console.log(Object.getOwnPropertyNames(proto).sort().join(), Object.getPrototypeOf(proto) === Object.prototype);
    for (const k of ['cron', 'ref', 'stop', 'unref', Symbol.dispose, Symbol.toStringTag]) {
        const d = Object.getOwnPropertyDescriptor(proto, k);
        console.log(String(k), typeof d.get, typeof d.set, typeof d.value, d.writable, d.enumerable, d.configurable,
            typeof d.value === 'function' ? d.value.name + '/' + d.value.length : '');
    }
    console.log(j.cron, typeof j.schedule, typeof j.next);
    t('job chain', () => [j.unref() === j, j.ref() === j, j.stop() === j, j.stop() === j, j.ref() === j,
        j.unref() === j, j[Symbol.dispose]() === undefined, j.cron]);
    t('job stop this', () => { try { j.stop.call({}); return 'no throw'; } catch (e) { return e.name + ' ' + e.code; } });
    t('job ref this', () => { try { j.ref.call({}); return 'no throw'; } catch (e) { return e.name + ' ' + e.code; } });
}

// --- Bun.cron: the argument checks of the forms that register a job with the system. None of these registers. ---
const R = (label, ...a) => t(label, () => typeof Bun.cron(...a));
R('()');
R('(5)', 5);
R('(5,5)', 5, 5);
R('(5,5,5)', 5, 5, 5);
R('(s)', 'a');
R('(s,s)', 'a', 'b');
R('(s,null)', 'a', null);
R('(s,5,5)', 'a', 5, 5);
R('(s,{},s)', 'a', {}, 't');
R('(s,undefined,s)', 'a', undefined, 't');
R('(s,s,undefined)', 'a', 'b', undefined);
R('(s,s,null)', 'a', 'b', null);
R('(s,s,5)', 'a', '* * * * *', 5);
R('(s,s,fn)', 'a', '* * * * *', () => {});
R('(5,s,s)', 5, '* * * * *', 't');
R('(s,s,bad title)', './x.ts', '* * * * *', 'bad title!');
R('(s,s,empty title)', './x.ts', '* * * * *', '');
R('(s,bad,title)', 'a', 'b', 't');
R('(s,bad,bad title)', 'a', 'b', 't!');
R('(s,5,bad title)', 'a', 5, 't!');
R('(5,5,bad title)', 5, 5, 't!');
R('(s,6 fields,title)', 'a', '* * * * * *', 't');
t('remove()', () => Bun.cron.remove());
t('remove number', () => Bun.cron.remove(5));
t('remove empty', () => Bun.cron.remove(''));
t('remove bad', () => Bun.cron.remove('bad title!'));
t('remove String bad', () => Bun.cron.remove(new String('a!')));

// --- Bun.CSRF: shape -------------------------------------------------------------------------------------------
console.log(typeof Bun.CSRF, Object.keys(Bun.CSRF).join(), Bun.CSRF.generate.name, Bun.CSRF.generate.length,
    Bun.CSRF.verify.name, Bun.CSRF.verify.length);

// --- Bun.CSRF.generate -----------------------------------------------------------------------------------------
const hexOf = (o) => Buffer.from(Bun.CSRF.generate('s', { encoding: 'hex', ...o }), 'hex');
t('token', () => {
    const a = Bun.CSRF.generate('sec');
    const b = Bun.CSRF.generate('sec');
    return [typeof a, a.length, /^[A-Za-z0-9_-]+$/.test(a), a !== b];
});
t('layout', () => {
    const before = Date.now();
    const b = Buffer.from(Bun.CSRF.generate('sec', { encoding: 'hex', expiresIn: 5000 }), 'hex');
    const time = Number(b.readBigUInt64BE(0));
    return [b.length, time >= before && time <= Date.now(), b.readBigUInt64BE(24).toString(),
        crypto.createHmac('sha256', 'sec').update(b.subarray(0, 32)).digest('hex') === b.subarray(32).toString('hex')];
});
t('layout session', () => {
    const b = Buffer.from(Bun.CSRF.generate('sec', { encoding: 'hex', sessionId: 'é☃' }), 'hex');
    return crypto.createHmac('sha256', 'sec').update(b.subarray(0, 32)).update('é☃').digest('hex') ===
        b.subarray(32).toString('hex');
});
for (const encoding of ['base64', 'base64url', 'hex', 'HEX', 'Base64URL', '', 'latin1', 'utf8', 'base64-url', 'ucs2',
    5, null, undefined, { toString() { return 'hex'; } }]) {
    for (const algorithm of ['sha256', 'sha384', 'sha512', 'sha512-256', 'blake2b256', 'blake2b512']) {
        t('generate ' + String(encoding) + ' ' + algorithm, () => {
            const k = Bun.CSRF.generate('s', { encoding, algorithm });
            return k.length + ' ' + Bun.CSRF.verify(k, { secret: 's', encoding, algorithm });
        });
    }
}
t('algorithms', () => ['sha256', 'SHA256', 'sha-256', 'SHA-256', 'SHA-384', 'sha-512', 'sha-512/256', 'SHA512-256',
    'sha512_256', 'sha-512_256', 'BLAKE2B256', 'blake2b-256', 'blake2b512', 'blake2s256', 'md5', 'sha1', 'sha224',
    'sha3-256', 'sha3-512', 'sha512-224', 'ripemd160', '', 'sha512-256 '].map((a) => {
    try { return Bun.CSRF.generate('s', { algorithm: a, encoding: 'hex' }).length; } catch (e) { return e.message; }
}));
t('algorithm number', () => Bun.CSRF.generate('s', { algorithm: 5 }));
t('algorithm null', () => Bun.CSRF.generate('s', { algorithm: null }));
t('algorithm undefined', () => Bun.CSRF.generate('s', { algorithm: undefined, encoding: undefined }).length);
t('algorithm String', () => Bun.CSRF.generate('s', { algorithm: new String('sha512'), encoding: new String('hex') }).length);
t('expiresIn default', () => hexOf().subarray(24, 32).toString('hex'));
t('expiresIn undefined', () => hexOf({ expiresIn: undefined }).subarray(24, 32).toString('hex'));
t('expiresIn 0', () => hexOf({ expiresIn: 0 }).subarray(24, 32).toString('hex'));
t('expiresIn max', () => hexOf({ expiresIn: 2 ** 53 - 1 }).subarray(24, 32).toString('hex'));
for (const v of [-1, 1.5, '5', NaN, Infinity, -Infinity, 2 ** 53, -(2 ** 40), -0.5, null, true, {}, [],
    5n, () => {}, 'a long string that is more than twenty-eight characters', Symbol.iterator]) {
    t('expiresIn ' + String(v), () => Bun.CSRF.generate('s', { expiresIn: v }));
    t('maxAge ' + String(v), () => Bun.CSRF.verify('x', { secret: 's', maxAge: v }));
}
t('secret empty', () => Bun.CSRF.generate(''));
t('secret number', () => Bun.CSRF.generate(5));
t('secret null', () => Bun.CSRF.generate(null));
t('secret object', () => Bun.CSRF.generate({}));
t('secret Buffer', () => Bun.CSRF.generate(Buffer.from('a')));
t('secret undefined', () => Bun.CSRF.generate(undefined).length);
t('secret String', () => Bun.CSRF.generate(new String('s')).length);
t('secret String empty', () => Bun.CSRF.generate(new String('')));
t('options null', () => Bun.CSRF.generate('s', null).length);
t('options number', () => Bun.CSRF.generate('s', 5).length);
t('options string', () => Bun.CSRF.generate('s', 'x').length);
t('sessionId number', () => Bun.CSRF.generate('s', { sessionId: 5 }));
t('sessionId empty', () => Bun.CSRF.generate('s', { sessionId: '' }));
t('sessionId null', () => Bun.CSRF.generate('s', { sessionId: null }).length);
t('sessionId String', () => Bun.CSRF.generate('s', { sessionId: new String('a') }).length);
t('generate order 1', () => Bun.CSRF.generate('', { encoding: 'x' }));
t('generate order 2', () => Bun.CSRF.generate('s', { encoding: 'x', algorithm: 'x', expiresIn: -1 }));
t('generate order 3', () => Bun.CSRF.generate('s', { algorithm: 'x', encoding: 'x' }));
t('generate order 4', () => Bun.CSRF.generate('s', { sessionId: 5, encoding: 'x' }));
t('generate order 5', () => Bun.CSRF.generate('s', { sessionId: 5, expiresIn: -1 }));
t('generate order 6', () => Bun.CSRF.generate('', { expiresIn: -1 }));
t('generate order 7', () => Bun.CSRF.generate('', { sessionId: 5 }));
t('generate order 8', () => Bun.CSRF.generate('s', { sessionId: '', encoding: 'x' }));
t('generate order 9', () => Bun.CSRF.generate('s', { sessionId: '', expiresIn: -1 }));
t('generate order 10', () => Bun.CSRF.generate('', { sessionId: '' }));
t('generate order 11', () => Bun.CSRF.generate(5, { expiresIn: -1 }));
t('generate order 12', () => Bun.CSRF.generate('', 5));
t('expiresIn 2^32', () => hexOf({ expiresIn: 2 ** 32 }).subarray(24, 32).toString('hex'));
t('generate getters', () => {
    const seen = [];
    Bun.CSRF.generate('s', new Proxy({}, { get(_, k) { seen.push(k); return undefined; } }));
    return seen;
});

// --- Bun.CSRF.verify -------------------------------------------------------------------------------------------
const k = Bun.CSRF.generate('s');
const V = (token, o) => Bun.CSRF.verify(token, { secret: 's', ...o });
t('verify', () => [V(k), V(k, { secret: 'x' }), Bun.CSRF.verify(k), Bun.CSRF.verify(k, {}), Bun.CSRF.verify(k, null),
    Bun.CSRF.verify(k, 5), V(k, { secret: null }), V(k, { secret: new String('s') })]);
t('verify default secret', () => {
    const d = Bun.CSRF.generate();
    return [Bun.CSRF.verify(d), Bun.CSRF.verify(d, {}), Bun.CSRF.verify(d, { secret: undefined }), V(d),
        Bun.CSRF.verify(Bun.CSRF.generate(undefined, { encoding: 'hex' }), { encoding: 'hex' })];
});
t('verify session', () => {
    const a = Bun.CSRF.generate('s', { sessionId: 'a' });
    return [V(a), V(a, { sessionId: 'b' }), V(a, { sessionId: 'a' }), V(k, { sessionId: 'a' }),
        V(a, { sessionId: null }), V(a, { sessionId: new String('a') })];
});
t('verify long secret', () => {
    const s = 'k'.repeat(300);
    return ['sha256', 'sha512', 'blake2b256', 'blake2b512', 'sha512-256'].map((a) =>
        Bun.CSRF.verify(Bun.CSRF.generate(s, { algorithm: a }), { secret: s, algorithm: a }));
});
t('verify unicode', () => Bun.CSRF.verify(Bun.CSRF.generate('é☃', { sessionId: 'ü' }), { secret: 'é☃', sessionId: 'ü' }));
t('verify no args', () => Bun.CSRF.verify());
t('verify number', () => Bun.CSRF.verify(5));
t('verify empty', () => Bun.CSRF.verify(''));
t('verify empty + secret', () => V(''));
t('verify String', () => [V(new String(k)), V(new String('abc'))]);
t('verify secret empty', () => V(k, { secret: '' }));
t('verify secret number', () => V(k, { secret: 5 }));
t('verify secret object', () => V(k, { secret: {} }));
t('verify sessionId number', () => V(k, { sessionId: 5 }));
t('verify sessionId empty', () => V(k, { sessionId: '' }));
t('verify algorithm wrong', () => V(k, { algorithm: 'sha512' }));
t('verify algorithm bad', () => V(k, { algorithm: 'md5' }));
t('verify algorithm null', () => V(k, { algorithm: null }));
t('verify algorithm number', () => V(k, { algorithm: 5 }));
t('verify encoding bad', () => V(k, { encoding: 'utf8' }));
t('verify encoding null', () => V(k, { encoding: null }));
t('verify encoding number', () => V(k, { encoding: 5 }));
t('verify maxAge', () => [V(k, { maxAge: 100000 }), V(k, { maxAge: 0 }), V(k, { maxAge: undefined })]);
t('verify order 1', () => Bun.CSRF.verify('', { secret: '' }));
t('verify order 2', () => Bun.CSRF.verify('x', { secret: '', maxAge: -1, encoding: 'x', algorithm: 'x' }));
t('verify order 3', () => Bun.CSRF.verify('x', { maxAge: -1, encoding: 'x', algorithm: 'x' }));
t('verify order 4', () => Bun.CSRF.verify('x', { encoding: 'x', algorithm: 'x' }));
t('verify order 5', () => Bun.CSRF.verify('x', { secret: 's', sessionId: 5, maxAge: -1 }));
t('verify order 6', () => Bun.CSRF.verify('x', { secret: 5, sessionId: 5 }));
t('verify order 7', () => Bun.CSRF.verify('x', { secret: '', encoding: 'x' }));
t('verify order 8', () => Bun.CSRF.verify('x', { secret: '', sessionId: '' }));
t('verify order 9', () => Bun.CSRF.verify('x', { secret: 's', sessionId: '', algorithm: 'x' }));
t('verify order 10', () => Bun.CSRF.verify('x', { secret: 's', sessionId: '', maxAge: -1 }));
t('verify order 11', () => Bun.CSRF.verify('x', { secret: '', sessionId: 5 }));
t('verify order 12', () => Bun.CSRF.verify('', { secret: 5 }));
t('verify order 13', () => Bun.CSRF.verify('', { encoding: 'x' }));
t('verify order 14', () => Bun.CSRF.verify('', { maxAge: -1 }));
t('verify order 15', () => Bun.CSRF.verify('', 5));
t('verify getters', () => {
    const seen = [];
    Bun.CSRF.verify('s', new Proxy({}, { get(_, key) { seen.push(key); return undefined; } }));
    return seen;
});

// Tokens made by hand: fixed nonce, chosen time and lifetime.
const mk = (time, life, algorithm = 'sha256', secret = 's') => {
    const p = Buffer.alloc(32, 7);
    p.writeBigUInt64BE(BigInt(time), 0);
    p.writeBigUInt64BE(BigInt(life), 24);
    return Buffer.concat([p, crypto.createHmac(algorithm, secret).update(p).digest()]);
};
const u = (...a) => mk(...a).toString('base64url');
const now = Date.now();
t('made fresh', () => V(u(now, 0)));
t('made old, no lifetime', () => V(u(1000, 0)));
t('made old, maxAge 0', () => V(u(1000, 0), { maxAge: 0 }));
t('made old, maxAge 1000', () => V(u(1000, 0), { maxAge: 1000 }));
t('made old, long lifetime, maxAge 0', () => V(u(1000, 2 ** 52), { maxAge: 0 }));
t('made time 0, maxAge 0', () => V(u(0, 0), { maxAge: 0 }));
t('made expired', () => V(u(now - 10000, 5000)));
t('made not expired', () => V(u(now - 10000, 50000)));
t('made not expired, maxAge small', () => V(u(now - 10000, 50000), { maxAge: 5000 }));
t('made expired, maxAge big', () => V(u(now - 10000, 5000), { maxAge: 500000 }));
t('made no lifetime, maxAge small', () => V(u(now - 10000, 0), { maxAge: 5000 }));
t('made no lifetime, maxAge big', () => V(u(now - 10000, 0), { maxAge: 50000 }));
t('made future', () => V(u(now + 100000, 5000)));
t('made future, maxAge', () => V(u(now + 100000, 0), { maxAge: 5 }));
t('made time 2^63', () => V(u(2n ** 63n, 0)));
t('made time max', () => V(u(2n ** 64n - 1n, 5)));
t('made lifetime max', () => V(u(now, 2n ** 64n - 1n)));
t('made lifetime max, older', () => V(u(now - 5000, 2n ** 64n - 5n)));
t('made sha384', () => V(u(now, 0, 'sha384'), { algorithm: 'sha384' }));
t('made sha512', () => V(u(now, 0, 'sha512'), { algorithm: 'SHA-512' }));
t('made sha512-256', () => V(u(now, 0, 'sha512-256'), { algorithm: 'sha512-256' }));
t('made sha256 as sha512-256', () => V(u(now, 0), { algorithm: 'sha512-256' }));
// Tokens that Bun 1.4.5 made with HMAC-BLAKE2b-256. They have no lifetime, and the checks set no maximum age, so
// the results do not change with the date.
t('blake2b256 vectors', () => [
    ['key', '000001a233c19618a524e55703533ee350037268b606400f00000000000000000da2af0020cbc1a54c3731737827889e6bcfb366fbbc08eb1966ea1deba5a858'],
    ['k'.repeat(300), '000001a233c196187679eee98a410298cd36659210a37eda0000000000000000d6bb447d1697facb19958fc98f060a887a12a38d0a77beb4367ec571d0c643d4'],
].map(([secret, token]) => [Bun.CSRF.verify(token, { secret, algorithm: 'blake2b256', encoding: 'hex', maxAge: 0 }),
    Bun.CSRF.verify(token, { secret: secret + 'x', algorithm: 'blake2b256', encoding: 'hex', maxAge: 0 })]));

// Token text.
const g = mk(now, 0);
const b64 = g.toString('base64');
const url = g.toString('base64url');
const hex = g.toString('hex');
t('text encodings', () => [V(url), V(url, { encoding: 'base64' }), V(b64), V(b64, { encoding: 'base64' }),
    V(b64, { encoding: 'base64url' }), V(url, { encoding: 'hex' }), V(hex), V(hex, { encoding: 'hex' })]);
t('text base64url', () => [url.slice(0, 10) + ' ' + url.slice(10), url.slice(0, 10) + '\n' + url.slice(10),
    url.slice(0, 10) + '!' + url.slice(10), url + ' ', url + '\n', url + '=', url + '==', url + '===', url + '!',
    ' ' + url, 'é' + url, url.slice(0, 10) + '=' + url.slice(10), url + 'AAAA', url.slice(0, -4), 'AAAA',
    '!!!!'].map((x) => V(x)));
t('text base64', () => [b64.slice(0, 10) + ' ' + b64.slice(10), b64 + ' ', b64 + '=', b64.replace(/=/g, ''),
    b64 + '!'].map((x) => V(x, { encoding: 'base64' })));
t('text hex', () => [hex.toUpperCase(), ' ' + hex, hex + ' ', hex.slice(0, 10) + ' ' + hex.slice(10), hex + 'zz',
    hex + '0', hex + '00', '0x' + hex, hex.slice(0, -2), 'zz'].map((x) => V(x, { encoding: 'hex' })));
t('text length', () => [63, 33, 32, 0].map((n) => V(g.subarray(0, n).toString('base64url') || 'A'))
    .concat(V(Buffer.concat([g, Buffer.from([0])]).toString('base64url'))));
t('tampered', () => {
    const out = [];
    for (const i of [0, 7, 8, 23, 24, 31, 32, 63]) {
        const x = Buffer.from(g);
        x[i] ^= 1;
        out.push(V(x.toString('base64url')));
    }
    return out;
});
