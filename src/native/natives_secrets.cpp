// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Bun.secrets: a password of (service, name) in the system's store, read and written on the pool.
//   secrets(op, service, name, value, local, done(error | null, result))
//     op 0: get -> the value | null; 1: set; 2: delete -> whether there was one
//     error: the system's message with its code, as Bun words it
// Linux: the Secret Service through libsecret, loaded at the first use (it may be absent), with the schema Bun uses:
// "com.oven-sh.bun.Secret", the attributes "service" and "account", the label "service/name", the default collection.
// macOS: a generic password of the login keychain (the Security framework, loaded at the first use).
// Windows: a generic credential "service/name" of the Credential Manager.
#include <memory>
#include <string>

#if defined(_WIN32)
#include <windows.h>

#include <wincred.h>

#include "pechka/rt/os.hpp"
#else
#include <dlfcn.h>
#endif

#include "pechka/rt/runtime.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

struct Job
{
    int op = 0;
    std::string service, name, value;
    bool local = false;  // Windows: kept on this computer
    std::string error;
    bool found = false;
    std::string result;

    void run();
    void fail(const std::string& message, long code) { error = message + " (code: " + std::to_string(code) + ")"; }
};

#if defined(_WIN32)

void Job::run()
{
    const std::wstring target = os::widen(service + "/" + name);
    if (op == 0) {
        PCREDENTIALW credential = nullptr;
        if (CredReadW(target.c_str(), CRED_TYPE_GENERIC, 0, &credential)) {
            found = true;
            result.assign(reinterpret_cast<const char*>(credential->CredentialBlob), credential->CredentialBlobSize);
            CredFree(credential);
        } else if (GetLastError() != ERROR_NOT_FOUND) {
            fail("Credential Manager could not read the credential", long(GetLastError()));
        }
    } else if (op == 1) {
        std::wstring user = os::widen(name);
        CREDENTIALW credential = {};
        credential.Type = CRED_TYPE_GENERIC;
        credential.TargetName = const_cast<wchar_t*>(target.c_str());
        credential.UserName = user.data();
        credential.CredentialBlobSize = DWORD(value.size());
        credential.CredentialBlob = reinterpret_cast<LPBYTE>(value.data());
        credential.Persist = local ? CRED_PERSIST_LOCAL_MACHINE : CRED_PERSIST_ENTERPRISE;
        if (!CredWriteW(&credential, 0))
            fail("Credential Manager could not write the credential", long(GetLastError()));
    } else if (CredDeleteW(target.c_str(), CRED_TYPE_GENERIC, 0)) {
        found = true;
    } else if (GetLastError() != ERROR_NOT_FOUND) {
        fail("Credential Manager could not delete the credential", long(GetLastError()));
    }
}

#elif defined(__APPLE__)

// The Security framework's functions for generic passwords, found by name: the framework is not linked.
struct Keychain
{
    using Item = void*;
    int (*find)(void*, std::uint32_t, const char*, std::uint32_t, const char*, std::uint32_t*, void**, Item*) = nullptr;
    int (*add)(void*, std::uint32_t, const char*, std::uint32_t, const char*, std::uint32_t, const void*, Item*) = nullptr;
    int (*modify)(Item, const void*, std::uint32_t, const void*) = nullptr;
    int (*remove)(Item) = nullptr;
    int (*freeContent)(void*, void*) = nullptr;
    void (*release)(const void*) = nullptr;
    bool ok = false;

    Keychain()
    {
        void* lib = ::dlopen("/System/Library/Frameworks/Security.framework/Security", RTLD_LAZY);
        if (!lib)
            return;
        auto get = [lib](auto& fn, const char* symbol) { fn = reinterpret_cast<std::decay_t<decltype(fn)>>(::dlsym(lib, symbol)); };
        get(find, "SecKeychainFindGenericPassword");
        get(add, "SecKeychainAddGenericPassword");
        get(modify, "SecKeychainItemModifyAttributesAndData");
        get(remove, "SecKeychainItemDelete");
        get(freeContent, "SecKeychainItemFreeContent");
        release = reinterpret_cast<void (*)(const void*)>(::dlsym(RTLD_DEFAULT, "CFRelease"));
        ok = find && add && modify && remove && freeContent && release;
    }
};

void Job::run()
{
    static const Keychain k;
    if (!k.ok) {
        error = "Bun.secrets needs the Security framework, which did not load";
        return;
    }
    constexpr int kNotFound = -25300;
    std::uint32_t size = 0;
    void* data = nullptr;
    Keychain::Item item = nullptr;
    const int status = k.find(nullptr, std::uint32_t(service.size()), service.data(), std::uint32_t(name.size()), name.data(),
                              op == 0 ? &size : nullptr, op == 0 ? &data : nullptr, &item);
    if (status != 0 && status != kNotFound) {
        fail("The keychain could not be read", status);
        return;
    }
    found = status == 0;
    if (op == 0 && found) {
        result.assign(static_cast<const char*>(data), size);
        k.freeContent(nullptr, data);
    } else if (op == 1) {
        const int rc = found ? k.modify(item, nullptr, std::uint32_t(value.size()), value.data())
                             : k.add(nullptr, std::uint32_t(service.size()), service.data(), std::uint32_t(name.size()),
                                     name.data(), std::uint32_t(value.size()), value.data(), nullptr);
        if (rc != 0)
            fail("The keychain could not store the password", rc);
    } else if (op == 2 && found) {
        const int rc = k.remove(item);
        if (rc != 0)
            fail("The keychain could not delete the password", rc);
    }
    if (item)
        k.release(item);
}

#else

// libsecret's SecretSchema and GLib's GError, as their headers declare them (the headers may not be installed).
struct SecretSchema
{
    const char* name;
    int flags;
    struct
    {
        const char* name;
        int type;  // 0: a string
    } attributes[32];
    int reserved;
    void* reserved1[7];
};
struct GError
{
    std::uint32_t domain;
    int code;
    char* message;
};

struct LibSecret
{
    char* (*lookup)(const SecretSchema*, void*, GError**, ...) = nullptr;
    int (*store)(const SecretSchema*, const char*, const char*, const char*, void*, GError**, ...) = nullptr;
    int (*clear)(const SecretSchema*, void*, GError**, ...) = nullptr;
    void (*freePassword)(char*) = nullptr;
    void (*freeError)(GError*) = nullptr;
    std::string error;

    LibSecret()
    {
        void* lib = ::dlopen("libsecret-1.so.0", RTLD_LAZY);
        if (!lib) {
            error = std::string("Bun.secrets needs libsecret and a secret service (GNOME Keyring, KWallet): ") + ::dlerror();
            return;
        }
        auto get = [lib](auto& fn, const char* symbol) { fn = reinterpret_cast<std::decay_t<decltype(fn)>>(::dlsym(lib, symbol)); };
        get(lookup, "secret_password_lookup_sync");
        get(store, "secret_password_store_sync");
        get(clear, "secret_password_clear_sync");
        get(freePassword, "secret_password_free");
        get(freeError, "g_error_free");  // GLib's: libsecret brings it
        if (!lookup || !store || !clear || !freePassword || !freeError)
            error = "Bun.secrets: libsecret-1.so.0 does not have the functions it needs";
    }
};

void Job::run()
{
    static const LibSecret lib;
    if (!lib.error.empty()) {
        error = lib.error;
        return;
    }
    static const SecretSchema schema = {"com.oven-sh.bun.Secret", 0, {{"service", 0}, {"account", 0}}, 0, {}};
    GError* failure = nullptr;
    if (op == 0) {
        char* password = lib.lookup(&schema, nullptr, &failure, "service", service.c_str(), "account", name.c_str(), nullptr);
        if (password) {
            found = true;
            result = password;
            lib.freePassword(password);
        }
    } else if (op == 1) {
        lib.store(&schema, "default", (service + "/" + name).c_str(), value.c_str(), nullptr, &failure, "service",
                  service.c_str(), "account", name.c_str(), nullptr);
    } else {
        found = lib.clear(&schema, nullptr, &failure, "service", service.c_str(), "account", name.c_str(), nullptr) != 0;
    }
    if (failure) {
        fail(failure->message, failure->code);
        lib.freeError(failure);
    }
}

#endif

}  // namespace

void installSecretsNatives(Runtime& rt, Value& native)
{
    native.set("secrets", rt.context().function("secrets", [&rt](CallInfo& ci) -> Value {
        auto job = std::make_shared<Job>();
        job->op = ci.arg(0).toInt();
        job->service = ci.arg(1).toString();
        job->name = ci.arg(2).toString();
        if (job->op == 1)
            job->value = ci.arg(3).toString();
        job->local = ci.arg(4).toBool();
        const Value done = ci.arg(5);
        rt.runBlocking([job] { job->run(); }, [&rt, job, done] {
            script::Context& c = rt.context();
            if (!job->error.empty())
                done.call({c.str(job->error)});
            else if (job->op == 0)
                done.call({Value::null(), job->found ? utf8String(c, job->result) : Value::null()});
            else
                done.call({Value::null(), job->op == 2 ? Value(job->found) : Value::undefined()});
            // The password does not stay in freed memory.
            job->value.assign(job->value.size(), '\0');
            job->result.assign(job->result.size(), '\0');
        });
        return Value::undefined();
    }, 6));
}

}  // namespace pechka
