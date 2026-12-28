// The encodings of the paths in a zip archive that are not in Unicode: the labels of TextDecoder other than those of
// UTF-16 and ISO-2022-JP, and the code pages that Windows uses. Most are the system's (iconv, or MultiByteToWideChar on
// Windows).
'use strict';

const { makeError } = require('internal/errors');
const { decodeUtf8, decodeCodePage } = native.text;

// The upper half of the code pages that must work without the system: the default one, and one that iconv does not have.
const kCp437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';
const kCp720 = 'éâàçêëèïîّْô¤ـûùءآأؤ£إئابةتثجحخدذرزسشص«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀ضطظعغفµقكلمنهوىي≡ًٌٍَُِ≈°∙·√ⁿ²■\u00a0';

// [the number on Windows, the name for iconv, the labels].
const kPages = [
    [437, 'CP437', 'cp437 ibm437'],
    [720, 'CP720', 'cp720 ibm720'],
    [737, 'CP737', 'cp737 ibm737'],
    [775, 'CP775', 'cp775 ibm775'],
    [850, 'CP850', 'cp850 ibm850'],
    [852, 'CP852', 'cp852 ibm852'],
    [855, 'CP855', 'cp855 ibm855'],
    [857, 'CP857', 'cp857 ibm857'],
    [862, 'CP862', 'cp862 ibm862'],
    [866, 'CP866', '866 cp866 csibm866 ibm866'],
    [874, 'CP874', 'dos-874 iso-8859-11 iso8859-11 iso885911 tis-620 windows-874 cp874'],
    [932, 'CP932', 'csshiftjis ms932 ms_kanji shift-jis shift_jis sjis windows-31j x-sjis cp932'],
    [936, 'GBK', 'chinese csgb2312 csiso58gb231280 gb2312 gb_2312 gb_2312-80 gbk iso-ir-58 x-gbk cp936'],
    [949, 'CP949', 'cseuckr csksc56011987 euc-kr iso-ir-149 korean ks_c_5601-1987 ks_c_5601-1989 ksc5601 ksc_5601 windows-949 cp949'],
    [950, 'CP950', 'big5 big5-hkscs cn-big5 csbig5 x-x-big5 cp950'],
    [1250, 'CP1250', 'cp1250 windows-1250 x-cp1250'],
    [1251, 'CP1251', 'cp1251 windows-1251 x-cp1251'],
    [1253, 'CP1253', 'cp1253 windows-1253 x-cp1253'],
    [1254, 'CP1254', 'cp1254 csisolatin5 iso-8859-9 iso-ir-148 iso8859-9 iso88599 iso_8859-9 iso_8859-9:1989 l5 latin5 windows-1254 x-cp1254'],
    [1255, 'CP1255', 'cp1255 windows-1255 x-cp1255'],
    [1256, 'CP1256', 'cp1256 windows-1256 x-cp1256'],
    [1257, 'CP1257', 'cp1257 windows-1257 x-cp1257'],
    [1258, 'CP1258', 'cp1258 windows-1258 x-cp1258'],
    [10000, 'MACINTOSH', 'csmacintosh mac macintosh x-mac-roman'],
    [10007, 'MAC-CYRILLIC', 'x-mac-cyrillic x-mac-ukrainian'],
    [20866, 'KOI8-R', 'cskoi8r koi koi8 koi8-r koi8_r'],
    [20932, 'EUC-JP', 'cseucpkdfmtjapanese euc-jp x-euc-jp'],
    [21866, 'KOI8-U', 'koi8-ru koi8-u'],
    [28592, 'ISO-8859-2', 'csisolatin2 iso-8859-2 iso-ir-101 iso8859-2 iso88592 iso_8859-2 iso_8859-2:1987 l2 latin2'],
    [28593, 'ISO-8859-3', 'csisolatin3 iso-8859-3 iso-ir-109 iso8859-3 iso88593 iso_8859-3 iso_8859-3:1988 l3 latin3'],
    [28594, 'ISO-8859-4', 'csisolatin4 iso-8859-4 iso-ir-110 iso8859-4 iso88594 iso_8859-4 iso_8859-4:1988 l4 latin4'],
    [28595, 'ISO-8859-5', 'csisolatincyrillic cyrillic iso-8859-5 iso-ir-144 iso8859-5 iso88595 iso_8859-5 iso_8859-5:1988'],
    [28596, 'ISO-8859-6', 'arabic asmo-708 csiso88596e csiso88596i csisolatinarabic ecma-114 iso-8859-6 iso-8859-6-e iso-8859-6-i iso-ir-127 iso8859-6 iso88596 iso_8859-6 iso_8859-6:1987'],
    [28597, 'ISO-8859-7', 'csisolatingreek ecma-118 elot_928 greek greek8 iso-8859-7 iso-ir-126 iso8859-7 iso88597 iso_8859-7 iso_8859-7:1987 sun_eu_greek'],
    [28598, 'ISO-8859-8', 'csiso88598e csisolatinhebrew hebrew iso-8859-8 iso-8859-8-e iso-ir-138 iso8859-8 iso88598 iso_8859-8 iso_8859-8:1988 visual'],
    [28600, 'ISO-8859-10', 'csisolatin6 iso-8859-10 iso-ir-157 iso8859-10 iso885910 l6 latin6'],
    [28603, 'ISO-8859-13', 'iso-8859-13 iso8859-13 iso885913'],
    [28604, 'ISO-8859-14', 'iso-8859-14 iso8859-14 iso885914'],
    [28605, 'ISO-8859-15', 'csisolatin9 iso-8859-15 iso8859-15 iso885915 iso_8859-15 l9'],
    [28606, 'ISO-8859-16', 'iso-8859-16'],
    [38598, 'ISO-8859-8', 'csiso88598i iso-8859-8-i logical'],
    [54936, 'GB18030', 'gb18030'],
];

let pages = null;

function decodeTable(table, bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += bytes[i] < 128 ? String.fromCharCode(bytes[i]) : table[bytes[i] - 128];
    return out;
}

function isUnicode(bytes) { return decodeUtf8(bytes, 0, bytes.length, true, false) !== null; }

/// The function that makes text of bytes in the encoding, or null when the bytes are not valid in it.
function decoderOf(label) {
    const name = label.trim().toLowerCase();
    if (pages === null) {
        pages = new Map();
        for (const page of kPages) for (const l of page[2].split(' ')) pages.set(l, page);
    }
    const page = pages.get(name);
    if (page !== undefined) {
        if (page[0] === 437) return (bytes) => decodeTable(kCp437, bytes);
        if (page[0] === 720) return (bytes) => decodeTable(kCp720, bytes);
        return (bytes) => decodeCodePage(page[0], page[1], bytes);
    }
    if (name === 'x-user-defined') return (bytes) => bytes.latin1Slice().replace(/[\x80-\xff]/g, (c) => String.fromCharCode(0xf700 + c.charCodeAt(0)));
    // UTF-8 and windows-1252. An unknown label throws.
    let encoding;
    try { encoding = new TextDecoder(label).encoding; } catch {}
    if (encoding === undefined || encoding.startsWith('utf-16') || encoding === 'iso-2022-jp') throw makeError(RangeError, 'ERR_ENCODING_NOT_SUPPORTED', `The "${label}" encoding is not supported`);
    if (encoding === 'utf-8') return (bytes) => decodeUtf8(bytes, 0, bytes.length, true, false);
    return (bytes) => new TextDecoder(encoding).decode(bytes);
}

module.exports = { decoderOf, isUnicode, cp437: (bytes) => decodeTable(kCp437, bytes) };
