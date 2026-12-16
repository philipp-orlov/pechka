// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Time zones on Windows, which has no zone files: the transitions of a zone from the system's ICU (Windows 10 1903 and
// later), for Bun.cron (js/bun/cron_csrf.js), and for the dates of a program whose TZ names a zone (applyTimeZone).
//   zone(name) -> [offset before the first transition, [transition, ...], [offset after it, ...]], all in seconds, or
//     undefined for a name that is no zone. The name is in any letter case; with no name, the system's zone.
#include <windows.h>
#include <icu.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "pechka/rt/runtime.hpp"
#include "script/zone.hpp"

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
        // The engine's Intl loads icu.dll first and sets ICU's default locale. Any other first use of icu.dll takes
        // about 7 ms more.
        (void)script::icuLoaded();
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

/// A zone's offsets, in seconds: `first` before the first transition, `offsets[i]` from `times[i]` on.
struct ZoneTable
{
    std::int32_t first = 0;
    std::vector<double> times;
    std::vector<std::int32_t> offsets;
};

/// The table of the zone with ICU's ID `id`; false when ICU cannot open it.
bool zoneTable(const std::u16string& id, ZoneTable& out)
{
    UErrorCode status = U_ZERO_ERROR;
    UCalendar* const calendar = icu().open(reinterpret_cast<const UChar*>(id.data()), std::int32_t(id.size()), "", UCAL_GREGORIAN, &status);
    if (U_FAILURE(status))
        return false;
    const auto offsetAt = [calendar, &status](UDate at) {
        icu().setMillis(calendar, at, &status);
        return (icu().get(calendar, UCAL_ZONE_OFFSET, &status) + icu().get(calendar, UCAL_DST_OFFSET, &status)) / 1000;
    };
    // No zone changed before 1800. After 2200 the last offset holds.
    constexpr UDate kFirst = -5364662400000.0, kLast = 7258118400000.0;
    std::int32_t offset = offsetAt(kFirst);
    out.first = offset;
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
            out.times.push_back(std::floor(change / 1000));
            out.offsets.push_back(after);
        }
    }
    icu().close(calendar);
    return true;
}

/// For libscript's dates: the offset in milliseconds at `utc`, from a ZoneTable.
double tableOffset(double utc, const void* data)
{
    const auto& table = *static_cast<const ZoneTable*>(data);
    const double seconds = std::floor(utc / 1000);
    const auto after = std::upper_bound(table.times.begin(), table.times.end(), seconds);
    return 1000.0 * (after == table.times.begin() ? table.first : table.offsets[std::size_t(after - table.times.begin()) - 1]);
}

}  // namespace

void applyTimeZone(const char* tz)
{
    // TZ=:Zone is the same as TZ=Zone. A name that ICU has no zone for (EST5EDT, say) stays with the C runtime.
    std::string name = tz ? tz : "";
    if (!name.empty() && name[0] == ':')
        name.erase(0, 1);
    ::_tzset();
    // Date's text keeps the zone's long name (runtime.cpp).
    script::LocalZone zone;
    zone.name = script::icuZoneName;
    if (name.empty() || !icu().loaded) {
        script::setLocalZone(zone);
        return;
    }
    const std::u16string id = zoneId(std::u16string(name.begin(), name.end()));
    // (Each table stays for the rest of the process: a date on another thread may still read the one before.)
    auto table = std::make_unique<ZoneTable>();
    if (id.empty() || !zoneTable(id, *table)) {
        script::setLocalZone(zone);
        return;
    }
    zone.offset = tableOffset;
    zone.data = table.release();
    script::setLocalZone(zone);
}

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
        ZoneTable table;
        if (id.empty() || !zoneTable(id, table))
            return Value::undefined();
        Value times = ctx.array(), offsets = ctx.array();
        for (std::size_t i = 0; i < table.times.size(); ++i) {
            times.push(Value(table.times[i]));
            offsets.push(Value(table.offsets[i]));
        }
        Value out = ctx.array();
        out.push(Value(table.first));
        out.push(times);
        out.push(offsets);
        return out;
    }));
}

}  // namespace pechka
