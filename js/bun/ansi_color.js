// Bun.sliceAnsi, Bun.wrapAnsi and Bun.color as Bun 1.4.5 makes them. The width and grapheme tables come from Bun
// itself, so the results do not depend on the Unicode version of the engine.
'use strict';

// Column widths of single code points, read from Bun 1.4.5 (Bun.stringWidth of each code point).
// Format: base-36 "gap" or "gap.length" for each range, gap counted from the end of the range before.
const kZeroSrc = '0.v,2n.w,d,gi.33,7n.6,7b.18,1,1.1,1.1,1,1k.5,a.a,1,1a.k,g,2t.7,1.5,2.1,1.3,x,1,u.q,2j.a,1m.8,9,o.3,1.8,1.2,1.4,17.2,1n.8,16.1k,1j.2,1.f,3.6,a.1,s.2,1j.2,1.f,3.6,a.1,q,1.2,1j.2,1.f,3.6,a.1,c.1,3,a.2,1j.2,1.f,3.6,a.1,m.8,1j.2,1.f,3.6,a.1,s.2,1j.2,1.f,3.6,a.1,s.2,1,1h.2,1.f,3.6,a.1,s.2,1j.2,1.f,3.6,a.1,s.2,1j.2,1.f,k.1,t,20,7.2,1,2i,2.6,c.7,2q,2.8,b.6,21.1,r,1,1,1j.d,1.4,1.1,5.a,1.z,9,2u.3,1.5,1.1,2.1,p.1,4.2,g.3,d,2.1,6,f,5e.4f,9p.2,qa.2,t.1,u.1,u.1,1s.1,1.6,8,2.a,9,19.4,39.1,y,3a.2,4.1,9,6.2,63.1,2,1m,1.6,1,1,2.7,6.9,2,1c.2b,1c,1.4,1,5,14.8,c.1,w.3,2.1,1.2,1k,1.1,3,1.2,1m.7,2.1,48.2,1.c,1.6,4,6,3.1,5i.1r,ej.4,q.4,1d.f,2o.i,1.r,2cv.2,3x,2o.v,fe.3,2z.1,n9w.3,1.9,w.1,28.1,7k,3,4,p.1,5,47.1,q.h,d,12.7,p.a,1a.2,1c,2.3,2.1,13,1v.5,2.1,2.1,c,8,1b,1f,1.2,2.1,5.1,1,16.1,8,6m,2,4,8n6.1n3,5cu,kh.f,g.f,5r,l9,6a,45.4,1ae.2,1.1,5.3,14.2,4,4l.1,fx.3,1t.4,8t.1,25.5,1y.a,1d.3,3f,1i.e,15,2.1,a.2,1d.3,2.1,7,1p.2,10.4,1.7,1q,c.1,1g.8,a.3,2,2n.2,2,1.1,6,2,4d,3.7,l.1,1l.1,3,11.6,3.4,1y.5,d,1,1,e.1,2d.7,2.2,1,n,2c.5,1,4.1,1.1,6m.3,6.1,1.1,r.1,2d.7,2,1.1,2y,1,2.5,1,2t,1,2.3,1.4,77.8,1.1,74.1,1,4,40.3,2.1,4,w.9,14.5,2.3,8,9.5,2.2,1a.c,1.1,5i,1.2,1,5l.6,1.5,1,2a.l,2.6,1.1,1.1,3e.5,3,1.1,1.6,1,20.1,3,1,9n.1,b.1,1g.4,5,1,n,44l,6.e,8ug.b,3.2,1xc.4,1n.6,t4,1r.3,29,f5k.1,1.3,3mk.19,2.m,f4.2,9.f,2.6,u.3,44.2,1iz.1i,4.1d,8,e,m.4,1.e,11s.6,1.g,2.6,1.1,1.4,2s,4g.6,af,1p.3,e4.3,72.1,6r,2,7.1,5,d6.6,31.6,gzat.3j,3k.6n';
const kWideSrc = '3cw.2n,32b,fq.1,d.1,5a.3,3,2,eh.1,l.1,q.7,g.b,17,a.5,3,d,8.1,h.1,5.1,8,5,l,7.1,1,4,2,7,4.1,s,z,1,4.2,1,1p.2,o,e,nv.1,1f,4,mi.p,1.2g,c.5x,q.1l,4.g,2.2d,4.2s,5.16,1.2l,1.2d,9.1b,1.13,8.mkc,3.1i,wp.s,hv.8mb,6l8.e7,ls.9,m.y,1.i,1.3,45.2n,3j.6,m49.3,c.6,9.5p1,15.v,2p.36,6pp.3,1.6,1.1,1.82,f,t.2,2,e.3,8.az,6bo.2e,9.m,5n1,5m,5a,2.9,2t.2,d.17,4.8,7.1,e.5,4a.w,c.8,1.1x,1.l,c.16,4.4,c.g,3,3.1y,1,1.56,2.1q,d.3,1.n,i,q.1,d,2e.2c,1c.1x,6,3.2,2.3,3.3,b.1,7.8,6b.b,4,7v.1a,1.9,1.54,34.c,3.a,3.1k,1,4.f,2.b,4.9,zr.1ekd,2.1ekd';
const kAmbiguousSrc = '4h,2,2.1,1,3,1.4,1.4,1.3,6,9,6.1,5.3,4,1.2,1.1,2,1.1,3.3,1,1,2,f,1,7,a.1,3,5.2,4,6.3,1,3.3,1,4.1,i.1,3,2q,1,1,1,1,1,1,1,38,f,2q,2,1.2,1,2,7.3,1,1,4x.g,1.6,7.g,1.6,1j,e.1r,1,5ha,2.3,1.1,2.1,2.2,1.3,8,1.1,1,5,2,1h,a,1.3,13,2e,1,3,9,2,a.1,3,4,13.1,6.3,1.b,4.9,f,6.9,u.1,o,1,i,o,1.1,3.1,2,3,1,3,4,2.3,2,1,1.5,1,5.3,4.1,a,3,5,d.1,2.3,2.1,2.1,i.1,2.1,d,3,b,p,2a,99.3t,1.2o,4.z,c.f,2.3,a.1,1.6,8.1,2.1,4.1,2.1,4.2,2,2.3,g.3,9,l.1,2,4.1,c,1,x,1,t.1,1.2,1.3,1.1,1,1a.1,v,6.7,1.4,1.c,1,4.1,1.6,2,1.3,1.1,1.1,1p,1k.9,ra.3,1da.7,yb4.4xr,1dp,1blu.a,5.t,2.1l,6.t,1.1,a.h,ic7n.1ekd,2.1ekd';
// Emoji_Modifier_Base; the engine's RegExp does not know this property.
const kModBaseSrc = '7j1,63,g.3,2iyf,1o.2,2,2.2,39.1,2.a,l.i,3,4.2,1.2,7,1,o,5l.1,4,l,4.1,4u.2,3.4,2b,g.2,9,b,fz,2,8.7,6,9.9,2.2,1k,1p.1,1.1,1,h.2,1.c,6d.2,16.8';
let kZero, kWide, kAmbiguous, kModBase;

function decodeRanges(src) {
    const parts = src.split(',');
    const out = new Uint32Array(parts.length * 2);
    let prev = -1;
    for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        const dot = p.indexOf('.');
        const start = prev + 1 + parseInt(dot < 0 ? p : p.slice(0, dot), 36);
        prev = dot < 0 ? start : start + parseInt(p.slice(dot + 1), 36);
        out[2 * i] = start;
        out[2 * i + 1] = prev;
    }
    return out;
}

function inRanges(t, cp) {
    let lo = 0, hi = (t.length >> 1) - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (cp < t[2 * mid]) hi = mid - 1;
        else if (cp > t[2 * mid + 1]) lo = mid + 1;
        else return true;
    }
    return false;
}

function cpWidth(cp, wide) {
    if (cp < 0x7f) return cp >= 0x20 ? 1 : 0;
    // The keycap mark is two columns wide only as a cluster; Bun.stringWidth reports that for the mark alone too.
    if (cp === 0x20e3) return 0;
    if (kZero === undefined) {
        // The tables decode on the first non-ASCII text, so ASCII-only programs do not pay for them.
        kZero = decodeRanges(kZeroSrc);
        kWide = decodeRanges(kWideSrc);
        kAmbiguous = decodeRanges(kAmbiguousSrc);
        kModBase = decodeRanges(kModBaseSrc);
    }
    if (inRanges(kZero, cp)) return 0;
    if (inRanges(kWide, cp)) return 2;
    return wide && inRanges(kAmbiguous, cp) ? 2 : 1;
}

// Grapheme cluster classes (UAX #29, as far as Bun's own break table goes).
const G_OTHER = 0, G_CR = 1, G_LF = 2, G_CONTROL = 3, G_EXTEND = 4, G_ZWJ = 5, G_RI = 6, G_PREPEND = 7,
    G_SPACING = 8, G_L = 9, G_V = 10, G_T = 11, G_LV = 12, G_LVT = 13, G_PICT = 14, G_MODIFIER = 15,
    G_CONSONANT = 16, G_LINKER = 17;
// Bun's own break classes, read from Bun 1.4.5 with slices; RegExp properties follow another Unicode version.
const kTables = {
    extend: 'lc.33,7n.6,7b.18,1,1.1,1.1,1,20.a,1c.k,g,2t.6,2.5,2.1,1.3,z,u.q,2j.a,1m.8,9,o.3,1.8,1.2,1.4,17.2,1n.8,16.n,1.v,1j,1,4.7,4,3.6,a.1,t,1m,1,2.3,8,9,a.1,q,2.1,1l,4.1,4.1,2.2,3,u.1,3,b.1,1l,4.4,1.1,4,k.1,m.5,1,1m,1.1,1.3,8,7.2,a.1,u,1n,1,c,9,14,3,1j,1.2,5.2,1.3,7.1,b.1,t,1m,2.1,1,3.2,1.3,7.1,b.1,s.1,1l.1,1,2.3,8,9,a.1,t,20,4,2.2,1,8,29,2.6,c.7,2q,2.8,b.6,21.1,r,1,1,1j.d,1.4,1.1,5.a,1.z,9,2u.3,1.5,1.1,2.1,p.1,4.2,g.3,d,2.1,6,f,jj.2,qa.3,s.2,t.1,u.1,1s.1,1.6,8,2.a,9,19.2,1,39.1,y,3a.2,4.1,9,6.2,63.1,2,1m,1.6,1,1,2.7,6.9,2,1c.u,1d.3,1c.9,4.2,12.8,c.1,w.3,2.5,1k,1.1,3,1.4,1k.7,2.1,48.2,1.c,1.6,4,6,3.1,5i.1r,ek,5f.w,2da.2,3x,2o.v,fe.5,2x.1,n9w.3,1.9,w.1,28.1,7k,3,4,p.1,5,47.1,q.h,d,12.7,p.a,1,18.2,1c,2.3,2.1,2,10,1v.5,2.1,2.1,c,8,1b,1f,1.2,2.1,5.1,1,16.1,8,6m,2,4,fn4,kh.f,g.f,a6.1,gt,6a,45.4,1ae.2,1.1,5.3,14.2,4,4l.1,fx.3,1t.4,8t.1,27.3,1y.a,1d.3,3f,1i.e,15,2.1,a.2,1d.3,2.1,7,1p.2,10.4,1.7,1q,c.1,1g.8,1,8.3,2,2n.2,2.3,6,2,4d,3.7,l.1,1l.1,1,1,c,9,e.6,3.4,1v,2.5,1,2,1.2,4.2,1,e.1,2d.7,2.2,1,n,29,2.5,1,2,1.1,1.1,6j,2.3,6.1,1.1,r.1,2d.7,2,1.1,2y,1,2.7,2t,1,2.3,1.4,77.8,1.1,6t,a.3,4,40.3,2.1,4,w.9,14.5,2.3,8,9.5,2.2,1a.c,1.1,ba.6,1.5,1,2a.l,2.6,1.1,1.1,3e.5,3,1.1,1.6,1,20.1,3,1,9n.1,b.1,1g.4,5.2,n,44l,6.e,8ug.b,3.2,1xc.4,1n.6,t4,1r.3,29,b.1,f57.1,3mp.19,2.m,f2.4,3.5,8.7,2.6,u.3,44.2,1iz.1i,4.1d,8,e,m.4,1.e,11s.6,1.g,2.6,1.1,1.4,2s,4g.6,af,1p.3,e4.3,72.1,kg.6,31.6,gzbp.2n,3k.6n',
    spacing: '1s3,1j,2.2,8.3,1.1,1e.1,1n.1,6.1,2.1,1i,1m.2,1u,1m.2,8,1.1,1h.1,1o,6.1,2.1,36,1.1,3.2,1.2,1g.2,1p.3,1p.1,1m,2,1.1,1a,e.1,1n.1,5.2,1.2,1h.1,24.1,6.6,j.1,1r,3j,3u.1,1r,4x,9.1,p.1,18,1f5,7.7,1.1,9m.3,2.2,4.1,1.5,68.1,1m,1,l.5,41,1l.3,1s,u,4.1,1r,2.2,1,1h.7,8.1,4r,l,rhn.1,2,2g.1,1e.f,3y,1c,1c.1,4.1,2.1,33.1,2.1,o,4d,2.1,5,6l.1,1.1,1.1,1,jrn,1,3j,19.2,4.1,37,o.1,1n,1c.2,9,e,2l.2,3.1,4s.2,v.1,1n,1.3,2.1,2.1,l.1,2d.1,f,1.1,2v.2,8.1,3,2z.1,6,1.1,1,2,6m.1,6.3,2,35.2,8.1,1,31,1.1,32,7,79.2,9,6w.4,1.1,7,1,3y.2,8.3,4,2c,t.1,1q,bb,e,2y,7,2,5x.4,4.1,1,9q.1,c,1c.1,8.1,d0q.2,2sk.1i',
    pict: '4p,4,68d,c,60,m,2i.5,f.1,a7.1,c,2n,1y,p.a,4.2,5j,6f.1,a,9,1m.3,1.5,1.b,1.35,a.39,2.a,1,1,6,3,6,a.1,f,2,4,1,4.2,1,b.4,19.2,9,e,e,ac.1,cv.2,j.1,1f,4,yi,c,gp,1,2fza.73,d.2,v,1o.5,c.1,e,2.9,i.1k,r.e,a,k,2.8,1.3,9.c1,5.8t,8.7d,1c.3j,38.b,2d.16,c.3,1k.7,a.5,14.7,u.29,c.1a,1.9,1.c8,74.sd',
    // Narrow emoji that U+FE0F makes two columns wide.
    textEmoji: '4p,4,68d,c,60,m,2i.5,f.1,al,4m,t.2,1.1,5.2,5j,6f.1,a,9,1m.1,3.4,9,2,6,4,2,1.1,2,3,3.1,8.2,5,1,s.1,2,1.1,1,i,2,j,1.3,1,1.1,3,6,8.1,m,6,1,1,l,6.1,2,2.2,8,5.1,2.1,1,2,1,1,6,3,h.1,f,2,r.1,1o,b6.1,cv.2,2hrc.1,c.1,2u.p,81,2.8,9,1y,o.1,1.2,2.1,17.3,5.b,j,1,1,1z,1,57,23.1,10.1,2.6,d,2.3,2,k,2,8.1,9,5.2,c.2,8.2,2,1,4,6,3,6,5s,1.2,g.5,3,6,2',
};
const kPrependRe = /[\u{600}-\u{605}\u{6dd}\u{70f}\u{890}\u{891}\u{8e2}\u{d4e}\u{110bd}\u{110cd}\u{111c2}\u{111c3}\u{113d1}\u{1193f}\u{11941}\u{11a3a}\u{11a84}-\u{11a89}\u{11d46}\u{11f02}]/u;
const kLinkerRe = /[\u{94d}\u{9cd}\u{acd}\u{b4d}\u{c4d}\u{d4d}]/u;
const kConsonantRe = /[\u{915}-\u{939}\u{958}-\u{95f}\u{978}-\u{97f}\u{995}-\u{9a8}\u{9aa}-\u{9b0}\u{9b2}\u{9b6}-\u{9b9}\u{9dc}\u{9dd}\u{9df}\u{9f0}\u{9f1}\u{a95}-\u{aa8}\u{aaa}-\u{ab0}\u{ab2}\u{ab3}\u{ab5}-\u{ab9}\u{af9}\u{b15}-\u{b28}\u{b2a}-\u{b30}\u{b32}\u{b33}\u{b35}-\u{b39}\u{b5c}\u{b5d}\u{b5f}\u{b71}\u{c15}-\u{c28}\u{c2a}-\u{c39}\u{c58}-\u{c5a}\u{d15}-\u{d3a}]/u;
const graphemeClasses = new Map();

function inTable(name, cp) {
    let t = kTables[name];
    if (typeof t === 'string') t = kTables[name] = decodeRanges(t);
    return inRanges(t, cp);
}

function graphemeClassSlow(cp) {
    if (cp === 0x200d) return G_ZWJ;
    if (cp >= 0x1f1e6 && cp <= 0x1f1ff) return G_RI;
    if (cp >= 0x1f3fb && cp <= 0x1f3ff) return G_MODIFIER;
    if (cp >= 0x1100 && cp <= 0x115f || cp >= 0xa960 && cp <= 0xa97c) return G_L;
    if (cp >= 0x1160 && cp <= 0x11a7 || cp >= 0xd7b0 && cp <= 0xd7c6 || cp === 0x16d63 || cp >= 0x16d67 && cp <= 0x16d6a) return G_V;
    if (cp >= 0x11a8 && cp <= 0x11ff || cp >= 0xd7cb && cp <= 0xd7fb) return G_T;
    if (cp >= 0xac00 && cp <= 0xd7a3) return (cp - 0xac00) % 28 === 0 ? G_LV : G_LVT;
    if (cp >= 0xd800 && cp <= 0xdfff) return G_CONTROL;
    const s = String.fromCodePoint(cp);
    if (kPrependRe.test(s)) return G_PREPEND;
    if (kLinkerRe.test(s)) return G_LINKER;
    if (inTable('extend', cp)) return G_EXTEND;
    if (inTable('spacing', cp)) return G_SPACING;
    if (inTable('pict', cp)) return G_PICT;
    if (kConsonantRe.test(s)) return G_CONSONANT;
    return G_OTHER;
}

function graphemeClass(cp) {
    if (cp < 0x300) {
        if (cp >= 0x20 && cp < 0x7f) return G_OTHER;
        if (cp === 13) return G_CR;
        if (cp === 10) return G_LF;
        if (cp < 0xa0 || cp === 0xad) return G_CONTROL;
        return cp === 0xa9 || cp === 0xae ? G_PICT : G_OTHER;
    }
    let c = graphemeClasses.get(cp);
    if (c === undefined) graphemeClasses.set(cp, c = graphemeClassSlow(cp));
    return c;
}

function isModBase(cp) {
    return cp > 0x2000 && cpWidth(cp, false) !== 0 && inRanges(kModBase, cp);
}

// One grapheme cluster as it grows: the break state and what Bun needs for its width.
class Cluster {
    constructor(wide) {
        this.wide = wide;
        this.open = false;
    }
    /// True when cls starts a new cluster after the code points added so far.
    breaks(cls) {
        const p = this.prev;
        if (p === G_CR && cls === G_LF) return false;
        if (cls <= G_CONTROL && cls >= G_CR) return true;
        if (p >= G_L && p <= G_LVT && cls >= G_L && cls <= G_LVT) {
            if (p === G_L) return cls === G_T;
            if (p === G_LV || p === G_V) return cls !== G_V && cls !== G_T;
            return cls !== G_T;
        }
        if (cls === G_EXTEND || cls === G_ZWJ || cls === G_LINKER || cls === G_SPACING) return false;
        if (p <= G_CONTROL && p >= G_CR) return true;
        if (p === G_PREPEND) return false;
        // Bun joins a skin tone only when it comes right after its base.
        if (cls === G_MODIFIER) return !this.modBase;
        if (cls === G_CONSONANT && this.conjunct === 2) return false;
        if (p === G_ZWJ && cls === G_PICT && this.pict === 2) return false;
        if (p === G_RI && cls === G_RI && this.riOdd) return false;
        return true;
    }
    start(cp, cls) {
        this.open = true;
        this.prev = cls;
        this.count = 1;
        this.pict = cls === G_PICT ? 1 : 0;
        this.conjunct = cls === G_CONSONANT ? 1 : 0;
        this.ri = this.riOdd = cls === G_RI;
        this.keycap = cp === 0x20e3;
        this.skin = cls === G_MODIFIER;
        this.zwj = false;
        this.vs = 0;
        const w = this.sum = this.base = cpWidth(cp, this.wide);
        this.modBase = cls === G_PICT && isModBase(cp);
        // Bun's emoji base: no (c), (r) and four wide CJK symbols.
        this.emoji = this.skin || cls === G_PICT && cp > 0xff && (w === 2 ? cp !== 0x3030 && cp !== 0x303d && cp !== 0x3297 && cp !== 0x3299
            : inTable('textEmoji', cp));
        this.textEmoji = w === 1 && (this.emoji || cp === 0xa9 || cp === 0xae);
    }
    add(cp, cls) {
        this.count++;
        if (cls === G_PICT) this.pict = 1;
        else if (cls === G_ZWJ) this.pict = this.pict === 1 ? 2 : 0;
        else if (cls !== G_EXTEND && cls !== G_MODIFIER || this.pict !== 1) this.pict = 0;
        if (cls === G_CONSONANT) this.conjunct = 1;
        else if (cls === G_LINKER) this.conjunct = this.conjunct ? 2 : 0;
        else if (cls !== G_EXTEND && cls !== G_ZWJ) this.conjunct = 0;
        this.riOdd = cls === G_RI && !this.riOdd;
        this.modBase = cls === G_PICT && isModBase(cp);
        this.prev = cls;
        if (cp === 0x20e3) this.keycap = true;
        else if (cls === G_RI) this.ri = true;
        else if (cls === G_MODIFIER) {
            this.skin = true;
            this.sum += 2;
        }
        else if (cls === G_ZWJ) this.zwj = true;
        else if (cp === 0xfe0f) this.vs = 16;
        else if (cp === 0xfe0e) this.vs = 15;
        else this.sum += cpWidth(cp, this.wide);
    }
    /// The columns of the cluster, by Bun's rules for emoji sequences.
    width() {
        if (this.keycap) return 2;
        if (this.count === 1) return this.base;
        if (this.ri) return 2;
        if (this.emoji && (this.skin || this.zwj)) return 2;
        if (this.vs !== 0) return this.vs === 16 && this.textEmoji ? 2 : this.base;
        return this.sum;
    }
}

const kAsciiRe = /^[\x20-\x7e]*$/;
const T_CONTROL = 0, T_SGR = 1, T_LINK = 2;
const ESC = '\x1b';

/// The end of a control string that starts at j: after BEL (when bel), ESC \ or ST. -1 when it has no end.
function stringEnd(s, j, n, bel) {
    for (; j < n; j++) {
        const c = s.charCodeAt(j);
        if (c === 0x9c || bel && c === 7) return j + 1;
        if (c === 0x1b && s.charCodeAt(j + 1) === 0x5c) return j + 2;
    }
    return -1;
}

const kEndCodes = new Set([22, 23, 24, 25, 27, 28, 29, 39, 49, 54, 55, 59, 75]);

/// The code that turns off SGR code n; 0 when only a full reset does.
function sgrEnd(n) {
    if (n === 1 || n === 2) return 22;
    if (n === 3 || n === 20) return 23;
    if (n === 4 || n === 21) return 24;
    if (n === 5 || n === 6) return 25;
    if (n >= 7 && n <= 9) return n + 20;
    if (n >= 30 && n <= 38 || n >= 90 && n <= 97) return 39;
    if (n >= 40 && n <= 48 || n >= 100 && n <= 107) return 49;
    if (n === 51 || n === 52) return 54;
    if (n === 53) return 55;
    if (n === 58) return 59;
    if (n === 73 || n === 74) return 75;
    return 0;
}

/// Splits one SGR sequence into what each parameter does. A fragment is 0 (reset), an end code number,
/// or {key, code, end} for a style that starts.
function sgrFragments(code) {
    const c1 = code.charCodeAt(0) === 0x9b;
    const prefix = c1 ? '\x9b' : '\x1b[';
    const raw = code.slice(c1 ? 1 : 2, -1).split(';');
    const out = [];
    for (let i = 0; i < raw.length; i++) {
        const n = raw[i] === '' ? 0 : parseInt(raw[i], 10);
        if (n !== n) continue;
        if (n === 0 || kEndCodes.has(n)) {
            out.push(n);
            continue;
        }
        const end = sgrEnd(n);
        let text = raw[i].includes(':') ? raw[i] : String(n);
        if (n === 38 || n === 48 || n === 58) {
            const mode = parseInt(raw[i + 1], 10);
            const more = mode === 5 ? 2 : mode === 2 ? 4 : 0;
            if (more !== 0 && i + more < raw.length) {
                text = raw.slice(i, i + more + 1).join(';');
                i += more;
            }
        }
        // Bold and dim, italic and fraktur, the two underlines, framed and encircled stay on together.
        out.push({ key: end === 22 || end === 23 || end === 24 || end === 54 ? n : -end, code: prefix + text + 'm', end });
    }
    if (out.length === 0) out.push(0);
    return out;
}

/// Reads the escape sequence at s[i] (ESC or a C1 control). Null when the character starts none.
function parseAnsi(s, i, n) {
    const c = s.charCodeAt(i);
    let j = i + 1, csi = c === 0x9b, osc = c === 0x9d, str = c === 0x90 || c === 0x98 || c === 0x9e || c === 0x9f;
    if (c === 0x1b) {
        const d = s.charCodeAt(j);
        j++;
        if (d === 0x5b) csi = true;
        else if (d === 0x5d) osc = true;
        else if (d === 0x50 || d === 0x58 || d === 0x5e || d === 0x5f) str = true;
        else if (d === 0x1b) return { type: T_CONTROL, end: i + 1, code: ESC };
        else {
            // ESC and a final byte, or ESC, one intermediate byte and any character.
            if (d >= 0x20 && d <= 0x2f) return i + 2 < n ? { type: T_CONTROL, end: i + 3, code: s.slice(i, i + 3) } : null;
            return d >= 0x30 && d <= 0x7e ? { type: T_CONTROL, end: i + 2, code: s.slice(i, i + 2) } : null;
        }
    } else if (c === 0x9c) return { type: T_CONTROL, end: j, code: '\x9c' };
    if (csi) {
        let sgr = true;
        for (let k = j; k < n; k++) {
            const d = s.charCodeAt(k);
            if (d >= 0x40 && d <= 0x7e) {
                const code = s.slice(i, k + 1);
                return sgr && d === 0x6d ? { type: T_SGR, end: k + 1, code, fragments: sgrFragments(code) }
                    : { type: T_CONTROL, end: k + 1, code };
            }
            // Bun reads on to the final byte over any character; only ESC starts over.
            if (d === 0x1b) return { type: T_CONTROL, end: k, code: s.slice(i, k) };
            if (d < 0x30 || d > 0x3b) sgr = false;
        }
        return { type: T_CONTROL, end: n, code: s.slice(i) };
    }
    if (!osc && !str) return null;
    const end = stringEnd(s, j, n, osc);
    if (end < 0) return null;
    const code = s.slice(i, end);
    if (osc && s.charCodeAt(j) === 0x38 && s.charCodeAt(j + 1) === 0x3b) {
        // OSC 8 ; params ; URI: a hyperlink. An empty URI closes the link.
        const last = s.charCodeAt(end - 1);
        const term = last === 7 ? '\x07' : last === 0x9c ? '\x9c' : '\x1b\\';
        const uri = s.indexOf(';', j + 2);
        if (uri >= 0 && uri < end - term.length) {
            const url = s.slice(uri + 1, end - term.length);
            return { type: T_LINK, end, code, open: url !== '', url, close: (c === 0x1b ? '\x1b]8;;' : '\x9d8;;') + term };
        }
    }
    return { type: T_CONTROL, end, code };
}

/// The code point at s[i]; a lone surrogate is its own code point.
function codePoint(s, i, n) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < n) {
        const d = s.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) return (c - 0xd800) * 0x400 + d + 0x2400;
    }
    return c;
}

const isLetter = (c) => (c >= 0x20 && c < 0x7f) || (c >= 0xc0 && c < 0x300);
/// Columns the text takes in a terminal; escape sequences take none.
function textWidth(s, wide, countEscapes) {
    if (kAsciiRe.test(s)) return s.length;
    const n = s.length, cluster = new Cluster(wide);
    let width = 0;
    for (let i = 0; i < n;) {
        const c = s.charCodeAt(i);
        // A letter that nothing joins, from ASCII or Latin (`next` is a letter or an escape sequence too): one column.
        if (isLetter(c) && !wide && (i + 1 === n || s.charCodeAt(i + 1) < 0x300) && (!cluster.open || cluster.breaks(G_OTHER))) {
            if (cluster.open) width += cluster.width();
            cluster.open = false;
            width++;
            i++;
            continue;
        }
        if (!countEscapes && (c === 0x1b || c >= 0x80 && c <= 0x9f)) {
            // (A sequence for colors: only its end is wanted.)
            if (c === 0x1b && s.charCodeAt(i + 1) === 0x5b) {
                let k = i + 2;
                while (k < n && s.charCodeAt(k) >= 0x30 && s.charCodeAt(k) <= 0x3b) k++;
                if (s.charCodeAt(k) === 0x6d) {
                    i = k + 1;
                    continue;
                }
            }
            const t = parseAnsi(s, i, n);
            if (t !== null) {
                i = t.end;
                continue;
            }
        }
        const cp = codePoint(s, i, n), cls = graphemeClass(cp);
        if (cluster.open && !cluster.breaks(cls)) cluster.add(cp, cls);
        else {
            if (cluster.open) width += cluster.width();
            cluster.start(cp, cls);
        }
        i += cp > 0xffff ? 2 : 1;
    }
    return cluster.open ? width + cluster.width() : width;
}

function closes(styles, end) {
    for (const st of styles.values()) if (st.end === end) return true;
    return false;
}

/// The state of one slice: the output so far, the styles that are on and the open hyperlink.
class Slicer {
    constructor() {
        this.out = '';
        this.include = false;
        this.styles = new Map();
        this.link = null;
    }
    token(t, pastEnd) {
        if (t.type === T_SGR) {
            const styles = this.styles, fr = t.fragments;
            if (pastEnd) {
                // After the end, keep only a sequence that turns styles off and starts none.
                let closing = false;
                for (let i = 0; i < fr.length; i++) {
                    const f = fr[i];
                    if (typeof f === 'object') return;
                    if (f === 0 ? styles.size > 0 : closes(styles, f)) closing = true;
                }
                if (!closing) return;
            }
            for (let i = 0; i < fr.length; i++) {
                const f = fr[i];
                if (f === 0) styles.clear();
                else if (typeof f === 'object') {
                    styles.delete(f.key);
                    styles.set(f.key, f);
                } else for (const [key, st] of styles) if (st.end === f) styles.delete(key);
            }
            if (this.include) this.out += t.code;
        } else if (t.type === T_LINK) {
            if (pastEnd && (t.open || this.link === null)) return;
            this.link = t.open ? t : null;
            if (this.include) this.out += t.code;
        } else if (!pastEnd && this.include) this.out += t.code;
    }
}

/// The slice-ansi algorithm as Bun runs it. Characters stop at column stop, sequences count as past the end
/// from column end. prefix goes in front of the first character, suffix after the last when the text was cut.
function sliceCore(s, first, start, stop, end, prefix, suffix, wide) {
    const n = s.length, sl = new Slicer(), cluster = new Cluster(wide), pending = [];
    let position = 0, cut = false, seen = false, run = -1, i = 0;
    while (i < n) {
        const c = s.charCodeAt(i);
        if (c === 0x1b || c >= 0x80 && c <= 0x9f) {
            const t = parseAnsi(s, i, n);
            if (t !== null) {
                if (run >= 0) {
                    sl.out += s.slice(run, i);
                    run = -1;
                }
                pending.push(t);
                i = t.end;
                continue;
            }
        }
        const cp = codePoint(s, i, n), cls = graphemeClass(cp);
        if (cluster.open && !cluster.breaks(cls)) {
            // A sequence inside a cluster stays with the cluster.
            if (pending.length !== 0) {
                for (let k = 0; k < pending.length; k++) sl.token(pending[k], false);
                pending.length = 0;
            }
            cluster.add(cp, cls);
        } else {
            if (cluster.open) position += cluster.width();
            if (pending.length !== 0) {
                const past = position >= end;
                for (let k = 0; k < pending.length; k++) sl.token(pending[k], past);
                pending.length = 0;
            }
            if (position >= first && cp !== 0x1b) seen = true;
            if (position >= stop) {
                cut = true;
                break;
            }
            cluster.start(cp, cls);
            // A lone ESC at the end of the text does not start the slice.
            if (!sl.include && position >= start && (cp !== 0x1b || i + 1 < n)) {
                sl.include = true;
                let open = '';
                for (const st of sl.styles.values()) open += st.code;
                sl.out = open + prefix;
                if (sl.link !== null) sl.out += sl.link.code;
            }
        }
        if (sl.include && run < 0) run = i;
        i += cp > 0xffff ? 2 : 1;
    }
    if (run >= 0) sl.out += s.slice(run, i);
    if (!cut) {
        if (cluster.open) position += cluster.width();
        const past = position >= end;
        for (let k = 0; k < pending.length; k++) sl.token(pending[k], past);
    }
    if (!sl.include) return (seen ? prefix : '') + (cut ? suffix : '');
    let out = sl.out;
    if (sl.link !== null) out += sl.link.close;
    if (cut) out += suffix;
    // Turn off the styles that are still on, last one first.
    const ends = [];
    for (const st of sl.styles.values()) ends.push(st.end);
    for (let k = ends.length - 1; k >= 0; k--) if (ends.indexOf(ends[k], k + 1) < 0) out += '\x1b[' + ends[k] + 'm';
    return out;
}

function toText(v) {
    // String(symbol) must throw here as it does in Bun.
    if (typeof v === 'symbol') throw new TypeError('Cannot convert a symbol to a string');
    return String(v);
}

function toColumn(v) {
    v = Number(v);
    return v !== v ? 0 : Math.trunc(v);
}

function sliceAnsi(input, start, end, options, ambiguousIsNarrow) {
    const s = toText(input);
    let ell = '', wide = false;
    if (typeof options === 'string') {
        ell = options;
        wide = ambiguousIsNarrow === false;
    } else if (options !== null && typeof options === 'object') {
        if (typeof options.ellipsis === 'string') ell = options.ellipsis;
        if (options.ambiguousIsNarrow !== undefined) wide = !options.ambiguousIsNarrow;
    } else wide = ambiguousIsNarrow === false;
    start = toColumn(start);
    end = end === undefined ? Infinity : toColumn(end);
    // Bun returns the input as it is when nothing can be cut.
    if (start === 0 && end === Infinity && ell === '') return s;
    const ascii = kAsciiRe.test(s);
    let total = Infinity, fromEnd = false;
    if (start < 0 || end < 0 || ell !== '') {
        total = ascii ? s.length : textWidth(s, wide);
        if (start < 0 || end < 0) {
            if (total === 0) return '';
            if (start < 0) start = Math.max(0, total + start);
            if (end < 0) end = Math.max(0, total + end);
            if (start >= end) return '';
            // Counted from the end, a window that reaches the end keeps the zero-width tail.
            if (end >= total) end = Infinity;
            else fromEnd = true;
        }
    }
    if (start >= end) return '';
    const first = start;
    let prefix = '', suffix = '', stop = end;
    if (ell !== '') {
        // The ellipsis takes columns of the window on each side where text was cut.
        const ew = textWidth(ell, wide);
        if (start > 0) {
            prefix = ell;
            start += ew;
        }
        if (end < total && (prefix === '' || end - start > ew)) {
            suffix = ell;
            stop = end - ew;
        }
    }
    if (ascii) {
        const text = s.slice(start, Math.max(stop, start));
        if (text !== '') return prefix + text + (stop < s.length ? suffix : '');
        return (first < s.length ? prefix : '') + (stop < s.length ? suffix : '');
    }
    return sliceCore(s, total > first ? 0 : first, start, stop, fromEnd ? stop : end, prefix, suffix, wide);
}

/// The code that closes SGR code n in wrapped rows; 0 when there is none.
function wrapEnd(n) {
    if (n === 1 || n === 2) return 22;
    if (n === 3 || n === 4 || n >= 7 && n <= 9) return n + 20;
    if (n === 53) return 55;
    if (n >= 30 && n <= 37 || n >= 90 && n <= 97) return 39;
    if (n >= 40 && n <= 47 || n >= 100 && n <= 107) return 49;
    return 0;
}

/// Puts a word that is wider than the row on as many rows as it needs.
function wrapWord(rows, word, columns, wide) {
    let visible = textWidth(rows[rows.length - 1], wide);
    const n = word.length;
    for (let i = 0; i < n;) {
        const c = word.charCodeAt(i);
        if (c === 0x1b || c >= 0x80 && c <= 0x9f) {
            // An escape sequence takes no column and is never split.
            const t = parseAnsi(word, i, n);
            if (t !== null) {
                rows[rows.length - 1] += t.code;
                i = t.end;
                continue;
            }
        }
        const cp = codePoint(word, i, n), len = cp > 0xffff ? 2 : 1;
        const ch = len === 1 ? word[i] : word.slice(i, i + 2);
        const w = cpWidth(cp, wide);
        if (visible + w <= columns) rows[rows.length - 1] += ch;
        else {
            rows.push(ch);
            visible = 0;
        }
        i += len;
        visible += w;
        if (visible === columns && i < n) {
            rows.push('');
            visible = 0;
        }
    }
    if (visible === 0 && rows.length > 1 && rows[rows.length - 1].length > 0) rows[rows.length - 2] += rows.pop();
}

function isBlank(c) {
    return c === 0x20 || c === 9;
}

/// Removes the blanks at the start of a row. Bun also removes the blanks that follow leading escape sequences.
function trimStart(s) {
    const n = s.length;
    let i = 0, kept = '';
    while (i < n) {
        const c = s.charCodeAt(i);
        if (isBlank(c)) i++;
        else if (c === 0x1b || c >= 0x80 && c <= 0x9f) {
            const t = parseAnsi(s, i, n);
            if (t === null) break;
            kept += t.code;
            i = t.end;
        } else break;
    }
    return i === 0 ? s : kept + s.slice(i);
}

/// Removes the spaces after the last visible character of a row; escape sequences stay.
function trimRowEnd(row, wide) {
    const words = row.split(' ');
    let last = words.length;
    while (last > 0 && textWidth(words[last - 1], wide) === 0) last--;
    return last === words.length ? row : words.slice(0, last).join(' ') + words.slice(last).join('');
}

/// The words of a line. A space inside an escape sequence does not end a word.
function splitWords(line) {
    if (!line.includes('\x1b')) return line.split(' ');
    const words = [], n = line.length;
    let from = 0;
    for (let i = 0; i < n; i++) {
        const c = line.charCodeAt(i);
        if (c === 0x20) {
            words.push(line.slice(from, i));
            from = i + 1;
        } else if (c === 0x1b) {
            const t = parseAnsi(line, i, n);
            if (t !== null) i = t.end - 1;
        }
    }
    words.push(line.slice(from));
    return words;
}

function wrapLine(line, columns, hard, wordWrap, trim, wide) {
    if (trim && trimStart(line) === '') return '';
    const words = splitWords(line);
    let rows = [''];
    for (let index = 0; index < words.length; index++) {
        const word = words[index], width = textWidth(word, wide);
        if (trim) rows[rows.length - 1] = trimStart(rows[rows.length - 1]);
        let rowWidth = textWidth(rows[rows.length - 1], wide);
        if (index !== 0) {
            if (rowWidth >= columns && (!wordWrap || !trim)) {
                rows.push('');
                rowWidth = 0;
            }
            if (rowWidth > 0 || !trim) {
                rows[rows.length - 1] += ' ';
                rowWidth++;
            }
        }
        if (hard && width > columns) {
            const here = 1 + Math.floor((width - (columns - rowWidth) - 1) / columns);
            if (Math.floor((width - 1) / columns) < here) rows.push('');
            wrapWord(rows, word, columns, wide);
            continue;
        }
        if (rowWidth + width > columns && rowWidth > 0 && width > 0) {
            if (!wordWrap && rowWidth < columns) {
                wrapWord(rows, word, columns, wide);
                continue;
            }
            rows.push('');
            rowWidth = 0;
        }
        if (rowWidth + width > columns && !wordWrap) {
            wrapWord(rows, word, columns, wide);
            continue;
        }
        rows[rows.length - 1] += word;
    }
    if (trim) rows = rows.map((row) => trimRowEnd(row, wide));
    const pre = rows.join('\n');
    if (rows.length === 1) return pre;
    // Close the open style and link at each row end and open them again on the next row.
    let out = '', code = 0, url = '', from = 0;
    const n = pre.length;
    for (let i = 0; i < n; i++) {
        const c = pre.charCodeAt(i);
        if (c === 0x1b || c >= 0x80 && c <= 0x9f) {
            const t = parseAnsi(pre, i, n);
            if (t === null) continue;
            if (t.type === T_SGR) {
                const arg = t.code.slice(c === 0x1b ? 2 : 1, -1);
                // Only a sequence with one code changes the style that Bun carries to the next row.
                if (/^\d*$/.test(arg)) {
                    code = arg === '' ? 0 : parseInt(arg, 10);
                    if (code === 39) code = 0;
                }
            } else if (t.type === T_LINK) url = t.url;
            i = t.end - 1;
        } else if (c === 10) {
            out += pre.slice(from, i);
            const end = wrapEnd(code);
            if (i > 0) {
                if (url !== '') out += '\x1b]8;;\x07';
                if (end !== 0) out += '\x1b[' + end + 'm';
            }
            out += '\n';
            if (end !== 0) out += '\x1b[' + code + 'm';
            if (url !== '') out += '\x1b]8;;' + url + '\x07';
            from = i + 1;
        }
    }
    return out + pre.slice(from);
}

function wrapAnsi(input, columns, options) {
    const s = toText(input);
    columns = Math.trunc(Number(columns));
    if (!(columns >= 1) || columns === Infinity) return s;
    const o = options !== null && typeof options === 'object' ? options : {};
    const hard = Boolean(o.hard), wordWrap = o.wordWrap !== false, trim = o.trim !== false;
    const wide = o.ambiguousIsNarrow !== undefined && !o.ambiguousIsNarrow;
    return s.replace(/\r\n?/g, '\n').split('\n').map((line) => wrapLine(line, columns, hard, wordWrap, trim, wide)).join('\n');
}

// Bun.color: a CSS color parser and Bun's output formats. Bun does 32-bit float math; f() rounds as it does.
const f = Math.fround;
const kNamedSrc = 'alicebluef0f8ff antiquewhitefaebd7 aqua00ffff aquamarine7fffd4 azuref0ffff beigef5f5dc bisqueffe4c4 black000000 blanchedalmondffebcd blue0000ff blueviolet8a2be2 browna52a2a burlywooddeb887 cadetblue5f9ea0 chartreuse7fff00 chocolated2691e coralff7f50 cornflowerblue6495ed cornsilkfff8dc crimsondc143c cyan00ffff darkblue00008b darkcyan008b8b darkgoldenrodb8860b darkgraya9a9a9 darkgreen006400 darkgreya9a9a9 darkkhakibdb76b darkmagenta8b008b darkolivegreen556b2f darkorangeff8c00 darkorchid9932cc darkred8b0000 darksalmone9967a darkseagreen8fbc8f darkslateblue483d8b darkslategray2f4f4f darkslategrey2f4f4f darkturquoise00ced1 darkviolet9400d3 deeppinkff1493 deepskyblue00bfff dimgray696969 dimgrey696969 dodgerblue1e90ff firebrickb22222 floralwhitefffaf0 forestgreen228b22 fuchsiaff00ff gainsborodcdcdc ghostwhitef8f8ff goldffd700 goldenroddaa520 gray808080 green008000 greenyellowadff2f grey808080 honeydewf0fff0 hotpinkff69b4 indianredcd5c5c indigo4b0082 ivoryfffff0 khakif0e68c lavendere6e6fa lavenderblushfff0f5 lawngreen7cfc00 lemonchiffonfffacd lightblueadd8e6 lightcoralf08080 lightcyane0ffff lightgoldenrodyellowfafad2 lightgrayd3d3d3 lightgreen90ee90 lightgreyd3d3d3 lightpinkffb6c1 lightsalmonffa07a lightseagreen20b2aa lightskyblue87cefa lightslategray778899 lightslategrey778899 lightsteelblueb0c4de lightyellowffffe0 lime00ff00 limegreen32cd32 linenfaf0e6 magentaff00ff maroon800000 mediumaquamarine66cdaa mediumblue0000cd mediumorchidba55d3 mediumpurple9370db mediumseagreen3cb371 mediumslateblue7b68ee mediumspringgreen00fa9a mediumturquoise48d1cc mediumvioletredc71585 midnightblue191970 mintcreamf5fffa mistyroseffe4e1 moccasinffe4b5 navajowhiteffdead navy000080 oldlacefdf5e6 olive808000 olivedrab6b8e23 orangeffa500 orangeredff4500 orchidda70d6 palegoldenrodeee8aa palegreen98fb98 paleturquoiseafeeee palevioletreddb7093 papayawhipffefd5 peachpuffffdab9 perucd853f pinkffc0cb plumdda0dd powderblueb0e0e6 purple800080 rebeccapurple663399 redff0000 rosybrownbc8f8f royalblue4169e1 saddlebrown8b4513 salmonfa8072 sandybrownf4a460 seagreen2e8b57 seashellfff5ee siennaa0522d silverc0c0c0 skyblue87ceeb slateblue6a5acd slategray708090 slategrey708090 snowfffafa springgreen00ff7f steelblue4682b4 tand2b48c teal008080 thistled8bfd8 tomatoff6347 turquoise40e0d0 violetee82ee wheatf5deb3 whiteffffff whitesmokef5f5f5 yellowffff00 yellowgreen9acd32';
const kSystemColors = new Set('accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext field fieldtext graytext highlight highlighttext linktext mark marktext selecteditem selecteditemtext visitedtext activeborder activecaption appworkspace background buttonhighlight buttonshadow captiontext inactiveborder inactivecaption inactivecaptiontext infobackground infotext menu menutext scrollbar threeddarkshadow threedface threedhighlight threedlightshadow threedshadow window windowframe windowtext'.split(' '));
// tmux's map from the 256-color palette (from index 16) to the 16 colors; Bun uses the same table.
const k256To16 = '0444cc2644cc2264cc2226ccaaaaecaaaaae1544cc3844cc2264cc2226ccaaaaecaaaaae1154cc1154cc3384cc2226ccaaaaecaaaaae1115cc1115cc1115cc3337ccaaaaecaaaaae9999dc9999dc9999dc9999dcbbbb7caaaaae99999d99999d99999d99999d99999dbbbbbf000000888888777777ffffff';
const kFormats = {
    'css': 0, 'hex': 1, 'HEX': 2, 'rgb': 3, 'rgba': 4, 'hsl': 5, 'lab': 6, 'number': 7,
    '[rgb]': 8, '[rgba]': 9, '[r,g,b,a]': 9, '{rgb}': 10, '{r,g,b}': 10, '{rgba}': 11,
    'ansi': 12, 'ansi-16': 13, 'ansi_16': 13, 'ansi-256': 14, 'ansi_256': 14, 'ansi256': 14,
    'ansi-16m': 15, 'ansi_16m': 15, 'ansi-24bit': 15, 'ansi-truecolor': 15,
};
const kFormatError = "format must be one of '[r,g,b,a]', '[rgb]', '[rgba]', '{r,g,b}', '{rgb}', '{rgba}', 'ansi_256', 'ansi-256', " +
    "'ansi_16', 'ansi-16', 'ansi_16m', 'ansi-16m', 'ansi-24bit', 'ansi-truecolor', 'ansi', 'ansi256', 'css', 'hex', 'HEX', 'hsl', " +
    "'lab', 'number', 'rgb' or 'rgba'";
const kColorSpaces = { 'srgb': 'srgb', 'srgb-linear': 'srgb-linear', 'display-p3': 'display-p3', 'prophoto-rgb': 'prophoto-rgb',
    'a98-rgb': 'a98-rgb', 'rec2020': 'rec2020', 'xyz': 'xyz', 'xyz-d65': 'xyz', 'xyz-d50': 'xyz-d50' };
let namedColors, shortNames;

function loadNames() {
    namedColors = new Map();
    shortNames = new Map();
    for (const item of kNamedSrc.split(' ')) {
        const name = item.slice(0, -6), hex = item.slice(-6), rgb = parseInt(hex, 16);
        namedColors.set(name, rgb);
        // The CSS output uses a name only when it is shorter than the hex form.
        const short = hex[0] === hex[1] && hex[2] === hex[3] && hex[4] === hex[5] ? 4 : 7;
        if (name.length < short && !shortNames.has(rgb)) shortNames.set(rgb, name);
    }
}

function argError(message) {
    const e = new TypeError(message);
    e.code = 'ERR_INVALID_ARG_TYPE';
    return e;
}

const kNumberRe = /[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const kEscape = '\\\\(?:[0-9a-fA-F]{1,6}[ \\t\\n]?|[^\\n0-9a-fA-F])';
const kIdentRe = new RegExp('-?(?:[A-Za-z_\\x80-\\uffff]|' + kEscape + ')(?:[\\w\\-\\x80-\\uffff]|' + kEscape + ')*', 'y');
const kEscapeRe = /\\(?:([0-9a-fA-F]{1,6})[ \t\n]?|([^]))/g;
const kAngles = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 };

/// A cursor over CSS text; each reader returns undefined when its token is not next.
class Css {
    constructor(s) {
        this.s = s;
        this.i = 0;
        this.channels = null;  // the names of a relative color's channels: { r, g, b, alpha }
    }
    ws() {
        const s = this.s;
        for (;;) {
            const c = s.charCodeAt(this.i);
            if (c === 32 || c === 9 || c === 10 || c === 13 || c === 12) this.i++;
            else if (c === 47 && s.charCodeAt(this.i + 1) === 42) {
                const end = s.indexOf('*/', this.i + 2);
                this.i = end < 0 ? s.length : end + 2;
            } else return;
        }
    }
    eat(ch) {
        this.ws();
        if (this.s[this.i] !== ch) return false;
        this.i++;
        return true;
    }
    ident() {
        kIdentRe.lastIndex = this.i;
        const m = kIdentRe.exec(this.s);
        if (m === null) return undefined;
        this.i += m[0].length;
        return m[0].includes('\\') ? m[0].replace(kEscapeRe, (all, hex, ch) => hex ? String.fromCodePoint(parseInt(hex, 16)) : ch) : m[0];
    }
    /// A number, percentage or dimension: {v, unit}; unit is '' for a number. The word none gives {none: true}.
    value() {
        this.ws();
        kNumberRe.lastIndex = this.i;
        const m = kNumberRe.exec(this.s);
        if (m === null) {
            const save = this.i, name = this.ident();
            if (name !== undefined) {
                const id = name.toLowerCase();
                if (id === 'none') return { v: 0, unit: '', none: true };
                if (this.channels !== null && this.channels[id] !== undefined) return { v: this.channels[id], unit: '', none: false };
                if (this.s[this.i] === '(' && kMath[id] !== undefined) {
                    this.i++;
                    return mathFunction(this, id);
                }
            }
            this.i = save;
            return undefined;
        }
        this.i += m[0].length;
        let unit = '';
        if (this.s[this.i] === '%') {
            unit = '%';
            this.i++;
        } else {
            const id = this.ident();
            if (id !== undefined) unit = id.toLowerCase();
        }
        return { v: Number(m[0]), unit, none: false };
    }
    /// The end of a function: a closing parenthesis, or the end of the text.
    close() {
        this.ws();
        if (this.i >= this.s.length) return true;
        return this.eat(')');
    }
}

function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function toByte(v) {
    return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function unitByte(v) {
    return Math.round(f(clamp01(v) * 255));
}

function rgba(r, g, b, a) {
    return { kind: 0, r, g, b, a };
}

// ---- calc() and the other math functions: a value is { v, unit }, with an angle in degrees ----
const kMathNames = { e: Math.E, pi: Math.PI, infinity: Infinity, '-infinity': -Infinity, nan: NaN };
/// name -> [how many arguments (-1: one or more), whether they and the result have one unit, the function]
const kMath = { __proto__: null, calc: [1, true, (a) => a], min: [-1, true, Math.min], max: [-1, true, Math.max],
    clamp: [3, true, (lo, v, hi) => Math.max(lo, Math.min(v, hi))], abs: [1, true, Math.abs], sign: [1, false, Math.sign],
    rem: [2, true, (a, b) => a % b], mod: [2, true, (a, b) => a - b * Math.floor(a / b)], hypot: [-1, true, Math.hypot],
    round: [2, true, (a, b) => Math.round(a / b) * b], sqrt: [1, false, Math.sqrt], pow: [2, false, Math.pow], exp: [1, false, Math.exp],
    log: [1, false, Math.log], sin: [1, false, Math.sin], cos: [1, false, Math.cos], tan: [1, false, Math.tan] };

function mathFunction(p, name) {
    const [count, sameUnit, fn] = kMath[name], args = [];
    do {
        const a = mathSum(p);
        if (a === undefined) return undefined;
        args.push(a);
    } while (p.eat(','));
    if (!p.close() || count >= 0 && args.length !== count) return undefined;
    const angle = name === 'sin' || name === 'cos' || name === 'tan';
    for (const a of args) if (a.unit !== args[0].unit || !sameUnit && a.unit !== '' && !(angle && a.unit === 'deg') && name !== 'sign') return undefined;
    const v = fn(...args.map((a) => (angle && a.unit === 'deg' ? a.v * Math.PI / 180 : a.v)));
    return { v, unit: sameUnit ? args[0].unit : '', none: false };
}
function mathSum(p) {
    let a = mathProduct(p);
    for (;;) {
        p.ws();
        // "+" and "-" have white space on both sides.
        const op = p.s[p.i];
        if (a === undefined || op !== '+' && op !== '-' || !/\s/.test(p.s[p.i - 1]) || !/\s/.test(p.s[p.i + 1])) return a;
        p.i++;
        const b = mathProduct(p);
        if (b === undefined || b.unit !== a.unit) return undefined;
        a = { v: op === '+' ? a.v + b.v : a.v - b.v, unit: a.unit, none: false };
    }
}
function mathProduct(p) {
    let a = mathValue(p);
    for (;;) {
        const times = a !== undefined && p.eat('*');
        if (a === undefined || !times && !p.eat('/')) return a;
        const b = mathValue(p);
        if (b === undefined || b.unit !== '' && (!times || a.unit !== '')) return undefined;
        a = { v: times ? a.v * b.v : a.v / b.v, unit: a.unit || b.unit, none: false };
    }
}
function mathValue(p) {
    if (p.eat('(')) {
        const v = mathSum(p);
        return v !== undefined && p.eat(')') ? v : undefined;
    }
    const save = p.i, v = p.value();
    if (v === undefined) {
        const name = p.ident();
        const known = name === undefined ? undefined : kMathNames[name.toLowerCase()];
        if (known === undefined) p.i = save;
        return known === undefined ? undefined : { v: known, unit: '', none: false };
    }
    if (v.none) return undefined;
    return kAngles[v.unit] !== undefined ? { v: v.v * kAngles[v.unit], unit: 'deg', none: false } : v;
}

/// Three components and the alpha of a color function. legacy: the comma syntax is allowed.
function components(p, legacy) {
    const out = [p.value()];
    if (out[0] === undefined) return undefined;
    p.ws();
    const commas = legacy && p.s[p.i] === ',';
    for (let k = 1; k < 3; k++) {
        if (commas && !p.eat(',')) return undefined;
        const v = p.value();
        if (v === undefined) return undefined;
        out.push(v);
    }
    let alpha = p.channels !== null ? p.channels.alpha : 1;
    if (p.eat(commas ? ',' : '/')) {
        const a = p.value();
        if (a === undefined || a.unit !== '' && a.unit !== '%') return undefined;
        alpha = a.none ? 0 : clamp01(f(a.unit === '%' ? f(a.v) / 100 : a.v));
    }
    if (commas && (out[0].none || out[1].none || out[2].none)) return undefined;
    if (!p.close()) return undefined;
    out.push(alpha, commas);
    return out;
}

function hue(v) {
    if (v.none) return 0;
    const k = v.unit === '' ? 1 : kAngles[v.unit];
    if (k === undefined) return NaN;
    return Number.isFinite(v.v) ? v.v * k : 0;
}

/// A percentage, or the same as a number where the commas do not ask for a percentage.
function percent(v, commas) {
    return v.none ? 0 : v.unit === '%' || v.unit === '' && !commas ? v.v / 100 : NaN;
}

/// A channel as a number, or as a percentage of `whole`; NaN for anything else.
function channelOf(v, whole) {
    return v.none ? 0 : v.unit === '' ? v.v : v.unit === '%' ? v.v / 100 * whole : NaN;
}

function hslToRgb(h, s, l) {
    h = f(h - 360 * Math.floor(h / 360));
    const a = f(s * Math.min(l, f(1 - l))), h30 = f(h / 30);
    const ch = (n) => {
        const k = f(f(n + h30) % 12);
        return f(l - f(a * Math.max(-1, Math.min(f(k - 3), f(9 - k), 1))));
    };
    return [ch(0), ch(8), ch(4)];
}

const kChannels = { rgb: 'rgb', hsl: 'hsl', hwb: 'hwb', lab: 'lab', lch: 'lch', oklab: 'lab', oklch: 'lch' };

/// `from <color>` in front of the channels: they can then name those of that color. False: no color that works here.
/// For light-dark() the function is read once for each of its two colors; `again` gives the two results.
function relativeOrigin(p, space, again) {
    p.ws();
    const save = p.i, id = p.ident();
    if (id === undefined || id.toLowerCase() !== 'from') {
        p.i = save;
        p.channels = null;
        return true;
    }
    const outer = p.channels;
    p.channels = null;
    let c = parseColor(p);
    p.channels = outer;
    if (c === null) return false;
    if (c.pair !== undefined) {
        again.pair = c.pair;
        c = c.pair[again.which];
    }
    if (c.kind === 2) return false;
    const { v } = channelsIn(c, space === 'color' ? colorSpaceAt(p) : space);
    const names = space === 'color' ? (colorSpaceAt(p).startsWith('xyz') ? 'xyz' : 'rgb') : kChannels[space];
    p.channels = { __proto__: null, [names[0]]: v[0], [names[1]]: v[1], [names[2]]: v[2], alpha: c.kind === 0 ? c.a / 255 : c.alpha };
    return true;
}
/// The name of the space that comes next in color(), which stays to be read.
function colorSpaceAt(p) {
    const save = p.i;
    p.ws();
    const id = p.ident();
    p.i = save;
    return (id !== undefined && kColorSpaces[id.toLowerCase()]) || 'srgb';
}

function parseFunction(p, name) {
    if (name === 'light-dark') {
        const a = parseColor(p);
        if (a === null || !p.eat(',')) return null;
        const b = parseColor(p);
        if (b === null || !p.close()) return null;
        return lightDark(a, b);
    }
    if (name === 'color-mix') return colorMix(p);
    const space = name === 'rgba' ? 'rgb' : name === 'hsla' ? 'hsl' : name;
    if (space !== 'color' && kChannels[space] === undefined) return null;
    const start = p.i, outer = p.channels, again = { pair: undefined, which: 0 };
    const read = () => {
        p.i = start;
        const c = relativeOrigin(p, space, again) ? colorFunction(p, space) : null;
        p.channels = outer;
        return c;
    };
    const c = read();
    if (c === null || again.pair === undefined) return c;
    again.which = 1;
    const dark = read();
    return dark === null ? null : lightDark(c, dark);
}

function lightDark(a, b) {
    return { kind: 2, css: 'light-dark(' + toCss(a) + ', ' + toCss(b) + ')', pair: [a, b] };
}

/// The color that a function's channels say; with `from`, one outside sRGB is clipped where the function is of sRGB.
function colorFunction(p, name) {
    if (name === 'color') {
        p.ws();
        const id = p.ident(), space = id === undefined ? undefined : kColorSpaces[id.toLowerCase()];
        if (space === undefined) return null;
        const c = components(p, false);
        if (c === undefined) return null;
        const v = [0, 1, 2].map((k) => f(channelOf(c[k], 1)));
        if (v.some(Number.isNaN)) return null;
        return inColorSpace(space, v, [c[0].none, c[1].none, c[2].none], c[3]);
    }
    const relative = p.channels !== null;
    const c = components(p, !relative && (name === 'rgb' || name === 'hsl'));
    if (c === undefined) return null;
    const alpha = c[3];
    if (name === 'rgb') {
        const out = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
            const v = c[k];
            if (v.unit !== '' && v.unit !== '%' || c[4] && v.unit !== c[0].unit) return null;
            out[k] = toByte(v.unit === '%' ? f(f(f(v.v) / 100) * 255) : v.v);
        }
        return rgba(out[0], out[1], out[2], unitByte(alpha));
    }
    if (name === 'hsl' || name === 'hwb') {
        const h = hue(c[0]), x = percent(c[1], c[4]), y = percent(c[2], c[4]);
        if (h !== h || x !== x || y !== y) return null;
        const v = relative ? [f(h), f(x), f(y)] : [f(h), f(clamp01(x)), f(clamp01(y))];
        return fromPolar(name, v, [c[0].none, c[1].none, c[2].none], alpha);
    }
    // lab, lch, oklab, oklch: each part a number or a percentage of its range; the hue can be an angle.
    const polar = name === 'lch' || name === 'oklch', ok = name[0] === 'o', whole = ok ? 0.4 : polar ? 150 : 125;
    const l = channelOf(c[0], ok ? 1 : 100), a = channelOf(c[1], whole), third = polar ? hue(c[2]) : channelOf(c[2], whole);
    if (l !== l || a !== a || third !== third) return null;
    return { kind: 1, space: name, v: [f(Math.max(0, l)), f(polar ? Math.max(0, a) : a), f(third)], none: [c[0].none, c[1].none, c[2].none], alpha };
}

function inColorSpace(space, v, none, alpha) {
    let css = 'color(' + space;
    for (let k = 0; k < 3; k++) css += ' ' + (none[k] ? 'none' : cssNumber(v[k]));
    return { kind: 3, space, v, none, alpha, css: css + (alpha < 1 ? ' / ' + cssNumber(alpha) : '') + ')' };
}

/// hsl() or hwb() as the bytes it stands for, clipped; `source` keeps the channels for a mix.
function fromPolar(space, v, none, alpha) {
    let rgb;
    if (space === 'hwb') {
        const w = v[1], b = v[2], rest = f(f(1 - w) - b);
        if (w + b >= 1) rgb = [f(w / f(w + b)), f(w / f(w + b)), f(w / f(w + b))];
        else rgb = hslToRgb(v[0], 1, 0.5).map((x) => f(f(x * rest) + w));
    } else rgb = hslToRgb(v[0], v[1], v[2]);
    const c = rgba(unitByte(rgb[0]), unitByte(rgb[1]), unitByte(rgb[2]), unitByte(alpha));
    c.source = { space, v: [v[0], v[1], v[2]], none, rgb };
    return c;
}

/// The channels of a color in a space, as their names in a relative color stand for them, and which are missing.
function channelsIn(c, space) {
    if (c.source !== undefined && c.source.space === space) {
        const [h, x, y] = c.source.v;
        return { v: [h - 360 * Math.floor(h / 360), x * 100, y * 100], none: c.source.none };
    }
    const none = [false, false, false];
    if (c.kind !== 0 && c.space === space) return { v: c.v.slice(), none: c.none || none };
    if (space === 'rgb' || space === 'hsl' || space === 'hwb') {
        const raw = c.source !== undefined ? c.source.rgb : srgbOf(c);
        if (space === 'rgb') return { v: raw.map((x) => x * 255), none };
        const [r, g, b] = raw.map(clamp01);
        const max = Math.max(r, g, b), min = Math.min(r, g, b), d = f(max - min), l = f(f(max + min) / 2);
        // (A color of another space comes back from its matrices a little off: such a grey has no hue.)
        const grey = d < 1e-5;
        const h = grey ? 0 : 60 * (max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
        const missing = [grey || (c.source !== undefined && c.source.none[0]), false, false];
        if (space === 'hwb') return { v: [h, min * 100, (1 - max) * 100], none: missing };
        const s = grey || l === 0 || l === 1 ? 0 : f(f(max - l) / Math.min(l, f(1 - l)));
        return { v: [h, s * 100, l * 100], none: missing };
    }
    if (space === 'srgb') return { v: srgbOf(c), none };
    if (kChannels[space] === undefined) return { v: xyzToSpace(space, toXyz(c)), none };
    const ok = space[0] === 'o', polar = kChannels[space] === 'lch';
    const lab = !ok ? toLab(c) : c.kind === 1 && c.space === 'oklch' ? polarToLab(c.v) : c.kind === 1 && c.space === 'oklab' ? c.v : xyzToOklab(toXyz(c));
    if (!polar) return { v: lab, none };
    const chroma = f(Math.hypot(lab[1], lab[2])), grey = chroma < (ok ? 1e-4 : 0.02);
    const h = f(Math.atan2(lab[2], lab[1]) * 180 / Math.PI);
    return { v: grey ? [lab[0], 0, 0] : [lab[0], chroma, h < 0 ? f(h + 360) : h], none: [false, false, grey] };
}

/// sRGB in 32-bit floats, not clipped.
function srgbOf(c) {
    return c.kind === 0 ? [f(c.r / 255), f(c.g / 255), f(c.b / 255)] : c.kind === 3 && c.space === 'srgb' ? c.v : mul3(kFromXyz, toXyz(c)).map(gammaOut);
}

/// What a mix or a relative color gives: channels as `channelsIn` has them, made into a color again.
function colorIn(space, v, none, alpha) {
    if (space === 'hsl' || space === 'hwb') return fromPolar(space, [f(v[0]), f(v[1] / 100), f(v[2] / 100)], none, alpha);
    if (kChannels[space] !== undefined) return { kind: 1, space, v: v.map(f), none, alpha };
    const c = inColorSpace(space, v.map(f), none, alpha);
    return space === 'srgb' && inGamut(c.v) ? rgba(unitByte(c.v[0]), unitByte(c.v[1]), unitByte(c.v[2]), unitByte(alpha)) : c;
}

const kHueMethods = new Set(['shorter', 'longer', 'increasing', 'decreasing']);

/// `color-mix(in <space> [<method> hue], <color> [p%], <color> [p%])`.
function colorMix(p) {
    const word = () => { p.ws(); const id = p.ident(); return id === undefined ? undefined : id.toLowerCase(); };
    if (word() !== 'in') return null;
    const name = word(), space = name === undefined ? undefined : kChannels[name] !== undefined && name !== 'rgb' ? name : kColorSpaces[name];
    if (space === undefined) return null;
    const polar = space === 'hsl' || space === 'hwb' ? 0 : space === 'lch' || space === 'oklch' ? 2 : -1;
    let method = 'shorter';
    if (!p.eat(',')) {
        method = word();
        if (polar < 0 || !kHueMethods.has(method) || word() !== 'hue' || !p.eat(',')) return null;
    }
    const operand = () => {
        const share = () => { const save = p.i, v = p.value(); if (v !== undefined && v.unit === '%' && v.v >= 0 && v.v <= 100) return v.v; p.i = save; return undefined; };
        let part = share();
        const c = parseColor(p);
        if (part === undefined) part = share();
        return c === null || c.kind === 2 ? null : { ...channelsIn(c, space), part, alpha: c.kind === 0 ? c.a / 255 : c.alpha };
    };
    const a = operand();
    if (a === null || !p.eat(',')) return null;
    const b = operand();
    if (b === null || !p.close()) return null;
    let pa = a.part, pb = b.part;
    if (pa === undefined) pa = pb === undefined ? 50 : 100 - pb;
    if (pb === undefined) pb = 100 - pa;
    const sum = pa + pb;
    if (sum === 0) return null;
    const wa = pa / sum, wb = pb / sum, alpha = a.alpha * wa + b.alpha * wb, none = [false, false, false];
    const v = [0, 1, 2].map((k) => {
        let x = a.v[k], y = b.v[k];
        if (a.none[k] && b.none[k]) return none[k] = true, 0;
        if (a.none[k]) x = y;
        if (b.none[k]) y = x;
        if (k !== polar) return alpha === 0 ? 0 : (x * a.alpha * wa + y * b.alpha * wb) / alpha;
        x -= 360 * Math.floor(x / 360);
        y -= 360 * Math.floor(y / 360);
        const d = y - x;
        if (method === 'shorter') { if (d > 180) x += 360; else if (d < -180) y += 360; }
        else if (method === 'longer') { if (d > 0 && d < 180) x += 360; else if (d > -180 && d <= 0) y += 360; }
        else if (method === 'increasing') { if (d < 0) y += 360; }
        else if (d > 0) x += 360;
        const h = x * wa + y * wb;
        return h - 360 * Math.floor(h / 360);
    });
    return colorIn(space, v, none, alpha * Math.min(1, sum / 100));
}

/// One CSS color at the cursor; null when the text is no color that Bun takes.
function parseColor(p) {
    p.ws();
    const s = p.s;
    if (s[p.i] === '#') {
        const m = /^[0-9a-zA-Z_-]+/.exec(s.slice(p.i + 1, p.i + 12));
        if (m === null || !/^(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(m[0])) return null;
        p.i += 1 + m[0].length;
        let h = m[0];
        if (h.length < 6) h = h.replace(/./g, '$&$&');
        const n = parseInt(h.slice(0, 6), 16);
        return rgba(n >> 16, n >> 8 & 255, n & 255, h.length === 8 ? parseInt(h.slice(6), 16) : 255);
    }
    const id = p.ident();
    if (id === undefined) return null;
    if (s[p.i] === '(') {
        p.i++;
        return parseFunction(p, id.toLowerCase());
    }
    if (namedColors === undefined) loadNames();
    // (Only ASCII letters have two cases here: the Kelvin sign is no "k".)
    const n = namedColors.get(id.replace(/[A-Z]/g, (c) => c.toLowerCase()));
    if (n !== undefined) return rgba(n >> 16, n >> 8 & 255, n & 255, 255);
    const lower = id.toLowerCase();
    if (lower === 'transparent') return rgba(0, 0, 0, 0);
    if (lower === 'currentcolor') return { kind: 2, css: 'currentColor' };
    return kSystemColors.has(lower) ? { kind: 2, css: lower } : null;
}

/// A number as lightningcss writes it: six significant digits, no zero before the point.
function cssNumber(v) {
    const s = String(Number(v.toPrecision(6)));
    return s.startsWith('0.') ? s.slice(1) : s.startsWith('-0.') ? '-' + s.slice(2) : s;
}

/// A 32-bit float as Rust prints it: the shortest text that reads back as the same float.
function floatText(v) {
    v = f(v);
    if (Number.isInteger(v)) return String(v);
    for (let digits = 1; digits < 10; digits++) {
        const s = v.toPrecision(digits);
        if (f(Number(s)) === v) {
            const t = String(Number(s));
            return t.includes('e') ? Number(s).toFixed(20).replace(/0+$/, '') : t;
        }
    }
    return String(v);
}

function hex2(n) {
    return (n < 16 ? '0' : '') + n.toString(16);
}

function toCss(c) {
    if (c.kind >= 2) return c.css;
    if (c.kind === 1) {
        const n = (k, scale) => c.none[k] ? 'none' : cssNumber(c.v[k] * scale);
        const l = c.none[0] ? 'none' : cssNumber(c.v[0] * (c.space[0] === 'o' ? 100 : 1)) + '%';
        return c.space + '(' + l + ' ' + n(1, 1) + ' ' + n(2, 1) + (c.alpha < 1 ? ' / ' + cssNumber(c.alpha) : '') + ')';
    }
    let h = hex2(c.r) + hex2(c.g) + hex2(c.b);
    if (c.a === 255) {
        if (namedColors === undefined) loadNames();
        const name = shortNames.get(c.r << 16 | c.g << 8 | c.b);
        if (name !== undefined) return name;
    } else h += hex2(c.a);
    for (let k = 0; k < h.length; k += 2) if (h[k] !== h[k + 1]) return '#' + h;
    return '#' + h.replace(/(.)./g, '$1');
}

function gammaIn(v) {
    const a = Math.abs(v);
    return a < 0.04045 ? f(v / 12.92) : f(Math.sign(v) * Math.pow(f(f(a + 0.055) / 1.055), 2.4));
}

function gammaOut(v) {
    const a = Math.abs(v);
    return a > 0.0031308 ? f(Math.sign(v) * f(f(1.055 * f(Math.pow(a, 1 / 2.4))) - 0.055)) : f(12.92 * v);
}

/// m * v in 32-bit floats, in the order of lightningcss.
function mul3(m, v) {
    const row = (k) => f(f(f(f(m[k]) * v[0]) + f(f(m[k + 1]) * v[1])) + f(f(m[k + 2]) * v[2]));
    return [row(0), row(3), row(6)];
}

const kToXyz = [0.41239079926595934, 0.357584339383878, 0.1804807884018343, 0.21263900587151027, 0.715168678767756,
    0.07219231536073371, 0.01933081871559182, 0.11919477979462598, 0.9505321522496607];
const kFromXyz = [3.2409699419045226, -1.537383177570094, -0.4986107602930034, -0.9692436362808796, 1.8759675015077202,
    0.04155505740717559, 0.05563007969699366, -0.20397695888897652, 1.0569715142428786];
const kD65ToD50 = [1.0479298208405488, 0.022946793341019088, -0.05019222954313557, 0.029627815688159344,
    0.990434484573249, -0.01707382502938514, -0.009243058152591178, 0.015055144896577895, 0.7518742899580008];
const kD50ToD65 = [0.9554734527042182, -0.023098536874261423, 0.0632593086610217, -0.028369706963208136,
    1.0099954580058226, 0.021041398966943008, 0.012314001688319899, -0.020507696433477912, 1.3303659366080753];
const kOklabToLms = [0.99999999845051981432, 0.39633779217376785678, 0.21580375806075880339, 1.0000000088817607767,
    -0.1055613423236563494, -0.063854174771705903402, 1.0000000546724109177, -0.089484182094965759684, -1.2914855378640917399];
const kLmsToXyz = [1.2268798733741557, -0.5578149965554813, 0.28139105017721583, -0.04057576262431372, 1.1122868293970594,
    -0.07171106666151701, -0.07637294974672142, -0.4214933239627914, 1.5869240244272418];
const kXyzToLms = [0.8190224432164319, 0.3619062562801221, -0.12887378261216414, 0.0329836671980271, 0.9292868468965546,
    0.03614466816999844, 0.048177199566046255, 0.26423952494422764, 0.6335478258136937];
const kLmsToOklab = [0.2104542553, 0.7936177850, -0.0040720468, 1.9779984951, -2.4285922050, 0.4505937099, 0.0259040371,
    0.7827717662, -0.8086757660];
const kP3ToXyz = [0.4865709486482162, 0.26566769316909306, 0.1982172852343625, 0.2289745640697488, 0.6917385218365064,
    0.079286914093745, 0, 0.04511338185890264, 1.043944368900976];
const kA98ToXyz = [0.5766690429101305, 0.1855582379065463, 0.1882286462349947, 0.29734497525053605, 0.6273635662554661,
    0.07529145849399788, 0.02703136138641234, 0.07068885253582723, 0.9913375368376388];
const kRec2020ToXyz = [0.6369580483012914, 0.14461690358620832, 0.1688809751641721, 0.2627002120112671, 0.6779980715188708,
    0.05930171646986196, 0, 0.028072693049087428, 1.060985057710791];
const kProphotoToXyzD50 = [0.7977604896723027, 0.13518583717574031, 0.0313493495815248, 0.2880711282292934, 0.7118432178101014,
    0.00008565396060525902, 0, 0, 0.8251046025104601];
const kWhite = [f(0.3457 / 0.3585), 1, f((1 - 0.3457 - 0.3585) / 0.3585)];
const kKappa = f(24389 / 27), kEpsilon = f(216 / 24389);

function polarToLab(v) {
    const h = f(f(v[2] * Math.PI) / 180);
    return [v[0], f(v[1] * f(Math.cos(h))), f(v[1] * f(Math.sin(h)))];
}

/// The components of a color() function as XYZ D65.
function spaceToXyz(space, v) {
    const power = (e) => v.map((x) => f(Math.sign(x) * Math.pow(Math.abs(x), e)));
    switch (space) {
        case 'srgb': return mul3(kToXyz, v.map(gammaIn));
        case 'srgb-linear': return mul3(kToXyz, v);
        case 'display-p3': return mul3(kP3ToXyz, v.map(gammaIn));
        case 'a98-rgb': return mul3(kA98ToXyz, power(563 / 256));
        case 'rec2020': return mul3(kRec2020ToXyz, v.map((x) => {
            const a = Math.abs(x);
            return f(a < 0.018053968510807 * 4.5 ? x / 4.5 : Math.sign(x) * Math.pow((a + 0.09929682680944) / 1.09929682680944, 1 / 0.45));
        }));
        case 'prophoto-rgb': return mul3(kD50ToD65, mul3(kProphotoToXyzD50, v.map((x) => {
            const a = Math.abs(x);
            return f(a <= 16 / 512 ? x / 16 : Math.sign(x) * Math.pow(a, 1.8));
        })));
        case 'xyz-d50': return mul3(kD50ToD65, v);
        default: return v;
    }
}

/// The reverse of `spaceToXyz`. The matrices are inverted once.
const inverses = new Map();
function inverse(m) {
    let r = inverses.get(m);
    if (r === undefined) {
        const [a, b, c, d, e, g, h, i, k] = m, x = e * k - g * i, y = g * h - d * k, z = d * i - e * h, det = a * x + b * y + c * z;
        r = [x, c * i - b * k, b * g - c * e, y, a * k - c * h, c * d - a * g, z, b * h - a * i, a * e - b * d].map((v) => v / det);
        inverses.set(m, r);
    }
    return r;
}
function xyzToSpace(space, xyz) {
    const signed = (fn) => (x) => f(Math.sign(x) * fn(Math.abs(x)));
    switch (space) {
        case 'srgb-linear': return mul3(kFromXyz, xyz);
        case 'display-p3': return mul3(inverse(kP3ToXyz), xyz).map(gammaOut);
        case 'a98-rgb': return mul3(inverse(kA98ToXyz), xyz).map(signed((a) => Math.pow(a, 256 / 563)));
        case 'rec2020': return mul3(inverse(kRec2020ToXyz), xyz).map(signed((a) => (a > 0.018053968510807 ? 1.09929682680944 * Math.pow(a, 0.45) - 0.09929682680944 : 4.5 * a)));
        case 'prophoto-rgb': return mul3(inverse(kProphotoToXyzD50), mul3(kD65ToD50, xyz)).map(signed((a) => (a >= 1 / 512 ? Math.pow(a, 1 / 1.8) : 16 * a)));
        case 'xyz-d50': return mul3(kD65ToD50, xyz);
        default: return xyz;
    }
}

/// The color as XYZ D65; kind 0, 1 and 3 only.
function toXyz(c) {
    if (c.kind === 3) return spaceToXyz(c.space, c.v);
    if (c.kind === 0) return mul3(kToXyz, [gammaIn(f(c.r / 255)), gammaIn(f(c.g / 255)), gammaIn(f(c.b / 255))]);
    if (c.space[0] === 'o') {
        const lms = mul3(kOklabToLms, c.space === 'oklch' ? polarToLab(c.v) : c.v);
        return mul3(kLmsToXyz, lms.map((v) => f(f(v * v) * v)));
    }
    const lab = c.space === 'lch' ? polarToLab(c.v) : c.v;
    const f1 = f(f(lab[0] + 16) / 116), f0 = f(f(lab[1] / 500) + f1), f2 = f(f1 - f(lab[2] / 200));
    const cube = (v) => f(f(v * v) * v);
    const x = cube(f0) > kEpsilon ? cube(f0) : f(f(f(116 * f0) - 16) / kKappa);
    const y = lab[0] > f(kKappa * kEpsilon) ? cube(f1) : f(lab[0] / kKappa);
    const z = cube(f2) > kEpsilon ? cube(f2) : f(f(f(116 * f2) - 16) / kKappa);
    return mul3(kD50ToD65, [f(x * kWhite[0]), f(y * kWhite[1]), f(z * kWhite[2])]);
}

function xyzToOklab(xyz) {
    return mul3(kLmsToOklab, mul3(kXyzToLms, xyz).map((v) => f(Math.cbrt(v))));
}

function inGamut(v) {
    return v[0] >= 0 && v[0] <= 1 && v[1] >= 0 && v[1] <= 1 && v[2] >= 0 && v[2] <= 1;
}

/// sRGB in 0..1 as 32-bit floats. A color outside sRGB goes through the CSS gamut mapping, as in lightningcss.
function toSrgb(c) {
    if (c.kind === 0) return [f(c.r / 255), f(c.g / 255), f(c.b / 255)];
    if (c.space === 'srgb' && inGamut(c.v)) return c.v;
    const direct = mul3(kFromXyz, toXyz(c)).map(gammaOut);
    if (inGamut(direct)) return direct;
    const lab = c.space === 'oklab' ? c.v : c.space === 'oklch' ? polarToLab(c.v) : xyzToOklab(toXyz(c));
    const l = lab[0], hue = Math.atan2(lab[2], lab[1]);
    if (l >= 0.99999) return [1, 1, 1];
    if (l < 0.00001) return [0, 0, 0];
    let min = 0, max = Math.sqrt(lab[1] * lab[1] + lab[2] * lab[2]), out = direct;
    while (max - min > 0.00001) {
        const chroma = f((min + max) / 2), cur = [l, f(chroma * Math.cos(hue)), f(chroma * Math.sin(hue))];
        out = mul3(kFromXyz, mul3(kLmsToXyz, mul3(kOklabToLms, cur).map((v) => f(f(v * v) * v)))).map(gammaOut);
        if (inGamut(out)) {
            min = chroma;
            continue;
        }
        const clipped = out.map(clamp01), near = xyzToOklab(mul3(kToXyz, clipped.map(gammaIn)));
        if (Math.hypot(near[0] - cur[0], near[1] - cur[1], near[2] - cur[2]) < 0.02) return clipped;
        max = chroma;
    }
    return out;
}

function toRgba(c) {
    if (c.kind === 0) return c;
    const v = toSrgb(c);
    return rgba(unitByte(v[0]), unitByte(v[1]), unitByte(v[2]), unitByte(c.alpha));
}

function toLab(c) {
    if (c.kind === 1 && c.space === 'lab') return c.v;
    if (c.kind === 1 && c.space === 'lch') return polarToLab(c.v);
    const xyz = mul3(kD65ToD50, toXyz(c));
    const fn = (k) => {
        const v = f(xyz[k] / kWhite[k]);
        return v > kEpsilon ? f(Math.cbrt(v)) : f(f(f(kKappa * v) + 16) / 116);
    };
    const f0 = fn(0), f1 = fn(1), f2 = fn(2);
    return [f(f(116 * f1) - 16), f(500 * f(f0 - f1)), f(200 * f(f1 - f2))];
}

function toHsl(c) {
    const [r, g, b] = toSrgb(c);
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = f(f(min + max) / 2), d = f(max - min);
    let h = 0, s = 0;
    if (d !== 0) {
        s = l === 0 || l === 1 ? 0 : f(f(max - l) / Math.min(l, f(1 - l)));
        if (max === r) h = f(f(f(g - b) / d) + (g < b ? 6 : 0));
        else if (max === g) h = f(f(f(b - r) / d) + 2);
        else h = f(f(f(r - g) / d) + 4);
        h = f(h * 60);
    }
    return 'hsl(' + floatText(h) + ', ' + floatText(f(s * 100)) + '%, ' + floatText(f(l * 100)) + '%)';
}

function cube6(v) {
    return v < 48 ? 0 : v < 114 ? 1 : (v - 35) / 40 | 0;
}

/// The nearest color of the 256-color palette, as tmux finds it.
function ansi256(r, g, b) {
    const qr = cube6(r), qg = cube6(g), qb = cube6(b);
    const cr = qr && 55 + 40 * qr, cg = qg && 55 + 40 * qg, cb = qb && 55 + 40 * qb;
    const index = 16 + 36 * qr + 6 * qg + qb;
    if (cr === r && cg === g && cb === b) return index;
    const average = (r + g + b) / 3 | 0, gray = average > 238 ? 23 : (average - 3) / 10 | 0, level = 8 + 10 * gray;
    const dist = (x, y, z) => (x - r) * (x - r) + (y - g) * (y - g) + (z - b) * (z - b);
    return dist(level, level, level) < dist(cr, cg, cb) ? 232 + gray : index;
}

/// How many colors the terminal has, from the environment: 0 none, 1 16, 2 256, 3 16 million.
function colorDepth() {
    const env = process.env, force = env.FORCE_COLOR, term = env.TERM || '';
    if (force !== undefined) return force === '0' || force === 'false' ? 0 : force === '2' ? 2 : force >= '3' && force <= '9' ? 3 : 1;
    if (env.NO_COLOR !== undefined || term === 'dumb') return 0;
    if (env.TMUX !== undefined) return 3;
    if (env.COLORTERM === 'truecolor' || env.COLORTERM === '24bit') return 3;
    const program = env.TERM_PROGRAM;
    if (program === 'iTerm.app' || program === 'WezTerm' || program === 'ghostty' || term === 'xterm-ghostty') return 3;
    if (term.startsWith('xterm-256')) return 2;
    if (env.CI !== undefined || env.COLORTERM !== undefined) return 1;
    return /^screen|^xterm|^vt100|^rxvt|color|ansi|cygwin|linux|konsole/.test(term) ? 1 : 0;
}

function ansi(c, depth) {
    if (depth === 0) return '';
    if (depth === 3) return '\x1b[38;2;' + c.r + ';' + c.g + ';' + c.b + 'm';
    const index = ansi256(c.r, c.g, c.b);
    if (depth === 2) return '\x1b[38;5;' + index + 'm';
    const n = parseInt(k256To16[index - 16], 16);
    return '\x1b[' + (n < 8 ? 30 + n : 82 + n) + 'm';
}

/// A number or part of an array or object as a byte, as Bun clamps it.
function channel(v, name) {
    if (typeof v !== 'number') throw argError('Expected ' + name + " to be a integer for 'color'.");
    return v !== v || v <= 0 ? 0 : v >= 255 ? 255 : Math.trunc(v);
}

function inputColor(input) {
    if (typeof input === 'string') return parseColor(new Css(input));
    if (typeof input === 'number') {
        // Bun reads 0xAARRGGBB through a 64-bit integer; no alpha byte means opaque.
        let n = input !== input || input <= -9223372036854775808 ? 0 : input >= 9223372036854775807 ? 0xffffffff
            : Math.trunc(input) % 4294967296;
        if (n < 0) n += 4294967296;
        return rgba(n >>> 16 & 255, n >>> 8 & 255, n & 255, n >>> 24 || 255);
    }
    if (typeof input === 'symbol') throw new TypeError('Cannot convert a symbol to a string');
    if (input === null || typeof input !== 'object' && typeof input !== 'function') return null;
    if (Array.isArray(input) || ArrayBuffer.isView(input) || input instanceof ArrayBuffer) {
        const n = input instanceof ArrayBuffer ? input.byteLength : input.length;
        if (n !== 3 && n !== 4) throw new Error('Expected array length 3 or 4');
        const r = channel(input[0], '[0]'), g = channel(input[1], '[1]'), b = channel(input[2], '[2]');
        return rgba(r, g, b, n === 4 ? channel(input[3], '[3]') : 255);
    }
    const r = channel(input.r, 'r'), g = channel(input.g, 'g'), b = channel(input.b, 'b'), a = input.a;
    return rgba(r, g, b, typeof a !== 'number' ? 255 : a !== a ? 0 : Math.trunc(clamp01(a) * 255));
}

function color(input, format) {
    if (input === undefined) throw argError("Expected input to be a string, number, or object for 'color'.");
    let fmt = 0;
    if (format !== undefined && format !== null) {
        if (typeof format !== 'string' && !(format instanceof String)) throw argError("Expected format to be a string for 'color'.");
        fmt = kFormats[format];
        if (fmt === undefined) throw argError(kFormatError);
    }
    const c = inputColor(input);
    if (c === null) return null;
    if (fmt === 0) return toCss(c);
    // Only a page has the channels of currentColor, light-dark() and the system colors.
    if (c.kind === 2) return null;
    if (fmt === 5) return toHsl(c);
    if (fmt === 6) {
        const lab = toLab(c);
        return 'lab(' + floatText(lab[0]) + '% ' + floatText(lab[1]) + ' ' + floatText(lab[2]) + ')';
    }
    const v = toRgba(c);
    switch (fmt) {
        case 1: return '#' + hex2(v.r) + hex2(v.g) + hex2(v.b);
        case 2: return ('#' + hex2(v.r) + hex2(v.g) + hex2(v.b)).toUpperCase();
        case 3: return 'rgb(' + v.r + ', ' + v.g + ', ' + v.b + ')';
        case 4: return 'rgba(' + v.r + ', ' + v.g + ', ' + v.b + ', ' + floatText(v.a / 255) + ')';
        case 7: return v.r * 65536 + v.g * 256 + v.b;
        case 8: return [v.r, v.g, v.b];
        case 9: return [v.r, v.g, v.b, v.a];
        case 10: return { r: v.r, g: v.g, b: v.b };
        case 11: return { r: v.r, g: v.g, b: v.b, a: f(v.a / 255) };
        case 12: return ansi(v, colorDepth());
        default: return ansi(v, fmt - 12);
    }
}

module.exports = { sliceAnsi, wrapAnsi, color, textWidth };
