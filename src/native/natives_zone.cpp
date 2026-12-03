// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Time zones on Windows, which has no zone files: the transitions of a zone from the system's ICU (Windows 10 1903 and
// later), for Bun.cron (js/bun/cron_csrf.js).
//   zone(name) -> [offset before the first transition, [transition, ...], [offset after it, ...]], all in seconds, or
//     undefined for a name that is no zone. The name is in any letter case; with no name, the system's zone.
#include <windows.h>
#include <icu.h>

#include <cmath>
#include <string>

#include "pechka/rt/runtime.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

/// The functions of icu.dll, loaded at the first use.
struct Icu
{
    decltype(&::ucal_open) open = nullptr;
    decltype(&::ucal_close) close = nullptr;
    decltype(&::ucal_setMillis) setMillis = nullptr;
    decltype(&::ucal_get) get = nullptr;
    decltype(&::ucal_getTimeZoneTransitionDate) transition = nullptr;
    decltype(&::ucal_openTimeZones) zones = nullptr;
    decltype(&::ucal_getDefaultTimeZone) defaultZone = nullptr;
    decltype(&::uenum_unext) next = nullptr;
    decltype(&::uenum_close) closeZones = nullptr;
    bool loaded = false;

    Icu()
    {
        const HMODULE dll = ::LoadLibraryExW(L"icu.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
        if (!dll)
            return;
        const auto load = [dll](auto& function, const char* name) {
            function = reinterpret_cast<std::decay_t<decltype(function)>>(reinterpret_cast<void*>(::GetProcAddress(dll, name)));
            return function != nullptr;
        };
        loaded = load(open, "ucal_open") && load(close, "ucal_close") && load(setMillis, "ucal_setMillis") && load(get, "ucal_get") &&
                 load(transition, "ucal_getTimeZoneTransitionDate") && load(zones, "ucal_openTimeZones") &&
                 load(defaultZone, "ucal_getDefaultTimeZone") && load(next, "uenum_unext") && load(closeZones, "uenum_close");
    }
};

const Icu& icu()
{
    static const Icu functions;
    return functions;
}

/// The ID that ICU lists for `name` in any letter case; empty when it lists none.
std::u16string zoneId(std::u16string_view name)
{
    const auto lower = [](char16_t c) { return c >= u'A' && c <= u'Z' ? char16_t(c + 32) : c; };
    UErrorCode status = U_ZERO_ERROR;
    UEnumeration* const all = icu().zones(&status);
    std::u16string found;
    std::int32_t length = 0;
    while (all && found.empty()) {
        const UChar* const id = icu().next(all, &length, &status);
        if (!id || U_FAILURE(status))
            break;
        const std::u16string_view candidate(reinterpret_cast<const char16_t*>(id), std::size_t(length));
        // (Two of ICU's IDs are no zones of the tz database that Bun takes.)
        if (candidate.size() != name.size() || candidate == u"Factory" || candidate == u"Etc/Unknown")
            continue;
        std::size_t i = 0;
        while (i < name.size() && lower(name[i]) == lower(candidate[i]))
            ++i;
        if (i == name.size())
            found = candidate;
    }
    if (all)
        icu().closeZones(all);
    return found;
}

}  // namespace

void installZoneNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    native.set("zone", ctx.function("zone", [&ctx](CallInfo& ci) -> Value {
        if (!icu().loaded)
            return Value::undefined();
        std::u16string id;
        if (ci.arg(0).isString()) {
            id = zoneId(ci.arg(0).units());
        } else {
            UChar current[128];
            UErrorCode status = U_ZERO_ERROR;
            const std::int32_t length = icu().defaultZone(current, 128, &status);
            if (U_SUCCESS(status))
                id.assign(reinterpret_cast<const char16_t*>(current), std::size_t(length));
        }
        if (id.empty())
            return Value::undefined();
        UErrorCode status = U_ZERO_ERROR;
        UCalendar* const calendar = icu().open(reinterpret_cast<const UChar*>(id.data()), std::int32_t(id.size()), "", UCAL_GREGORIAN, &status);
        if (U_FAILURE(status))
            return Value::undefined();
        const auto offsetAt = [calendar, &status](UDate at) {
            icu().setMillis(calendar, at, &status);
            return (icu().get(calendar, UCAL_ZONE_OFFSET, &status) + icu().get(calendar, UCAL_DST_OFFSET, &status)) / 1000;
        };
        // No zone changed before 1800. After 2200 the last offset holds.
        constexpr UDate kFirst = -5364662400000.0, kLast = 7258118400000.0;
        Value times = ctx.array(), offsets = ctx.array();
        std::int32_t offset = offsetAt(kFirst);
        const std::int32_t first = offset;
        UDate at = kFirst;
        for (;;) {
            icu().setMillis(calendar, at, &status);
            UDate change = 0;
            if (!icu().transition(calendar, UCAL_TZ_TRANSITION_NEXT, &change, &status) || U_FAILURE(status) || change > kLast)
                break;
            at = change;
            const std::int32_t after = offsetAt(change);
            if (after != offset) {
                offset = after;
                times.push(Value(std::floor(change / 1000)));
                offsets.push(Value(after));
            }
        }
        icu().close(calendar);
        Value out = ctx.array();
        out.push(Value(first));
        out.push(times);
        out.push(offsets);
        return out;
    }));
}

}  // namespace pechka
