// Bun.markdown as Bun 1.4.5 makes it: CommonMark and GFM blocks and inlines, then three back ends
// (html, render with callbacks, react elements) and a terminal renderer (ansi).
'use strict';

const kEntities = 'AElig:c6,AMP:26,Aacute:c1,Abreve:102,Acirc:c2,Acy:410,Afr:1d504,Agrave:c0,Alpha:391,Amacr:100,And:2a53,Aogon:104,Aopf:1d538,ApplyFunction:2061,Aring:c5,Ascr:1d49c,Assign:2254,Atilde:c3,Auml:c4,Backslash:2216,Barv:2ae7,Barwed:2306,Bcy:411,Because:2235,Bernoullis:212c,Beta:392,Bfr:1d505,Bopf:1d539,Breve:2d8,Bscr:212c,Bumpeq:224e,CHcy:427,COPY:a9,Cacute:106,Cap:22d2,CapitalDifferentialD:2145,Cayleys:212d,Ccaron:10c,Ccedil:c7,Ccirc:108,Cconint:2230,Cdot:10a,Cedilla:b8,CenterDot:b7,Cfr:212d,Chi:3a7,CircleDot:2299,CircleMinus:2296,CirclePlus:2295,CircleTimes:2297,ClockwiseContourIntegral:2232,CloseCurlyDoubleQuote:201d,CloseCurlyQuote:2019,Colon:2237,Colone:2a74,Congruent:2261,Conint:222f,ContourIntegral:222e,Copf:2102,Coproduct:2210,CounterClockwiseContourIntegral:2233,Cross:2a2f,Cscr:1d49e,Cup:22d3,CupCap:224d,DD:2145,DDotrahd:2911,DJcy:402,DScy:405,DZcy:40f,Dagger:2021,Darr:21a1,Dashv:2ae4,Dcaron:10e,Dcy:414,Del:2207,Delta:394,Dfr:1d507,DiacriticalAcute:b4,DiacriticalDot:2d9,DiacriticalDoubleAcute:2dd,DiacriticalGrave:60,DiacriticalTilde:2dc,Diamond:22c4,DifferentialD:2146,Dopf:1d53b,Dot:a8,DotDot:20dc,DotEqual:2250,DoubleContourIntegral:222f,DoubleDot:a8,DoubleDownArrow:21d3,DoubleLeftArrow:21d0,DoubleLeftRightArrow:21d4,DoubleLeftTee:2ae4,DoubleLongLeftArrow:27f8,DoubleLongLeftRightArrow:27fa,DoubleLongRightArrow:27f9,DoubleRightArrow:21d2,DoubleRightTee:22a8,DoubleUpArrow:21d1,DoubleUpDownArrow:21d5,DoubleVerticalBar:2225,DownArrow:2193,DownArrowBar:2913,DownArrowUpArrow:21f5,DownBreve:311,DownLeftRightVector:2950,DownLeftTeeVector:295e,DownLeftVector:21bd,DownLeftVectorBar:2956,DownRightTeeVector:295f,DownRightVector:21c1,DownRightVectorBar:2957,DownTee:22a4,DownTeeArrow:21a7,Downarrow:21d3,Dscr:1d49f,Dstrok:110,ENG:14a,ETH:d0,Eacute:c9,Ecaron:11a,Ecirc:ca,Ecy:42d,Edot:116,Efr:1d508,Egrave:c8,Element:2208,Emacr:112,EmptySmallSquare:25fb,EmptyVerySmallSquare:25ab,Eogon:118,Eopf:1d53c,Epsilon:395,Equal:2a75,EqualTilde:2242,Equilibrium:21cc,Escr:2130,Esim:2a73,Eta:397,Euml:cb,Exists:2203,ExponentialE:2147,Fcy:424,Ffr:1d509,FilledSmallSquare:25fc,FilledVerySmallSquare:25aa,Fopf:1d53d,ForAll:2200,Fouriertrf:2131,Fscr:2131,GJcy:403,GT:3e,Gamma:393,Gammad:3dc,Gbreve:11e,Gcedil:122,Gcirc:11c,Gcy:413,Gdot:120,Gfr:1d50a,Gg:22d9,Gopf:1d53e,GreaterEqual:2265,GreaterEqualLess:22db,GreaterFullEqual:2267,GreaterGreater:2aa2,GreaterLess:2277,GreaterSlantEqual:2a7e,GreaterTilde:2273,Gscr:1d4a2,Gt:226b,HARDcy:42a,Hacek:2c7,Hat:5e,Hcirc:124,Hfr:210c,HilbertSpace:210b,Hopf:210d,HorizontalLine:2500,Hscr:210b,Hstrok:126,HumpDownHump:224e,HumpEqual:224f,IEcy:415,IJlig:132,IOcy:401,Iacute:cd,Icirc:ce,Icy:418,Idot:130,Ifr:2111,Igrave:cc,Im:2111,Imacr:12a,ImaginaryI:2148,Implies:21d2,Int:222c,Integral:222b,Intersection:22c2,InvisibleComma:2063,InvisibleTimes:2062,Iogon:12e,Iopf:1d540,Iota:399,Iscr:2110,Itilde:128,Iukcy:406,Iuml:cf,Jcirc:134,Jcy:419,Jfr:1d50d,Jopf:1d541,Jscr:1d4a5,Jsercy:408,Jukcy:404,KHcy:425,KJcy:40c,Kappa:39a,Kcedil:136,Kcy:41a,Kfr:1d50e,Kopf:1d542,Kscr:1d4a6,LJcy:409,LT:3c,Lacute:139,Lambda:39b,Lang:27ea,Laplacetrf:2112,Larr:219e,Lcaron:13d,Lcedil:13b,Lcy:41b,LeftAngleBracket:27e8,LeftArrow:2190,LeftArrowBar:21e4,LeftArrowRightArrow:21c6,LeftCeiling:2308,LeftDoubleBracket:27e6,LeftDownTeeVector:2961,LeftDownVector:21c3,LeftDownVectorBar:2959,LeftFloor:230a,LeftRightArrow:2194,LeftRightVector:294e,LeftTee:22a3,LeftTeeArrow:21a4,LeftTeeVector:295a,LeftTriangle:22b2,LeftTriangleBar:29cf,LeftTriangleEqual:22b4,LeftUpDownVector:2951,LeftUpTeeVector:2960,LeftUpVector:21bf,LeftUpVectorBar:2958,LeftVector:21bc,LeftVectorBar:2952,Leftarrow:21d0,Leftrightarrow:21d4,LessEqualGreater:22da,LessFullEqual:2266,LessGreater:2276,LessLess:2aa1,LessSlantEqual:2a7d,LessTilde:2272,Lfr:1d50f,Ll:22d8,Lleftarrow:21da,Lmidot:13f,LongLeftArrow:27f5,LongLeftRightArrow:27f7,LongRightArrow:27f6,Longleftarrow:27f8,Longleftrightarrow:27fa,Longrightarrow:27f9,Lopf:1d543,LowerLeftArrow:2199,LowerRightArrow:2198,Lscr:2112,Lsh:21b0,Lstrok:141,Lt:226a,Map:2905,Mcy:41c,MediumSpace:205f,Mellintrf:2133,Mfr:1d510,MinusPlus:2213,Mopf:1d544,Mscr:2133,Mu:39c,NJcy:40a,Nacute:143,Ncaron:147,Ncedil:145,Ncy:41d,NegativeMediumSpace:200b,NegativeThickSpace:200b,NegativeThinSpace:200b,NegativeVeryThinSpace:200b,NestedGreaterGreater:226b,NestedLessLess:226a,NewLine:a,Nfr:1d511,NoBreak:2060,NonBreakingSpace:a0,Nopf:2115,Not:2aec,NotCongruent:2262,NotCupCap:226d,NotDoubleVerticalBar:2226,NotElement:2209,NotEqual:2260,NotEqualTilde:2242.338,NotExists:2204,NotGreater:226f,NotGreaterEqual:2271,NotGreaterFullEqual:2267.338,NotGreaterGreater:226b.338,NotGreaterLess:2279,NotGreaterSlantEqual:2a7e.338,NotGreaterTilde:2275,NotHumpDownHump:224e.338,NotHumpEqual:224f.338,NotLeftTriangle:22ea,NotLeftTriangleBar:29cf.338,NotLeftTriangleEqual:22ec,NotLess:226e,NotLessEqual:2270,NotLessGreater:2278,NotLessLess:226a.338,NotLessSlantEqual:2a7d.338,NotLessTilde:2274,NotNestedGreaterGreater:2aa2.338,NotNestedLessLess:2aa1.338,NotPrecedes:2280,NotPrecedesEqual:2aaf.338,NotPrecedesSlantEqual:22e0,NotReverseElement:220c,NotRightTriangle:22eb,NotRightTriangleBar:29d0.338,NotRightTriangleEqual:22ed,NotSquareSubset:228f.338,NotSquareSubsetEqual:22e2,NotSquareSuperset:2290.338,NotSquareSupersetEqual:22e3,NotSubset:2282.20d2,NotSubsetEqual:2288,NotSucceeds:2281,NotSucceedsEqual:2ab0.338,NotSucceedsSlantEqual:22e1,NotSucceedsTilde:227f.338,NotSuperset:2283.20d2,NotSupersetEqual:2289,NotTilde:2241,NotTildeEqual:2244,NotTildeFullEqual:2247,NotTildeTilde:2249,NotVerticalBar:2224,Nscr:1d4a9,Ntilde:d1,Nu:39d,OElig:152,Oacute:d3,Ocirc:d4,Ocy:41e,Odblac:150,Ofr:1d512,Ograve:d2,Omacr:14c,Omega:3a9,Omicron:39f,Oopf:1d546,OpenCurlyDoubleQuote:201c,OpenCurlyQuote:2018,Or:2a54,Oscr:1d4aa,Oslash:d8,Otilde:d5,Otimes:2a37,Ouml:d6,OverBar:203e,OverBrace:23de,OverBracket:23b4,OverParenthesis:23dc,PartialD:2202,Pcy:41f,Pfr:1d513,Phi:3a6,Pi:3a0,PlusMinus:b1,Poincareplane:210c,Popf:2119,Pr:2abb,Precedes:227a,PrecedesEqual:2aaf,PrecedesSlantEqual:227c,PrecedesTilde:227e,Prime:2033,Product:220f,Proportion:2237,Proportional:221d,Pscr:1d4ab,Psi:3a8,QUOT:22,Qfr:1d514,Qopf:211a,Qscr:1d4ac,RBarr:2910,REG:ae,Racute:154,Rang:27eb,Rarr:21a0,Rarrtl:2916,Rcaron:158,Rcedil:156,Rcy:420,Re:211c,ReverseElement:220b,ReverseEquilibrium:21cb,ReverseUpEquilibrium:296f,Rfr:211c,Rho:3a1,RightAngleBracket:27e9,RightArrow:2192,RightArrowBar:21e5,RightArrowLeftArrow:21c4,RightCeiling:2309,RightDoubleBracket:27e7,RightDownTeeVector:295d,RightDownVector:21c2,RightDownVectorBar:2955,RightFloor:230b,RightTee:22a2,RightTeeArrow:21a6,RightTeeVector:295b,RightTriangle:22b3,RightTriangleBar:29d0,RightTriangleEqual:22b5,RightUpDownVector:294f,RightUpTeeVector:295c,RightUpVector:21be,RightUpVectorBar:2954,RightVector:21c0,RightVectorBar:2953,Rightarrow:21d2,Ropf:211d,RoundImplies:2970,Rrightarrow:21db,Rscr:211b,Rsh:21b1,RuleDelayed:29f4,SHCHcy:429,SHcy:428,SOFTcy:42c,Sacute:15a,Sc:2abc,Scaron:160,Scedil:15e,Scirc:15c,Scy:421,Sfr:1d516,ShortDownArrow:2193,ShortLeftArrow:2190,ShortRightArrow:2192,ShortUpArrow:2191,Sigma:3a3,SmallCircle:2218,Sopf:1d54a,Sqrt:221a,Square:25a1,SquareIntersection:2293,SquareSubset:228f,SquareSubsetEqual:2291,SquareSuperset:2290,SquareSupersetEqual:2292,SquareUnion:2294,Sscr:1d4ae,Star:22c6,Sub:22d0,Subset:22d0,SubsetEqual:2286,Succeeds:227b,SucceedsEqual:2ab0,SucceedsSlantEqual:227d,SucceedsTilde:227f,SuchThat:220b,Sum:2211,Sup:22d1,Superset:2283,SupersetEqual:2287,Supset:22d1,THORN:de,TRADE:2122,TSHcy:40b,TScy:426,Tab:9,Tau:3a4,Tcaron:164,Tcedil:162,Tcy:422,Tfr:1d517,Therefore:2234,Theta:398,ThickSpace:205f.200a,ThinSpace:2009,Tilde:223c,TildeEqual:2243,TildeFullEqual:2245,TildeTilde:2248,Topf:1d54b,TripleDot:20db,Tscr:1d4af,Tstrok:166,Uacute:da,Uarr:219f,Uarrocir:2949,Ubrcy:40e,Ubreve:16c,Ucirc:db,Ucy:423,Udblac:170,Ufr:1d518,Ugrave:d9,Umacr:16a,UnderBar:5f,UnderBrace:23df,UnderBracket:23b5,UnderParenthesis:23dd,Union:22c3,UnionPlus:228e,Uogon:172,Uopf:1d54c,UpArrow:2191,UpArrowBar:2912,UpArrowDownArrow:21c5,UpDownArrow:2195,UpEquilibrium:296e,UpTee:22a5,UpTeeArrow:21a5,Uparrow:21d1,Updownarrow:21d5,UpperLeftArrow:2196,UpperRightArrow:2197,Upsi:3d2,Upsilon:3a5,Uring:16e,Uscr:1d4b0,Utilde:168,Uuml:dc,VDash:22ab,Vbar:2aeb,Vcy:412,Vdash:22a9,Vdashl:2ae6,Vee:22c1,Verbar:2016,Vert:2016,VerticalBar:2223,VerticalLine:7c,VerticalSeparator:2758,VerticalTilde:2240,VeryThinSpace:200a,Vfr:1d519,Vopf:1d54d,Vscr:1d4b1,Vvdash:22aa,Wcirc:174,Wedge:22c0,Wfr:1d51a,Wopf:1d54e,Wscr:1d4b2,Xfr:1d51b,Xi:39e,Xopf:1d54f,Xscr:1d4b3,YAcy:42f,YIcy:407,YUcy:42e,Yacute:dd,Ycirc:176,Ycy:42b,Yfr:1d51c,Yopf:1d550,Yscr:1d4b4,Yuml:178,ZHcy:416,Zacute:179,Zcaron:17d,Zcy:417,Zdot:17b,ZeroWidthSpace:200b,Zeta:396,Zfr:2128,Zopf:2124,Zscr:1d4b5,aacute:e1,abreve:103,ac:223e,acE:223e.333,acd:223f,acirc:e2,acute:b4,acy:430,aelig:e6,af:2061,afr:1d51e,agrave:e0,alefsym:2135,aleph:2135,alpha:3b1,amacr:101,amalg:2a3f,amp:26,and:2227,andand:2a55,andd:2a5c,andslope:2a58,andv:2a5a,ang:2220,ange:29a4,angle:2220,angmsd:2221,angmsdaa:29a8,angmsdab:29a9,angmsdac:29aa,angmsdad:29ab,angmsdae:29ac,angmsdaf:29ad,angmsdag:29ae,angmsdah:29af,angrt:221f,angrtvb:22be,angrtvbd:299d,angsph:2222,angst:c5,angzarr:237c,aogon:105,aopf:1d552,ap:2248,apE:2a70,apacir:2a6f,ape:224a,apid:224b,apos:27,approx:2248,approxeq:224a,aring:e5,ascr:1d4b6,ast:2a,asymp:2248,asympeq:224d,atilde:e3,auml:e4,awconint:2233,awint:2a11,bNot:2aed,backcong:224c,backepsilon:3f6,backprime:2035,backsim:223d,backsimeq:22cd,barvee:22bd,barwed:2305,barwedge:2305,bbrk:23b5,bbrktbrk:23b6,bcong:224c,bcy:431,bdquo:201e,becaus:2235,because:2235,bemptyv:29b0,bepsi:3f6,bernou:212c,beta:3b2,beth:2136,between:226c,bfr:1d51f,bigcap:22c2,bigcirc:25ef,bigcup:22c3,bigodot:2a00,bigoplus:2a01,bigotimes:2a02,bigsqcup:2a06,bigstar:2605,bigtriangledown:25bd,bigtriangleup:25b3,biguplus:2a04,bigvee:22c1,bigwedge:22c0,bkarow:290d,blacklozenge:29eb,blacksquare:25aa,blacktriangle:25b4,blacktriangledown:25be,blacktriangleleft:25c2,blacktriangleright:25b8,blank:2423,blk12:2592,blk14:2591,blk34:2593,block:2588,bne:3d.20e5,bnequiv:2261.20e5,bnot:2310,bopf:1d553,bot:22a5,bottom:22a5,bowtie:22c8,boxDL:2557,boxDR:2554,boxDl:2556,boxDr:2553,boxH:2550,boxHD:2566,boxHU:2569,boxHd:2564,boxHu:2567,boxUL:255d,boxUR:255a,boxUl:255c,boxUr:2559,boxV:2551,boxVH:256c,boxVL:2563,boxVR:2560,boxVh:256b,boxVl:2562,boxVr:255f,boxbox:29c9,boxdL:2555,boxdR:2552,boxdl:2510,boxdr:250c,boxh:2500,boxhD:2565,boxhU:2568,boxhd:252c,boxhu:2534,boxminus:229f,boxplus:229e,boxtimes:22a0,boxuL:255b,boxuR:2558,boxul:2518,boxur:2514,boxv:2502,boxvH:256a,boxvL:2561,boxvR:255e,boxvh:253c,boxvl:2524,boxvr:251c,bprime:2035,breve:2d8,brvbar:a6,bscr:1d4b7,bsemi:204f,bsim:223d,bsime:22cd,bsol:5c,bsolb:29c5,bsolhsub:27c8,bull:2022,bullet:2022,bump:224e,bumpE:2aae,bumpe:224f,bumpeq:224f,cacute:107,cap:2229,capand:2a44,capbrcup:2a49,capcap:2a4b,capcup:2a47,capdot:2a40,caps:2229.fe00,caret:2041,caron:2c7,ccaps:2a4d,ccaron:10d,ccedil:e7,ccirc:109,ccups:2a4c,ccupssm:2a50,cdot:10b,cedil:b8,cemptyv:29b2,cent:a2,centerdot:b7,cfr:1d520,chcy:447,check:2713,checkmark:2713,chi:3c7,cir:25cb,cirE:29c3,circ:2c6,circeq:2257,circlearrowleft:21ba,circlearrowright:21bb,circledR:ae,circledS:24c8,circledast:229b,circledcirc:229a,circleddash:229d,cire:2257,cirfnint:2a10,cirmid:2aef,cirscir:29c2,clubs:2663,clubsuit:2663,colon:3a,colone:2254,coloneq:2254,comma:2c,commat:40,comp:2201,compfn:2218,complement:2201,complexes:2102,cong:2245,congdot:2a6d,conint:222e,copf:1d554,coprod:2210,copy:a9,copysr:2117,crarr:21b5,cross:2717,cscr:1d4b8,csub:2acf,csube:2ad1,csup:2ad0,csupe:2ad2,ctdot:22ef,cudarrl:2938,cudarrr:2935,cuepr:22de,cuesc:22df,cularr:21b6,cularrp:293d,cup:222a,cupbrcap:2a48,cupcap:2a46,cupcup:2a4a,cupdot:228d,cupor:2a45,cups:222a.fe00,curarr:21b7,curarrm:293c,curlyeqprec:22de,curlyeqsucc:22df,curlyvee:22ce,curlywedge:22cf,curren:a4,curvearrowleft:21b6,curvearrowright:21b7,cuvee:22ce,cuwed:22cf,cwconint:2232,cwint:2231,cylcty:232d,dArr:21d3,dHar:2965,dagger:2020,daleth:2138,darr:2193,dash:2010,dashv:22a3,dbkarow:290f,dblac:2dd,dcaron:10f,dcy:434,dd:2146,ddagger:2021,ddarr:21ca,ddotseq:2a77,deg:b0,delta:3b4,demptyv:29b1,dfisht:297f,dfr:1d521,dharl:21c3,dharr:21c2,diam:22c4,diamond:22c4,diamondsuit:2666,diams:2666,die:a8,digamma:3dd,disin:22f2,div:f7,divide:f7,divideontimes:22c7,divonx:22c7,djcy:452,dlcorn:231e,dlcrop:230d,dollar:24,dopf:1d555,dot:2d9,doteq:2250,doteqdot:2251,dotminus:2238,dotplus:2214,dotsquare:22a1,doublebarwedge:2306,downarrow:2193,downdownarrows:21ca,downharpoonleft:21c3,downharpoonright:21c2,drbkarow:2910,drcorn:231f,drcrop:230c,dscr:1d4b9,dscy:455,dsol:29f6,dstrok:111,dtdot:22f1,dtri:25bf,dtrif:25be,duarr:21f5,duhar:296f,dwangle:29a6,dzcy:45f,dzigrarr:27ff,eDDot:2a77,eDot:2251,eacute:e9,easter:2a6e,ecaron:11b,ecir:2256,ecirc:ea,ecolon:2255,ecy:44d,edot:117,ee:2147,efDot:2252,efr:1d522,eg:2a9a,egrave:e8,egs:2a96,egsdot:2a98,el:2a99,elinters:23e7,ell:2113,els:2a95,elsdot:2a97,emacr:113,empty:2205,emptyset:2205,emptyv:2205,emsp:2003,emsp13:2004,emsp14:2005,eng:14b,ensp:2002,eogon:119,eopf:1d556,epar:22d5,eparsl:29e3,eplus:2a71,epsi:3b5,epsilon:3b5,epsiv:3f5,eqcirc:2256,eqcolon:2255,eqsim:2242,eqslantgtr:2a96,eqslantless:2a95,equals:3d,equest:225f,equiv:2261,equivDD:2a78,eqvparsl:29e5,erDot:2253,erarr:2971,escr:212f,esdot:2250,esim:2242,eta:3b7,eth:f0,euml:eb,euro:20ac,excl:21,exist:2203,expectation:2130,exponentiale:2147,fallingdotseq:2252,fcy:444,female:2640,ffilig:fb03,fflig:fb00,ffllig:fb04,ffr:1d523,filig:fb01,fjlig:66.6a,flat:266d,fllig:fb02,fltns:25b1,fnof:192,fopf:1d557,forall:2200,fork:22d4,forkv:2ad9,fpartint:2a0d,frac12:bd,frac13:2153,frac14:bc,frac15:2155,frac16:2159,frac18:215b,frac23:2154,frac25:2156,frac34:be,frac35:2157,frac38:215c,frac45:2158,frac56:215a,frac58:215d,frac78:215e,frasl:2044,frown:2322,fscr:1d4bb,gE:2267,gEl:2a8c,gacute:1f5,gamma:3b3,gammad:3dd,gap:2a86,gbreve:11f,gcirc:11d,gcy:433,gdot:121,ge:2265,gel:22db,geq:2265,geqq:2267,geqslant:2a7e,ges:2a7e,gescc:2aa9,gesdot:2a80,gesdoto:2a82,gesdotol:2a84,gesl:22db.fe00,gesles:2a94,gfr:1d524,gg:226b,ggg:22d9,gimel:2137,gjcy:453,gl:2277,glE:2a92,gla:2aa5,glj:2aa4,gnE:2269,gnap:2a8a,gnapprox:2a8a,gne:2a88,gneq:2a88,gneqq:2269,gnsim:22e7,gopf:1d558,grave:60,gscr:210a,gsim:2273,gsime:2a8e,gsiml:2a90,gt:3e,gtcc:2aa7,gtcir:2a7a,gtdot:22d7,gtlPar:2995,gtquest:2a7c,gtrapprox:2a86,gtrarr:2978,gtrdot:22d7,gtreqless:22db,gtreqqless:2a8c,gtrless:2277,gtrsim:2273,gvertneqq:2269.fe00,gvnE:2269.fe00,hArr:21d4,hairsp:200a,half:bd,hamilt:210b,hardcy:44a,harr:2194,harrcir:2948,harrw:21ad,hbar:210f,hcirc:125,hearts:2665,heartsuit:2665,hellip:2026,hercon:22b9,hfr:1d525,hksearow:2925,hkswarow:2926,hoarr:21ff,homtht:223b,hookleftarrow:21a9,hookrightarrow:21aa,hopf:1d559,horbar:2015,hscr:1d4bd,hslash:210f,hstrok:127,hybull:2043,hyphen:2010,iacute:ed,ic:2063,icirc:ee,icy:438,iecy:435,iexcl:a1,iff:21d4,ifr:1d526,igrave:ec,ii:2148,iiiint:2a0c,iiint:222d,iinfin:29dc,iiota:2129,ijlig:133,imacr:12b,image:2111,imagline:2110,imagpart:2111,imath:131,imof:22b7,imped:1b5,in:2208,incare:2105,infin:221e,infintie:29dd,inodot:131,int:222b,intcal:22ba,integers:2124,intercal:22ba,intlarhk:2a17,intprod:2a3c,iocy:451,iogon:12f,iopf:1d55a,iota:3b9,iprod:2a3c,iquest:bf,iscr:1d4be,isin:2208,isinE:22f9,isindot:22f5,isins:22f4,isinsv:22f3,isinv:2208,it:2062,itilde:129,iukcy:456,iuml:ef,jcirc:135,jcy:439,jfr:1d527,jmath:237,jopf:1d55b,jscr:1d4bf,jsercy:458,jukcy:454,kappa:3ba,kappav:3f0,kcedil:137,kcy:43a,kfr:1d528,kgreen:138,khcy:445,kjcy:45c,kopf:1d55c,kscr:1d4c0,lAarr:21da,lArr:21d0,lAtail:291b,lBarr:290e,lE:2266,lEg:2a8b,lHar:2962,lacute:13a,laemptyv:29b4,lagran:2112,lambda:3bb,lang:27e8,langd:2991,langle:27e8,lap:2a85,laquo:ab,larr:2190,larrb:21e4,larrbfs:291f,larrfs:291d,larrhk:21a9,larrlp:21ab,larrpl:2939,larrsim:2973,larrtl:21a2,lat:2aab,latail:2919,late:2aad,lates:2aad.fe00,lbarr:290c,lbbrk:2772,lbrace:7b,lbrack:5b,lbrke:298b,lbrksld:298f,lbrkslu:298d,lcaron:13e,lcedil:13c,lceil:2308,lcub:7b,lcy:43b,ldca:2936,ldquo:201c,ldquor:201e,ldrdhar:2967,ldrushar:294b,ldsh:21b2,le:2264,leftarrow:2190,leftarrowtail:21a2,leftharpoondown:21bd,leftharpoonup:21bc,leftleftarrows:21c7,leftrightarrow:2194,leftrightarrows:21c6,leftrightharpoons:21cb,leftrightsquigarrow:21ad,leftthreetimes:22cb,leg:22da,leq:2264,leqq:2266,leqslant:2a7d,les:2a7d,lescc:2aa8,lesdot:2a7f,lesdoto:2a81,lesdotor:2a83,lesg:22da.fe00,lesges:2a93,lessapprox:2a85,lessdot:22d6,lesseqgtr:22da,lesseqqgtr:2a8b,lessgtr:2276,lesssim:2272,lfisht:297c,lfloor:230a,lfr:1d529,lg:2276,lgE:2a91,lhard:21bd,lharu:21bc,lharul:296a,lhblk:2584,ljcy:459,ll:226a,llarr:21c7,llcorner:231e,llhard:296b,lltri:25fa,lmidot:140,lmoust:23b0,lmoustache:23b0,lnE:2268,lnap:2a89,lnapprox:2a89,lne:2a87,lneq:2a87,lneqq:2268,lnsim:22e6,loang:27ec,loarr:21fd,lobrk:27e6,longleftarrow:27f5,longleftrightarrow:27f7,longmapsto:27fc,longrightarrow:27f6,looparrowleft:21ab,looparrowright:21ac,lopar:2985,lopf:1d55d,loplus:2a2d,lotimes:2a34,lowast:2217,lowbar:5f,loz:25ca,lozenge:25ca,lozf:29eb,lpar:28,lparlt:2993,lrarr:21c6,lrcorner:231f,lrhar:21cb,lrhard:296d,lrm:200e,lrtri:22bf,lsaquo:2039,lscr:1d4c1,lsh:21b0,lsim:2272,lsime:2a8d,lsimg:2a8f,lsqb:5b,lsquo:2018,lsquor:201a,lstrok:142,lt:3c,ltcc:2aa6,ltcir:2a79,ltdot:22d6,lthree:22cb,ltimes:22c9,ltlarr:2976,ltquest:2a7b,ltrPar:2996,ltri:25c3,ltrie:22b4,ltrif:25c2,lurdshar:294a,luruhar:2966,lvertneqq:2268.fe00,lvnE:2268.fe00,mDDot:223a,macr:af,male:2642,malt:2720,maltese:2720,map:21a6,mapsto:21a6,mapstodown:21a7,mapstoleft:21a4,mapstoup:21a5,marker:25ae,mcomma:2a29,mcy:43c,mdash:2014,measuredangle:2221,mfr:1d52a,mho:2127,micro:b5,mid:2223,midast:2a,midcir:2af0,middot:b7,minus:2212,minusb:229f,minusd:2238,minusdu:2a2a,mlcp:2adb,mldr:2026,mnplus:2213,models:22a7,mopf:1d55e,mp:2213,mscr:1d4c2,mstpos:223e,mu:3bc,multimap:22b8,mumap:22b8,nGg:22d9.338,nGt:226b.20d2,nGtv:226b.338,nLeftarrow:21cd,nLeftrightarrow:21ce,nLl:22d8.338,nLt:226a.20d2,nLtv:226a.338,nRightarrow:21cf,nVDash:22af,nVdash:22ae,nabla:2207,nacute:144,nang:2220.20d2,nap:2249,napE:2a70.338,napid:224b.338,napos:149,napprox:2249,natur:266e,natural:266e,naturals:2115,nbsp:a0,nbump:224e.338,nbumpe:224f.338,ncap:2a43,ncaron:148,ncedil:146,ncong:2247,ncongdot:2a6d.338,ncup:2a42,ncy:43d,ndash:2013,ne:2260,neArr:21d7,nearhk:2924,nearr:2197,nearrow:2197,nedot:2250.338,nequiv:2262,nesear:2928,nesim:2242.338,nexist:2204,nexists:2204,nfr:1d52b,ngE:2267.338,nge:2271,ngeq:2271,ngeqq:2267.338,ngeqslant:2a7e.338,nges:2a7e.338,ngsim:2275,ngt:226f,ngtr:226f,nhArr:21ce,nharr:21ae,nhpar:2af2,ni:220b,nis:22fc,nisd:22fa,niv:220b,njcy:45a,nlArr:21cd,nlE:2266.338,nlarr:219a,nldr:2025,nle:2270,nleftarrow:219a,nleftrightarrow:21ae,nleq:2270,nleqq:2266.338,nleqslant:2a7d.338,nles:2a7d.338,nless:226e,nlsim:2274,nlt:226e,nltri:22ea,nltrie:22ec,nmid:2224,nopf:1d55f,not:ac,notin:2209,notinE:22f9.338,notindot:22f5.338,notinva:2209,notinvb:22f7,notinvc:22f6,notni:220c,notniva:220c,notnivb:22fe,notnivc:22fd,npar:2226,nparallel:2226,nparsl:2afd.20e5,npart:2202.338,npolint:2a14,npr:2280,nprcue:22e0,npre:2aaf.338,nprec:2280,npreceq:2aaf.338,nrArr:21cf,nrarr:219b,nrarrc:2933.338,nrarrw:219d.338,nrightarrow:219b,nrtri:22eb,nrtrie:22ed,nsc:2281,nsccue:22e1,nsce:2ab0.338,nscr:1d4c3,nshortmid:2224,nshortparallel:2226,nsim:2241,nsime:2244,nsimeq:2244,nsmid:2224,nspar:2226,nsqsube:22e2,nsqsupe:22e3,nsub:2284,nsubE:2ac5.338,nsube:2288,nsubset:2282.20d2,nsubseteq:2288,nsubseteqq:2ac5.338,nsucc:2281,nsucceq:2ab0.338,nsup:2285,nsupE:2ac6.338,nsupe:2289,nsupset:2283.20d2,nsupseteq:2289,nsupseteqq:2ac6.338,ntgl:2279,ntilde:f1,ntlg:2278,ntriangleleft:22ea,ntrianglelefteq:22ec,ntriangleright:22eb,ntrianglerighteq:22ed,nu:3bd,num:23,numero:2116,numsp:2007,nvDash:22ad,nvHarr:2904,nvap:224d.20d2,nvdash:22ac,nvge:2265.20d2,nvgt:3e.20d2,nvinfin:29de,nvlArr:2902,nvle:2264.20d2,nvlt:3c.20d2,nvltrie:22b4.20d2,nvrArr:2903,nvrtrie:22b5.20d2,nvsim:223c.20d2,nwArr:21d6,nwarhk:2923,nwarr:2196,nwarrow:2196,nwnear:2927,oS:24c8,oacute:f3,oast:229b,ocir:229a,ocirc:f4,ocy:43e,odash:229d,odblac:151,odiv:2a38,odot:2299,odsold:29bc,oelig:153,ofcir:29bf,ofr:1d52c,ogon:2db,ograve:f2,ogt:29c1,ohbar:29b5,ohm:3a9,oint:222e,olarr:21ba,olcir:29be,olcross:29bb,oline:203e,olt:29c0,omacr:14d,omega:3c9,omicron:3bf,omid:29b6,ominus:2296,oopf:1d560,opar:29b7,operp:29b9,oplus:2295,or:2228,orarr:21bb,ord:2a5d,order:2134,orderof:2134,ordf:aa,ordm:ba,origof:22b6,oror:2a56,orslope:2a57,orv:2a5b,oscr:2134,oslash:f8,osol:2298,otilde:f5,otimes:2297,otimesas:2a36,ouml:f6,ovbar:233d,par:2225,para:b6,parallel:2225,parsim:2af3,parsl:2afd,part:2202,pcy:43f,percnt:25,period:2e,permil:2030,perp:22a5,pertenk:2031,pfr:1d52d,phi:3c6,phiv:3d5,phmmat:2133,phone:260e,pi:3c0,pitchfork:22d4,piv:3d6,planck:210f,planckh:210e,plankv:210f,plus:2b,plusacir:2a23,plusb:229e,pluscir:2a22,plusdo:2214,plusdu:2a25,pluse:2a72,plusmn:b1,plussim:2a26,plustwo:2a27,pm:b1,pointint:2a15,popf:1d561,pound:a3,pr:227a,prE:2ab3,prap:2ab7,prcue:227c,pre:2aaf,prec:227a,precapprox:2ab7,preccurlyeq:227c,preceq:2aaf,precnapprox:2ab9,precneqq:2ab5,precnsim:22e8,precsim:227e,prime:2032,primes:2119,prnE:2ab5,prnap:2ab9,prnsim:22e8,prod:220f,profalar:232e,profline:2312,profsurf:2313,prop:221d,propto:221d,prsim:227e,prurel:22b0,pscr:1d4c5,psi:3c8,puncsp:2008,qfr:1d52e,qint:2a0c,qopf:1d562,qprime:2057,qscr:1d4c6,quaternions:210d,quatint:2a16,quest:3f,questeq:225f,quot:22,rAarr:21db,rArr:21d2,rAtail:291c,rBarr:290f,rHar:2964,race:223d.331,racute:155,radic:221a,raemptyv:29b3,rang:27e9,rangd:2992,range:29a5,rangle:27e9,raquo:bb,rarr:2192,rarrap:2975,rarrb:21e5,rarrbfs:2920,rarrc:2933,rarrfs:291e,rarrhk:21aa,rarrlp:21ac,rarrpl:2945,rarrsim:2974,rarrtl:21a3,rarrw:219d,ratail:291a,ratio:2236,rationals:211a,rbarr:290d,rbbrk:2773,rbrace:7d,rbrack:5d,rbrke:298c,rbrksld:298e,rbrkslu:2990,rcaron:159,rcedil:157,rceil:2309,rcub:7d,rcy:440,rdca:2937,rdldhar:2969,rdquo:201d,rdquor:201d,rdsh:21b3,real:211c,realine:211b,realpart:211c,reals:211d,rect:25ad,reg:ae,rfisht:297d,rfloor:230b,rfr:1d52f,rhard:21c1,rharu:21c0,rharul:296c,rho:3c1,rhov:3f1,rightarrow:2192,rightarrowtail:21a3,rightharpoondown:21c1,rightharpoonup:21c0,rightleftarrows:21c4,rightleftharpoons:21cc,rightrightarrows:21c9,rightsquigarrow:219d,rightthreetimes:22cc,ring:2da,risingdotseq:2253,rlarr:21c4,rlhar:21cc,rlm:200f,rmoust:23b1,rmoustache:23b1,rnmid:2aee,roang:27ed,roarr:21fe,robrk:27e7,ropar:2986,ropf:1d563,roplus:2a2e,rotimes:2a35,rpar:29,rpargt:2994,rppolint:2a12,rrarr:21c9,rsaquo:203a,rscr:1d4c7,rsh:21b1,rsqb:5d,rsquo:2019,rsquor:2019,rthree:22cc,rtimes:22ca,rtri:25b9,rtrie:22b5,rtrif:25b8,rtriltri:29ce,ruluhar:2968,rx:211e,sacute:15b,sbquo:201a,sc:227b,scE:2ab4,scap:2ab8,scaron:161,sccue:227d,sce:2ab0,scedil:15f,scirc:15d,scnE:2ab6,scnap:2aba,scnsim:22e9,scpolint:2a13,scsim:227f,scy:441,sdot:22c5,sdotb:22a1,sdote:2a66,seArr:21d8,searhk:2925,searr:2198,searrow:2198,sect:a7,semi:3b,seswar:2929,setminus:2216,setmn:2216,sext:2736,sfr:1d530,sfrown:2322,sharp:266f,shchcy:449,shcy:448,shortmid:2223,shortparallel:2225,shy:ad,sigma:3c3,sigmaf:3c2,sigmav:3c2,sim:223c,simdot:2a6a,sime:2243,simeq:2243,simg:2a9e,simgE:2aa0,siml:2a9d,simlE:2a9f,simne:2246,simplus:2a24,simrarr:2972,slarr:2190,smallsetminus:2216,smashp:2a33,smeparsl:29e4,smid:2223,smile:2323,smt:2aaa,smte:2aac,smtes:2aac.fe00,softcy:44c,sol:2f,solb:29c4,solbar:233f,sopf:1d564,spades:2660,spadesuit:2660,spar:2225,sqcap:2293,sqcaps:2293.fe00,sqcup:2294,sqcups:2294.fe00,sqsub:228f,sqsube:2291,sqsubset:228f,sqsubseteq:2291,sqsup:2290,sqsupe:2292,sqsupset:2290,sqsupseteq:2292,squ:25a1,square:25a1,squarf:25aa,squf:25aa,srarr:2192,sscr:1d4c8,ssetmn:2216,ssmile:2323,sstarf:22c6,star:2606,starf:2605,straightepsilon:3f5,straightphi:3d5,strns:af,sub:2282,subE:2ac5,subdot:2abd,sube:2286,subedot:2ac3,submult:2ac1,subnE:2acb,subne:228a,subplus:2abf,subrarr:2979,subset:2282,subseteq:2286,subseteqq:2ac5,subsetneq:228a,subsetneqq:2acb,subsim:2ac7,subsub:2ad5,subsup:2ad3,succ:227b,succapprox:2ab8,succcurlyeq:227d,succeq:2ab0,succnapprox:2aba,succneqq:2ab6,succnsim:22e9,succsim:227f,sum:2211,sung:266a,sup:2283,sup1:b9,sup2:b2,sup3:b3,supE:2ac6,supdot:2abe,supdsub:2ad8,supe:2287,supedot:2ac4,suphsol:27c9,suphsub:2ad7,suplarr:297b,supmult:2ac2,supnE:2acc,supne:228b,supplus:2ac0,supset:2283,supseteq:2287,supseteqq:2ac6,supsetneq:228b,supsetneqq:2acc,supsim:2ac8,supsub:2ad4,supsup:2ad6,swArr:21d9,swarhk:2926,swarr:2199,swarrow:2199,swnwar:292a,szlig:df,target:2316,tau:3c4,tbrk:23b4,tcaron:165,tcedil:163,tcy:442,tdot:20db,telrec:2315,tfr:1d531,there4:2234,therefore:2234,theta:3b8,thetasym:3d1,thetav:3d1,thickapprox:2248,thicksim:223c,thinsp:2009,thkap:2248,thksim:223c,thorn:fe,tilde:2dc,times:d7,timesb:22a0,timesbar:2a31,timesd:2a30,tint:222d,toea:2928,top:22a4,topbot:2336,topcir:2af1,topf:1d565,topfork:2ada,tosa:2929,tprime:2034,trade:2122,triangle:25b5,triangledown:25bf,triangleleft:25c3,trianglelefteq:22b4,triangleq:225c,triangleright:25b9,trianglerighteq:22b5,tridot:25ec,trie:225c,triminus:2a3a,triplus:2a39,trisb:29cd,tritime:2a3b,trpezium:23e2,tscr:1d4c9,tscy:446,tshcy:45b,tstrok:167,twixt:226c,twoheadleftarrow:219e,twoheadrightarrow:21a0,uArr:21d1,uHar:2963,uacute:fa,uarr:2191,ubrcy:45e,ubreve:16d,ucirc:fb,ucy:443,udarr:21c5,udblac:171,udhar:296e,ufisht:297e,ufr:1d532,ugrave:f9,uharl:21bf,uharr:21be,uhblk:2580,ulcorn:231c,ulcorner:231c,ulcrop:230f,ultri:25f8,umacr:16b,uml:a8,uogon:173,uopf:1d566,uparrow:2191,updownarrow:2195,upharpoonleft:21bf,upharpoonright:21be,uplus:228e,upsi:3c5,upsih:3d2,upsilon:3c5,upuparrows:21c8,urcorn:231d,urcorner:231d,urcrop:230e,uring:16f,urtri:25f9,uscr:1d4ca,utdot:22f0,utilde:169,utri:25b5,utrif:25b4,uuarr:21c8,uuml:fc,uwangle:29a7,vArr:21d5,vBar:2ae8,vBarv:2ae9,vDash:22a8,vangrt:299c,varepsilon:3f5,varkappa:3f0,varnothing:2205,varphi:3d5,varpi:3d6,varpropto:221d,varr:2195,varrho:3f1,varsigma:3c2,varsubsetneq:228a.fe00,varsubsetneqq:2acb.fe00,varsupsetneq:228b.fe00,varsupsetneqq:2acc.fe00,vartheta:3d1,vartriangleleft:22b2,vartriangleright:22b3,vcy:432,vdash:22a2,vee:2228,veebar:22bb,veeeq:225a,vellip:22ee,verbar:7c,vert:7c,vfr:1d533,vltri:22b2,vnsub:2282.20d2,vnsup:2283.20d2,vopf:1d567,vprop:221d,vrtri:22b3,vscr:1d4cb,vsubnE:2acb.fe00,vsubne:228a.fe00,vsupnE:2acc.fe00,vsupne:228b.fe00,vzigzag:299a,wcirc:175,wedbar:2a5f,wedge:2227,wedgeq:2259,weierp:2118,wfr:1d534,wopf:1d568,wp:2118,wr:2240,wreath:2240,wscr:1d4cc,xcap:22c2,xcirc:25ef,xcup:22c3,xdtri:25bd,xfr:1d535,xhArr:27fa,xharr:27f7,xi:3be,xlArr:27f8,xlarr:27f5,xmap:27fc,xnis:22fb,xodot:2a00,xopf:1d569,xoplus:2a01,xotime:2a02,xrArr:27f9,xrarr:27f6,xscr:1d4cd,xsqcup:2a06,xuplus:2a04,xutri:25b3,xvee:22c1,xwedge:22c0,yacute:fd,yacy:44f,ycirc:177,ycy:44b,yen:a5,yfr:1d536,yicy:457,yopf:1d56a,yscr:1d4ce,yucy:44e,yuml:ff,zacute:17a,zcaron:17e,zcy:437,zdot:17c,zeetrf:2128,zeta:3b6,zfr:1d537,zhcy:436,zigrarr:21dd,zopf:1d56b,zscr:1d4cf,zwj:200d,zwnj:200c';
let entityMap = null;

const kReplacement = String.fromCharCode(0xFFFD);

/// The text of a named entity (without '&' and ';'), or undefined.
function namedEntity(name) {
    if (entityMap === null) {
        entityMap = new Map();
        for (const item of kEntities.split(',')) {
            const i = item.indexOf(':');
            entityMap.set(item.slice(0, i), String.fromCodePoint(...item.slice(i + 1).split('.').map((h) => parseInt(h, 16))));
        }
    }
    return entityMap.get(name);
}

function numericEntity(cp) {
    return cp === 0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF) ? kReplacement : String.fromCodePoint(cp);
}

const reEntity = /&(?:#[xX]([0-9a-fA-F]{1,6})|#([0-9]{1,7})|([A-Za-z][A-Za-z0-9]{1,31}));/y;
const reUnescape = /\\([!-\/:-@\[-\x60{-~])|&(?:#[xX]([0-9a-fA-F]{1,6})|#([0-9]{1,7})|([A-Za-z][A-Za-z0-9]{1,31}));/g;

/// Resolves backslash escapes and entities, as link destinations, titles and info strings need.
function unescapeString(s) {
    if (s.indexOf('\\') < 0 && s.indexOf('&') < 0) return s;
    return s.replace(reUnescape, (m, esc, hex, dec, name) => {
        if (esc !== undefined) return esc;
        if (hex !== undefined) return numericEntity(parseInt(hex, 16));
        if (dec !== undefined) return numericEntity(parseInt(dec, 10));
        const e = namedEntity(name);
        return e === undefined ? m : e;
    });
}

function normalizeRef(label) {
    return label.slice(1, -1).replace(/[ \t\r\n]+/g, ' ').replace(/^ | $/g, '').toLowerCase().toUpperCase();
}

// ---- Options ----

/// A boolean option. Bun also reads the snake_case name.
function truthy(o, camel, snake, def) {
    let v = o[camel];
    if (v === undefined) v = o[snake];
    return v === undefined ? def : Boolean(v);
}

/// The parser flags from a Bun.markdown options object. Bun 1.4.5 accepts underline, latexMath,
/// hardSoftBreaks and collapseWhitespace but they change nothing, so they are not read here.
function parseOptions(o) {
    if (o === null || (typeof o !== 'object' && typeof o !== 'function')) o = {};
    const opt = {
        tables: truthy(o, 'tables', 'tables', true),
        strikethrough: truthy(o, 'strikethrough', 'strikethrough', true),
        tasklists: truthy(o, 'tasklists', 'tasklists', true),
        wikiLinks: truthy(o, 'wikiLinks', 'wiki_links', false),
        permissiveAtx: truthy(o, 'permissiveAtxHeaders', 'permissive_atx_headers', false),
        noIndentedCode: truthy(o, 'noIndentedCodeBlocks', 'no_indented_code_blocks', false),
        noHtmlBlocks: truthy(o, 'noHtmlBlocks', 'no_html_blocks', false),
        noHtmlSpans: truthy(o, 'noHtmlSpans', 'no_html_spans', false),
        tagFilter: truthy(o, 'tagFilter', 'tag_filter', false),
        autoUrl: false, autoWww: false, autoEmail: false,
        headingIds: false, headingLinks: false,
    };
    const a = o.autolinks;
    if (a === true) opt.autoUrl = opt.autoWww = opt.autoEmail = true;
    else if (a !== null && typeof a === 'object') {
        opt.autoUrl = Boolean(a.url);
        opt.autoWww = Boolean(a.www);
        opt.autoEmail = Boolean(a.email);
    }
    const h = o.headings;
    if (h === true) opt.headingIds = opt.headingLinks = true;
    else if (h !== null && typeof h === 'object') {
        opt.headingIds = Boolean(h.ids);
        opt.headingLinks = Boolean(h.autolink);
    }
    return opt;
}

/// The markdown source as a string. Buffers decode as UTF-8, whatever their element size.
function toSource(input) {
    let s;
    if (typeof input === 'string') s = input;
    else if (input instanceof String) s = String(input);
    else if (ArrayBuffer.isView(input)) s = new TextDecoder().decode(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    else if (input instanceof ArrayBuffer || (typeof SharedArrayBuffer === 'function' && input instanceof SharedArrayBuffer)) s = new TextDecoder().decode(new Uint8Array(input));
    else {
        const e = new TypeError('Expected a string or buffer to render');
        e.code = 'ERR_INVALID_ARG_TYPE';
        throw e;
    }
    return s.isWellFormed() ? s : s.toWellFormed();
}

// ---- Blocks ----

const T_DOC = 0, T_QUOTE = 1, T_LIST = 2, T_ITEM = 3, T_PARA = 4, T_HEADING = 5, T_CODE = 6, T_HTML = 7, T_HR = 8, T_TABLE = 9;

class Block {
    constructor(t, parent) {
        this.t = t;
        this.parent = parent;
        this.c = t <= T_ITEM ? [] : null;      // child blocks
        this.lines = t === T_PARA || t === T_CODE || t === T_HTML ? [] : null;
        this.s = '';                           // inline source (paragraph, heading), info string (code)
        this.open = true;
        this.level = 0;                        // heading level, HTML block kind, list start
        this.fenced = false;
        this.fenceChar = 0;                    // also the bullet or delimiter character of a list
        this.fenceLen = 0;
        this.fenceOff = 0;
        this.ordered = false;
        this.tight = true;
        this.padding = 0;
        this.markerOffset = 0;
        this.startLine = 0;
        this.task = undefined;                 // true or false for a task list item
        this.align = null;                     // table column alignments
        this.rows = null;                      // table rows, the header first
    }
}

const reHtmlOpen = [
    null,
    /^<(?:script|pre|textarea|style)(?:[ \t]|>|$)/i,
    /^<!--/,
    /^<[?]/,
    /^<![A-Za-z]/,
    /^<!\[CDATA\[/,
    /^<[/]?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[123456]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[ \t]|[/]?[>]|$)/i,
    /^(?:<[A-Za-z][A-Za-z0-9-]*(?:[ \t]+[a-zA-Z_:][a-zA-Z0-9:._-]*(?:[ \t]*=[ \t]*(?:[^"'=<>\x60\x00-\x20]+|'[^']*'|"[^"]*"))?)*[ \t]*\/?>|<\/[A-Za-z][A-Za-z0-9-]*[ \t]*[>])[ \t]*$/,
];
const reHtmlClose = [null, /<\/(?:script|pre|textarea|style)>/i, /-->/, /\?>/, />/, /\]\]>/];
const reThematicBreak = /^(?:\*[ \t]*){3,}$|^(?:_[ \t]*){3,}$|^(?:-[ \t]*){3,}$/;
const reOrderedMarker = /^(\d{1,9})([.)])/;
const reAtx = /^#{1,6}(?:[ \t]+|$)/;
const reAtxPermissive = /^#{1,6}(?!#)[ \t]*/;
const reCodeFence = /^\x60{3,}(?!.*\x60)|^~{3,}/;
const reClosingFence = /^(?:\x60{3,}|~{3,})(?=[ \t]*$)/;
const reSetext = /^(?:=+|-+)[ \t]*$/;
const reTableDelim = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const reTask = /\[([ xX])\](?=[ \t]|$)/y;

/// Removes spaces and tabs at both ends. Bun does not treat other Unicode spaces as blank.
function trimBlank(s) {
    let a = 0, b = s.length, c;
    while (a < b && ((c = s.charCodeAt(a)) === 32 || c === 9)) a++;
    while (b > a && ((c = s.charCodeAt(b - 1)) === 32 || c === 9)) b--;
    return a === 0 && b === s.length ? s : s.slice(a, b);
}

/// The cells of a table row: split at each '|' that has no backslash, outer pipes dropped.
function splitRow(line) {
    let s = trimBlank(line);
    const cells = [];
    if (s === '|') return cells;
    if (s.charCodeAt(0) === 124) s = s.slice(1);
    let start = 0, i = 0;
    const n = s.length;
    for (; i < n; i++) {
        const c = s.charCodeAt(i);
        if (c === 92) i++;
        else if (c === 124) {
            cells.push(trimBlank(s.slice(start, i)));
            start = i + 1;
        }
    }
    if (start < n || cells.length === 0) cells.push(trimBlank(s.slice(start)));
    return cells;
}

/// Parses the block structure. Returns the document block; refs receives the link reference definitions.
function parseBlocks(src, opt, refs) {
    const codeIndent = opt.noIndentedCode ? Infinity : 4;
    const doc = new Block(T_DOC, null);
    let tip = doc, oldtip = doc, lastMatched = doc, allClosed = true;
    let line = '', offset = 0, column = 0, nns = 0, nnsCol = 0, indent = 0, indented = false, blank = false;
    let partialTab = false, lineNo = 0;
    let loosening = false, loosenList = null, firstStart = false;   // the last line was a loosening blank line

    function findNns() {
        let i = offset, cols = column;
        const n = line.length;
        for (; i < n; i++) {
            const c = line.charCodeAt(i);
            if (c === 32) cols++;
            else if (c === 9) cols += 4 - (cols & 3);
            else break;
        }
        blank = i >= n;
        nns = i;
        nnsCol = cols;
        indent = cols - column;
        indented = indent >= codeIndent;
    }

    function advNns() {
        offset = nns;
        column = nnsCol;
        partialTab = false;
    }

    function advance(count, columns) {
        const n = line.length;
        while (count > 0 && offset < n) {
            if (line.charCodeAt(offset) === 9) {
                const toTab = 4 - (column & 3);
                if (columns) {
                    partialTab = toTab > count;
                    const adv = partialTab ? count : toTab;
                    column += adv;
                    if (!partialTab) offset++;
                    count -= adv;
                } else {
                    partialTab = false;
                    column += toTab;
                    offset++;
                    count--;
                }
            } else {
                partialTab = false;
                offset++;
                column++;
                count--;
            }
        }
    }

    function finalize(b) {
        b.open = false;
        tip = b.parent;
        const t = b.t;
        if (t === T_PARA) {
            if (b.lines[0] === '') b.lines.shift();
            let s = b.lines.length === 1 ? b.lines[0] : b.lines.join('\n');
            b.lines = null;
            if (s.charCodeAt(0) === 91) {
                let n;
                while (s.charCodeAt(0) === 91 && (n = parseReference(s, refs, false))) s = s.slice(n);
            }
            if (s.length === 0) b.parent.c.splice(b.parent.c.indexOf(b), 1);
            else b.s = s;
        } else if (t === T_CODE) {
            if (!b.fenced) {
                const l = b.lines;
                while (l.length && !/[^ \t]/.test(l[l.length - 1])) l.pop();
            }
        }
    }

    function closeUnmatched() {
        if (!allClosed) {
            while (oldtip !== lastMatched) {
                const p = oldtip.parent;
                finalize(oldtip);
                oldtip = p;
            }
            allClosed = true;
        }
    }

    function addChild(t) {
        for (;;) {
            const tt = tip.t;
            if (tt === T_LIST ? t === T_ITEM : (tt <= T_ITEM && t !== T_ITEM)) break;
            finalize(tip);
        }
        const b = new Block(t, tip);
        tip.c.push(b);
        tip = b;
        return b;
    }

    /// Adds the rest of the line to a code or HTML block. Bun writes the indentation as spaces.
    function addLine() {
        let i = offset, cols = column;
        for (; i < line.length; i++) {
            const c = line.charCodeAt(i);
            if (c === 32) cols++;
            else if (c === 9) cols += 4 - (cols & 3);
            else break;
        }
        tip.lines.push(i === offset ? line.slice(i) : ' '.repeat(cols - column) + line.slice(i));
    }

    /// Tries each block start at the next non-space. 0: none, 1: container, 2: leaf, 3: task item (text follows),
    /// 4: leaf that used the whole line.
    function tryStart(container) {
        const c = line.charCodeAt(nns);
        if (!indented) {
            if (c === 62) {
                advNns();
                advance(1, false);
                const d = line.charCodeAt(offset);
                if (d === 32 || d === 9) advance(1, true);
                closeUnmatched();
                addChild(T_QUOTE);
                return 1;
            }
            if (c === 35) {
                const m = (opt.permissiveAtx ? reAtxPermissive : reAtx).exec(line.slice(nns));
                if (m) {
                    advNns();
                    closeUnmatched();
                    const b = addChild(T_HEADING);
                    let level = 0;
                    while (line.charCodeAt(nns + level) === 35) level++;
                    b.level = level;
                    b.s = trimBlank(line.slice(nns + m[0].length).replace(opt.permissiveAtx ? /#+[ \t]*$/ : /(?:^|[ \t]+)#+[ \t]*$/, ''));
                    offset = line.length;
                    return 2;
                }
            } else if (c === 96 || c === 126) {
                const m = reCodeFence.exec(line.slice(nns));
                if (m) {
                    closeUnmatched();
                    const b = addChild(T_CODE);
                    b.fenced = true;
                    b.fenceLen = m[0].length;
                    b.fenceChar = c;
                    b.fenceOff = indent;
                    b.s = trimBlank(line.slice(nns + b.fenceLen));
                    return 4;
                }
            } else if (c === 60 && !opt.noHtmlBlocks) {
                const s = line.slice(nns);
                for (let k = 1; k <= 7; k++) {
                    if (reHtmlOpen[k].test(s) &&
                        (k < 7 || (container.t !== T_PARA && !(!allClosed && !blank && tip.t === T_PARA)))) {
                        closeUnmatched();
                        addChild(T_HTML).level = k;
                        return 2;
                    }
                }
            }
            if (container.t === T_PARA) {
                if ((c === 61 || c === 45) && reSetext.test(line.slice(nns))) {
                    closeUnmatched();
                    // Bun lets a definition before a setext heading replace an earlier one.
                    let s = container.lines.join('\n'), n;
                    while (s.charCodeAt(0) === 91 && (n = parseReference(s, refs, true))) s = s.slice(n);
                    if (s.length > 0) {
                        container.t = T_HEADING;
                        container.level = c === 61 ? 1 : 2;
                        container.s = s;
                        container.lines = null;
                        offset = line.length;
                        return 2;
                    }
                    container.lines = [];
                }
                if (opt.tables && (c === 124 || c === 58 || c === 45) && container.lines.length && startTable(container)) return 4;
            }
            if ((c === 42 || c === 45 || c === 95) && reThematicBreak.test(line.slice(nns))) {
                closeUnmatched();
                addChild(T_HR);
                offset = line.length;
                return 2;
            }
        }
        if (indent < codeIndent && (c === 42 || c === 43 || c === 45 || (c >= 48 && c <= 57))) {
            const r = listItem(container, c);
            if (r) return r;
        }
        if (indented && tip.t !== T_PARA && !blank) {
            advance(4, true);
            closeUnmatched();
            addChild(T_CODE);
            return 2;
        }
        return 0;
    }

    function startTable(para) {
        const s = line.slice(nns);
        // A list item start wins over a delimiter row.
        if (!reTableDelim.test(s) || /^-[ \t]+[^ \t]/.test(s)) return false;
        const cols = splitRow(s);
        const head = splitRow(para.lines[para.lines.length - 1]);
        if (head.length !== cols.length) return false;
        closeUnmatched();
        para.lines.pop();
        if (para.lines.length === 0) {
            para.parent.c.pop();
            tip = para.parent;
        } else finalize(para);
        const b = addChild(T_TABLE);
        b.align = cols.map((x) => {
            const l = x.charCodeAt(0) === 58, r = x.charCodeAt(x.length - 1) === 58;
            return l ? (r ? 'center' : 'left') : (r ? 'right' : undefined);
        });
        b.rows = [head];
        return true;
    }

    function listItem(container, c) {
        let markerLen = 1, start = 0, ordered = false, delim = c;
        if (c >= 48) {
            const m = reOrderedMarker.exec(line.slice(nns, nns + 11));
            if (!m || (container.t === T_PARA && m[1] !== '1')) return 0;
            ordered = true;
            start = parseInt(m[1], 10);
            delim = m[2].charCodeAt(0);
            markerLen = m[0].length;
        }
        const after = nns + markerLen;
        if (after < line.length) {
            const d = line.charCodeAt(after);
            if (d !== 32 && d !== 9) return 0;
        }
        if (container.t === T_PARA && !/[^ \t]/.test(line.slice(after))) return 0;
        const markerOffset = indent;
        advNns();
        advance(markerLen, true);
        const startCol = column, startOff = offset;
        let d;
        do {
            advance(1, true);
            d = line.charCodeAt(offset);
        } while ((column - startCol < 5 || codeIndent !== 4) && (d === 32 || d === 9));
        const blankItem = offset >= line.length;
        const spaces = column - startCol;
        let padding;
        if ((spaces >= 5 && codeIndent === 4) || spaces < 1 || blankItem) {
            padding = markerLen + 1;
            column = startCol;
            offset = startOff;
            partialTab = false;
            d = line.charCodeAt(offset);
            if (d === 32 || d === 9) advance(1, true);
        } else padding = markerLen + spaces;
        closeUnmatched();
        if (tip.t === T_LIST && tip.ordered === ordered && tip.fenceChar === delim) {
            if (loosening && firstStart) loosenList = tip;
        } else {
            const l = addChild(T_LIST);
            l.ordered = ordered;
            l.fenceChar = delim;
            l.level = start;
        }
        const item = addChild(T_ITEM);
        item.markerOffset = markerOffset;
        item.padding = padding;
        item.startLine = lineNo;
        if (opt.tasklists && line.charCodeAt(offset) === 91 && !partialTab) {
            reTask.lastIndex = offset;
            const m = reTask.exec(line);
            if (m) {
                item.task = m[1] !== ' ';
                offset += 3;
                column += 3;
                findNns();
                return 3;
            }
        }
        return 1;
    }

    function incorporate(ln) {
        line = ln;
        offset = 0;
        column = 0;
        blank = false;
        partialTab = false;
        lineNo++;
        oldtip = tip;
        const wasHtml = tip.t === T_HTML;
        let emptyItem = false;
        let container = doc;
        for (;;) {
            const cc = container.c;
            if (cc === null || cc.length === 0) break;
            const last = cc[cc.length - 1];
            if (!last.open) break;
            container = last;
            findNns();
            let fail = false;
            switch (container.t) {
                case T_QUOTE:
                    if (!indented && line.charCodeAt(nns) === 62) {
                        advNns();
                        advance(1, false);
                        const d = line.charCodeAt(offset);
                        if (d === 32 || d === 9) advance(1, true);
                    } else fail = true;
                    break;
                case T_ITEM:
                    if (blank) {
                        // An item that starts with two blank lines ends, but the blank line still loosens.
                        if (container.c.length === 0 && container.startLine === lineNo - 1) fail = emptyItem = true;
                        else advance(Math.min(indent, container.markerOffset + container.padding), true);
                    } else if (indent >= container.markerOffset + container.padding) {
                        advance(container.markerOffset + container.padding, true);
                    } else fail = true;
                    break;
                case T_LIST:
                    break;
                case T_PARA:
                case T_TABLE:
                    fail = blank;
                    break;
                case T_CODE:
                    if (container.fenced) {
                        if (indent <= 3 && line.charCodeAt(nns) === container.fenceChar) {
                            const m = reClosingFence.exec(line.slice(nns));
                            if (m && m[0].length >= container.fenceLen) {
                                finalize(container);
                                loosening = false;
                                return;
                            }
                        }
                        let i = container.fenceOff;
                        while (i > 0) {
                            const d = line.charCodeAt(offset);
                            if (d !== 32 && d !== 9) break;
                            advance(1, true);
                            i--;
                        }
                    } else if (indent >= 4) advance(4, true);
                    else if (blank) advNns();
                    else fail = true;
                    break;
                case T_HTML:
                    fail = blank && container.level >= 6;
                    break;
                default:
                    fail = true;
            }
            if (fail) {
                container = container.parent;
                break;
            }
        }
        allClosed = container === oldtip;
        lastMatched = container;
        let leaf = container.t === T_CODE || container.t === T_HTML;
        let started = false;
        if (loosening) {
            let b = container;
            while (b.t !== T_ITEM && b.t !== T_QUOTE && b.t !== T_DOC) b = b.parent;
            loosenList = b.t === T_ITEM ? b.parent : null;
            firstStart = true;
        }
        while (!leaf) {
            findNns();
            if (blank) {
                advNns();
                break;
            }
            const r = tryStart(container);
            firstStart = false;
            if (r === 0) {
                advNns();
                break;
            }
            started = true;
            if (r === 4) {
                if (loosening && loosenList !== null) loosenList.tight = false;
                loosening = false;
                return;
            }
            container = tip;
            if (r === 3) {
                // The text after a task mark always starts a paragraph, so the next line can continue it.
                if (blank) {
                    addChild(T_PARA).lines.push('');
                    loosening = false;
                    return;
                }
                break;
            }
            leaf = r === 2;
        }
        if (!allClosed && !blank && tip.t === T_PARA) {
            tip.lines.push(line.slice(offset));
            loosening = false;
            return;
        }
        if (loosening && !blank && loosenList !== null) loosenList.tight = false;
        closeUnmatched();
        const t = container.t;
        const cc = container.c;
        if (blank) {
            // A blank line loosens a list when its innermost open container is a list item
            // and no code or HTML block takes the line.
            let b = container;
            while (b.c !== null && b.c.length && b.c[b.c.length - 1].open && b.c[b.c.length - 1].t !== T_QUOTE) b = b.c[b.c.length - 1];
            if (b.t === T_CODE || b.t === T_HTML || wasHtml) loosening = false;
            else {
                const inList = b.t === T_LIST;
                while (b.t !== T_ITEM && b.t !== T_QUOTE && b.t !== T_DOC) b = b.parent;
                loosening = (b.t === T_ITEM && !started) || emptyItem || inList;
            }
        } else loosening = false;
        if (t === T_CODE) addLine();
        else if (t === T_HTML) {
            addLine();
            if (container.level <= 5 && reHtmlClose[container.level].test(line.slice(offset))) finalize(container);
        } else if (t === T_PARA) container.lines.push(line.slice(offset));
        else if (t === T_TABLE) container.rows.push(splitRow(line.slice(offset)));
        else if (!blank && offset < line.length) {
            addChild(T_PARA);
            advNns();
            tip.lines.push(line.slice(offset));
        }
    }

    const lines = src.indexOf('\r') < 0 ? src.split('\n') : src.split(/\r\n|\n|\r/);
    let count = lines.length;
    if (count && lines[count - 1] === '') count--;
    for (let i = 0; i < count; i++) incorporate(lines[i]);
    while (tip) finalize(tip);
    return doc;
}

// ---- Inlines ----

const I_CODE = 1, I_HTML = 2, I_BR = 3, I_SOFT = 4, I_EM = 5, I_STRONG = 6, I_DEL = 7, I_LINK = 8, I_IMAGE = 9, I_WIKI = 10, I_NUL = 11;

const reAutolink = /<([A-Za-z][A-Za-z0-9.+-]{1,31}:[^<>\x00-\x20]*)>/y;
const reEmailAutolink = /<([a-zA-Z0-9.!#$%&'*+\/=?^_\x60{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)>/y;
const reHtmlTag = /<(?:[A-Za-z][A-Za-z0-9-]*(?:[ \t\n]+[a-zA-Z_:][a-zA-Z0-9:._-]*(?:[ \t\n]*=[ \t\n]*(?:[^"'=<>\x60\x00-\x20]+|'[^']*'|"[^"]*"))?)*[ \t\n]*\/?>|\/[A-Za-z][A-Za-z0-9-]*[ \t\n]*>|!-->|!--->|!--[\s\S]*?-->|\?[\s\S]*?\?>|![A-Za-z]+[^>]*>|!\[CDATA\[[\s\S]*?\]\]>)/y;
const reUnicodePunct = /[\p{P}\p{S}]/u;

function isAsciiPunct(c) {
    return (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126);
}

function isAlnum(c) {
    return (c >= 48 && c <= 57) || (c >= 97 && c <= 122) || (c >= 65 && c <= 90);
}

const kUrlStart = [0, 47, 63, 35];
const kUrlDelim = [46, 47, 38, 0];
const kUrlAllowed = ['.-_', '/.-_+%*~', '&.-+_=()%*~', '.-+_%*~'];

function isAsciiSpace(c) {
    return c === 32 || (c >= 9 && c <= 13);
}

function isWhitespace(c) {
    return c === 32 || (c >= 9 && c <= 13) || c === 0xA0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200A) ||
        c === 0x202F || c === 0x205F || c === 0x3000;
}

function isPunct(c) {
    return c < 128 ? isAsciiPunct(c) : reUnicodePunct.test(String.fromCodePoint(c));
}

let rEnd = 0;   // the end offset that linkDest and linkTitle report

function spnl(s, p) {
    let c;
    while ((c = s.charCodeAt(p)) === 32 || c === 9) p++;
    if (c === 10) {
        p++;
        while ((c = s.charCodeAt(p)) === 32 || c === 9) p++;
    }
    return p;
}

function linkDest(s, p) {
    const n = s.length;
    if (s.charCodeAt(p) === 60) {
        for (let i = p + 1; i < n; i++) {
            const c = s.charCodeAt(i);
            if (c === 62) {
                rEnd = i + 1;
                return s.slice(p + 1, i);
            }
            if (c === 60 || c === 10) return null;
            if (c === 92 && isAsciiPunct(s.charCodeAt(i + 1))) i++;
        }
        return null;
    }
    let i = p, depth = 0;
    for (; i < n; i++) {
        const c = s.charCodeAt(i);
        if (c === 92 && isAsciiPunct(s.charCodeAt(i + 1))) i++;
        else if (c === 40) {
            if (++depth > 32) return null;
        } else if (c === 41) {
            if (depth === 0) break;
            depth--;
        } else if (c <= 32 || c === 127) break;
    }
    if (depth !== 0) return null;
    rEnd = i;
    return s.slice(p, i);
}

function linkTitle(s, p) {
    const open = s.charCodeAt(p);
    if (open !== 34 && open !== 39 && open !== 40) return null;
    const close = open === 40 ? 41 : open;
    for (let i = p + 1; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c === close) {
            rEnd = i + 1;
            return s.slice(p + 1, i);
        }
        if (c === 92) i++;
        else if (c === 40 && open === 40) return null;
    }
    return null;
}

/// The length of the link label at p, brackets included, or 0.
function linkLabel(s, p) {
    if (s.charCodeAt(p) !== 91) return 0;
    const max = Math.min(s.length, p + 1002);
    for (let i = p + 1; i < max; i++) {
        const c = s.charCodeAt(i);
        if (c === 93) return i - p + 1;
        if (c === 91) return 0;
        if (c === 92) i++;
    }
    return 0;
}

function lineEnd(s, p) {
    let c;
    while ((c = s.charCodeAt(p)) === 32 || c === 9) p++;
    if (p >= s.length) return p;
    return c === 10 ? p + 1 : -1;
}

/// Reads one link reference definition at the start of s. Returns its length, or 0.
function parseReference(s, refs, setext) {
    const ll = linkLabel(s, 0);
    if (ll === 0 || s.charCodeAt(ll) !== 58) return 0;
    let p = spnl(s, ll + 1);
    const dest = linkDest(s, p);
    if (dest === null || rEnd === p) return 0;
    p = rEnd;
    let title = null, end = -1;
    const q = spnl(s, p);
    if (q !== p) title = linkTitle(s, q);
    if (title !== null) {
        end = lineEnd(s, rEnd);
        if (end < 0) title = null;
    }
    if (title === null) {
        end = lineEnd(s, p);
        if (end < 0) return 0;
    }
    const label = normalizeRef(s.slice(0, ll));
    if (label === '') return 0;
    // In Bun a definition before a setext heading wins over one in a plain paragraph.
    const old = refs.get(label);
    if (old === undefined || (setext && !old.setext)) refs.set(label, { d: dest, t: title === null ? undefined : title, setext });
    return end;
}

function mk(k, s) {
    return { k, s, c: null, t: undefined, p: '', prev: null, next: null, o: -1, u: 0 };
}

// Link destinations and titles stay as written; only the HTML output resolves their escapes.

/// Makes the inline parser of one document. It returns an array for a source string: a string is one text
/// chunk, an object is a span, a break or raw HTML.
function makeInlineParser(refs, opt) {
    const auto = opt.autoUrl || opt.autoWww || opt.autoEmail;
    const reSpecial = new RegExp('[\\\\\x60<&\\[\\]*_\n\0!' + (opt.strikethrough ? '~' : '') + (auto ? ':@.' : '') + ']', 'g');
    let s = '', n = 0, pos = 0, textStart = 0, head = null, tail = null, delims = null, brackets = null;
    let missLen = null;   // backtick run lengths that have no closer
    let tentative = null; // autolinks that need a resolved emphasis mark at one side
    let pending = null;   // the tentative autolink that waits for the delimiter run after it
    let banned = null;    // positions where an autolink failed; the text is parsed again without them
    let failed = null;
    let tailDest = '', tailTitle;

    function append(node) {
        node.prev = tail;
        tail.next = node;
        tail = node;
        return node;
    }

    function flush(end) {
        if (end > textStart) append(mk(0, s.slice(textStart, end))).o = textStart;
    }

    /// Moves the nodes between two nodes into an array.
    function take(after, end) {
        const out = [];
        let x = after.next;
        while (x !== end) {
            const nx = x.next;
            if (x.k === 0) {
                if (x.s.length) out.push(x.s);
            } else {
                x.prev = x.next = null;
                out.push(x);
            }
            x = nx;
        }
        after.next = end;
        if (end !== null) end.prev = after;
        else tail = after;
        return out;
    }

    function removeDelim(d) {
        if (d.prev !== null) d.prev.next = d.next;
        if (d.next === null) delims = d.prev;
        else d.next.prev = d.prev;
    }

    function processEmphasis(bottom) {
        if (delims === bottom) return;
        const ob = [bottom, bottom, bottom, bottom, bottom, bottom, bottom, bottom, bottom, bottom, bottom, bottom, bottom, bottom];
        let closer = delims;
        while (closer !== null && closer.prev !== bottom) closer = closer.prev;
        while (closer !== null) {
            if (!closer.canClose) {
                closer = closer.next;
                continue;
            }
            const cc = closer.cc;
            const idx = cc === 126 ? 11 + closer.orig : (cc === 95 ? 6 : 0) + (closer.canOpen ? 3 : 0) + closer.orig % 3;
            let opener = closer.prev, found = false;
            while (opener !== null && opener !== bottom && opener !== ob[idx]) {
                if (opener.cc === cc && opener.canOpen) {
                    if (cc === 126) found = opener.orig === closer.orig;
                    else found = !((closer.canOpen || opener.canClose) && closer.orig % 3 !== 0 && (opener.orig + closer.orig) % 3 === 0);
                    if (found) break;
                }
                opener = opener.prev;
            }
            if (found) {
                const use = cc === 126 ? closer.n : (closer.n >= 2 && opener.n >= 2 ? 2 : 1);
                opener.n -= use;
                closer.n -= use;
                const on = opener.node, cn = closer.node;
                on.s = on.s.slice(use);
                cn.s = cn.s.slice(use);
                on.u |= 1;
                cn.u |= 2;
                const node = mk(cc === 126 ? I_DEL : use === 1 ? I_EM : I_STRONG, '');
                node.c = take(on, cn);
                node.prev = on;
                node.next = cn;
                on.next = node;
                cn.prev = node;
                opener.next = closer;
                closer.prev = opener;
                if (opener.n === 0) removeDelim(opener);
                if (closer.n === 0) {
                    const nx = closer.next;
                    removeDelim(closer);
                    closer = nx;
                }
            } else {
                ob[idx] = closer.prev;
                const nx = closer.next;
                if (!closer.canOpen) removeDelim(closer);
                closer = nx;
            }
        }
        delims = bottom;
        if (bottom !== null) bottom.next = null;
    }

    function delimRun(cc) {
        let e = pos + 1;
        while (s.charCodeAt(e) === cc) e++;
        const len = e - pos;
        if (cc === 126 && len > 2) {
            pos = e;
            return;
        }
        let before = 10, after = 10;
        if (pos > 0) {
            before = s.charCodeAt(pos - 1);
            if (before >= 0xDC00 && before <= 0xDFFF && pos > 1) before = s.codePointAt(pos - 2);
        }
        if (e < n) after = s.codePointAt(e);
        const wsAfter = isWhitespace(after), wsBefore = isWhitespace(before);
        const pAfter = isPunct(after), pBefore = isPunct(before);
        const left = !wsAfter && (!pAfter || wsBefore || pBefore);
        const right = !wsBefore && (!pBefore || wsAfter || pAfter);
        let canOpen = left, canClose = right;
        if (cc === 95) {
            canOpen = left && (!right || pBefore);
            canClose = right && (!left || pAfter);
        }
        flush(pos);
        const node = append(mk(0, s.slice(pos, e)));
        node.o = pos;
        if (pending !== null && pending.end === pos) pending.rd = node;
        if (canOpen || canClose) {
            const d = { cc, n: len, orig: len, node, prev: delims, next: null, canOpen, canClose };
            if (delims !== null) delims.next = d;
            delims = d;
        }
        pos = textStart = e;
    }

    /// Adds the text node of '[' (after a '!' node for an image) and remembers it as a possible opener.
    /// Bun makes no permissive autolink inside a link or an image.
    function unlink(a) {
        for (const x of a) {
            if (typeof x === 'string') continue;
            if (x.u === 4) (failed || (failed = [])).push(x.o);
            else if (x.c !== null) unlink(x.c);
        }
    }

    function pushBracket(index, image) {
        flush(pos);
        const bang = image ? append(mk(0, '!')) : null;
        const node = append(mk(0, '['));
        if (brackets !== null) brackets.after = true;
        brackets = { node, bang, prev: brackets, prevDelim: delims, index, image, active: true, after: false };
        pos = textStart = index + 1;
    }

    /// Reads '(destination "title")' at p. Returns the end offset or -1; sets tailDest and tailTitle.
    function inlineTail(p) {
        if (s.charCodeAt(p) !== 40) return -1;
        p = spnl(s, p + 1);
        const d = linkDest(s, p);
        if (d === null) return -1;
        p = rEnd;
        tailTitle = undefined;
        const q = spnl(s, p);
        if (q > p) {
            const t = linkTitle(s, q);
            if (t !== null) {
                tailTitle = t;
                p = spnl(s, rEnd);
            } else p = q;
        }
        if (s.charCodeAt(p) !== 41) return -1;
        tailDest = d;
        return p + 1;
    }

    function closeBracket() {
        const opener = brackets;
        if (opener === null) {
            pos++;
            return;
        }
        if (!opener.active) {
            brackets = opener.prev;
            pos++;
            return;
        }
        const start = pos + 1;
        let p = inlineTail(start), dest = null, title, matched = p >= 0;
        if (matched) {
            dest = tailDest;
            title = tailTitle;
        } else {
            // Bun makes no shortcut link before a '[' that starts no label.
            const next = s.charCodeAt(start) === 91;
            const ll = next ? linkLabel(s, start) : 0;
            let label = null;
            if (ll > 2) label = s.slice(start, start + ll);
            else if (!opener.after && (!next || ll === 2)) label = s.slice(opener.index, start);
            p = start + ll;
            if (label !== null) {
                const ref = refs.get(normalizeRef(label));
                if (ref !== undefined) {
                    dest = ref.d;
                    title = ref.t;
                    matched = true;
                }
            }
        }
        if (!matched) {
            brackets = opener.prev;
            pos++;
            return;
        }
        flush(pos);
        processEmphasis(opener.prevDelim);
        const node = opener.node;
        node.c = take(node, null);
        if (auto) unlink(node.c);
        node.k = opener.image ? I_IMAGE : I_LINK;
        if (opener.image) opener.bang.s = '';
        node.s = dest;
        node.t = title;
        brackets = opener.prev;
        if (!opener.image) {
            for (let b = brackets; b !== null; b = b.prev) if (!b.image) b.active = false;
        }
        pos = textStart = p;
    }

    /// Reads a wiki link at pos ('[[target]]' or '[[target|label]]'). Returns false when there is none.
    function wikiLink(bang) {
        let depth = 0, i = pos + 2, pipe = -1;
        for (; i < n; i++) {
            const c = s.charCodeAt(i);
            if (c === 91) depth++;
            else if (c === 93) {
                if (depth === 0) break;
                depth--;
            } else if (c === 124 && pipe < 0 && depth === 0) pipe = i;
        }
        if (i >= n || s.charCodeAt(i + 1) !== 93) return false;
        const target = s.slice(pos + 2, pipe < 0 ? i : pipe);
        if (target.indexOf('\n') >= 0 || target.length > 100) return false;
        // An image with a link tail after ']]' wins over the wiki link.
        if (bang && (inlineTail(i + 2) >= 0 || (linkLabel(s, i + 2) > 2 && refs.has(normalizeRef(s.slice(i + 2, i + 2 + linkLabel(s, i + 2))))))) return false;
        if (bang) {
            flush(pos - 1);
            append(mk(0, '!'));
        } else flush(pos);
        const end = i + 2;
        const node = mk(I_WIKI, target);
        node.c = parse(pipe < 0 ? target : s.slice(pipe + 1, i));
        append(node);
        pos = textStart = end;
        return true;
    }

    function parse(str, ban = null) {
        const saved = [s, n, pos, textStart, head, tail, delims, brackets, missLen, tentative, pending, banned, failed];
        banned = ban;
        failed = null;
        s = str;
        n = s.length;
        pos = textStart = 0;
        head = tail = mk(-1, '');
        delims = brackets = missLen = tentative = pending = null;
        while (pos < n) {
            reSpecial.lastIndex = pos;
            if (!reSpecial.test(s)) break;
            pos = reSpecial.lastIndex - 1;
            const c = s.charCodeAt(pos);
            switch (c) {
                case 10: {
                    let e = pos;
                    while (e > textStart && s.charCodeAt(e - 1) === 32) e--;
                    const hard = pos - e >= 2;
                    if (hard) {
                        let d;
                        while (e > textStart && ((d = s.charCodeAt(e - 1)) === 32 || d === 9)) e--;
                    }
                    flush(hard ? e : pos);
                    append(mk(hard ? I_BR : I_SOFT, ''));
                    pos++;
                    let d;
                    while ((d = s.charCodeAt(pos)) === 32 || d === 9) pos++;
                    textStart = pos;
                    break;
                }
                case 92: {
                    const d = s.charCodeAt(pos + 1);
                    if (d === 10) {
                        flush(pos);
                        append(mk(I_BR, ''));
                        pos += 2;
                        let x;
                        while ((x = s.charCodeAt(pos)) === 32 || x === 9) pos++;
                        textStart = pos;
                    } else if (isAsciiPunct(d)) {
                        flush(pos);
                        append(mk(0, s[pos + 1]));
                        pos += 2;
                        textStart = pos;
                    } else pos++;
                    break;
                }
                case 96: {
                    let e = pos + 1;
                    while (s.charCodeAt(e) === 96) e++;
                    const len = e - pos;
                    let found = -1;
                    if (missLen === null || !missLen.has(len)) {
                        let i = e;
                        while ((i = s.indexOf('\x60', i)) !== -1) {
                            let j = i + 1;
                            while (s.charCodeAt(j) === 96) j++;
                            if (j - i === len) {
                                found = i;
                                break;
                            }
                            i = j;
                        }
                        if (found < 0) (missLen || (missLen = new Set())).add(len);
                    }
                    flush(pos);
                    if (found < 0) {
                        append(mk(0, s.slice(pos, e)));
                        pos = textStart = e;
                        break;
                    }
                    let code = s.slice(e, found);
                    const f = code.charCodeAt(0), l = code.charCodeAt(code.length - 1);
                    if ((f === 32 || f === 10) && (l === 32 || l === 10) && /[^ \n]/.test(code)) code = code.slice(1, -1);
                    append(mk(I_CODE, code));
                    pos = textStart = found + len;
                    break;
                }
                case 60: {
                    let m;
                    if (opt.noHtmlSpans) {
                        pos++;
                        break;
                    }
                    reAutolink.lastIndex = pos;
                    if ((m = reAutolink.exec(s)) !== null) {
                        flush(pos);
                        const node = append(mk(I_LINK, m[1]));
                        node.c = [m[1]];
                        node.u = 8;
                        pos = textStart = reAutolink.lastIndex;
                        break;
                    }
                    reHtmlTag.lastIndex = pos;
                    if (reHtmlTag.test(s)) {
                        flush(pos);
                        append(mk(I_HTML, s.slice(pos, reHtmlTag.lastIndex)));
                        pos = textStart = reHtmlTag.lastIndex;
                        break;
                    }
                    reEmailAutolink.lastIndex = pos;
                    if ((m = reEmailAutolink.exec(s)) !== null) {
                        flush(pos);
                        const node = append(mk(I_LINK, m[1]));
                        node.c = [m[1]];
                        node.p = 'mailto:';
                        node.u = 8;
                        pos = textStart = reEmailAutolink.lastIndex;
                    } else pos++;
                    break;
                }
                case 38: {
                    reEntity.lastIndex = pos;
                    const m = reEntity.exec(s);
                    let e;
                    if (m !== null) {
                        e = m[1] !== undefined ? numericEntity(parseInt(m[1], 16)) :
                            m[2] !== undefined ? numericEntity(parseInt(m[2], 10)) : namedEntity(m[3]);
                    }
                    if (e === undefined) pos++;
                    else {
                        flush(pos);
                        append(mk(0, e));
                        pos = textStart = reEntity.lastIndex;
                    }
                    break;
                }
                case 42: case 95: case 126:
                    delimRun(c);
                    break;
                case 91:
                    if (opt.wikiLinks && s.charCodeAt(pos + 1) === 91 && wikiLink(false)) break;
                    pushBracket(pos, false);
                    break;
                case 33:
                    if (s.charCodeAt(pos + 1) !== 91) pos++;
                    else if (opt.wikiLinks && s.charCodeAt(pos + 2) === 91) {
                        pos++;
                        if (wikiLink(true)) break;
                        pos--;
                        pushBracket(pos + 1, true);
                    } else pushBracket(pos + 1, true);
                    break;
                case 93:
                    closeBracket();
                    break;
                case 0:
                    flush(pos);
                    append(mk(I_NUL, ''));
                    pos = textStart = pos + 1;
                    break;
                default:
                    if (!autolink(c)) pos++;
            }
        }
        flush(n);
        processEmphasis(null);
        if (tentative !== null) {
            for (const t of tentative) {
                if ((t.ld !== null && t.ld.u === 0) || (t.needRight && (t.rd === null || t.rd.u === 0))) (failed || (failed = [])).push(t.node.o);
            }
        }
        const out = take(head, null);
        const again = failed === null ? null : banned === null ? new Set(failed) : new Set([...banned, ...failed]);
        [s, n, pos, textStart, head, tail, delims, brackets, missLen, tentative, pending, banned, failed] = saved;
        return again === null ? out : parse(str, again);
    }

    function isEntity(p) {
        reEntity.lastIndex = p;
        const m = reEntity.exec(s);
        return m !== null && (m[3] === undefined || namedEntity(m[3]) !== undefined);
    }

    /// Tries a permissive autolink at ':' (URL), '.' (www) or '@' (email). The rules are those of md4c.
    function autolink(c) {
        if (banned !== null && banned.has(pos)) return false;
        let lineBeg = s.lastIndexOf('\n', pos) + 1;
        while (s.charCodeAt(lineBeg) === 32 || s.charCodeAt(lineBeg) === 9) lineBeg++;
        let lineEnd = s.indexOf('\n', pos);
        if (lineEnd < 0) lineEnd = n;
        let beg = pos, end = pos + 1, prefix = '';
        if (c === 58) {
            if (!opt.autoUrl || s.charCodeAt(pos + 1) !== 47 || s.charCodeAt(pos + 2) !== 47) return false;
            const scheme = s.slice(Math.max(0, pos - 5), pos).toLowerCase();
            if (scheme === 'https') beg = pos - 5;
            else if (scheme.endsWith('http')) beg = pos - 4;
            else if (scheme.endsWith('ftp')) beg = pos - 3;
            else return false;
            end = pos + 3;
        } else if (c === 46) {
            if (!opt.autoWww || pos < 3 || !s.startsWith('www', pos - 3)) return false;
            beg = pos - 3;
            prefix = 'http://';
        } else {
            if (!opt.autoEmail) return false;
            while (beg > lineBeg) {
                if (isAlnum(s.charCodeAt(beg - 1))) beg--;
                else if (beg >= lineBeg + 2 && isAlnum(s.charCodeAt(beg - 2)) && '.-_+'.indexOf(s[beg - 1]) >= 0 && isAlnum(s.charCodeAt(beg))) beg--;
                else break;
            }
            if (beg === pos) return false;
            prefix = 'mailto:';
        }
        if (beg < lineBeg) return false;
        let ld = null;
        if (beg > lineBeg) {
            const b = s.charCodeAt(beg - 1);
            if (b === 42 || b === 95 || b === 126) {
                // Only a delimiter run that ends just before the link can make the left side valid.
                let d = tail;
                while (d !== head && d.o >= beg) d = d.prev;
                if (d === head || d.k !== 0 || d.o < 0 || d.o + d.s.length !== beg || beg > textStart) return false;
                ld = d;
            } else if (!(isAsciiSpace(b) || b === 40 || b === 123 || b === 91)) return false;
        }
        for (let i = 0; i < 4; i++) {
            const start = kUrlStart[i], allowed = kUrlAllowed[i];
            let components = 0, open = 0;
            if (start !== 0) {
                if (end >= lineEnd || s.charCodeAt(end) !== start) continue;
                if (i >= 2 && (end + 1 >= lineEnd || !isAlnum(s.charCodeAt(end + 1)))) continue;
                end++;
            }
            while (end < lineEnd) {
                const d = s.charCodeAt(end);
                if (isAlnum(d)) {
                    if (components === 0) components = 1;
                    end++;
                } else if (d === 38 && isEntity(end)) break;
                else if (allowed.indexOf(s[end]) >= 0 &&
                    ((end > lineBeg && (isAlnum(s.charCodeAt(end - 1)) || s.charCodeAt(end - 1) === 41 || allowed.indexOf(s[end - 1]) >= 0)) || d === 40) &&
                    ((end + 1 < lineEnd && (isAlnum(s.charCodeAt(end + 1)) || s.charCodeAt(end + 1) === 40 || allowed.indexOf(s[end + 1]) >= 0)) || d === 41)) {
                    if (d === kUrlDelim[i]) components++;
                    if (d === 40) open++;
                    else if (d === 41) {
                        if (open <= 0) break;
                        open--;
                    }
                    end++;
                } else break;
            }
            if (i === 1 && end < lineEnd && s.charCodeAt(end) === 47) end++;
            if (components < (i === 0 ? (c === 46 ? 1 : 2) : i === 1 ? 0 : 1)) return false;
            if (c === 64) break;
        }
        let needRight = false;
        if (end < lineEnd) {
            const d = s.charCodeAt(end);
            // A delimiter run that the link cuts in two is never a resolved mark.
            if (d === 42 || d === 95 || d === 126) {
                if (s.charCodeAt(end - 1) === d) return false;
                needRight = true;
            }
            else if (!(isAsciiSpace(d) || ')}].!?,;&<'.indexOf(s[end]) >= 0)) return false;
        }
        // Bun leaves text that is already written (before a '_' in an email user name) in place.
        flush(beg);
        const text = s.slice(beg, end);
        const node = append(mk(I_LINK, text));
        node.c = [text];
        node.p = prefix;
        node.u = 4;
        node.o = pos;
        if (ld !== null || needRight) {
            const t = { node, ld, rd: null, needRight, end };
            (tentative || (tentative = [])).push(t);
            if (needRight) pending = t;
        }
        pos = textStart = end;
        return true;
    }

    return parse;
}

// ---- Output helpers ----

const reHtmlSpecial = /[&<>"]/;
const reHtmlSpecialAll = /[&<>"]/g;
const reUrlSafe = /^[A-Za-z0-9!#$%()*+,\-.\/:;=?@_~]*$/;
const reUrlUnsafe = /[^A-Za-z0-9!#$%()*+,\-.\/:;=?@_~]/gu;
const reFilteredTag = /<(?=\/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)(?:[\s\/>]|$))/gi;

function escapeChar(c) {
    return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;';
}

function escapeHtml(s) {
    return reHtmlSpecial.test(s) ? s.replace(reHtmlSpecialAll, escapeChar) : s;
}

function escapeUrlChar(c) {
    if (c === '&') return '&amp;';
    if (c === "'") return '&#x27;';
    const code = c.charCodeAt(0);
    return code < 128 ? '%' + (code < 16 ? '0' : '') + code.toString(16).toUpperCase() : encodeURIComponent(c);
}

function escapeUrl(s) {
    return reUrlSafe.test(s) ? s : s.replace(reUrlUnsafe, escapeUrlChar);
}

function trimEnd(s) {
    const c = s.charCodeAt(s.length - 1);
    return c === 32 || c === 9 ? s.replace(/[ \t]+$/, '') : s;
}

/// The text of inline nodes without markup: image alt text and the source of heading ids.
/// brk is the text of a line break; a heading id has no raw HTML.
function plainText(a, forSlug, brk) {
    let out = '';
    for (const x of a) {
        if (typeof x === 'string') out += x;
        else if (x.k === I_CODE) out += forSlug || brk !== ' ' ? x.s : x.s.replace(/\n/g, ' ');
        else if (x.c !== null) out += plainText(x.c, forSlug, brk);
        else if (x.k === I_SOFT || x.k === I_BR) out += brk;
        else if (x.k === I_HTML && !forSlug) out += x.s;
        else if (x.k === I_NUL) out += kReplacement;
    }
    return out;
}

/// The heading id of Bun: ASCII letters and digits in lower case, runs of spaces and '-' as one '-',
/// every other character dropped; a repeated id gets '-1', '-2' and so on.
function slugOf(text, seen) {
    let out = '', dash = false;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if ((c >= 48 && c <= 57) || (c >= 97 && c <= 122) || (c >= 65 && c <= 90)) {
            if (dash && out.length) out += '-';
            dash = false;
            out += c <= 90 && c >= 65 ? String.fromCharCode(c + 32) : text[i];
        } else if (c === 32 || c === 45) dash = true;
    }
    const count = seen.get(out);
    seen.set(out, count === undefined ? 1 : count + 1);
    return count === undefined ? out : out + '-' + count;
}

/// The first word of a code fence info string. Only the HTML output resolves its escapes.
function language(info) {
    return info.length === 0 ? '' : /^[^ \t]+/.exec(info)[0];
}

function cellSource(cell) {
    return cell.indexOf('\\|') < 0 ? cell : cell.replace(/\\\|/g, '|');
}

// ---- HTML ----

function renderHtml(doc, parse, opt) {
    let out = '';
    const slugs = new Map();

    function raw(s) {
        return opt.tagFilter ? s.replace(reFilteredTag, '&lt;') : s;
    }

    function inlines(a) {
        for (let i = 0; i < a.length; i++) {
            const x = a[i];
            if (typeof x === 'string') {
                out += escapeHtml(x);
                continue;
            }
            switch (x.k) {
                case I_CODE: out += '<code>' + escapeHtml(x.s.indexOf('\n') < 0 ? x.s : x.s.replace(/\n/g, ' ')) + '</code>'; break;
                case I_HTML: out += raw(x.s); break;
                case I_BR: out += '<br />\n'; break;
                case I_SOFT: out += '\n'; break;
                case I_EM: out += '<em>'; inlines(x.c); out += '</em>'; break;
                case I_STRONG: out += '<strong>'; inlines(x.c); out += '</strong>'; break;
                case I_DEL: out += '<del>'; inlines(x.c); out += '</del>'; break;
                case I_LINK:
                    out += '<a href="' + escapeUrl(x.u ? x.p + x.s : unescapeString(x.s)) + '"';
                    if (x.t !== undefined) out += ' title="' + escapeHtml(unescapeString(x.t)) + '"';
                    out += '>';
                    inlines(x.c);
                    out += '</a>';
                    break;
                case I_IMAGE:
                    out += '<img src="' + escapeUrl(unescapeString(x.s)) + '" alt="' + escapeHtml(plainText(x.c, false, ' ')) + '"';
                    if (x.t !== undefined) out += ' title="' + escapeHtml(unescapeString(x.t)) + '"';
                    out += ' />';
                    break;
                case I_WIKI:
                    out += '<x-wikilink data-target="' + escapeHtml(x.s) + '">';
                    inlines(x.c);
                    out += '</x-wikilink>';
                    break;
                case I_NUL: out += kReplacement; break;
            }
        }
    }

    // True when the output does not end with a line break. Reading the last character of out
    // would flatten the string each time.
    let open = false;

    function cr() {
        if (open) {
            out += '\n';
            open = false;
        }
    }

    function row(cells, align, tag) {
        out += '<tr>';
        for (let i = 0; i < align.length; i++) {
            out += align[i] === undefined ? '<' + tag + '>' : '<' + tag + ' align="' + align[i] + '">';
            if (i < cells.length && cells[i].length) inlines(parse(cellSource(cells[i])));
            out += '</' + tag + '>';
        }
        out += '</tr>\n';
    }

    function block(b, tight) {
        switch (b.t) {
            case T_PARA:
                if (tight) {
                    inlines(parse(trimEnd(b.s)));
                    open = true;
                } else {
                    cr();
                    out += '<p>';
                    inlines(parse(trimEnd(b.s)));
                    out += '</p>\n';
                }
                break;
            case T_HEADING: {
                const a = parse(trimEnd(b.s));
                cr();
                if (opt.headingIds) {
                    const id = slugOf(plainText(a, true, ' '), slugs);
                    out += '<h' + b.level + ' id="' + id + '">';
                    if (opt.headingLinks) {
                        out += '<a href="#' + id + '">';
                        inlines(a);
                        out += '</a>';
                    } else inlines(a);
                } else {
                    out += '<h' + b.level + '>';
                    inlines(a);
                }
                out += '</h' + b.level + '>\n';
                break;
            }
            case T_CODE: {
                cr();
                const lang = unescapeString(language(b.s));
                out += lang.length ? '<pre><code class="language-' + escapeHtml(lang) + '">' : '<pre><code>';
                const l = b.lines;
                for (let i = 0; i < l.length; i++) out += escapeHtml(l[i]) + '\n';
                out += '</code></pre>\n';
                break;
            }
            case T_HTML:
                cr();
                out += raw(b.lines.join('\n')) + '\n';
                break;
            case T_HR:
                cr();
                out += '<hr />\n';
                break;
            case T_QUOTE:
                cr();
                out += '<blockquote>\n';
                for (const c of b.c) block(c, false);
                cr();
                out += '</blockquote>\n';
                break;
            case T_LIST:
                cr();
                out += b.ordered ? (b.level === 1 ? '<ol>\n' : '<ol start="' + b.level + '">\n') : '<ul>\n';
                for (const item of b.c) {
                    out += item.task === undefined ? '<li>' :
                        '<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled' +
                        (item.task ? ' checked>' : '>');
                    open = true;
                    for (const c of item.c) block(c, b.tight);
                    out += '</li>\n';
                    open = false;
                }
                out += b.ordered ? '</ol>\n' : '</ul>\n';
                break;
            case T_TABLE: {
                cr();
                out += '<table>\n<thead>\n';
                row(b.rows[0], b.align, 'th');
                out += '</thead>\n';
                if (b.rows.length > 1) {
                    out += '<tbody>\n';
                    for (let i = 1; i < b.rows.length; i++) row(b.rows[i], b.align, 'td');
                    out += '</tbody>\n';
                }
                out += '</table>\n';
                break;
            }
        }
    }

    for (const b of doc.c) block(b, false);
    return out;
}

// ---- render() with callbacks ----

function renderCallbacks(doc, parse, opt, cb) {
    if (cb === null || (typeof cb !== 'object' && typeof cb !== 'function')) cb = {};
    const get = (name) => (typeof cb[name] === 'function' ? cb[name] : null);
    const f = {};
    for (const name of ['heading', 'paragraph', 'blockquote', 'code', 'list', 'listItem', 'hr', 'table', 'thead', 'tbody',
        'tr', 'th', 'td', 'html', 'strong', 'emphasis', 'link', 'image', 'codespan', 'strikethrough', 'text']) f[name] = get(name);
    const slugs = new Map();

    function call(fn, children, meta) {
        if (fn === null) return children;
        const r = meta === undefined ? fn(children) : fn(children, meta);
        return r === undefined || r === null ? '' : String(r);
    }

    function text(s) {
        return call(f.text, s);
    }

    function inlines(a, inImage) {
        let out = '';
        for (let i = 0; i < a.length; i++) {
            const x = a[i];
            if (typeof x === 'string') {
                out += text(x);
                continue;
            }
            switch (x.k) {
                case I_CODE: out += inImage ? text(x.s) : call(f.codespan, text(x.s)); break;
                case I_HTML: out += text(x.s); break;
                case I_BR: case I_SOFT: out += '\n'; break;
                case I_EM: out += inImage ? inlines(x.c, true) : call(f.emphasis, inlines(x.c, false)); break;
                case I_STRONG: out += inImage ? inlines(x.c, true) : call(f.strong, inlines(x.c, false)); break;
                case I_DEL: out += inImage ? inlines(x.c, true) : call(f.strikethrough, inlines(x.c, false)); break;
                case I_LINK:
                    if (inImage) out += inlines(x.c, true);
                    else out += call(f.link, inlines(x.c, false), x.t === undefined ? { href: x.s } : { href: x.s, title: x.t });
                    break;
                case I_IMAGE:
                    if (inImage) out += inlines(x.c, true);
                    else out += call(f.image, inlines(x.c, true), x.t === undefined ? { src: x.s } : { src: x.s, title: x.t });
                    break;
                case I_WIKI: out += inlines(x.c, inImage); break;
                case I_NUL: out += kReplacement; break;
            }
        }
        return out;
    }

    function lines(l) {
        let out = '';
        for (let i = 0; i < l.length; i++) {
            const s = l[i];
            let j = 0;
            for (; s.charCodeAt(j) === 32; j++) out += text(' ');
            out += text(j ? s.slice(j) : s) + text('\n');
        }
        return out;
    }

    function row(cells, align, fn) {
        let out = '';
        for (let i = 0; i < align.length; i++) {
            const children = i < cells.length && cells[i].length ? inlines(parse(cellSource(cells[i])), false) : '';
            out += call(fn, children, align[i] === undefined ? {} : { align: align[i] });
        }
        return call(f.tr, out);
    }

    function blocks(list, tight, depth) {
        let out = '';
        for (const b of list) out += block(b, tight, depth);
        return out;
    }

    function block(b, tight, depth) {
        switch (b.t) {
            case T_PARA: {
                const children = inlines(parse(trimEnd(b.s)), false);
                return tight ? children : call(f.paragraph, children);
            }
            case T_HEADING: {
                const a = parse(trimEnd(b.s));
                const children = inlines(a, false);
                return call(f.heading, children, opt.headingIds ? { level: b.level, id: slugOf(plainText(a, true, ' '), slugs) } : { level: b.level });
            }
            case T_CODE: {
                const lang = language(b.s);
                return call(f.code, lines(b.lines), lang.length ? { language: lang } : undefined);
            }
            case T_HTML: return call(f.html, lines(b.lines));
            case T_HR: return call(f.hr, '');
            case T_QUOTE: return call(f.blockquote, blocks(b.c, false, depth));
            case T_LIST: {
                let out = '';
                for (let i = 0; i < b.c.length; i++) {
                    const item = b.c[i];
                    const meta = { index: i, depth, ordered: b.ordered };
                    if (b.ordered) meta.start = b.level;
                    if (item.task !== undefined) meta.checked = item.task;
                    out += call(f.listItem, blocks(item.c, b.tight, depth + 1), meta);
                }
                return call(f.list, out, b.ordered ? { ordered: true, start: b.level, depth } : { ordered: false, depth });
            }
            case T_TABLE: {
                let out = call(f.thead, row(b.rows[0], b.align, f.th));
                if (b.rows.length > 1) {
                    let body = '';
                    for (let i = 1; i < b.rows.length; i++) body += row(b.rows[i], b.align, f.td);
                    out += call(f.tbody, body);
                }
                return call(f.table, out);
            }
        }
        return '';
    }

    return blocks(doc.c, false, 0);
}

// ---- react() ----

function renderReact(doc, parse, opt, comps, symbol) {
    if (comps === null || (typeof comps !== 'object' && typeof comps !== 'function')) comps = {};
    const slugs = new Map();

    function el(tag, props) {
        const c = comps[tag];
        return { $$typeof: symbol, type: c === undefined || c === null ? tag : c, key: null, ref: null, props };
    }

    function inlines(a) {
        const out = [];
        for (let i = 0; i < a.length; i++) {
            const x = a[i];
            if (typeof x === 'string') {
                out.push(x);
                continue;
            }
            switch (x.k) {
                case I_CODE: out.push(el('code', { children: [x.s] })); break;
                case I_HTML: out.push(x.s); break;
                case I_BR: out.push(el('br', {})); break;
                case I_SOFT: out.push('\n'); break;
                case I_EM: out.push(el('em', { children: inlines(x.c) })); break;
                case I_STRONG: out.push(el('strong', { children: inlines(x.c) })); break;
                case I_DEL: out.push(el('del', { children: inlines(x.c) })); break;
                case I_LINK: {
                    const props = { href: x.s };
                    if (x.t !== undefined) props.title = x.t;
                    props.children = inlines(x.c);
                    out.push(el('a', props));
                    break;
                }
                case I_IMAGE: {
                    const props = { src: x.s };
                    if (x.t !== undefined) props.title = x.t;
                    props.alt = plainText(x.c, false, '\n');
                    out.push(el('img', props));
                    break;
                }
                case I_WIKI: out.push(el('a', { target: x.s, children: inlines(x.c) })); break;
                case I_NUL: out.push(kReplacement); break;
            }
        }
        return out;
    }

    function lines(l) {
        const out = [];
        for (let i = 0; i < l.length; i++) {
            const s = l[i];
            let j = 0;
            for (; s.charCodeAt(j) === 32; j++) out.push(' ');
            out.push(j ? s.slice(j) : s, '\n');
        }
        return out;
    }

    function row(cells, align, tag) {
        const out = [];
        for (let i = 0; i < align.length; i++) {
            const children = i < cells.length && cells[i].length ? inlines(parse(cellSource(cells[i]))) : [];
            out.push(el(tag, align[i] === undefined ? { children } : { align: align[i], children }));
        }
        return el('tr', { children: out });
    }

    function blocks(list, tight, out) {
        for (const b of list) block(b, tight, out);
        return out;
    }

    function block(b, tight, out) {
        switch (b.t) {
            case T_PARA: {
                const children = inlines(parse(trimEnd(b.s)));
                if (tight) for (const c of children) out.push(c);
                else out.push(el('p', { children }));
                break;
            }
            case T_HEADING: {
                const a = parse(trimEnd(b.s));
                const props = {};
                if (opt.headingIds) props.id = slugOf(plainText(a, true, ' '), slugs);
                props.children = inlines(a);
                out.push(el('h' + b.level, props));
                break;
            }
            case T_CODE: {
                const lang = language(b.s);
                const props = {};
                if (lang.length) props.language = lang;
                props.children = lines(b.lines);
                out.push(el('pre', props));
                break;
            }
            case T_HTML: out.push(el('html', { children: lines(b.lines) })); break;
            case T_HR: out.push(el('hr', {})); break;
            case T_QUOTE: out.push(el('blockquote', { children: blocks(b.c, false, []) })); break;
            case T_LIST: {
                const items = [];
                for (const item of b.c) {
                    const props = {};
                    if (item.task !== undefined) props.checked = item.task;
                    props.children = blocks(item.c, b.tight, []);
                    items.push(el('li', props));
                }
                out.push(b.ordered ? el('ol', { start: b.level, children: items }) : el('ul', { children: items }));
                break;
            }
            case T_TABLE: {
                const children = [el('thead', { children: [row(b.rows[0], b.align, 'th')] })];
                if (b.rows.length > 1) {
                    const body = [];
                    for (let i = 1; i < b.rows.length; i++) body.push(row(b.rows[i], b.align, 'td'));
                    children.push(el('tbody', { children: body }));
                }
                out.push(el('table', { children }));
                break;
            }
        }
    }

    return { $$typeof: symbol, type: Symbol.for('react.fragment'), key: null, ref: null, props: { children: blocks(doc.c, false, []) } };
}

// ---- API ----

// The default value keeps html.length at 1, as in Bun.
function html(input, options = undefined) {
    const src = toSource(input);
    const opt = parseOptions(options);
    const refs = new Map();
    const doc = parseBlocks(src, opt, refs);
    return renderHtml(doc, makeInlineParser(refs, opt), opt);
}

function render(input, callbacks, options) {
    const src = toSource(input);
    const opt = parseOptions(options);
    const refs = new Map();
    const doc = parseBlocks(src, opt, refs);
    return renderCallbacks(doc, makeInlineParser(refs, opt), opt, callbacks);
}

function react(input, components, options) {
    const src = toSource(input);
    const opt = parseOptions(options);
    const refs = new Map();
    const doc = parseBlocks(src, opt, refs);
    // Any number below 19 (NaN too) selects the element symbol of React 18 and older.
    const version = options !== null && typeof options === 'object' ? options.reactVersion : undefined;
    const legacy = typeof version === 'number' && !(version >= 19);
    return renderReact(doc, makeInlineParser(refs, opt), opt, components,
        Symbol.for(legacy ? 'react.element' : 'react.transitional.element'));
}

/// The terminal renderer (bun/markdown_ansi). Its options are not the parser's: links are found in plain text.
function ansi(input, options) {
    const src = toSource(input);
    const opt = parseOptions({ autolinks: true });
    const refs = new Map();
    const doc = parseBlocks(src, opt, refs);
    return require('bun/markdown_ansi').render(doc, makeInlineParser(refs, opt), options, { plainText, language, cellSource, trimEnd });
}

module.exports = { markdown: { html, ansi, render, react } };
