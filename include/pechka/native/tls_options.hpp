// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#pragma once

#include "http/tls_settings.hpp"
#include "pechka/rt/runtime.hpp"

namespace pechka {

/// The settings object of js/internal/tls_options.js: { cert, key, passphrase, ca, extraCa, ciphers, groups, protocols, min, max,
/// verify }, each member optional; `verify`: 0 none, 1 report, 2 require.
inline http::TlsSettings tlsSettingsOf(const script::Value& o)
{
    const auto text = [&o](const char* name) {
        const script::Value v = o.get(name);
        return v.isString() ? v.toString() : std::string();
    };
    const auto number = [&o](const char* name) {
        const script::Value v = o.get(name);
        return v.isNumber() ? v.toInt() : 0;
    };
    http::TlsSettings s;
    s.certificate = text("cert");
    s.privateKey = text("key");
    s.passphrase = text("passphrase");
    s.ca = text("ca");
    s.extraCa = text("extraCa");
    s.ciphers = text("ciphers");
    s.groups = text("groups");
    s.minVersion = number("min");
    s.maxVersion = number("max");
    s.verify = http::TlsSettings::Verify(number("verify"));
    const script::Value protocols = o.get("protocols");
    if (protocols.isArray())
        for (std::uint32_t i = 0; i < protocols.length(); ++i)
            s.protocols.push_back(protocols.get(i).toString());
    return s;
}

}  // namespace pechka
