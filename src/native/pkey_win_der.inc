// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// DER, PEM and base64 for the keys and certificates of natives_pkey.cpp on Windows: a reader of one element at a time
// and a writer of elements. Included by natives_pkey.cpp inside its unnamed namespace.

using Octets = std::vector<unsigned char>;

enum : unsigned char
{
    kTagBoolean = 0x01, kTagInteger = 0x02, kTagBitString = 0x03, kTagOctetString = 0x04, kTagNull = 0x05, kTagOid = 0x06,
    kTagUtf8 = 0x0c, kTagPrintable = 0x13, kTagT61 = 0x14, kTagIa5 = 0x16, kTagUtcTime = 0x17, kTagGeneralizedTime = 0x18,
    kTagBmp = 0x1e, kTagUniversal = 0x1c, kTagSequence = 0x30, kTagSet = 0x31,
};

/// One element of DER: its tag, its contents, and the whole of it.
struct Der
{
    unsigned char tag = 0;
    const unsigned char* data = nullptr;  // the contents
    std::size_t size = 0;
    const unsigned char* whole = nullptr;  // tag, length and contents
    std::size_t wholeSize = 0;
    Octets bytes() const { return Octets(data, data + size); }
};

/// Reads the elements of a span one after another. A failure sets `bad` and every later read fails too.
struct DerReader
{
    const unsigned char* p;
    const unsigned char* end;
    bool bad = false;

    DerReader(const unsigned char* data, std::size_t size) : p(data), end(data + size) {}
    explicit DerReader(const Der& d) : p(d.data), end(d.data + d.size) {}
    bool done() const { return bad || p >= end; }
    unsigned char peek() const { return done() ? 0 : *p; }

    bool next(Der& out)
    {
        if (done() || end - p < 2) {
            bad = true;
            return false;
        }
        const unsigned char* start = p;
        out.tag = *p++;
        if ((out.tag & 0x1f) == 0x1f) {  // a tag of more bytes: none of the formats here has one
            bad = true;
            return false;
        }
        std::size_t len = *p++;
        if (len & 0x80) {
            const std::size_t count = len & 0x7f;
            if (count == 0 || count > 4 || std::size_t(end - p) < count) {
                bad = true;
                return false;
            }
            len = 0;
            for (std::size_t i = 0; i < count; ++i)
                len = (len << 8) | *p++;
        }
        if (std::size_t(end - p) < len) {
            bad = true;
            return false;
        }
        out.data = p;
        out.size = len;
        p += len;
        out.whole = start;
        out.wholeSize = std::size_t(p - start);
        return true;
    }
    /// The next element, which has to have this tag.
    bool expect(unsigned char tag, Der& out)
    {
        if (!next(out) || out.tag != tag) {
            bad = true;
            return false;
        }
        return true;
    }
    /// An INTEGER as an unsigned number (no negative numbers occur in keys).
    bool integer(Bn& out)
    {
        Der d;
        if (!expect(kTagInteger, d) || d.size == 0 || (d.data[0] & 0x80)) {
            bad = true;
            return false;
        }
        out = Bn::fromBytes(d.data, d.size);
        return true;
    }
    bool small(long& out)
    {
        Bn b;
        if (!integer(b) || b.bits() > 31) {
            bad = true;
            return false;
        }
        out = long(b.low());
        return true;
    }
};

// ---- the writer ----

void derLength(Octets& out, std::size_t len)
{
    if (len < 0x80) {
        out.push_back(static_cast<unsigned char>(len));
        return;
    }
    unsigned char buf[4];
    int n = 0;
    for (std::size_t v = len; v; v >>= 8)
        buf[n++] = static_cast<unsigned char>(v);
    out.push_back(static_cast<unsigned char>(0x80 | n));
    while (n)
        out.push_back(buf[--n]);
}
Octets derTlv(unsigned char tag, const unsigned char* data, std::size_t size)
{
    Octets out;
    out.reserve(size + 6);
    out.push_back(tag);
    derLength(out, size);
    out.insert(out.end(), data, data + size);
    return out;
}
Octets derTlv(unsigned char tag, const Octets& contents) { return derTlv(tag, contents.data(), contents.size()); }
Octets derSeq(std::initializer_list<Octets> parts, unsigned char tag = kTagSequence)
{
    Octets body;
    for (const Octets& p : parts)
        body.insert(body.end(), p.begin(), p.end());
    return derTlv(tag, body);
}
Octets derInt(const Bn& v)
{
    Octets b = v.toBytes();
    if (b.empty() || (b[0] & 0x80))
        b.insert(b.begin(), 0);
    return derTlv(kTagInteger, b);
}
Octets derBits(const Octets& bytes)
{
    Octets body;
    body.reserve(bytes.size() + 1);
    body.push_back(0);
    body.insert(body.end(), bytes.begin(), bytes.end());
    return derTlv(kTagBitString, body);
}
Octets derOctets(const Octets& bytes) { return derTlv(kTagOctetString, bytes); }
Octets derNull() { return Octets{kTagNull, 0}; }

/// An OBJECT IDENTIFIER from its dotted text.
Octets derOid(std::string_view dotted)
{
    std::vector<std::uint64_t> arcs;
    std::uint64_t v = 0;
    for (const char c : dotted) {
        if (c == '.') {
            arcs.push_back(v);
            v = 0;
        } else {
            v = v * 10 + std::uint64_t(c - '0');
        }
    }
    arcs.push_back(v);
    Octets body;
    const auto base128 = [&body](std::uint64_t x) {
        unsigned char buf[10];
        int n = 0;
        do {
            buf[n++] = static_cast<unsigned char>(x & 0x7f);
            x >>= 7;
        } while (x);
        while (n > 1)
            body.push_back(static_cast<unsigned char>(buf[--n] | 0x80));
        body.push_back(buf[0]);
    };
    base128(arcs[0] * 40 + (arcs.size() > 1 ? arcs[1] : 0));
    for (std::size_t i = 2; i < arcs.size(); ++i)
        base128(arcs[i]);
    return derTlv(kTagOid, body);
}

/// The dotted text of an OBJECT IDENTIFIER's contents.
std::string oidText(const Der& d)
{
    std::string out;
    std::uint64_t v = 0;
    bool first = true;
    for (std::size_t i = 0; i < d.size; ++i) {
        v = (v << 7) | (d.data[i] & 0x7f);
        if (d.data[i] & 0x80)
            continue;
        if (first) {
            const std::uint64_t top = v < 40 ? 0 : v < 80 ? 1 : 2;
            out = std::to_string(top) + "." + std::to_string(v - 40 * top);
            first = false;
        } else {
            out += "." + std::to_string(v);
        }
        v = 0;
    }
    return out;
}

// ---- base64 and PEM ----

std::string base64(const unsigned char* data, std::size_t size)
{
    static const char kDigits[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve((size + 2) / 3 * 4);
    for (std::size_t i = 0; i < size; i += 3) {
        const std::uint32_t v = (std::uint32_t(data[i]) << 16) | (i + 1 < size ? std::uint32_t(data[i + 1]) << 8 : 0) |
                                (i + 2 < size ? data[i + 2] : 0);
        out += kDigits[(v >> 18) & 63];
        out += kDigits[(v >> 12) & 63];
        out += i + 1 < size ? kDigits[(v >> 6) & 63] : '=';
        out += i + 2 < size ? kDigits[v & 63] : '=';
    }
    return out;
}

/// The bytes of base64 text; spaces and line ends are skipped. False for any other character out of place.
bool unbase64(std::string_view text, Octets& out)
{
    out.clear();
    std::uint32_t acc = 0;
    int have = 0, pad = 0;
    for (const char c : text) {
        int v;
        if (c >= 'A' && c <= 'Z')
            v = c - 'A';
        else if (c >= 'a' && c <= 'z')
            v = c - 'a' + 26;
        else if (c >= '0' && c <= '9')
            v = c - '0' + 52;
        else if (c == '+' || c == '-')
            v = 62;
        else if (c == '/' || c == '_')
            v = 63;
        else if (c == '=') {
            ++pad;
            continue;
        } else if (c == ' ' || c == '\r' || c == '\n' || c == '\t')
            continue;
        else
            return false;
        if (pad)
            return false;
        acc = (acc << 6) | std::uint32_t(v);
        if (++have == 4) {
            out.push_back(static_cast<unsigned char>(acc >> 16));
            out.push_back(static_cast<unsigned char>(acc >> 8));
            out.push_back(static_cast<unsigned char>(acc));
            acc = 0;
            have = 0;
        }
    }
    if (have == 1)
        return false;
    if (have == 2)
        out.push_back(static_cast<unsigned char>(acc >> 4));
    if (have == 3) {
        out.push_back(static_cast<unsigned char>(acc >> 10));
        out.push_back(static_cast<unsigned char>(acc >> 2));
    }
    return true;
}

/// PEM text: the label's lines around base64 in lines of 64, with headers when there are any.
std::string pemText(std::string_view label, const Octets& der, std::string_view headers = {})
{
    std::string out = "-----BEGIN " + std::string(label) + "-----\n";
    if (!headers.empty())
        out += std::string(headers) + "\n";
    const std::string b = base64(der.data(), der.size());
    for (std::size_t i = 0; i < b.size(); i += 64)
        out += b.substr(i, 64) + "\n";
    out += "-----END " + std::string(label) + "-----\n";
    return out;
}

/// One PEM block of a text.
struct Pem
{
    std::string label;
    std::map<std::string, std::string> headers;  // Proc-Type, DEK-Info
    Octets der;
};

/// The first PEM block whose label `accept` takes, from `text`. False when there is none or it is not base64.
template <class Accept>
bool readPem(std::string_view text, Accept&& accept, Pem& out)
{
    std::size_t at = 0;
    while ((at = text.find("-----BEGIN ", at)) != std::string_view::npos) {
        const std::size_t labelStart = at + 11;
        const std::size_t labelEnd = text.find("-----", labelStart);
        if (labelEnd == std::string_view::npos)
            return false;
        const std::string label(text.substr(labelStart, labelEnd - labelStart));
        const std::string endLine = "-----END " + label + "-----";
        const std::size_t bodyStart = labelEnd + 5;
        const std::size_t bodyEnd = text.find(endLine, bodyStart);
        if (bodyEnd == std::string_view::npos)
            return false;
        if (!accept(label)) {
            at = bodyEnd;
            continue;
        }
        const std::string_view body = text.substr(bodyStart, bodyEnd - bodyStart);
        out.label = label;
        out.headers.clear();
        // Header lines ("Name: value") come before the base64 lines.
        std::string base;
        std::size_t pos = 0;
        while (pos < body.size()) {
            std::size_t eol = body.find('\n', pos);
            if (eol == std::string_view::npos)
                eol = body.size();
            std::string_view line = body.substr(pos, eol - pos);
            pos = eol + 1;
            const std::size_t colon = line.find(':');
            if (colon != std::string_view::npos && base.empty()) {
                std::string_view value = line.substr(colon + 1);
                while (!value.empty() && (value.front() == ' ' || value.back() == '\r'))
                    value = value.front() == ' ' ? value.substr(1) : value.substr(0, value.size() - 1);
                out.headers[std::string(line.substr(0, colon))] = std::string(value);
            } else {
                base += line;
            }
        }
        return unbase64(base, out.der);
    }
    return false;
}
