// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The curves of natives_pkey.cpp on Windows. Included by natives_pkey.cpp inside its unnamed namespace.
//   The prime curves: their numbers, and the point arithmetic that CNG does not give (a public point from the private
//   number, compressed points, checks). Signatures and agreements on them are CNG's. This arithmetic is not constant
//   time.
//   Ed25519 and X25519 (CNG has no Ed25519): the field of 2^255 - 19 in 16 limbs of 16 bits, with no branch on secret
//   bits, as TweetNaCl does it.

Bn hexBn(std::string_view hex)
{
    Octets b;
    for (std::size_t i = 0; i + 1 < hex.size(); i += 2) {
        const auto nibble = [](char c) { return c <= '9' ? c - '0' : (c | 0x20) - 'a' + 10; };
        b.push_back(static_cast<unsigned char>(nibble(hex[i]) * 16 + nibble(hex[i + 1])));
    }
    return Bn::fromBytes(b);
}

struct Curve
{
    const char* name;      // OpenSSL's short name
    const char* nist;      // "P-256", or null
    const char* oid;
    const wchar_t* cng;    // BCRYPT_ECC_CURVE_NAME's value
    std::size_t bytes;     // of the field
    Bn p, a, b, gx, gy, n;
};

const std::vector<Curve>& curves()
{
    static const std::vector<Curve> list = [] {
        std::vector<Curve> c;
        const auto make = [&c](const char* name, const char* nist, const char* oid, const wchar_t* cng, std::size_t bytes, const char* p,
                               const char* a, const char* b, const char* gx, const char* gy, const char* n) {
            c.push_back(Curve{name, nist, oid, cng, bytes, hexBn(p), hexBn(a), hexBn(b), hexBn(gx), hexBn(gy), hexBn(n)});
        };
        make("prime256v1", "P-256", "1.2.840.10045.3.1.7", L"nistP256", 32,
             "ffffffff00000001000000000000000000000000ffffffffffffffffffffffff",
             "ffffffff00000001000000000000000000000000fffffffffffffffffffffffc",
             "5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b",
             "6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296",
             "4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5",
             "ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
        make("secp384r1", "P-384", "1.3.132.0.34", L"nistP384", 48,
             "fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffeffffffff0000000000000000ffffffff",
             "fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffeffffffff0000000000000000fffffffc",
             "b3312fa7e23ee7e4988e056be3f82d19181d9c6efe8141120314088f5013875ac656398d8a2ed19d2a85c8edd3ec2aef",
             "aa87ca22be8b05378eb1c71ef320ad746e1d3b628ba79b9859f741e082542a385502f25dbf55296c3a545e3872760ab7",
             "3617de4a96262c6f5d9e98bf9292dc29f8f41dbd289a147ce9da3113b5f0b8c00a60b1ce1d7e819d7a431d7c90ea0e5f",
             "ffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973");
        make("secp521r1", "P-521", "1.3.132.0.35", L"nistP521", 66,
             "01ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
             "01fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffc",
             "0051953eb9618e1c9a1f929a21a0b68540eea2da725b99b315f3b8b489918ef109e156193951ec7e937b1652c0bd3bb1bf073573df883d2c34f1ef451fd46b503f00",
             "00c6858e06b70404e9cd9e3ecb662395b4429c648139053fb521f828af606b4d3dbaa14b5e77efe75928fe1dc127a2ffa8de3348b3c1856a429bf97e7e31c2e5bd66",
             "011839296a789a3bc0045c8a5fb42c7d1bd998f54449579b446817afbd17273e662c97ee72995ef42640c550b9013fad0761353c7086a272c24088be94769fd16650",
             "01fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffa51868783bf2f966b7fcc0148f709a5d03bb5c9b8899c47aebb6fb71e91386409");
        make("secp256k1", nullptr, "1.3.132.0.10", L"secP256k1", 32,
             "fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f", "00",
             "07",
             "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
             "483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8",
             "fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
        return c;
    }();
    return list;
}

const Curve* curveByName(std::string_view name)
{
    for (const Curve& c : curves())
        if (name == c.name || (c.nist && name == c.nist) || (std::string_view(c.name) == "prime256v1" && name == "secp256r1"))
            return &c;
    return nullptr;
}
const Curve* curveByOid(std::string_view oid)
{
    for (const Curve& c : curves())
        if (oid == c.oid)
            return &c;
    return nullptr;
}

/// A point in Jacobian coordinates; Z = 0 is the point at infinity.
struct Jac
{
    Bn x, y, z;
};

Jac jacDouble(const Curve& c, const Jac& P)
{
    if (P.z.isZero() || P.y.isZero())
        return Jac{Bn(), Bn(1), Bn()};
    const Bn& p = c.p;
    const Bn y2 = modMul(P.y, P.y, p);
    const Bn s = modMul(Bn(4), modMul(P.x, y2, p), p);
    const Bn z2 = modMul(P.z, P.z, p);
    const Bn m = modAdd(modMul(Bn(3), modMul(P.x, P.x, p), p), modMul(c.a, modMul(z2, z2, p), p), p);
    const Bn x3 = modSub(modMul(m, m, p), modAdd(s, s, p), p);
    const Bn y4 = modMul(y2, y2, p);
    const Bn y3 = modSub(modMul(m, modSub(s, x3, p), p), modMul(Bn(8), y4, p), p);
    const Bn z3 = modMul(Bn(2), modMul(P.y, P.z, p), p);
    return Jac{x3, y3, z3};
}

Jac jacAdd(const Curve& c, const Jac& P, const Jac& Q)
{
    if (P.z.isZero())
        return Q;
    if (Q.z.isZero())
        return P;
    const Bn& p = c.p;
    const Bn z1s = modMul(P.z, P.z, p), z2s = modMul(Q.z, Q.z, p);
    const Bn u1 = modMul(P.x, z2s, p), u2 = modMul(Q.x, z1s, p);
    const Bn s1 = modMul(P.y, modMul(z2s, Q.z, p), p), s2 = modMul(Q.y, modMul(z1s, P.z, p), p);
    if (cmp(u1, u2) == 0)
        return cmp(s1, s2) == 0 ? jacDouble(c, P) : Jac{Bn(), Bn(1), Bn()};
    const Bn h = modSub(u2, u1, p), r = modSub(s2, s1, p);
    const Bn h2 = modMul(h, h, p), h3 = modMul(h2, h, p), u1h2 = modMul(u1, h2, p);
    const Bn x3 = modSub(modSub(modMul(r, r, p), h3, p), modAdd(u1h2, u1h2, p), p);
    const Bn y3 = modSub(modMul(r, modSub(u1h2, x3, p), p), modMul(s1, h3, p), p);
    const Bn z3 = modMul(h, modMul(P.z, Q.z, p), p);
    return Jac{x3, y3, z3};
}

/// k * (x, y); false for the point at infinity.
bool ecMul(const Curve& c, const Bn& k, const Bn& x, const Bn& y, Bn& outX, Bn& outY)
{
    Jac r{Bn(), Bn(1), Bn()};
    const Jac base{x, y, Bn(1)};
    for (std::size_t i = k.bits(); i-- > 0;) {
        r = jacDouble(c, r);
        if (k.bit(i))
            r = jacAdd(c, r, base);
    }
    if (r.z.isZero())
        return false;
    Bn zi;
    if (!modInverse(r.z, c.p, zi))
        return false;
    const Bn zi2 = modMul(zi, zi, c.p);
    outX = modMul(r.x, zi2, c.p);
    outY = modMul(r.y, modMul(zi2, zi, c.p), c.p);
    return true;
}

bool onCurve(const Curve& c, const Bn& x, const Bn& y)
{
    if (cmp(x, c.p) >= 0 || cmp(y, c.p) >= 0)
        return false;
    const Bn rhs = modAdd(modAdd(modMul(modMul(x, x, c.p), x, c.p), modMul(c.a, x, c.p), c.p), c.b, c.p);
    return cmp(modMul(y, y, c.p), rhs) == 0;
}

/// The point of an encoding (uncompressed 04, compressed 02 and 03; not the hybrid 06 and 07, as in Bun); false when it is none.
bool decodePoint(const Curve& c, const unsigned char* data, std::size_t size, Bn& x, Bn& y)
{
    if (size == 0)
        return false;
    const unsigned char form = data[0];
    if (form == 4 && size == 1 + 2 * c.bytes) {
        x = Bn::fromBytes(data + 1, c.bytes);
        y = Bn::fromBytes(data + 1 + c.bytes, c.bytes);
        return onCurve(c, x, y);
    }
    if ((form == 2 || form == 3) && size == 1 + c.bytes) {
        x = Bn::fromBytes(data + 1, c.bytes);
        if (cmp(x, c.p) >= 0)
            return false;
        const Bn rhs = modAdd(modAdd(modMul(modMul(x, x, c.p), x, c.p), modMul(c.a, x, c.p), c.p), c.b, c.p);
        // Every curve here has p = 3 mod 4: the root is rhs^((p + 1) / 4).
        y = modPow(rhs, shiftRight(add(c.p, Bn(1)), 2), c.p);
        if (cmp(modMul(y, y, c.p), rhs) != 0)
            return false;
        if (y.isOdd() != (form == 3))
            y = y.isZero() ? y : sub(c.p, y);
        return true;
    }
    return false;
}

/// form: 2 compressed, 4 uncompressed, 6 hybrid (OpenSSL's point_conversion_form_t).
Octets encodePoint(const Curve& c, const Bn& x, const Bn& y, int form = 4)
{
    Octets out;
    const Octets xs = x.toBytes(c.bytes);
    if (form == 2) {
        out.push_back(y.isOdd() ? 3 : 2);
        out.insert(out.end(), xs.begin(), xs.end());
        return out;
    }
    out.push_back(form == 6 ? (y.isOdd() ? 7 : 6) : 4);
    const Octets ys = y.toBytes(c.bytes);
    out.insert(out.end(), xs.begin(), xs.end());
    out.insert(out.end(), ys.begin(), ys.end());
    return out;
}

// ---- Ed25519 and X25519 ----

namespace ed {

using i64 = std::int64_t;
using gf = i64[16];

const gf gf0 = {0};
const gf gf1 = {1};
const gf k121665 = {0xDB41, 1};
const gf kD = {0x78a3, 0x1359, 0x4dca, 0x75eb, 0xd8ab, 0x4141, 0x0a4d, 0x0070,
               0xe898, 0x7779, 0x4079, 0x8cc7, 0xfe73, 0x2b6f, 0x6cee, 0x5203};
const gf kD2 = {0xf159, 0x26b2, 0x9b94, 0xebd6, 0xb156, 0x8283, 0x149a, 0x00e0,
                0xd130, 0xeef3, 0x80f2, 0x198e, 0xfce7, 0x56df, 0xd9dc, 0x2406};
const gf kX = {0xd51a, 0x8f25, 0x2d60, 0xc956, 0xa7b2, 0x9525, 0xc760, 0x692c,
               0xdc5c, 0xfdd6, 0xe231, 0xc0a4, 0x53fe, 0xcd6e, 0x36d3, 0x2169};
const gf kY = {0x6658, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666,
               0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666};
const gf kI = {0xa0b0, 0x4a0e, 0x1b27, 0xc4ee, 0xe478, 0xad2f, 0x1806, 0x2f43,
               0xd7a7, 0x3dfb, 0x0099, 0x2b4d, 0xdf0b, 0x4fc1, 0x2480, 0x2b83};

void set(gf r, const gf a)
{
    for (int i = 0; i < 16; ++i)
        r[i] = a[i];
}
void carry(gf o)
{
    for (int i = 0; i < 16; ++i) {
        o[i] += i64(1) << 16;
        const i64 c = o[i] >> 16;
        o[(i + 1) * (i < 15)] += c - 1 + 37 * (c - 1) * (i == 15);
        o[i] -= c << 16;
    }
}
void select(gf p, gf q, int b)
{
    const i64 c = ~(i64(b) - 1);
    for (int i = 0; i < 16; ++i) {
        const i64 t = c & (p[i] ^ q[i]);
        p[i] ^= t;
        q[i] ^= t;
    }
}
void pack(unsigned char* o, const gf n)
{
    gf m, t;
    set(t, n);
    carry(t);
    carry(t);
    carry(t);
    for (int j = 0; j < 2; ++j) {
        m[0] = t[0] - 0xffed;
        for (int i = 1; i < 15; ++i) {
            m[i] = t[i] - 0xffff - ((m[i - 1] >> 16) & 1);
            m[i - 1] &= 0xffff;
        }
        m[15] = t[15] - 0x7fff - ((m[14] >> 16) & 1);
        const int b = int((m[15] >> 16) & 1);
        m[14] &= 0xffff;
        select(t, m, 1 - b);
    }
    for (int i = 0; i < 16; ++i) {
        o[2 * i] = static_cast<unsigned char>(t[i] & 0xff);
        o[2 * i + 1] = static_cast<unsigned char>(t[i] >> 8);
    }
}
bool equal32(const unsigned char* a, const unsigned char* b)
{
    unsigned d = 0;
    for (int i = 0; i < 32; ++i)
        d |= unsigned(a[i] ^ b[i]);
    return d == 0;
}
bool differ(const gf a, const gf b)
{
    unsigned char c[32], d[32];
    pack(c, a);
    pack(d, b);
    return !equal32(c, d);
}
int parity(const gf a)
{
    unsigned char d[32];
    pack(d, a);
    return d[0] & 1;
}
void unpack(gf o, const unsigned char* n)
{
    for (int i = 0; i < 16; ++i)
        o[i] = n[2 * i] + (i64(n[2 * i + 1]) << 8);
    o[15] &= 0x7fff;
}
void A(gf o, const gf a, const gf b)
{
    for (int i = 0; i < 16; ++i)
        o[i] = a[i] + b[i];
}
void Z(gf o, const gf a, const gf b)
{
    for (int i = 0; i < 16; ++i)
        o[i] = a[i] - b[i];
}
void M(gf o, const gf a, const gf b)
{
    i64 t[31] = {0};
    for (int i = 0; i < 16; ++i)
        for (int j = 0; j < 16; ++j)
            t[i + j] += a[i] * b[j];
    for (int i = 0; i < 15; ++i)
        t[i] += 38 * t[i + 16];
    for (int i = 0; i < 16; ++i)
        o[i] = t[i];
    carry(o);
    carry(o);
}
void S(gf o, const gf a) { M(o, a, a); }
void inverse(gf o, const gf in)
{
    gf c;
    set(c, in);
    for (int a = 253; a >= 0; --a) {
        S(c, c);
        if (a != 2 && a != 4)
            M(c, c, in);
    }
    set(o, c);
}
void pow2523(gf o, const gf in)
{
    gf c;
    set(c, in);
    for (int a = 250; a >= 0; --a) {
        S(c, c);
        if (a != 1)
            M(c, c, in);
    }
    set(o, c);
}

/// X25519: q = n * p (both little-endian, 32 bytes).
void x25519(unsigned char* q, const unsigned char* n, const unsigned char* p)
{
    unsigned char z[32];
    for (int i = 0; i < 31; ++i)
        z[i] = n[i];
    z[31] = static_cast<unsigned char>((n[31] & 127) | 64);
    z[0] &= 248;
    gf x, a, b, c, d, e, f;
    unpack(x, p);
    for (int i = 0; i < 16; ++i) {
        b[i] = x[i];
        d[i] = a[i] = c[i] = 0;
    }
    a[0] = d[0] = 1;
    for (int i = 254; i >= 0; --i) {
        const int r = (z[i >> 3] >> (i & 7)) & 1;
        select(a, b, r);
        select(c, d, r);
        A(e, a, c);
        Z(a, a, c);
        A(c, b, d);
        Z(b, b, d);
        S(d, e);
        S(f, a);
        M(a, c, a);
        M(c, b, e);
        A(e, a, c);
        Z(a, a, c);
        S(b, a);
        Z(c, d, f);
        M(a, c, k121665);
        A(a, a, d);
        M(c, c, a);
        M(a, d, f);
        M(d, b, x);
        S(b, e);
        select(a, b, r);
        select(c, d, r);
    }
    inverse(c, c);
    M(a, a, c);
    pack(q, a);
}
void x25519Base(unsigned char* q, const unsigned char* n)
{
    const unsigned char nine[32] = {9};
    x25519(q, n, nine);
}

using Point = gf[4];

void pointAdd(Point p, Point q)
{
    gf a, b, c, d, t, e, f, g, h;
    Z(a, p[1], p[0]);
    Z(t, q[1], q[0]);
    M(a, a, t);
    A(b, p[0], p[1]);
    A(t, q[0], q[1]);
    M(b, b, t);
    M(c, p[3], q[3]);
    M(c, c, kD2);
    M(d, p[2], q[2]);
    A(d, d, d);
    Z(e, b, a);
    Z(f, d, c);
    A(g, d, c);
    A(h, b, a);
    M(p[0], e, f);
    M(p[1], h, g);
    M(p[2], g, f);
    M(p[3], e, h);
}
void pointSwap(Point p, Point q, int b)
{
    for (int i = 0; i < 4; ++i)
        select(p[i], q[i], b);
}
void pointPack(unsigned char* r, Point p)
{
    gf tx, ty, zi;
    inverse(zi, p[2]);
    M(tx, p[0], zi);
    M(ty, p[1], zi);
    pack(r, ty);
    r[31] ^= static_cast<unsigned char>(parity(tx) << 7);
}
void scalarMul(Point p, Point q, const unsigned char* s)
{
    set(p[0], gf0);
    set(p[1], gf1);
    set(p[2], gf1);
    set(p[3], gf0);
    for (int i = 255; i >= 0; --i) {
        const int b = (s[i / 8] >> (i & 7)) & 1;
        pointSwap(p, q, b);
        pointAdd(q, p);
        pointAdd(p, p);
        pointSwap(p, q, b);
    }
}
void scalarBase(Point p, const unsigned char* s)
{
    Point q;
    set(q[0], kX);
    set(q[1], kY);
    set(q[2], gf1);
    M(q[3], kX, kY);
    scalarMul(p, q, s);
}

const i64 kL[32] = {0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14,
                    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0,    0x10};

void modL(unsigned char* r, i64 x[64])
{
    i64 c;
    for (int i = 63; i >= 32; --i) {
        c = 0;
        int j;
        for (j = i - 32; j < i - 12; ++j) {
            x[j] += c - 16 * x[i] * kL[j - (i - 32)];
            c = (x[j] + 128) >> 8;
            x[j] -= c * 256;
        }
        x[j] += c;
        x[i] = 0;
    }
    c = 0;
    for (int j = 0; j < 32; ++j) {
        x[j] += c - (x[31] >> 4) * kL[j];
        c = x[j] >> 8;
        x[j] &= 255;
    }
    for (int j = 0; j < 32; ++j)
        x[j] -= c * kL[j];
    for (int i = 0; i < 32; ++i) {
        x[i + 1] += x[i] >> 8;
        r[i] = static_cast<unsigned char>(x[i] & 255);
    }
}
void reduce(unsigned char* r)
{
    i64 x[64];
    for (int i = 0; i < 64; ++i)
        x[i] = r[i];
    for (int i = 0; i < 64; ++i)
        r[i] = 0;
    modL(r, x);
}

void sha512(unsigned char* out, std::initializer_list<std::pair<const unsigned char*, std::size_t>> parts)
{
    hash::Sha512 h;
    for (const auto& [data, size] : parts)
        h.update(data, size);
    h.finish(out);
}

/// The public key of a 32-byte seed.
void publicOf(unsigned char* pub, const unsigned char* seed)
{
    unsigned char d[64];
    sha512(d, {{seed, 32}});
    d[0] &= 248;
    d[31] &= 127;
    d[31] |= 64;
    Point p;
    scalarBase(p, d);
    pointPack(pub, p);
}

void sign(unsigned char* sig, const unsigned char* msg, std::size_t size, const unsigned char* seed, const unsigned char* pub)
{
    unsigned char d[64], r[64], h[64];
    sha512(d, {{seed, 32}});
    d[0] &= 248;
    d[31] &= 127;
    d[31] |= 64;
    sha512(r, {{d + 32, 32}, {msg, size}});
    reduce(r);
    Point p;
    scalarBase(p, r);
    pointPack(sig, p);
    sha512(h, {{sig, 32}, {pub, 32}, {msg, size}});
    reduce(h);
    i64 x[64] = {0};
    for (int i = 0; i < 32; ++i)
        x[i] = r[i];
    for (int i = 0; i < 32; ++i)
        for (int j = 0; j < 32; ++j)
            x[i + j] += i64(h[i]) * d[j];
    modL(sig + 32, x);
}

bool unpackNegative(Point r, const unsigned char* p)
{
    gf t, chk, num, den, den2, den4, den6;
    set(r[2], gf1);
    unpack(r[1], p);
    S(num, r[1]);
    M(den, num, kD);
    Z(num, num, r[2]);
    A(den, r[2], den);
    S(den2, den);
    S(den4, den2);
    M(den6, den4, den2);
    M(t, den6, num);
    M(t, t, den);
    pow2523(t, t);
    M(t, t, num);
    M(t, t, den);
    M(t, t, den);
    M(r[0], t, den);
    S(chk, r[0]);
    M(chk, chk, den);
    if (differ(chk, num))
        M(r[0], r[0], kI);
    S(chk, r[0]);
    M(chk, chk, den);
    if (differ(chk, num))
        return false;
    if (parity(r[0]) == (p[31] >> 7))
        Z(r[0], gf0, r[0]);
    M(r[3], r[0], r[1]);
    return true;
}

/// Whether eight times the point is nothing: then four times it has an x of zero.
bool isSmall(const Point& p)
{
    Point q;
    for (int i = 0; i < 4; ++i)
        set(q[i], p[i]);
    pointAdd(q, q);
    pointAdd(q, q);
    return !differ(q[0], gf0);
}
/// Accepts no key and no R of small order, as Bun.
bool verify(const unsigned char* sig, std::size_t sigSize, const unsigned char* msg, std::size_t size, const unsigned char* pub)
{
    if (sigSize != 64)
        return false;
    // S below the group's order, as OpenSSL asks.
    for (int i = 31; i >= 0; --i) {
        if (sig[32 + i] < kL[i])
            break;
        if (sig[32 + i] > kL[i] || i == 0)
            return false;
    }
    Point p, q;
    if (!unpackNegative(q, pub) || isSmall(q))
        return false;
    unsigned char h[64], t[32];
    sha512(h, {{sig, 32}, {pub, 32}, {msg, size}});
    reduce(h);
    scalarMul(p, q, h);
    scalarBase(q, sig + 32);
    pointAdd(p, q);
    pointPack(t, p);
    return equal32(sig, t) && !isSmall(p);
}

}  // namespace ed
