// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Crypto natives on OpenSSL 3's EVP interface (match-bun.md T2-02, D9): digests and HMAC as incremental objects,
// random bytes, PBKDF2, scrypt, and symmetric ciphers (with the tag of an AEAD mode). Each object owns an OpenSSL
// context, freed when the JavaScript object is collected.
//
//   hash(name) -> h | null        hashUpdate(h, data)   hashDigest(h) -> Uint8Array   hashCopy(h) -> h
//   hmac(name, key) -> h | null   (then hashUpdate, hashDigest)
//   random(view)                  fills the view
//   timingSafeEqual(a, b)         whether two views hold the same, in a time that does not tell
//   pbkdf2(password, salt, iterations, length, digest, callback?) -> Uint8Array | null
//   scrypt(password, salt, length, N, r, p, maxmem, callback?) -> Uint8Array | null
//   cipher(name, key, iv, decrypt) -> c | null   cipherUpdate(c, data) -> Uint8Array   cipherFinal(c) -> Uint8Array | null
//   cipherSetAAD(c, data)  cipherGetTag(c, length) -> Uint8Array   cipherSetTag(c, tag)   cipherSetPadding(c, on)
//   digestNames() -> [names]   cipherNames() -> [names]
// On Windows the same natives are on CNG and libhash (natives_crypto_cng.inc): no OpenSSL there.
#ifndef _WIN32
#define OPENSSL_SUPPRESS_DEPRECATED  // (`SHA256_CTX` and its like: a state with nothing to allocate)
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/kdf.h>
#include <openssl/rand.h>
#include <openssl/sha.h>
#else
#include <windows.h>
#include <bcrypt.h>

#include <type_traits>
#include <vector>

#include "hash/digests.hpp"
#endif

#include <cstring>
#include <memory>
#include <unordered_map>
#include <string>

#include "hash/md5.hpp"
#include "kdf.hpp"
#include "pechka/rt/runtime.hpp"
#include "text_codec.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

/// The same with a quick way for compiled code (`script::Context::quick`).
template <script::Context::QuickFunction Q, class F>
void defQuick(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    const Value made = ctx.function(name, std::forward<F>(f), arity);
    ctx.quick<Q>(made);
    target.set(name, made);
}

#ifndef _WIN32
struct Digest
{
    std::string name;                ///< as the program gave it, for `md`: the next hash of it needs no look-up
    const EVP_MD* kind = nullptr;    ///< of `name`
    std::unique_ptr<hash::Md5> md5;  ///< MD5 is libhash's, faster than OpenSSL 3.0's; then `md` and `mac` are null
    EVP_MD_CTX* md = nullptr;
    EVP_MAC_CTX* mac = nullptr;
    /// An HMAC made of the digest itself: `md` holds the inner hash, and this is the key block for the outer one.
    unsigned char outer[144];
    unsigned outerSize = 0;
    ~Digest()
    {
        if (outerSize)
            OPENSSL_cleanse(outer, sizeof outer);
        if (md)
            EVP_MD_CTX_free(md);
        if (mac)
            EVP_MAC_CTX_free(mac);
    }
};
struct Cipher
{
    EVP_CIPHER_CTX* ctx = nullptr;
    bool aead = false;
    bool pads = true;
    bool tagged = false;   // to check: the tag was given
    std::size_t held = 0;  // bytes that went in and did not come out yet
    ~Cipher()
    {
        if (ctx)
            EVP_CIPHER_CTX_free(ctx);
    }
    /// How many bytes come out when `size` go in, or -1: not known for this mode.
    std::ptrdiff_t outOf(std::size_t size) const
    {
        switch (EVP_CIPHER_CTX_get_mode(ctx)) {
        case EVP_CIPH_STREAM_CIPHER:
        case EVP_CIPH_CTR_MODE:
        case EVP_CIPH_GCM_MODE:
            return std::ptrdiff_t(size);
        case EVP_CIPH_CBC_MODE:
        case EVP_CIPH_ECB_MODE: {
            if (EVP_CIPHER_get_flags(EVP_CIPHER_CTX_get0_cipher(ctx)) & (EVP_CIPH_FLAG_CTS | EVP_CIPH_FLAG_AEAD_CIPHER))
                return -1;
            // (A last whole block waits when it is to be read as the padding.)
            const std::size_t block = std::size_t(EVP_CIPHER_CTX_get_block_size(ctx)), all = held + size;
            return std::ptrdiff_t((pads && !EVP_CIPHER_CTX_is_encrypting(ctx) && all ? all - 1 : all) / block * block);
        }
        default:
            return -1;
        }
    }
};

const int kDigestKey = 0, kCipherKey = 0;
const void* digestKey() { return &kDigestKey; }
const void* cipherKey() { return &kCipherKey; }

void freeDigest(void* p) { delete static_cast<Digest*>(p); }
void freeCipher(void* p) { delete static_cast<Cipher*>(p); }
#endif

/// The bytes of a string (UTF-8) or a view, kept for the call.
struct Bytes
{
    std::string text;
    const unsigned char* data = nullptr;
    std::size_t size = 0;
    explicit Bytes(const Value& v)
    {
        if (v.isString()) {
            text = wellFormedUtf8(v);
            data = reinterpret_cast<const unsigned char*>(text.data());
            size = text.size();
        } else if (!v.isNullish()) {
            const Value::Bytes b = v.bytes();
            data = b.data;
            size = b.size;
        }
    }
};

/// `prototype`: Buffer's, or none for a plain Uint8Array.
Value bytesValue(script::Context& ctx, const unsigned char* data, std::size_t size, const Value& prototype = Value())
{
    Value u8 = ctx.newUint8ArrayUncleared(size, prototype);
    if (size)
        std::memcpy(u8.bytes().data, data, size);
    return u8;
}

/// Bytes as the caller asked for them: an array (0), hex text (1) or base64 text (2).
Value digestValue(script::Context& ctx, const unsigned char* data, std::size_t size, int form, const Value& prototype = Value())
{
    const std::string_view in(reinterpret_cast<const char*>(data), size);
    if (form == 1)
        return ctx.strFill8(size * 2, [&](std::uint8_t* out) { encodeHexBytes(in, out); });
    if (form == 2)
        return ctx.strFill8((size + 2) / 3 * 4, [&](std::uint8_t* out) { encodeBase64Into(in, false, out); });
    return bytesValue(ctx, data, size, prototype);
}

#ifndef _WIN32
/// Node's names for digests, as OpenSSL takes them.
std::string digestName(std::string name)
{
    for (char& c : name)
        c = char(std::tolower(static_cast<unsigned char>(c)));
    if (name == "rsa-sha256")
        return "sha256";
    if (name == "sha512-256")
        return "sha512-256";
    if (name == "sha512-224")
        return "sha512-224";
    return name;
}

/// The digest of a name, fetched once for each name on this thread: a fetched digest starts with no look-up.
const EVP_MD* digestOf(const std::string& given)
{
    struct Known : std::unordered_map<std::string, EVP_MD*>
    {
        ~Known()
        {
            for (const auto& [name, md] : *this)
                EVP_MD_free(md);
        }
    };
    thread_local Known known;
    const auto it = known.find(given);
    if (it != known.end())
        return it->second;
    // (OpenSSL fetches a digest by its own name, not by an alias as "RSA-SHA256".)
    const EVP_MD* legacy = EVP_get_digestbyname(digestName(given).c_str());
    EVP_MD* md = legacy ? EVP_MD_fetch(nullptr, EVP_MD_get0_name(legacy), nullptr) : nullptr;
    if (known.size() < 64)
        known.emplace(given, md);
    return md;
}

/// `d` begins the hash of its name.
bool start(Digest& d)
{
    if (EVP_MD_get_type(d.kind) == NID_md5) {
        if (d.md5)
            *d.md5 = {};
        else
            d.md5 = std::make_unique<hash::Md5>();
        return true;
    }
    if (!d.md)
        d.md = EVP_MD_CTX_new();
    return d.md && EVP_DigestInit_ex(d.md, d.kind, nullptr) == 1;
}

/// The digests of `hashOnce` and `macOnce`, by the number that crypto.js has for them: the state is a plain structure, so that a
/// short text needs no handle and no context of OpenSSL.
struct Once
{
    enum Kind { Md5 = 1, Sha1, Sha224, Sha256, Sha384, Sha512 };

    explicit Once(int number) : kind(Kind(number))
    {
        switch (kind) {
        case Md5: new (&md5) hash::Md5(); break;
        case Sha1: SHA1_Init(&sha1); break;
        case Sha224: SHA224_Init(&sha256); break;
        case Sha256: SHA256_Init(&sha256); break;
        case Sha384: SHA384_Init(&sha512); break;
        case Sha512: SHA512_Init(&sha512); break;
        }
    }
    void update(const unsigned char* data, std::size_t size)
    {
        switch (kind) {
        case Md5: md5.update(data, size); break;
        case Sha1: SHA1_Update(&sha1, data, size); break;
        case Sha224: case Sha256: SHA256_Update(&sha256, data, size); break;
        case Sha384: case Sha512: SHA512_Update(&sha512, data, size); break;
        }
    }
    /// How many bytes it is.
    std::size_t finish(unsigned char* out)
    {
        switch (kind) {
        case Md5: md5.finish(out); return 16;
        case Sha1: SHA1_Final(out, &sha1); return 20;
        case Sha224: SHA224_Final(out, &sha256); return 28;
        case Sha256: SHA256_Final(out, &sha256); return 32;
        case Sha384: SHA384_Final(out, &sha512); return 48;
        case Sha512: SHA512_Final(out, &sha512); return 64;
        }
        return 0;
    }
    std::size_t block() const { return kind == Sha384 || kind == Sha512 ? 128 : 64; }

    Kind kind;
    union
    {
        hash::Md5 md5;
        SHA_CTX sha1;
        SHA256_CTX sha256;
        SHA512_CTX sha512;
    };
};

/// The cipher of a name, fetched once for each name on this thread.
const EVP_CIPHER* cipherOf(std::string name)
{
    struct Known : std::unordered_map<std::string, EVP_CIPHER*>
    {
        ~Known()
        {
            for (const auto& [name, cipher] : *this)
                EVP_CIPHER_free(cipher);
        }
    };
    thread_local Known known;
    const auto it = known.find(name);
    if (it != known.end())
        return it->second;
    std::string lower = name;
    for (char& c : lower)
        c = char(std::tolower(static_cast<unsigned char>(c)));
    const EVP_CIPHER* legacy = EVP_get_cipherbyname(lower.c_str());
    EVP_CIPHER* cipher = legacy ? EVP_CIPHER_fetch(nullptr, EVP_CIPHER_get0_name(legacy), nullptr) : nullptr;
    if (known.size() < 64)
        known.emplace(std::move(name), cipher);
    return cipher;
}

/// Random bytes for small requests, from a block the generator filled; each byte is given once and then cleared.
bool randomSmall(unsigned char* out, std::size_t size)
{
    thread_local unsigned char block[4096];
    thread_local std::size_t at = sizeof block;
    if (size > sizeof block - at) {
        if (RAND_bytes(block, int(sizeof block)) != 1)
            return false;
        at = 0;
    }
    std::memcpy(out, block + at, size);
    OPENSSL_cleanse(block + at, size);
    at += size;
    return true;
}

}  // namespace

void installCryptoNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("crypto", n);

    // hashOnce(number, data, form, prototype) -> the digest of one text. macOnce(number, key, data, form, prototype): an HMAC.
    def(ctx, n, "hashOnce", [&ctx](CallInfo& ci) -> Value {
        const Bytes data(ci.arg(1));
        unsigned char out[EVP_MAX_MD_SIZE];
        Once h(ci.arg(0).toInt());
        h.update(data.data, data.size);
        return digestValue(ctx, out, h.finish(out), ci.arg(2).toInt(), ci.arg(3));
    }, 4);
    def(ctx, n, "macOnce", [&ctx](CallInfo& ci) -> Value {
        const int kind = ci.arg(0).toInt();
        const Bytes key(ci.arg(1)), data(ci.arg(2));
        unsigned char k[128] = {0}, out[EVP_MAX_MD_SIZE];
        Once inner(kind), outer(kind);
        const std::size_t block = inner.block();
        if (key.size > block) {
            Once h(kind);
            h.update(key.data, key.size);
            h.finish(k);
        } else if (key.size) {
            std::memcpy(k, key.data, key.size);
        }
        for (std::size_t i = 0; i < block; ++i)
            k[i] ^= 0x36;
        inner.update(k, block);
        inner.update(data.data, data.size);
        const std::size_t size = inner.finish(out);
        for (std::size_t i = 0; i < block; ++i)
            k[i] ^= 0x36 ^ 0x5c;
        outer.update(k, block);
        outer.update(out, size);
        outer.finish(out);
        OPENSSL_cleanse(k, sizeof k);
        return digestValue(ctx, out, size, ci.arg(3).toInt(), ci.arg(4));
    }, 5);
    // hash(name, spare) -> a hash: `spare` (one that gave its digest) when it is of the same name and no HMAC.
    def(ctx, n, "hash", [&ctx](CallInfo& ci) -> Value {
        const std::string name = ci.arg(0).toString();
        auto* spare = static_cast<Digest*>(ci.arg(1).nativeHandle(digestKey()));
        if (spare && spare->kind && spare->name == name && start(*spare))
            return ci.arg(1);
        const EVP_MD* md = digestOf(name);
        if (!md)
            return Value::null();
        auto* d = new Digest();
        d->name = name;
        d->kind = md;
        if (!start(*d)) {
            delete d;
            return Value::null();
        }
        return ctx.native(digestKey(), d, freeDigest);
    }, 2);
    // hmac(name, key, spare) -> an HMAC: `spare` (one that gave its digest) when it is of the same name.
    def(ctx, n, "hmac", [&ctx](CallInfo& ci) -> Value {
        const std::string given = ci.arg(0).toString();
        auto* spare = static_cast<Digest*>(ci.arg(2).nativeHandle(digestKey()));
        if (spare && (!spare->kind || spare->name != given))
            spare = nullptr;
        const std::string name = spare ? std::string() : digestName(given);
        const EVP_MD* md = spare ? spare->kind : digestOf(name);
        if (!md)
            return Value::null();
        const Bytes key(ci.arg(1));
        // HMAC by its definition on the digest that was fetched once: H((K ^ opad) || H((K ^ ipad) || text)). OpenSSL's
        // MAC object looks the digest up by name and allocates several times for each key.
        const int block = EVP_MD_get_block_size(md);
        if (block > 1 && block <= int(sizeof Digest::outer) && !(EVP_MD_get_flags(md) & EVP_MD_FLAG_XOF)) {
            unsigned char k[sizeof Digest::outer] = {0}, inner[sizeof Digest::outer];
            if (key.size > std::size_t(block)) {
                unsigned int n = 0;
                if (EVP_Digest(key.data, key.size, k, &n, md, nullptr) != 1)
                    return Value::null();
            } else if (key.size) {
                std::memcpy(k, key.data, key.size);
            }
            auto* d = spare ? spare : new Digest();
            for (int i = 0; i < block; ++i) {
                inner[i] = k[i] ^ 0x36;
                d->outer[i] = k[i] ^ 0x5c;
            }
            d->outerSize = unsigned(block);
            if (!spare) {
                d->name = given;
                d->kind = md;
                d->md = EVP_MD_CTX_new();
            }
            const bool ok = d->md && EVP_DigestInit_ex(d->md, md, nullptr) == 1 && EVP_DigestUpdate(d->md, inner, std::size_t(block)) == 1;
            OPENSSL_cleanse(k, sizeof k);
            OPENSSL_cleanse(inner, sizeof inner);
            if (spare)
                return ok ? ci.arg(2) : Value::null();
            if (!ok) {
                delete d;
                return Value::null();
            }
            return ctx.native(digestKey(), d, freeDigest);
        }
        thread_local const std::unique_ptr<EVP_MAC, void (*)(EVP_MAC*)> fetched(EVP_MAC_fetch(nullptr, "HMAC", nullptr), EVP_MAC_free);
        EVP_MAC* const mac = fetched.get();
        if (!mac)
            return Value::null();
        auto* d = new Digest();
        d->mac = EVP_MAC_CTX_new(mac);
        OSSL_PARAM params[] = {OSSL_PARAM_construct_utf8_string("digest", const_cast<char*>(name.c_str()), 0), OSSL_PARAM_construct_end()};
        static const unsigned char empty = 0;
        if (!d->mac || EVP_MAC_init(d->mac, key.size ? key.data : &empty, key.size, params) != 1) {
            delete d;
            return Value::null();
        }
        return ctx.native(digestKey(), d, freeDigest);
    }, 3);
    def(ctx, n, "hashUpdate", [](CallInfo& ci) -> Value {
        auto* d = static_cast<Digest*>(ci.arg(0).nativeHandle(digestKey()));
        if (!d)
            ci.fail(script::ErrorCode::TypeError, "not a hash");
        const Bytes data(ci.arg(1));
        if (d->md5) {
            d->md5->update(data.data, data.size);
            return Value(true);
        }
        const int ok = d->md ? EVP_DigestUpdate(d->md, data.data, data.size) : EVP_MAC_update(d->mac, data.data, data.size);
        return Value(ok == 1);
    }, 2);
    def(ctx, n, "hashDigest", [&ctx](CallInfo& ci) -> Value {
        auto* d = static_cast<Digest*>(ci.arg(0).nativeHandle(digestKey()));
        if (!d)
            ci.fail(script::ErrorCode::TypeError, "not a hash");
        unsigned char out[EVP_MAX_MD_SIZE];
        const int form = ci.arg(2).isNumber() ? ci.arg(2).toInt() : 0;
        if (d->md5) {
            hash::Md5 last = *d->md5;  // as EVP_DigestFinal_ex on OpenSSL's: the caller refuses a second digest
            last.finish(out);
            return digestValue(ctx, out, hash::Md5::kDigestBytes, form, ci.arg(3));
        }
        if (d->md) {
            unsigned int len = 0;
            const EVP_MD* md = EVP_MD_CTX_get0_md(d->md);
            const int xof = (EVP_MD_get_flags(md) & EVP_MD_FLAG_XOF) != 0;
            if (xof) {
                // (OpenSSL 3.4 and later give SHAKE no length of its own: Node's are 16 and 32 bytes.)
                const int own = EVP_MD_get_size(md) > 0 ? EVP_MD_get_size(md) : EVP_MD_get_block_size(md) == 168 ? 16 : 32;
                const std::size_t want = ci.arg(1).isNumber() ? std::size_t(ci.arg(1).toInt()) : std::size_t(own);
                std::string buf(want, '\0');
                EVP_DigestFinalXOF(d->md, reinterpret_cast<unsigned char*>(&buf[0]), want);
                return digestValue(ctx, reinterpret_cast<const unsigned char*>(buf.data()), want, form, ci.arg(3));
            }
            EVP_DigestFinal_ex(d->md, out, &len);
            if (d->outerSize) {
                // The outer hash of an HMAC, on the same context.
                EVP_DigestInit_ex(d->md, md, nullptr);
                EVP_DigestUpdate(d->md, d->outer, d->outerSize);
                EVP_DigestUpdate(d->md, out, len);
                EVP_DigestFinal_ex(d->md, out, &len);
                // (Nothing of the key stays, for this one may wait for another key.)
                OPENSSL_cleanse(d->outer, sizeof d->outer);
                EVP_DigestInit_ex(d->md, md, nullptr);
            }
            return digestValue(ctx, out, len, form, ci.arg(3));
        }
        std::size_t len = 0;
        EVP_MAC_final(d->mac, out, &len, sizeof out);
        return digestValue(ctx, out, len, form, ci.arg(3));
    }, 3);
    def(ctx, n, "hashCopy", [&ctx](CallInfo& ci) -> Value {
        auto* d = static_cast<Digest*>(ci.arg(0).nativeHandle(digestKey()));
        if (!d || (!d->md && !d->md5))
            ci.fail(script::ErrorCode::TypeError, "not a hash");
        auto* c = new Digest();
        if (d->md5) {
            c->md5 = std::make_unique<hash::Md5>(*d->md5);
            return ctx.native(digestKey(), c, freeDigest);
        }
        c->md = EVP_MD_CTX_new();
        EVP_MD_CTX_copy_ex(c->md, d->md);
        std::memcpy(c->outer, d->outer, sizeof c->outer);
        c->outerSize = d->outerSize;
        return ctx.native(digestKey(), c, freeDigest);
    }, 1);

    def(ctx, n, "timingSafeEqual", [](CallInfo& ci) -> Value {
        const Value::Bytes a = ci.arg(0).bytes(), b = ci.arg(1).bytes();
        if (a.size != b.size)
            return Value(false);
        // Every byte is looked at, whatever the ones before it are.
        std::uint64_t other = 0;
        std::size_t i = 0;
        for (; i + 8 <= a.size; i += 8) {
            std::uint64_t x, y;
            std::memcpy(&x, a.data + i, 8);
            std::memcpy(&y, b.data + i, 8);
            other |= x ^ y;
        }
        for (; i < a.size; ++i)
            other |= std::uint64_t(a.data[i] ^ b.data[i]);
        return Value(other == 0);
    }, 2);
    defQuick<[](const script::Context::QuickCall& call) -> std::uint64_t {
        std::uint8_t* data;
        std::size_t size;
        return call.bytes(0, data, size) && size <= 256 && randomSmall(data, size) ? call.undefined() : 0;
    }>(ctx, n, "random", [](CallInfo& ci) -> Value {
        const Value::Bytes b = ci.arg(0).bytes();
        if (b.size <= 256 ? !randomSmall(b.data, b.size) : RAND_bytes(b.data, int(b.size)) != 1)
            ci.fail(script::ErrorCode::Exception, "the random number generator failed");
        return Value::undefined();
    }, 1);
    // randomUUID() -> a version 4 UUID as text; randomUUID(ms, count): a version 7 one, with 12 bits of a counter
    def(ctx, n, "randomUUID", [&ctx](CallInfo& ci) -> Value {
        unsigned char b[16];
        if (!randomSmall(b, sizeof b))
            ci.fail(script::ErrorCode::Exception, "the random number generator failed");
        b[6] = (b[6] & 0x0f) | 0x40;
        b[8] = (b[8] & 0x3f) | 0x80;
        if (ci.size()) {
            const std::uint64_t ms = std::uint64_t(ci.arg(0).toDouble());
            for (int i = 0; i < 6; ++i)
                b[i] = static_cast<unsigned char>(ms >> (40 - 8 * i));
            const int count = ci.arg(1).toInt();
            b[6] = static_cast<unsigned char>(0x70 | (count >> 8 & 15));
            b[7] = static_cast<unsigned char>(count);
        }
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
    // pbkdf2 and scrypt give null for a digest or numbers that do not go. With a callback a thread of the pool does the
    // work, and the callback gets what would be given (an unknown digest is null at once).
    struct KeyJob
    {
        std::string password, salt, out;
        std::function<bool(KeyJob&)> work;
        ~KeyJob()
        {
            OPENSSL_cleanse(password.data(), password.size());
            OPENSSL_cleanse(out.data(), out.size());
        }
    };
    const auto keyJob = [&rt](CallInfo& ci, int size, const Value& callback, std::function<bool(KeyJob&)> work) -> Value {
        const Bytes password(ci.arg(0)), salt(ci.arg(1));
        auto job = std::make_shared<KeyJob>();
        job->password.assign(reinterpret_cast<const char*>(password.data), password.size);
        job->salt.assign(reinterpret_cast<const char*>(salt.data), salt.size);
        job->out.resize(std::size_t(ci.arg(size).toDouble()));
        job->work = std::move(work);
        const auto result = [&rt](KeyJob& j) {
            return j.work ? bytesValue(rt.context(), reinterpret_cast<const unsigned char*>(j.out.data()), j.out.size()) : Value::null();
        };
        const auto run = [](KeyJob& j) {
            if (!j.work(j))
                j.work = nullptr;
        };
        if (!callback.isFunction()) {
            run(*job);
            return result(*job);
        }
        rt.runBlocking([job, run] { run(*job); }, [job, result, callback] { callback.call({result(*job)}); });
        return Value::undefined();
    };
    def(ctx, n, "pbkdf2", [keyJob](CallInfo& ci) -> Value {
        const std::string name = digestName(ci.arg(4).toString());
        const kdf::Hash* const hash = kdf::find(name);
        const EVP_MD* const md = hash ? nullptr : EVP_get_digestbyname(name.c_str());
        if (!hash && !md)
            return Value::null();
        return keyJob(ci, 3, ci.arg(5), [hash, md, iterations = ci.arg(2).toInt()](KeyJob& j) {
            unsigned char* const out = reinterpret_cast<unsigned char*>(j.out.data());
            if (hash) {
                kdf::pbkdf2(*hash, j.password, j.salt, unsigned(iterations), out, j.out.size());
                return true;
            }
            return PKCS5_PBKDF2_HMAC(j.password.data(), int(j.password.size()), reinterpret_cast<const unsigned char*>(j.salt.data()),
                                     int(j.salt.size()), iterations, md, int(j.out.size()), out) == 1;
        });
    }, 6);
    def(ctx, n, "scrypt", [keyJob](CallInfo& ci) -> Value {
        const auto number = [&ci](int i) { return std::uint64_t(ci.arg(i).toDouble()); };
        const std::uint64_t N = number(3), r = number(4), p = number(5);
        if (!kdf::scryptFits(N, r, p, number(6)))
            return Value::null();
        return keyJob(ci, 2, ci.arg(7), [N, r, p](KeyJob& j) {
            return kdf::scrypt(j.password, j.salt, N, r, p, reinterpret_cast<unsigned char*>(j.out.data()), j.out.size());
        });
    }, 8);

    // cipher(name, key, iv, decrypt, spare) -> a cipher: `spare`, one that is done, begins again.
    def(ctx, n, "cipher", [&ctx](CallInfo& ci) -> Value {
        const EVP_CIPHER* cipher = cipherOf(ci.arg(0).toString());
        if (!cipher)
            return Value::null();
        const Bytes key(ci.arg(1)), iv(ci.arg(2));
        const bool decrypt = ci.arg(3).toBool();
        if (int(key.size) != EVP_CIPHER_get_key_length(cipher))
            ci.fail(script::ErrorCode::RangeError, "Invalid key length");
        auto* const spare = static_cast<Cipher*>(ci.arg(4).nativeHandle(cipherKey()));
        // (Of those with a tag only GCM.)
        if (spare && EVP_CIPHER_CTX_get0_cipher(spare->ctx) == cipher && int(iv.size) == EVP_CIPHER_CTX_get_iv_length(spare->ctx)
            && (!spare->aead || (EVP_CIPHER_get_mode(cipher) == EVP_CIPH_GCM_MODE && !decrypt == (EVP_CIPHER_CTX_is_encrypting(spare->ctx) != 0)))) {
            EVP_CIPHER_CTX_set_padding(spare->ctx, 1);
            spare->pads = true, spare->tagged = false, spare->held = 0;
            if (EVP_CipherInit_ex(spare->ctx, nullptr, nullptr, key.data, iv.size ? iv.data : nullptr, decrypt ? 0 : 1) == 1)
                return ci.arg(4);
        }
        auto* c = new Cipher();
        c->ctx = EVP_CIPHER_CTX_new();
        c->aead = (EVP_CIPHER_get_flags(cipher) & EVP_CIPH_FLAG_AEAD_CIPHER) != 0;
        if (EVP_CipherInit_ex(c->ctx, cipher, nullptr, nullptr, nullptr, decrypt ? 0 : 1) != 1) {
            delete c;
            return Value::null();
        }
        if (c->aead && iv.size && int(iv.size) != EVP_CIPHER_get_iv_length(cipher))
            EVP_CIPHER_CTX_ctrl(c->ctx, EVP_CTRL_AEAD_SET_IVLEN, int(iv.size), nullptr);
        else if (!c->aead && int(iv.size) != EVP_CIPHER_get_iv_length(cipher)) {
            delete c;
            ci.fail(script::ErrorCode::TypeError, "Invalid initialization vector");
        }
        if (EVP_CipherInit_ex(c->ctx, nullptr, nullptr, key.data, iv.size ? iv.data : nullptr, decrypt ? 0 : 1) != 1) {
            delete c;
            return Value::null();
        }
        return ctx.native(cipherKey(), c, freeCipher);
    }, 5);
    def(ctx, n, "cipherUpdate", [&ctx](CallInfo& ci) -> Value {
        auto* c = static_cast<Cipher*>(ci.arg(0).nativeHandle(cipherKey()));
        if (!c)
            ci.fail(script::ErrorCode::TypeError, "not a cipher");
        const Bytes data(ci.arg(1));
        const int form = ci.arg(2).isNumber() ? ci.arg(2).toInt() : 0;
        const auto update = [&](unsigned char* out) {
            int len = 0;
            if (EVP_CipherUpdate(c->ctx, out, &len, data.data, int(data.size)) != 1)
                ci.fail(script::ErrorCode::Exception, "cipher update failed");
            c->held += data.size - std::size_t(len);
            return std::size_t(len);
        };
        unsigned char few[1024];
        if (data.size + EVP_MAX_BLOCK_LENGTH <= sizeof few)
            return digestValue(ctx, few, update(few), form, ci.arg(3));
        if (const std::ptrdiff_t made = c->outOf(data.size); made > 0 && form == 0) {
            Value out = ctx.newUint8ArrayUncleared(std::size_t(made), ci.arg(3));
            update(out.bytes().data);
            return out;
        }
        const std::unique_ptr<unsigned char[]> out(new unsigned char[data.size + EVP_MAX_BLOCK_LENGTH]);
        const std::size_t made = update(out.get());
        return digestValue(ctx, out.get(), made, form, ci.arg(3));
    }, 4);
    def(ctx, n, "cipherFinal", [&ctx](CallInfo& ci) -> Value {
        auto* c = static_cast<Cipher*>(ci.arg(0).nativeHandle(cipherKey()));
        if (!c)
            ci.fail(script::ErrorCode::TypeError, "not a cipher");
        unsigned char out[EVP_MAX_BLOCK_LENGTH];
        int len = 0;
        // (The context of a cipher that begins again may still have the tag of the one before.)
        if ((c->aead && !c->tagged && !EVP_CIPHER_CTX_is_encrypting(c->ctx)) || EVP_CipherFinal_ex(c->ctx, out, &len) != 1)
            return Value::null();
        return digestValue(ctx, out, std::size_t(len), ci.arg(1).isNumber() ? ci.arg(1).toInt() : 0, ci.arg(2));
    }, 3);
    def(ctx, n, "cipherSetAAD", [](CallInfo& ci) -> Value {
        auto* c = static_cast<Cipher*>(ci.arg(0).nativeHandle(cipherKey()));
        const Bytes data(ci.arg(1));
        int len = 0;
        return Value(c && EVP_CipherUpdate(c->ctx, nullptr, &len, data.data, int(data.size)) == 1);
    }, 2);
    def(ctx, n, "cipherGetTag", [&ctx](CallInfo& ci) -> Value {
        auto* c = static_cast<Cipher*>(ci.arg(0).nativeHandle(cipherKey()));
        unsigned char tag[16];
        const int len = ci.arg(1).isNumber() ? ci.arg(1).toInt() : 16;
        if (!c || len > 16 || EVP_CIPHER_CTX_ctrl(c->ctx, EVP_CTRL_AEAD_GET_TAG, len, tag) != 1)
            return Value::null();
        return bytesValue(ctx, tag, std::size_t(len));
    }, 2);
    def(ctx, n, "cipherSetTag", [](CallInfo& ci) -> Value {
        auto* c = static_cast<Cipher*>(ci.arg(0).nativeHandle(cipherKey()));
        const Bytes tag(ci.arg(1));
        return Value(c && (c->tagged = EVP_CIPHER_CTX_ctrl(c->ctx, EVP_CTRL_AEAD_SET_TAG, int(tag.size), const_cast<unsigned char*>(tag.data)) == 1));
    }, 2);
    def(ctx, n, "cipherSetPadding", [](CallInfo& ci) -> Value {
        auto* c = static_cast<Cipher*>(ci.arg(0).nativeHandle(cipherKey()));
        return Value(c && EVP_CIPHER_CTX_set_padding(c->ctx, (c->pads = ci.arg(1).toBool()) ? 1 : 0) == 1);
    }, 2);
    def(ctx, n, "digestNames", [&ctx](CallInfo&) -> Value {
        // As Node: every name OpenSSL knows, with the aliases, of a digest that it can fetch.
        std::vector<std::string> found;
        EVP_MD_do_all_sorted([](const EVP_MD*, const char* from, const char*, void* to) {
            static_cast<std::vector<std::string>*>(to)->emplace_back(from);
        }, &found);
        std::vector<Value> names;
        for (const std::string& name : found)
            if (digestOf(name))
                names.push_back(ctx.str(name));
        return ctx.array(names);
    }, 0);
    def(ctx, n, "cipherNames", [&ctx](CallInfo&) -> Value {
        std::vector<Value> names;
        for (const char* s : {"aes-128-cbc", "aes-192-cbc", "aes-256-cbc", "aes-128-ctr", "aes-192-ctr", "aes-256-ctr", "aes-128-ecb",
                              "aes-192-ecb", "aes-256-ecb", "aes-128-gcm", "aes-192-gcm", "aes-256-gcm", "aes-128-ofb", "aes-256-ofb",
                              "aes-128-cfb", "aes-256-cfb", "chacha20", "chacha20-poly1305", "des-ede3-cbc"})
            if (EVP_get_cipherbyname(s))
                names.push_back(ctx.str(s));
        return ctx.array(names);
    }, 0);
}
#else
#include "natives_crypto_cng.inc"
#endif

}  // namespace pechka
