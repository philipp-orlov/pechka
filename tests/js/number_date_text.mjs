// The texts of numbers (the shortest digits that read back), and local times around a change of the clock.
const edge = [0.1, 0.1 + 0.2, 1 / 3, 5e-324, 2.2250738585072014e-308, 1.7976931348623157e308, 9007199254740993, 1e21, 1e-7, 123456789012345680000, 4.35, 0.000001, 2 ** 70, -1.5e-10, 9.5e-5, 1.1 * 3];
console.log(edge.map(String).join(' '));
console.log(edge.slice(0, 11).map((x) => [x.toPrecision(5), x.toExponential(3), Math.abs(x) < 1e21 ? x.toFixed(2) : '-'].join('|')).join(' '));
console.log([255, -255, 0.5, 1e21, 123.456, 2 ** 53, -0].map((x) => [2, 16, 36].map((r) => x.toString(r)).join('|')).join(' '));
let s = 1, bad = 0; const view = new DataView(new ArrayBuffer(8));
const next = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0);
let hash = 0; for (let i = 0; i < 60000; i++) { view.setUint32(0, next()); view.setUint32(4, next()); const x = i & 1 ? view.getFloat64(0) : next() / 1000; const t = String(x); if (Number(t) !== x && x === x) bad++; for (let k = 0; k < t.length; k++) hash = (Math.imul(hash, 31) + t.charCodeAt(k)) | 0; }
console.log(bad, hash);
const times = (zone, list) => { process.env.TZ = zone; console.log(zone, list.map(([m, d, h, min]) => { const t = new Date(2013, m, d, h, min); return `${t.toISOString().slice(5, 16)}=${t.getDate()}/${t.getHours()}:${t.getMinutes()}(${t.getTimezoneOffset()})`; }).join(' ')); };
times('America/New_York', [[2, 10, 1, 59], [2, 10, 2, 0], [2, 10, 2, 38], [2, 10, 3, 0], [10, 3, 0, 59], [10, 3, 1, 30], [10, 3, 2, 0], [6, 4, 12, 0]]);
times('Europe/Berlin', [[2, 31, 1, 59], [2, 31, 2, 30], [2, 31, 3, 0], [9, 27, 2, 30], [9, 27, 3, 0]]);
times('Australia/Lord_Howe', [[9, 6, 2, 10], [9, 6, 2, 40], [3, 7, 1, 45]]);
times('Asia/Kolkata', [[2, 10, 2, 38]]);
times('UTC', [[2, 10, 2, 38]]);
