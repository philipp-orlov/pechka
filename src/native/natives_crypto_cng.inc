// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The crypto natives on Windows (included by natives_crypto.cpp, inside its anonymous namespace): CNG for SHA-256,
// SHA-384, SHA-512, random bytes, PBKDF2 and the AES and 3DES ciphers (AES key wrap, and GCM with a nonce or tag that
// CNG does not take, are done here over CNG's AES); libhash for MD5, SHA-1 (CNG's does not use the
// SHA instructions: a third of the speed) and the digests that CNG does not have. The
// natives, their arguments and their results are those of the OpenSSL version.

/// A digest in progress.
class Hasher
{
public:
    virtual ~Hasher() = default;
    virtual void update(const unsigned char* data, std::size_t size) = 0;
    /// Writes `size` bytes: the digest's own size, or any size for an extendable-output digest.
    virtual void finish(unsigned char* out, std::size_t size) = 0;
    virtual std::unique_ptr<Hasher> clone() const = 0;
};

class CngHasher final : public Hasher
{
public:
    CngHasher(BCRYPT_HASH_HANDLE handle, std::size_t digest) : handle_(handle), digest_(digest) {}
    ~CngHasher() override
    {
        if (handle_)
            BCryptDestroyHash(handle_);
    }
    static std::unique_ptr<Hasher> make(BCRYPT_ALG_HANDLE algorithm, std::size_t digest)
    {
        BCRYPT_HASH_HANDLE h = nullptr;
        if (!BCRYPT_SUCCESS(BCryptCreateHash(algorithm, &h, nullptr, 0, nullptr, 0, 0)))
            return nullptr;
        return std::make_unique<CngHasher>(h, digest);
    }
    void update(const unsigned char* data, std::size_t size) override
    {
        while (size) {
            const ULONG n = ULONG(size < 0x40000000u ? size : 0x40000000u);
            BCryptHashData(handle_, const_cast<PUCHAR>(data), n, 0);
            data += n;
            size -= n;
        }
    }
    void finish(unsigned char* out, std::size_t size) override
    {
        unsigned char full[64];
        BCryptFinishHash(handle_, full, ULONG(digest_), 0);
        std::memcpy(out, full, size < digest_ ? size : digest_);
    }
    std::unique_ptr<Hasher> clone() const override
    {
        BCRYPT_HASH_HANDLE h = nullptr;
        if (!BCRYPT_SUCCESS(BCryptDuplicateHash(handle_, &h, nullptr, 0, 0)))
            return nullptr;
        return std::make_unique<CngHasher>(h, digest_);
    }

private:
    BCRYPT_HASH_HANDLE handle_;
    std::size_t digest_;
};

/// A digest of libhash: T has update and finish (Keccak: finish with a size).
template <class T>
class SoftHasher final : public Hasher
{
public:
    SoftHasher(T d, std::size_t digest) : d_(d), digest_(digest) {}
    void update(const unsigned char* data, std::size_t size) override { d_.update(data, size); }
    void finish(unsigned char* out, std::size_t size) override
    {
        if constexpr (std::is_same_v<T, hash::Keccak>) {
            d_.finish(out, size);
        } else {
            unsigned char full[64];
            d_.finish(full);
            std::memcpy(out, full, size < digest_ ? size : digest_);
        }
    }
    std::unique_ptr<Hasher> clone() const override { return std::make_unique<SoftHasher>(*this); }

private:
    T d_;
    std::size_t digest_;
};

/// MD5 and SHA-1 side by side (TLS 1.0's digest): 36 bytes.
class Md5Sha1 final : public Hasher
{
public:
    void update(const unsigned char* data, std::size_t size) override
    {
        md5_.update(data, size);
        sha1_.update(data, size);
    }
    void finish(unsigned char* out, std::size_t) override
    {
        md5_.finish(out);
        sha1_.finish(out + 16);
    }
    std::unique_ptr<Hasher> clone() const override { return std::make_unique<Md5Sha1>(*this); }

private:
    hash::Md5 md5_;
    hash::Sha1 sha1_;
};

enum class Soft { None, Md5, Md5Sha1, Sha1, Sha224, Sha512_224, Sha512_256, Sha3, Shake, Blake2b, Blake2s, Ripemd160 };

struct Algo
{
    const char* name;
    BCRYPT_ALG_HANDLE cng;   ///< the digest in CNG, or null: libhash's
    BCRYPT_ALG_HANDLE hmac;  ///< CNG's HMAC of it (for PBKDF2), or null
    Soft soft;
    std::uint8_t digest, block;
    bool xof;
};

const Algo kAlgos[] = {
    {"md5", nullptr, BCRYPT_HMAC_MD5_ALG_HANDLE, Soft::Md5, 16, 64, false},
    {"md5-sha1", nullptr, nullptr, Soft::Md5Sha1, 36, 64, false},
    {"sha1", nullptr, BCRYPT_HMAC_SHA1_ALG_HANDLE, Soft::Sha1, 20, 64, false},
    {"sha224", nullptr, nullptr, Soft::Sha224, 28, 64, false},
    {"sha256", BCRYPT_SHA256_ALG_HANDLE, BCRYPT_HMAC_SHA256_ALG_HANDLE, Soft::None, 32, 64, false},
    {"sha384", BCRYPT_SHA384_ALG_HANDLE, BCRYPT_HMAC_SHA384_ALG_HANDLE, Soft::None, 48, 128, false},
    {"sha512", BCRYPT_SHA512_ALG_HANDLE, BCRYPT_HMAC_SHA512_ALG_HANDLE, Soft::None, 64, 128, false},
    {"sha512-224", nullptr, nullptr, Soft::Sha512_224, 28, 128, false},
    {"sha512-256", nullptr, nullptr, Soft::Sha512_256, 32, 128, false},
    {"sha3-224", nullptr, nullptr, Soft::Sha3, 28, 144, false},
    {"sha3-256", nullptr, nullptr, Soft::Sha3, 32, 136, false},
    {"sha3-384", nullptr, nullptr, Soft::Sha3, 48, 104, false},
    {"sha3-512", nullptr, nullptr, Soft::Sha3, 64, 72, false},
    {"shake128", nullptr, nullptr, Soft::Shake, 16, 168, true},
    {"shake256", nullptr, nullptr, Soft::Shake, 32, 136, true},
    {"blake2b512", nullptr, nullptr, Soft::Blake2b, 64, 128, false},
    {"blake2s256", nullptr, nullptr, Soft::Blake2s, 32, 64, false},
    {"ripemd160", nullptr, nullptr, Soft::Ripemd160, 20, 64, false},
};

/// OpenSSL 3's other names of the digests above (lower case).
const char* const kAliases[][2] = {
    {"ssl3-md5", "md5"},           {"sha-1", "sha1"},           {"ssl3-sha1", "sha1"},           {"sha2-224", "sha224"},
    {"sha-224", "sha224"},         {"sha2-256", "sha256"},      {"sha-256", "sha256"},           {"sha2-384", "sha384"},
    {"sha-384", "sha384"},         {"sha2-512", "sha512"},      {"sha-512", "sha512"},           {"sha2-512/224", "sha512-224"},
    {"sha-512/224", "sha512-224"}, {"sha2-512/256", "sha512-256"}, {"sha-512/256", "sha512-256"}, {"shake-128", "shake128"},
    {"shake-256", "shake256"},     {"blake2b-512", "blake2b512"}, {"blake2s-256", "blake2s256"},  {"ripemd-160", "ripemd160"},
    {"ripemd", "ripemd160"},       {"rmd160", "ripemd160"},
};

/// The digest of a name (any case; OpenSSL's aliases and "RSA-" names too), or null.
const Algo* algoOf(std::string name)
{
    for (char& c : name)
        c = char(std::tolower(static_cast<unsigned char>(c)));
    if (name.rfind("rsa-", 0) == 0)
        name.erase(0, 4);
    for (const auto& a : kAliases)
        if (name == a[0]) {
            name = a[1];
            break;
        }
    for (const Algo& a : kAlgos)
        if (name == a.name)
            return &a;
    return nullptr;
}

std::unique_ptr<Hasher> makeHasher(const Algo& a)
{
    switch (a.soft) {
    case Soft::None: return CngHasher::make(a.cng, a.digest);
    case Soft::Md5: return std::make_unique<SoftHasher<hash::Md5>>(hash::Md5(), 16);
    case Soft::Md5Sha1: return std::make_unique<Md5Sha1>();
    case Soft::Sha1: return std::make_unique<SoftHasher<hash::Sha1>>(hash::Sha1(), 20);
    case Soft::Sha224: return std::make_unique<SoftHasher<hash::Sha256>>(hash::Sha256(28), 28);
    case Soft::Sha512_224: return std::make_unique<SoftHasher<hash::Sha512>>(hash::Sha512(28), 28);
    case Soft::Sha512_256: return std::make_unique<SoftHasher<hash::Sha512>>(hash::Sha512(32), 32);
    case Soft::Sha3: return std::make_unique<SoftHasher<hash::Keccak>>(hash::Keccak::sha3(a.digest), a.digest);
    case Soft::Shake: return std::make_unique<SoftHasher<hash::Keccak>>(hash::Keccak::shake(a.digest * 8u), a.digest);
    case Soft::Blake2b: return std::make_unique<SoftHasher<hash::Blake2b>>(hash::Blake2b(64), 64);
    case Soft::Blake2s: return std::make_unique<SoftHasher<hash::Blake2s>>(hash::Blake2s(32), 32);
    case Soft::Ripemd160: return std::make_unique<SoftHasher<hash::Ripemd160>>(hash::Ripemd160(), 20);
    }
    return nullptr;
}

struct Digest
{
    const Algo* algo = nullptr;
    std::unique_ptr<Hasher> inner;
    /// An HMAC: `inner` holds the inner hash, and this is the key block for the outer one.
    unsigned char outer[144];
    unsigned outerSize = 0;
    ~Digest() { SecureZeroMemory(outer, sizeof outer); }
};

const int kDigestKey = 0, kCipherKey = 0;
const void* digestKey() { return &kDigestKey; }
const void* cipherKey() { return &kCipherKey; }
void freeDigest(void* p) { delete static_cast<Digest*>(p); }

/// An HMAC object of `algo` with `key` (inner hash started), or null.
Digest* newHmac(const Algo& algo, const unsigned char* key, std::size_t size)
{
    const std::size_t block = algo.block;
    unsigned char k[144] = {0}, inner[144];
    if (size > block) {
        auto h = makeHasher(algo);
        if (!h)
            return nullptr;
        h->update(key, size);
        h->finish(k, algo.digest);
    } else if (size) {
        std::memcpy(k, key, size);
    }
    auto* d = new Digest();
    d->algo = &algo;
    for (std::size_t i = 0; i < block; ++i) {
        inner[i] = k[i] ^ 0x36;
        d->outer[i] = k[i] ^ 0x5c;
    }
    d->outerSize = unsigned(block);
    d->inner = makeHasher(algo);
    if (d->inner)
        d->inner->update(inner, block);
    SecureZeroMemory(k, sizeof k);
    SecureZeroMemory(inner, sizeof inner);
    if (!d->inner) {
        delete d;
        return nullptr;
    }
    return d;
}

/// The digest (or HMAC) of `d`, `size` bytes (the digest's own size unless the digest is extendable).
void finishDigest(Digest& d, unsigned char* out, std::size_t size)
{
    d.inner->finish(out, size);
    if (d.outerSize) {
        auto o = makeHasher(*d.algo);
        o->update(d.outer, d.outerSize);
        o->update(out, size);
        o->finish(out, size);
    }
}

bool randomFill(unsigned char* out, std::size_t size)
{
    while (size) {
        const ULONG n = ULONG(size < 0x40000000u ? size : 0x40000000u);
        if (!BCRYPT_SUCCESS(BCryptGenRandom(nullptr, out, n, BCRYPT_USE_SYSTEM_PREFERRED_RNG)))
            return false;
        out += n;
        size -= n;
    }
    return true;
}

/// Random bytes for small requests, from a block the generator filled; each byte is given once and then cleared.
bool randomSmall(unsigned char* out, std::size_t size)
{
    thread_local unsigned char block[4096];
    thread_local std::size_t at = sizeof block;
    if (size > sizeof block - at) {
        if (!randomFill(block, sizeof block))
            return false;
        at = 0;
    }
    std::memcpy(out, block + at, size);
    SecureZeroMemory(block + at, size);
    at += size;
    return true;
}

/// PBKDF2 with HMAC on `algo`: CNG's for the digests it has, else HMAC objects of the digest.
bool pbkdf2(const Algo& algo, const Bytes& password, const unsigned char* salt, std::size_t saltSize, std::uint64_t iterations,
            unsigned char* out, std::size_t length)
{
    if (iterations < 1)
        return false;
    if (algo.hmac &&
        BCRYPT_SUCCESS(BCryptDeriveKeyPBKDF2(algo.hmac, const_cast<PUCHAR>(password.data), ULONG(password.size), const_cast<PUCHAR>(salt),
                                             ULONG(saltSize), iterations, out, ULONG(length), 0)))
        return true;
    std::unique_ptr<Digest> key(newHmac(algo, password.data, password.size));
    if (!key)
        return false;
    const std::size_t hlen = algo.digest;
    std::vector<unsigned char> u(hlen), t(hlen);
    for (std::uint32_t block = 1; length; ++block) {
        const unsigned char counter[4] = {std::uint8_t(block >> 24), std::uint8_t(block >> 16), std::uint8_t(block >> 8), std::uint8_t(block)};
        Digest d;
        d.algo = key->algo;
        d.inner = key->inner->clone();
        std::memcpy(d.outer, key->outer, sizeof d.outer);
        d.outerSize = key->outerSize;
        d.inner->update(salt, saltSize);
        d.inner->update(counter, 4);
        finishDigest(d, u.data(), hlen);
        t = u;
        for (std::uint64_t i = 1; i < iterations; ++i) {
            d.inner = key->inner->clone();
            d.inner->update(u.data(), hlen);
            finishDigest(d, u.data(), hlen);
            for (std::size_t j = 0; j < hlen; ++j)
                t[j] ^= u[j];
        }
        const std::size_t n = length < hlen ? length : hlen;
        std::memcpy(out, t.data(), n);
        out += n;
        length -= n;
    }
    return true;
}

/// Salsa20/8 core on 16 words.
void salsa208(std::uint32_t* b)
{
    std::uint32_t x[16];
    std::memcpy(x, b, sizeof x);
    auto r = [](std::uint32_t a, int n) { return (a << n) | (a >> (32 - n)); };
    for (int i = 0; i < 8; i += 2) {
        x[4] ^= r(x[0] + x[12], 7), x[8] ^= r(x[4] + x[0], 9), x[12] ^= r(x[8] + x[4], 13), x[0] ^= r(x[12] + x[8], 18);
        x[9] ^= r(x[5] + x[1], 7), x[13] ^= r(x[9] + x[5], 9), x[1] ^= r(x[13] + x[9], 13), x[5] ^= r(x[1] + x[13], 18);
        x[14] ^= r(x[10] + x[6], 7), x[2] ^= r(x[14] + x[10], 9), x[6] ^= r(x[2] + x[14], 13), x[10] ^= r(x[6] + x[2], 18);
        x[3] ^= r(x[15] + x[11], 7), x[7] ^= r(x[3] + x[15], 9), x[11] ^= r(x[7] + x[3], 13), x[15] ^= r(x[11] + x[7], 18);
        x[1] ^= r(x[0] + x[3], 7), x[2] ^= r(x[1] + x[0], 9), x[3] ^= r(x[2] + x[1], 13), x[0] ^= r(x[3] + x[2], 18);
        x[6] ^= r(x[5] + x[4], 7), x[7] ^= r(x[6] + x[5], 9), x[4] ^= r(x[7] + x[6], 13), x[5] ^= r(x[4] + x[7], 18);
        x[11] ^= r(x[10] + x[9], 7), x[8] ^= r(x[11] + x[10], 9), x[9] ^= r(x[8] + x[11], 13), x[10] ^= r(x[9] + x[8], 18);
        x[12] ^= r(x[15] + x[14], 7), x[13] ^= r(x[12] + x[15], 9), x[14] ^= r(x[13] + x[12], 13), x[15] ^= r(x[14] + x[13], 18);
    }
    for (int i = 0; i < 16; ++i)
        b[i] += x[i];
}

/// scrypt's BlockMix: `in` (2r blocks of 16 words) to `out`.
void blockMix(const std::uint32_t* in, std::uint32_t* out, std::size_t r)
{
    std::uint32_t x[16];
    std::memcpy(x, in + (2 * r - 1) * 16, sizeof x);
    for (std::size_t i = 0; i < 2 * r; ++i) {
        for (int j = 0; j < 16; ++j)
            x[j] ^= in[i * 16 + j];
        salsa208(x);
        std::memcpy(out + ((i & 1) ? r + i / 2 : i / 2) * 16, x, sizeof x);
    }
}

/// scrypt (RFC 7914) with OpenSSL's limits: N a power of 2, and the memory it needs within `maxmem` (32 MB for 0).
bool scrypt(const Bytes& password, const Bytes& salt, std::uint64_t N, std::uint64_t r, std::uint64_t p, std::uint64_t maxmem,
            unsigned char* out, std::size_t length)
{
    if (r == 0 || p == 0 || N < 2 || (N & (N - 1)))
        return false;
    if (16 * r <= 63 && N >= (std::uint64_t(1) << (16 * r)))
        return false;
    if (p > ((std::uint64_t(1) << 30) - 1) / r)
        return false;
    const std::uint64_t blen = p * 128 * r;
    if (blen > 0x7fffffff || N + 2 > (UINT64_MAX / 128) / r)
        return false;
    const std::uint64_t vlen = 128 * r * (N + 2);
    if (blen > UINT64_MAX - vlen || blen + vlen > (maxmem ? maxmem : 32u << 20))
        return false;
    const Algo& sha256 = *algoOf("sha256");
    std::vector<unsigned char> b(static_cast<std::size_t>(blen));
    if (!pbkdf2(sha256, password, salt.data, salt.size, 1, b.data(), b.size()))
        return false;
    const std::size_t words = std::size_t(32 * r);
    std::vector<std::uint32_t> v(std::size_t(N) * words), xy(2 * words);
    for (std::uint64_t i = 0; i < p; ++i) {
        std::uint32_t* x = xy.data();
        std::uint32_t* y = xy.data() + words;
        std::memcpy(x, b.data() + i * 128 * r, words * 4);  // little-endian words, as the machine's
        for (std::uint64_t k = 0; k < N; ++k) {
            std::memcpy(v.data() + k * words, x, words * 4);
            blockMix(x, y, std::size_t(r));
            std::swap(x, y);
        }
        for (std::uint64_t k = 0; k < N; ++k) {
            const std::uint64_t j = x[(2 * r - 1) * 16] & (N - 1);
            for (std::size_t w = 0; w < words; ++w)
                x[w] ^= v[std::size_t(j) * words + w];
            blockMix(x, y, std::size_t(r));
            std::swap(x, y);
        }
        std::memcpy(b.data() + i * 128 * r, x, words * 4);
    }
    const bool ok = pbkdf2(sha256, password, b.data(), b.size(), 1, out, length);
    SecureZeroMemory(b.data(), b.size());
    SecureZeroMemory(v.data(), v.size() * 4);
    return ok;
}

enum class Mode { Ecb, Cbc, Ctr, Ofb, Cfb, Gcm, Chacha, Wrap };

struct CipherSpec
{
    const char* name;
    Mode mode;
    BCRYPT_ALG_HANDLE algorithm;  ///< the CNG primitive: CTR and CFB on ECB, OFB on CBC (of zeros)
    unsigned key, block, iv;
};

const CipherSpec kCiphers[] = {
    {"aes-128-cbc", Mode::Cbc, BCRYPT_AES_CBC_ALG_HANDLE, 16, 16, 16},
    {"aes-192-cbc", Mode::Cbc, BCRYPT_AES_CBC_ALG_HANDLE, 24, 16, 16},
    {"aes-256-cbc", Mode::Cbc, BCRYPT_AES_CBC_ALG_HANDLE, 32, 16, 16},
    {"aes-128-ctr", Mode::Ctr, BCRYPT_AES_ECB_ALG_HANDLE, 16, 16, 16},
    {"aes-192-ctr", Mode::Ctr, BCRYPT_AES_ECB_ALG_HANDLE, 24, 16, 16},
    {"aes-256-ctr", Mode::Ctr, BCRYPT_AES_ECB_ALG_HANDLE, 32, 16, 16},
    {"aes-128-ecb", Mode::Ecb, BCRYPT_AES_ECB_ALG_HANDLE, 16, 16, 0},
    {"aes-192-ecb", Mode::Ecb, BCRYPT_AES_ECB_ALG_HANDLE, 24, 16, 0},
    {"aes-256-ecb", Mode::Ecb, BCRYPT_AES_ECB_ALG_HANDLE, 32, 16, 0},
    {"aes-128-gcm", Mode::Gcm, BCRYPT_AES_GCM_ALG_HANDLE, 16, 16, 12},
    {"aes-192-gcm", Mode::Gcm, BCRYPT_AES_GCM_ALG_HANDLE, 24, 16, 12},
    {"aes-256-gcm", Mode::Gcm, BCRYPT_AES_GCM_ALG_HANDLE, 32, 16, 12},
    {"aes-128-ofb", Mode::Ofb, BCRYPT_AES_CBC_ALG_HANDLE, 16, 16, 16},
    {"aes-192-ofb", Mode::Ofb, BCRYPT_AES_CBC_ALG_HANDLE, 24, 16, 16},
    {"aes-256-ofb", Mode::Ofb, BCRYPT_AES_CBC_ALG_HANDLE, 32, 16, 16},
    {"aes-128-cfb", Mode::Cfb, BCRYPT_AES_ECB_ALG_HANDLE, 16, 16, 16},
    {"aes-192-cfb", Mode::Cfb, BCRYPT_AES_ECB_ALG_HANDLE, 24, 16, 16},
    {"aes-256-cfb", Mode::Cfb, BCRYPT_AES_ECB_ALG_HANDLE, 32, 16, 16},
    {"chacha20-poly1305", Mode::Chacha, BCRYPT_CHACHA20_POLY1305_ALG_HANDLE, 32, 16, 12},
    {"des-ede3-cbc", Mode::Cbc, BCRYPT_3DES_CBC_ALG_HANDLE, 24, 8, 8},
    {"aes128-wrap", Mode::Wrap, BCRYPT_AES_ECB_ALG_HANDLE, 16, 8, 8},
    {"aes192-wrap", Mode::Wrap, BCRYPT_AES_ECB_ALG_HANDLE, 24, 8, 8},
    {"aes256-wrap", Mode::Wrap, BCRYPT_AES_ECB_ALG_HANDLE, 32, 8, 8},
};

const char* const kCipherAliases[][2] = {
    {"aes128", "aes-128-cbc"},           {"aes192", "aes-192-cbc"},           {"aes256", "aes-256-cbc"},
    {"id-aes128-gcm", "aes-128-gcm"},    {"id-aes192-gcm", "aes-192-gcm"},    {"id-aes256-gcm", "aes-256-gcm"},
    {"aes-128-cfb128", "aes-128-cfb"},   {"aes-192-cfb128", "aes-192-cfb"},   {"aes-256-cfb128", "aes-256-cfb"},
    {"des3", "des-ede3-cbc"},
    {"id-aes128-wrap", "aes128-wrap"},   {"id-aes192-wrap", "aes192-wrap"},   {"id-aes256-wrap", "aes256-wrap"},
};

const CipherSpec* cipherOf(std::string name)
{
    for (char& c : name)
        c = char(std::tolower(static_cast<unsigned char>(c)));
    for (const auto& a : kCipherAliases)
        if (name == a[0]) {
            name = a[1];
            break;
        }
    for (const CipherSpec& s : kCiphers)
        if (name == s.name)
            return &s;
    return nullptr;
}

struct Cipher
{
    const CipherSpec* spec = nullptr;
    bool decrypt = false;
    bool padding = true;
    BCRYPT_KEY_HANDLE key = nullptr;
    unsigned char iv[16] = {};      ///< CBC: the chaining block; CTR: the counter; OFB, CFB: the feedback block
    unsigned char stream[16] = {};  ///< CTR, OFB, CFB: the key stream block, of which `used` bytes are spent
    unsigned used = 16;
    std::vector<unsigned char> pending;  ///< bytes short of a block (and the held-back block of a padded decryption)
    // AEAD
    std::vector<unsigned char> aad;
    unsigned char nonce[12] = {};
    unsigned char mac[16] = {};    ///< CNG's MAC state between chained calls
    unsigned char chain[16] = {};  ///< CNG's counter state between chained calls
    unsigned char tag[16] = {};
    unsigned tagSize = 0;
    bool chained = false;  ///< a chained call was made: the final call ends the chain
    BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO info;
    // GCM in software (gcmSoft) for what CNG's GCM does not take: a nonce that is not 12 bytes, a tag under 12 bytes.
    bool soft = false;
    std::vector<unsigned char> softNonce;
    BCRYPT_KEY_HANDLE ecb = nullptr;  ///< AES-ECB with the same key

    ~Cipher()
    {
        if (key)
            BCryptDestroyKey(key);
        if (ecb)
            BCryptDestroyKey(ecb);
        SecureZeroMemory(iv, sizeof iv);
        SecureZeroMemory(stream, sizeof stream);
        if (!pending.empty())
            SecureZeroMemory(pending.data(), pending.size());
    }
    bool aead() const { return spec->mode == Mode::Gcm || spec->mode == Mode::Chacha; }
};

void freeCipher(void* p) { delete static_cast<Cipher*>(p); }

/// The block cipher on whole blocks, in the direction given (CNG updates `iv` for CBC).
bool crypt(Cipher& c, bool encrypt, const unsigned char* in, std::size_t size, unsigned char* out, bool useIv)
{
    ULONG got = 0;
    const NTSTATUS s = encrypt ? BCryptEncrypt(c.key, const_cast<PUCHAR>(in), ULONG(size), nullptr, useIv ? c.iv : nullptr,
                                               useIv ? c.spec->block : 0, out, ULONG(size), &got, 0)
                               : BCryptDecrypt(c.key, const_cast<PUCHAR>(in), ULONG(size), nullptr, useIv ? c.iv : nullptr,
                                               useIv ? c.spec->block : 0, out, ULONG(size), &got, 0);
    return BCRYPT_SUCCESS(s) && got == size;
}

/// `blocks` blocks of key stream for CTR (the counter blocks encrypted) or OFB (zeros encrypted in CBC: each block is
/// the encryption of the one before).
bool keyStream(Cipher& c, unsigned char* out, std::size_t blocks)
{
    if (c.spec->mode == Mode::Ofb) {
        std::memset(out, 0, blocks * 16);
        return crypt(c, true, out, blocks * 16, out, true);
    }
    for (std::size_t i = 0; i < blocks; ++i) {
        std::memcpy(out + 16 * i, c.iv, 16);
        for (int j = 15; j >= 0 && ++c.iv[j] == 0; --j) {
        }
    }
    return crypt(c, true, out, blocks * 16, out, false);
}

/// CTR, OFB and CFB: any number of bytes.
bool streamUpdate(Cipher& c, const unsigned char* in, std::size_t size, unsigned char* out)
{
    if (c.spec->mode == Mode::Cfb) {
        for (std::size_t i = 0; i < size; ++i) {
            if (c.used == 16) {
                if (!crypt(c, true, c.iv, 16, c.stream, false))
                    return false;
                c.used = 0;
            }
            const unsigned char x = in[i];
            out[i] = x ^ c.stream[c.used];
            c.iv[c.used++] = c.decrypt ? x : out[i];  // the cipher text feeds back
        }
        return true;
    }
    std::size_t i = 0;
    for (; i < size && c.used < 16; ++i)
        out[i] = in[i] ^ c.stream[c.used++];
    if (i == size)
        return true;
    const std::size_t rest = size - i, blocks = (rest + 15) / 16;
    std::vector<unsigned char> ks(blocks * 16);
    if (!keyStream(c, ks.data(), blocks))
        return false;
    for (std::size_t j = 0; j < rest; ++j)
        out[i + j] = in[i + j] ^ ks[j];
    std::memcpy(c.stream, ks.data() + (blocks - 1) * 16, 16);
    c.used = unsigned(rest - (blocks - 1) * 16);
    SecureZeroMemory(ks.data(), ks.size());
    return true;
}

/// The AEAD call: `final` ends the message (and makes or checks the tag).
bool aeadCall(Cipher& c, const unsigned char* in, std::size_t size, unsigned char* out, bool final)
{
    if (!c.chained) {
        BCRYPT_INIT_AUTH_MODE_INFO(c.info);
        c.info.pbNonce = c.nonce;
        c.info.cbNonce = c.spec->iv;
        c.info.pbAuthData = c.aad.empty() ? nullptr : c.aad.data();
        c.info.cbAuthData = ULONG(c.aad.size());
        c.info.pbTag = c.tag;
        c.info.cbTag = 16;
        c.info.pbMacContext = c.mac;
        c.info.cbMacContext = sizeof c.mac;
    }
    if (final) {
        c.info.dwFlags &= ~BCRYPT_AUTH_MODE_CHAIN_CALLS_FLAG;
        if (c.decrypt)
            c.info.cbTag = c.tagSize;
    } else {
        c.info.dwFlags |= BCRYPT_AUTH_MODE_CHAIN_CALLS_FLAG;
    }
    const bool chain = c.chained || !final;
    ULONG got = 0;
    const NTSTATUS s =
        c.decrypt ? BCryptDecrypt(c.key, const_cast<PUCHAR>(in), ULONG(size), &c.info, chain ? c.chain : nullptr, chain ? 16 : 0, out,
                                  ULONG(size), &got, 0)
                  : BCryptEncrypt(c.key, const_cast<PUCHAR>(in), ULONG(size), &c.info, chain ? c.chain : nullptr, chain ? 16 : 0, out,
                                  ULONG(size), &got, 0);
    c.chained = !final;
    // The associated data goes in with the first call only.
    c.info.pbAuthData = nullptr;
    c.info.cbAuthData = 0;
    return BCRYPT_SUCCESS(s) && got == size;
}

/// One block of AES-ECB with the key `k`, in either direction.
bool ecbBlock(BCRYPT_KEY_HANDLE k, bool encrypt, const unsigned char* in, unsigned char* out)
{
    ULONG got = 0;
    const NTSTATUS s = encrypt ? BCryptEncrypt(k, const_cast<PUCHAR>(in), 16, nullptr, nullptr, 0, out, 16, &got, 0)
                               : BCryptDecrypt(k, const_cast<PUCHAR>(in), 16, nullptr, nullptr, 0, out, 16, &got, 0);
    return BCRYPT_SUCCESS(s) && got == 16;
}

/// x = x * h in GCM's field.
void ghashMul(unsigned char* x, const unsigned char* h)
{
    unsigned char z[16] = {0}, v[16];
    std::memcpy(v, h, 16);
    for (int i = 0; i < 128; ++i) {
        if ((x[i / 8] >> (7 - i % 8)) & 1)
            for (int j = 0; j < 16; ++j)
                z[j] ^= v[j];
        const bool low = v[15] & 1;
        for (int j = 15; j > 0; --j)
            v[j] = static_cast<unsigned char>((v[j] >> 1) | (v[j - 1] << 7));
        v[0] >>= 1;
        if (low)
            v[0] ^= 0xe1;
    }
    std::memcpy(x, z, 16);
}
/// GHASH of `data`, padded with zeros to whole blocks, into y.
void ghash(unsigned char* y, const unsigned char* h, const unsigned char* data, std::size_t size)
{
    for (std::size_t i = 0; i < size; i += 16) {
        const std::size_t n = size - i < 16 ? size - i : 16;
        for (std::size_t j = 0; j < n; ++j)
            y[j] ^= data[i + j];
        ghashMul(y, h);
    }
}
void lengthBlock(unsigned char* b, std::uint64_t a, std::uint64_t c)
{
    for (int i = 0; i < 8; ++i) {
        b[i] = static_cast<unsigned char>((a * 8) >> (56 - 8 * i));
        b[8 + i] = static_cast<unsigned char>((c * 8) >> (56 - 8 * i));
    }
}
/// The whole message of GCM in software over AES-ECB (NIST SP 800-38D); the tag (16 bytes) to `tag`.
bool gcmSoft(Cipher& c, const unsigned char* in, std::size_t size, unsigned char* out, unsigned char* tag)
{
    unsigned char h[16] = {0}, j0[16] = {0}, ctr[16], ks[16], len[16];
    if (!ecbBlock(c.ecb, true, h, h))
        return false;
    if (c.softNonce.size() == 12) {
        std::memcpy(j0, c.softNonce.data(), 12);
        j0[15] = 1;
    } else {
        ghash(j0, h, c.softNonce.data(), c.softNonce.size());
        lengthBlock(len, 0, c.softNonce.size());
        ghash(j0, h, len, 16);
    }
    std::memcpy(ctr, j0, 16);
    unsigned char s[16] = {0};
    ghash(s, h, c.aad.data(), c.aad.size());
    if (c.decrypt)
        ghash(s, h, in, size);
    for (std::size_t i = 0; i < size; i += 16) {
        for (int j = 15; j >= 12 && ++ctr[j] == 0; --j) {
        }
        if (!ecbBlock(c.ecb, true, ctr, ks))
            return false;
        for (std::size_t j = 0; j < 16 && i + j < size; ++j)
            out[i + j] = in[i + j] ^ ks[j];
    }
    if (!c.decrypt)
        ghash(s, h, out, size);
    lengthBlock(len, c.aad.size(), size);
    ghash(s, h, len, 16);
    if (!ecbBlock(c.ecb, true, j0, ks))
        return false;
    for (int j = 0; j < 16; ++j)
        tag[j] = ks[j] ^ s[j];
    return true;
}

/// AES key wrap (RFC 3394) of a whole message, with the IV in `c.iv`.
bool keyWrap(Cipher& c, const unsigned char* in, std::size_t size, std::vector<unsigned char>& out)
{
    if (size % 8 || size < (c.decrypt ? 24u : 16u))
        return false;
    const std::size_t n = size / 8 - (c.decrypt ? 1 : 0);
    unsigned char a[8], b[16];
    std::vector<unsigned char> r(n * 8);
    std::memcpy(a, c.decrypt ? in : c.iv, 8);
    std::memcpy(r.data(), c.decrypt ? in + 8 : in, n * 8);
    for (int step = 0; step < 6; ++step) {
        const int j = c.decrypt ? 5 - step : step;
        for (std::size_t k = 0; k < n; ++k) {
            const std::size_t i = c.decrypt ? n - k : k + 1;
            const std::uint64_t t = std::uint64_t(n) * std::uint64_t(j) + i;
            if (c.decrypt)
                for (int x = 0; x < 8; ++x)
                    a[x] ^= static_cast<unsigned char>(t >> (56 - 8 * x));
            std::memcpy(b, a, 8);
            std::memcpy(b + 8, &r[(i - 1) * 8], 8);
            if (!ecbBlock(c.key, !c.decrypt, b, b))
                return false;
            std::memcpy(a, b, 8);
            if (!c.decrypt)
                for (int x = 0; x < 8; ++x)
                    a[x] ^= static_cast<unsigned char>(t >> (56 - 8 * x));
            std::memcpy(&r[(i - 1) * 8], b + 8, 8);
        }
    }
    if (c.decrypt) {
        if (std::memcmp(a, c.iv, 8) != 0)
            return false;
        out = std::move(r);
    } else {
        out.assign(a, a + 8);
        out.insert(out.end(), r.begin(), r.end());
    }
    return true;
}

}  // namespace

void installCryptoNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("crypto", n);

    def(ctx, n, "hash", [&ctx](CallInfo& ci) -> Value {
        const Algo* algo = algoOf(ci.arg(0).toString());
        if (!algo)
            return Value::null();
        auto* d = new Digest();
        d->algo = algo;
        d->inner = makeHasher(*algo);
        if (!d->inner) {
            delete d;
            return Value::null();
        }
        return ctx.native(digestKey(), d, freeDigest);
    }, 1);
    def(ctx, n, "hmac", [&ctx](CallInfo& ci) -> Value {
        const Algo* algo = algoOf(ci.arg(0).toString());
        if (!algo || algo->xof)
            return Value::null();
        const Bytes key(ci.arg(1));
        Digest* d = newHmac(*algo, key.data, key.size);
        return d ? ctx.native(digestKey(), d, freeDigest) : Value::null();
    }, 2);
    def(ctx, n, "hashUpdate", [](CallInfo& ci) -> Value {
        auto* d = static_cast<Digest*>(ci.arg(0).nativeHandle(digestKey()));
        if (!d)
            ci.fail(script::ErrorCode::TypeError, "not a hash");
        const Bytes data(ci.arg(1));
        d->inner->update(data.data, data.size);
        return Value(true);
    }, 2);
    def(ctx, n, "hashDigest", [&ctx](CallInfo& ci) -> Value {
        auto* d = static_cast<Digest*>(ci.arg(0).nativeHandle(digestKey()));
        if (!d)
            ci.fail(script::ErrorCode::TypeError, "not a hash");
        const int form = ci.arg(2).isNumber() ? ci.arg(2).toInt() : 0;
        const std::size_t size = d->algo->xof && ci.arg(1).isNumber() ? std::size_t(ci.arg(1).toInt()) : d->algo->digest;
        std::vector<unsigned char> out(size ? size : 1);
        finishDigest(*d, out.data(), size);
        return digestValue(ctx, out.data(), size, form);
    }, 3);
    def(ctx, n, "hashCopy", [&ctx](CallInfo& ci) -> Value {
        auto* d = static_cast<Digest*>(ci.arg(0).nativeHandle(digestKey()));
        if (!d)
            ci.fail(script::ErrorCode::TypeError, "not a hash");
        auto* c = new Digest();
        c->algo = d->algo;
        c->inner = d->inner->clone();
        std::memcpy(c->outer, d->outer, sizeof c->outer);
        c->outerSize = d->outerSize;
        if (!c->inner) {
            delete c;
            ci.fail(script::ErrorCode::Exception, "the hash cannot be copied");
        }
        return ctx.native(digestKey(), c, freeDigest);
    }, 1);

    def(ctx, n, "random", [](CallInfo& ci) -> Value {
        const Value::Bytes b = ci.arg(0).bytes();
        if (b.size <= 256 ? !randomSmall(b.data, b.size) : !randomFill(b.data, b.size))
            ci.fail(script::ErrorCode::Exception, "the random number generator failed");
        return Value::undefined();
    }, 1);
    def(ctx, n, "randomUUID", [&ctx](CallInfo& ci) -> Value {
        unsigned char b[16];
        if (!randomSmall(b, sizeof b))
            ci.fail(script::ErrorCode::Exception, "the random number generator failed");
        b[6] = (b[6] & 0x0f) | 0x40;
        b[8] = (b[8] & 0x3f) | 0x80;
        return ctx.strFill8(36, [&](std::uint8_t* out) {
            static const char digits[] = "0123456789abcdef";
            for (int i = 0; i < 16; ++i) {
                if (i == 4 || i == 6 || i == 8 || i == 10)
                    *out++ = '-';
                *out++ = std::uint8_t(digits[b[i] >> 4]);
                *out++ = std::uint8_t(digits[b[i] & 15]);
            }
        });
    }, 0);
    def(ctx, n, "pbkdf2", [&ctx](CallInfo& ci) -> Value {
        const Bytes password(ci.arg(0)), salt(ci.arg(1));
        const int iterations = ci.arg(2).toInt();
        const std::size_t length = std::size_t(ci.arg(3).toDouble());
        const Algo* algo = algoOf(ci.arg(4).toString());
        if (!algo || algo->xof || iterations < 1)
            return Value::null();
        std::vector<unsigned char> out(length ? length : 1);
        if (!pbkdf2(*algo, password, salt.data, salt.size, std::uint64_t(iterations), out.data(), length))
            return Value::null();
        return bytesValue(ctx, out.data(), length);
    }, 5);
    def(ctx, n, "scrypt", [&ctx](CallInfo& ci) -> Value {
        const Bytes password(ci.arg(0)), salt(ci.arg(1));
        const std::size_t length = std::size_t(ci.arg(2).toDouble());
        const std::uint64_t N = std::uint64_t(ci.arg(3).toDouble());
        const std::uint64_t r = std::uint64_t(ci.arg(4).toDouble()), p = std::uint64_t(ci.arg(5).toDouble());
        const std::uint64_t maxmem = std::uint64_t(ci.arg(6).toDouble());
        std::vector<unsigned char> out(length ? length : 1);
        if (!scrypt(password, salt, N, r, p, maxmem, out.data(), length))
            return Value::null();
        return bytesValue(ctx, out.data(), length);
    }, 7);

    def(ctx, n, "cipher", [&ctx](CallInfo& ci) -> Value {
        const CipherSpec* spec = cipherOf(ci.arg(0).toString());
        if (!spec)
            return Value::null();
        const Bytes key(ci.arg(1)), iv(ci.arg(2));
        const bool decrypt = ci.arg(3).toBool();
        if (key.size != spec->key)
            ci.fail(script::ErrorCode::RangeError, "Invalid key length");
        const bool aead = spec->mode == Mode::Gcm || spec->mode == Mode::Chacha;
        if (!aead && iv.size != spec->iv)
            ci.fail(script::ErrorCode::TypeError, "Invalid initialization vector");
        if (aead && iv.size != spec->iv && (spec->mode != Mode::Gcm || iv.size == 0))
            return Value::null();  // CNG takes a nonce of 12 bytes only; gcmSoft takes the others of GCM
        auto* c = new Cipher();
        c->spec = spec;
        c->decrypt = decrypt;
        if (!BCRYPT_SUCCESS(BCryptGenerateSymmetricKey(spec->algorithm, &c->key, nullptr, 0, const_cast<PUCHAR>(key.data), ULONG(key.size), 0))) {
            delete c;
            return Value::null();
        }
        if (spec->mode == Mode::Gcm) {
            c->softNonce.assign(iv.data, iv.data + iv.size);
            c->soft = iv.size != 12;
            if (!BCRYPT_SUCCESS(BCryptGenerateSymmetricKey(BCRYPT_AES_ECB_ALG_HANDLE, &c->ecb, nullptr, 0, const_cast<PUCHAR>(key.data), ULONG(key.size), 0))) {
                delete c;
                return Value::null();
            }
        }
        if (aead && iv.size == spec->iv)
            std::memcpy(c->nonce, iv.data, iv.size);
        else if (!aead && iv.size)
            std::memcpy(c->iv, iv.data, iv.size);
        return ctx.native(cipherKey(), c, freeCipher);
    }, 4);
    def(ctx, n, "cipherUpdate", [&ctx](CallInfo& ci) -> Value {
        auto* c = static_cast<Cipher*>(ci.arg(0).nativeHandle(cipherKey()));
        if (!c)
            ci.fail(script::ErrorCode::TypeError, "not a cipher");
        const Bytes data(ci.arg(1));
        const Mode mode = c->spec->mode;
        if (mode == Mode::Ctr || mode == Mode::Ofb || mode == Mode::Cfb) {
            Value u8 = ctx.newUint8Array(data.size);
            if (data.size && !streamUpdate(*c, data.data, data.size, u8.bytes().data))
                ci.fail(script::ErrorCode::Exception, "cipher update failed");
            return u8;
        }
        if (mode == Mode::Wrap) {  // the whole message in one call, as OpenSSL takes it
            std::vector<unsigned char> out;
            if (!keyWrap(*c, data.data, data.size, out))
                ci.fail(script::ErrorCode::Exception, "cipher update failed");
            return bytesValue(ctx, out.data(), out.size());
        }
        // CNG does not chain ChaCha20-Poly1305 calls, and gcmSoft takes the whole message: it goes at the end.
        if (mode == Mode::Chacha || c->soft) {
            c->pending.insert(c->pending.end(), data.data, data.data + data.size);
            return ctx.newUint8Array(0);
        }
        // Whole blocks now; a padded decryption keeps its last whole block for the final call. The bytes go from the
        // caller's view to the result with no copy between: only a block that began in an earlier call is put together.
        const std::size_t block = c->spec->block;
        const std::size_t total = c->pending.size() + data.size;
        std::size_t take = total / block * block;
        if (c->decrypt && c->padding && mode != Mode::Gcm && take == total && take)
            take -= block;
        if (!take) {
            c->pending.insert(c->pending.end(), data.data, data.data + data.size);
            return ctx.newUint8Array(0);
        }
        auto run = [&](const unsigned char* in, std::size_t size, unsigned char* out) {
            return mode == Mode::Gcm ? aeadCall(*c, in, size, out, false) : crypt(*c, !c->decrypt, in, size, out, mode == Mode::Cbc);
        };
        Value u8 = ctx.newUint8Array(take);
        unsigned char* out = u8.bytes().data;
        std::size_t used = 0, done = 0;  // bytes of `data` taken, bytes of the result made
        bool ok = true;
        if (!c->pending.empty()) {
            unsigned char head[32];
            used = block - c->pending.size();  // 0 when a whole block was kept
            std::memcpy(head, c->pending.data(), c->pending.size());
            std::memcpy(head + c->pending.size(), data.data, used);
            ok = run(head, block, out);
            SecureZeroMemory(head, sizeof head);
            done = block;
        }
        if (ok && take > done)
            ok = run(data.data + used, take - done, out + done);
        if (!ok)
            ci.fail(script::ErrorCode::Exception, "cipher update failed");
        used += take - done;
        c->pending.assign(data.data + used, data.data + data.size);
        return u8;
    }, 2);
    def(ctx, n, "cipherFinal", [&ctx](CallInfo& ci) -> Value {
        auto* c = static_cast<Cipher*>(ci.arg(0).nativeHandle(cipherKey()));
        if (!c)
            ci.fail(script::ErrorCode::TypeError, "not a cipher");
        const Mode mode = c->spec->mode;
        if (mode == Mode::Ctr || mode == Mode::Ofb || mode == Mode::Cfb || mode == Mode::Wrap)
            return ctx.newUint8Array(0);
        if (c->aead()) {
            if (c->decrypt && c->tagSize == 0)
                return Value::null();
            if (c->soft) {
                std::vector<unsigned char> out(c->pending.size() + 1);
                unsigned char tag[16];
                if (!gcmSoft(*c, c->pending.data(), c->pending.size(), out.data(), tag))
                    return Value::null();
                if (!c->decrypt)
                    std::memcpy(c->tag, tag, 16);
                else if (std::memcmp(tag, c->tag, c->tagSize) != 0)
                    return Value::null();
                return bytesValue(ctx, out.data(), c->pending.size());
            }
            std::vector<unsigned char> out(c->pending.size() + 1);
            if (!aeadCall(*c, c->pending.data(), c->pending.size(), out.data(), true))
                return Value::null();
            return bytesValue(ctx, out.data(), c->pending.size());
        }
        const unsigned block = c->spec->block;
        unsigned char buf[16];
        if (!c->padding) {
            // No padding: whole blocks only, and they are out already.
            return c->pending.empty() ? ctx.newUint8Array(0) : Value::null();
        }
        if (!c->decrypt) {
            const unsigned have = unsigned(c->pending.size()), pad = block - have;
            std::memcpy(buf, c->pending.data(), have);
            std::memset(buf + have, int(pad), pad);
            if (!crypt(*c, true, buf, block, buf, mode == Mode::Cbc))
                return Value::null();
            return bytesValue(ctx, buf, block);
        }
        if (c->pending.size() != block || !crypt(*c, false, c->pending.data(), block, buf, mode == Mode::Cbc))
            return Value::null();
        const unsigned pad = buf[block - 1];
        if (pad == 0 || pad > block)
            return Value::null();
        for (unsigned i = block - pad; i < block; ++i)
            if (buf[i] != pad)
                return Value::null();
        return bytesValue(ctx, buf, block - pad);
    }, 1);
    def(ctx, n, "cipherSetAAD", [](CallInfo& ci) -> Value {
        auto* c = static_cast<Cipher*>(ci.arg(0).nativeHandle(cipherKey()));
        const Bytes data(ci.arg(1));
        if (!c || !c->aead() || c->chained || !c->pending.empty())
            return Value(false);
        c->aad.insert(c->aad.end(), data.data, data.data + data.size);
        return Value(true);
    }, 2);
    def(ctx, n, "cipherGetTag", [&ctx](CallInfo& ci) -> Value {
        auto* c = static_cast<Cipher*>(ci.arg(0).nativeHandle(cipherKey()));
        const int len = ci.arg(1).isNumber() ? ci.arg(1).toInt() : 16;
        if (!c || !c->aead() || c->decrypt || len < 1 || len > 16)
            return Value::null();
        return bytesValue(ctx, c->tag, std::size_t(len));
    }, 2);
    def(ctx, n, "cipherSetTag", [](CallInfo& ci) -> Value {
        auto* c = static_cast<Cipher*>(ci.arg(0).nativeHandle(cipherKey()));
        const Bytes tag(ci.arg(1));
        // CNG checks tags of 12 to 16 bytes; gcmSoft the shorter ones of GCM, if no data went to CNG yet.
        if (!c || !c->aead() || !c->decrypt || tag.size > 16 || tag.size < (c->spec->mode == Mode::Gcm ? 4u : 12u))
            return Value(false);
        if (tag.size < 12) {
            if (c->chained)
                return Value(false);
            c->soft = true;
        }
        std::memcpy(c->tag, tag.data, tag.size);
        c->tagSize = unsigned(tag.size);
        return Value(true);
    }, 2);
    def(ctx, n, "cipherSetPadding", [](CallInfo& ci) -> Value {
        auto* c = static_cast<Cipher*>(ci.arg(0).nativeHandle(cipherKey()));
        if (c)
            c->padding = ci.arg(1).toBool();
        return Value(c != nullptr);
    }, 2);
    def(ctx, n, "digestNames", [&ctx](CallInfo&) -> Value {
        std::vector<Value> names;
        for (const char* s : {"blake2b512", "blake2s256", "md5", "md5-sha1", "ripemd160", "sha1", "sha224", "sha256", "sha3-224",
                              "sha3-256", "sha3-384", "sha3-512", "sha384", "sha512", "sha512-224", "sha512-256", "shake128",
                              "shake256"})
            names.push_back(ctx.str(s));
        return ctx.array(names);
    }, 0);
    def(ctx, n, "cipherNames", [&ctx](CallInfo&) -> Value {
        std::vector<Value> names;
        for (const char* s : {"aes-128-cbc", "aes-192-cbc", "aes-256-cbc", "aes-128-ctr", "aes-192-ctr", "aes-256-ctr", "aes-128-ecb",
                              "aes-192-ecb", "aes-256-ecb", "aes-128-gcm", "aes-192-gcm", "aes-256-gcm", "aes-128-ofb", "aes-256-ofb",
                              "aes-128-cfb", "aes-256-cfb", "chacha20-poly1305", "des-ede3-cbc"}) {
            // ChaCha20-Poly1305 is in CNG from Windows 10 21H1.
            BCRYPT_KEY_HANDLE k = nullptr;
            static const unsigned char zeros[32] = {};
            const CipherSpec* spec = cipherOf(s);
            if (!BCRYPT_SUCCESS(BCryptGenerateSymmetricKey(spec->algorithm, &k, nullptr, 0, const_cast<PUCHAR>(zeros), spec->key, 0)))
                continue;
            BCryptDestroyKey(k);
            names.push_back(ctx.str(s));
        }
        return ctx.array(names);
    }, 0);
}
