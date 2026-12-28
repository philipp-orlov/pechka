// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "url.hpp"

#include <algorithm>
#include <array>
#include <cstring>
#include <memory>
#include <string>

namespace pechka::url {

namespace {

using Text = std::u16string_view;

/// What a character of ASCII is, as bits. The first six: a part of that name has it as %XX.
enum : std::uint16_t {
    kC0 = 1,
    kFragment = 2,
    kQuery = 4,
    kSpecialQuery = 8,
    kPath = 16,
    kUserinfo = 32,
    kNoHost = 64,     ///< in no host of a scheme that is not special
    kNoDomain = 128,  ///< in no domain
    kAlpha = 256,
    kDigit = 512,
    kHex = 1024,
    kUpper = 2048,
    kBackslash = 4096,
};
constexpr std::array<std::uint16_t, 128> kClass = [] {
    std::array<std::uint16_t, 128> t{};
    const auto mark = [&](std::string_view chars, unsigned bits) {
        for (const char c : chars)
            t[std::size_t(c)] = std::uint16_t(t[std::size_t(c)] | bits);
    };
    for (std::size_t c = 0; c < 128; ++c) {
        if (c < 0x20 || c == 0x7F)
            t[c] = kC0 | kFragment | kQuery | kSpecialQuery | kPath | kUserinfo | kNoDomain;
        if ((c | 32) >= 'a' && (c | 32) <= 'z')
            t[c] = std::uint16_t(kAlpha | ((c | 32) <= 'f' ? kHex : 0) | (c < 'a' ? kUpper : 0));
        if (c >= '0' && c <= '9')
            t[c] = kDigit | kHex;
    }
    mark(" \"<>`", kFragment);
    mark(" \"#<>", kQuery | kSpecialQuery | kPath | kUserinfo);
    mark("'", kSpecialQuery);
    mark("?^`{}", kPath | kUserinfo);
    mark("/:;=@[\\]|", kUserinfo);
    mark(std::string_view("\0\t\n\r #/:<>?@[\\]^|", 17), kNoHost | kNoDomain);
    mark("%", kNoDomain);
    mark("\\", kBackslash);
    return t;
}();
constexpr bool is(char32_t c, unsigned bits) noexcept { return c < 128 && (kClass[c] & bits); }
constexpr int hexOf(char32_t c) noexcept { return c <= '9' ? int(c) - '0' : int(c | 32) - 'a' + 10; }

/// ASCII text that grows, and keeps its room.
class Chars
{
public:
    std::size_t size = 0;

    char* room(std::size_t more)
    {
        if (size + more > most_) {
            most_ = (size + more) * 2;
            std::unique_ptr<char[]> wider(new char[most_]);
            std::copy(data_, data_ + size, wider.get());
            far_ = std::move(wider);
            data_ = far_.get();
        }
        return data_ + size;
    }
    void add(char c)
    {
        *room(1) = c;
        ++size;
    }
    void add(std::string_view s)
    {
        std::copy(s.begin(), s.end(), room(s.size()));
        size += s.size();
    }
    void clear() noexcept
    {
        size = 0;
        if (most_ > 65536) {
            far_.reset();
            data_ = near_;
            most_ = sizeof near_;
        }
    }
    void operator=(std::string_view s)
    {
        size = 0;
        add(s);
    }
    std::string_view view() const noexcept { return {data_, size}; }
    bool empty() const noexcept { return size == 0; }
    char& operator[](std::size_t i) noexcept { return data_[i]; }

private:
    char near_[128];
    std::unique_ptr<char[]> far_;
    char* data_ = near_;
    std::size_t most_ = sizeof near_;
};

/// Adds `text`, each character that has a bit of `encoded` and each past ASCII as the %XX of its UTF-8.
void addEncoded(Chars& out, Text text, unsigned encoded)
{
    // (What a character can become at most is made room for once: nine for a unit.)
    std::size_t i = 0;
    char* o = out.room(text.size());
    for (; i < text.size() && text[i] < 128 && !(kClass[text[i]] & encoded); ++i)
        *o++ = char(text[i]);
    out.size += i;
    if (i == text.size())
        return;
    char* const start = out.room((text.size() - i) * 9);
    o = start;
    const auto byte = [&](std::uint32_t b) {
        *o++ = '%';
        *o++ = "0123456789ABCDEF"[b >> 4];
        *o++ = "0123456789ABCDEF"[b & 15];
    };
    for (; i < text.size(); ++i) {
        std::uint32_t c = text[i];
        if (c < 128) {
            if (kClass[c] & encoded)
                byte(c);
            else
                *o++ = char(c);
            continue;
        }
        if ((c & 0xF800) == 0xD800) {
            if (c < 0xDC00 && i + 1 < text.size() && (text[i + 1] & 0xFC00) == 0xDC00)
                c = 0x10000 + ((c - 0xD800) << 10) + (text[++i] - 0xDC00u);
            else
                c = 0xFFFD;
        }
        if (c < 0x800) {
            byte(0xC0 | c >> 6);
        } else {
            if (c < 0x10000) {
                byte(0xE0 | c >> 12);
            } else {
                byte(0xF0 | c >> 18);
                byte(0x80 | (c >> 12 & 63));
            }
            byte(0x80 | (c >> 6 & 63));
        }
        byte(0x80 | (c & 63));
    }
    out.size += std::size_t(o - start);
}

struct Record
{
    Chars scheme;  ///< with its ":"
    Chars username, password, host, path, query, fragment;
    int port = -1;
    bool special = false, hasHost = false, hasQuery = false, hasFragment = false;
    bool opaque = false;  ///< `path` is no list of segments, each after a "/", but one text

    void clear() noexcept
    {
        for (Chars* part : {&scheme, &username, &password, &host, &path, &query, &fragment})
            part->clear();
        port = -1;
        special = hasHost = hasQuery = hasFragment = opaque = false;
    }
    bool isFile() const noexcept { return scheme.view() == "file:"; }
};

int defaultPort(std::string_view scheme) noexcept
{
    switch (scheme.size()) {
    case 3: return scheme == "ws:" ? 80 : -1;
    case 4: return scheme == "wss:" ? 443 : scheme == "ftp:" ? 21 : -1;
    case 5: return scheme == "http:" ? 80 : -1;
    case 6: return scheme == "https:" ? 443 : -1;
    }
    return -1;
}
bool isSpecial(std::string_view scheme) noexcept { return scheme == "file:" || defaultPort(scheme) >= 0; }

/// "C:" or "C|"
bool isDrive(Text s) noexcept { return s.size() == 2 && is(s[0], kAlpha) && (s[1] == u':' || s[1] == u'|'); }
bool startsWithDrive(Text s) noexcept
{
    return s.size() >= 2 && isDrive(s.substr(0, 2)) && (s.size() == 2 || s[2] == u'/' || s[2] == u'\\' || s[2] == u'?' || s[2] == u'#');
}
/// Whether the first segment of a path is "C:".
bool hasDrive(std::string_view path) noexcept
{
    return path.size() >= 3 && is(static_cast<unsigned char>(path[1]), kAlpha) && path[2] == ':' && (path.size() == 3 || path[3] == '/');
}

/// Takes the last segment away.
void shorten(Record& u) noexcept
{
    if (u.path.empty() || (u.path.size == 3 && u.isFile() && hasDrive(u.path.view())))
        return;
    u.path.size = u.path.view().rfind('/');
}

// ---- hosts ----

/// A number of an IPv4 address, in decimal, or with 0 before it in octal and with 0x in hexadecimal; -1: it is none. (One that
/// is too large for an address stops growing.)
std::int64_t numberOf(std::string_view s) noexcept
{
    if (s.empty())
        return -1;
    int radix = 10;
    if (s.size() >= 2 && s[0] == '0') {
        radix = (s[1] | 32) == 'x' ? 16 : 8;
        s.remove_prefix(radix == 16 ? 2 : 1);
    }
    std::int64_t n = 0;
    for (const char c : s) {
        if (!is(static_cast<unsigned char>(c), kHex) || hexOf(static_cast<unsigned char>(c)) >= radix)
            return -1;
        n = std::min<std::int64_t>(n * radix + hexOf(static_cast<unsigned char>(c)), std::int64_t(1) << 40);
    }
    return n;
}

void addNumber(Chars& out, std::uint32_t n)
{
    char digits[10];
    char* p = digits + sizeof digits;
    do
        *--p = char('0' + n % 10);
    while (n /= 10);
    out.add(std::string_view(p, std::size_t(digits + sizeof digits - p)));
}

/// `host`, a domain in lower case, made the text of an address when it ends in a number. False: it is no host.
bool finishDomain(Chars& host)
{
    std::string_view s = host.view();
    if (s.empty())
        return false;
    if (s.back() == '.' && s.size() > 1)
        s.remove_suffix(1);
    const std::string_view last = s.substr(s.rfind('.') + 1);
    if (last.empty() || !is(static_cast<unsigned char>(last[0]), kDigit))
        return true;
    if (numberOf(last) < 0 && !std::all_of(last.begin(), last.end(), [](char c) { return is(static_cast<unsigned char>(c), kDigit); }))
        return true;
    std::uint64_t address = 0;
    for (int count = 0;; ++count) {
        const std::size_t dot = s.find('.');
        const std::int64_t n = numberOf(s.substr(0, dot));
        if (n < 0 || count > 3)
            return false;
        if (dot == s.npos) {
            if (n >= std::int64_t(1) << 8 * (4 - count))
                return false;
            address |= std::uint64_t(n);
            break;
        }
        if (n > 255)
            return false;
        address |= std::uint64_t(n) << 8 * (3 - count);
        s.remove_prefix(dot + 1);
    }
    host.clear();
    for (int shift = 24; shift >= 0; shift -= 8) {
        addNumber(host, std::uint32_t(address >> shift & 255));
        if (shift)
            host.add('.');
    }
    return true;
}

/// An IPv6 address, without its brackets, at the end of `out`, with them.
bool addIPv6(Text s, Chars& out)
{
    std::uint16_t piece[8] = {};
    int at = 0, gap = -1;
    std::size_t i = 0;
    const auto c = [&](std::size_t k) -> char32_t { return k < s.size() ? s[k] : U'\0'; };
    if (c(0) == ':') {
        if (c(1) != ':')
            return false;
        i = 2;
        gap = ++at;
    }
    while (i < s.size()) {
        if (at == 8)
            return false;
        if (s[i] == u':') {
            if (gap >= 0)
                return false;
            ++i;
            gap = ++at;
            continue;
        }
        unsigned value = 0, length = 0;
        for (; length < 4 && is(c(i), kHex); ++length)
            value = value * 16 + unsigned(hexOf(s[i++]));
        if (c(i) == '.') {
            if (!length || at > 6)
                return false;
            i -= length;
            for (int seen = 0; seen < 4; ++seen) {
                if (seen && c(i++) != '.')
                    return false;
                int n = -1;
                for (; is(c(i), kDigit); ++i) {
                    if (!n)
                        return false;
                    n = std::max(n, 0) * 10 + int(s[i] - u'0');
                    if (n > 255)
                        return false;
                }
                if (n < 0)
                    return false;
                piece[at] = std::uint16_t(piece[at] * 256 + n);
                at += seen & 1;
            }
            if (i < s.size())
                return false;
            break;
        }
        if (c(i) == ':') {
            if (++i == s.size())
                return false;
        } else if (i < s.size()) {
            return false;
        }
        piece[at++] = std::uint16_t(value);
    }
    if (gap >= 0) {
        const int after = at - gap;
        std::copy_backward(piece + gap, piece + at, piece + 8);
        std::fill(piece + gap, piece + std::max(8 - after, gap), std::uint16_t(0));
    } else if (at != 8) {
        return false;
    }
    int best = -1, most = 1;
    for (int k = 0; k < 8; ++k) {
        int end = k;
        while (end < 8 && !piece[end])
            ++end;
        if (end - k > most) {
            best = k;
            most = end - k;
        }
        k = std::max(k, end);
    }
    out.add('[');
    for (int k = 0; k < 8; ++k) {
        if (k == best) {
            out.add(k ? ":" : "::");
            k += most - 1;
            continue;
        }
        bool any = false;
        for (int shift = 12; shift >= 0; shift -= 4)
            if (any = any || piece[k] >> shift || !shift; any)
                out.add("0123456789abcdef"[piece[k] >> shift & 15]);
        if (k != 7)
            out.add(':');
    }
    out.add(']');
    return true;
}

/// The characters that the %XX of `s` are, as UTF-8 (each error U+FFFD).
std::u16string percentDecoded(Text s)
{
    Chars bytes;
    addEncoded(bytes, s, 0);  // (what is past ASCII becomes %XX, and those bytes again below)
    std::u16string out;
    const std::string_view in = bytes.view();
    std::size_t i = 0;
    const auto next = [&](bool take) -> int {
        if (i >= in.size())
            return -1;
        const auto at = [&](std::size_t k) { return static_cast<unsigned char>(in[k]); };
        const bool coded = in[i] == '%' && i + 2 < in.size() && is(at(i + 1), kHex) && is(at(i + 2), kHex);
        const int b = coded ? hexOf(at(i + 1)) << 4 | hexOf(at(i + 2)) : at(i);
        if (take)
            i += coded ? 3 : 1;
        return b;
    };
    while (i < in.size()) {
        const int first = next(true);
        if (first < 0x80) {
            out += char16_t(first);
            continue;
        }
        int more = first >= 0xC2 && first < 0xE0 ? 1 : first >= 0xE0 && first < 0xF0 ? 2 : first >= 0xF0 && first < 0xF5 ? 3 : 0;
        std::uint32_t c = more == 1 ? first & 31 : more == 2 ? first & 15 : first & 7;
        int low = first == 0xE0 ? 0xA0 : first == 0xF0 ? 0x90 : 0x80, high = first == 0xED ? 0x9F : first == 0xF4 ? 0x8F : 0xBF;
        bool good = more;
        for (; more; --more) {
            const int b = next(false);
            if (b < low || b > high) {
                good = false;
                break;
            }
            next(true);
            c = c << 6 | unsigned(b & 63);
            low = 0x80;
            high = 0xBF;
        }
        if (!good)
            out += u'\uFFFD';
        else if (c < 0x10000)
            out += char16_t(c);
        else
            out += {char16_t(0xD7C0 + (c >> 10)), char16_t(0xDC00 | (c & 1023))};
    }
    return out;
}

bool parseHost(Text s, bool special, Chars& host, Domains& domains)
{
    host.clear();
    if (!s.empty() && s[0] == u'[')
        return s.back() == u']' && addIPv6(s.substr(1, s.size() - 2), host);
    if (!special) {
        if (std::any_of(s.begin(), s.end(), [](char16_t c) { return is(c, kNoHost); }))
            return false;
        addEncoded(host, s, kC0);
        return true;
    }
    char* o = host.room(s.size());
    std::size_t i = 0;
    bool puny = false;
    for (; i < s.size() && s[i] < 128 && !(kClass[s[i]] & kNoDomain); ++i) {
        o[i] = char(s[i] | (kClass[s[i]] & kUpper ? 32 : 0));
        puny = puny || (o[i] == '-' && i >= 3 && o[i - 1] == '-' && o[i - 2] == 'n' && o[i - 3] == 'x' && (i == 3 || o[i - 4] == '.'));
    }
    host.size = i;
    if (i < s.size() || puny) {
        std::u16string plain = percentDecoded(s), ascii;
        if (!domains.toAscii(plain, ascii))
            return false;
        host.clear();
        for (const char16_t c : ascii) {
            if (c >= 128 || is(c, kNoDomain))
                return false;
            host.add(char(c));
        }
    }
    return finishDomain(host);
}

// ---- the parser ----

/// The parts of a URL text, from a place on. Each function goes on with the part that follows; false: this is no URL.
struct Parser
{
    Text in;
    Record& u;
    Domains& domains;

    char32_t at(std::size_t i) const noexcept { return i < in.size() ? in[i] : U'\0'; }
    bool isSlash(std::size_t i) const noexcept { return at(i) == '/' || (u.special && at(i) == '\\'); }
    std::size_t endOfAuthority(std::size_t p) const noexcept
    {
        while (p < in.size() && in[p] != u'/' && in[p] != u'?' && in[p] != u'#' && !(u.special && in[p] == u'\\'))
            ++p;
        return p;
    }

    bool rest(std::size_t p)
    {
        if (at(p) == '?') {
            const std::size_t end = std::min(in.find(u'#', p), in.size());
            u.hasQuery = true;
            u.query.clear();
            addEncoded(u.query, in.substr(p + 1, end - p - 1), u.special ? kSpecialQuery : kQuery);
            p = end;
        }
        if (at(p) == '#') {
            u.hasFragment = true;
            addEncoded(u.fragment, in.substr(p + 1), kFragment);
        }
        return true;
    }

    /// The segments from `p` on, after what `path` has. `whole`: "?" and "#" are characters of the path.
    bool path(std::size_t p, bool whole = false)
    {
        for (;;) {
            const std::size_t from = p;
            bool plain = true;
            for (; p < in.size() && !isSlash(p) && (whole || (in[p] != u'?' && in[p] != u'#')); ++p)
                plain = plain && !is(in[p], kPath) && in[p] < 128;
            const Text s = in.substr(from, p - from);
            const bool more = p < in.size() && isSlash(p);
            const int dots = s.size() > 6 || (s.size() && s[0] != u'.' && s[0] != u'%') ? 0 : dotsOf(s);
            if (dots) {
                if (dots == 2)
                    shorten(u);
                if (!more)
                    u.path.add('/');
            } else {
                const bool drive = u.path.empty() && isDrive(s) && u.isFile();
                u.path.add('/');
                if (plain) {
                    char* const o = u.path.room(s.size());
                    for (std::size_t i = 0; i < s.size(); ++i)
                        o[i] = char(s[i]);
                    u.path.size += s.size();
                } else {
                    addEncoded(u.path, s, kPath);
                }
                if (drive)
                    u.path[2] = ':';
            }
            if (!more)
                return rest(p);
            ++p;
        }
    }
    /// 1 for "." and 2 for "..", a "%2e" being one dot; else 0.
    static int dotsOf(Text s) noexcept
    {
        int dots = 0;
        while (!s.empty()) {
            const bool coded = s.size() >= 3 && s[0] == u'%' && s[1] == u'2' && (s[2] | 32) == 'e';
            if (!coded && s[0] != u'.')
                return 0;
            s.remove_prefix(coded ? 3 : 1);
            ++dots;
        }
        return dots > 2 ? 0 : dots;
    }

    bool pathStart(std::size_t p)
    {
        if (u.special)
            return path(p + (isSlash(p) ? 1 : 0));
        if (at(p) == '/')
            return path(p + 1);
        return rest(p);  // (nothing else can follow the authority)
    }

    /// The digits of a port in [p, end), `u.port` made of them; false: too large. (None: no port.)
    bool portOf(std::size_t p, std::size_t end)
    {
        std::uint32_t n = 0;
        for (std::size_t i = p; i < end; ++i)
            n = std::min<std::uint32_t>(n * 10 + (in[i] - u'0'), 65536);
        if (n > 65535)
            return false;
        u.port = p == end || int(n) == defaultPort(u.scheme.view()) ? -1 : int(n);
        return true;
    }

    /// Where the ":" of [p, end) is that the port follows, or `end`.
    std::size_t portMark(std::size_t p, std::size_t end) const noexcept
    {
        for (bool inside = false; p < end; ++p) {
            if (in[p] == u':' && !inside)
                break;
            inside = in[p] == u'[' || (inside && in[p] != u']');
        }
        return p;
    }

    bool authority(std::size_t p)
    {
        const std::size_t end = endOfAuthority(p);
        const Text all = in.substr(p, end - p);
        if (const std::size_t mark = all.rfind(u'@'); mark != all.npos) {
            const Text who = all.substr(0, mark);
            const std::size_t colon = std::min(who.find(u':'), who.size());
            addEncoded(u.username, who.substr(0, colon), kUserinfo);
            if (colon < who.size())
                addEncoded(u.password, who.substr(colon + 1), kUserinfo);
            p += mark + 1;
            if (p == end)
                return false;
        }
        const std::size_t colon = portMark(p, end);
        if (p == colon && (u.special || colon < end))
            return false;
        u.hasHost = true;
        if (!parseHost(in.substr(p, colon - p), u.special, u.host, domains))
            return false;
        if (colon < end) {
            for (std::size_t i = colon + 1; i < end; ++i)
                if (!is(in[i], kDigit))
                    return false;
            if (!portOf(colon + 1, end))
                return false;
        }
        return pathStart(end);
    }
    bool authorityPastSlashes(std::size_t p)
    {
        while (at(p) == '/' || at(p) == '\\')
            ++p;
        return authority(p);
    }

    /// What `base` gives up to its host and port, and with `all` its path and query too.
    void take(const Record& base, bool all)
    {
        u.username = base.username.view();
        u.password = base.password.view();
        u.host = base.host.view();
        u.hasHost = base.hasHost;
        u.port = base.port;
        if (!all)
            return;
        u.path = base.path.view();
        u.query = base.query.view();
        u.hasQuery = base.hasQuery;
    }
    /// The rest of a URL that has the path of its base, or takes its place in the last segment.
    bool pathOfBase(std::size_t p, bool drive)
    {
        if (p == in.size() || in[p] == u'?' || in[p] == u'#')
            return rest(p);
        u.hasQuery = false;
        u.query.clear();
        if (drive)
            u.path.clear();
        else
            shorten(u);
        return path(p);
    }
    bool relative(std::size_t p, const Record& base)
    {
        if (isSlash(p)) {
            ++p;
            if (u.special && isSlash(p))
                return authorityPastSlashes(p + 1);
            if (at(p) == '/')
                return authority(p + 1);
            take(base, false);
            return path(p);
        }
        take(base, true);
        return pathOfBase(p, false);
    }

    bool file(std::size_t p, const Record* base)
    {
        u.hasHost = true;
        if (base && !base->isFile())
            base = nullptr;
        if (isSlash(p)) {
            ++p;
            if (isSlash(p))
                return fileHost(p + 1);
            if (base) {
                u.host = base->host.view();
                if (!startsWithDrive(in.substr(p)) && hasDrive(base->path.view()))
                    u.path = base->path.view().substr(0, 3);
            }
            return path(p);
        }
        if (!base)
            return path(p);
        take(*base, true);
        return pathOfBase(p, startsWithDrive(in.substr(std::min(p, in.size()))));
    }
    bool fileHost(std::size_t p)
    {
        const std::size_t end = endOfAuthority(p);
        const Text s = in.substr(p, end - p);
        if (isDrive(s))
            return path(p);
        if (!s.empty() && !parseHost(s, true, u.host, domains))
            return false;
        if (u.host.view() == "localhost")
            u.host.clear();
        return pathStart(end);
    }

    /// The end of a scheme that `in` begins with (its ":"), or 0. `u.scheme` has it then, in lower case.
    std::size_t scheme()
    {
        if (!is(at(0), kAlpha))
            return 0;
        std::size_t p = 1;
        while (is(at(p), kAlpha | kDigit) || at(p) == '+' || at(p) == '-' || at(p) == '.')
            ++p;
        if (at(p) != ':')
            return 0;
        u.scheme.clear();
        for (std::size_t i = 0; i <= p; ++i)
            u.scheme.add(char(in[i] | (is(in[i], kUpper) ? 32 : 0)));
        return p;
    }

    bool all(const Record* base)
    {
        if (const std::size_t mark = scheme()) {
            const std::size_t p = mark + 1;
            u.special = isSpecial(u.scheme.view());
            if (u.isFile())
                return file(p, base);
            if (u.special) {
                const bool two = at(p) == '/' && at(p + 1) == '/';
                if (!two && base && base->scheme.view() == u.scheme.view())
                    return relative(p, *base);
                return authorityPastSlashes(two ? p + 2 : p);
            }
            if (at(p) == '/')
                return at(p + 1) == '/' ? authority(p + 2) : path(p + 1);
            u.opaque = true;
            const std::size_t end = std::min(in.find_first_of(u"?#", p), in.size());
            addEncoded(u.path, in.substr(p, end - p), kC0);
            if (end < in.size() && !u.path.empty() && u.path.view().back() == ' ') {
                --u.path.size;  // (alone at the end, it would be lost with what follows)
                u.path.add("%20");
            }
            return rest(end);
        }
        if (!base || (base->opaque && at(0) != '#'))
            return false;
        u.scheme = base->scheme.view();
        u.special = base->special;
        if (base->opaque) {
            take(*base, true);
            u.opaque = true;
            return rest(0);
        }
        return base->isFile() ? file(0, base) : relative(0, *base);
    }
};

/// `text` without tabs and line ends, in `kept` when it has some.
Text withoutBreaks(Text text, std::u16string& kept)
{
    const auto isBreak = [](char16_t c) { return c == u'\t' || c == u'\n' || c == u'\r'; };
    if (std::none_of(text.begin(), text.end(), isBreak))
        return text;
    kept.clear();
    std::remove_copy_if(text.begin(), text.end(), std::back_inserter(kept), isBreak);
    return kept;
}

bool parseInto(Record& u, Text input, const Record* base, Domains& domains)
{
    u.clear();
    while (!input.empty() && input[0] <= 32)
        input.remove_prefix(1);
    while (!input.empty() && input.back() <= 32)
        input.remove_suffix(1);
    std::u16string kept;
    return Parser{withoutBreaks(input, kept), u, domains}.all(base);
}

std::string_view textOf(const Record& u, Chars& out, Places& places)
{
    const auto here = [&] { return std::uint32_t(out.size); };
    out.clear();
    out.add(u.scheme.view());
    places.scheme = places.user = places.host = places.hostEnd = here();
    if (u.hasHost) {
        out.add("//");
        out.add(u.username.view());
        places.user = here();
        if (!u.password.empty()) {
            out.add(':');
            out.add(u.password.view());
        }
        if (!u.username.empty() || !u.password.empty())
            out.add('@');
        places.host = here();
        out.add(u.host.view());
        places.hostEnd = here();
        if (u.port >= 0) {
            out.add(':');
            addNumber(out, std::uint32_t(u.port));
        }
    } else if (!u.opaque && u.path.view().substr(0, 2) == "//") {
        out.add("/.");
    }
    places.path = here();
    out.add(u.path.view());
    places.query = here();
    if (u.hasQuery) {
        out.add('?');
        out.add(u.query.view());
    }
    places.hash = here();
    if (u.hasFragment) {
        out.add('#');
        out.add(u.fragment.view());
    }
    return out.view();
}

/// The usual URL in one pass: http, https, ws or wss, a domain, perhaps a port, and a path, query and fragment that stay as
/// they are. Null data: `Parser` is to look at it.
std::string_view parseUsual(Text in, Chars& out, Places& places)
{
    const std::size_t n = in.size();
    out.clear();
    char* const o = out.room(n + 1);
    std::size_t p = 0;
    for (; p < n && in[p] >= u'a' && in[p] <= u'z' && p < 6; ++p)
        o[p] = char(in[p]);
    if (p < 2 || p > 5 || n - p < 4 || in[p] != u':' || in[p + 1] != u'/' || in[p + 2] != u'/')
        return {};
    o[p] = ':';
    const int usual = defaultPort({o, p + 1});
    if (usual < 0)
        return {};
    o[p + 1] = o[p + 2] = '/';
    places.scheme = std::uint32_t(p + 1);
    const std::size_t host = p += 3;
    places.user = places.host = std::uint32_t(host);
    std::size_t label = host;
    for (; p < n && in[p] < 128 && !(kClass[in[p]] & kNoDomain); ++p) {
        o[p] = char(in[p] | (kClass[in[p]] & kUpper ? 32 : 0));
        if (in[p] == u'.')
            label = p + 1;
        else if (in[p] == u'-' && p - label == 3 && in[p - 1] == u'-')
            return {};  // (it may be "xn--")
    }
    if (label == p || is(char32_t(static_cast<unsigned char>(o[label])), kDigit)) {
        // Perhaps an address; one that is written as it always is stays.
        Chars address;
        address.add(std::string_view(o + host, p - host));
        if (!finishDomain(address) || address.view() != std::string_view(o + host, p - host))
            return {};
    }
    places.hostEnd = std::uint32_t(p);
    if (p < n && in[p] == u':') {
        const std::size_t first = p + 1;
        std::uint32_t port = 0;
        for (o[p++] = ':'; p < n && p - first < 5 && is(in[p], kDigit); ++p) {
            o[p] = char(in[p]);
            port = port * 10 + (in[p] - u'0');
        }
        if (p == first || port > 65535 || int(port) == usual || in[first] == u'0')
            return {};
    }
    places.path = std::uint32_t(p);
    std::size_t to = p;
    if (p == n || in[p] != u'/') {
        if (p < n && in[p] != u'?' && in[p] != u'#')
            return {};
        o[to++] = '/';
    } else {
        for (; p < n && in[p] < 128 && !(kClass[in[p]] & (kPath | kBackslash)); ++p) {
            o[to++] = char(in[p]);
            // (A dot at the start of a segment, or %2e, may be one that is taken away.)
            if ((in[p] == u'.' && in[p - 1] == u'/') || (in[p] == u'%' && n - p > 2 && in[p + 1] == u'2' && (in[p + 2] | 32) == 'e'))
                return {};
        }
    }
    places.query = std::uint32_t(to);
    if (p < n && in[p] == u'?')
        for (o[to++] = '?', ++p; p < n && in[p] < 128 && !(kClass[in[p]] & kSpecialQuery); ++p)
            o[to++] = char(in[p]);
    places.hash = std::uint32_t(to);
    if (p < n && in[p] == u'#')
        for (o[to++] = '#', ++p; p < n && in[p] < 128 && !(kClass[in[p]] & kFragment); ++p)
            o[to++] = char(in[p]);
    if (p < n)
        return {};
    out.size = to;
    return out.view();
}

/// What a thread keeps from one URL to the next: room, and the last base.
struct Kept
{
    Record url, base;
    Chars text;
    std::u16string baseText;
    bool baseGood = false;
};
Kept& kept()
{
    thread_local Kept k;
    return k;
}

}  // namespace

std::string_view parse(std::u16string_view input, std::u16string_view base, Domains& domains, Places& places)
{
    Kept& k = kept();
    if (!base.data()) {
        if (const std::string_view usual = parseUsual(input, k.text, places); usual.data())
            return usual;
    } else if (!k.baseGood || k.baseText != base) {
        k.baseText = base;
        k.baseGood = parseInto(k.base, base, nullptr, domains);
        if (!k.baseGood)
            return {};
    }
    return parseInto(k.url, input, base.data() ? &k.base : nullptr, domains) ? textOf(k.url, k.text, places) : std::string_view();
}

std::string_view set(std::u16string_view href, Part part, std::u16string_view value, Domains& domains, Places& places)
{
    Kept& k = kept();
    Record& u = k.url;
    parseInto(u, href, nullptr, domains);
    std::u16string clean;
    Parser parser{withoutBreaks(value, clean), u, domains};
    const Text in = parser.in;
    const auto skip = [&](char16_t c) { return parser.at(0) == c ? 1u : 0u; };
    const bool noPort = !u.hasHost || u.host.empty() || u.isFile();
    switch (part) {
    case Part::Protocol: {
        Record next;
        std::u16string text(in);
        text += u':';
        if (!Parser{text, next, domains}.scheme())
            break;
        const std::string_view scheme = next.scheme.view();
        const bool file = scheme == "file:";
        if (isSpecial(scheme) != u.special || (file && (!u.username.empty() || !u.password.empty() || u.port >= 0)) || (u.isFile() && u.host.empty()))
            break;
        u.scheme = scheme;
        if (u.port == defaultPort(scheme))
            u.port = -1;
        if (file && u.host.view() == "localhost")
            u.host.clear();
        break;
    }
    case Part::Username:
    case Part::Password:
        if (!noPort) {
            Chars& to = part == Part::Username ? u.username : u.password;
            to.clear();
            addEncoded(to, value, kUserinfo);
        }
        break;
    case Part::Host:
    case Part::Hostname: {
        if (u.opaque)
            break;
        const std::size_t end = parser.endOfAuthority(0), colon = u.isFile() ? end : parser.portMark(0, end);
        if (colon < end && (!colon || part == Part::Hostname))
            break;
        if (!colon && ((u.special && !u.isFile()) || !u.username.empty() || !u.password.empty() || u.port >= 0))
            break;
        Chars host;
        if (colon && !parseHost(in.substr(0, colon), u.special, host, domains))
            break;
        u.host = u.isFile() && host.view() == "localhost" ? std::string_view() : host.view();
        u.hasHost = true;
        if (colon == end)
            break;
        std::size_t digits = colon + 1;
        while (is(parser.at(digits), kDigit))
            ++digits;
        if (digits > colon + 1)
            parser.portOf(colon + 1, digits);
        break;
    }
    case Part::Port: {
        std::size_t digits = 0;
        while (is(parser.at(digits), kDigit))
            ++digits;
        if (!noPort && (digits || value.empty()))
            parser.portOf(0, digits);
        break;
    }
    case Part::Pathname:
        if (u.opaque)
            break;
        u.path.clear();
        if (u.special || !in.empty()) {
            // (`rest`, which has nothing to read, leaves query and fragment.)
            parser.path(u.special ? (parser.isSlash(0) ? 1 : 0) : skip(u'/'), true);
        } else if (!u.hasHost) {
            u.path.add('/');
        }
        break;
    case Part::Search:
        u.hasQuery = !value.empty();
        u.query.clear();
        if (u.hasQuery)
            addEncoded(u.query, in.substr(skip(u'?')), u.special ? kSpecialQuery : kQuery);
        break;
    case Part::Hash:
        u.hasFragment = !value.empty();
        u.fragment.clear();
        if (u.hasFragment)
            addEncoded(u.fragment, in.substr(skip(u'#')), kFragment);
        break;
    }
    return textOf(u, k.text, places);
}

}  // namespace pechka::url
