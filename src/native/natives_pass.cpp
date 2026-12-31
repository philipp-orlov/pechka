// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Bun.password on libcore's libpass (Argon2 and bcrypt); the salts from OpenSSL's random source (CNG's on Windows).
//   hash(password, algorithm, memoryCost, timeCost, cost, callback?) -> the encoded hash, or callback(error, hash)
//     algorithm: 0 bcrypt, 1 argon2d, 2 argon2i, 3 argon2id
//   verify(password, encoded, callback?) -> bool, or callback(error, bool)
//   argon2(password, salt, type, memoryKiB, passes, lanes, tagLength, secret, associated, callback?) -> the raw tag
//     (Uint8Array), or callback(error, tag); type: 0 argon2d, 1 argon2i, 2 argon2id (node:crypto's argon2)
// With a callback the work runs on the pool: a hash takes tens of milliseconds by design.
#ifdef _WIN32
#include <windows.h>
#include <bcrypt.h>
#else
#include <openssl/rand.h>
#endif

#include <cstring>
#include <memory>
#include <stdexcept>
#include <string>

#include "pass/pass.hpp"
#include "pechka/rt/runtime.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

/// Random bytes for a salt; false when the system has none.
bool randomSalt(std::string& salt)
{
#ifdef _WIN32
    return BCRYPT_SUCCESS(BCryptGenRandom(nullptr, reinterpret_cast<PUCHAR>(&salt[0]), ULONG(salt.size()), BCRYPT_USE_SYSTEM_PREFERRED_RNG));
#else
    return RAND_bytes(reinterpret_cast<unsigned char*>(&salt[0]), int(salt.size())) == 1;
#endif
}

std::string bytesOf(const Value& v)
{
    if (v.isString())
        return v.toString();
    const Value::Bytes b = v.bytes();
    return std::string(reinterpret_cast<const char*>(b.data), b.size);
}

struct HashJob
{
    std::string password;
    int algorithm = 3;
    std::uint32_t memoryCost = 65536, timeCost = 2;
    unsigned cost = 10;
    std::string result;
    std::string error;

    void run()
    {
        try {
            if (algorithm == 0) {
                std::string salt(16, '\0');
                if (!randomSalt(salt))
                    throw std::runtime_error("no random bytes for the salt");
                result = pass::bcrypt(password, cost, salt);
                return;
            }
            pass::Argon2Params p;
            p.type = algorithm == 1 ? pass::Argon2Type::D : algorithm == 2 ? pass::Argon2Type::I : pass::Argon2Type::Id;
            p.memoryKiB = memoryCost;
            p.passes = timeCost;
            std::string salt(32, '\0');
            if (!randomSalt(salt))
                throw std::runtime_error("no random bytes for the salt");
            result = pass::argon2Encoded(password, salt, p);
        } catch (const std::exception& e) {
            error = e.what();
        }
    }
};

}  // namespace

void installPassNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("pass", n);

    def(ctx, n, "hash", [&rt](CallInfo& ci) -> Value {
        auto job = std::make_shared<HashJob>();
        job->password = bytesOf(ci.arg(0));
        job->algorithm = ci.arg(1).toInt();
        if (ci.arg(2).isNumber())
            job->memoryCost = std::uint32_t(ci.arg(2).toDouble());
        if (ci.arg(3).isNumber())
            job->timeCost = std::uint32_t(ci.arg(3).toDouble());
        if (ci.arg(4).isNumber())
            job->cost = unsigned(ci.arg(4).toInt());
        const Value cb = ci.arg(5);
        if (!cb.isFunction()) {
            job->run();
            if (!job->error.empty())
                ci.fail(script::ErrorCode::Exception, job->error);
            return rt.context().str(job->result);
        }
        rt.runBlocking([job] { job->run(); }, [&rt, job, cb] {
            script::Context& c = rt.context();
            if (!job->error.empty())
                cb.call({c.str(job->error)});
            else
                cb.call({Value::null(), c.str(job->result)});
        });
        return Value::undefined();
    }, 6);

    def(ctx, n, "argon2", [&rt](CallInfo& ci) -> Value {
        struct TagJob
        {
            std::string password, salt, secret, associated, result, error;
            pass::Argon2Params params;
            void run()
            {
                try {
                    result = pass::argon2(password, salt, params, secret, associated);
                } catch (const std::exception& e) {
                    error = e.what();
                }
            }
        };
        auto job = std::make_shared<TagJob>();
        job->password = bytesOf(ci.arg(0));
        job->salt = bytesOf(ci.arg(1));
        const int type = ci.arg(2).toInt();
        job->params.type = type == 0 ? pass::Argon2Type::D : type == 1 ? pass::Argon2Type::I : pass::Argon2Type::Id;
        job->params.memoryKiB = std::uint32_t(ci.arg(3).toDouble());
        job->params.passes = std::uint32_t(ci.arg(4).toDouble());
        job->params.lanes = std::uint32_t(ci.arg(5).toDouble());
        job->params.tagLength = std::uint32_t(ci.arg(6).toDouble());
        if (!ci.arg(7).isNullish())
            job->secret = bytesOf(ci.arg(7));
        if (!ci.arg(8).isNullish())
            job->associated = bytesOf(ci.arg(8));
        const auto tag = [&rt](const std::string& bytes) {
            Value u8 = rt.context().newUint8ArrayUncleared(bytes.size());
            if (!bytes.empty())
                std::memcpy(u8.bytes().data, bytes.data(), bytes.size());
            return u8;
        };
        const Value cb = ci.arg(9);
        if (!cb.isFunction()) {
            job->run();
            if (!job->error.empty())
                ci.fail(script::ErrorCode::Exception, job->error);
            return tag(job->result);
        }
        rt.runBlocking([job] { job->run(); }, [&rt, job, cb, tag] {
            if (!job->error.empty())
                cb.call({rt.context().str(job->error)});
            else
                cb.call({Value::null(), tag(job->result)});
        });
        return Value::undefined();
    }, 10);

    def(ctx, n, "verify", [&rt](CallInfo& ci) -> Value {
        struct VerifyJob
        {
            std::string password, encoded;
            bool ok = false;
            void run()
            {
                if (encoded.rfind("$argon2", 0) == 0)
                    ok = pass::argon2Verify(password, encoded);
                else if (encoded.rfind("$2", 0) == 0)
                    ok = pass::bcryptVerify(password, encoded);
            }
        };
        auto job = std::make_shared<VerifyJob>();
        job->password = bytesOf(ci.arg(0));
        job->encoded = ci.arg(1).toString();
        const Value cb = ci.arg(2);
        if (!cb.isFunction()) {
            job->run();
            return Value(job->ok);
        }
        rt.runBlocking([job] { job->run(); }, [job, cb] { cb.call({Value::null(), Value(job->ok)}); });
        return Value::undefined();
    }, 3);
}

}  // namespace pechka
