// Intl on the system's ICU: values that ICU 68 to 78 give the same way, as Bun gives them.
const d = Date.UTC(2024, 0, 15, 13, 5, 9, 123);
const show = (label, f) => {
    let v;
    try { v = f(); } catch (e) { v = e.constructor.name + ': ' + e.message; }
    console.log(label, typeof v === 'string' ? v : JSON.stringify(v));
};
show('nf', () => new Intl.NumberFormat('en-US').format(1234567.891));
show('nf de', () => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(1234.5));
show('nf parts', () => new Intl.NumberFormat('en-US', { style: 'percent' }).formatToParts(0.256));
show('nf compact', () => new Intl.NumberFormat('en-US', { notation: 'compact' }).format(12345));
show('nf bigint', () => new Intl.NumberFormat('en-US').format(12345678901234567890n));
show('nf string', () => new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 }).format('0.1234567890123456789'));
show('nf range', () => new Intl.NumberFormat('en-US', { style: 'percent' }).formatRange(3, 3));
show('nf options', () => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'JPY' }).resolvedOptions());
show('dtf', () => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC' }).format(d));
show('dtf time', () => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', timeStyle: 'medium' }).format(d));
show('dtf parts', () => new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).formatToParts(d));
show('dtf h23', () => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', hour: 'numeric', hour12: false }).resolvedOptions().hourCycle);
show('dtf range', () => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'medium' }).formatRange(d, d + 40 * 86400000));
show('dtf zone', () => new Intl.DateTimeFormat('en-US', { timeZone: 'europe/berlin' }).resolvedOptions().timeZone);
show('dtf bad zone', () => new Intl.DateTimeFormat('en-US', { timeZone: 'Mars/Base' }));
show('pr', () => ['one', 1, 2, 5].map(n => new Intl.PluralRules('en-US', { type: 'ordinal' }).select(n)));
show('pr ru', () => [1, 2, 5, 1.5].map(n => new Intl.PluralRules('ru').select(n)));
show('coll', () => ['b', 'a', 'B', 'ä', '10', '9'].sort(new Intl.Collator('de', { numeric: true }).compare));
show('rtf', () => new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(-1, 'day'));
show('lf', () => new Intl.ListFormat('en', { type: 'disjunction' }).format(['a', 'b', 'c']));
show('seg', () => [...new Intl.Segmenter('en', { granularity: 'word' }).segment('Hello, world!')].filter(s => s.isWordLike).map(s => s.segment));
show('dn', () => new Intl.DisplayNames('en', { type: 'region' }).of('DE'));
show('loc', () => new Intl.Locale('en-latn-us-u-ca-gregory').maximize().toString());
show('df', () => new Intl.DurationFormat('en', { style: 'digital' }).format({ hours: 1, minutes: 2, seconds: 3 }));
show('canonical', () => Intl.getCanonicalLocales(['EN-us', 'zh-hant-tw']));
show('bad tag', () => Intl.getCanonicalLocales('en-'));
show('no new', () => Intl.PluralRules());
show('toLocale', () => [(1234.5).toLocaleString('de-DE'), 5n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })]);
show('array toLocale', () => [1234.5, 2].toLocaleString('de-DE'));
show('date toLocale', () => new Date(d).toLocaleDateString('en-US', { timeZone: 'UTC', dateStyle: 'long' }));
show('localeCompare', () => 'a'.localeCompare('B', 'en', { sensitivity: 'base' }));
show('upper', () => 'i'.toLocaleUpperCase('tr'));
