// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The common keys (RSA, the NIST curves and secp256k1, Ed25519, X25519) in the standard encodings, read and written here:
// OpenSSL 3 takes 50 to 300 us for a key, most of it to find a decoder. The reader takes only the usual form of each
// encoding, byte for byte; for any other, and for each error, OpenSSL's reader follows. The curves' operations go to
// OpenSSL's functions of the curve, with one group for all keys; those of Ed25519, X25519 and P-384 are our own.
#pragma once

#define OPENSSL_SUPPRESS_DEPRECATED
#include <openssl/bn.h>
#include <openssl/core_names.h>
#include <openssl/crypto.h>
#include <openssl/ec.h>
#include <openssl/evp.h>
#include <openssl/objects.h>
#include <openssl/param_build.h>
#include <openssl/rand.h>

#include "curve25519.hpp"
#include "p384.hpp"

#include <algorithm>
#include <array>
#include <cstdint>
#include <memory>
#include <string>
#include <string_view>
#include <utility>

namespace pechka::keys {

using Text = std::string_view;  // bytes

struct Curve
{
    int nid;
    int size;      // bytes of a coordinate and of a private number
    int bits;
    Text oid;      // its whole DER
    const EC_GROUP* group() const;
};
inline const Curve kCurves[] = {
    {NID_X9_62_prime256v1, 32, 256, Text("\x06\x08\x2a\x86\x48\xce\x3d\x03\x01\x07", 10)},
    {NID_secp384r1, 48, 384, Text("\x06\x05\x2b\x81\x04\x00\x22", 7)},
    {NID_secp521r1, 66, 521, Text("\x06\x05\x2b\x81\x04\x00\x23", 7)},
    {NID_secp256k1, 32, 256, Text("\x06\x05\x2b\x81\x04\x00\x0a", 7)},
};
inline const EC_GROUP* Curve::group() const
{
    static const EC_GROUP* const made[] = {EC_GROUP_new_by_curve_name(kCurves[0].nid), EC_GROUP_new_by_curve_name(kCurves[1].nid),
                                           EC_GROUP_new_by_curve_name(kCurves[2].nid), EC_GROUP_new_by_curve_name(kCurves[3].nid)};
    return made[this - kCurves];
}
inline const Curve* curveOf(int nid)
{
    for (const Curve& c : kCurves)
        if (c.nid == nid)
            return &c;
    return nullptr;
}

/// The numbers of a key, big-endian. RSA: n, e, d, p, q, dp, dq, qi, without zeros in front. A curve: the point (4, x, y) and
/// the private number, as long as the curve says. Ed25519 and X25519: the public key and the private one, 32 bytes each.
/// A part that is not known is empty.
struct Numbers
{
    int type = 0;  // EVP_PKEY_RSA, EVP_PKEY_EC, EVP_PKEY_ED25519, EVP_PKEY_X25519; 0: not known here
    const Curve* curve = nullptr;
    std::string v[8];

    Numbers() = default;
    Numbers(Numbers&& o) noexcept { *this = std::move(o); }
    Numbers& operator=(Numbers&& o) noexcept
    {
        std::swap(type, o.type);
        std::swap(curve, o.curve);
        for (int i = 0; i < 8; ++i)
            v[i].swap(o.v[i]);
        return *this;
    }
    ~Numbers()
    {
        for (std::string& s : v)
            OPENSSL_cleanse(s.data(), s.size());
    }
};

// ---- DER ----
constexpr Text kRsaAlgorithm("\x30\x0d\x06\x09\x2a\x86\x48\x86\xf7\x0d\x01\x01\x01\x05\x00", 15);
constexpr Text kEcId("\x06\x07\x2a\x86\x48\xce\x3d\x02\x01", 9);
constexpr Text kEd25519Algorithm("\x30\x05\x06\x03\x2b\x65\x70", 7);
constexpr Text kX25519Algorithm("\x30\x05\x06\x03\x2b\x65\x6e", 7);

inline bool high(char c) { return static_cast<unsigned char>(c) >= 128; }
/// Take a value with this tag and the shortest length from the front of `in`; false: there is none.
inline bool take(Text& in, unsigned char tag, Text& out)
{
    if (in.size() < 2 || static_cast<unsigned char>(in[0]) != tag)
        return false;
    std::size_t n = static_cast<unsigned char>(in[1]), at = 2;
    if (n >= 128) {
        const std::size_t bytes = n - 128;
        if (bytes == 0 || bytes > 2 || in.size() < 2 + bytes)
            return false;
        n = 0;
        for (; at < 2 + bytes; ++at)
            n = n << 8 | static_cast<unsigned char>(in[at]);
        if (n < (bytes == 1 ? 128u : 256u))
            return false;
    }
    if (in.size() - at < n)
        return false;
    out = in.substr(at, n);
    in.remove_prefix(at + n);
    return true;
}
/// The same for a number that is not negative and has the shortest form; without its zero in front.
inline bool takeNumber(Text& in, std::string& out)
{
    Text v;
    if (!take(in, 2, v) || v.empty() || high(v[0]))
        return false;
    if (v[0] == 0) {
        if (v.size() == 1 || !high(v[1]))
            return false;
        v.remove_prefix(1);
    }
    out = v;
    return true;
}
inline bool takeText(Text& in, Text what)
{
    if (in.substr(0, what.size()) != what)
        return false;
    in.remove_prefix(what.size());
    return true;
}
inline std::string wrapped(unsigned char tag, Text a, Text b = {}, Text c = {}, Text d = {})
{
    const std::size_t n = a.size() + b.size() + c.size() + d.size();
    std::string out;
    out.reserve(n + 5);
    out += char(tag);
    if (n >= 65536)
        (out += '\x83') += char(n >> 16);
    else if (n >= 256)
        out += '\x82';
    else if (n >= 128)
        out += '\x81';
    if (n >= 256)
        out += char(n >> 8);
    out += char(n);
    return (((out += a) += b) += c) += d;
}
inline std::string number(const std::string& v)
{
    return v.empty() || high(v[0]) ? wrapped(2, Text("", 1), v) : wrapped(2, v);
}

// The encodings, with the numbers that `parse` of native.pkey gives them.
enum Form { Pkcs8 = 2, Pkcs1Private = 3, Sec1 = 4, Spki = 5, Pkcs1Public = 6 };

inline bool readRsa(Text in, bool priv, Numbers& out)
{
    Text body;
    if (!take(in, 0x30, body) || !in.empty() || (priv && !takeText(body, Text("\x02\x01\x00", 3))))
        return false;
    out.type = EVP_PKEY_RSA;
    for (int i = 0; i < (priv ? 8 : 2); ++i)
        if (!takeNumber(body, out.v[i]))
            return false;
    return body.empty();
}
/// SEC1's private key. `curve` is null when the key has to name it itself.
inline bool readSec1(Text in, const Curve* curve, Numbers& out)
{
    Text body, d, part, point;
    if (!take(in, 0x30, body) || !in.empty() || !takeText(body, Text("\x02\x01\x01", 3)) || !take(body, 4, d))
        return false;
    if (take(body, 0xa0, part)) {
        const Curve* named = nullptr;
        for (const Curve& c : kCurves)
            if (part == c.oid)
                named = &c;
        if (!named || (curve && curve != named))
            return false;
        curve = named;
    }
    if (!curve || !take(body, 0xa1, part) || !body.empty() || !take(part, 3, point) || !part.empty())
        return false;
    if (d.size() != std::size_t(curve->size) || point.size() != 2 + d.size() * 2 || point[0] != 0 || point[1] != 4)
        return false;
    out.type = EVP_PKEY_EC;
    out.curve = curve;
    out.v[0] = point.substr(1);
    out.v[1] = d;
    return true;
}
/// Read a key. False: not one of these keys in its usual form (`out` is of no use then).
inline bool read(Text in, int form, Numbers& out)
{
    if (form == Pkcs1Private || form == Pkcs1Public)
        return readRsa(in, form == Pkcs1Private, out);
    if (form == Sec1)
        return readSec1(in, nullptr, out);
    Text body, algorithm, bits;
    if (!take(in, 0x30, body) || !in.empty() || (form == Pkcs8 && !takeText(body, Text("\x02\x01\x00", 3))))
        return false;
    const Curve* curve = nullptr;
    int type = 0;
    if (takeText(body, kRsaAlgorithm)) {
        type = EVP_PKEY_RSA;
    } else if (takeText(body, kEd25519Algorithm)) {
        type = EVP_PKEY_ED25519;
    } else if (takeText(body, kX25519Algorithm)) {
        type = EVP_PKEY_X25519;
    } else {
        if (!take(body, 0x30, algorithm) || !takeText(algorithm, kEcId))
            return false;
        for (const Curve& c : kCurves)
            if (algorithm == c.oid)
                curve = &c;
        if (!curve)
            return false;
        type = EVP_PKEY_EC;
    }
    if (!take(body, form == Pkcs8 ? 4 : 3, bits) || !body.empty())
        return false;
    if (form == Pkcs8) {
        if (type == EVP_PKEY_RSA)
            return readRsa(bits, true, out);
        if (type == EVP_PKEY_EC)
            return readSec1(bits, curve, out);
        Text seed;
        if (!take(bits, 4, seed) || !bits.empty() || seed.size() != 32)
            return false;
        out.v[1] = seed;
    } else {
        if (bits.empty() || bits[0] != 0)
            return false;
        bits.remove_prefix(1);
        if (type == EVP_PKEY_RSA)
            return readRsa(bits, false, out);
        if (type == EVP_PKEY_EC ? bits.size() != 1 + 2 * std::size_t(curve->size) || bits[0] != 4 : bits.size() != 32)
            return false;
        out.v[0] = bits;
    }
    out.type = type;
    out.curve = curve;
    return true;
}
/// Write a key of which the parts are known.
inline std::string write(const Numbers& k, int form)
{
    if (form == Pkcs1Private || form == Pkcs1Public || (form == Pkcs8 && k.type == EVP_PKEY_RSA)) {
        std::string body = form == Pkcs1Public ? "" : std::string("\x02\x01\x00", 3);
        for (int i = 0; i < (form == Pkcs1Public ? 2 : 8); ++i)
            body += number(k.v[i]);
        const std::string own = wrapped(0x30, body);
        return form == Pkcs8 ? wrapped(0x30, Text("\x02\x01\x00", 3), kRsaAlgorithm, wrapped(4, own)) : own;
    }
    if (form == Spki && k.type == EVP_PKEY_RSA)
        return wrapped(0x30, kRsaAlgorithm, wrapped(3, Text("", 1), write(k, Pkcs1Public)));
    const std::string algorithm = k.type == EVP_PKEY_EC ? wrapped(0x30, kEcId, k.curve->oid)
                                                        : std::string(k.type == EVP_PKEY_ED25519 ? kEd25519Algorithm : kX25519Algorithm);
    if (form == Spki)
        return wrapped(0x30, algorithm, wrapped(3, Text("", 1), k.v[0]));
    std::string own = wrapped(4, k.v[1]);
    if (k.type == EVP_PKEY_EC)
        own = wrapped(0x30, Text("\x02\x01\x01", 3), own, form == Sec1 ? Text(wrapped(0xa0, k.curve->oid)) : Text(), wrapped(0xa1, wrapped(3, Text("", 1), k.v[0])));
    return form == Sec1 ? own : wrapped(0x30, Text("\x02\x01\x00", 3), algorithm, wrapped(4, own));
}

// ---- PEM ----
/// The only block of `in`, with lines of 64 characters, and its label. False: PEM of another form, or none.
inline bool unpem(Text in, Text& label, std::string& der)
{
    constexpr Text begin = "-----BEGIN ", dashes = "-----";
    while (!in.empty() && (in.back() == '\n' || in.back() == '\r' || in.back() == ' '))
        in.remove_suffix(1);
    if (!takeText(in, begin))
        return false;
    const std::size_t end = in.find(dashes);
    if (end == Text::npos || end > 40)
        return false;
    label = in.substr(0, end);
    in.remove_prefix(end + dashes.size());
    const std::size_t tail = label.size() + 14;  // "-----END " and five dashes
    if (in.size() < tail || in.substr(in.size() - tail, 9) != "-----END " || in.substr(in.size() - tail + 9, label.size()) != label
        || in.substr(in.size() - 5) != dashes)
        return false;
    in.remove_suffix(tail);
    const auto line = [&in] { return takeText(in, "\n") || takeText(in, "\r\n"); };
    if (!line())
        return false;
    static const auto table = [] {
        std::array<signed char, 256> t;
        t.fill(-1);
        for (int i = 0; i < 64; ++i)
            t[std::size_t("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"[i])] = static_cast<signed char>(i);
        return t;
    }();
    der.reserve(in.size() / 4 * 3 + 3);
    while (!in.empty()) {
        std::size_t n = std::min<std::size_t>(in.size(), 64);
        if (const std::size_t stop = in.substr(0, n).find('\n'); stop != Text::npos)
            n = stop && in[stop - 1] == '\r' ? stop - 1 : stop;
        Text part = in.substr(0, n);
        in.remove_prefix(n);
        if (n % 4 || !line() || (n != 64 && !in.empty()))
            return false;
        int pad = 0;
        while (pad < 2 && !part.empty() && part.back() == '=' && in.empty())
            part.remove_suffix(1), ++pad;
        int bad = 0;
        std::uint32_t bits = 0;
        std::size_t i = 0;
        for (; i + 4 <= part.size(); i += 4) {
            const int a = table[std::uint8_t(part[i])], b = table[std::uint8_t(part[i + 1])], c = table[std::uint8_t(part[i + 2])], d = table[std::uint8_t(part[i + 3])];
            bad |= a | b | c | d;
            bits = std::uint32_t(a) << 18 | std::uint32_t(b) << 12 | std::uint32_t(c) << 6 | std::uint32_t(d);
            const char three[3] = {char(bits >> 16), char(bits >> 8), char(bits)};
            der.append(three, 3);
        }
        if (pad) {
            const int a = table[std::uint8_t(part[i])], b = table[std::uint8_t(part[i + 1])], c = pad == 1 ? table[std::uint8_t(part[i + 2])] : 0;
            bad |= a | b | c | ((pad == 1 ? c & 3 : b & 15) ? -1 : 0);
            der += char(a << 2 | b >> 4);
            if (pad == 1)
                der += char(b << 4 | c >> 2);
        }
        if (bad < 0)
            return false;
    }
    return !der.empty();
}

#if PECHKA_CURVE25519
/// The public key of a private one of Ed25519 or X25519.
inline void setPublic(Numbers& numbers)
{
    numbers.v[0].resize(32);
    (numbers.type == EVP_PKEY_ED25519 ? curve25519::edPublic : curve25519::xPublic)(reinterpret_cast<std::uint8_t*>(numbers.v[0].data()),
                                                                                    reinterpret_cast<const std::uint8_t*>(numbers.v[1].data()));
}
#endif

// ---- a key ----
/// A key: its numbers, OpenSSL's object, or both. Each is made from the other when it is first needed.
struct Material
{
    Numbers numbers;
    EVP_PKEY* pkey = nullptr;
    EC_KEY* ec = nullptr;  // for a key of `kCurves`

    Material() = default;
    Material(const Material&) = delete;
    ~Material()
    {
        EVP_PKEY_free(pkey);
        EC_KEY_free(ec);
    }

    int type() const { return numbers.type ? numbers.type : EVP_PKEY_get_base_id(pkey); }
    int bits() const
    {
        if (numbers.type == EVP_PKEY_EC)
            return numbers.curve->bits;
        if (numbers.type == EVP_PKEY_RSA && !numbers.v[0].empty())
            return int(numbers.v[0].size() * 8) - (__builtin_clz(static_cast<unsigned char>(numbers.v[0][0])) - 24);
        return numbers.type == EVP_PKEY_ED25519 ? 256 : numbers.type == EVP_PKEY_X25519 ? 253 : EVP_PKEY_get_bits(pkey);
    }

    /// Whether the point is on its curve; makes the curve's object.
    bool settleCurve()
    {
        ec = EC_KEY_new();
        const std::string& point = numbers.v[0];
        bool ok = ec && EC_KEY_set_group(ec, numbers.curve->group()) == 1
                  && EC_KEY_oct2key(ec, reinterpret_cast<const unsigned char*>(point.data()), point.size(), nullptr) == 1;
        if (ok && !numbers.v[1].empty())
            ok = EC_KEY_oct2priv(ec, reinterpret_cast<const unsigned char*>(numbers.v[1].data()), numbers.v[1].size()) == 1;
        return ok;
    }

    EVP_PKEY* evp() const { return const_cast<Material*>(this)->evp(); }
    /// OpenSSL's object, or null when OpenSSL refuses the numbers.
    EVP_PKEY* evp()
    {
        if (pkey)
            return pkey;
        const auto data = [this](int i) { return reinterpret_cast<const unsigned char*>(numbers.v[i].data()); };
        const bool priv = !numbers.v[numbers.type == EVP_PKEY_RSA ? 2 : 1].empty();
        if (numbers.type == EVP_PKEY_ED25519 || numbers.type == EVP_PKEY_X25519)
            return pkey = priv ? EVP_PKEY_new_raw_private_key(numbers.type, nullptr, data(1), 32) : EVP_PKEY_new_raw_public_key(numbers.type, nullptr, data(0), 32);
        OSSL_PARAM_BLD* const bld = OSSL_PARAM_BLD_new();
        BIGNUM* made[8] = {};
        const auto put = [&](int i, const char* name) {
            made[i] = BN_bin2bn(data(i), int(numbers.v[i].size()), nullptr);
            OSSL_PARAM_BLD_push_BN(bld, name, made[i]);
        };
        if (numbers.type == EVP_PKEY_RSA) {
            for (int i = 0; i < (priv ? 8 : 2); ++i)
                if (!numbers.v[i].empty())
                    put(i, kRsaNames[i]);
        } else {
            OSSL_PARAM_BLD_push_utf8_string(bld, OSSL_PKEY_PARAM_GROUP_NAME, OBJ_nid2sn(numbers.curve->nid), 0);
            OSSL_PARAM_BLD_push_octet_string(bld, OSSL_PKEY_PARAM_PUB_KEY, data(0), numbers.v[0].size());
            if (priv)
                put(1, OSSL_PKEY_PARAM_PRIV_KEY);
        }
        OSSL_PARAM* const params = OSSL_PARAM_BLD_to_param(bld);
        EVP_PKEY_CTX* const ctx = EVP_PKEY_CTX_new_from_name(nullptr, numbers.type == EVP_PKEY_RSA ? "RSA" : "EC", nullptr);
        if (!params || !ctx || EVP_PKEY_fromdata_init(ctx) != 1 || EVP_PKEY_fromdata(ctx, &pkey, priv ? EVP_PKEY_KEYPAIR : EVP_PKEY_PUBLIC_KEY, params) != 1)
            pkey = nullptr;
        EVP_PKEY_CTX_free(ctx);
        OSSL_PARAM_free(params);
        OSSL_PARAM_BLD_free(bld);
        for (BIGNUM* bn : made)
            BN_clear_free(bn);
        return pkey;
    }

    /// The numbers with all the parts of this key, or null when they are not known here.
    const Numbers* known()
    {
        if (!numbers.type) {
            const int base = EVP_PKEY_get_base_id(pkey);
            if (base == EVP_PKEY_RSA) {
                Numbers got;
                for (int i = 0; i < 8; ++i) {
                    BIGNUM* bn = nullptr;
                    if (EVP_PKEY_get_bn_param(pkey, kRsaNames[i], &bn) == 1) {
                        got.v[i].resize(std::size_t(BN_num_bytes(bn)));
                        BN_bn2bin(bn, reinterpret_cast<unsigned char*>(got.v[i].data()));
                    }
                    BN_clear_free(bn);
                    if (i == 2 && got.v[2].empty())
                        break;  // (a public key)
                }
                // (A key with more than two primes, or with none, is for OpenSSL.)
                BIGNUM* third = nullptr;
                const bool more = EVP_PKEY_get_bn_param(pkey, OSSL_PKEY_PARAM_RSA_FACTOR3, &third) == 1;
                BN_clear_free(third);
                if (more || got.v[0].empty() || (!got.v[2].empty() && got.v[7].empty()))
                    return nullptr;
                got.type = EVP_PKEY_RSA;
                numbers = std::move(got);
            } else if (base == EVP_PKEY_ED25519 || base == EVP_PKEY_X25519) {
                numbers.type = base;
            } else {
                return nullptr;
            }
        }
        if (numbers.type != EVP_PKEY_RSA && numbers.type != EVP_PKEY_EC && numbers.v[0].empty()) {
#if PECHKA_CURVE25519
            if (!numbers.v[1].empty()) {
                setPublic(numbers);
                return &numbers;
            }
#endif
            const auto raw = [this](int i, auto* read) {
                unsigned char out[32];
                std::size_t len = sizeof out;
                if (read(evp(), out, &len) == 1)
                    numbers.v[i].assign(reinterpret_cast<char*>(out), len);
                OPENSSL_cleanse(out, sizeof out);
            };
            raw(0, EVP_PKEY_get_raw_public_key);
            raw(1, EVP_PKEY_get_raw_private_key);
        }
        return &numbers;
    }

    static constexpr const char* kRsaNames[8] = {OSSL_PKEY_PARAM_RSA_N, OSSL_PKEY_PARAM_RSA_E, OSSL_PKEY_PARAM_RSA_D, OSSL_PKEY_PARAM_RSA_FACTOR1,
                                                 OSSL_PKEY_PARAM_RSA_FACTOR2, OSSL_PKEY_PARAM_RSA_EXPONENT1, OSSL_PKEY_PARAM_RSA_EXPONENT2,
                                                 OSSL_PKEY_PARAM_RSA_COEFFICIENT1};
};

#if PECHKA_CURVE25519
/// A new pair of Ed25519 or X25519.
inline std::shared_ptr<Material> generate(int type)
{
    auto m = std::make_shared<Material>();
    m->numbers.type = type;
    m->numbers.v[1].resize(32);
    if (RAND_priv_bytes(reinterpret_cast<unsigned char*>(m->numbers.v[1].data()), 32) != 1)
        return nullptr;
    setPublic(m->numbers);
    return m;
}
#endif

/// A new pair on a curve.
inline std::shared_ptr<Material> generate(const Curve& curve)
{
    auto m = std::make_shared<Material>();
#if PECHKA_P384
    if (curve.nid == NID_secp384r1) {
        m->numbers.type = EVP_PKEY_EC;
        m->numbers.curve = &curve;
        m->numbers.v[0].assign(97, '\4');
        m->numbers.v[1].resize(48);
        const auto bytes = [](std::string& s) { return reinterpret_cast<std::uint8_t*>(s.data()); };
        return p384::generate(bytes(m->numbers.v[1]), bytes(m->numbers.v[0]) + 1) && m->settleCurve() ? m : nullptr;
    }
#endif
    m->ec = EC_KEY_new();
    if (!m->ec || EC_KEY_set_group(m->ec, curve.group()) != 1 || EC_KEY_generate_key(m->ec) != 1)
        return nullptr;
    unsigned char out[1 + 66 * 2];
    const std::size_t n = EC_POINT_point2oct(curve.group(), EC_KEY_get0_public_key(m->ec), POINT_CONVERSION_UNCOMPRESSED, out, sizeof out, nullptr);
    m->numbers.v[0].assign(reinterpret_cast<char*>(out), n);
    EC_KEY_priv2oct(m->ec, out, std::size_t(curve.size));
    m->numbers.v[1].assign(reinterpret_cast<char*>(out), std::size_t(curve.size));
    OPENSSL_cleanse(out, sizeof out);
    m->numbers.type = EVP_PKEY_EC;
    m->numbers.curve = &curve;
    return m;
}

}  // namespace pechka::keys
