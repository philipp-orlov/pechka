// Formatters are kept for the same locale and options, and the plain formats of numbers and dates are written without ICU
// from the second use on: the text must be the one that ICU gives (`formatToParts` always asks it).
const numbers = [0, -0, 1, -1, 0.5, 1.005, 2.5, -2.5, 0.045, 999.995, 1234.5, -1234567.891, 1e6, 123456789012, 1e14 + 0.3, 1e15, 1e21, 5e-324, NaN, Infinity, -Infinity];
const numberOptions = [
    undefined, {}, { style: 'percent' }, { style: 'currency', currency: 'EUR' }, { style: 'currency', currency: 'JPY' }, { minimumFractionDigits: 2 },
    { maximumFractionDigits: 0 }, { minimumFractionDigits: 1, maximumFractionDigits: 6 }, { useGrouping: false }, { signDisplay: 'always' },
    { style: 'currency', currency: 'USD', currencyDisplay: 'name' }, { style: 'currency', currency: 'USD', currencySign: 'accounting' }, { minimumIntegerDigits: 3 },
    { roundingMode: 'floor' }, { notation: 'compact' }, { maximumSignificantDigits: 3 },
];
const locales = ['en-US', 'de-DE', 'fr-FR', 'en-IN', 'ar-EG', 'es-ES', 'pl', 'hi-IN', 'ja-JP', 'fa', 'de-CH', 'sv'];
let checked = 0, wrong = 0;
const same = (text, parts, what) => {
    checked++;
    if (text !== parts.map(p => p.value).join('') && wrong++ < 5) console.log('differs', what, text);
};
for (const locale of locales) for (const options of numberOptions) {
    const f = new Intl.NumberFormat(locale, options);
    for (let k = 0; k < 2; k++) for (const x of numbers) {
        same(f.format(x), f.formatToParts(x), locale + JSON.stringify(options) + x);
        same(x.toLocaleString(locale, options), f.formatToParts(x), 'toLocaleString ' + locale + JSON.stringify(options) + x);
    }
}
const times = [0, 1.7e12, -1, 1720000000123, 1710054000000, 1710057600000, 1730595600000, 1730599200000, 951782400000, -2208988800000, -6e13, 2.6e14, 8.64e15];
const dateOptions = [
    undefined, { dateStyle: 'medium' }, { dateStyle: 'full', timeStyle: 'long' }, { timeStyle: 'short' }, { hour: 'numeric', minute: '2-digit' },
    { hour: 'numeric', hour12: false }, { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23' },
    { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }, { year: '2-digit', month: '2-digit', day: '2-digit' }, { month: 'short', day: 'numeric' },
    { timeZoneName: 'short' }, { era: 'short', year: 'numeric' }, { calendar: 'buddhist' }, { month: 'long' }, { weekday: 'short', hour: 'numeric', dayPeriod: 'short' },
];
for (const locale of locales) for (const options of dateOptions) for (const timeZone of ['UTC', 'America/New_York', 'Asia/Kolkata', 'Australia/Lord_Howe']) {
    const f = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    for (let k = 0; k < 2; k++) for (const t of times) same(f.format(t), f.formatToParts(t), locale + JSON.stringify(options) + timeZone + t);
}
console.log('checked', checked, 'wrong', wrong);

// Two objects of the same options have functions of their own, and one object always gives the same one.
for (const make of [() => new Intl.NumberFormat('en-US'), () => new Intl.DateTimeFormat('en-US'), () => new Intl.Collator('en-US')]) {
    const a = make(), b = make(), of = o => o.compare || o.format;
    console.log(a === b, of(a) === of(a), of(a) === of(b), Object.is(a.resolvedOptions(), a.resolvedOptions()));
}
// The options are read each time, and an error is an error each time.
let reads = 0;
const counting = { get maximumFractionDigits() { return reads++; } };
console.log((1.23456).toLocaleString('en-US', counting), (1.23456).toLocaleString('en-US', counting), (1.23456).toLocaleString('en-US', counting), reads);
for (let i = 0; i < 2; i++) {
    for (const f of [() => (1).toLocaleString('en-US', { style: 'currency' }), () => new Date(0).toLocaleDateString('en-US', { timeStyle: 'short' }), () => 'a'.localeCompare('b', 'x-')]) {
        try { console.log(f()); } catch (e) { console.log(e.name); }
    }
}
// The default zone is the one TZ names now.
const d = new Date(1720000000000);
for (const zone of ['UTC', 'America/New_York', 'Asia/Kolkata', 'UTC']) {
    process.env.TZ = zone;
    console.log(d.toLocaleString('en-US'), '|', d.toLocaleTimeString(), '|', d.toString(), '|', new Intl.DateTimeFormat().resolvedOptions().timeZone);
}
process.env.TZ = 'America/New_York';
for (const t of [1710053999999, 1710054000000, 1730613599999, 1730613600000]) console.log(new Date(t).toString(), new Date(t).toLocaleTimeString('en-US'));
console.log(['ä', 'z', 'a'].sort((a, b) => a.localeCompare(b, 'de')).join(), ['ä', 'z', 'a'].sort((a, b) => a.localeCompare(b, 'sv')).join(), 'a'.localeCompare('A', undefined, { sensitivity: 'base' }), 'a10'.localeCompare('a9', 'en', { numeric: true }));
