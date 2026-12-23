// A search that looks at the first letters of each alternative at once finds what a try at every place finds (a sticky
// pattern is tried at one place, with no search).
let seed = 7;
const next = (n) => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0, (seed >>> 8) % n);
const text = (letters, length) => Array.from({ length }, () => letters[next(letters.length)]).join('');
function slow(re, s) {
  const y = new RegExp(re.source, re.flags.replace('g', '') + 'y'), out = [];
  for (let at = 0; at <= s.length;) {
    y.lastIndex = at;
    const m = y.exec(s);
    if (m) out.push(m.index + ':' + m[0]);
    at = m && m[0] ? m.index + m[0].length : at + 1;
  }
  return out.join();
}
const patterns = [/agggtaaa|tttaccct/gi, /[cgt]gggtaaa|tttaccc[acg]/gi, /ga|tc/g, /a?gt|c{2}t|t+ag/g, /(?:ac|gt)(?:ta|cc)[ag]/g,
  /(a|c)(g|t)(a|t)?c/g, /\baa|\Bcg/g, /ag|ct|ta|gc|aat|cct|gga|tta|acg|tgt|cag/g, /(?=ac)a.g|t[^c]c/g, /aa\n|\ncc/g, /k\u0100|s\xff/gi,
  /[^ -~]a|\u017fk/gi, /[\xfe\xff]a|\u0101b/g];
const alphabets = ['acgt', 'acgtACGT\n', 'aAkK\u212asS\u017f\u0100\u0101\xfe\xffb ', 'ac'];
let same = 0, found = 0;
for (const re of patterns)
  for (const letters of alphabets)
    for (const length of [0, 1, 2, 5, 15, 16, 17, 31, 32, 33, 47, 200, 200, 1000]) {
      const s = text(letters, length), fast = [...s.matchAll(re)].map((m) => m.index + ':' + m[0]).join(), want = slow(re, s);
      if (fast === want) same++;
      else console.log('differs', re, JSON.stringify(s));
      found += want ? want.split(':').length : 0;
    }
console.log(same, found > 1000);
// At every place of a block, and at the very end.
for (let at = 0; at < 40; at++) {
  const s = 'c'.repeat(at) + 'tttaccct' + 'c'.repeat(40 - at);
  if (s.search(/agggtaaa|tttaccct/) !== at || s.slice(0, at + 8).search(/agggtaaa|tttaccct/) !== at || s.slice(0, at + 7).search(/agggtaaa|tttaccct/) !== -1) console.log('wrong at', at);
}
