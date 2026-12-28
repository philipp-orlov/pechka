// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// node:dns's natives, on the runtime's pool (the system's resolver blocks):
//   lookup(host, family, cb) -> cb(err | null, [[address, family], ...]): getaddrinfo, in the order it gives
//   lookupService(address, port, cb) -> cb(err | null, host, service): getnameinfo
//   query(name, type, cb) -> cb(err | null, records): res_query of the system's servers; records by type:
//     A, AAAA, CNAME, NS, PTR: strings; MX: [priority, exchange]; TXT: [strings]; SRV: [priority, weight, port, name];
//     SOA: [nsname, hostmaster, serial, refresh, retry, expire, minttl]; CAA: [critical, tag, value]
// err is node's code ("ENOTFOUND", "ENODATA", ...).
#if defined(_WIN32)
#include "sys/net.hpp"

#include <windns.h>
#else
#include <arpa/inet.h>
#include <arpa/nameser.h>
#include <netdb.h>
#include <netinet/in.h>
#include <resolv.h>
#include <sys/socket.h>
#endif

#include <cstring>
#include <memory>
#include <string>
#include <vector>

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

const char* gaiCode(int rc)
{
    switch (rc) {
        case EAI_NONAME:
#if defined(EAI_NODATA) && EAI_NODATA != EAI_NONAME
        case EAI_NODATA:
#endif
            return "ENOTFOUND";
        case EAI_AGAIN: return "EAI_AGAIN";
        case EAI_FAMILY: return "EBADFAMILY";
        case EAI_MEMORY: return "ENOMEM";
        default: return "ENOTFOUND";
    }
}

struct Record
{
    std::vector<std::string> strings;
    std::vector<double> numbers;
};

#if defined(_WIN32)
// The record types' numbers, as arpa/nameser.h names them (Windows: the same numbers, DNS_TYPE_*).
enum
{
    ns_t_a = DNS_TYPE_A,
    ns_t_ns = DNS_TYPE_NS,
    ns_t_cname = DNS_TYPE_CNAME,
    ns_t_soa = DNS_TYPE_SOA,
    ns_t_ptr = DNS_TYPE_PTR,
    ns_t_mx = DNS_TYPE_MX,
    ns_t_txt = DNS_TYPE_TEXT,
    ns_t_aaaa = DNS_TYPE_AAAA,
    ns_t_srv = DNS_TYPE_SRV,
};

/// The records of `type` that the system's resolver answers for `name` (DnsQuery), as parseAnswer gives them.
void queryRecords(const std::string& name, int type, std::vector<Record>& out, std::string& code)
{
    DNS_RECORDA* list = nullptr;
    const DNS_STATUS status =
        ::DnsQuery_UTF8(name.c_str(), WORD(type), DNS_QUERY_STANDARD, nullptr, reinterpret_cast<PDNS_RECORD*>(&list), nullptr);
    if (status != 0) {
        code = status == DNS_ERROR_RCODE_NAME_ERROR ? "ENOTFOUND"
               : status == DNS_INFO_NO_RECORDS      ? "ENODATA"
               : status == ERROR_TIMEOUT            ? "ETIMEOUT"
                                                    : "ESERVFAIL";
        return;
    }
    for (const DNS_RECORDA* rec = list; rec; rec = rec->pNext) {
        if (rec->wType != type || rec->Flags.S.Section != DnsSectionAnswer)
            continue;
        Record r;
        switch (type) {
            case ns_t_a: {
                char text[INET_ADDRSTRLEN];
                IN_ADDR a;
                a.S_un.S_addr = rec->Data.A.IpAddress;
                if (inet_ntop(AF_INET, &a, text, sizeof text))
                    r.strings.push_back(text);
                break;
            }
            case ns_t_aaaa: {
                char text[INET6_ADDRSTRLEN];
                if (inet_ntop(AF_INET6, &rec->Data.AAAA.Ip6Address, text, sizeof text))
                    r.strings.push_back(text);
                break;
            }
            case ns_t_cname:
            case ns_t_ns:
            case ns_t_ptr: r.strings.push_back(rec->Data.PTR.pNameHost ? rec->Data.PTR.pNameHost : ""); break;
            case ns_t_mx:
                r.numbers.push_back(rec->Data.MX.wPreference);
                r.strings.push_back(rec->Data.MX.pNameExchange ? rec->Data.MX.pNameExchange : "");
                break;
            case ns_t_txt:
                for (DWORD k = 0; k < rec->Data.TXT.dwStringCount; ++k)
                    r.strings.push_back(rec->Data.TXT.pStringArray[k] ? rec->Data.TXT.pStringArray[k] : "");
                break;
            case ns_t_srv:
                r.numbers = {double(rec->Data.SRV.wPriority), double(rec->Data.SRV.wWeight), double(rec->Data.SRV.wPort)};
                r.strings.push_back(rec->Data.SRV.pNameTarget ? rec->Data.SRV.pNameTarget : "");
                break;
            case ns_t_soa:
                r.strings.push_back(rec->Data.SOA.pNamePrimaryServer ? rec->Data.SOA.pNamePrimaryServer : "");
                r.strings.push_back(rec->Data.SOA.pNameAdministrator ? rec->Data.SOA.pNameAdministrator : "");
                r.numbers = {double(rec->Data.SOA.dwSerialNo), double(rec->Data.SOA.dwRefresh), double(rec->Data.SOA.dwRetry),
                             double(rec->Data.SOA.dwExpire), double(rec->Data.SOA.dwDefaultTtl)};
                break;
            case 257: {
                // CAA has no parsed form here: its data as the server sent it.
                const DWORD size = rec->Data.Null.dwByteCount;
                const unsigned char* data = rec->Data.Null.Data;
                if (size >= 2 && 2u + data[1] <= size) {
                    r.numbers.push_back(data[0] & 0x80 ? 128 : 0);
                    r.strings.emplace_back(reinterpret_cast<const char*>(data + 2), data[1]);
                    r.strings.emplace_back(reinterpret_cast<const char*>(data + 2 + data[1]), std::size_t(size - 2 - data[1]));
                }
                break;
            }
            default: break;
        }
        out.push_back(std::move(r));
    }
    ::DnsRecordListFree(reinterpret_cast<PDNS_RECORD>(list), DnsFreeRecordList);
    if (out.empty())
        code = "ENODATA";
}
#endif

int typeOf(const std::string& t)
{
    static const struct
    {
        const char* name;
        int type;
    } kTypes[] = {{"A", ns_t_a}, {"AAAA", ns_t_aaaa}, {"CNAME", ns_t_cname}, {"NS", ns_t_ns}, {"PTR", ns_t_ptr},
                  {"MX", ns_t_mx}, {"TXT", ns_t_txt}, {"SRV", ns_t_srv}, {"SOA", ns_t_soa}, {"CAA", 257}, {"NAPTR", 35}};
    for (const auto& k : kTypes)
        if (t == k.name)
            return k.type;
    return -1;
}

#if !defined(_WIN32)
/// The records of `type` in an answer; false (and `code`) when there are none or the answer is bad.
bool parseAnswer(const unsigned char* msg, int len, int type, std::vector<Record>& out, std::string& code)
{
    ns_msg handle;
    if (ns_initparse(msg, len, &handle) < 0) {
        code = "EBADRESP";
        return false;
    }
    const int count = ns_msg_count(handle, ns_s_an);
    char name[NS_MAXDNAME];
    for (int i = 0; i < count; ++i) {
        ns_rr rr;
        if (ns_parserr(&handle, ns_s_an, i, &rr) < 0)
            continue;
        if (ns_rr_type(rr) != type)
            continue;
        const unsigned char* data = ns_rr_rdata(rr);
        const int size = ns_rr_rdlen(rr);
        Record r;
        auto expand = [&](const unsigned char* at) {
            if (ns_name_uncompress(ns_msg_base(handle), ns_msg_end(handle), at, name, sizeof name) < 0)
                return std::string();
            return std::string(name);
        };
        switch (type) {
            case ns_t_a: {
                char text[INET_ADDRSTRLEN];
                if (size == 4 && inet_ntop(AF_INET, data, text, sizeof text))
                    r.strings.push_back(text);
                break;
            }
            case ns_t_aaaa: {
                char text[INET6_ADDRSTRLEN];
                if (size == 16 && inet_ntop(AF_INET6, data, text, sizeof text))
                    r.strings.push_back(text);
                break;
            }
            case ns_t_cname:
            case ns_t_ns:
            case ns_t_ptr: r.strings.push_back(expand(data)); break;
            case ns_t_mx:
                if (size < 3)
                    continue;
                r.numbers.push_back(ns_get16(data));
                r.strings.push_back(expand(data + 2));
                break;
            case ns_t_txt:
                for (int at = 0; at < size;) {
                    const int n = data[at];
                    if (at + 1 + n > size)
                        break;
                    r.strings.emplace_back(reinterpret_cast<const char*>(data + at + 1), std::size_t(n));
                    at += 1 + n;
                }
                break;
            case ns_t_srv:
                if (size < 7)
                    continue;
                r.numbers = {double(ns_get16(data)), double(ns_get16(data + 2)), double(ns_get16(data + 4))};
                r.strings.push_back(expand(data + 6));
                break;
            case ns_t_soa: {
                const unsigned char* at = data;
                const unsigned char* end = data + size;
                for (int k = 0; k < 2; ++k) {
                    const int used = ns_name_uncompress(ns_msg_base(handle), ns_msg_end(handle), at, name, sizeof name);
                    if (used < 0)
                        break;
                    r.strings.push_back(name);
                    at += used;
                }
                for (int k = 0; k < 5 && at + 4 <= end; ++k, at += 4)
                    r.numbers.push_back(double(ns_get32(at)));
                break;
            }
            case 35: {  // NAPTR: order, preference, then flags, service and regexp as counted strings, then a name
                if (size < 7)
                    continue;
                r.numbers = {double(ns_get16(data)), double(ns_get16(data + 2))};
                int at = 4;
                for (int k = 0; k < 3 && at < size && at + 1 + data[at] <= size; ++k) {
                    r.strings.emplace_back(reinterpret_cast<const char*>(data + at + 1), std::size_t(data[at]));
                    at += 1 + data[at];
                }
                if (r.strings.size() == 3 && at < size)
                    r.strings.push_back(expand(data + at));
                break;
            }
            case 257:
                if (size >= 2 && 2 + data[1] <= size) {
                    r.numbers.push_back(data[0] & 0x80 ? 128 : 0);
                    r.strings.emplace_back(reinterpret_cast<const char*>(data + 2), data[1]);
                    r.strings.emplace_back(reinterpret_cast<const char*>(data + 2 + data[1]), std::size_t(size - 2 - data[1]));
                }
                break;
            default: break;
        }
        out.push_back(std::move(r));
    }
    if (out.empty()) {
        code = "ENODATA";
        return false;
    }
    return true;
}
#endif

}  // namespace

void installDnsNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("dns", n);

    def(ctx, n, "lookup", [&rt](CallInfo& ci) -> Value {
        struct Out
        {
            std::string host;
            int family = 0;
            std::string code;
            std::vector<std::pair<std::string, int>> addresses;
        };
        auto out = std::make_shared<Out>();
        out->host = ci.arg(0).toString();
        out->family = ci.arg(1).toInt();
        const Value cb = rt.kept(ci.arg(2));
        rt.runBlocking(
            [out] {
                addrinfo hints{};
                hints.ai_family = out->family == 4 ? AF_INET : out->family == 6 ? AF_INET6 : AF_UNSPEC;
                hints.ai_socktype = SOCK_STREAM;
                hints.ai_flags = AI_ADDRCONFIG;
                addrinfo* result = nullptr;
                int rc = ::getaddrinfo(out->host.c_str(), nullptr, &hints, &result);
                if (rc == EAI_BADFLAGS || (rc != 0 && hints.ai_flags)) {
                    hints.ai_flags = 0;  // no configured address of that family (a container without IPv6): ask anyway
                    rc = ::getaddrinfo(out->host.c_str(), nullptr, &hints, &result);
                }
                if (rc != 0) {
                    out->code = gaiCode(rc);
                    return;
                }
                for (const addrinfo* a = result; a; a = a->ai_next) {
                    char text[INET6_ADDRSTRLEN] = {};
                    const void* addr = a->ai_family == AF_INET ? static_cast<const void*>(&reinterpret_cast<sockaddr_in*>(a->ai_addr)->sin_addr)
                                                               : static_cast<const void*>(&reinterpret_cast<sockaddr_in6*>(a->ai_addr)->sin6_addr);
                    if (!inet_ntop(a->ai_family, addr, text, sizeof text))
                        continue;
                    const std::pair<std::string, int> entry{text, a->ai_family == AF_INET ? 4 : 6};
                    bool seen = false;
                    for (const auto& e : out->addresses)
                        seen |= e == entry;
                    if (!seen)
                        out->addresses.push_back(entry);
                }
                ::freeaddrinfo(result);
            },
            [&rt, out, cb] {
                script::Context& c = rt.context();
                if (!out->code.empty()) {
                    rt.callback(cb, {c.str(out->code)});
                    return;
                }
                Value list = c.array();
                for (const auto& [address, family] : out->addresses)
                    list.push(c.array({c.str(address), Value(family)}));
                rt.callback(cb, {Value::null(), list});
            });
        return Value::undefined();
    }, 3);

    def(ctx, n, "lookupService", [&rt](CallInfo& ci) -> Value {
        struct Out
        {
            std::string address, host, service, code;
            int port = 0;
        };
        auto out = std::make_shared<Out>();
        out->address = ci.arg(0).toString();
        out->port = ci.arg(1).toInt();
        const Value cb = rt.kept(ci.arg(2));
        rt.runBlocking(
            [out] {
                sockaddr_storage ss{};
                socklen_t len = 0;
                auto* v4 = reinterpret_cast<sockaddr_in*>(&ss);
                auto* v6 = reinterpret_cast<sockaddr_in6*>(&ss);
                if (inet_pton(AF_INET, out->address.c_str(), &v4->sin_addr) == 1) {
                    v4->sin_family = AF_INET;
                    v4->sin_port = htons(std::uint16_t(out->port));
                    len = sizeof(sockaddr_in);
                } else if (inet_pton(AF_INET6, out->address.c_str(), &v6->sin6_addr) == 1) {
                    v6->sin6_family = AF_INET6;
                    v6->sin6_port = htons(std::uint16_t(out->port));
                    len = sizeof(sockaddr_in6);
                } else {
                    out->code = "EINVAL";
                    return;
                }
                char host[NI_MAXHOST], service[NI_MAXSERV];
                const int rc = ::getnameinfo(reinterpret_cast<sockaddr*>(&ss), len, host, sizeof host, service, sizeof service, NI_NAMEREQD);
                if (rc != 0) {
                    out->code = gaiCode(rc);
                    return;
                }
                out->host = host;
                out->service = service;
            },
            [&rt, out, cb] {
                script::Context& c = rt.context();
                if (!out->code.empty())
                    rt.callback(cb, {c.str(out->code)});
                else
                    rt.callback(cb, {Value::null(), c.str(out->host), c.str(out->service)});
            });
        return Value::undefined();
    }, 3);

    def(ctx, n, "query", [&rt](CallInfo& ci) -> Value {
        struct Out
        {
            std::string name, code;
            int type = 0;
            std::vector<Record> records;
        };
        auto out = std::make_shared<Out>();
        out->name = ci.arg(0).toString();
        out->type = typeOf(ci.arg(1).toString());
        const Value cb = rt.kept(ci.arg(2));
        if (out->type < 0)
            ci.fail(script::ErrorCode::TypeError, "unknown record type " + ci.arg(1).toString());
        rt.runBlocking(
            [out] {
#if defined(_WIN32)
                queryRecords(out->name, out->type, out->records, out->code);
#else
                struct __res_state state;
                std::memset(&state, 0, sizeof state);
                if (res_ninit(&state) != 0) {
                    out->code = "ECONNREFUSED";
                    return;
                }
                std::vector<unsigned char> answer(65536);
                const int len = res_nquery(&state, out->name.c_str(), ns_c_in, out->type, answer.data(), int(answer.size()));
                if (len < 0) {
                    switch (state.res_h_errno) {
                        case HOST_NOT_FOUND: out->code = "ENOTFOUND"; break;
                        case NO_DATA: out->code = "ENODATA"; break;
                        case TRY_AGAIN: out->code = "ETIMEOUT"; break;
                        default: out->code = "ESERVFAIL"; break;
                    }
                } else {
                    parseAnswer(answer.data(), len, out->type, out->records, out->code);
                }
                res_nclose(&state);
#endif
            },
            [&rt, out, cb] {
                script::Context& c = rt.context();
                if (!out->code.empty()) {
                    rt.callback(cb, {c.str(out->code)});
                    return;
                }
                Value list = c.array();
                for (const Record& r : out->records) {
                    Value strings = c.array();
                    for (const std::string& s : r.strings)
                        strings.push(c.strFill8(s.size(), [&s](std::uint8_t* to) { std::memcpy(to, s.data(), s.size()); }));  // latin1
                    Value numbers = c.array();
                    for (double d : r.numbers)
                        numbers.push(Value(d));
                    list.push(c.array({strings, numbers}));
                }
                rt.callback(cb, {Value::null(), list});
            });
        return Value::undefined();
    }, 3);

#if defined(_WIN32)
    // The system's DNS servers (Windows has no /etc/resolv.conf): IPv4 addresses as text.
    def(ctx, n, "servers", [&ctx](CallInfo&) -> Value {
        Value list = ctx.array();
        DWORD size = 0;
        if (::DnsQueryConfig(DnsConfigDnsServerList, 0, nullptr, nullptr, nullptr, &size) != ERROR_SUCCESS || size == 0)
            return list;
        std::vector<unsigned char> buffer(size);
        if (::DnsQueryConfig(DnsConfigDnsServerList, 0, nullptr, nullptr, buffer.data(), &size) != ERROR_SUCCESS)
            return list;
        const auto* array = reinterpret_cast<const IP4_ARRAY*>(buffer.data());
        for (DWORD i = 0; i < array->AddrCount; ++i) {
            char text[INET_ADDRSTRLEN] = {};
            if (inet_ntop(AF_INET, &array->AddrArray[i], text, sizeof text))
                list.push(ctx.str(text));
        }
        return list;
    }, 0);
#endif
}

}  // namespace pechka
