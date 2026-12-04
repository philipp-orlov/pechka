// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The natives of natives_pkey.cpp on Windows, with the interface written at the top of that file. CNG does the
// private operations of RSA and of the prime curves, and the agreements on them; this code does the formats (DER,
// PEM, PKCS#8 and its encryption, X.509, SPKAC), the paddings of RSA, Ed25519 and X25519, the primes and the groups of
// Diffie and Hellman. Included by natives_pkey.cpp inside its unnamed namespace, after pkey_win_bn.inc,
// pkey_win_der.inc and pkey_win_curves.inc.

using script::CallInfo;
using script::Value;

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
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
        if (!data)
            data = reinterpret_cast<const unsigned char*>("");
    }
    Octets octets() const { return Octets(data, data + size); }
};

Value bytesValue(script::Context& ctx, const unsigned char* data, std::size_t size)
{
    Value u8 = ctx.newUint8Array(size);
    if (size)
        std::memcpy(u8.bytes().data, data, size);
    return u8;
}
Value bytesValue(script::Context& ctx, const Octets& b) { return bytesValue(ctx, b.data(), b.size()); }
Bn bnOf(const Value& v)
{
    const Bytes b(v);
    return Bn::fromBytes(b.data, b.size);
}

// ---- errors ----

/// The code of the last failure, as Node names an error of OpenSSL ("ERR_OSSL_..."). Only the main thread sets it.
std::string gError;
Value fail(const char* code)
{
    gError = code;
    return Value::null();
}

// ---- digests and HMAC (libhash) ----

struct Md
{
    const char* name;
    std::size_t size, block;
    const char* oid;
};
const Md kMds[] = {
    {"md5", 16, 64, "1.2.840.113549.2.5"},
    {"sha1", 20, 64, "1.3.14.3.2.26"},
    {"sha224", 28, 64, "2.16.840.1.101.3.4.2.4"},
    {"sha256", 32, 64, "2.16.840.1.101.3.4.2.1"},
    {"sha384", 48, 128, "2.16.840.1.101.3.4.2.2"},
    {"sha512", 64, 128, "2.16.840.1.101.3.4.2.3"},
    {"sha512-224", 28, 128, "2.16.840.1.101.3.4.2.5"},
    {"sha512-256", 32, 128, "2.16.840.1.101.3.4.2.6"},
    {"sha3-224", 28, 144, "2.16.840.1.101.3.4.2.7"},
    {"sha3-256", 32, 136, "2.16.840.1.101.3.4.2.8"},
    {"sha3-384", 48, 104, "2.16.840.1.101.3.4.2.9"},
    {"sha3-512", 64, 72, "2.16.840.1.101.3.4.2.10"},
    {"ripemd160", 20, 64, "1.3.36.3.2.1"},
};
const char* const kMdAliases[][2] = {
    {"sha-1", "sha1"},           {"ssl3-sha1", "sha1"},           {"ssl3-md5", "md5"},           {"sha2-224", "sha224"},
    {"sha-224", "sha224"},       {"sha2-256", "sha256"},          {"sha-256", "sha256"},         {"sha2-384", "sha384"},
    {"sha-384", "sha384"},       {"sha2-512", "sha512"},          {"sha-512", "sha512"},         {"sha2-512/224", "sha512-224"},
    {"sha-512/224", "sha512-224"}, {"sha2-512/256", "sha512-256"}, {"sha-512/256", "sha512-256"}, {"ripemd", "ripemd160"},
    {"rmd160", "ripemd160"},     {"ripemd-160", "ripemd160"},
};
const Md* mdOf(std::string name)
{
    for (char& c : name)
        c = char(std::tolower(static_cast<unsigned char>(c)));
    if (name.rfind("rsa-", 0) == 0)
        name.erase(0, 4);
    for (const auto& a : kMdAliases)
        if (name == a[0]) {
            name = a[1];
            break;
        }
    for (const Md& m : kMds)
        if (name == m.name)
            return &m;
    return nullptr;
}
const Md* mdByOid(std::string_view oid)
{
    for (const Md& m : kMds)
        if (oid == m.oid)
            return &m;
    return nullptr;
}

struct Hasher
{
    std::variant<hash::Md5, hash::Sha1, hash::Sha256, hash::Sha512, hash::Keccak, hash::Ripemd160> h;
    std::size_t size;
    void update(const unsigned char* p, std::size_t n)
    {
        std::visit([&](auto& x) { x.update(p, n); }, h);
    }
    void update(const Octets& b) { update(b.data(), b.size()); }
    Octets finish()
    {
        unsigned char out[64];
        std::visit([&](auto& x) { x.finish(out); }, h);
        return Octets(out, out + size);
    }
};
Hasher hasherOf(const Md& m)
{
    const std::string_view n = m.name;
    if (n == "md5")
        return Hasher{hash::Md5(), 16};
    if (n == "sha1")
        return Hasher{hash::Sha1(), 20};
    if (n == "sha224" || n == "sha256")
        return Hasher{hash::Sha256(m.size), m.size};
    if (n.rfind("sha3-", 0) == 0)
        return Hasher{hash::Keccak::sha3(m.size), m.size};
    if (n == "ripemd160")
        return Hasher{hash::Ripemd160(), 20};
    return Hasher{hash::Sha512(m.size), m.size};
}
Octets digestOf(const Md& m, const unsigned char* p, std::size_t n)
{
    Hasher h = hasherOf(m);
    h.update(p, n);
    return h.finish();
}

struct Hmac
{
    Hasher inner, outer;
    Hmac(const Md& m, const unsigned char* key, std::size_t size) : inner(hasherOf(m)), outer(hasherOf(m))
    {
        unsigned char k[144] = {0}, pad[144];
        if (size > m.block) {
            const Octets d = digestOf(m, key, size);
            std::memcpy(k, d.data(), d.size());
        } else if (size) {
            std::memcpy(k, key, size);
        }
        for (std::size_t i = 0; i < m.block; ++i)
            pad[i] = k[i] ^ 0x36;
        inner.update(pad, m.block);
        for (std::size_t i = 0; i < m.block; ++i)
            pad[i] = k[i] ^ 0x5c;
        outer.update(pad, m.block);
        SecureZeroMemory(k, sizeof k);
    }
    void update(const unsigned char* p, std::size_t n) { inner.update(p, n); }
    void update(const Octets& b) { inner.update(b); }
    Octets finish()
    {
        outer.update(inner.finish());
        return outer.finish();
    }
};

Octets pbkdf2(const Md& m, const unsigned char* pass, std::size_t passSize, const Octets& salt, std::uint32_t iterations, std::size_t size)
{
    const Hmac base(m, pass, passSize);
    Octets out;
    for (std::uint32_t block = 1; out.size() < size; ++block) {
        Hmac h = base;
        h.update(salt);
        const unsigned char be[4] = {static_cast<unsigned char>(block >> 24), static_cast<unsigned char>(block >> 16),
                                     static_cast<unsigned char>(block >> 8), static_cast<unsigned char>(block)};
        h.update(be, 4);
        Octets u = h.finish(), t = u;
        for (std::uint32_t i = 1; i < iterations; ++i) {
            Hmac next = base;
            next.update(u);
            u = next.finish();
            for (std::size_t j = 0; j < t.size(); ++j)
                t[j] ^= u[j];
        }
        out.insert(out.end(), t.begin(), t.end());
    }
    out.resize(size);
    return out;
}

/// MGF1 of RSA with the digest m.
Octets mgf1(const Md& m, const unsigned char* seed, std::size_t seedSize, std::size_t size)
{
    Octets out;
    for (std::uint32_t counter = 0; out.size() < size; ++counter) {
        Hasher h = hasherOf(m);
        h.update(seed, seedSize);
        const unsigned char be[4] = {static_cast<unsigned char>(counter >> 24), static_cast<unsigned char>(counter >> 16),
                                     static_cast<unsigned char>(counter >> 8), static_cast<unsigned char>(counter)};
        h.update(be, 4);
        const Octets d = h.finish();
        out.insert(out.end(), d.begin(), d.end());
    }
    out.resize(size);
    return out;
}

// ---- the CBC ciphers of encrypted keys (CNG) ----

struct PemCipher
{
    const char* name;
    const char* oid;
    const char* dek;  // its name in DEK-Info
    BCRYPT_ALG_HANDLE alg;
    std::size_t key, iv;
};
const PemCipher kPemCiphers[] = {
    {"aes-128-cbc", "2.16.840.1.101.3.4.1.2", "AES-128-CBC", BCRYPT_AES_CBC_ALG_HANDLE, 16, 16},
    {"aes-192-cbc", "2.16.840.1.101.3.4.1.22", "AES-192-CBC", BCRYPT_AES_CBC_ALG_HANDLE, 24, 16},
    {"aes-256-cbc", "2.16.840.1.101.3.4.1.42", "AES-256-CBC", BCRYPT_AES_CBC_ALG_HANDLE, 32, 16},
    {"des-ede3-cbc", "1.2.840.113549.3.7", "DES-EDE3-CBC", BCRYPT_3DES_CBC_ALG_HANDLE, 24, 8},
};
const PemCipher* pemCipherOf(std::string name)
{
    for (char& c : name)
        c = char(std::tolower(static_cast<unsigned char>(c)));
    if (name == "aes128" || name == "aes192" || name == "aes256")
        name = "aes-" + name.substr(3) + "-cbc";
    else if (name == "des3")
        name = "des-ede3-cbc";
    for (const PemCipher& c : kPemCiphers)
        if (name == c.name)
            return &c;
    return nullptr;
}
const PemCipher* pemCipherBy(bool oid, std::string_view v)
{
    for (const PemCipher& c : kPemCiphers)
        if (v == (oid ? c.oid : c.dek))
            return &c;
    return nullptr;
}
/// CBC with the padding of PKCS#7.
bool cbcCrypt(const PemCipher& c, bool encrypt, const Octets& key, const unsigned char* iv, const Octets& in, Octets& out)
{
    BCRYPT_KEY_HANDLE k = nullptr;
    if (key.size() != c.key || !BCRYPT_SUCCESS(BCryptGenerateSymmetricKey(c.alg, &k, nullptr, 0, const_cast<PUCHAR>(key.data()), ULONG(key.size()), 0)))
        return false;
    unsigned char chain[16];
    std::memcpy(chain, iv, c.iv);
    out.resize(in.size() + c.iv);
    ULONG got = 0;
    const NTSTATUS s = encrypt ? BCryptEncrypt(k, const_cast<PUCHAR>(in.data()), ULONG(in.size()), nullptr, chain, ULONG(c.iv), out.data(), ULONG(out.size()), &got, BCRYPT_BLOCK_PADDING)
                               : BCryptDecrypt(k, const_cast<PUCHAR>(in.data()), ULONG(in.size()), nullptr, chain, ULONG(c.iv), out.data(), ULONG(out.size()), &got, BCRYPT_BLOCK_PADDING);
    BCryptDestroyKey(k);
    out.resize(BCRYPT_SUCCESS(s) ? got : 0);
    return BCRYPT_SUCCESS(s);
}
/// OpenSSL's EVP_BytesToKey with MD5 and one round: the key of an encrypted traditional PEM.
Octets bytesToKey(const unsigned char* pass, std::size_t passSize, const unsigned char* salt, std::size_t size)
{
    Octets out, d;
    while (out.size() < size) {
        hash::Md5 h;
        h.update(d.data(), d.size());
        h.update(pass, passSize);
        h.update(salt, 8);
        d.resize(16);
        h.finish(d.data());
        out.insert(out.end(), d.begin(), d.end());
    }
    out.resize(size);
    return out;
}

// ---- keys ----

const char* const kOidRsa = "1.2.840.113549.1.1.1";
const char* const kOidRsaPss = "1.2.840.113549.1.1.10";
const char* const kOidEc = "1.2.840.10045.2.1";
const char* const kOidEd25519 = "1.3.101.112";
const char* const kOidX25519 = "1.3.101.110";
const char* const kOidDh = "1.2.840.113549.1.3.1";

enum KeyType { kRsa, kRsaPss, kEc, kEd25519, kX25519, kDh };
const char* const kTypeNames[] = {"rsa", "rsa-pss", "ec", "ed25519", "x25519", "dh"};

struct Key
{
    KeyType type = kRsa;
    bool priv = false;
    Bn n, e, d, p, q, dp, dq, qi;  // RSA. EC: d. DH: p and d (the private number).
    Octets pssParams;              // RSA-PSS: the parameters of its AlgorithmIdentifier, as read
    const Curve* curve = nullptr;  // EC
    Bn x, y;                       // EC: the public point
    Bn g, pub;                     // DH
    unsigned char raw[32] = {}, rawPub[32] = {};  // Ed25519, X25519
    mutable BCRYPT_KEY_HANDLE cng = nullptr;      // RSA: the private key in CNG (rsaHandle), made once
    mutable bool cngTried = false;
    Key() = default;
    Key(const Key&) = delete;
    Key& operator=(const Key&) = delete;
    ~Key()
    {
        SecureZeroMemory(raw, sizeof raw);
        if (cng)
            BCryptDestroyKey(cng);
    }
    bool rsa() const { return type == kRsa || type == kRsaPss; }
    std::size_t bits() const
    {
        switch (type) {
        case kRsa:
        case kRsaPss: return n.bits();
        case kEc: return curve->p.bits();
        case kDh: return p.bits();
        default: return 253;
        }
    }
    std::size_t rsaBytes() const { return (n.bits() + 7) / 8; }
};

const int kKeyKey = 0, kCertKey = 0;
const void* keyKey() { return &kKeyKey; }
const void* certKey() { return &kCertKey; }
void freeKey(void* p) { delete static_cast<Key*>(p); }

Value keyValue(script::Context& ctx, std::unique_ptr<Key> k)
{
    if (!k)
        return Value::null();
    return ctx.native(keyKey(), k.release(), freeKey);
}
Key* keyOf(CallInfo& ci, int index)
{
    auto* k = static_cast<Key*>(ci.arg(index).nativeHandle(keyKey()));
    if (!k)
        ci.fail(script::ErrorCode::TypeError, "not a key");
    return k;
}

/// The public point of the private number of an EC key.
bool ecComplete(Key& k) { return ecMul(*k.curve, k.d, k.curve->gx, k.curve->gy, k.x, k.y); }
/// The public number of a DH key from its private number.
void dhComplete(Key& k) { k.pub = modPow(k.g, k.d, k.p); }

// ---- reading DER ----

/// An AlgorithmIdentifier: its OID, and its parameters when there are any.
bool readAlgId(DerReader& r, std::string& oid, Der& params, bool& hasParams)
{
    Der seq, o;
    if (!r.expect(kTagSequence, seq))
        return false;
    DerReader in(seq);
    if (!in.expect(kTagOid, o))
        return false;
    oid = oidText(o);
    hasParams = !in.done() && in.next(params) && params.tag != kTagNull;
    return !in.bad;
}

bool readRsaPublic(const unsigned char* data, std::size_t size, Key& k)
{
    DerReader r(data, size);
    Der seq;
    if (!r.expect(kTagSequence, seq))
        return false;
    DerReader in(seq);
    return in.integer(k.n) && in.integer(k.e) && !k.n.isZero();
}
bool readRsaPrivate(const unsigned char* data, std::size_t size, Key& k)
{
    DerReader r(data, size);
    Der seq;
    long version = 0;
    if (!r.expect(kTagSequence, seq))
        return false;
    DerReader in(seq);
    if (!in.small(version) || version != 0)
        return false;
    k.priv = true;
    return in.integer(k.n) && in.integer(k.e) && in.integer(k.d) && in.integer(k.p) && in.integer(k.q) && in.integer(k.dp)
           && in.integer(k.dq) && in.integer(k.qi) && !k.n.isZero();
}
bool ecPublicValid(const Key& k) { return onCurve(*k.curve, k.x, k.y); }
/// ECPrivateKey (SEC1). `curve`: the curve of PKCS#8's AlgorithmIdentifier, or null.
bool readSec1(const unsigned char* data, std::size_t size, const Curve* curve, Key& k)
{
    DerReader r(data, size);
    Der seq, d;
    long version = 0;
    if (!r.expect(kTagSequence, seq))
        return false;
    DerReader in(seq);
    if (!in.small(version) || version != 1 || !in.expect(kTagOctetString, d))
        return false;
    k.type = kEc;
    k.priv = true;
    k.curve = curve;
    k.d = Bn::fromBytes(d.data, d.size);
    bool havePoint = false;
    while (!in.done()) {
        Der tagged;
        if (!in.next(tagged))
            return false;
        DerReader t(tagged);
        Der inner;
        if (tagged.tag == 0xa0 && t.expect(kTagOid, inner)) {
            k.curve = curveByOid(oidText(inner));
            if (!k.curve)
                return false;
        } else if (tagged.tag == 0xa1 && t.expect(kTagBitString, inner) && inner.size > 1 && k.curve) {
            if (!decodePoint(*k.curve, inner.data + 1, inner.size - 1, k.x, k.y))
                return false;
            havePoint = true;
        }
    }
    if (!k.curve || k.d.isZero() || cmp(k.d, k.curve->n) >= 0)
        return false;
    return havePoint ? ecPublicValid(k) : ecComplete(k);
}
bool readDhParams(const Der& params, Key& k)
{
    DerReader in(params);
    return params.tag == kTagSequence && in.integer(k.p) && in.integer(k.g) && !k.p.isZero();
}

/// SubjectPublicKeyInfo.
bool readSpki(const unsigned char* data, std::size_t size, Key& k)
{
    DerReader r(data, size);
    Der seq, bits, params;
    std::string oid;
    bool hasParams = false;
    if (!r.expect(kTagSequence, seq))
        return false;
    DerReader in(seq);
    if (!readAlgId(in, oid, params, hasParams) || !in.expect(kTagBitString, bits) || bits.size < 1 || bits.data[0] != 0)
        return false;
    const unsigned char* key = bits.data + 1;
    const std::size_t keySize = bits.size - 1;
    k.priv = false;
    if (oid == kOidRsa || oid == kOidRsaPss) {
        k.type = oid == kOidRsa ? kRsa : kRsaPss;
        if (hasParams && k.type == kRsaPss)
            k.pssParams.assign(params.whole, params.whole + params.wholeSize);
        return readRsaPublic(key, keySize, k);
    }
    if (oid == kOidEc) {
        k.type = kEc;
        k.curve = hasParams && params.tag == kTagOid ? curveByOid(oidText(params)) : nullptr;
        return k.curve && decodePoint(*k.curve, key, keySize, k.x, k.y) && ecPublicValid(k);
    }
    if (oid == kOidEd25519 || oid == kOidX25519) {
        k.type = oid == kOidEd25519 ? kEd25519 : kX25519;
        if (keySize != 32)
            return false;
        std::memcpy(k.rawPub, key, 32);
        return true;
    }
    if (oid == kOidDh) {
        k.type = kDh;
        DerReader pubReader(key, keySize);
        return hasParams && readDhParams(params, k) && pubReader.integer(k.pub);
    }
    return false;
}

/// PrivateKeyInfo (PKCS#8, not encrypted).
bool readPkcs8(const unsigned char* data, std::size_t size, Key& k)
{
    DerReader r(data, size);
    Der seq, key, params;
    std::string oid;
    bool hasParams = false;
    long version = 0;
    if (!r.expect(kTagSequence, seq))
        return false;
    DerReader in(seq);
    if (!in.small(version) || version > 1 || !readAlgId(in, oid, params, hasParams) || !in.expect(kTagOctetString, key))
        return false;
    if (oid == kOidRsa || oid == kOidRsaPss) {
        if (!readRsaPrivate(key.data, key.size, k))
            return false;
        k.type = oid == kOidRsa ? kRsa : kRsaPss;
        if (hasParams && k.type == kRsaPss)
            k.pssParams.assign(params.whole, params.whole + params.wholeSize);
        return true;
    }
    if (oid == kOidEc) {
        const Curve* curve = hasParams && params.tag == kTagOid ? curveByOid(oidText(params)) : nullptr;
        return curve && readSec1(key.data, key.size, curve, k);
    }
    if (oid == kOidEd25519 || oid == kOidX25519) {
        DerReader kr(key.data, key.size);
        Der raw;
        if (!kr.expect(kTagOctetString, raw) || raw.size != 32)
            return false;
        k.type = oid == kOidEd25519 ? kEd25519 : kX25519;
        k.priv = true;
        std::memcpy(k.raw, raw.data, 32);
        if (k.type == kEd25519)
            ed::publicOf(k.rawPub, k.raw);
        else
            ed::x25519Base(k.rawPub, k.raw);
        return true;
    }
    if (oid == kOidDh) {
        DerReader kr(key.data, key.size);
        k.type = kDh;
        k.priv = true;
        if (!hasParams || !readDhParams(params, k) || !kr.integer(k.d))
            return false;
        dhComplete(k);
        return true;
    }
    return false;
}

const char* const kOidPbes2 = "1.2.840.113549.1.5.13";
const char* const kOidPbkdf2 = "1.2.840.113549.1.5.12";
/// The HMAC digests of PBKDF2 by their OIDs.
const Md* prfOf(std::string_view oid)
{
    static const char* const kPrfs[][2] = {{"1.2.840.113549.2.7", "sha1"},   {"1.2.840.113549.2.8", "sha224"}, {"1.2.840.113549.2.9", "sha256"},
                                           {"1.2.840.113549.2.10", "sha384"}, {"1.2.840.113549.2.11", "sha512"}};
    for (const auto& p : kPrfs)
        if (oid == p[0])
            return mdOf(p[1]);
    return nullptr;
}

enum class Decrypt { Ok, NotEncrypted, Bad };
/// EncryptedPrivateKeyInfo (PBES2 with PBKDF2) to PrivateKeyInfo.
Decrypt decryptPkcs8(const unsigned char* data, std::size_t size, const Bytes& pass, Octets& out)
{
    DerReader r(data, size);
    Der seq, params, encrypted;
    std::string oid;
    bool hasParams = false;
    if (!r.expect(kTagSequence, seq))
        return Decrypt::NotEncrypted;
    DerReader in(seq);
    if (!readAlgId(in, oid, params, hasParams) || !in.expect(kTagOctetString, encrypted) || oid != kOidPbes2 || !hasParams)
        return Decrypt::NotEncrypted;
    // PBES2-params: the key derivation, then the cipher.
    DerReader p(params);
    Der kdfParams, cipherParams, salt;
    std::string kdfOid, cipherOid;
    bool hasKdf = false, hasCipher = false;
    if (!readAlgId(p, kdfOid, kdfParams, hasKdf) || !readAlgId(p, cipherOid, cipherParams, hasCipher) || kdfOid != kOidPbkdf2 || !hasKdf)
        return Decrypt::Bad;
    const PemCipher* cipher = pemCipherBy(true, cipherOid);
    if (!cipher || !hasCipher || cipherParams.tag != kTagOctetString || cipherParams.size != cipher->iv)
        return Decrypt::Bad;
    DerReader k(kdfParams);
    long iterations = 0;
    const Md* prf = mdOf("sha1");
    if (!k.expect(kTagOctetString, salt) || !k.small(iterations) || iterations < 1)
        return Decrypt::Bad;
    if (k.peek() == kTagInteger) {
        long keyLength = 0;
        if (!k.small(keyLength) || std::size_t(keyLength) != cipher->key)
            return Decrypt::Bad;
    }
    if (!k.done()) {
        std::string prfOid;
        Der prfParams;
        bool hasPrfParams = false;
        if (!readAlgId(k, prfOid, prfParams, hasPrfParams) || !(prf = prfOf(prfOid)))
            return Decrypt::Bad;
    }
    const Octets key = pbkdf2(*prf, pass.data, pass.size, salt.bytes(), std::uint32_t(iterations), cipher->key);
    return cbcCrypt(*cipher, false, key, cipherParams.data, encrypted.bytes(), out) ? Decrypt::Ok : Decrypt::Bad;
}

// ---- writing DER ----

Octets rsaPublicDer(const Key& k) { return derSeq({derInt(k.n), derInt(k.e)}); }
Octets rsaPrivateDer(const Key& k)
{
    return derSeq({derInt(Bn()), derInt(k.n), derInt(k.e), derInt(k.d), derInt(k.p), derInt(k.q), derInt(k.dp), derInt(k.dq), derInt(k.qi)});
}
Octets sec1Der(const Key& k, bool withCurve)
{
    Octets body = derInt(Bn(1));
    const Octets d = derOctets(k.d.toBytes(k.curve->bytes));
    body.insert(body.end(), d.begin(), d.end());
    if (withCurve) {
        const Octets c = derTlv(0xa0, derOid(k.curve->oid));
        body.insert(body.end(), c.begin(), c.end());
    }
    const Octets pt = derTlv(0xa1, derBits(encodePoint(*k.curve, k.x, k.y)));
    body.insert(body.end(), pt.begin(), pt.end());
    return derTlv(kTagSequence, body);
}
Octets algIdOf(const Key& k)
{
    switch (k.type) {
    case kRsa: return derSeq({derOid(kOidRsa), derNull()});
    case kRsaPss: return k.pssParams.empty() ? derSeq({derOid(kOidRsaPss)}) : derSeq({derOid(kOidRsaPss), k.pssParams});
    case kEc: return derSeq({derOid(kOidEc), derOid(k.curve->oid)});
    case kEd25519: return derSeq({derOid(kOidEd25519)});
    case kX25519: return derSeq({derOid(kOidX25519)});
    case kDh: return derSeq({derOid(kOidDh), derSeq({derInt(k.p), derInt(k.g)})});
    }
    return {};
}
Octets spkiOf(const Key& k)
{
    Octets key;
    switch (k.type) {
    case kRsa:
    case kRsaPss: key = rsaPublicDer(k); break;
    case kEc: key = encodePoint(*k.curve, k.x, k.y); break;
    case kEd25519:
    case kX25519: key.assign(k.rawPub, k.rawPub + 32); break;
    case kDh: key = derInt(k.pub); break;
    }
    return derSeq({algIdOf(k), derBits(key)});
}
Octets pkcs8Of(const Key& k)
{
    Octets key;
    switch (k.type) {
    case kRsa:
    case kRsaPss: key = rsaPrivateDer(k); break;
    case kEc: key = sec1Der(k, false); break;
    case kEd25519:
    case kX25519: key = derOctets(Octets(k.raw, k.raw + 32)); break;
    case kDh: key = derInt(k.d); break;
    }
    return derSeq({derInt(Bn()), algIdOf(k), derOctets(key)});
}
/// PBES2 with PBKDF2 and HMAC-SHA256, 2048 rounds, as OpenSSL 3 writes it.
bool encryptPkcs8(const Octets& plain, const PemCipher& c, const Bytes& pass, Octets& out)
{
    Octets salt(16), iv(c.iv), encrypted;
    randomBytes(salt.data(), salt.size());
    randomBytes(iv.data(), iv.size());
    const Octets key = pbkdf2(*mdOf("sha256"), pass.data, pass.size, salt, 2048, c.key);
    if (!cbcCrypt(c, true, key, iv.data(), plain, encrypted))
        return false;
    const Octets kdf = derSeq({derOid(kOidPbkdf2), derSeq({derOctets(salt), derInt(Bn(2048)), derSeq({derOid("1.2.840.113549.2.9"), derNull()})})});
    out = derSeq({derSeq({derOid(kOidPbes2), derSeq({kdf, derSeq({derOid(c.oid), derOctets(iv)})})}), derOctets(encrypted)});
    return true;
}

std::string hexUpper(const unsigned char* p, std::size_t n, const char* sep = "")
{
    static const char kDigits[] = "0123456789ABCDEF";
    std::string out;
    for (std::size_t i = 0; i < n; ++i) {
        if (i && *sep)
            out += sep;
        out += kDigits[p[i] >> 4];
        out += kDigits[p[i] & 15];
    }
    return out;
}

/// A PEM of a traditional private key (PKCS#1, SEC1), encrypted as OpenSSL does it when a cipher is given.
bool traditionalPem(const char* label, const Octets& der, const PemCipher* c, const Bytes& pass, std::string& out)
{
    if (!c) {
        out = pemText(label, der);
        return true;
    }
    Octets iv(c->iv), encrypted;
    randomBytes(iv.data(), iv.size());
    const Octets key = bytesToKey(pass.data, pass.size, iv.data(), c->key);
    if (!cbcCrypt(*c, true, key, iv.data(), der, encrypted))
        return false;
    out = pemText(label, encrypted, "Proc-Type: 4,ENCRYPTED\nDEK-Info: " + std::string(c->dek) + "," + hexUpper(iv.data(), iv.size()) + "\n");
    return true;
}
/// The DER of an encrypted traditional PEM (Proc-Type and DEK-Info).
bool decryptTraditional(const Pem& pem, const Bytes& pass, Octets& out)
{
    const auto dek = pem.headers.find("DEK-Info");
    if (dek == pem.headers.end())
        return false;
    const std::size_t comma = dek->second.find(',');
    const PemCipher* c = comma == std::string::npos ? nullptr : pemCipherBy(false, dek->second.substr(0, comma));
    const std::string ivHex = comma == std::string::npos ? "" : dek->second.substr(comma + 1);
    if (!c || ivHex.size() != c->iv * 2)
        return false;
    const Octets iv = hexBn(ivHex).toBytes(c->iv);
    const Octets key = bytesToKey(pass.data, pass.size, iv.data(), c->key);
    return cbcCrypt(*c, false, key, iv.data(), pem.der, out);
}

// ---- RSA ----

Bn rsaPublicOp(const Key& k, const Bn& m) { return modPow(m, k.e, k.n); }
/// The private key of RSA in CNG, made at the first use; null without the primes or when CNG refuses it.
BCRYPT_KEY_HANDLE rsaHandle(const Key& k)
{
    if (k.cngTried)
        return k.cng;
    k.cngTried = true;
    if (k.p.isZero() || k.q.isZero())
        return nullptr;
    const Bn one(1);
    const Bn dp = k.dp.isZero() ? mod(k.d, sub(k.p, one)) : k.dp, dq = k.dq.isZero() ? mod(k.d, sub(k.q, one)) : k.dq;
    Bn qi = k.qi;
    if (qi.isZero())
        modInverse(k.q, k.p, qi);
    const std::size_t size = k.rsaBytes(), size1 = (k.p.bits() + 7) / 8, size2 = (k.q.bits() + 7) / 8;
    const Octets e = k.e.toBytes();
    BCRYPT_RSAKEY_BLOB head{BCRYPT_RSAFULLPRIVATE_MAGIC, ULONG(k.n.bits()), ULONG(e.size()), ULONG(size), ULONG(size1), ULONG(size2)};
    Octets blob(reinterpret_cast<unsigned char*>(&head), reinterpret_cast<unsigned char*>(&head) + sizeof head);
    for (const Octets& part : {e, k.n.toBytes(size), k.p.toBytes(size1), k.q.toBytes(size2), dp.toBytes(size1), dq.toBytes(size2), qi.toBytes(size1), k.d.toBytes(size)})
        blob.insert(blob.end(), part.begin(), part.end());
    if (!BCRYPT_SUCCESS(BCryptImportKeyPair(BCRYPT_RSA_ALG_HANDLE, nullptr, BCRYPT_RSAFULLPRIVATE_BLOB, &k.cng, blob.data(), ULONG(blob.size()), 0)))
        k.cng = nullptr;
    SecureZeroMemory(blob.data(), blob.size());
    return k.cng;
}
/// The private operation: CNG with the primes, or the plain power without them.
Bn rsaPrivateOp(const Key& k, const Bn& c)
{
    const std::size_t size = k.rsaBytes();
    if (BCRYPT_KEY_HANDLE h = rsaHandle(k)) {
        Octets in = c.toBytes(size), out(size);
        ULONG got = 0;
        if (BCRYPT_SUCCESS(BCryptDecrypt(h, in.data(), ULONG(size), nullptr, nullptr, 0, out.data(), ULONG(size), &got, BCRYPT_PAD_NONE)))
            return Bn::fromBytes(out.data(), got);
    }
    return modPow(c, k.d, k.n);
}

/// EMSA-PKCS1-v1_5 (block type 1) of a digest, `size` bytes.
bool pkcs1Signature(const Md& m, const Octets& digest, std::size_t size, Octets& em)
{
    const Octets t = derSeq({derSeq({derOid(m.oid), derNull()}), derOctets(digest)});
    if (size < t.size() + 11)
        return false;
    em.assign(size, 0xff);
    em[0] = 0;
    em[1] = 1;
    em[size - t.size() - 1] = 0;
    std::copy(t.begin(), t.end(), em.end() - std::ptrdiff_t(t.size()));
    return true;
}
/// The salt length that OpenSSL's names mean: -1 the digest's, -2 and -3 the most, -4 the digest's or the most if less.
long pssSalt(long salt, std::size_t hLen, std::size_t emLen)
{
    const long most = long(emLen) - long(hLen) - 2;
    return salt == -1 ? long(hLen) : salt == -2 || salt == -3 ? most : salt == -4 ? std::min(long(hLen), most) : salt;
}
bool pssEncode(const Md& m, const Octets& mHash, std::size_t modBits, long salt, Octets& em)
{
    const std::size_t emBits = modBits - 1, emLen = (emBits + 7) / 8, hLen = m.size;
    salt = pssSalt(salt, hLen, emLen);
    if (salt < 0 || emLen < hLen + std::size_t(salt) + 2)
        return false;
    Octets s(static_cast<std::size_t>(salt));
    randomBytes(s.data(), s.size());
    Hasher h = hasherOf(m);
    const unsigned char zeros[8] = {0};
    h.update(zeros, 8);
    h.update(mHash);
    h.update(s);
    const Octets H = h.finish();
    Octets db(emLen - hLen - 1, 0);
    db[emLen - std::size_t(salt) - hLen - 2] = 1;
    std::copy(s.begin(), s.end(), db.end() - salt);
    const Octets mask = mgf1(m, H.data(), H.size(), db.size());
    for (std::size_t i = 0; i < db.size(); ++i)
        db[i] ^= mask[i];
    db[0] &= static_cast<unsigned char>(0xff >> (8 * emLen - emBits));
    em = db;
    em.insert(em.end(), H.begin(), H.end());
    em.push_back(0xbc);
    return true;
}
/// `salt`: the length the signature has to have, or -2: any (-1 and -3 as pssSalt has them).
bool pssVerify(const Md& m, const Octets& mHash, std::size_t modBits, long salt, const Bn& value)
{
    const std::size_t emBits = modBits - 1, emLen = (emBits + 7) / 8, hLen = m.size;
    if (value.bits() > emBits || emLen < hLen + 2)
        return false;
    const Octets em = value.toBytes(emLen);
    if (em.back() != 0xbc || (em[0] & ~(0xff >> (8 * emLen - emBits))))
        return false;
    Octets db(em.begin(), em.begin() + std::ptrdiff_t(emLen - hLen - 1));
    const Octets H(em.begin() + std::ptrdiff_t(emLen - hLen - 1), em.end() - 1);
    const Octets mask = mgf1(m, H.data(), H.size(), db.size());
    for (std::size_t i = 0; i < db.size(); ++i)
        db[i] ^= mask[i];
    db[0] &= static_cast<unsigned char>(0xff >> (8 * emLen - emBits));
    std::size_t i = 0;
    while (i < db.size() && db[i] == 0)
        ++i;
    if (i == db.size() || db[i] != 1)
        return false;
    const std::size_t sLen = db.size() - i - 1;
    if (salt != -2 && salt != -3 && long(sLen) != pssSalt(salt, hLen, emLen))
        return false;
    Hasher h = hasherOf(m);
    const unsigned char zeros[8] = {0};
    h.update(zeros, 8);
    h.update(mHash);
    h.update(db.data() + i + 1, sLen);
    return h.finish() == H;
}

/// RSAES-OAEP's encoding of a message, `size` bytes.
bool oaepEncode(const Md& m, const Bytes& label, const Bytes& msg, std::size_t size, Octets& em)
{
    const std::size_t hLen = m.size;
    if (size < 2 * hLen + 2 || msg.size > size - 2 * hLen - 2)
        return false;
    Octets db = digestOf(m, label.data, label.size);
    db.resize(size - hLen - 1 - msg.size - 1, 0);
    db.push_back(1);
    db.insert(db.end(), msg.data, msg.data + msg.size);
    Octets seed(hLen);
    randomBytes(seed.data(), seed.size());
    const Octets dbMask = mgf1(m, seed.data(), hLen, db.size());
    for (std::size_t i = 0; i < db.size(); ++i)
        db[i] ^= dbMask[i];
    const Octets seedMask = mgf1(m, db.data(), db.size(), hLen);
    for (std::size_t i = 0; i < hLen; ++i)
        seed[i] ^= seedMask[i];
    em.assign(1, 0);
    em.insert(em.end(), seed.begin(), seed.end());
    em.insert(em.end(), db.begin(), db.end());
    return true;
}
bool oaepDecode(const Md& m, const Bytes& label, const Octets& em, Octets& out)
{
    const std::size_t hLen = m.size;
    if (em.size() < 2 * hLen + 2 || em[0] != 0)
        return false;
    Octets seed(em.begin() + 1, em.begin() + 1 + std::ptrdiff_t(hLen)), db(em.begin() + 1 + std::ptrdiff_t(hLen), em.end());
    const Octets seedMask = mgf1(m, db.data(), db.size(), hLen);
    for (std::size_t i = 0; i < hLen; ++i)
        seed[i] ^= seedMask[i];
    const Octets dbMask = mgf1(m, seed.data(), hLen, db.size());
    for (std::size_t i = 0; i < db.size(); ++i)
        db[i] ^= dbMask[i];
    const Octets lHash = digestOf(m, label.data, label.size);
    if (!std::equal(lHash.begin(), lHash.end(), db.begin()))
        return false;
    std::size_t i = hLen;
    while (i < db.size() && db[i] == 0)
        ++i;
    if (i == db.size() || db[i] != 1)
        return false;
    out.assign(db.begin() + std::ptrdiff_t(i) + 1, db.end());
    return true;
}
/// PKCS#1 v1.5 padding of block type 1 (signatures, 0xff) or 2 (encryption, random bytes that are not zero).
bool pkcs1Pad(int type, const Bytes& msg, std::size_t size, Octets& em)
{
    if (size < 11 || msg.size > size - 11)
        return false;
    em.assign(size, 0xff);
    em[0] = 0;
    em[1] = static_cast<unsigned char>(type);
    const std::size_t end = size - msg.size - 1;
    if (type == 2)
        for (std::size_t i = 2; i < end; ++i)
            do
                randomBytes(&em[i], 1);
            while (em[i] == 0);
    em[end] = 0;
    std::copy(msg.data, msg.data + msg.size, em.begin() + std::ptrdiff_t(end) + 1);
    return true;
}
bool pkcs1Unpad(int type, const Octets& em, Octets& out)
{
    if (em.size() < 11 || em[0] != 0 || em[1] != type)
        return false;
    std::size_t i = 2;
    while (i < em.size() && em[i] != 0) {
        if (type == 1 && em[i] != 0xff)
            return false;
        ++i;
    }
    if (i == em.size() || i < 10)
        return false;
    out.assign(em.begin() + std::ptrdiff_t(i) + 1, em.end());
    return true;
}

/// A key of RSA made by CNG, whose exponent is always 65537, of a multiple of 64 bits.
bool rsaGenerateCng(std::size_t bits, Key& k)
{
    BCRYPT_KEY_HANDLE h = nullptr;
    ULONG size = 0;
    bool ok = bits % 64 == 0 && BCRYPT_SUCCESS(BCryptGenerateKeyPair(BCRYPT_RSA_ALG_HANDLE, &h, ULONG(bits), 0)) && BCRYPT_SUCCESS(BCryptFinalizeKeyPair(h, 0))
              && BCRYPT_SUCCESS(BCryptExportKey(h, nullptr, BCRYPT_RSAFULLPRIVATE_BLOB, nullptr, 0, &size, 0));
    Octets blob(size);
    ok = ok && BCRYPT_SUCCESS(BCryptExportKey(h, nullptr, BCRYPT_RSAFULLPRIVATE_BLOB, blob.data(), size, &size, 0)) && size >= sizeof(BCRYPT_RSAKEY_BLOB);
    if (h)
        BCryptDestroyKey(h);
    if (!ok)
        return false;
    BCRYPT_RSAKEY_BLOB head;
    std::memcpy(&head, blob.data(), sizeof head);
    const unsigned char* p = blob.data() + sizeof head;
    const auto take = [&p](ULONG n) {
        Bn v = Bn::fromBytes(p, n);
        p += n;
        return v;
    };
    k.type = kRsa;
    k.priv = true;
    k.e = take(head.cbPublicExp);
    k.n = take(head.cbModulus);
    k.p = take(head.cbPrime1);
    k.q = take(head.cbPrime2);
    k.dp = take(head.cbPrime1);
    k.dq = take(head.cbPrime2);
    k.qi = take(head.cbPrime1);
    k.d = take(head.cbModulus);
    SecureZeroMemory(blob.data(), blob.size());
    return true;
}

/// A key of RSA: two primes such that e is prime to both p - 1 and q - 1, and n of `bits` bits.
bool rsaGenerate(std::size_t bits, const Bn& e, Key& k)
{
    if (bits < 512 || bits > 16384 || !e.isOdd() || cmp(e, Bn(3)) < 0)
        return false;
    if (cmp(e, Bn(65537)) == 0 && rsaGenerateCng(bits, k))
        return true;
    const Bn one(1);
    for (;;) {
        Bn p, q;
        do {
            if (!generatePrime((bits + 1) / 2, false, nullptr, nullptr, p))
                return false;
        } while (!gcd(sub(p, one), e).isOne());
        do {
            if (!generatePrime(bits / 2, false, nullptr, nullptr, q))
                return false;
        } while (!gcd(sub(q, one), e).isOne() || cmp(p, q) == 0);
        if (cmp(p, q) < 0)
            std::swap(p, q);
        const Bn n = mul(p, q);
        if (n.bits() != bits)
            continue;
        const Bn p1 = sub(p, one), q1 = sub(q, one);
        Bn lambda, d, qi;
        divmod(mul(p1, q1), gcd(p1, q1), &lambda, nullptr);
        if (!modInverse(e, lambda, d) || !modInverse(q, p, qi))
            continue;
        k.type = kRsa;
        k.priv = true;
        k.n = n;
        k.e = e;
        k.d = d;
        k.dp = mod(d, p1);
        k.dq = mod(d, q1);
        k.qi = qi;
        k.p = std::move(p);
        k.q = std::move(q);
        return true;
    }
}

// ---- the prime curves (CNG) ----

BCRYPT_ALG_HANDLE ecAlgorithm(const Curve& c, bool ecdh)
{
    static std::mutex lock;
    static std::map<std::pair<const Curve*, bool>, BCRYPT_ALG_HANDLE> handles;
    std::lock_guard<std::mutex> hold(lock);
    BCRYPT_ALG_HANDLE& h = handles[{&c, ecdh}];
    if (!h) {
        BCRYPT_ALG_HANDLE opened = nullptr;
        if (!BCRYPT_SUCCESS(BCryptOpenAlgorithmProvider(&opened, ecdh ? BCRYPT_ECDH_ALGORITHM : BCRYPT_ECDSA_ALGORITHM, nullptr, 0)))
            return nullptr;
        if (!BCRYPT_SUCCESS(BCryptSetProperty(opened, BCRYPT_ECC_CURVE_NAME, reinterpret_cast<PUCHAR>(const_cast<wchar_t*>(c.cng)),
                                              ULONG((std::wcslen(c.cng) + 1) * sizeof(wchar_t)), 0))) {
            BCryptCloseAlgorithmProvider(opened, 0);
            return nullptr;
        }
        h = opened;
    }
    return h;
}
/// The key of an EC key in CNG, for ECDSA or ECDH, with its private number or without it.
BCRYPT_KEY_HANDLE ecImport(const Key& k, bool ecdh, bool priv)
{
    const Curve& c = *k.curve;
    BCRYPT_ALG_HANDLE alg = ecAlgorithm(c, ecdh);
    const ULONG magic = ecdh ? (priv ? BCRYPT_ECDH_PRIVATE_GENERIC_MAGIC : BCRYPT_ECDH_PUBLIC_GENERIC_MAGIC)
                             : (priv ? BCRYPT_ECDSA_PRIVATE_GENERIC_MAGIC : BCRYPT_ECDSA_PUBLIC_GENERIC_MAGIC);
    BCRYPT_ECCKEY_BLOB head{magic, ULONG(c.bytes)};
    Octets blob(reinterpret_cast<unsigned char*>(&head), reinterpret_cast<unsigned char*>(&head) + sizeof head);
    for (const Octets& part : {k.x.toBytes(c.bytes), k.y.toBytes(c.bytes)})
        blob.insert(blob.end(), part.begin(), part.end());
    if (priv) {
        const Octets d = k.d.toBytes(c.bytes);
        blob.insert(blob.end(), d.begin(), d.end());
    }
    BCRYPT_KEY_HANDLE h = nullptr;
    if (!alg || !BCRYPT_SUCCESS(BCryptImportKeyPair(alg, nullptr, priv ? BCRYPT_ECCPRIVATE_BLOB : BCRYPT_ECCPUBLIC_BLOB, &h, blob.data(), ULONG(blob.size()), 0)))
        h = nullptr;
    SecureZeroMemory(blob.data(), blob.size());
    return h;
}
bool ecGenerate(const Curve& c, Key& k)
{
    BCRYPT_ALG_HANDLE alg = ecAlgorithm(c, false);
    BCRYPT_KEY_HANDLE h = nullptr;
    if (!alg || !BCRYPT_SUCCESS(BCryptGenerateKeyPair(alg, &h, 0, 0)) || !BCRYPT_SUCCESS(BCryptFinalizeKeyPair(h, 0))) {
        if (h)
            BCryptDestroyKey(h);
        return false;
    }
    Octets blob(sizeof(BCRYPT_ECCKEY_BLOB) + 3 * c.bytes);
    ULONG got = 0;
    const bool ok = BCRYPT_SUCCESS(BCryptExportKey(h, nullptr, BCRYPT_ECCPRIVATE_BLOB, blob.data(), ULONG(blob.size()), &got, 0)) && got == blob.size();
    BCryptDestroyKey(h);
    if (ok) {
        const unsigned char* p = blob.data() + sizeof(BCRYPT_ECCKEY_BLOB);
        k.type = kEc;
        k.priv = true;
        k.curve = &c;
        k.x = Bn::fromBytes(p, c.bytes);
        k.y = Bn::fromBytes(p + c.bytes, c.bytes);
        k.d = Bn::fromBytes(p + 2 * c.bytes, c.bytes);
    }
    SecureZeroMemory(blob.data(), blob.size());
    return ok;
}
/// The digest cut to the curve's order, as ECDSA takes it.
Octets ecDigest(const Curve& c, Octets digest)
{
    const std::size_t orderBytes = (c.n.bits() + 7) / 8;
    if (digest.size() > orderBytes)
        digest.resize(orderBytes);
    return digest;
}
bool ecSign(const Key& k, const Octets& digest, Octets& rs)
{
    BCRYPT_KEY_HANDLE h = ecImport(k, false, true);
    if (!h)
        return false;
    Octets hashed = ecDigest(*k.curve, digest);
    rs.resize(2 * k.curve->bytes);
    ULONG got = 0;
    const bool ok = BCRYPT_SUCCESS(BCryptSignHash(h, nullptr, hashed.data(), ULONG(hashed.size()), rs.data(), ULONG(rs.size()), &got, 0)) && got == rs.size();
    BCryptDestroyKey(h);
    return ok;
}
bool ecVerify(const Key& k, const Octets& digest, const Octets& rs)
{
    BCRYPT_KEY_HANDLE h = ecImport(k, false, false);
    if (!h)
        return false;
    Octets hashed = ecDigest(*k.curve, digest);
    const bool ok = BCRYPT_SUCCESS(BCryptVerifySignature(h, nullptr, hashed.data(), ULONG(hashed.size()), const_cast<PUCHAR>(rs.data()), ULONG(rs.size()), 0));
    BCryptDestroyKey(h);
    return ok;
}
bool ecDerive(const Key& k, const Key& peer, Octets& out)
{
    if (peer.curve != k.curve)
        return false;
    BCRYPT_KEY_HANDLE mine = ecImport(k, true, true), theirs = ecImport(peer, true, false);
    BCRYPT_SECRET_HANDLE secret = nullptr;
    out.resize(k.curve->bytes);
    ULONG got = 0;
    const bool ok = mine && theirs && BCRYPT_SUCCESS(BCryptSecretAgreement(mine, theirs, &secret, 0))
                    && BCRYPT_SUCCESS(BCryptDeriveKey(secret, BCRYPT_KDF_RAW_SECRET, nullptr, out.data(), ULONG(out.size()), &got, 0)) && got == out.size();
    if (secret)
        BCryptDestroySecret(secret);
    if (mine)
        BCryptDestroyKey(mine);
    if (theirs)
        BCryptDestroyKey(theirs);
    // (CNG gives the raw secret with its lowest byte first.)
    std::reverse(out.begin(), out.end());
    return ok;
}
/// An ECDSA signature as DER and as r and s side by side, each `size` bytes.
bool derToRs(const unsigned char* der, std::size_t len, std::size_t size, Octets& out)
{
    DerReader r(der, len);
    Der seq;
    Bn rv, sv;
    if (!r.expect(kTagSequence, seq) || !r.done())
        return false;
    DerReader in(seq);
    if (!in.integer(rv) || !in.integer(sv) || !in.done() || in.bad || rv.bits() > size * 8 || sv.bits() > size * 8)
        return false;
    out = rv.toBytes(size);
    const Octets s = sv.toBytes(size);
    out.insert(out.end(), s.begin(), s.end());
    return true;
}
Octets rsToDer(const Octets& rs)
{
    const std::size_t half = rs.size() / 2;
    return derSeq({derInt(Bn::fromBytes(rs.data(), half)), derInt(Bn::fromBytes(rs.data() + half, half))});
}

// ---- signatures ----

enum class Sig { Ok, Bad, Refused };  // Refused: the key or its options cannot sign or verify
/// The digest of a signature: none for Ed25519; SHA-256 when none is named for the others.
Sig sigDigest(const Key& k, const Value& digest, const Md*& md)
{
    md = nullptr;
    if (k.type == kEd25519)
        return digest.isString() ? Sig::Refused : Sig::Ok;
    if (k.type == kX25519 || k.type == kDh)
        return Sig::Refused;
    md = digest.isString() ? mdOf(digest.toString()) : mdOf("sha256");
    return md ? Sig::Ok : Sig::Refused;
}
Sig signWith(const Key& k, const Md* md, const unsigned char* data, std::size_t size, int padding, long salt, bool p1363, Octets& out)
{
    if (k.type == kEd25519) {
        out.resize(64);
        ed::sign(out.data(), data, size, k.raw, k.rawPub);
        return Sig::Ok;
    }
    const Octets digest = digestOf(*md, data, size);
    if (k.type == kEc) {
        Octets rs;
        if (!ecSign(k, digest, rs))
            return Sig::Bad;
        out = p1363 ? rs : rsToDer(rs);
        return Sig::Ok;
    }
    if (!padding)
        padding = k.type == kRsaPss ? 6 : 1;
    Octets em;
    if (padding == 1 ? !pkcs1Signature(*md, digest, k.rsaBytes(), em) : padding == 6 ? !pssEncode(*md, digest, k.n.bits(), salt, em) : true)
        return padding == 1 || padding == 6 ? Sig::Bad : Sig::Refused;
    out = rsaPrivateOp(k, Bn::fromBytes(em)).toBytes(k.rsaBytes());
    return Sig::Ok;
}
Sig verifyWith(const Key& k, const Md* md, const unsigned char* data, std::size_t size, const unsigned char* sig, std::size_t sigSize, int padding, long salt, bool p1363)
{
    if (k.type == kEd25519)
        return ed::verify(sig, sigSize, data, size, k.rawPub) ? Sig::Ok : Sig::Bad;
    const Octets digest = digestOf(*md, data, size);
    if (k.type == kEc) {
        Octets rs;
        if (p1363) {
            if (sigSize != 2 * k.curve->bytes)
                return Sig::Bad;
            rs.assign(sig, sig + sigSize);
        } else if (!derToRs(sig, sigSize, k.curve->bytes, rs)) {
            return Sig::Bad;
        }
        return ecVerify(k, digest, rs) ? Sig::Ok : Sig::Bad;
    }
    if (!padding)
        padding = k.type == kRsaPss ? 6 : 1;
    if (padding != 1 && padding != 6)
        return Sig::Refused;
    const Bn s = Bn::fromBytes(sig, sigSize);
    if (sigSize != k.rsaBytes() || cmp(s, k.n) >= 0)
        return Sig::Bad;
    const Bn m = rsaPublicOp(k, s);
    if (padding == 6)
        return pssVerify(*md, digest, k.n.bits(), salt, m) ? Sig::Ok : Sig::Bad;
    Octets em;
    return pkcs1Signature(*md, digest, k.rsaBytes(), em) && m.toBytes(k.rsaBytes()) == em ? Sig::Ok : Sig::Bad;
}

// ---- the groups of Diffie and Hellman ----

/// The prime of RFC 2409 and RFC 3526 of `bits` bits: 2^n - 2^(n-64) - 1 + 2^64 * (floor(2^(n-130) pi) + c).
Bn dhPrime(std::size_t bits)
{
    static const std::pair<std::size_t, std::uint32_t> kGroups[] = {{768, 149686},  {1024, 129093},  {1536, 741804}, {2048, 124476},
                                                                    {3072, 1690314}, {4096, 240904}, {6144, 929484}, {8192, 4743158}};
    std::uint32_t c = 0;
    for (const auto& g : kGroups)
        if (g.first == bits)
            c = g.second;
    if (!c)
        return Bn();
    // pi with 8192 + 64 bits after the point, from Machin's formula: 16 atan(1/5) - 4 atan(1/239).
    static const Bn pi = [] {
        const std::size_t scale = 8192 + 64;
        const auto atanInverse = [scale](std::uint32_t x) {
            Bn term, sum;
            divmod(shiftLeft(Bn(1), scale), Bn(x), &term, nullptr);
            const Bn x2(std::uint64_t(x) * x);
            bool minus = false;
            for (std::uint32_t k = 1; !term.isZero(); k += 2) {
                Bn part;
                divmod(term, Bn(k), &part, nullptr);
                sum = minus ? sub(sum, part) : add(sum, part);
                minus = !minus;
                divmod(term, x2, &term, nullptr);
            }
            return sum;
        };
        return sub(shiftLeft(atanInverse(5), 4), shiftLeft(atanInverse(239), 2));
    }();
    const Bn floorPi = shiftRight(pi, 8192 + 64 - (bits - 130));
    const Bn top = sub(shiftLeft(Bn(1), bits), add(shiftLeft(Bn(1), bits - 64), Bn(1)));
    return add(top, shiftLeft(add(floorPi, Bn(c)), 64));
}
std::size_t dhGroupBits(std::string_view name)
{
    if (name == "modp1")
        return 768;
    if (name == "modp2")
        return 1024;
    if (name == "modp5")
        return 1536;
    static const std::pair<std::string_view, std::size_t> kNames[] = {{"modp14", 2048}, {"modp15", 3072}, {"modp16", 4096}, {"modp17", 6144}, {"modp18", 8192}};
    for (const auto& g : kNames)
        if (name == g.first)
            return g.second;
    return 0;
}

// ---- key generation ----

struct GenerateJob
{
    std::string type, curve;
    int bits = 0;
    Octets exponent;
    std::unique_ptr<Key> key;

    void run()
    {
        auto k = std::make_unique<Key>();
        bool ok = false;
        if (type == "rsa" || type == "rsa-pss") {
            ok = bits > 0 && rsaGenerate(std::size_t(bits), exponent.empty() ? Bn(65537) : Bn::fromBytes(exponent), *k);
            if (type == "rsa-pss")
                k->type = kRsaPss;
        } else if (type == "ec") {
            const Curve* c = curveByName(curve);
            ok = c && ecGenerate(*c, *k);
        } else if (type == "ed25519" || type == "x25519") {
            k->type = type == "ed25519" ? kEd25519 : kX25519;
            k->priv = true;
            ok = randomBytes(k->raw, 32);
            if (k->type == kEd25519)
                ed::publicOf(k->rawPub, k->raw);
            else
                ed::x25519Base(k->rawPub, k->raw);
        } else if (type == "dh" && curve.rfind("modp_", 0) == 0) {
            k->type = kDh;
            k->priv = true;
            k->p = dhPrime(std::size_t(std::atoi(curve.c_str() + 5)));
            k->g = Bn(2);
            ok = !k->p.isZero();
            if (ok) {
                k->d = randomBelow(Bn(2), sub(k->p, Bn(1)));
                dhComplete(*k);
            }
        }
        if (ok)
            key = std::move(k);
    }
};

struct PrimeJob
{
    int bits = 0;
    bool safe = false, hasAdd = false, hasRem = false, ok = false;
    Bn add, rem, prime;
    void generate() { ok = bits > 0 && generatePrime(std::size_t(bits), safe, hasAdd ? &add : nullptr, hasRem ? &rem : nullptr, prime); }
    void check() { ok = isProbablePrime(prime, prime.bits() > 2048 ? 128 : 64); }
};

// ---- certificates ----

struct Cert
{
    Octets der;
    Der tbs, sigAlg, sig, serial, issuer, subject, notBefore, notAfter, spki;
    std::string sigOid;
    std::vector<std::pair<std::string, Der>> extensions;  // OID, and the contents of the value's OCTET STRING
    const Der* extension(std::string_view oid) const
    {
        for (const auto& e : extensions)
            if (e.first == oid)
                return &e.second;
        return nullptr;
    }
};
void freeCert(void* p) { delete static_cast<Cert*>(p); }

bool parseCert(Cert& c)
{
    DerReader r(c.der.data(), c.der.size());
    Der cert, version, validity, sigOid;
    if (!r.expect(kTagSequence, cert))
        return false;
    DerReader top(cert);
    if (!top.expect(kTagSequence, c.tbs) || !top.expect(kTagSequence, c.sigAlg) || !top.expect(kTagBitString, c.sig) || c.sig.size < 1)
        return false;
    DerReader alg(c.sigAlg);
    if (!alg.expect(kTagOid, sigOid))
        return false;
    c.sigOid = oidText(sigOid);
    DerReader t(c.tbs);
    if (t.peek() == 0xa0 && !t.next(version))
        return false;
    Der innerAlg;
    if (!t.expect(kTagInteger, c.serial) || !t.expect(kTagSequence, innerAlg) || !t.expect(kTagSequence, c.issuer) || !t.expect(kTagSequence, validity)
        || !t.expect(kTagSequence, c.subject) || !t.expect(kTagSequence, c.spki))
        return false;
    DerReader v(validity);
    if (!v.next(c.notBefore) || !v.next(c.notAfter))
        return false;
    while (!t.done()) {
        Der tagged;
        if (!t.next(tagged))
            return false;
        if (tagged.tag != 0xa3)
            continue;
        DerReader x(tagged);
        Der list;
        if (!x.expect(kTagSequence, list))
            return false;
        DerReader items(list);
        while (!items.done()) {
            Der one, oid, value;
            if (!items.expect(kTagSequence, one))
                return false;
            DerReader e(one);
            if (!e.expect(kTagOid, oid))
                return false;
            if (e.peek() == kTagBoolean && !e.next(value))
                return false;
            if (!e.expect(kTagOctetString, value))
                return false;
            c.extensions.emplace_back(oidText(oid), value);
        }
    }
    return !t.bad;
}

/// The text of a string of a name or a general name, as UTF-8.
std::string stringText(const Der& d)
{
    std::string out;
    if (d.tag == kTagBmp) {
        for (std::size_t i = 0; i + 1 < d.size; i += 2) {
            const unsigned cp = (unsigned(d.data[i]) << 8) | d.data[i + 1];
            if (cp < 0x80) {
                out += char(cp);
            } else if (cp < 0x800) {
                out += char(0xc0 | (cp >> 6));
                out += char(0x80 | (cp & 0x3f));
            } else {
                out += char(0xe0 | (cp >> 12));
                out += char(0x80 | ((cp >> 6) & 0x3f));
                out += char(0x80 | (cp & 0x3f));
            }
        }
    } else if (d.tag == kTagT61) {
        for (std::size_t i = 0; i < d.size; ++i) {
            const unsigned char ch = d.data[i];
            if (ch < 0x80) {
                out += char(ch);
            } else {
                out += char(0xc0 | (ch >> 6));
                out += char(0x80 | (ch & 0x3f));
            }
        }
    } else {
        out.assign(reinterpret_cast<const char*>(d.data), d.size);
    }
    // Control characters escaped, as ASN1_STRFLGS_ESC_CTRL does.
    std::string escaped;
    for (const char ch : out) {
        if (static_cast<unsigned char>(ch) < 0x20) {
            escaped += "\\" + hexUpper(reinterpret_cast<const unsigned char*>(&ch), 1);
        } else {
            escaped += ch;
        }
    }
    return escaped;
}

const char* attributeName(std::string_view oid)
{
    static const char* const kNames[][2] = {
        {"2.5.4.3", "CN"},       {"2.5.4.6", "C"},           {"2.5.4.7", "L"},          {"2.5.4.8", "ST"},
        {"2.5.4.10", "O"},       {"2.5.4.11", "OU"},         {"2.5.4.5", "serialNumber"}, {"2.5.4.4", "SN"},
        {"2.5.4.42", "GN"},      {"2.5.4.12", "title"},      {"2.5.4.9", "street"},     {"2.5.4.17", "postalCode"},
        {"2.5.4.43", "initials"}, {"2.5.4.44", "generationQualifier"}, {"2.5.4.46", "dnQualifier"}, {"2.5.4.65", "pseudonym"},
        {"2.5.4.15", "businessCategory"}, {"2.5.4.41", "name"}, {"2.5.4.13", "description"}, {"2.5.4.97", "organizationIdentifier"},
        {"1.2.840.113549.1.9.1", "emailAddress"}, {"0.9.2342.19200300.100.1.25", "DC"}, {"0.9.2342.19200300.100.1.1", "UID"},
        {"1.3.6.1.4.1.311.60.2.1.1", "jurisdictionL"}, {"1.3.6.1.4.1.311.60.2.1.2", "jurisdictionST"}, {"1.3.6.1.4.1.311.60.2.1.3", "jurisdictionC"},
    };
    for (const auto& n : kNames)
        if (oid == n[0])
            return n[1];
    return nullptr;
}
/// The attributes of a name, in order: (short name or OID, value).
std::vector<std::pair<std::string, std::string>> nameEntries(const Der& name, std::vector<bool>* sameSet = nullptr)
{
    std::vector<std::pair<std::string, std::string>> out;
    DerReader r(name);
    while (!r.done()) {
        Der set;
        if (!r.expect(kTagSet, set))
            break;
        DerReader s(set);
        bool first = true;
        while (!s.done()) {
            Der ava, oid, value;
            if (!s.expect(kTagSequence, ava))
                break;
            DerReader a(ava);
            if (!a.expect(kTagOid, oid) || !a.next(value))
                break;
            const std::string dotted = oidText(oid);
            const char* sn = attributeName(dotted);
            out.emplace_back(sn ? sn : dotted, stringText(value));
            if (sameSet)
                sameSet->push_back(!first);
            first = false;
        }
    }
    return out;
}
/// A name with one attribute on each line, as X509_NAME_print_ex with XN_FLAG_SEP_MULTILINE prints it.
std::string nameText(const Der& name)
{
    std::vector<bool> sameSet;
    const auto entries = nameEntries(name, &sameSet);
    std::string out;
    for (std::size_t i = 0; i < entries.size(); ++i) {
        if (i)
            out += sameSet[i] ? " + " : "\n";
        out += entries[i].first + "=" + entries[i].second;
    }
    return out;
}
std::string ipText(const unsigned char* p, std::size_t n)
{
    std::string out;
    if (n == 4) {
        for (std::size_t i = 0; i < 4; ++i)
            out += (i ? "." : "") + std::to_string(p[i]);
    } else if (n == 16) {
        char buf[8];
        for (std::size_t i = 0; i < 16; i += 2) {
            std::snprintf(buf, sizeof buf, "%X", (unsigned(p[i]) << 8) | p[i + 1]);
            out += (i ? ":" : "") + std::string(buf);
        }
    } else {
        out = "<invalid>";
    }
    return out;
}
/// One GeneralName as OpenSSL prints it ("DNS:example.com").
std::string generalNameText(const Der& g)
{
    const std::string text(reinterpret_cast<const char*>(g.data), g.size);
    switch (g.tag) {
    case 0x81: return "email:" + text;
    case 0x82: return "DNS:" + text;
    case 0x86: return "URI:" + text;
    case 0x87: return "IP Address:" + ipText(g.data, g.size);
    case 0x88: return "Registered ID:" + oidText(g);
    case 0xa4: {
        DerReader r(g);
        Der name;
        std::string out = "DirName:";
        if (r.expect(kTagSequence, name))
            for (const auto& e : nameEntries(name))
                out += "/" + e.first + "=" + e.second;
        return out;
    }
    default: return "othername:<unsupported>";
    }
}
std::vector<Der> generalNames(const Der& value)
{
    std::vector<Der> out;
    DerReader r(value);
    Der seq;
    if (!r.expect(kTagSequence, seq))
        return out;
    DerReader in(seq);
    Der g;
    while (!in.done() && in.next(g))
        out.push_back(g);
    return out;
}
std::string sanText(const Der& value)
{
    std::string out;
    for (const Der& g : generalNames(value))
        out += (out.empty() ? "" : ", ") + generalNameText(g);
    return out;
}
std::string aiaText(const Der& value)
{
    std::string out;
    DerReader r(value);
    Der seq;
    if (!r.expect(kTagSequence, seq))
        return out;
    DerReader in(seq);
    while (!in.done()) {
        Der desc, method, name;
        if (!in.expect(kTagSequence, desc))
            break;
        DerReader d(desc);
        if (!d.expect(kTagOid, method) || !d.next(name))
            break;
        const std::string oid = oidText(method);
        out += (oid == "1.3.6.1.5.5.7.48.1" ? std::string("OCSP") : oid == "1.3.6.1.5.5.7.48.2" ? std::string("CA Issuers") : oid) + " - "
               + generalNameText(name) + "\n";
    }
    return out;
}

struct Time
{
    int year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0;
    bool ok = false;
};
Time timeOf(const Der& d)
{
    Time t;
    const std::string s(reinterpret_cast<const char*>(d.data), d.size);
    const auto num = [&s](std::size_t at, std::size_t n) {
        int v = 0;
        for (std::size_t i = at; i < at + n && i < s.size(); ++i)
            v = v * 10 + (s[i] - '0');
        return v;
    };
    std::size_t at = 0;
    if (d.tag == kTagUtcTime && s.size() >= 12) {
        t.year = num(0, 2);
        t.year += t.year < 50 ? 2000 : 1900;
        at = 2;
    } else if (d.tag == kTagGeneralizedTime && s.size() >= 14) {
        t.year = num(0, 4);
        at = 4;
    } else {
        return t;
    }
    t.month = num(at, 2);
    t.day = num(at + 2, 2);
    t.hour = num(at + 4, 2);
    t.minute = num(at + 6, 2);
    t.second = num(at + 8, 2);
    t.ok = true;
    return t;
}
std::string timeText(const Time& t)
{
    static const char* const kMonths[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
    if (!t.ok || t.month < 1 || t.month > 12)
        return "Bad time value";
    char buf[64];
    std::snprintf(buf, sizeof buf, "%s %2d %02d:%02d:%02d %d GMT", kMonths[t.month - 1], t.day, t.hour, t.minute, t.second, t.year);
    return buf;
}
double timeMs(const Time& t)
{
    // Days since 1970 of a date in the proleptic Gregorian calendar.
    const int y = t.year - (t.month <= 2 ? 1 : 0);
    const int era = (y >= 0 ? y : y - 399) / 400;
    const int yoe = y - era * 400;
    const int doy = (153 * (t.month + (t.month > 2 ? -3 : 9)) + 2) / 5 + t.day - 1;
    const int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    const double days = double(era) * 146097 + doe - 719468;
    return ((days * 24 + t.hour) * 60 + t.minute) * 60000.0 + t.second * 1000.0;
}

const char* sigAlgName(std::string_view oid)
{
    static const char* const kNames[][2] = {
        {"1.2.840.113549.1.1.4", "md5WithRSAEncryption"},     {"1.2.840.113549.1.1.5", "sha1WithRSAEncryption"},
        {"1.2.840.113549.1.1.14", "sha224WithRSAEncryption"}, {"1.2.840.113549.1.1.11", "sha256WithRSAEncryption"},
        {"1.2.840.113549.1.1.12", "sha384WithRSAEncryption"}, {"1.2.840.113549.1.1.13", "sha512WithRSAEncryption"},
        {"1.2.840.113549.1.1.10", "rsassaPss"},               {"1.2.840.10045.4.1", "ecdsa-with-SHA1"},
        {"1.2.840.10045.4.3.1", "ecdsa-with-SHA224"},         {"1.2.840.10045.4.3.2", "ecdsa-with-SHA256"},
        {"1.2.840.10045.4.3.3", "ecdsa-with-SHA384"},         {"1.2.840.10045.4.3.4", "ecdsa-with-SHA512"},
        {"1.3.101.112", "ED25519"},
    };
    for (const auto& n : kNames)
        if (oid == n[0])
            return n[1];
    return nullptr;
}
/// The key type and digest of a signature algorithm; false for one this code does not verify.
bool sigAlgOf(std::string_view oid, KeyType& type, const Md*& md)
{
    static const char* const kAlgs[][3] = {
        {"1.2.840.113549.1.1.4", "rsa", "md5"},        {"1.2.840.113549.1.1.5", "rsa", "sha1"},     {"1.2.840.113549.1.1.14", "rsa", "sha224"},
        {"1.2.840.113549.1.1.11", "rsa", "sha256"},    {"1.2.840.113549.1.1.12", "rsa", "sha384"},  {"1.2.840.113549.1.1.13", "rsa", "sha512"},
        {"1.2.840.10045.4.1", "ec", "sha1"},           {"1.2.840.10045.4.3.1", "ec", "sha224"},     {"1.2.840.10045.4.3.2", "ec", "sha256"},
        {"1.2.840.10045.4.3.3", "ec", "sha384"},       {"1.2.840.10045.4.3.4", "ec", "sha512"},     {"1.3.101.112", "ed25519", ""},
    };
    for (const auto& a : kAlgs)
        if (oid == a[0]) {
            type = a[1][0] == 'r' ? kRsa : a[1][0] == 'e' && a[1][1] == 'c' ? kEc : kEd25519;
            md = *a[2] ? mdOf(a[2]) : nullptr;
            return true;
        }
    return false;
}
/// Whether `key` made the signature `sig` (a BIT STRING) of `signedPart` with the algorithm `oid`.
bool verifySigned(const Key& key, std::string_view oid, const Der& signedPart, const Der& sig)
{
    KeyType type;
    const Md* md = nullptr;
    if (!sigAlgOf(oid, type, md) || sig.size < 1 || (type == kRsa ? !key.rsa() : key.type != type))
        return false;
    return verifyWith(key, md, signedPart.whole, signedPart.wholeSize, sig.data + 1, sig.size - 1, 1, -2, false) == Sig::Ok;
}

/// BasicConstraints' cA.
bool isCa(const Cert& c)
{
    const Der* bc = c.extension("2.5.29.19");
    if (!bc)
        return false;
    DerReader r(*bc);
    Der seq, flag;
    if (!r.expect(kTagSequence, seq))
        return false;
    DerReader in(seq);
    if (in.peek() != kTagBoolean || !in.next(flag) || flag.size != 1 || !flag.data[0])
        return false;
    // With a KeyUsage, keyCertSign has to be in it.
    const Der* ku = c.extension("2.5.29.15");
    if (!ku)
        return true;
    DerReader kr(*ku);
    Der bits;
    return kr.expect(kTagBitString, bits) && bits.size >= 2 && (bits.data[1] & 0x04);
}
/// X509_check_issued: the issuer's subject is the certificate's issuer, the key identifiers agree, and the issuer may
/// sign certificates.
bool issuedBy(const Cert& c, const Cert& issuer)
{
    if (c.issuer.wholeSize != issuer.subject.wholeSize || std::memcmp(c.issuer.whole, issuer.subject.whole, c.issuer.wholeSize) != 0)
        return false;
    const Der* akid = c.extension("2.5.29.35");
    const Der* skid = issuer.extension("2.5.29.14");
    if (akid && skid) {
        DerReader ar(*akid), sr(*skid);
        Der aseq, keyId, sid;
        if (ar.expect(kTagSequence, aseq)) {
            DerReader in(aseq);
            if (in.peek() == 0x80 && in.next(keyId) && sr.expect(kTagOctetString, sid)
                && (keyId.size != sid.size || std::memcmp(keyId.data, sid.data, sid.size) != 0))
                return false;
        }
    }
    if (const Der* ku = issuer.extension("2.5.29.15")) {
        DerReader kr(*ku);
        Der bits;
        if (!kr.expect(kTagBitString, bits) || bits.size < 2 || !(bits.data[1] & 0x04))
            return false;
    }
    return true;
}

/// A host name matched against a name of the certificate, as X509_check_host does it. `flags`: 0x2 no wildcards,
/// 0x4 no partial wildcards, 0x8 wildcards over several labels.
bool hostMatches(std::string pattern, std::string host, unsigned flags)
{
    const auto lower = [](std::string& s) {
        for (char& c : s)
            c = char(std::tolower(static_cast<unsigned char>(c)));
    };
    lower(pattern);
    lower(host);
    if (pattern == host)
        return true;
    const std::size_t star = pattern.find('*');
    if (star == std::string::npos || (flags & 0x2))
        return false;
    // The wildcard only in the first label, and at least two labels after it.
    const std::size_t dot = pattern.find('.');
    if (dot == std::string::npos || star > dot || pattern.find('*', star + 1) != std::string::npos || std::count(pattern.begin() + std::ptrdiff_t(dot), pattern.end(), '.') < 2)
        return false;
    if ((flags & 0x4) && dot != 1)
        return false;
    const std::string prefix = pattern.substr(0, star), suffix = pattern.substr(star + 1, dot - star - 1), rest = pattern.substr(dot);
    if (host.size() < rest.size() || host.compare(host.size() - rest.size(), rest.size(), rest) != 0)
        return false;
    const std::string label = host.substr(0, host.size() - rest.size());
    if (label.size() < prefix.size() + suffix.size() || label.empty())
        return false;
    if (!(flags & 0x8) && label.find('.') != std::string::npos)
        return false;
    return label.compare(0, prefix.size(), prefix) == 0 && label.compare(label.size() - suffix.size(), suffix.size(), suffix) == 0;
}
bool parseIp(const std::string& text, Octets& out)
{
    out.clear();
    if (text.find(':') == std::string::npos) {
        unsigned a[4];
        char tail;
        if (std::sscanf(text.c_str(), "%u.%u.%u.%u%c", &a[0], &a[1], &a[2], &a[3], &tail) != 4)
            return false;
        for (const unsigned v : a) {
            if (v > 255)
                return false;
            out.push_back(static_cast<unsigned char>(v));
        }
        return true;
    }
    // IPv6, with "::" for zeros.
    std::vector<std::uint16_t> head, tail;
    std::vector<std::uint16_t>* part = &head;
    std::size_t i = 0;
    if (text.compare(0, 2, "::") == 0) {
        part = &tail;
        i = 2;
    }
    while (i < text.size()) {
        std::size_t end = text.find(':', i);
        if (end == std::string::npos)
            end = text.size();
        const std::string group = text.substr(i, end - i);
        if (group.empty() || group.size() > 4 || group.find_first_not_of("0123456789abcdefABCDEF") != std::string::npos)
            return false;
        part->push_back(std::uint16_t(std::stoul(group, nullptr, 16)));
        i = end + 1;
        if (end + 1 < text.size() && text[end + 1] == ':') {
            if (part == &tail)
                return false;
            part = &tail;
            ++i;
        }
    }
    if (head.size() + tail.size() > 8 || (part == &head && head.size() != 8))
        return false;
    head.resize(8 - tail.size(), 0);
    head.insert(head.end(), tail.begin(), tail.end());
    for (const std::uint16_t g : head) {
        out.push_back(static_cast<unsigned char>(g >> 8));
        out.push_back(static_cast<unsigned char>(g));
    }
    return true;
}

// ---- cipher information ----

struct CipherInfo
{
    const char* name;  // OpenSSL's short name, in lower case
    int nid;
    const char* mode;
    int block, iv, key;
};
const CipherInfo kCipherInfos[] = {
    {"aes-128-ecb", 418, "ecb", 16, 0, 16},       {"aes-128-cbc", 419, "cbc", 16, 16, 16},      {"aes-128-ofb", 420, "ofb", 1, 16, 16},
    {"aes-128-cfb", 421, "cfb", 1, 16, 16},       {"aes-192-ecb", 422, "ecb", 16, 0, 24},       {"aes-192-cbc", 423, "cbc", 16, 16, 24},
    {"aes-192-ofb", 424, "ofb", 1, 16, 24},       {"aes-192-cfb", 425, "cfb", 1, 16, 24},       {"aes-256-ecb", 426, "ecb", 16, 0, 32},
    {"aes-256-cbc", 427, "cbc", 16, 16, 32},      {"aes-256-ofb", 428, "ofb", 1, 16, 32},       {"aes-256-cfb", 429, "cfb", 1, 16, 32},
    {"id-aes128-gcm", 895, "gcm", 1, 12, 16},     {"id-aes192-gcm", 898, "gcm", 1, 12, 24},     {"id-aes256-gcm", 901, "gcm", 1, 12, 32},
    {"aes-128-ctr", 904, "ctr", 1, 16, 16},       {"aes-192-ctr", 905, "ctr", 1, 16, 24},       {"aes-256-ctr", 906, "ctr", 1, 16, 32},
    {"des-ede3-cbc", 44, "cbc", 8, 8, 24},        {"chacha20-poly1305", 1018, nullptr, 1, 12, 32},
};
const CipherInfo* cipherInfoOf(std::string name)
{
    static const char* const kAliases[][2] = {
        {"aes128", "aes-128-cbc"},         {"aes192", "aes-192-cbc"},         {"aes256", "aes-256-cbc"},
        {"aes-128-gcm", "id-aes128-gcm"},  {"aes-192-gcm", "id-aes192-gcm"},  {"aes-256-gcm", "id-aes256-gcm"},
        {"aes-128-cfb128", "aes-128-cfb"}, {"aes-192-cfb128", "aes-192-cfb"}, {"aes-256-cfb128", "aes-256-cfb"},
        {"des3", "des-ede3-cbc"},
    };
    for (char& c : name)
        c = char(std::tolower(static_cast<unsigned char>(c)));
    for (const auto& a : kAliases)
        if (name == a[0]) {
            name = a[1];
            break;
        }
    for (const CipherInfo& c : kCipherInfos)
        if (name == c.name)
            return &c;
    return nullptr;
}

/// A PEM label of a private key.
bool privateLabel(const std::string& l) { return l == "PRIVATE KEY" || l == "ENCRYPTED PRIVATE KEY" || l == "RSA PRIVATE KEY" || l == "EC PRIVATE KEY"; }

}  // namespace

void installPkeyNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("pkey", n);

    def(ctx, n, "lastError", [&ctx](CallInfo&) -> Value {
        if (gError.empty())
            return Value::null();
        const std::string code = gError;
        gError.clear();
        const Value pair[] = {ctx.str(code), ctx.str("error:" + code)};
        return ctx.array(pair, 2);
    }, 0);

    def(ctx, n, "parse", [&ctx](CallInfo& ci) -> Value {
        const Bytes data(ci.arg(0)), pass(ci.arg(2));
        const int kind = ci.arg(1).toInt();
        gError.clear();
        auto k = std::make_unique<Key>();
        const std::string_view text(reinterpret_cast<const char*>(data.data), data.size);
        bool ok = false;
        if (kind == 0) {
            Pem pem;
            if (!readPem(text, privateLabel, pem))
                return fail("ERR_OSSL_PEM_NO_START_LINE");
            const auto proc = pem.headers.find("Proc-Type");
            Octets der = pem.der;
            if (pem.label == "ENCRYPTED PRIVATE KEY" || (proc != pem.headers.end() && proc->second.find("ENCRYPTED") != std::string::npos)) {
                if (!pass.given)
                    return Value(false);
                const bool decrypted = pem.label == "ENCRYPTED PRIVATE KEY" ? decryptPkcs8(pem.der.data(), pem.der.size(), pass, der) == Decrypt::Ok
                                                                            : decryptTraditional(pem, pass, der);
                if (!decrypted)
                    return fail("ERR_OSSL_EVP_BAD_DECRYPT");
            }
            ok = pem.label == "RSA PRIVATE KEY" ? readRsaPrivate(der.data(), der.size(), *k)
               : pem.label == "EC PRIVATE KEY"  ? readSec1(der.data(), der.size(), nullptr, *k)
                                                : readPkcs8(der.data(), der.size(), *k);
        } else if (kind == 1) {
            Pem pem;
            if (!readPem(text, [](const std::string& l) { return l == "PUBLIC KEY" || l == "RSA PUBLIC KEY" || l == "CERTIFICATE"; }, pem))
                return fail("ERR_OSSL_PEM_NO_START_LINE");
            if (pem.label == "RSA PUBLIC KEY") {
                ok = readRsaPublic(pem.der.data(), pem.der.size(), *k);
            } else if (pem.label == "CERTIFICATE") {
                Cert c;
                c.der = pem.der;
                ok = parseCert(c) && readSpki(c.spki.whole, c.spki.wholeSize, *k);
            } else {
                ok = readSpki(pem.der.data(), pem.der.size(), *k);
            }
        } else if (kind == 2) {
            ok = readPkcs8(data.data, data.size, *k);
            if (!ok) {
                Octets der;
                const Decrypt d = decryptPkcs8(data.data, data.size, pass, der);
                if (d != Decrypt::NotEncrypted && !pass.given)
                    return Value(false);
                ok = d == Decrypt::Ok && readPkcs8(der.data(), der.size(), *k);
            }
        } else if (kind == 3) {
            ok = readRsaPrivate(data.data, data.size, *k);
        } else if (kind == 4) {
            ok = readSec1(data.data, data.size, nullptr, *k);
        } else if (kind == 5) {
            ok = readSpki(data.data, data.size, *k);
        } else if (kind == 6) {
            ok = readRsaPublic(data.data, data.size, *k);
        }
        if (!ok)
            return fail("ERR_OSSL_ASN1_WRONG_TAG");
        return keyValue(ctx, std::move(k));
    }, 3);

    def(ctx, n, "export", [&ctx](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        const int kind = ci.arg(1).toInt();
        const Bytes pass(ci.arg(3));
        const PemCipher* c = nullptr;
        gError.clear();
        if (ci.arg(2).isString() && !(c = pemCipherOf(ci.arg(2).toString())))
            return fail("ERR_OSSL_EVP_UNSUPPORTED_CIPHER");
        if (kind >= 4 && !k->priv)
            return Value::null();
        if (kind == 0 || kind == 1) {
            const Octets der = spkiOf(*k);
            return kind == 0 ? bytesValue(ctx, der) : ctx.str(pemText("PUBLIC KEY", der));
        }
        if (kind == 2 || kind == 3) {
            if (!k->rsa())
                return fail("ERR_OSSL_EVP_EXPECTING_AN_RSA_KEY");
            const Octets der = rsaPublicDer(*k);
            return kind == 2 ? bytesValue(ctx, der) : ctx.str(pemText("RSA PUBLIC KEY", der));
        }
        if (kind == 4 || kind == 5) {
            Octets der = pkcs8Of(*k);
            if (c) {
                Octets encrypted;
                if (!encryptPkcs8(der, *c, pass, encrypted))
                    return fail("ERR_OSSL_EVP_ENCRYPT_ERROR");
                SecureZeroMemory(der.data(), der.size());
                return kind == 4 ? bytesValue(ctx, encrypted) : ctx.str(pemText("ENCRYPTED PRIVATE KEY", encrypted));
            }
            return kind == 4 ? bytesValue(ctx, der) : ctx.str(pemText("PRIVATE KEY", der));
        }
        if (kind == 6 || kind == 7) {
            if (!k->rsa() && k->type != kEc)
                return fail("ERR_OSSL_EVP_UNSUPPORTED_PRIVATE_KEY_ALGORITHM");
            const Octets der = k->rsa() ? rsaPrivateDer(*k) : sec1Der(*k, true);
            if (kind == 6)
                return bytesValue(ctx, der);
            std::string pem;
            if (!traditionalPem(k->rsa() ? "RSA PRIVATE KEY" : "EC PRIVATE KEY", der, c, pass, pem))
                return fail("ERR_OSSL_EVP_ENCRYPT_ERROR");
            return ctx.str(pem);
        }
        return Value::null();
    }, 4);

    def(ctx, n, "info", [&ctx](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        Value o = ctx.object();
        o.set("type", ctx.str(kTypeNames[k->type]));
        o.set("priv", Value(k->priv));
        o.set("bits", Value(std::int32_t(k->bits())));
        if (k->type == kEc)
            o.set("curve", ctx.str(k->curve->name));
        return o;
    }, 1);

    def(ctx, n, "params", [&ctx](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        Value o = ctx.object();
        const auto number = [&](const char* name, const Bn& v, std::size_t pad = 0) {
            const Octets b = v.toBytes(pad);
            o.set(name, bytesValue(ctx, b));
        };
        if (k->rsa()) {
            number("n", k->n);
            number("e", k->e);
            if (k->priv) {
                number("d", k->d);
                if (!k->p.isZero()) {
                    number("p", k->p);
                    number("q", k->q);
                    number("dp", k->dp);
                    number("dq", k->dq);
                    number("qi", k->qi);
                }
            }
        } else if (k->type == kEc) {
            number("x", k->x, k->curve->bytes);
            number("y", k->y, k->curve->bytes);
            if (k->priv)
                number("d", k->d, k->curve->bytes);
        } else if (k->type == kDh) {
            number("p", k->p);
            number("g", k->g);
            number("pub", k->pub);
            if (k->priv)
                number("priv", k->d);
        } else {
            o.set("pub", bytesValue(ctx, k->rawPub, 32));
            if (k->priv)
                o.set("priv", bytesValue(ctx, k->raw, 32));
        }
        return o;
    }, 1);

    def(ctx, n, "fromParams", [&ctx](CallInfo& ci) -> Value {
        const std::string type = ci.arg(0).toString();
        const Value o = ci.arg(1);
        gError.clear();
        auto k = std::make_unique<Key>();
        const auto has = [&o](const char* name) { return !o.get(name).isNullish(); };
        if (type == "ed25519" || type == "x25519") {
            k->type = type == "ed25519" ? kEd25519 : kX25519;
            k->priv = has("priv");
            const Bytes raw(o.get(k->priv ? "priv" : "pub"));
            if (raw.size != 32)
                return fail("ERR_OSSL_EC_INVALID_KEY");
            if (k->priv) {
                std::memcpy(k->raw, raw.data, 32);
                if (k->type == kEd25519)
                    ed::publicOf(k->rawPub, k->raw);
                else
                    ed::x25519Base(k->rawPub, k->raw);
            } else {
                std::memcpy(k->rawPub, raw.data, 32);
            }
        } else if (type == "rsa") {
            k->type = kRsa;
            k->n = bnOf(o.get("n"));
            k->e = bnOf(o.get("e"));
            k->priv = has("d");
            k->d = bnOf(o.get("d"));
            k->p = bnOf(o.get("p"));
            k->q = bnOf(o.get("q"));
            k->dp = bnOf(o.get("dp"));
            k->dq = bnOf(o.get("dq"));
            k->qi = bnOf(o.get("qi"));
        } else if (type == "ec") {
            k->type = kEc;
            k->curve = curveByName(o.get("curve").toString());
            if (!k->curve)
                return fail("ERR_OSSL_EC_INVALID_CURVE");
            k->priv = has("d");
            if (k->priv) {
                k->d = bnOf(o.get("d"));
                if (k->d.isZero() || cmp(k->d, k->curve->n) >= 0)
                    return fail("ERR_OSSL_EC_INVALID_PRIVATE_KEY");
            }
            if (has("pub")) {
                const Bytes pub(o.get("pub"));
                if (!decodePoint(*k->curve, pub.data, pub.size, k->x, k->y) || !ecPublicValid(*k))
                    return fail("ERR_OSSL_EC_INVALID_ENCODING");
                // A private number that does not give the public point is refused.
                if (k->priv) {
                    Bn x, y;
                    if (!ecMul(*k->curve, k->d, k->curve->gx, k->curve->gy, x, y) || cmp(x, k->x) != 0 || cmp(y, k->y) != 0)
                        return fail("ERR_OSSL_EC_INVALID_PRIVATE_KEY");
                }
            } else if (!k->priv || !ecComplete(*k)) {
                return fail("ERR_OSSL_EC_INVALID_KEY");
            }
        } else if (type == "dh") {
            k->type = kDh;
            k->p = bnOf(o.get("p"));
            k->g = bnOf(o.get("g"));
            k->pub = bnOf(o.get("pub"));
            k->priv = has("priv");
            k->d = bnOf(o.get("priv"));
            if (k->p.isZero())
                return fail("ERR_OSSL_DH_INVALID_PARAMETER");
            if (k->priv && k->pub.isZero())
                dhComplete(*k);
        } else {
            return fail("ERR_OSSL_EVP_UNSUPPORTED_ALGORITHM");
        }
        return keyValue(ctx, std::move(k));
    }, 2);

    def(ctx, n, "publicOf", [&ctx](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        auto pub = std::make_unique<Key>();
        pub->type = k->type;
        pub->n = k->n;
        pub->e = k->e;
        pub->pssParams = k->pssParams;
        pub->curve = k->curve;
        pub->x = k->x;
        pub->y = k->y;
        pub->p = k->p;
        pub->g = k->g;
        pub->pub = k->pub;
        std::memcpy(pub->rawPub, k->rawPub, 32);
        return keyValue(ctx, std::move(pub));
    }, 1);

    def(ctx, n, "generate", [&rt](CallInfo& ci) -> Value {
        auto job = std::make_shared<GenerateJob>();
        job->type = ci.arg(0).toString();
        if (ci.arg(1).isString())
            job->curve = ci.arg(1).toString();
        else if (ci.arg(1).isNumber())
            job->bits = ci.arg(1).toInt();
        if (!ci.arg(2).isNullish() && !ci.arg(2).isNumber())
            job->exponent = Bytes(ci.arg(2)).octets();
        gError.clear();
        const Value cb = ci.arg(3);
        if (!cb.isFunction()) {
            job->run();
            if (!job->key)
                return fail("ERR_OSSL_EVP_KEYGEN_FAILURE");
            return keyValue(rt.context(), std::move(job->key));
        }
        rt.runBlocking([job] { job->run(); }, [&rt, job, cb] { cb.call({keyValue(rt.context(), std::move(job->key))}); });
        return Value::undefined();
    }, 4);

    def(ctx, n, "sign", [&ctx](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        const Bytes data(ci.arg(2));
        gError.clear();
        const Md* md = nullptr;
        if (!k->priv)
            return fail("ERR_OSSL_EVP_NOT_A_PRIVATE_KEY");
        if (sigDigest(*k, ci.arg(1), md) != Sig::Ok)
            return fail("ERR_OSSL_EVP_INVALID_DIGEST");
        Octets out;
        const long salt = ci.arg(4).isNumber() ? long(ci.arg(4).toInt()) : -4;
        const Sig s = signWith(*k, md, data.data, data.size, ci.arg(3).toInt(), salt, ci.arg(5).toBool(), out);
        if (s != Sig::Ok)
            return fail("ERR_OSSL_RSA_DATA_TOO_LARGE_FOR_KEY_SIZE");
        return bytesValue(ctx, out);
    }, 6);

    def(ctx, n, "verify", [](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        const Bytes data(ci.arg(2)), sig(ci.arg(3));
        gError.clear();
        const Md* md = nullptr;
        if (sigDigest(*k, ci.arg(1), md) != Sig::Ok)
            return fail("ERR_OSSL_EVP_INVALID_DIGEST");
        const long salt = ci.arg(5).isNumber() ? long(ci.arg(5).toInt()) : -2;
        // null: the key or its options cannot verify; false: the signature is not the data's.
        const Sig s = verifyWith(*k, md, data.data, data.size, sig.data, sig.size, ci.arg(4).toInt(), salt, ci.arg(6).toBool());
        return s == Sig::Refused ? fail("ERR_OSSL_EVP_OPERATION_NOT_SUPPORTED_FOR_THIS_KEYTYPE") : Value(s == Sig::Ok);
    }, 7);

    def(ctx, n, "derive", [&ctx](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        Key* peer = keyOf(ci, 1);
        gError.clear();
        if (!k->priv || k->type != peer->type)
            return fail("ERR_OSSL_EVP_DIFFERENT_KEY_TYPES");
        Octets out;
        if (k->type == kEc) {
            if (!ecDerive(*k, *peer, out))
                return fail("ERR_OSSL_EC_INCOMPATIBLE_OBJECTS");
        } else if (k->type == kX25519) {
            out.resize(32);
            ed::x25519(out.data(), k->raw, peer->rawPub);
            if (std::all_of(out.begin(), out.end(), [](unsigned char b) { return b == 0; }))
                return fail("ERR_OSSL_EVP_FAILED_DURING_DERIVATION");
        } else if (k->type == kDh) {
            if (cmp(k->p, peer->p) != 0 || cmp(peer->pub, Bn(1)) <= 0 || cmp(peer->pub, sub(k->p, Bn(1))) >= 0)
                return fail("ERR_OSSL_DH_INVALID_PUBLIC_KEY");
            out = modPow(peer->pub, k->d, k->p).toBytes((k->p.bits() + 7) / 8);
        } else {
            return fail("ERR_OSSL_EVP_OPERATION_NOT_SUPPORTED_FOR_THIS_KEYTYPE");
        }
        return bytesValue(ctx, out);
    }, 2);

    def(ctx, n, "rsaCrypt", [&ctx](CallInfo& ci) -> Value {
        Key* k = keyOf(ci, 0);
        const int op = ci.arg(1).toInt(), padding = ci.arg(3).toInt();
        const Bytes data(ci.arg(2)), label(ci.arg(5));
        gError.clear();
        if (!k->rsa())
            return fail("ERR_OSSL_EVP_OPERATION_NOT_SUPPORTED_FOR_THIS_KEYTYPE");
        if ((op == 1 || op == 2) && !k->priv)
            return Value::null();
        const Md* md = ci.arg(4).isString() ? mdOf(ci.arg(4).toString()) : mdOf("sha1");
        if (!md)
            return fail("ERR_OSSL_EVP_INVALID_DIGEST");
        const std::size_t size = k->rsaBytes();
        Octets em, out;
        if (op == 0 || op == 2) {
            // Pad, then the public (encrypt) or private (sign) operation.
            bool ok;
            if (padding == 3) {
                ok = data.size == size && cmp(Bn::fromBytes(data.data, data.size), k->n) < 0;
                em = data.octets();
            } else if (padding == 4 && op == 0) {
                ok = oaepEncode(*md, label, data, size, em);
            } else if (padding == 1) {
                ok = pkcs1Pad(op == 0 ? 2 : 1, data, size, em);
            } else {
                return fail("ERR_OSSL_RSA_UNKNOWN_PADDING_TYPE");
            }
            if (!ok)
                return fail("ERR_OSSL_RSA_DATA_TOO_LARGE_FOR_KEY_SIZE");
            const Bn m = Bn::fromBytes(em);
            out = (op == 0 ? rsaPublicOp(*k, m) : rsaPrivateOp(*k, m)).toBytes(size);
            return bytesValue(ctx, out);
        }
        const Bn c = Bn::fromBytes(data.data, data.size);
        if (data.size > size || cmp(c, k->n) >= 0)
            return fail("ERR_OSSL_RSA_DATA_TOO_LARGE_FOR_MODULUS");
        em = (op == 1 ? rsaPrivateOp(*k, c) : rsaPublicOp(*k, c)).toBytes(size);
        bool ok;
        if (padding == 3) {
            out = em;
            ok = true;
        } else if (padding == 4 && op == 1) {
            ok = oaepDecode(*md, label, em, out);
        } else if (padding == 1) {
            ok = pkcs1Unpad(op == 1 ? 2 : 1, em, out);
        } else {
            return fail("ERR_OSSL_RSA_UNKNOWN_PADDING_TYPE");
        }
        if (!ok)
            return fail(padding == 4 ? "ERR_OSSL_RSA_OAEP_DECODING_ERROR" : "ERR_OSSL_RSA_PADDING_CHECK_FAILED");
        return bytesValue(ctx, out);
    }, 6);

    def(ctx, n, "hkdf", [&ctx](CallInfo& ci) -> Value {
        const Md* md = mdOf(ci.arg(0).toString());
        const Bytes key(ci.arg(1)), salt(ci.arg(2)), info(ci.arg(3));
        const std::size_t len = std::size_t(ci.arg(4).toDouble());
        if (!md)
            return Value::null();
        gError.clear();
        if (len > 255 * md->size)
            return fail("ERR_OSSL_EVP_OUTPUT_WOULD_OVERFLOW");
        Hmac extract(*md, salt.data, salt.size);
        extract.update(key.data, key.size);
        const Octets prk = extract.finish();
        Octets out, t;
        for (unsigned char i = 1; out.size() < len; ++i) {
            Hmac h(*md, prk.data(), prk.size());
            h.update(t);
            h.update(info.data, info.size);
            h.update(&i, 1);
            t = h.finish();
            out.insert(out.end(), t.begin(), t.end());
        }
        out.resize(len);
        return bytesValue(ctx, out);
    }, 5);

    def(ctx, n, "modPow", [&ctx](CallInfo& ci) -> Value {
        const Bn m = bnOf(ci.arg(2));
        if (m.isZero())
            return Value::null();
        return bytesValue(ctx, modPow(bnOf(ci.arg(0)), bnOf(ci.arg(1)), m).toBytes());
    }, 3);
    def(ctx, n, "dhGroup", [&ctx](CallInfo& ci) -> Value {
        const std::size_t bits = dhGroupBits(ci.arg(0).toString());
        return bits ? bytesValue(ctx, dhPrime(bits).toBytes()) : Value::null();
    }, 1);
    def(ctx, n, "generatePrime", [&rt](CallInfo& ci) -> Value {
        auto job = std::make_shared<PrimeJob>();
        job->bits = ci.arg(0).toInt();
        job->safe = ci.arg(1).toBool();
        if ((job->hasAdd = !ci.arg(2).isNullish()))
            job->add = bnOf(ci.arg(2));
        if ((job->hasRem = !ci.arg(3).isNullish()))
            job->rem = bnOf(ci.arg(3));
        gError.clear();
        const Value cb = ci.arg(4);
        const auto result = [job](script::Context& c) {
            return job->ok ? bytesValue(c, job->prime.toBytes(std::size_t(job->bits + 7) / 8)) : Value::null();
        };
        if (!cb.isFunction()) {
            job->generate();
            if (!job->ok)
                return fail(job->bits < 3 ? "ERR_OSSL_BN_BITS_TOO_SMALL" : "ERR_OSSL_BN_NO_SOLUTION");
            return result(rt.context());
        }
        rt.runBlocking([job] { job->generate(); }, [&rt, result, cb] { cb.call({result(rt.context())}); });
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
        const Curve* c = curveByName(ci.arg(0).toString());
        const Bytes in(ci.arg(1));
        const int form = ci.arg(2).toInt();
        if (!c)
            return Value::null();
        // The point at infinity is one zero byte in every form.
        if (in.size == 1 && in.data[0] == 0) {
            const unsigned char zero = 0;
            return bytesValue(ctx, &zero, 1);
        }
        Bn x, y;
        if (!decodePoint(*c, in.data, in.size, x, y) || !onCurve(*c, x, y))
            return Value::null();
        return bytesValue(ctx, encodePoint(*c, x, y, form));
    }, 3);

    def(ctx, n, "cipherInfo", [&ctx](CallInfo& ci) -> Value {
        const CipherInfo* c = nullptr;
        if (ci.arg(0).isNumber()) {
            for (const CipherInfo& info : kCipherInfos)
                if (info.nid == ci.arg(0).toInt())
                    c = &info;
        } else {
            c = cipherInfoOf(ci.arg(0).toString());
        }
        if (!c)
            return Value::undefined();
        Value o = ctx.object();
        if (c->mode)
            o.set("mode", ctx.str(c->mode));
        o.set("name", ctx.str(c->name));
        o.set("nid", Value(std::int32_t(c->nid)));
        o.set("blockSize", Value(std::int32_t(c->block)));
        if (c->iv)
            o.set("ivLength", Value(std::int32_t(c->iv)));
        o.set("keyLength", Value(std::int32_t(c->key)));
        return o;
    }, 1);

    def(ctx, n, "x509Parse", [&ctx](CallInfo& ci) -> Value {
        const Bytes data(ci.arg(0));
        gError.clear();
        auto c = std::make_unique<Cert>();
        if (data.size && data.data[0] == '-') {
            Pem pem;
            if (!readPem(std::string_view(reinterpret_cast<const char*>(data.data), data.size), [](const std::string& l) { return l == "CERTIFICATE"; }, pem))
                return fail("ERR_OSSL_PEM_NO_START_LINE");
            c->der = std::move(pem.der);
        } else {
            c->der = data.octets();
        }
        if (!parseCert(*c))
            return fail("ERR_OSSL_ASN1_WRONG_TAG");
        // (The DER that was read, without what follows it.)
        c->der.resize(std::size_t(c->sig.data + c->sig.size - c->der.data()));
        return ctx.native(certKey(), c.release(), freeCert);
    }, 1);
    const auto certOf = [](CallInfo& ci, int index) { return static_cast<Cert*>(ci.arg(index).nativeHandle(certKey())); };
    def(ctx, n, "x509Info", [&ctx, certOf](CallInfo& ci) -> Value {
        Cert* c = certOf(ci, 0);
        if (!c)
            ci.fail(script::ErrorCode::TypeError, "not a certificate");
        Value o = ctx.object();
        o.set("subject", ctx.str(nameText(c->subject)));
        o.set("issuer", ctx.str(nameText(c->issuer)));
        const Der* san = c->extension("2.5.29.17");
        o.set("subjectAltName", san ? ctx.str(sanText(*san)) : Value::undefined());
        const Der* aia = c->extension("1.3.6.1.5.5.7.1.1");
        o.set("infoAccess", aia ? ctx.str(aiaText(*aia)) : Value::undefined());
        const Time from = timeOf(c->notBefore), to = timeOf(c->notAfter);
        o.set("validFrom", ctx.str(timeText(from)));
        o.set("validTo", ctx.str(timeText(to)));
        o.set("validFromMs", Value(timeMs(from)));
        o.set("validToMs", Value(timeMs(to)));
        const auto fingerprint = [&](const char* md) {
            const Octets d = digestOf(*mdOf(md), c->der.data(), c->der.size());
            return ctx.str(hexUpper(d.data(), d.size(), ":"));
        };
        o.set("fingerprint", fingerprint("sha1"));
        o.set("fingerprint256", fingerprint("sha256"));
        o.set("fingerprint512", fingerprint("sha512"));
        // The serial number in hexadecimal, without its leading zero bytes, as BN_bn2hex gives it.
        std::size_t skip = 0;
        while (skip + 1 < c->serial.size && c->serial.data[skip] == 0)
            ++skip;
        o.set("serialNumber", ctx.str(c->serial.size ? hexUpper(c->serial.data + skip, c->serial.size - skip) : "0"));
        o.set("ca", Value(isCa(*c)));
        const char* sigName = sigAlgName(c->sigOid);
        o.set("signatureAlgorithm", ctx.str(sigName ? sigName : c->sigOid.c_str()));
        o.set("signatureAlgorithmOid", ctx.str(c->sigOid));
        if (const Der* eku = c->extension("2.5.29.37")) {
            Value list = ctx.array();
            DerReader r(*eku);
            Der seq, oid;
            if (r.expect(kTagSequence, seq)) {
                DerReader in(seq);
                while (!in.done() && in.expect(kTagOid, oid))
                    list.push(ctx.str(oidText(oid)));
            }
            o.set("keyUsage", list);
        }
        o.set("raw", bytesValue(ctx, c->der));
        o.set("pem", ctx.str(pemText("CERTIFICATE", c->der)));
        o.set("selfIssued", Value(issuedBy(*c, *c)));
        return o;
    }, 1);
    def(ctx, n, "x509PublicKey", [&ctx, certOf](CallInfo& ci) -> Value {
        Cert* c = certOf(ci, 0);
        auto k = std::make_unique<Key>();
        return c && readSpki(c->spki.whole, c->spki.wholeSize, *k) ? keyValue(ctx, std::move(k)) : Value::null();
    }, 1);
    def(ctx, n, "x509Check", [&ctx, certOf](CallInfo& ci) -> Value {
        Cert* c = certOf(ci, 0);
        const int kind = ci.arg(1).toInt();
        const std::string name = ci.arg(2).toString();
        const unsigned flags = unsigned(ci.arg(3).toInt());
        if (!c)
            return Value::undefined();
        // The names of the subject alternative name of the kind asked for: [2] DNS, [1] email, [7] IP.
        const unsigned char tag = kind == 0 ? 0x82 : kind == 1 ? 0x81 : 0x87;
        std::vector<Der> names;
        if (const Der* san = c->extension("2.5.29.17"))
            for (const Der& g : generalNames(*san))
                if (g.tag == tag)
                    names.push_back(g);
        if (kind == 2) {
            Octets ip;
            if (!parseIp(name, ip))
                return Value::undefined();
            for (const Der& g : names)
                if (g.size == ip.size() && std::memcmp(g.data, ip.data(), ip.size()) == 0)
                    return ctx.str(name);
            return Value::undefined();
        }
        const auto matches = [&](const std::string& candidate) {
            if (kind == 0)
                return hostMatches(candidate, name, flags);
            // An address: the local part as it is, the domain in any case.
            const std::size_t at = candidate.rfind('@'), nameAt = name.rfind('@');
            if (at == std::string::npos || nameAt == std::string::npos || candidate.compare(0, at, name, 0, nameAt) != 0)
                return candidate == name;
            return hostMatches(candidate.substr(at + 1), name.substr(nameAt + 1), 0x2);
        };
        for (const Der& g : names) {
            const std::string candidate(reinterpret_cast<const char*>(g.data), g.size);
            if (matches(candidate))
                return ctx.str(kind == 0 ? candidate : name);
        }
        // The subject's common name (or address) when the certificate has no such alternative name, or always (0x1),
        // and never with 0x20.
        if ((flags & 0x20) || (!names.empty() && !(flags & 0x1)))
            return Value::undefined();
        const char* attribute = kind == 0 ? "CN" : "emailAddress";
        for (const auto& e : nameEntries(c->subject))
            if (e.first == attribute && matches(e.second))
                return ctx.str(kind == 0 ? e.second : name);
        return Value::undefined();
    }, 4);
    def(ctx, n, "x509Verify", [certOf](CallInfo& ci) -> Value {
        Cert* c = certOf(ci, 0);
        Key* k = keyOf(ci, 1);
        gError.clear();
        return Value(c && verifySigned(*k, c->sigOid, c->tbs, c->sig));
    }, 2);
    def(ctx, n, "x509CheckIssued", [certOf](CallInfo& ci) -> Value {
        Cert* c = certOf(ci, 0);
        Cert* issuer = certOf(ci, 1);
        return Value(c && issuer && issuedBy(*c, *issuer));
    }, 2);
    def(ctx, n, "x509CheckPrivateKey", [certOf](CallInfo& ci) -> Value {
        Cert* c = certOf(ci, 0);
        Key* k = keyOf(ci, 1);
        gError.clear();
        if (!c)
            return Value(false);
        Key fromCert;
        return Value(readSpki(c->spki.whole, c->spki.wholeSize, fromCert) && spkiOf(fromCert) == spkiOf(*k));
    }, 2);

    def(ctx, n, "spkac", [&ctx](CallInfo& ci) -> Value {
        const int op = ci.arg(0).toInt();
        const Bytes data(ci.arg(1));
        gError.clear();
        // (Spaces and line ends around the base64 text are not part of it.)
        std::size_t size = data.size;
        while (size && std::isspace(data.data[size - 1]))
            --size;
        Octets der;
        Der seq, pkac, sigAlg, sig, spki, challenge, sigOid;
        bool ok = unbase64(std::string_view(reinterpret_cast<const char*>(data.data), size), der);
        DerReader r(der.data(), der.size());
        ok = ok && r.expect(kTagSequence, seq);
        DerReader top(seq);
        ok = ok && top.expect(kTagSequence, pkac) && top.expect(kTagSequence, sigAlg) && top.expect(kTagBitString, sig);
        DerReader p(pkac);
        ok = ok && p.expect(kTagSequence, spki) && p.expect(kTagIa5, challenge);
        DerReader a(sigAlg);
        ok = ok && a.expect(kTagOid, sigOid);
        Key key;
        if (!ok)
            return op == 0 ? Value(false) : fail("ERR_OSSL_ASN1_WRONG_TAG");
        if (op == 0)
            return Value(readSpki(spki.whole, spki.wholeSize, key) && verifySigned(key, oidText(sigOid), pkac, sig));
        if (op == 1)
            return readSpki(spki.whole, spki.wholeSize, key) ? ctx.str(pemText("PUBLIC KEY", spkiOf(key))) : Value::null();
        if (op == 2)
            return bytesValue(ctx, challenge.data, challenge.size);
        return Value::null();
    }, 2);
}
