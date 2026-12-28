// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Asymmetric keys on OpenSSL 3's EVP_PKEY, for Web Crypto and node:crypto. Each native is one OpenSSL operation; the
// algorithms' rules are in JavaScript (js/web/subtle.js, js/node/crypto_keys.js). A key is a native object that owns
// its EVP_PKEY. A native returns null when OpenSSL refuses; lastError() then gives OpenSSL's reason.
//
//   parse(data, kind, passphrase?) -> key | null | false (false: the key is encrypted and no passphrase was given)
//     kind: 0 PEM private, 1 PEM public or certificate, 2 DER PKCS#8, 3 DER PKCS#1 private, 4 DER SEC1, 5 DER SPKI,
//           6 DER PKCS#1 public
//   export(key, kind, cipher?, passphrase?) -> Uint8Array (DER) | string (PEM) | null
//     kind: 0 SPKI DER, 1 SPKI PEM, 2 PKCS#1 public DER, 3 PKCS#1 public PEM, 4 PKCS#8 DER, 5 PKCS#8 PEM,
//           6 PKCS#1 or SEC1 private DER, 7 the same as PEM
//   info(key) -> {type, priv, bits, curve?}        params(key) -> the key's numbers as bytes
//   fromParams(type, {..}) -> key | null           publicOf(key) -> key
//   generate(type, a, b, callback?) -> key | null, or callback(key | null)
//   sign(key, digest | null, data, padding, saltLength, p1363) -> Uint8Array | null
//   verify(key, digest | null, data, signature, padding, saltLength, p1363) -> bool
//   derive(privateKey, publicKey) -> Uint8Array | null
//   rsaCrypt(key, op, data, padding, oaepHash?, oaepLabel?) -> Uint8Array | null
//     op: 0 encrypt with the public key, 1 decrypt with the private key, 2 encrypt with the private key,
//         3 decrypt with the public key
//   hkdf(digest, key, salt, info, length) -> Uint8Array | null (no such digest) | false (too long)
//   modPow(base, exponent, modulus) -> Uint8Array   dhGroup(name) -> Uint8Array | null (the group's prime)
//   generatePrime(bits, safe, add?, rem?, callback?) -> Uint8Array | null   checkPrime(bytes, checks, callback?) -> bool
//   ecConvert(curve, point, form) -> Uint8Array | null   cipherInfo(name | nid) -> {..} | undefined
//   x509Parse(data) -> certificate | null   x509Info(c) -> {..}   x509PublicKey(c) -> key
//   x509Check(c, kind, name, flags) -> string | undefined   x509Verify(c, key) -> bool
//   x509CheckIssued(c, issuer) -> bool   x509CheckPrivateKey(c, key) -> bool
//   spkac(op, data) -> bool | Uint8Array | string | null   (op: 0 verify, 1 the public key as PEM, 2 the challenge)
//   lastError() -> string
// Windows has no OpenSSL: there the same natives are CNG's and this project's own (pkey_win_*.inc).
#include "kdf.hpp"
#include "pechka/rt/runtime.hpp"

#ifdef _WIN32
#include <windows.h>
#include <bcrypt.h>

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <cwchar>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <variant>
#include <vector>

#include "hash/digests.hpp"
#include "hash/md5.hpp"
#else
#include "pkey_own.hpp"
#include "text_codec.hpp"

#include <openssl/bn.h>
#include <openssl/core_names.h>
#include <openssl/dh.h>
#include <openssl/dsa.h>
#include <openssl/ec.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/kdf.h>
#include <openssl/param_build.h>
#include <openssl/pem.h>
#include <openssl/pkcs12.h>
#include <openssl/rsa.h>
#include <openssl/x509.h>
#include <openssl/x509v3.h>

#include <cstring>
#include <ctime>
#include <memory>
#include <string>
#include <vector>
#endif

namespace pechka {

#ifdef _WIN32
namespace {
#include "pkey_win_bn.inc"
#include "pkey_win_der.inc"
#include "pkey_win_curves.inc"
#include "pkey_win_natives.inc"
#else
namespace {

using script::CallInfo;
using script::Value;

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

struct Key
{
    std::shared_ptr<keys::Material> m;  // one for both keys of a pair
    bool priv = false;
    /// OpenSSL's object, or null when OpenSSL refuses the key's numbers.
    EVP_PKEY* pkey() const { return m->evp(); }
};
struct Cert
{
    X509* x = nullptr;
    ~Cert() { X509_free(x); }
};

const int kKeyKey = 0, kCertKey = 0;
const void* keyKey() { return &kKeyKey; }
const void* certKey() { return &kCertKey; }
void freeKey(void* p) { delete static_cast<Key*>(p); }
void freeCert(void* p) { delete static_cast<Cert*>(p); }

Value keyValue(script::Context& ctx, std::shared_ptr<keys::Material> m, bool priv)
{
    return m ? ctx.native(keyKey(), new Key{std::move(m), priv}, freeKey) : Value::null();
}
/// False for a key of a curve that OpenSSL reads and Bun does not: one with no point (it is at infinity), with a point in the hybrid
/// form, or with a private number that is zero, or the order or more.
bool isFair(EVP_PKEY* pkey)
{
    if (EVP_PKEY_get_base_id(pkey) != EVP_PKEY_EC)
        return true;
    BIGNUM *own = nullptr, *order = nullptr;
    const bool wrong = EVP_PKEY_get_bn_param(pkey, OSSL_PKEY_PARAM_PRIV_KEY, &own) == 1 && EVP_PKEY_get_bn_param(pkey, OSSL_PKEY_PARAM_EC_ORDER, &order) == 1
                       && (BN_is_zero(own) || BN_cmp(own, order) >= 0);
    BN_clear_free(own);
    BN_free(order);
    unsigned char point[256];
    char form[16] = "";
    std::size_t size = 0;
    const bool usual = EVP_PKEY_get_octet_string_param(pkey, OSSL_PKEY_PARAM_PUB_KEY, point, sizeof point, &size) == 1 && size > 1
                       && !(EVP_PKEY_get_utf8_string_param(pkey, OSSL_PKEY_PARAM_EC_POINT_CONVERSION_FORMAT, form, sizeof form, nullptr) == 1
                            && std::strcmp(form, OSSL_PKEY_EC_POINT_CONVERSION_FORMAT_HYBRID) == 0);
    ERR_clear_error();
    if (wrong || !usual)
        ERR_raise(ERR_LIB_EC, wrong ? EC_R_INVALID_PRIVATE_KEY : EC_R_INVALID_ENCODING);
    return !wrong && usual;
}
Value keyValue(script::Context& ctx, EVP_PKEY* pkey, bool priv)
{
    if (pkey && !isFair(pkey)) {
        EVP_PKEY_free(pkey);
        pkey = nullptr;
    }
    if (!pkey)
        return Value::null();
    auto m = std::make_shared<keys::Material>();
    m->pkey = pkey;
    return keyValue(ctx, std::move(m), priv);
}
/// A key of these numbers; null when they are no key.
std::shared_ptr<keys::Material> materialOf(keys::Numbers&& numbers)
{
    auto m = std::make_shared<keys::Material>();
    m->numbers = std::move(numbers);
    if (m->numbers.type == EVP_PKEY_EC && !m->settleCurve())
        return nullptr;
    if (m->numbers.type != EVP_PKEY_RSA || m->numbers.v[2].empty())
        return m;
    // OpenSSL prepares a private RSA key at its first use, for a third of what a signature takes. A program that signs with
    // the text of its key gets the key that it had before, while that one lives.
    static thread_local std::weak_ptr<keys::Material> last[4];
    static thread_local unsigned next = 0;
    for (const auto& weak : last)
        if (auto old = weak.lock(); old && std::equal(old->numbers.v, old->numbers.v + 8, m->numbers.v))
            return old;
    last[next++ % 4] = m;
    return m;
}
Key* keyOf(CallInfo& ci, int index)
{
    auto* k = static_cast<Key*>(ci.arg(index).nativeHandle(keyKey()));
    if (!k)
        ci.fail(script::ErrorCode::TypeError, "not a key");
    return k;
}

/// The bytes of a string (UTF-8) or a view, kept for the call.
struct Bytes
{
    std::string text;
    const unsigned char* data = nullptr;
    std::size_t size = 0;
    bool given = false;
    explicit Bytes(const Value& v)
    {
        if (v.isString()) {
            text = v.toString();
            data = reinterpret_cast<const unsigned char*>(text.data());
            size = text.size();
            given = true;
        } else if (!v.isNullish()) {
            const Value::Bytes b = v.bytes();
            data = b.data;
            size = b.size;
            given = true;
        }
        // (OpenSSL takes a pointer even for no bytes.)
        if (!data)
            data = reinterpret_cast<const unsigned char*>("");
    }
};

Value bytesValue(script::Context& ctx, const unsigned char* data, std::size_t size)
{
    Value u8 = ctx.newUint8Array(size);
    if (size)
        std::memcpy(u8.bytes().data, data, size);
    return u8;
}
Value bnValue(script::Context& ctx, const BIGNUM* bn, int pad = 0)
{
    const int n = std::max(BN_num_bytes(bn), pad);
    Value u8 = ctx.newUint8Array(std::size_t(n));
    if (n)
        BN_bn2binpad(bn, u8.bytes().data, n);
    return u8;
}
Value bioBytes(script::Context& ctx, BIO* bio, bool text)
{
    char* data = nullptr;
    const long n = BIO_get_mem_data(bio, &data);
    Value v = text ? ctx.str(std::string_view(data, std::size_t(n))) : bytesValue(ctx, reinterpret_cast<unsigned char*>(data), std::size_t(n));
    BIO_free(bio);
    return v;
}
BIGNUM* bnOf(const Value& v)
{
    const Bytes b(v);
    return BN_bin2bn(b.data, int(b.size), nullptr);
}

struct Passphrase
{
    const Bytes* bytes;
    bool missing = false;
};
int passphraseCallback(char* buf, int size, int, void* u)
{
    auto* p = static_cast<Passphrase*>(u);
    if (!p->bytes->given) {
        p->missing = true;
        return -1;
    }
    const int n = std::min(size, int(p->bytes->size));
    std::memcpy(buf, p->bytes->data, std::size_t(n));
    return n;
}

const char* typeName(int type)
{
    switch (type) {
    case EVP_PKEY_RSA: return "rsa";
    case EVP_PKEY_RSA_PSS: return "rsa-pss";
    case EVP_PKEY_EC: return "ec";
    case EVP_PKEY_ED25519: return "ed25519";
    case EVP_PKEY_X25519: return "x25519";
    case EVP_PKEY_ED448: return "ed448";
    case EVP_PKEY_X448: return "x448";
    case EVP_PKEY_DSA: return "dsa";
    case EVP_PKEY_DH: return "dh";
    default: return "unknown";
    }
}

/// The public point of the private number d on a curve, uncompressed.
std::vector<unsigned char> ecPublic(int nid, const BIGNUM* d)
{
    std::vector<unsigned char> out;
    EC_GROUP* group = EC_GROUP_new_by_curve_name(nid);
    if (!group)
        return out;
    EC_POINT* point = EC_POINT_new(group);
    if (EC_POINT_mul(group, point, d, nullptr, nullptr, nullptr) == 1) {
        out.resize(EC_POINT_point2oct(group, point, POINT_CONVERSION_UNCOMPRESSED, nullptr, 0, nullptr));
        EC_POINT_point2oct(group, point, POINT_CONVERSION_UNCOMPRESSED, out.data(), out.size(), nullptr);
    }
    EC_POINT_free(point);
    EC_GROUP_free(group);
    return out;
}

struct GenerateJob
{
    std::string type, curve;
    int bits = 0, qbits = 0;
    std::vector<unsigned char> exponent;
    EVP_PKEY* pkey = nullptr;
    std::shared_ptr<keys::Material> made;  // or `pkey`

    Value value(script::Context& ctx) { return made ? keyValue(ctx, std::move(made), true) : keyValue(ctx, pkey, true); }
    void run()
    {
        if (const keys::Curve* const known = type == "ec" ? keys::curveOf(OBJ_sn2nid(curve.c_str())) : nullptr) {
            made = keys::generate(*known);
            return;
        }
#if PECHKA_CURVE25519
        if (type == "ed25519" || type == "x25519") {
            made = keys::generate(type == "ed25519" ? EVP_PKEY_ED25519 : EVP_PKEY_X25519);
            return;
        }
#endif
        const char* name = type == "rsa" ? "RSA" : type == "rsa-pss" ? "RSA-PSS" : type == "ec" ? "EC" : type == "ed25519" ? "ED25519"
                         : type == "x25519" ? "X25519" : type == "ed448" ? "ED448" : type == "x448" ? "X448" : type == "dsa" ? "DSA"
                         : type == "dh" ? "DH" : nullptr;
        if (!name)
            return;
        EVP_PKEY_CTX* ctx = EVP_PKEY_CTX_new_from_name(nullptr, name, nullptr);
        if (!ctx)
            return;
        EVP_PKEY* params = nullptr;
        bool ok = true;
        if (type == "dsa") {
            // A DSA key is made from parameters, which are made first.
            ok = EVP_PKEY_paramgen_init(ctx) == 1 && EVP_PKEY_CTX_set_dsa_paramgen_bits(ctx, bits) == 1
                 && (qbits <= 0 || EVP_PKEY_CTX_set_dsa_paramgen_q_bits(ctx, qbits) == 1) && EVP_PKEY_paramgen(ctx, &params) == 1;
            EVP_PKEY_CTX_free(ctx);
            ctx = ok ? EVP_PKEY_CTX_new_from_pkey(nullptr, params, nullptr) : nullptr;
        }
        ok = ok && ctx && EVP_PKEY_keygen_init(ctx) == 1;
        if (ok && (type == "rsa" || type == "rsa-pss")) {
            ok = EVP_PKEY_CTX_set_rsa_keygen_bits(ctx, bits) == 1;
            if (ok && !exponent.empty()) {
                BIGNUM* e = BN_bin2bn(exponent.data(), int(exponent.size()), nullptr);
                ok = EVP_PKEY_CTX_set1_rsa_keygen_pubexp(ctx, e) == 1;
                BN_free(e);
            }
        } else if (ok && (type == "ec" || type == "dh")) {
            ok = EVP_PKEY_CTX_set_group_name(ctx, curve.c_str()) == 1;
        }
        if (ok && EVP_PKEY_keygen(ctx, &pkey) != 1)
            pkey = nullptr;
        EVP_PKEY_CTX_free(ctx);
        EVP_PKEY_free(params);
    }
};

struct PrimeJob
{
    int bits = 0;
    bool safe = false;
    int checks = 0;
    BIGNUM* add = nullptr;
    BIGNUM* rem = nullptr;
    BIGNUM* prime = nullptr;
    bool ok = false;
    ~PrimeJob()
    {
        BN_free(add);
        BN_free(rem);
        BN_free(prime);
    }
    void generate()
    {
        prime = BN_new();
        ok = BN_generate_prime_ex(prime, bits, safe ? 1 : 0, add, rem, nullptr) == 1;
    }
    void check()
    {
        BN_CTX* c = BN_CTX_new();
        ok = BN_check_prime(prime, c, nullptr) == 1;
        BN_CTX_free(c);
    }
};

/// A signature of two numbers as DER and as the two numbers side by side (IEEE P1363), each "size" bytes.
bool derToP1363(const unsigned char* der, std::size_t len, std::size_t size, std::vector<unsigned char>& out)
{
    const unsigned char* p = der;
    ECDSA_SIG* sig = d2i_ECDSA_SIG(nullptr, &p, long(len));
    if (!sig)
        return false;
    out.assign(size * 2, 0);
    const bool ok = BN_bn2binpad(ECDSA_SIG_get0_r(sig), out.data(), int(size)) > 0 && BN_bn2binpad(ECDSA_SIG_get0_s(sig), out.data() + size, int(size)) > 0;
    ECDSA_SIG_free(sig);
    return ok;
}
bool p1363ToDer(const unsigned char* raw, std::size_t len, std::size_t size, std::vector<unsigned char>& out)
{
    if (len != size * 2)
        return false;
    ECDSA_SIG* sig = ECDSA_SIG_new();
    ECDSA_SIG_set0(sig, BN_bin2bn(raw, int(size), nullptr), BN_bin2bn(raw + size, int(size), nullptr));
    const int n = i2d_ECDSA_SIG(sig, nullptr);
    out.resize(std::size_t(n > 0 ? n : 0));
    unsigned char* p = out.data();
    i2d_ECDSA_SIG(sig, &p);
    ECDSA_SIG_free(sig);
    return n > 0;
}
/// The bytes of one number of a key's signature: the order of the curve, or q of DSA.
std::size_t signaturePart(const Key* k)
{
    if (k->m->type() == EVP_PKEY_DSA) {
        BIGNUM* q = nullptr;
        EVP_PKEY_get_bn_param(k->pkey(), OSSL_PKEY_PARAM_FFC_Q, &q);
        const std::size_t n = q ? std::size_t(BN_num_bytes(q)) : 0;
        BN_free(q);
        return n;
    }
    return std::size_t(k->m->bits() + 7) / 8;
}

/// Whether the bytes of a point are in one of the two forms that Bun reads: not in the hybrid one, nor the point at infinity.
bool isUsual(const Bytes& point) { return point.size && point.data[0] >= 2 && point.data[0] <= 4; }
/// A key of `kCurves` or of RSA from its numbers, as `fromParams` gets them: null when they are no key, undefined when OpenSSL
/// has to make it.
Value keyOfParams(script::Context& ctx, const std::string& type, const Value& o)
{
    keys::Numbers numbers;
    const auto put = [&](int i, const char* name) {
        const Bytes b(o.get(name));
        const unsigned char *from = b.data, *const end = b.data + b.size;
        while (from != end && !*from)
            ++from;
        numbers.v[i].assign(reinterpret_cast<const char*>(from), std::size_t(end - from));
        return from != end;
    };
    if (type == "rsa") {
        numbers.type = EVP_PKEY_RSA;
        const bool priv = put(2, "d");
        if (!priv && Bytes(o.get("d")).given)
            return Value::null();  // (zero is no private number)
        if (!put(0, "n") || !put(1, "e") || (priv && !(put(3, "p") && put(4, "q") && put(5, "dp") && put(6, "dq") && put(7, "qi"))))
            return Value::undefined();
        return keyValue(ctx, materialOf(std::move(numbers)), priv);
    }
    const Bytes pub(o.get("pub"));
    if (type == "ec" && ((pub.given && !isUsual(pub)) || (Bytes(o.get("d")).given && !put(1, "d"))))
        return Value::null();
    numbers.curve = type == "ec" ? keys::curveOf(OBJ_sn2nid(o.get("curve").toString().c_str())) : nullptr;
    if (!numbers.curve)
        return Value::undefined();
    numbers.type = EVP_PKEY_EC;
    const std::size_t size = std::size_t(numbers.curve->size);
    const EC_GROUP* const group = numbers.curve->group();
    const bool priv = put(1, "d");
    EC_POINT* own = nullptr;
    if (priv) {
        // A private number out of the curve's range, or one that does not give the public point, is refused.
        BIGNUM* const d = BN_bin2bn(reinterpret_cast<const unsigned char*>(numbers.v[1].data()), int(numbers.v[1].size()), nullptr);
        own = EC_POINT_new(group);
        bool ok = numbers.v[1].size() <= size && BN_cmp(d, EC_GROUP_get0_order(group)) < 0;
#if PECHKA_P384
        if (std::uint8_t number[48], point[97]; ok && numbers.curve->nid == NID_secp384r1) {
            BN_bn2binpad(d, number, sizeof number);
            point[0] = 4;
            ok = p384::publicOf(point + 1, number) && EC_POINT_oct2point(group, own, point, sizeof point, nullptr) == 1;
            OPENSSL_cleanse(number, sizeof number);
        } else
#endif
            ok = ok && EC_POINT_mul(group, own, d, nullptr, nullptr, nullptr) == 1;
        BN_clear_free(d);
        if (!ok) {
            EC_POINT_free(own);
            return Value::null();
        }
        numbers.v[1].insert(0, size - numbers.v[1].size(), '\0');
    }
    if (!pub.given && own) {
        numbers.v[0].resize(1 + size * 2);
        EC_POINT_point2oct(group, own, POINT_CONVERSION_UNCOMPRESSED, reinterpret_cast<unsigned char*>(numbers.v[0].data()), numbers.v[0].size(), nullptr);
    } else if (pub.size == 1 + size * 2 && pub.data[0] == 4) {
        numbers.v[0].assign(reinterpret_cast<const char*>(pub.data), pub.size);
    } else {
        EC_POINT_free(own);
        return Value::undefined();
    }
    auto m = materialOf(std::move(numbers));
    const bool same = m && (!own || EC_POINT_cmp(group, own, EC_KEY_get0_public_key(m->ec), nullptr) == 0);
    EC_POINT_free(own);
    return same ? keyValue(ctx, std::move(m), priv) : Value::null();
}
/// What a key of `kCurves` signs: the digest of the data. No size: another key, or a digest that OpenSSL has to find or refuse.
struct CurveDigest
{
    unsigned char bytes[EVP_MAX_MD_SIZE];
    unsigned size = 0;
    CurveDigest(const Key* k, const Value& name, const Bytes& data)
    {
        const EVP_MD* const md = k->m->ec && name.isString() ? EVP_get_digestbyname(name.toString().c_str()) : nullptr;
        if (md && EVP_Digest(data.data, data.size, bytes, &size, md, nullptr) != 1)
            size = 0;
    }
};
const std::uint8_t* bytesOf(const std::string& s) { return reinterpret_cast<const std::uint8_t*>(s.data()); }
/// A key's DER as PEM.
Value pemValue(script::Context& ctx, int form, const std::string& der)
{
    static constexpr const char* labels[] = {"", "", "PRIVATE KEY", "RSA PRIVATE KEY", "EC PRIVATE KEY", "PUBLIC KEY", "RSA PUBLIC KEY"};
    std::string text((der.size() + 2) / 3 * 4, '\0'), out = std::string("-----BEGIN ") + labels[form] + "-----\n";
    encodeBase64Into(der, false, reinterpret_cast<std::uint8_t*>(text.data()));
    for (std::size_t at = 0; at < text.size(); at += 64)
        out.append(text, at, 64) += '\n';
    out.append("-----END ").append(labels[form]) += "-----\n";
    Value v = ctx.str(out);
    OPENSSL_cleanse(text.data(), text.size());
    OPENSSL_cleanse(out.data(), out.size());
    return v;
}

/// The sign or verify context of a key with the padding of RSA set.
bool signInit(EVP_MD_CTX* m, Key* k, const Value& digest, int padding, const Value& saltLength, bool verify)
{
    const EVP_MD* md = nullptr;
    if (digest.isString()) {
        md = EVP_get_digestbyname(digest.toString().c_str());
        if (!md)
            return false;
    }
    EVP_PKEY_CTX* pc = nullptr;
    if ((verify ? EVP_DigestVerifyInit(m, &pc, md, nullptr, k->pkey()) : EVP_DigestSignInit(m, &pc, md, nullptr, k->pkey())) != 1)
        return false;
    const int base = k->m->type();
    if (base != EVP_PKEY_RSA && base != EVP_PKEY_RSA_PSS)
        return true;
    if (padding && EVP_PKEY_CTX_set_rsa_padding(pc, padding) != 1)
        return false;
    if ((padding == RSA_PKCS1_PSS_PADDING || base == EVP_PKEY_RSA_PSS) && saltLength.isNumber() && EVP_PKEY_CTX_set_rsa_pss_saltlen(pc, saltLength.toInt()) != 1)
        return false;
    return true;
}

Value nameValue(script::Context& ctx, const X509_NAME* name)
{
    BIO* bio = BIO_new(BIO_s_mem());
    // One attribute on each line, as Node prints a name.
    X509_NAME_print_ex(bio, name, 0, ASN1_STRFLGS_ESC_CTRL | ASN1_STRFLGS_UTF8_CONVERT | XN_FLAG_SEP_MULTILINE | XN_FLAG_FN_SN);
    return bioBytes(ctx, bio, true);
}
Value timeValue(script::Context& ctx, const ASN1_TIME* t)
{
    BIO* bio = BIO_new(BIO_s_mem());
    ASN1_TIME_print(bio, t);
    return bioBytes(ctx, bio, true);
}
Value extensionValue(script::Context& ctx, X509* x, int nid)
{
    const int at = X509_get_ext_by_NID(x, nid, -1);
    if (at < 0)
        return Value::undefined();
    BIO* bio = BIO_new(BIO_s_mem());
    X509V3_EXT_print(bio, X509_get_ext(x, at), 0, 0);
    return bioBytes(ctx, bio, true);
}
Value fingerprintValue(script::Context& ctx, X509* x, const EVP_MD* md)
{
    unsigned char out[EVP_MAX_MD_SIZE];
    unsigned int n = 0;
    X509_digest(x, md, out, &n);
    std::string text;
    static const char digits[] = "0123456789ABCDEF";
    for (unsigned int i = 0; i < n; ++i) {
        if (i)
            text += ':';
        text += digits[out[i] >> 4];
        text += digits[out[i] & 15];
    }
    return ctx.str(text);
}

}  // namespace

void installPkeyNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("pkey", n);

    // lastError() -> [code, message] as Node names an OpenSSL error: "ERR_OSSL_PEM_NO_START_LINE" and OpenSSL's line.
    def(ctx, n, "lastError", [&ctx](CallInfo&) -> Value {
        const unsigned long e = ERR_peek_last_error();
        ERR_clear_error();
        if (!e)
            return Value::null();
        std::string code = "ERR_OSSL_";
        const int lib = ERR_GET_LIB(e);
        const char* prefix = lib == ERR_LIB_PEM ? "PEM_" : lib == ERR_LIB_EVP ? "EVP_" : lib == ERR_LIB_RSA ? "RSA_" : lib == ERR_LIB_EC ? "EC_"
                           : lib == ERR_LIB_ASN1 ? "ASN1_" : lib == ERR_LIB_X509 ? "X509_" : lib == ERR_LIB_BN ? "BN_" : lib == ERR_LIB_DH ? "DH_"
                           : lib == ERR_LIB_DSA ? "DSA_" : lib == ERR_LIB_PKCS12 ? "PKCS12_" : lib == ERR_LIB_CRYPTO ? "CRYPTO_" : "";
        code += prefix;
        const char* reason = ERR_reason_error_string(e);
        for (const char* p = reason ? reason : "ERROR"; *p; ++p)
            code += std::isalnum(static_cast<unsigned char>(*p)) ? char(std::toupper(static_cast<unsigned char>(*p))) : '_';
        char line[256];
        ERR_error_string_n(e, line, sizeof line);
        const Value pair[] = {ctx.str(code), ctx.str(line)};
        return ctx.array(pair, 2);
    }, 0);

    def(ctx, n, "parse", [&ctx](CallInfo& ci) -> Value {
        const Bytes data(ci.arg(0)), pass(ci.arg(2));
        const int kind = ci.arg(1).toInt();
        Passphrase pw{&pass};
        ERR_clear_error();
        const bool priv = kind == 0 || kind == 2 || kind == 3 || kind == 4;
        {
            keys::Numbers numbers;
            std::string der;
            keys::Text in(reinterpret_cast<const char*>(data.data), data.size), label;
            int form = kind;
            if (kind <= 1) {
                form = !keys::unpem(in, label, der) ? 0 : label == "PRIVATE KEY" ? keys::Pkcs8 : label == "RSA PRIVATE KEY" ? keys::Pkcs1Private
                     : label == "EC PRIVATE KEY" ? keys::Sec1 : label == "PUBLIC KEY" ? keys::Spki : label == "RSA PUBLIC KEY" ? keys::Pkcs1Public : 0;
                in = der;
            }
            const bool ok = form && priv == (form <= keys::Sec1) && keys::read(in, form, numbers);
            OPENSSL_cleanse(der.data(), der.size());
            if (ok)
                if (auto m = materialOf(std::move(numbers)))
                    return keyValue(ctx, std::move(m), priv);
            ERR_clear_error();
        }
        EVP_PKEY* pkey = nullptr;
        const unsigned char* p = data.data;
        if (kind == 0) {
            BIO* bio = BIO_new_mem_buf(data.data, int(data.size));
            pkey = PEM_read_bio_PrivateKey(bio, nullptr, passphraseCallback, &pw);
            BIO_free(bio);
        } else if (kind == 1) {
            const std::string_view text(reinterpret_cast<const char*>(data.data), data.size);
            BIO* bio = BIO_new_mem_buf(data.data, int(data.size));
            if (text.find("BEGIN RSA PUBLIC KEY") != std::string_view::npos) {
                char *name = nullptr, *header = nullptr;
                unsigned char* der = nullptr;
                long len = 0;
                if (PEM_read_bio(bio, &name, &header, &der, &len) == 1) {
                    const unsigned char* q = der;
                    pkey = d2i_PublicKey(EVP_PKEY_RSA, nullptr, &q, len);
                }
                OPENSSL_free(name);
                OPENSSL_free(header);
                OPENSSL_free(der);
            } else if (text.find("BEGIN CERTIFICATE") != std::string_view::npos) {
                X509* x = PEM_read_bio_X509(bio, nullptr, nullptr, nullptr);
                if (x)
                    pkey = X509_get_pubkey(x);
                X509_free(x);
            } else {
                pkey = PEM_read_bio_PUBKEY(bio, nullptr, nullptr, nullptr);
            }
            BIO_free(bio);
        } else if (kind == 2) {
            PKCS8_PRIV_KEY_INFO* p8 = d2i_PKCS8_PRIV_KEY_INFO(nullptr, &p, long(data.size));
            if (p8) {
                pkey = EVP_PKCS82PKEY(p8);
                PKCS8_PRIV_KEY_INFO_free(p8);
            } else {
                BIO* bio = BIO_new_mem_buf(data.data, int(data.size));
                pkey = d2i_PKCS8PrivateKey_bio(bio, nullptr, passphraseCallback, &pw);
                BIO_free(bio);
            }
        } else if (kind == 3 || kind == 4) {
            pkey = d2i_PrivateKey(kind == 3 ? EVP_PKEY_RSA : EVP_PKEY_EC, nullptr, &p, long(data.size));
        } else if (kind == 5) {
            pkey = d2i_PUBKEY(nullptr, &p, long(data.size));
        } else if (kind == 6) {
            pkey = d2i_PublicKey(EVP_PKEY_RSA, nullptr, &p, long(data.size));
        }
        if (!pkey && pw.missing)
            return Value(false);
        return keyValue(ctx, pkey, priv);
    }, 3);

    def(ctx, n, "export", [&ctx](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        const int kind = ci.arg(1).toInt();
        const Bytes pass(ci.arg(3));
        const EVP_CIPHER* enc = nullptr;
        ERR_clear_error();
        if (ci.arg(2).isString()) {
            enc = EVP_get_cipherbyname(ci.arg(2).toString().c_str());
            if (!enc)
                return Value::null();
        }
        if (kind >= 4 && !k->priv)
            return Value::null();
        if (const keys::Numbers* const numbers = enc ? nullptr : k->m->known()) {
            const int form = kind <= 1 ? keys::Spki : kind <= 3 ? keys::Pkcs1Public : kind <= 5 ? keys::Pkcs8
                           : numbers->type == EVP_PKEY_RSA ? keys::Pkcs1Private : numbers->type == EVP_PKEY_EC ? keys::Sec1 : 0;
            if (form && (form != keys::Pkcs1Public || numbers->type == EVP_PKEY_RSA)) {
                std::string der = keys::write(*numbers, form);
                Value out = kind & 1 ? pemValue(ctx, form, der) : bytesValue(ctx, reinterpret_cast<const unsigned char*>(der.data()), der.size());
                OPENSSL_cleanse(der.data(), der.size());
                return out;
            }
        }
        char* pw = const_cast<char*>(reinterpret_cast<const char*>(pass.data));
        BIO* bio = BIO_new(BIO_s_mem());
        int ok = 0;
        if (kind == 0) {
            ok = i2d_PUBKEY_bio(bio, k->pkey());
        } else if (kind == 1) {
            ok = PEM_write_bio_PUBKEY(bio, k->pkey());
        } else if (kind == 2 || kind == 3) {
            unsigned char* der = nullptr;
            const int len = i2d_PublicKey(k->pkey(), &der);
            if (len > 0)
                ok = kind == 2 ? BIO_write(bio, der, len) == len : PEM_write_bio(bio, "RSA PUBLIC KEY", "", der, len) > 0;
            OPENSSL_free(der);
        } else if (kind == 4) {
            ok = i2d_PKCS8PrivateKey_bio(bio, k->pkey(), enc, pw, int(pass.size), nullptr, nullptr);
        } else if (kind == 5) {
            ok = PEM_write_bio_PKCS8PrivateKey(bio, k->pkey(), enc, pw, int(pass.size), nullptr, nullptr);
        } else if (kind == 6) {
            unsigned char* der = nullptr;
            const int len = i2d_PrivateKey(k->pkey(), &der);
            if (len > 0)
                ok = BIO_write(bio, der, len) == len;
            OPENSSL_free(der);
        } else if (kind == 7) {
            ok = PEM_write_bio_PrivateKey_traditional(bio, k->pkey(), enc, reinterpret_cast<const unsigned char*>(pw), int(pass.size), nullptr, nullptr);
        }
        if (ok != 1) {
            BIO_free(bio);
            return Value::null();
        }
        return bioBytes(ctx, bio, kind == 1 || kind == 3 || kind == 5 || kind == 7);
    }, 4);

    def(ctx, n, "info", [&ctx](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        Value o = ctx.object();
        o.set("type", ctx.str(typeName(k->m->type())));
        o.set("priv", Value(k->priv));
        o.set("bits", Value(std::int32_t(k->m->bits())));
        char curve[80];
        std::size_t len = 0;
        if (k->m->numbers.type) {
            if (k->m->numbers.curve)
                o.set("curve", ctx.str(OBJ_nid2sn(k->m->numbers.curve->nid)));
        } else if (EVP_PKEY_get_utf8_string_param(k->pkey(), OSSL_PKEY_PARAM_GROUP_NAME, curve, sizeof curve, &len) == 1)
            o.set("curve", ctx.str(std::string_view(curve, len)));
        return o;
    }, 1);

    def(ctx, n, "params", [&ctx](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        Value o = ctx.object();
        const int base = k->m->type();
        if (const keys::Numbers* const numbers = k->m->known()) {
            const auto put = [&](const char* name, const std::string& v, std::size_t from = 0) {
                if (!v.empty())
                    o.set(name, bytesValue(ctx, reinterpret_cast<const unsigned char*>(v.data()) + from, v.size() - from));
            };
            if (base == EVP_PKEY_RSA) {
                static constexpr const char* names[] = {"n", "e", "d", "p", "q", "dp", "dq", "qi"};
                for (int i = 0; i < (k->priv ? 8 : 2); ++i)
                    put(names[i], numbers->v[i]);
            } else if (base == EVP_PKEY_EC) {
                const std::size_t size = std::size_t(numbers->curve->size);
                put("x", numbers->v[0].substr(0, 1 + size), 1);
                put("y", numbers->v[0], 1 + size);
                if (k->priv)
                    put("d", numbers->v[1]);
            } else {
                put("pub", numbers->v[0]);
                if (k->priv)
                    put("priv", numbers->v[1]);
            }
            return o;
        }
        const auto number = [&](const char* name, const char* param, int pad = 0) {
            BIGNUM* bn = nullptr;
            if (EVP_PKEY_get_bn_param(k->pkey(), param, &bn) == 1)
                o.set(name, bnValue(ctx, bn, pad));
            BN_clear_free(bn);
        };
        if (base == EVP_PKEY_RSA || base == EVP_PKEY_RSA_PSS) {
            number("n", OSSL_PKEY_PARAM_RSA_N);
            number("e", OSSL_PKEY_PARAM_RSA_E);
            if (k->priv) {
                number("d", OSSL_PKEY_PARAM_RSA_D);
                number("p", OSSL_PKEY_PARAM_RSA_FACTOR1);
                number("q", OSSL_PKEY_PARAM_RSA_FACTOR2);
                number("dp", OSSL_PKEY_PARAM_RSA_EXPONENT1);
                number("dq", OSSL_PKEY_PARAM_RSA_EXPONENT2);
                number("qi", OSSL_PKEY_PARAM_RSA_COEFFICIENT1);
            }
        } else if (base == EVP_PKEY_EC) {
            // Each number as long as the curve's field, as JWK and the raw point have them.
            const int size = (k->m->bits() + 7) / 8;
            number("x", OSSL_PKEY_PARAM_EC_PUB_X, size);
            number("y", OSSL_PKEY_PARAM_EC_PUB_Y, size);
            if (k->priv)
                number("d", OSSL_PKEY_PARAM_PRIV_KEY, size);
        } else if (base == EVP_PKEY_DSA || base == EVP_PKEY_DH) {
            number("p", OSSL_PKEY_PARAM_FFC_P);
            number("q", OSSL_PKEY_PARAM_FFC_Q);
            number("g", OSSL_PKEY_PARAM_FFC_G);
            number("pub", OSSL_PKEY_PARAM_PUB_KEY);
            if (k->priv)
                number("priv", OSSL_PKEY_PARAM_PRIV_KEY);
        } else {
            unsigned char raw[64];
            std::size_t len = sizeof raw;
            if (EVP_PKEY_get_raw_public_key(k->pkey(), raw, &len) == 1)
                o.set("pub", bytesValue(ctx, raw, len));
            len = sizeof raw;
            if (k->priv && EVP_PKEY_get_raw_private_key(k->pkey(), raw, &len) == 1)
                o.set("priv", bytesValue(ctx, raw, len));
            OPENSSL_cleanse(raw, sizeof raw);
        }
        return o;
    }, 1);

    // [kind, member...] of a key's JWK, the members in Node's order as base64url text (kinds: kJwkKinds of crypto_keys.js); null
    // for a key that `params` has to be asked about.
    def(ctx, n, "jwk", [&ctx](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        const keys::Numbers* const numbers = k->m->known();
        const bool priv = ci.arg(1).toBool() && k->priv;
        if (!numbers)
            return Value::null();
        Value out[9];
        std::size_t count = 1;
        const auto put = [&](std::string_view v) {
            out[count++] = ctx.strFill8((v.size() * 8 + 5) / 6, [&](std::uint8_t* to) { encodeBase64Into(v, true, to); });
        };
        int kind;
        std::size_t used = priv ? 2 : 1;
        switch (k->m->type()) {
        case EVP_PKEY_RSA: kind = 0; used = priv ? 8 : 2; break;
        case EVP_PKEY_ED25519: kind = 1; break;
        case EVP_PKEY_X25519: kind = 2; break;
        case EVP_PKEY_EC:
            switch (numbers->curve->nid) {
            case NID_X9_62_prime256v1: kind = 3; break;
            case NID_secp384r1: kind = 4; break;
            case NID_secp521r1: kind = 5; break;
            default: return Value::null();
            }
            break;
        default: return Value::null();
        }
        for (std::size_t i = 0; i < used; ++i)
            if (numbers->v[i].empty())
                return Value::null();
        out[0] = Value(std::int32_t(kind));
        std::size_t next = 0;
        if (kind >= 3) {
            const std::string_view point = numbers->v[next++];
            const std::size_t size = std::size_t(numbers->curve->size);
            put(point.substr(1, size));
            put(point.substr(1 + size));
        }
        for (; next < used; ++next)
            put(numbers->v[next]);
        return ctx.array(out, count);
    }, 2);

    def(ctx, n, "fromParams", [&ctx](CallInfo& ci) -> Value {
        const std::string type = ci.arg(0).toString();
        const Value o = ci.arg(1);
        ERR_clear_error();
        if (type == "ed25519" || type == "x25519" || type == "ed448" || type == "x448") {
            const int id = type == "ed25519" ? EVP_PKEY_ED25519 : type == "x25519" ? EVP_PKEY_X25519 : type == "ed448" ? EVP_PKEY_ED448 : EVP_PKEY_X448;
            const Value priv = o.get("priv");
            const Bytes raw(priv.isNullish() ? o.get("pub") : priv);
            if (raw.size == 32 && (id == EVP_PKEY_ED25519 || id == EVP_PKEY_X25519)) {
                keys::Numbers numbers;
                numbers.type = id;
                numbers.v[priv.isNullish() ? 0 : 1].assign(reinterpret_cast<const char*>(raw.data), raw.size);
                return keyValue(ctx, materialOf(std::move(numbers)), !priv.isNullish());
            }
            EVP_PKEY* pkey = priv.isNullish() ? EVP_PKEY_new_raw_public_key(id, nullptr, raw.data, raw.size)
                                              : EVP_PKEY_new_raw_private_key(id, nullptr, raw.data, raw.size);
            return keyValue(ctx, pkey, !priv.isNullish());
        }
        if (Value own = keyOfParams(ctx, type, o); !own.isUndefined())
            return own;
        OSSL_PARAM_BLD* bld = OSSL_PARAM_BLD_new();
        std::vector<BIGNUM*> numbers;
        const auto number = [&](const char* name, const char* param) {
            const Value v = o.get(name);
            if (v.isNullish())
                return false;
            numbers.push_back(bnOf(v));
            OSSL_PARAM_BLD_push_BN(bld, param, numbers.back());
            return true;
        };
        bool priv = false;
        const char* name = nullptr;
        std::string curve;
        std::vector<unsigned char> point;
        if (type == "rsa") {
            name = "RSA";
            number("n", OSSL_PKEY_PARAM_RSA_N);
            number("e", OSSL_PKEY_PARAM_RSA_E);
            priv = number("d", OSSL_PKEY_PARAM_RSA_D);
            number("p", OSSL_PKEY_PARAM_RSA_FACTOR1);
            number("q", OSSL_PKEY_PARAM_RSA_FACTOR2);
            number("dp", OSSL_PKEY_PARAM_RSA_EXPONENT1);
            number("dq", OSSL_PKEY_PARAM_RSA_EXPONENT2);
            number("qi", OSSL_PKEY_PARAM_RSA_COEFFICIENT1);
        } else if (type == "ec") {
            name = "EC";
            curve = o.get("curve").toString();
            OSSL_PARAM_BLD_push_utf8_string(bld, OSSL_PKEY_PARAM_GROUP_NAME, curve.c_str(), 0);
            priv = number("d", OSSL_PKEY_PARAM_PRIV_KEY);
            const Value pub = o.get("pub");
            if (!pub.isNullish()) {
                const Bytes b(pub);
                point.assign(b.data, b.data + b.size);
            } else if (priv) {
                point = ecPublic(OBJ_sn2nid(curve.c_str()), numbers.back());
            }
            OSSL_PARAM_BLD_push_octet_string(bld, OSSL_PKEY_PARAM_PUB_KEY, point.data(), point.size());
        } else if (type == "dh") {
            name = "DH";
            number("p", OSSL_PKEY_PARAM_FFC_P);
            number("g", OSSL_PKEY_PARAM_FFC_G);
            number("pub", OSSL_PKEY_PARAM_PUB_KEY);
            priv = number("priv", OSSL_PKEY_PARAM_PRIV_KEY);
        }
        EVP_PKEY* pkey = nullptr;
        OSSL_PARAM* params = OSSL_PARAM_BLD_to_param(bld);
        EVP_PKEY_CTX* pc = name ? EVP_PKEY_CTX_new_from_name(nullptr, name, nullptr) : nullptr;
        if (pc && params && EVP_PKEY_fromdata_init(pc) == 1 && EVP_PKEY_fromdata(pc, &pkey, priv ? EVP_PKEY_KEYPAIR : EVP_PKEY_PUBLIC_KEY, params) != 1)
            pkey = nullptr;
        // A private number out of the curve's range, or one that does not give the public point, is refused.
        if (pkey && type == "ec" && priv) {
            EVP_PKEY_CTX* check = EVP_PKEY_CTX_new_from_pkey(nullptr, pkey, nullptr);
            if (EVP_PKEY_check(check) != 1) {
                EVP_PKEY_free(pkey);
                pkey = nullptr;
            }
            EVP_PKEY_CTX_free(check);
        }
        EVP_PKEY_CTX_free(pc);
        OSSL_PARAM_free(params);
        OSSL_PARAM_BLD_free(bld);
        for (BIGNUM* bn : numbers)
            BN_clear_free(bn);
        return keyValue(ctx, pkey, priv);
    }, 2);

    def(ctx, n, "publicOf", [&ctx](CallInfo& ci) -> Value {
        // (The same pair, as in Node: a handle that is not `priv` gives nothing away of its private part.)
        Key* k = keyOf(ci, 0);
        return k->priv ? keyValue(ctx, k->m, false) : ci.arg(0);
    }, 1);

    def(ctx, n, "generate", [&rt](CallInfo& ci) -> Value {
        auto job = std::make_shared<GenerateJob>();
        job->type = ci.arg(0).toString();
        if (ci.arg(1).isString())
            job->curve = ci.arg(1).toString();
        else if (ci.arg(1).isNumber())
            job->bits = ci.arg(1).toInt();
        if (ci.arg(2).isNumber()) {
            job->qbits = ci.arg(2).toInt();
        } else if (!ci.arg(2).isNullish()) {
            const Bytes e(ci.arg(2));
            job->exponent.assign(e.data, e.data + e.size);
        }
        const Value cb = ci.arg(3);
        if (!cb.isFunction()) {
            job->run();
            return job->value(rt.context());
        }
        rt.runBlocking([job] { job->run(); }, [&rt, job, cb] { cb.call({job->value(rt.context())}); });
        return Value::undefined();
    }, 4);

    def(ctx, n, "sign", [&ctx](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        const Bytes data(ci.arg(2));
        ERR_clear_error();
        if (CurveDigest digest(k, ci.arg(1), data); digest.size && k->priv) {
#if PECHKA_P384
            if (k->m->numbers.curve->nid == NID_secp384r1) {
                unsigned char raw[96];
                std::vector<unsigned char> der;
                if (!p384::sign(raw, digest.bytes, digest.size, bytesOf(k->m->numbers.v[1])))
                    return Value::null();
                if (ci.arg(5).toBool())
                    return bytesValue(ctx, raw, sizeof raw);
                return p1363ToDer(raw, sizeof raw, 48, der) ? bytesValue(ctx, der.data(), der.size()) : Value::null();
            }
#endif
            ECDSA_SIG* const sig = ECDSA_do_sign(digest.bytes, int(digest.size), k->m->ec);
            if (!sig)
                return Value::null();
            unsigned char out[160], *end = out;
            int len = 2 * k->m->numbers.curve->size;
            if (ci.arg(5).toBool()) {
                BN_bn2binpad(ECDSA_SIG_get0_r(sig), out, len / 2);
                BN_bn2binpad(ECDSA_SIG_get0_s(sig), out + len / 2, len / 2);
            } else {
                len = i2d_ECDSA_SIG(sig, &end);
            }
            ECDSA_SIG_free(sig);
            return bytesValue(ctx, out, std::size_t(len));
        }
#if PECHKA_CURVE25519
        if (k->priv && k->m->type() == EVP_PKEY_ED25519 && !ci.arg(1).isString() && !ci.arg(5).toBool()) {
            const keys::Numbers& numbers = *k->m->known();
            unsigned char out[64];
            curve25519::sign(out, data.data, data.size, bytesOf(numbers.v[1]), bytesOf(numbers.v[0]));
            return bytesValue(ctx, out, sizeof out);
        }
#endif
        EVP_MD_CTX* m = EVP_MD_CTX_new();
        std::vector<unsigned char> out;
        std::size_t len = 0;
        bool ok = k->priv && signInit(m, k, ci.arg(1), ci.arg(3).toInt(), ci.arg(4), false) && EVP_DigestSign(m, nullptr, &len, data.data, data.size) == 1;
        if (ok) {
            out.resize(len);
            ok = EVP_DigestSign(m, out.data(), &len, data.data, data.size) == 1;
        }
        EVP_MD_CTX_free(m);
        if (ok && ci.arg(5).toBool()) {
            std::vector<unsigned char> raw;
            ok = derToP1363(out.data(), len, signaturePart(k), raw);
            out.swap(raw);
            len = out.size();
        }
        return ok ? bytesValue(ctx, out.data(), len) : Value::null();
    }, 6);

    def(ctx, n, "verify", [](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        const Bytes data(ci.arg(2)), sig(ci.arg(3));
        ERR_clear_error();
        std::vector<unsigned char> der;
        const unsigned char* s = sig.data;
        std::size_t len = sig.size;
        if (ci.arg(6).toBool()) {
            if (!p1363ToDer(sig.data, sig.size, signaturePart(k), der))
                return Value(false);
            s = der.data();
            len = der.size();
        }
        if (CurveDigest digest(k, ci.arg(1), data); digest.size) {
#if PECHKA_P384
            if (k->m->numbers.curve->nid == NID_secp384r1) {
                // (Only the one form that the numbers have in DER.)
                std::vector<unsigned char> raw, again;
                return Value(derToP1363(s, len, 48, raw) && p1363ToDer(raw.data(), raw.size(), 48, again) && again.size() == len && !std::memcmp(again.data(), s, len)
                             && p384::verify(raw.data(), digest.bytes, digest.size, bytesOf(k->m->numbers.v[0]) + 1));
            }
#endif
            return Value(ECDSA_verify(0, digest.bytes, int(digest.size), s, int(len), k->m->ec) == 1);
        }
#if PECHKA_CURVE25519
        if (k->m->type() == EVP_PKEY_ED25519 && !ci.arg(1).isString())
            return Value(len == 64 && curve25519::verify(s, data.data, data.size, bytesOf(k->m->known()->v[0])));
#endif
        EVP_MD_CTX* m = EVP_MD_CTX_new();
        const bool init = signInit(m, k, ci.arg(1), ci.arg(4).toInt(), ci.arg(5), true);
        const bool ok = init && EVP_DigestVerify(m, s, len, data.data, data.size) == 1;
        EVP_MD_CTX_free(m);
        // null: the key or its options cannot verify; false: the signature is not the data's.
        return init ? Value(ok) : Value::null();
    }, 7);

    def(ctx, n, "derive", [&ctx](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        Key* peer = keyOf(ci, 1);
        ERR_clear_error();
        if (k->priv && k->m->ec && peer->m->ec && k->m->numbers.curve == peer->m->numbers.curve) {
            unsigned char out[66];
#if PECHKA_P384
            if (k->m->numbers.curve->nid == NID_secp384r1) {
                Value v = p384::derive(out, bytesOf(k->m->numbers.v[1]), bytesOf(peer->m->numbers.v[0]) + 1) ? bytesValue(ctx, out, 48) : Value::null();
                OPENSSL_cleanse(out, sizeof out);
                return v;
            }
#endif
            const int len = ECDH_compute_key(out, sizeof out, EC_KEY_get0_public_key(peer->m->ec), k->m->ec, nullptr);
            Value v = len > 0 ? bytesValue(ctx, out, std::size_t(len)) : Value::null();
            OPENSSL_cleanse(out, sizeof out);
            return v;
        }
#if PECHKA_CURVE25519
        if (k->priv && k->m->type() == EVP_PKEY_X25519 && peer->m->type() == EVP_PKEY_X25519) {
            unsigned char out[32];
            const bool ok = curve25519::derive(out, bytesOf(k->m->known()->v[1]), bytesOf(peer->m->known()->v[0]));
            Value v = ok ? bytesValue(ctx, out, sizeof out) : Value::null();
            OPENSSL_cleanse(out, sizeof out);
            return v;
        }
#endif
        EVP_PKEY_CTX* pc = EVP_PKEY_CTX_new_from_pkey(nullptr, k->pkey(), nullptr);
        std::vector<unsigned char> out;
        std::size_t len = 0;
        bool ok = pc && k->priv && EVP_PKEY_derive_init(pc) == 1 && EVP_PKEY_derive_set_peer(pc, peer->pkey()) == 1 && EVP_PKEY_derive(pc, nullptr, &len) == 1;
        if (ok) {
            out.resize(len);
            ok = EVP_PKEY_derive(pc, out.data(), &len) == 1;
        }
        EVP_PKEY_CTX_free(pc);
        return ok ? bytesValue(ctx, out.data(), len) : Value::null();
    }, 2);

    def(ctx, n, "rsaCrypt", [&ctx](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        const int op = ci.arg(1).toInt(), padding = ci.arg(3).toInt();
        const Bytes data(ci.arg(2)), label(ci.arg(5));
        ERR_clear_error();
        if ((op == 1 || op == 2) && !k->priv)
            return Value::null();
        EVP_PKEY_CTX* pc = EVP_PKEY_CTX_new_from_pkey(nullptr, k->pkey(), nullptr);
        bool ok = pc && (op == 0 ? EVP_PKEY_encrypt_init(pc) : op == 1 ? EVP_PKEY_decrypt_init(pc) : op == 2 ? EVP_PKEY_sign_init(pc) : EVP_PKEY_verify_recover_init(pc)) == 1
                  && EVP_PKEY_CTX_set_rsa_padding(pc, padding) == 1;
        if (ok && padding == RSA_PKCS1_OAEP_PADDING) {
            if (ci.arg(4).isString()) {
                const EVP_MD* md = EVP_get_digestbyname(ci.arg(4).toString().c_str());
                ok = md && EVP_PKEY_CTX_set_rsa_oaep_md(pc, md) == 1 && EVP_PKEY_CTX_set_rsa_mgf1_md(pc, md) == 1;
            }
            if (ok && label.size) {
                // (The context takes the label as its own.)
                void* copy = OPENSSL_memdup(label.data, label.size);
                ok = EVP_PKEY_CTX_set0_rsa_oaep_label(pc, copy, int(label.size)) == 1;
                if (!ok)
                    OPENSSL_free(copy);
            }
        }
        std::vector<unsigned char> out;
        std::size_t len = 0;
        const auto run = [&](unsigned char* to) {
            return (op == 0 ? EVP_PKEY_encrypt(pc, to, &len, data.data, data.size) : op == 1 ? EVP_PKEY_decrypt(pc, to, &len, data.data, data.size)
                    : op == 2 ? EVP_PKEY_sign(pc, to, &len, data.data, data.size) : EVP_PKEY_verify_recover(pc, to, &len, data.data, data.size)) == 1;
        };
        ok = ok && run(nullptr);
        if (ok) {
            out.resize(len);
            ok = run(out.data());
        }
        EVP_PKEY_CTX_free(pc);
        return ok ? bytesValue(ctx, out.data(), len) : Value::null();
    }, 6);

    def(ctx, n, "hkdf", [&ctx](CallInfo& ci) -> Value {
        const std::string name = ci.arg(0).toString();
        const Bytes key(ci.arg(1)), salt(ci.arg(2)), info(ci.arg(3));
        const std::size_t len = std::size_t(ci.arg(4).toDouble());
        if (const kdf::Hash* const hash = kdf::find(name)) {
            const auto span = [](const Bytes& b) { return kdf::Span(reinterpret_cast<const char*>(b.data), b.size); };
            Value out = ctx.newUint8Array(std::min<std::size_t>(len, 255 * EVP_MAX_MD_SIZE));
            return kdf::hkdf(*hash, span(key), span(salt), span(info), out.bytes().data, len) ? out : Value(false);
        }
        const EVP_MD* md = EVP_get_digestbyname(name.c_str());
        if (!md)
            return Value::null();
        if (len > std::size_t(255 * EVP_MD_get_size(md)))
            return Value(false);
        ERR_clear_error();
        EVP_KDF* kdf = EVP_KDF_fetch(nullptr, "HKDF", nullptr);
        EVP_KDF_CTX* kc = EVP_KDF_CTX_new(kdf);
        EVP_KDF_free(kdf);
        OSSL_PARAM params[] = {
            OSSL_PARAM_construct_utf8_string(OSSL_KDF_PARAM_DIGEST, const_cast<char*>(EVP_MD_get0_name(md)), 0),
            OSSL_PARAM_construct_octet_string(OSSL_KDF_PARAM_KEY, const_cast<unsigned char*>(key.data), key.size),
            OSSL_PARAM_construct_octet_string(OSSL_KDF_PARAM_SALT, const_cast<unsigned char*>(salt.data), salt.size),
            OSSL_PARAM_construct_octet_string(OSSL_KDF_PARAM_INFO, const_cast<unsigned char*>(info.data), info.size),
            OSSL_PARAM_construct_end(),
        };
        std::vector<unsigned char> out(len ? len : 1);
        const bool ok = kc && (len == 0 || EVP_KDF_derive(kc, out.data(), len, params) == 1);
        EVP_KDF_CTX_free(kc);
        return ok ? bytesValue(ctx, out.data(), len) : Value::null();
    }, 5);

    def(ctx, n, "modPow", [&ctx](CallInfo& ci) -> Value {
        BIGNUM *b = bnOf(ci.arg(0)), *e = bnOf(ci.arg(1)), *m = bnOf(ci.arg(2)), *r = BN_new();
        BN_CTX* bc = BN_CTX_new();
        const bool ok = !BN_is_zero(m) && BN_mod_exp(r, b, e, m, bc) == 1;
        Value out = ok ? bnValue(ctx, r) : Value::null();
        BN_CTX_free(bc);
        BN_free(b);
        BN_clear_free(e);
        BN_free(m);
        BN_clear_free(r);
        return out;
    }, 3);
    def(ctx, n, "dhGroup", [&ctx](CallInfo& ci) -> Value {
        const std::string name = ci.arg(0).toString();
        BIGNUM* p = name == "modp1" ? BN_get_rfc2409_prime_768(nullptr) : name == "modp2" ? BN_get_rfc2409_prime_1024(nullptr)
                  : name == "modp5" ? BN_get_rfc3526_prime_1536(nullptr) : name == "modp14" ? BN_get_rfc3526_prime_2048(nullptr)
                  : name == "modp15" ? BN_get_rfc3526_prime_3072(nullptr) : name == "modp16" ? BN_get_rfc3526_prime_4096(nullptr)
                  : name == "modp17" ? BN_get_rfc3526_prime_6144(nullptr) : name == "modp18" ? BN_get_rfc3526_prime_8192(nullptr) : nullptr;
        if (!p)
            return Value::null();
        Value out = bnValue(ctx, p);
        BN_free(p);
        return out;
    }, 1);
    def(ctx, n, "generatePrime", [&rt](CallInfo& ci) -> Value {
        auto job = std::make_shared<PrimeJob>();
        job->bits = ci.arg(0).toInt();
        job->safe = ci.arg(1).toBool();
        if (!ci.arg(2).isNullish())
            job->add = bnOf(ci.arg(2));
        if (!ci.arg(3).isNullish())
            job->rem = bnOf(ci.arg(3));
        const Value cb = ci.arg(4);
        if (!cb.isFunction()) {
            job->generate();
            return job->ok ? bnValue(rt.context(), job->prime, (job->bits + 7) / 8) : Value::null();
        }
        rt.runBlocking([job] { job->generate(); }, [&rt, job, cb] {
            cb.call({job->ok ? bnValue(rt.context(), job->prime, (job->bits + 7) / 8) : Value::null()});
        });
        return Value::undefined();
    }, 5);
    def(ctx, n, "checkPrime", [&rt](CallInfo& ci) -> Value {
        auto job = std::make_shared<PrimeJob>();
        job->prime = bnOf(ci.arg(0));
        const Value cb = ci.arg(2);
        if (!cb.isFunction()) {
            job->check();
            return Value(job->ok);
        }
        rt.runBlocking([job] { job->check(); }, [job, cb] { cb.call({Value(job->ok)}); });
        return Value::undefined();
    }, 3);

    def(ctx, n, "ecConvert", [&ctx](CallInfo& ci) -> Value {
        const Bytes in(ci.arg(1));
        const int form = ci.arg(2).toInt();
        const int nid = OBJ_sn2nid(ci.arg(0).toString().c_str());
        const keys::Curve* const known = keys::curveOf(nid);
        const EC_GROUP* const group = known ? known->group() : EC_GROUP_new_by_curve_name(nid);
        if (!group)
            return Value::null();
        EC_POINT* point = EC_POINT_new(group);
        Value out = Value::null();
        // (The point at infinity is how the JavaScript side asks whether there is such a curve.)
        if ((in.size == 1 || isUsual(in)) && EC_POINT_oct2point(group, point, in.data, in.size, nullptr) == 1) {
            const std::size_t len = EC_POINT_point2oct(group, point, point_conversion_form_t(form), nullptr, 0, nullptr);
            out = ctx.newUint8Array(len);
            EC_POINT_point2oct(group, point, point_conversion_form_t(form), out.bytes().data, len, nullptr);
        }
        EC_POINT_free(point);
        if (!known)
            EC_GROUP_free(const_cast<EC_GROUP*>(group));
        return out;
    }, 3);

    def(ctx, n, "cipherInfo", [&ctx](CallInfo& ci) -> Value {
        const EVP_CIPHER* c = nullptr;
        if (ci.arg(0).isNumber()) {
            c = EVP_get_cipherbynid(ci.arg(0).toInt());
        } else {
            std::string name = ci.arg(0).toString();
            for (char& ch : name)
                ch = char(std::tolower(static_cast<unsigned char>(ch)));
            c = EVP_get_cipherbyname(name.c_str());
        }
        if (!c)
            return Value::undefined();
        Value o = ctx.object();
        const int mode = EVP_CIPHER_get_mode(c);
        const char* modeName = mode == EVP_CIPH_CBC_MODE ? "cbc" : mode == EVP_CIPH_CCM_MODE ? "ccm" : mode == EVP_CIPH_CFB_MODE ? "cfb"
                             : mode == EVP_CIPH_CTR_MODE ? "ctr" : mode == EVP_CIPH_ECB_MODE ? "ecb" : mode == EVP_CIPH_GCM_MODE ? "gcm"
                             : mode == EVP_CIPH_OCB_MODE ? "ocb" : mode == EVP_CIPH_OFB_MODE ? "ofb" : mode == EVP_CIPH_WRAP_MODE ? "wrap"
                             : mode == EVP_CIPH_XTS_MODE ? "xts" : mode == EVP_CIPH_STREAM_CIPHER ? "stream" : nullptr;
        if (modeName)
            o.set("mode", ctx.str(modeName));
        std::string name = OBJ_nid2sn(EVP_CIPHER_get_nid(c));
        for (char& ch : name)
            ch = char(std::tolower(static_cast<unsigned char>(ch)));
        o.set("name", ctx.str(name));
        o.set("nid", Value(std::int32_t(EVP_CIPHER_get_nid(c))));
        if (mode != EVP_CIPH_STREAM_CIPHER)
            o.set("blockSize", Value(std::int32_t(EVP_CIPHER_get_block_size(c))));
        if (EVP_CIPHER_get_iv_length(c))
            o.set("ivLength", Value(std::int32_t(EVP_CIPHER_get_iv_length(c))));
        o.set("keyLength", Value(std::int32_t(EVP_CIPHER_get_key_length(c))));
        return o;
    }, 1);

    def(ctx, n, "x509Parse", [&ctx](CallInfo& ci) -> Value {
        const Bytes data(ci.arg(0));
        ERR_clear_error();
        X509* x = nullptr;
        if (data.size && data.data[0] == '-') {
            BIO* bio = BIO_new_mem_buf(data.data, int(data.size));
            x = PEM_read_bio_X509(bio, nullptr, nullptr, nullptr);
            BIO_free(bio);
        } else {
            const unsigned char* p = data.data;
            x = d2i_X509(nullptr, &p, long(data.size));
        }
        if (!x)
            return Value::null();
        auto* c = new Cert();
        c->x = x;
        return ctx.native(certKey(), c, freeCert);
    }, 1);
    def(ctx, n, "x509Info", [&ctx](CallInfo& ci) -> Value {
        auto* c = static_cast<Cert*>(ci.arg(0).nativeHandle(certKey()));
        if (!c)
            ci.fail(script::ErrorCode::TypeError, "not a certificate");
        X509* x = c->x;
        Value o = ctx.object();
        o.set("subject", nameValue(ctx, X509_get_subject_name(x)));
        o.set("issuer", nameValue(ctx, X509_get_issuer_name(x)));
        o.set("subjectAltName", extensionValue(ctx, x, NID_subject_alt_name));
        o.set("infoAccess", extensionValue(ctx, x, NID_info_access));
        o.set("validFrom", timeValue(ctx, X509_get0_notBefore(x)));
        o.set("validTo", timeValue(ctx, X509_get0_notAfter(x)));
        // The same two as milliseconds since 1970, for the Date properties.
        const auto ms = [](const ASN1_TIME* t) {
            std::tm tm{};
            ASN1_TIME_to_tm(t, &tm);
            return Value(double(timegm(&tm)) * 1000.0);
        };
        o.set("validFromMs", ms(X509_get0_notBefore(x)));
        o.set("validToMs", ms(X509_get0_notAfter(x)));
        o.set("fingerprint", fingerprintValue(ctx, x, EVP_sha1()));
        o.set("fingerprint256", fingerprintValue(ctx, x, EVP_sha256()));
        o.set("fingerprint512", fingerprintValue(ctx, x, EVP_sha512()));
        BIGNUM* serial = ASN1_INTEGER_to_BN(X509_get0_serialNumber(x), nullptr);
        char* hex = BN_bn2hex(serial);
        o.set("serialNumber", ctx.str(hex ? hex : ""));
        OPENSSL_free(hex);
        BN_free(serial);
        o.set("ca", Value(X509_check_ca(x) == 1));
        const int sig = X509_get_signature_nid(x);
        o.set("signatureAlgorithm", ctx.str(OBJ_nid2ln(sig) ? OBJ_nid2ln(sig) : ""));
        char oid[80];
        OBJ_obj2txt(oid, sizeof oid, OBJ_nid2obj(sig), 1);
        o.set("signatureAlgorithmOid", ctx.str(oid));
        // The purposes of the key as their OIDs, as Node lists them.
        if (auto* usage = static_cast<EXTENDED_KEY_USAGE*>(X509_get_ext_d2i(x, NID_ext_key_usage, nullptr, nullptr))) {
            Value list = ctx.array();
            for (int i = 0; i < sk_ASN1_OBJECT_num(usage); ++i) {
                OBJ_obj2txt(oid, sizeof oid, sk_ASN1_OBJECT_value(usage, i), 1);
                list.push(ctx.str(oid));
            }
            sk_ASN1_OBJECT_pop_free(usage, ASN1_OBJECT_free);
            o.set("keyUsage", list);
        }
        BIO* der = BIO_new(BIO_s_mem());
        i2d_X509_bio(der, x);
        o.set("raw", bioBytes(ctx, der, false));
        BIO* pem = BIO_new(BIO_s_mem());
        PEM_write_bio_X509(pem, x);
        o.set("pem", bioBytes(ctx, pem, true));
        o.set("selfIssued", Value(X509_check_issued(x, x) == X509_V_OK));
        return o;
    }, 1);
    def(ctx, n, "x509PublicKey", [&ctx](CallInfo& ci) -> Value {
        auto* c = static_cast<Cert*>(ci.arg(0).nativeHandle(certKey()));
        return c ? keyValue(ctx, X509_get_pubkey(c->x), false) : Value::null();
    }, 1);
    def(ctx, n, "x509Check", [&ctx](CallInfo& ci) -> Value {
        auto* c = static_cast<Cert*>(ci.arg(0).nativeHandle(certKey()));
        const int kind = ci.arg(1).toInt();
        const std::string name = ci.arg(2).toString();
        const unsigned flags = unsigned(ci.arg(3).toInt());
        if (!c)
            return Value::undefined();
        // The subject when the certificate has no alternative name of the kind asked for (DNS, email), as Node does:
        // OpenSSL 4 checks the subject only with 0x1.
        GENERAL_NAMES* names = static_cast<GENERAL_NAMES*>(X509_get_ext_d2i(c->x, NID_subject_alt_name, nullptr, nullptr));
        bool alternative = false;
        for (int i = 0; i < sk_GENERAL_NAME_num(names); ++i)
            alternative = alternative || sk_GENERAL_NAME_value(names, i)->type == (kind == 0 ? GEN_DNS : GEN_EMAIL);
        GENERAL_NAMES_free(names);
        const unsigned subjectFlags = alternative || (flags & X509_CHECK_FLAG_NEVER_CHECK_SUBJECT) ? flags : flags | X509_CHECK_FLAG_ALWAYS_CHECK_SUBJECT;
        if (kind == 0) {
            char* peer = nullptr;
            const int r = X509_check_host(c->x, name.data(), name.size(), subjectFlags, &peer);
            Value out = r == 1 ? ctx.str(peer ? peer : name) : Value::undefined();
            OPENSSL_free(peer);
            return out;
        }
        const int r = kind == 1 ? X509_check_email(c->x, name.data(), name.size(), subjectFlags) : X509_check_ip_asc(c->x, name.c_str(), flags);
        return r == 1 ? ctx.str(name) : Value::undefined();
    }, 4);
    def(ctx, n, "x509Verify", [](CallInfo& ci) -> Value {
        auto* c = static_cast<Cert*>(ci.arg(0).nativeHandle(certKey()));
        Key* k = keyOf(ci, 1);
        ERR_clear_error();
        return Value(c && X509_verify(c->x, k->pkey()) == 1);
    }, 2);
    def(ctx, n, "x509CheckIssued", [](CallInfo& ci) -> Value {
        auto* c = static_cast<Cert*>(ci.arg(0).nativeHandle(certKey()));
        auto* issuer = static_cast<Cert*>(ci.arg(1).nativeHandle(certKey()));
        return Value(c && issuer && X509_check_issued(issuer->x, c->x) == X509_V_OK);
    }, 2);
    def(ctx, n, "x509CheckPrivateKey", [](CallInfo& ci) -> Value {
        auto* c = static_cast<Cert*>(ci.arg(0).nativeHandle(certKey()));
        Key* k = keyOf(ci, 1);
        ERR_clear_error();
        return Value(c && X509_check_private_key(c->x, k->pkey()) == 1);
    }, 2);

    def(ctx, n, "spkac", [&ctx](CallInfo& ci) -> Value {
        const int op = ci.arg(0).toInt();
        const Bytes data(ci.arg(1));
        ERR_clear_error();
        // (Spaces and line ends around the base64 text are not part of it.)
        std::size_t size = data.size;
        while (size && std::isspace(data.data[size - 1]))
            --size;
        NETSCAPE_SPKI* spki = NETSCAPE_SPKI_b64_decode(reinterpret_cast<const char*>(data.data), int(size));
        if (!spki)
            return op == 0 ? Value(false) : Value::null();
        Value out = Value::null();
        EVP_PKEY* pkey = NETSCAPE_SPKI_get_pubkey(spki);
        if (op == 0) {
            out = Value(pkey && NETSCAPE_SPKI_verify(spki, pkey) > 0);
        } else if (op == 1 && pkey) {
            BIO* bio = BIO_new(BIO_s_mem());
            PEM_write_bio_PUBKEY(bio, pkey);
            out = bioBytes(ctx, bio, true);
        } else if (op == 2) {
            unsigned char* text = nullptr;
            const int len = ASN1_STRING_to_UTF8(&text, spki->spkac->challenge);
            if (len >= 0)
                out = bytesValue(ctx, text, std::size_t(len));
            OPENSSL_free(text);
        }
        EVP_PKEY_free(pkey);
        NETSCAPE_SPKI_free(spki);
        return out;
    }, 2);
}
#endif

}  // namespace pechka
