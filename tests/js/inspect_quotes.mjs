// How util.inspect quotes text: the quote that the text has not, and an escape for control characters and lone surrogates.
import util from 'node:util';
for (const s of ['a', "it's", '\x0b\x00\x7f\x85\x9f\xa0', '\ud800x', 'x\udc00', '\ud83d\ude00\ud800', 'a"\'b', 'a"\'`b', '\\ \n\t\r\b\f\x1b', '`', ''])
    console.log(util.inspect(s), util.inspect({ [s]: s }), util.format('%j %o', s, s));
