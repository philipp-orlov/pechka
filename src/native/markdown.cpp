// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "markdown.hpp"

#include <algorithm>
#include <array>
#include <climits>
#include <iterator>
#include <optional>
#include <set>

#if defined(__ARM_NEON)
#include <arm_neon.h>
#endif

namespace pechka::md {

namespace {

constexpr std::size_t kPart = 64 * 1024, kKept = 256 * 1024;
thread_local std::pair<std::unique_ptr<char[]>, std::size_t> kept;  ///< a part of an arena that is gone, for the next one

inline int at(Text s, std::size_t i) { return i < s.size() ? static_cast<unsigned char>(s[i]) : -1; }
inline bool isBlank(int c) { return c == ' ' || c == '\t'; }
inline bool isDigit(int c) { return c >= '0' && c <= '9'; }
inline bool isLetter(int c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'); }
inline bool isAlnum(int c) { return isDigit(c) || isLetter(c); }
inline int lower(int c) { return c >= 'A' && c <= 'Z' ? c + 32 : c; }
inline bool isAsciiPunct(int c) { return (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126); }
inline bool isAsciiSpace(int c) { return c == ' ' || (c >= 9 && c <= 13); }
inline bool isHex(int c) { return isDigit(c) || (lower(c) >= 'a' && lower(c) <= 'f'); }
inline std::size_t skipBlank(Text s, std::size_t p)
{
    while (isBlank(at(s, p)))
        ++p;
    return p;
}
inline std::size_t runOf(Text s, std::size_t p)
{
    const std::size_t from = p;
    const int c = at(s, p);
    while (at(s, p) == c && p < s.size())
        ++p;
    return p - from;
}
Text trimBlank(Text s)
{
    std::size_t a = 0, b = s.size();
    while (a < b && isBlank(static_cast<unsigned char>(s[a])))
        ++a;
    while (b > a && isBlank(static_cast<unsigned char>(s[b - 1])))
        --b;
    return s.substr(a, b - a);
}
inline bool onlyBlank(Text s) { return skipBlank(s, 0) == s.size(); }
bool startsFolded(Text s, std::size_t p, Text word)
{
    if (s.size() - std::min(p, s.size()) < word.size())
        return false;
    for (std::size_t i = 0; i < word.size(); ++i)
        if (lower(static_cast<unsigned char>(s[p + i])) != word[i])
            return false;
    return true;
}
/// Of several texts one, each followed by the character `with` when there is one.
Text join(Arena& arena, const List<Text>& lines)
{
    if (lines.size == 1)
        return lines[0];
    std::size_t size = lines.size ? lines.size - 1 : 0;
    for (const Text l : lines)
        size += l.size();
    char* const made = static_cast<char*>(arena.take(size));
    char* to = made;
    for (std::uint32_t i = 0; i < lines.size; ++i) {
        if (i)
            *to++ = '\n';
        std::memcpy(to, lines[i].data(), lines[i].size());
        to += lines[i].size();
    }
    return {made, size};
}

/// The code point that ends before `p`, and the one at `p`.
char32_t before(Text s, std::size_t p)
{
    std::size_t i = p - 1;
    while (i > 0 && p - i < 4 && (static_cast<unsigned char>(s[i]) & 0xC0) == 0x80)
        --i;
    char32_t c = static_cast<unsigned char>(s[i]);
    if (c < 0x80)
        return c;
    c &= p - i == 2 ? 0x1F : p - i == 3 ? 0x0F : 0x07;
    for (++i; i < p; ++i)
        c = c << 6 | (static_cast<unsigned char>(s[i]) & 0x3F);
    return c;
}
char32_t after(Text s, std::size_t p)
{
    const auto c = static_cast<unsigned char>(s[p]);
    return c < 0x80 ? c : before(s, p + std::min<std::size_t>(c < 0xE0 ? 2 : c < 0xF0 ? 3 : 4, s.size() - p));
}
bool isWhitespace(char32_t c)
{
    return c == 32 || (c >= 9 && c <= 13) || c == 0xA0 || c == 0x1680 || (c >= 0x2000 && c <= 0x200A) || c == 0x202F || c == 0x205F || c == 0x3000;
}

void putUtf8(std::string& out, char32_t c)
{
    if (c < 0x80) {
        out += char(c);
    } else if (c < 0x800) {
        out += char(0xC0 | c >> 6);
        out += char(0x80 | (c & 0x3F));
    } else if (c < 0x10000) {
        out += char(0xE0 | c >> 12);
        out += char(0x80 | (c >> 6 & 0x3F));
        out += char(0x80 | (c & 0x3F));
    } else {
        out += char(0xF0 | c >> 18);
        out += char(0x80 | (c >> 12 & 0x3F));
        out += char(0x80 | (c >> 6 & 0x3F));
        out += char(0x80 | (c & 0x3F));
    }
}
constexpr Text kReplacement = "\xEF\xBF\xBD";

// ---- the named character references ----

constexpr char kEntities[] =
#include "entities.inc"
    ;
constexpr std::size_t kEntityCount = [] {
    std::size_t n = 1;
    for (const char c : kEntities)
        n += c == ',';
    return n;
}();
constexpr auto kEntityAt = [] {
    std::array<std::uint16_t, kEntityCount + 1> starts{};
    std::size_t n = 1;
    for (std::size_t i = 0; i < sizeof(kEntities); ++i)
        if (kEntities[i] == ',' || kEntities[i] == '\0')
            starts[n++] = std::uint16_t(i + 1);
    return starts;
}();
bool namedEntity(Text name, std::string& out)
{
    const auto item = [](std::uint16_t from) { return Text(kEntities + from); };
    const auto nameOf = [&](std::uint16_t from) {
        const Text s = item(from).substr(0, 40);
        return s.substr(0, s.find(':'));
    };
    const auto* const found = std::lower_bound(kEntityAt.begin(), kEntityAt.end() - 1, name, [&](std::uint16_t from, Text n) { return nameOf(from) < n; });
    if (found == kEntityAt.end() - 1 || nameOf(*found) != name)
        return false;
    char32_t c = 0;
    for (const char* p = kEntities + *found + name.size() + 1;; ++p) {
        if (isHex(static_cast<unsigned char>(*p))) {
            c = c << 4 | char32_t(isDigit(*p) ? *p - '0' : *p - 'a' + 10);
            continue;
        }
        putUtf8(out, c);
        c = 0;
        if (*p != '.')
            return true;
    }
}
/// The character reference at `p`: where it ends, or 0; its text is put to `out`.
std::size_t entityAt(Text s, std::size_t p, std::string& out)
{
    std::size_t i = p + 1;
    if (at(s, i) == '#') {
        const bool hex = lower(at(s, i + 1)) == 'x';
        i += hex ? 2 : 1;
        const std::size_t from = i;
        char32_t c = 0;
        for (; hex ? isHex(at(s, i)) : isDigit(at(s, i)); ++i) {
            if (i - from >= (hex ? 6u : 7u))
                return 0;
            c = hex ? c << 4 | char32_t(isDigit(at(s, i)) ? at(s, i) - '0' : lower(at(s, i)) - 'a' + 10) : c * 10 + char32_t(at(s, i) - '0');
        }
        if (i == from || at(s, i) != ';')
            return 0;
        if (c == 0 || c > 0x10FFFF || (c >= 0xD800 && c <= 0xDFFF))
            out += kReplacement;
        else
            putUtf8(out, c);
        return i + 1;
    }
    if (!isLetter(at(s, i)))
        return 0;
    const std::size_t from = i;
    while (isAlnum(at(s, i)) && i - from < 33)
        ++i;
    if (at(s, i) != ';' || i - from < 2 || i - from > 32 || !namedEntity(s.substr(from, i - from), out))
        return 0;
    return i + 1;
}

/// The text of a destination, of a title or of an info string, its escapes and references resolved; `kept` has it when it has any.
Text unescaped(Text s, std::string& kept)
{
    std::size_t i = 0;
    while (i < s.size() && s[i] != '\\' && s[i] != '&')
        ++i;
    if (i == s.size())
        return s;
    kept.assign(s.substr(0, i));
    while (i < s.size()) {
        if (s[i] == '\\' && isAsciiPunct(at(s, i + 1))) {
            kept += s[i + 1];
            i += 2;
        } else if (const std::size_t end = s[i] == '&' ? entityAt(s, i, kept) : 0) {
            i = end;
        } else {
            kept += s[i++];
        }
    }
    return kept;
}

// ---- links: their parts ----

struct Part
{
    Text text;
    std::size_t end = 0;  ///< 0: there is none
};

std::size_t spaceAndLine(Text s, std::size_t p)
{
    p = skipBlank(s, p);
    return at(s, p) == '\n' ? skipBlank(s, p + 1) : p;
}
Part destinationAt(Text s, std::size_t p)
{
    const std::size_t n = s.size();
    if (at(s, p) == '<') {
        for (std::size_t i = p + 1; i < n; ++i) {
            const char c = s[i];
            if (c == '>')
                return {s.substr(p + 1, i - p - 1), i + 1};
            if (c == '<' || c == '\n')
                return {};
            if (c == '\\' && isAsciiPunct(at(s, i + 1)))
                ++i;
        }
        return {};
    }
    std::size_t i = p;
    int depth = 0;
    for (; i < n; ++i) {
        const int c = static_cast<unsigned char>(s[i]);
        if (c == '\\' && isAsciiPunct(at(s, i + 1))) {
            ++i;
        } else if (c == '(') {
            if (++depth > 32)
                return {};
        } else if (c == ')') {
            if (depth == 0)
                break;
            --depth;
        } else if (c <= 32 || c == 127) {
            break;
        }
    }
    if (depth != 0)
        return {};
    return {s.substr(std::min(p, n), i - std::min(p, n)), i};
}
Part titleAt(Text s, std::size_t p)
{
    const int open = at(s, p);
    if (open != '"' && open != '\'' && open != '(')
        return {};
    const int close = open == '(' ? ')' : open;
    for (std::size_t i = p + 1; i < s.size(); ++i) {
        const int c = static_cast<unsigned char>(s[i]);
        if (c == close)
            return {s.substr(p + 1, i - p - 1), i + 1};
        if (c == '\\')
            ++i;
        else if (c == '(' && open == '(')
            return {};
    }
    return {};
}
/// The size of the label at `p` with its brackets, or 0.
std::size_t labelAt(Text s, std::size_t p)
{
    if (at(s, p) != '[')
        return 0;
    const std::size_t most = std::min(s.size(), p + 1002);
    for (std::size_t i = p + 1; i < most; ++i) {
        if (s[i] == ']')
            return i - p + 1;
        if (s[i] == '[')
            return 0;
        if (s[i] == '\\')
            ++i;
    }
    return 0;
}
std::string normalized(Text label, Characters& characters)
{
    label = label.substr(1, label.size() - 2);
    std::string out;
    bool ascii = true, space = false;
    for (const char c : label) {
        if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
            space = true;
            continue;
        }
        if (space && !out.empty())
            out += ' ';
        space = false;
        ascii = ascii && static_cast<unsigned char>(c) < 0x80;
        out += c >= 'a' && c <= 'z' ? char(c - 32) : c;
    }
    return ascii ? out : characters.folded(out);
}
/// Where the line that `p` is in ends when only blanks follow, or -1.
std::int64_t lineEnd(Text s, std::size_t p)
{
    p = skipBlank(s, p);
    return p >= s.size() ? std::int64_t(p) : s[p] == '\n' ? std::int64_t(p) + 1 : -1;
}

// ---- blocks ----

constexpr Text kBlockTags[] = {
    "address", "article", "aside", "base", "basefont", "blockquote", "body", "caption", "center", "col", "colgroup", "dd", "details", "dialog",
    "dir", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "frame", "frameset", "h1", "h2", "h3", "h4", "h5", "h6",
    "head", "header", "hr", "html", "iframe", "legend", "li", "link", "main", "menu", "menuitem", "nav", "noframes", "ol", "optgroup", "option",
    "p", "param", "search", "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "title", "tr", "track", "ul"};
constexpr Text kRawTags[] = {"script", "pre", "textarea", "style"};

/// The spaces of a tag: a line of a block has no line break.
inline std::size_t skipSpace(Text s, std::size_t p, bool lines)
{
    while (isBlank(at(s, p)) || (lines && at(s, p) == '\n'))
        ++p;
    return p;
}
/// Where the tag at `p` ends (`<a href="b">`, `</a>`), or 0.
std::size_t tagEnd(Text s, std::size_t p, bool lines)
{
    std::size_t i = p + 1;
    const bool closing = at(s, i) == '/';
    if (closing)
        ++i;
    if (!isLetter(at(s, i)))
        return 0;
    while (isAlnum(at(s, i)) || at(s, i) == '-')
        ++i;
    if (closing) {
        i = skipSpace(s, i, lines);
        return at(s, i) == '>' ? i + 1 : 0;
    }
    for (;;) {
        std::size_t k = skipSpace(s, i, lines);
        const int c = at(s, k);
        if (c == '>')
            return k + 1;
        if (c == '/')
            return at(s, k + 1) == '>' ? k + 2 : 0;
        if (k == i || !(isLetter(c) || c == '_' || c == ':'))
            return 0;
        while (isAlnum(at(s, k)) || at(s, k) == ':' || at(s, k) == '.' || at(s, k) == '_' || at(s, k) == '-')
            ++k;
        i = k;
        k = skipSpace(s, k, lines);
        if (at(s, k) != '=')
            continue;
        k = skipSpace(s, k + 1, lines);
        const int q = at(s, k);
        if (q == '"' || q == '\'') {
            const std::size_t end = s.find(char(q), k + 1);
            if (end == Text::npos)
                return 0;
            i = end + 1;
            continue;
        }
        const std::size_t from = k;
        for (int v; (v = at(s, k)) > 32 && v != '"' && v != '\'' && v != '=' && v != '<' && v != '>' && v != '`';)
            ++k;
        if (k == from)
            return 0;
        i = k;
    }
}

/// What kind of HTML block the text `s` starts, or 0.
int htmlStart(Text s)
{
    const int c = at(s, 1);
    if (c == '?')
        return 3;
    if (c == '!')
        return s.substr(0, 4) == "<!--" ? 2 : isLetter(at(s, 2)) ? 4 : s.substr(0, 9) == "<![CDATA[" ? 5 : 0;
    const std::size_t from = c == '/' ? 2 : 1;
    std::size_t end = from;
    while (isAlnum(at(s, end)))
        ++end;
    if (end == from)
        return 0;
    const int d = at(s, end);
    const auto named = [&](Text word) { return word.size() == end - from && startsFolded(s, from, word); };
    if (d == -1 || isBlank(d) || d == '>' || (d == '/' && at(s, end + 1) == '>')) {
        if (from == 1 && d != '/' && std::any_of(std::begin(kRawTags), std::end(kRawTags), named))
            return 1;
        if (end - from <= 10 && std::any_of(std::begin(kBlockTags), std::end(kBlockTags), named))
            return 6;
    }
    const std::size_t tag = tagEnd(s, 0, false);
    return tag && onlyBlank(s.substr(tag)) ? 7 : 0;
}
/// Whether an HTML block of the kind ends in the line.
bool htmlEnds(Text s, int kind)
{
    switch (kind) {
    case 1:
        for (std::size_t p = 0; (p = s.find("</", p)) != Text::npos; ++p)
            for (const Text word : kRawTags)
                if (startsFolded(s, p + 2, word) && at(s, p + 2 + word.size()) == '>')
                    return true;
        return false;
    case 2: return s.find("-->") != Text::npos;
    case 3: return s.find("?>") != Text::npos;
    case 4: return s.find('>') != Text::npos;
    default: return s.find("]]>") != Text::npos;
    }
}
bool isRule(Text s)
{
    const char c = s[0];
    int count = 0;
    for (const char d : s) {
        if (d == c)
            ++count;
        else if (!isBlank(d))
            return false;
    }
    return count >= 3;
}
/// `| --- | :-: |`, the line below the head of a table.
bool isTableRule(Text s)
{
    std::size_t p = at(s, 0) == '|' ? 1 : 0;
    for (;;) {
        p = skipBlank(s, p);
        if (at(s, p) == ':')
            ++p;
        const std::size_t from = p;
        while (at(s, p) == '-')
            ++p;
        if (p == from)
            return false;
        if (at(s, p) == ':')
            ++p;
        p = skipBlank(s, p);
        if (at(s, p) == '|' && !onlyBlank(s.substr(p + 1))) {
            ++p;
            continue;
        }
        return p == s.size() || s[p] == '|';
    }
}

class Blocks
{
public:
    Blocks(Document& document) : d_(document), a_(document.arena), o_(document.options) {}

    Block* read(Text source)
    {
        doc_ = tip_ = oldTip_ = lastMatched_ = a_.make<Block>();
        const bool returns = source.find('\r') != Text::npos;
        for (std::size_t p = 0; p < source.size();) {
            std::size_t end = source.find('\n', p);
            if (end == Text::npos)
                end = source.size();
            if (returns)
                if (const std::size_t r = source.substr(p, end - p).find('\r'); r != Text::npos)
                    end = p + r;
            line(source.substr(p, end - p));
            p = end + (at(source, end) == '\r' && at(source, end + 1) == '\n' ? 2 : 1);
        }
        while (tip_)
            finish(tip_);
        return doc_;
    }

    /// Reads the reference at the start of `s`: its size, or 0.
    std::size_t reference(Text s, bool setext)
    {
        const std::size_t label = labelAt(s, 0);
        if (label == 0 || at(s, label) != ':')
            return 0;
        std::size_t p = spaceAndLine(s, label + 1);
        const Part destination = destinationAt(s, p);
        if (!destination.end || destination.end == p)
            return 0;
        p = destination.end;
        const std::size_t q = spaceAndLine(s, p);
        Part title = q != p ? titleAt(s, q) : Part();
        std::int64_t end = -1;
        if (title.end) {
            end = lineEnd(s, title.end);
            if (end < 0)
                title = {};
        }
        if (!title.end) {
            end = lineEnd(s, p);
            if (end < 0)
                return 0;
        }
        std::string name = normalized(s.substr(0, label), d_.characters);
        if (name.empty())
            return 0;
        // In Bun a definition before a setext heading wins over one in a plain paragraph.
        const auto [it, made] = d_.references.try_emplace(std::move(name));
        if (made || (setext && !it->second.setext))
            it->second = {destination.text, title.text, title.end != 0, setext};
        return std::size_t(end);
    }

private:
    int charAt(std::size_t i) const { return at(line_, i); }

    void findText()
    {
        std::size_t i = offset_;
        int columns = column_;
        for (; i < line_.size(); ++i) {
            if (line_[i] == ' ')
                ++columns;
            else if (line_[i] == '\t')
                columns += 4 - (columns & 3);
            else
                break;
        }
        blank_ = i >= line_.size();
        text_ = i;
        textColumn_ = columns;
        indent_ = columns - column_;
        indented_ = indent_ >= 4 && !o_.noIndentedCode;
    }
    void toText()
    {
        offset_ = text_;
        column_ = textColumn_;
        partialTab_ = false;
    }
    void advance(int count, bool columns)
    {
        while (count > 0 && offset_ < line_.size()) {
            if (line_[offset_] != '\t') {
                partialTab_ = false;
                ++offset_;
                ++column_;
                --count;
                continue;
            }
            const int toTab = 4 - (column_ & 3);
            if (columns) {
                partialTab_ = toTab > count;
                const int by = partialTab_ ? count : toTab;
                column_ += by;
                if (!partialTab_)
                    ++offset_;
                count -= by;
            } else {
                partialTab_ = false;
                column_ += toTab;
                ++offset_;
                --count;
            }
        }
    }
    void skipQuoteMark()
    {
        toText();
        advance(1, false);
        if (isBlank(charAt(offset_)))
            advance(1, true);
    }

    void finish(Block* b)
    {
        b->open = false;
        tip_ = b->parent;
        if (b->kind == Block::Para) {
            if (b->lines.size && b->lines[0].empty()) {
                ++b->lines.data;
                --b->lines.size;
                --b->lines.room;
            }
            Text s = join(a_, b->lines);
            while (at(s, 0) == '[') {
                const std::size_t n = reference(s, false);
                if (!n)
                    break;
                s.remove_prefix(n);
            }
            if (s.empty())
                remove(b);
            else
                b->s = s;
        } else if (b->kind == Block::Code && !b->fenced) {
            while (b->lines.size && onlyBlank(b->lines.last()))
                --b->lines.size;
        }
    }
    static void remove(Block* b)
    {
        (b->prev ? b->prev->next : b->parent->first) = b->next;
        (b->next ? b->next->prev : b->parent->last) = b->prev;
    }
    void closeUnmatched()
    {
        if (allClosed_)
            return;
        while (oldTip_ != lastMatched_) {
            Block* const parent = oldTip_->parent;
            finish(oldTip_);
            oldTip_ = parent;
        }
        allClosed_ = true;
    }
    Block* add(Block::Kind kind)
    {
        while (tip_->kind == Block::Bullets ? kind != Block::Item : !tip_->container() || kind == Block::Item)
            finish(tip_);
        Block* const b = a_.make<Block>();
        b->kind = kind;
        b->parent = tip_;
        b->prev = tip_->last;
        (tip_->last ? tip_->last->next : tip_->first) = b;
        tip_->last = b;
        return tip_ = b;
    }

    /// Adds the rest of the line to a block of code or HTML. Bun writes the space before the text as spaces.
    void addLine()
    {
        std::size_t i = offset_;
        int columns = column_;
        bool tabs = false;
        for (; i < line_.size() && isBlank(static_cast<unsigned char>(line_[i])); ++i) {
            tabs = tabs || line_[i] == '\t';
            columns += line_[i] == '\t' ? 4 - (columns & 3) : 1;
        }
        Text s = line_.substr(std::min(offset_, line_.size()));
        if (tabs) {
            const Text rest = line_.substr(i);
            const auto spaces = std::size_t(columns - column_);
            char* const made = static_cast<char*>(a_.take(spaces + rest.size()));
            std::memset(made, ' ', spaces);
            std::memcpy(made + spaces, rest.data(), rest.size());
            s = {made, spaces + rest.size()};
        }
        tip_->lines.push(a_, s);
    }

    /// Whether a block starts at the text of the line. `Whole`: it took the line; `Task`: an item of a task list, whose text follows.
    enum class Start { None, Container, Leaf, Task, Whole };
    Start start(Block* container)
    {
        const int c = charAt(text_);
        if (!indented_) {
            const Text s = line_.substr(text_);
            if (c == '>') {
                skipQuoteMark();
                closeUnmatched();
                add(Block::Quote);
                return Start::Container;
            }
            if (c == '#') {
                const std::size_t level = runOf(s, 0);
                if (level <= 6 && (o_.permissiveAtx || level == s.size() || isBlank(at(s, level)))) {
                    toText();
                    closeUnmatched();
                    Block* const b = add(Block::Heading);
                    b->level = int(level);
                    b->s = withoutClosing(s.substr(skipBlank(s, level)));
                    offset_ = line_.size();
                    return Start::Leaf;
                }
            } else if (c == '`' || c == '~') {
                const std::size_t size = runOf(s, 0);
                if (size >= 3 && (c == '~' || s.find('`', size) == Text::npos)) {
                    closeUnmatched();
                    Block* const b = add(Block::Code);
                    b->fenced = true;
                    b->fenceSize = int(size);
                    b->mark = c;
                    b->fenceOff = indent_;
                    b->s = trimBlank(s.substr(size));
                    return Start::Whole;
                }
            } else if (c == '<' && !o_.noHtmlBlocks) {
                const int kind = htmlStart(s);
                if (kind && (kind < 7 || (container->kind != Block::Para && !(!allClosed_ && !blank_ && tip_->kind == Block::Para)))) {
                    closeUnmatched();
                    add(Block::Html)->level = kind;
                    return Start::Leaf;
                }
            }
            if (container->kind == Block::Para) {
                if ((c == '=' || c == '-') && onlyBlank(s.substr(runOf(s, 0)))) {
                    closeUnmatched();
                    // Bun lets a definition before a setext heading replace an earlier one.
                    Text heading = join(a_, container->lines);
                    while (at(heading, 0) == '[') {
                        const std::size_t n = reference(heading, true);
                        if (!n)
                            break;
                        heading.remove_prefix(n);
                    }
                    if (!heading.empty()) {
                        container->kind = Block::Heading;
                        container->level = c == '=' ? 1 : 2;
                        container->s = heading;
                        offset_ = line_.size();
                        return Start::Leaf;
                    }
                    container->lines = {};
                }
                if (o_.tables && (c == '|' || c == ':' || c == '-') && container->lines.size && startTable(container, s))
                    return Start::Whole;
            }
            if ((c == '*' || c == '-' || c == '_') && isRule(s)) {
                closeUnmatched();
                add(Block::Rule);
                offset_ = line_.size();
                return Start::Leaf;
            }
        }
        if ((indent_ < 4 || o_.noIndentedCode) && (c == '*' || c == '+' || c == '-' || isDigit(c)))
            if (const Start r = startItem(container, c); r != Start::None)
                return r;
        if (indented_ && tip_->kind != Block::Para && !blank_) {
            advance(4, true);
            closeUnmatched();
            add(Block::Code);
            return Start::Leaf;
        }
        return Start::None;
    }

    /// The text of a heading without the marks after it.
    Text withoutClosing(Text s) const
    {
        const Text rest = md::trimEnd(s);
        std::size_t end = rest.size();
        while (end && rest[end - 1] == '#')
            --end;
        return trimBlank(end < rest.size() && (o_.permissiveAtx || end == 0 || isBlank(static_cast<unsigned char>(rest[end - 1]))) ? rest.substr(0, end) : s);
    }

    /// The cells of a row of a table: split at each bar that has no backslash, without the outer bars.
    List<Text> cellsOf(Text row)
    {
        Text s = trimBlank(row);
        List<Text> cells;
        if (s == "|")
            return cells;
        if (at(s, 0) == '|')
            s.remove_prefix(1);
        std::size_t from = 0;
        for (std::size_t i = 0; i < s.size(); ++i) {
            if (s[i] == '\\') {
                ++i;
            } else if (s[i] == '|') {
                cells.push(a_, trimBlank(s.substr(from, i - from)));
                from = i + 1;
            }
        }
        if (from < s.size() || cells.size == 0)
            cells.push(a_, trimBlank(s.substr(from)));
        return cells;
    }
    bool startTable(Block* para, Text s)
    {
        // An item of a list wins over the line below a head.
        if (!isTableRule(s) || (s[0] == '-' && isBlank(at(s, 1)) && !onlyBlank(s.substr(1))))
            return false;
        const List<Text> columns = cellsOf(s), head = cellsOf(para->lines.last());
        if (head.size != columns.size)
            return false;
        closeUnmatched();
        if (--para->lines.size == 0) {
            remove(para);
            tip_ = para->parent;
        } else {
            finish(para);
        }
        Block* const b = add(Block::Table);
        for (const Text x : columns) {
            const bool left = at(x, 0) == ':', right = !x.empty() && x.back() == ':';
            b->align.push(a_, left ? (right ? Center : Left) : right ? Right : None);
        }
        b->rows.push(a_, head);
        return true;
    }

    Start startItem(const Block* container, int c)
    {
        int size = 1, first = 0, mark = c;
        const bool ordered = isDigit(c);
        if (ordered) {
            std::size_t i = text_;
            for (; isDigit(charAt(i)) && i - text_ < 9; ++i)
                first = first * 10 + (line_[i] - '0');
            mark = charAt(i);
            if ((mark != '.' && mark != ')') || (container->kind == Block::Para && (i - text_ != 1 || first != 1)))
                return Start::None;
            size = int(i - text_) + 1;
        }
        const std::size_t after = text_ + std::size_t(size);
        if (after < line_.size() && !isBlank(charAt(after)))
            return Start::None;
        if (container->kind == Block::Para && onlyBlank(line_.substr(after)))
            return Start::None;
        const int markerOff = indent_;
        toText();
        advance(size, true);
        const int startColumn = column_;
        const std::size_t startOffset = offset_;
        do
            advance(1, true);
        while ((column_ - startColumn < 5 || o_.noIndentedCode) && isBlank(charAt(offset_)));
        const bool empty = offset_ >= line_.size();
        const int spaces = column_ - startColumn;
        int padding = size + spaces;
        if ((spaces >= 5 && !o_.noIndentedCode) || spaces < 1 || empty) {
            padding = size + 1;
            column_ = startColumn;
            offset_ = startOffset;
            partialTab_ = false;
            if (isBlank(charAt(offset_)))
                advance(1, true);
        }
        closeUnmatched();
        if (tip_->kind == Block::Bullets && tip_->ordered == ordered && tip_->mark == mark) {
            if (loosening_ && firstStart_)
                loosenList_ = tip_;
        } else {
            Block* const list = add(Block::Bullets);
            list->ordered = ordered;
            list->mark = mark;
            list->level = first;
        }
        Block* const item = add(Block::Item);
        item->markerOff = markerOff;
        item->padding = padding;
        item->startLine = lineNumber_;
        if (o_.tasklists && charAt(offset_) == '[' && !partialTab_) {
            const int x = charAt(offset_ + 1), end = charAt(offset_ + 3);
            if ((x == ' ' || x == 'x' || x == 'X') && charAt(offset_ + 2) == ']' && (end == -1 || isBlank(end))) {
                item->task = x != ' ';
                offset_ += 3;
                column_ += 3;
                findText();
                return Start::Task;
            }
        }
        return Start::Container;
    }

    /// Whether the open block `b` goes on in this line; the marks of a container are passed. `ended`: the line closed a fence.
    bool goesOn(Block* b, bool& emptyItem, bool& ended)
    {
        switch (b->kind) {
        case Block::Quote:
            if (indented_ || charAt(text_) != '>')
                return false;
            skipQuoteMark();
            return true;
        case Block::Item:
            if (blank_) {
                // An item that starts with two blank lines ends, but the blank line still loosens.
                if (!b->first && b->startLine == lineNumber_ - 1) {
                    emptyItem = true;
                    return false;
                }
                advance(std::min(indent_, b->markerOff + b->padding), true);
                return true;
            }
            if (indent_ < b->markerOff + b->padding)
                return false;
            advance(b->markerOff + b->padding, true);
            return true;
        case Block::Bullets: return true;
        case Block::Para: case Block::Table: return !blank_;
        case Block::Code:
            if (b->fenced) {
                if (indent_ <= 3 && charAt(text_) == b->mark) {
                    const Text s = line_.substr(text_);
                    const std::size_t size = runOf(s, 0);
                    if (size >= std::size_t(b->fenceSize) && onlyBlank(s.substr(size))) {
                        finish(b);
                        ended = true;
                        return true;
                    }
                }
                for (int i = b->fenceOff; i > 0 && isBlank(charAt(offset_)); --i)
                    advance(1, true);
                return true;
            }
            if (indent_ >= 4)
                advance(4, true);
            else if (blank_)
                toText();
            else
                return false;
            return true;
        case Block::Html: return !(blank_ && b->level >= 6);
        default: return false;
        }
    }

    void line(Text line)
    {
        line_ = line;
        offset_ = 0;
        column_ = 0;
        blank_ = false;
        partialTab_ = false;
        ++lineNumber_;
        oldTip_ = tip_;
        const bool wasHtml = tip_->kind == Block::Html;
        bool emptyItem = false, ended = false;
        Block* container = doc_;
        while (container->last && container->last->open) {
            container = container->last;
            findText();
            if (!goesOn(container, emptyItem, ended)) {
                container = container->parent;
                break;
            }
            if (ended) {
                loosening_ = false;
                return;
            }
        }
        allClosed_ = container == oldTip_;
        lastMatched_ = container;
        bool leaf = container->kind == Block::Code || container->kind == Block::Html, started = false;
        const auto holderOf = [](Block* b) {
            while (b->kind != Block::Item && b->kind != Block::Quote && b->kind != Block::Doc)
                b = b->parent;
            return b;
        };
        if (loosening_) {
            Block* const b = holderOf(container);
            loosenList_ = b->kind == Block::Item ? b->parent : nullptr;
            firstStart_ = true;
        }
        while (!leaf) {
            findText();
            if (blank_) {
                toText();
                break;
            }
            const Start r = start(container);
            firstStart_ = false;
            if (r == Start::None) {
                toText();
                break;
            }
            started = true;
            if (r == Start::Whole) {
                if (loosening_ && loosenList_)
                    loosenList_->tight = false;
                loosening_ = false;
                return;
            }
            container = tip_;
            if (r == Start::Task) {
                // The text after a task mark always starts a paragraph, so the next line can continue it.
                if (blank_) {
                    add(Block::Para)->lines.push(a_, Text("", 0));
                    loosening_ = false;
                    return;
                }
                break;
            }
            leaf = r == Start::Leaf;
        }
        const Text rest = line_.substr(std::min(offset_, line_.size()));
        if (!allClosed_ && !blank_ && tip_->kind == Block::Para) {
            tip_->lines.push(a_, rest);
            loosening_ = false;
            return;
        }
        if (loosening_ && !blank_ && loosenList_)
            loosenList_->tight = false;
        closeUnmatched();
        if (blank_) {
            // A blank line loosens a list when its innermost open container is an item of a list
            // and no block of code or HTML takes the line.
            Block* b = container;
            while (b->last && b->last->open && b->last->kind != Block::Quote)
                b = b->last;
            if (b->kind == Block::Code || b->kind == Block::Html || wasHtml) {
                loosening_ = false;
            } else {
                const bool inList = b->kind == Block::Bullets;
                loosening_ = (holderOf(b)->kind == Block::Item && !started) || emptyItem || inList;
            }
        } else {
            loosening_ = false;
        }
        switch (container->kind) {
        case Block::Code: addLine(); break;
        case Block::Html:
            addLine();
            if (container->level <= 5 && htmlEnds(rest, container->level))
                finish(container);
            break;
        case Block::Para: container->lines.push(a_, rest); break;
        case Block::Table: container->rows.push(a_, cellsOf(rest)); break;
        default:
            if (!blank_ && offset_ < line_.size()) {
                add(Block::Para);
                toText();
                tip_->lines.push(a_, line_.substr(offset_));
            }
        }
    }

    Document& d_;
    Arena& a_;
    const Options& o_;
    Block *doc_ = nullptr, *tip_ = nullptr, *oldTip_ = nullptr, *lastMatched_ = nullptr;
    Text line_;
    std::size_t offset_ = 0, text_ = 0;
    int column_ = 0, textColumn_ = 0, indent_ = 0, lineNumber_ = 0;
    bool allClosed_ = true, indented_ = false, blank_ = false, partialTab_ = false;
    bool loosening_ = false, firstStart_ = false;  ///< the last line was a blank one that loosens
    Block* loosenList_ = nullptr;
};

// ---- inlines ----

/// The characters that `Inlines` looks at.
constexpr auto kSpecial = [] {
    std::array<bool, 256> is{};
    for (const char c : Text("\\`<&[]*_\n\0!~:@.", 15))
        is[static_cast<unsigned char>(c)] = true;
    return is;
}();

class Inlines
{
public:
    Inlines(Document& document, Text source, const std::set<std::size_t>* banned)
        : d_(document), a_(document.arena), o_(document.options), auto_(o_.autoUrl || o_.autoWww || o_.autoEmail), s_(source), banned_(banned)
    {
        head_.kind = Node::Head;
        tail_ = &head_;
    }

    /// The first node of the text; where a permissive link proved wrong, the text is read again without it.
    static Node* read(Document& document, Text s)
    {
        std::set<std::size_t> banned;
        for (;;) {
            Inlines in(document, s, &banned);
            Node* const list = in.run();
            if (in.failed_.empty())
                return list;
            banned.insert(in.failed_.begin(), in.failed_.end());
        }
    }

private:
    struct Delimiter
    {
        int c;
        std::size_t n, all;
        Node* node;
        Delimiter *prev, *next;
        bool opens, closes;
    };
    struct Bracket
    {
        Node *node, *bang;
        Bracket* prev;
        Delimiter* before;
        std::size_t index;
        bool image, active, after;
    };
    /// A permissive link that needs a resolved mark at one side.
    struct Tentative
    {
        Node *node, *left, *right;
        bool needsRight;
        std::size_t end;
    };

    int charAt(std::size_t i) const { return at(s_, i); }
    Node* make(Node::Kind kind, Text s)
    {
        Node* const n = a_.make<Node>();
        n->kind = kind;
        n->s = s;
        return n;
    }
    Node* append(Node* n)
    {
        n->prev = tail_;
        tail_->next = n;
        return tail_ = n;
    }
    Node* append(Node::Kind kind, Text s) { return append(make(kind, s)); }
    void flush(std::size_t end)
    {
        if (end > from_)
            append(Node::Plain, s_.substr(from_, end - from_))->at = std::int64_t(from_);
    }
    /// Takes the nodes between two out, those with no text left dropped.
    Node* take(Node* after, Node* end)
    {
        Node *first = nullptr, *last = nullptr;
        for (Node* x = after->next; x != end; x = x->next) {
            if (x->kind == Node::Plain && x->s.empty())
                continue;
            x->prev = last;
            (last ? last->next : first) = x;
            last = x;
        }
        if (last)
            last->next = nullptr;
        after->next = end;
        (end ? end->prev : tail_) = after;
        return first;
    }

    void removeDelimiter(Delimiter* d)
    {
        if (d->prev)
            d->prev->next = d->next;
        (d->next ? d->next->prev : delimiters_) = d->prev;
    }
    void processEmphasis(Delimiter* bottom)
    {
        if (delimiters_ == bottom)
            return;
        Delimiter* bottoms[14];
        std::fill(std::begin(bottoms), std::end(bottoms), bottom);
        Delimiter* closer = delimiters_;
        while (closer && closer->prev != bottom)
            closer = closer->prev;
        while (closer) {
            if (!closer->closes) {
                closer = closer->next;
                continue;
            }
            const int c = closer->c;
            Delimiter*& lowest = bottoms[c == '~' ? 11 + closer->all : (c == '_' ? 6u : 0u) + (closer->opens ? 3u : 0u) + closer->all % 3];
            Delimiter* opener = closer->prev;
            bool found = false;
            for (; opener && opener != bottom && opener != lowest; opener = opener->prev) {
                if (opener->c != c || !opener->opens)
                    continue;
                found = c == '~' ? opener->all == closer->all
                                 : !((closer->opens || opener->closes) && closer->all % 3 != 0 && (opener->all + closer->all) % 3 == 0);
                if (found)
                    break;
            }
            Delimiter* const next = closer->next;
            if (!found) {
                lowest = closer->prev;
                if (!closer->opens)
                    removeDelimiter(closer);
                closer = next;
                continue;
            }
            const std::size_t used = c == '~' ? closer->n : closer->n >= 2 && opener->n >= 2 ? 2 : 1;
            opener->n -= used;
            closer->n -= used;
            Node *const left = opener->node, *const right = closer->node;
            left->s.remove_prefix(used);
            right->s.remove_prefix(used);
            left->use |= Node::Opened;
            right->use |= Node::Closed;
            Node* const node = make(c == '~' ? Node::Del : used == 1 ? Node::Em : Node::Strong, {});
            node->child = take(left, right);
            node->prev = left;
            node->next = right;
            left->next = right->prev = node;
            opener->next = closer;
            closer->prev = opener;
            if (opener->n == 0)
                removeDelimiter(opener);
            if (closer->n == 0) {
                removeDelimiter(closer);
                closer = next;
            }
        }
        delimiters_ = bottom;
        if (bottom)
            bottom->next = nullptr;
    }

    bool isPunct(char32_t c) const { return c < 0x80 ? isAsciiPunct(int(c)) : d_.characters.isPunctuation(c); }
    void delimiterRun(int c)
    {
        const std::size_t size = runOf(s_, pos_), end = pos_ + size;
        if (c == '~' && size > 2) {
            pos_ = end;
            return;
        }
        const char32_t left = pos_ > 0 ? before(s_, pos_) : U'\n', right = end < s_.size() ? after(s_, end) : U'\n';
        const bool spaceRight = isWhitespace(right), spaceLeft = isWhitespace(left), punctRight = isPunct(right), punctLeft = isPunct(left);
        const bool opens = !spaceRight && (!punctRight || spaceLeft || punctLeft), closes = !spaceLeft && (!punctLeft || spaceRight || punctRight);
        flush(pos_);
        Node* const node = append(Node::Plain, s_.substr(pos_, size));
        node->at = std::int64_t(pos_);
        if (pending_ != kNone && tentative_[pending_].end == pos_)
            tentative_[pending_].right = node;
        const bool canOpen = opens && (c != '_' || !closes || punctLeft), canClose = closes && (c != '_' || !opens || punctRight);
        if (canOpen || canClose) {
            auto* const d = static_cast<Delimiter*>(a_.take(sizeof(Delimiter)));
            *d = {c, size, size, node, delimiters_, nullptr, canOpen, canClose};
            if (delimiters_)
                delimiters_->next = d;
            delimiters_ = d;
        }
        pos_ = from_ = end;
    }

    /// Bun makes no permissive link inside a link or an image.
    void unlink(const Node* list)
    {
        for (; list; list = list->next) {
            if (list->use == Node::Permissive)
                failed_.push_back(std::size_t(list->at));
            else if (list->child)
                unlink(list->child);
        }
    }
    /// The node of `[`, after one of `!` for an image: it may open a link.
    void openBracket(std::size_t index, bool image)
    {
        flush(pos_);
        Node* const bang = image ? append(Node::Plain, "!") : nullptr;
        Node* const node = append(Node::Plain, "[");
        if (brackets_)
            brackets_->after = true;
        auto* const b = static_cast<Bracket*>(a_.take(sizeof(Bracket)));
        *b = {node, bang, brackets_, delimiters_, index, image, true, false};
        brackets_ = b;
        pos_ = from_ = index + 1;
    }
    /// `(destination "title")` at `p`: where it ends, or 0.
    std::size_t tailAt(std::size_t p, Reference& out) const
    {
        if (charAt(p) != '(')
            return 0;
        p = spaceAndLine(s_, p + 1);
        const Part destination = destinationAt(s_, p);
        if (!destination.end)
            return 0;
        p = destination.end;
        Part title;
        if (const std::size_t q = spaceAndLine(s_, p); q > p) {
            title = titleAt(s_, q);
            p = title.end ? spaceAndLine(s_, title.end) : q;
        }
        if (charAt(p) != ')')
            return 0;
        out = {destination.text, title.text, title.end != 0, false};
        return p + 1;
    }
    const Reference* referenceOf(Text label) const
    {
        if (d_.references.empty())
            return nullptr;
        const auto found = d_.references.find(normalized(label, d_.characters));
        return found == d_.references.end() ? nullptr : &found->second;
    }
    void closeBracket()
    {
        Bracket* const opener = brackets_;
        if (!opener || !opener->active) {
            if (opener)
                brackets_ = opener->prev;
            ++pos_;
            return;
        }
        const std::size_t start = pos_ + 1;
        Reference own;
        const Reference* found = &own;
        std::size_t end = tailAt(start, own);
        if (!end) {
            // Bun makes no shortcut link before a '[' that starts no label.
            const bool next = charAt(start) == '[';
            const std::size_t label = next ? labelAt(s_, start) : 0;
            found = label > 2                                      ? referenceOf(s_.substr(start, label))
                    : !opener->after && (!next || label == 2) ? referenceOf(s_.substr(opener->index, start - opener->index))
                                                              : nullptr;
            end = start + label;
        }
        brackets_ = opener->prev;
        if (!found) {
            ++pos_;
            return;
        }
        flush(pos_);
        processEmphasis(opener->before);
        Node* const node = opener->node;
        node->child = take(node, nullptr);
        if (auto_)
            unlink(node->child);
        node->kind = opener->image ? Node::Image : Node::Link;
        if (opener->image)
            opener->bang->s = {};
        node->s = found->destination;
        node->title = found->title;
        node->titled = found->titled;
        if (!opener->image)
            for (Bracket* b = brackets_; b; b = b->prev)
                if (!b->image)
                    b->active = false;
        pos_ = from_ = end;
    }
    /// `[[target]]` or `[[target|label]]` at the position; false when there is none.
    bool wikiLink(bool bang)
    {
        int depth = 0;
        std::size_t i = pos_ + 2, bar = 0;
        for (; i < s_.size(); ++i) {
            const char c = s_[i];
            if (c == '[') {
                ++depth;
            } else if (c == ']') {
                if (depth == 0)
                    break;
                --depth;
            } else if (c == '|' && !bar && depth == 0) {
                bar = i;
            }
        }
        if (charAt(i) != ']' || charAt(i + 1) != ']')
            return false;
        const Text target = s_.substr(pos_ + 2, (bar ? bar : i) - pos_ - 2);
        std::size_t units = 0;
        for (const char c : target) {
            if (c == '\n')
                return false;
            units += (static_cast<unsigned char>(c) & 0xC0) != 0x80;
            units += static_cast<unsigned char>(c) >= 0xF0;
        }
        if (units > 100)
            return false;
        // An image with a link's tail after ']]' wins over the wiki link.
        if (Reference tail; bang && (tailAt(i + 2, tail) || (labelAt(s_, i + 2) > 2 && referenceOf(s_.substr(i + 2, labelAt(s_, i + 2))))))
            return false;
        if (bang) {
            flush(pos_ - 1);
            append(Node::Plain, "!");
        } else {
            flush(pos_);
        }
        Node* const node = append(Node::Wiki, target);
        node->child = read(d_, bar ? s_.substr(bar + 1, i - bar - 1) : target);
        pos_ = from_ = i + 2;
        return true;
    }

    void lineBreak()
    {
        std::size_t e = pos_;
        while (e > from_ && s_[e - 1] == ' ')
            --e;
        const bool hard = pos_ - e >= 2;
        while (hard && e > from_ && isBlank(static_cast<unsigned char>(s_[e - 1])))
            --e;
        flush(hard ? e : pos_);
        append(hard ? Node::Break : Node::SoftBreak, {});
        pos_ = from_ = skipBlank(s_, pos_ + 1);
    }
    void backslash()
    {
        const int c = charAt(pos_ + 1);
        if (c == '\n') {
            flush(pos_);
            append(Node::Break, {});
            pos_ = from_ = skipBlank(s_, pos_ + 2);
        } else if (isAsciiPunct(c)) {
            flush(pos_);
            append(Node::Plain, s_.substr(pos_ + 1, 1));
            pos_ += 2;
            from_ = pos_;
        } else {
            ++pos_;
        }
    }
    void code()
    {
        const std::size_t size = runOf(s_, pos_), start = pos_ + size;
        std::size_t found = Text::npos;
        if (std::find(noCloser_.begin(), noCloser_.end(), size) == noCloser_.end()) {
            for (std::size_t i = start; (i = s_.find('`', i)) != Text::npos;) {
                const std::size_t n = runOf(s_, i);
                if (n == size) {
                    found = i;
                    break;
                }
                i += n;
            }
            if (found == Text::npos)
                noCloser_.push_back(size);
        }
        flush(pos_);
        if (found == Text::npos) {
            append(Node::Plain, s_.substr(pos_, size));
            pos_ = from_ = start;
            return;
        }
        Text code = s_.substr(start, found - start);
        const auto space = [](char c) { return c == ' ' || c == '\n'; };
        if (space(code.front()) && space(code.back()) && !std::all_of(code.begin(), code.end(), space))
            code = code.substr(1, code.size() - 2);
        append(Node::Code, code);
        pos_ = from_ = found + size;
    }
    /// `<https://...>` and `<name@host>`: where they end, or 0.
    std::size_t autolinkEnd() const
    {
        std::size_t i = pos_ + 1;
        if (!isLetter(charAt(i)))
            return 0;
        while (isAlnum(charAt(i)) || charAt(i) == '.' || charAt(i) == '+' || charAt(i) == '-')
            ++i;
        if (charAt(i) != ':' || i - pos_ - 1 < 2 || i - pos_ - 1 > 32)
            return 0;
        for (int c; (c = charAt(i)) > 32 && c != '<' && c != '>';)
            ++i;
        return charAt(i) == '>' ? i + 1 : 0;
    }
    std::size_t mailEnd() const
    {
        std::size_t i = pos_ + 1;
        while (isAlnum(charAt(i)) || (i < s_.size() && Text(".!#$%&'*+/=?^_`{|}~-").find(s_[i]) != Text::npos))
            ++i;
        if (i == pos_ + 1 || charAt(i) != '@')
            return 0;
        do {
            const std::size_t from = ++i;
            while (isAlnum(charAt(i)) || charAt(i) == '-')
                ++i;
            if (i == from || i - from > 63 || s_[from] == '-' || s_[i - 1] == '-')
                return 0;
        } while (charAt(i) == '.');
        return charAt(i) == '>' ? i + 1 : 0;
    }
    std::size_t htmlEnd() const
    {
        if (charAt(pos_ + 1) != '!' && charAt(pos_ + 1) != '?')
            return tagEnd(s_, pos_, true);
        const auto upTo = [&](std::size_t from, Text what) {
            const std::size_t p = s_.find(what, from);
            return p == Text::npos ? 0 : p + what.size();
        };
        const Text s = s_.substr(pos_);
        if (s[1] == '?')
            return upTo(pos_ + 2, "?>");
        if (s.substr(0, 5) == "<!-->")
            return pos_ + 5;
        if (s.substr(0, 6) == "<!--->")
            return pos_ + 6;
        if (s.substr(0, 4) == "<!--")
            return upTo(pos_ + 4, "-->");
        if (isLetter(at(s, 2)))
            return upTo(pos_ + 3, ">");
        return s.substr(0, 9) == "<![CDATA[" ? upTo(pos_ + 9, "]]>") : 0;
    }
    void angle()
    {
        std::size_t end = 0;
        Node* node = nullptr;
        if (o_.noHtmlSpans) {
            ++pos_;
            return;
        }
        if ((end = autolinkEnd())) {
            flush(pos_);
            node = append(Node::Link, s_.substr(pos_ + 1, end - pos_ - 2));
        } else if ((end = htmlEnd())) {
            flush(pos_);
            append(Node::Html, s_.substr(pos_, end - pos_));
        } else if ((end = mailEnd())) {
            flush(pos_);
            node = append(Node::Link, s_.substr(pos_ + 1, end - pos_ - 2));
            node->before = "mailto:";
        } else {
            ++pos_;
            return;
        }
        if (node) {
            node->child = make(Node::Plain, node->s);
            node->use = Node::Automatic;
        }
        pos_ = from_ = end;
    }
    void reference()
    {
        std::string text;
        const std::size_t end = entityAt(s_, pos_, text);
        if (!end) {
            ++pos_;
            return;
        }
        flush(pos_);
        char* const kept = static_cast<char*>(a_.take(text.size()));
        std::memcpy(kept, text.data(), text.size());
        append(Node::Plain, {kept, text.size()});
        pos_ = from_ = end;
    }
    /// A link in the text at ':' (a URL), '.' (www) or '@' (mail). The rules are those of md4c.
    bool permissive(int c);

    Node* run()
    {
        const std::size_t n = s_.size();
        for (;;) {
            while (pos_ < n && !kSpecial[static_cast<unsigned char>(s_[pos_])])
                ++pos_;
            if (pos_ >= n)
                break;
            const int c = static_cast<unsigned char>(s_[pos_]);
            switch (c) {
            case '\n': lineBreak(); break;
            case '\\': backslash(); break;
            case '`': code(); break;
            case '<': angle(); break;
            case '&': reference(); break;
            case '~':
                if (!o_.strikethrough) {
                    ++pos_;
                    break;
                }
                [[fallthrough]];
            case '*': case '_': delimiterRun(c); break;
            case '[':
                if (!(o_.wikiLinks && charAt(pos_ + 1) == '[' && wikiLink(false)))
                    openBracket(pos_, false);
                break;
            case '!':
                if (charAt(pos_ + 1) != '[') {
                    ++pos_;
                } else if (o_.wikiLinks && charAt(pos_ + 2) == '[') {
                    ++pos_;
                    if (!wikiLink(true)) {
                        --pos_;
                        openBracket(pos_ + 1, true);
                    }
                } else {
                    openBracket(pos_ + 1, true);
                }
                break;
            case ']': closeBracket(); break;
            case '\0':
                flush(pos_);
                append(Node::Nul, {});
                from_ = ++pos_;
                break;
            default:
                if (!auto_ || !permissive(c))
                    ++pos_;
            }
        }
        flush(n);
        processEmphasis(nullptr);
        for (const Tentative& t : tentative_)
            if ((t.left && t.left->use == 0) || (t.needsRight && (!t.right || t.right->use == 0)))
                failed_.push_back(std::size_t(t.node->at));
        return take(&head_, nullptr);
    }

    static constexpr std::size_t kNone = std::size_t(-1);
    Document& d_;
    Arena& a_;
    const Options& o_;
    const bool auto_;
    const Text s_;
    std::size_t pos_ = 0, from_ = 0;  ///< where it reads; where the text that has no node yet starts
    Node head_;
    Node* tail_;
    Delimiter* delimiters_ = nullptr;
    Bracket* brackets_ = nullptr;
    std::vector<std::size_t> noCloser_;  ///< sizes of runs of backticks that nothing closes
    std::vector<Tentative> tentative_;
    std::size_t pending_ = kNone;  ///< the tentative link that waits for the run of delimiters after it
    const std::set<std::size_t>* banned_;
    std::vector<std::size_t> failed_;  ///< where a permissive link proved wrong
};

bool Inlines::permissive(int c)
{
    if (banned_->count(pos_))
        return false;
    const std::size_t lineBreak = pos_ ? s_.rfind('\n', pos_ - 1) : Text::npos;
    const std::size_t lineBegin = skipBlank(s_, lineBreak == Text::npos ? 0 : lineBreak + 1);
    const std::size_t lineEnds = std::min(s_.find('\n', pos_), s_.size());
    std::size_t begin = pos_, end = pos_ + 1;
    const char* prefix = "";
    if (c == ':') {
        if (!o_.autoUrl || charAt(pos_ + 1) != '/' || charAt(pos_ + 2) != '/')
            return false;
        const auto scheme = [&](Text name) { return pos_ >= name.size() && startsFolded(s_, pos_ - name.size(), name); };
        const std::size_t size = scheme("https") ? 5 : scheme("http") ? 4 : scheme("ftp") ? 3 : 0;
        if (!size)
            return false;
        begin = pos_ - size;
        end = pos_ + 3;
    } else if (c == '.') {
        if (!o_.autoWww || pos_ < 3 || s_.substr(pos_ - 3, 3) != "www")
            return false;
        begin = pos_ - 3;
        prefix = "http://";
    } else {
        if (!o_.autoEmail)
            return false;
        while (begin > lineBegin) {
            if (isAlnum(charAt(begin - 1)))
                --begin;
            else if (begin >= lineBegin + 2 && isAlnum(charAt(begin - 2)) && Text(".-_+").find(s_[begin - 1]) != Text::npos && isAlnum(charAt(begin)))
                --begin;
            else
                break;
        }
        if (begin == pos_)
            return false;
        prefix = "mailto:";
    }
    if (begin < lineBegin)
        return false;
    Node* left = nullptr;
    if (begin > lineBegin) {
        const int b = charAt(begin - 1);
        if (b == '*' || b == '_' || b == '~') {
            // Only a run of delimiters that ends just before the link can make its left side valid.
            Node* d = tail_;
            while (d != &head_ && d->at >= std::int64_t(begin))
                d = d->prev;
            if (d == &head_ || d->kind != Node::Plain || d->at < 0 || std::size_t(d->at) + d->s.size() != begin || begin > from_)
                return false;
            left = d;
        } else if (!isAsciiSpace(b) && b != '(' && b != '{' && b != '[') {
            return false;
        }
    }
    // The host, the path, the query and the fragment: what starts each, what goes into it, and what its components end with.
    static constexpr struct { char start; Text allowed; char ends; } kParts[] = {{0, ".-_", '.'}, {'/', "/.-_+%*~", '/'}, {'?', "&.-+_=()%*~", '&'}, {'#', ".-+_%*~", 0}};
    for (int i = 0; i < 4; ++i) {
        const auto& part = kParts[i];
        const auto allowed = [&](int d) { return d > 0 && part.allowed.find(char(d)) != Text::npos; };
        int components = 0, open = 0;
        if (part.start) {
            if (end >= lineEnds || s_[end] != part.start || (i >= 2 && (end + 1 >= lineEnds || !isAlnum(charAt(end + 1)))))
                continue;
            ++end;
        }
        while (end < lineEnds) {
            const int d = charAt(end);
            if (isAlnum(d)) {
                components = std::max(components, 1);
                ++end;
                continue;
            }
            if (std::string unused; d == '&' && entityAt(s_, end, unused))
                break;
            const int last = end > lineBegin ? charAt(end - 1) : -1, next = end + 1 < lineEnds ? charAt(end + 1) : -1;
            if (!allowed(d) || !(isAlnum(last) || last == ')' || allowed(last) || d == '(') || !(isAlnum(next) || next == '(' || allowed(next) || d == ')'))
                break;
            if (d == part.ends)
                ++components;
            if (d == '(') {
                ++open;
            } else if (d == ')') {
                if (open <= 0)
                    break;
                --open;
            }
            ++end;
        }
        if (i == 1 && end < lineEnds && s_[end] == '/')
            ++end;
        if (components < (i == 0 ? (c == '.' ? 1 : 2) : i == 1 ? 0 : 1))
            return false;
        if (c == '@')
            break;
    }
    bool needsRight = false;
    if (end < lineEnds) {
        const int d = charAt(end);
        // A run of delimiters that the link cuts in two is never a resolved mark.
        if (d == '*' || d == '_' || d == '~') {
            if (charAt(end - 1) == d)
                return false;
            needsRight = true;
        } else if (!isAsciiSpace(d) && (d == 0 || Text(")}].!?,;&<").find(char(d)) == Text::npos)) {
            return false;
        }
    }
    // Bun leaves text that is already written (before a '_' in the name of a mail address) in place.
    flush(begin);
    const Text text = s_.substr(begin, end - begin);
    Node* const node = append(Node::Link, text);
    node->child = make(Node::Plain, text);
    node->before = prefix;
    node->use = Node::Permissive;
    node->at = std::int64_t(pos_);
    if (left || needsRight) {
        tentative_.push_back({node, left, nullptr, needsRight, end});
        if (needsRight)
            pending_ = tentative_.size() - 1;
    }
    pos_ = from_ = end;
    return true;
}

// ---- HTML ----

constexpr auto kHtmlSpecial = [] {
    std::array<bool, 256> is{};
    for (const char c : Text("&<>\""))
        is[static_cast<unsigned char>(c)] = true;
    return is;
}();
void putEscaped(Out& out, Text s)
{
    std::size_t from = 0, i = 0;
    for (;;) {
#if defined(__ARM_NEON)
        for (; i + 16 <= s.size(); i += 16) {
            const uint8x16_t v = vld1q_u8(reinterpret_cast<const std::uint8_t*>(s.data() + i));
            const uint8x16_t hit = vorrq_u8(vorrq_u8(vceqq_u8(v, vdupq_n_u8('&')), vceqq_u8(v, vdupq_n_u8('"'))), vceqq_u8(vorrq_u8(v, vdupq_n_u8(2)), vdupq_n_u8('>')));
            if (vmaxvq_u8(hit))
                break;
        }
#endif
        while (i < s.size() && !kHtmlSpecial[static_cast<unsigned char>(s[i])])
            ++i;
        if (i > from)
            out.add(s.substr(from, i - from));
        if (i >= s.size())
            return;
        switch (s[i]) {
        case '&': out.add("&amp;"); break;
        case '<': out.add("&lt;"); break;
        case '>': out.add("&gt;"); break;
        default: out.add("&quot;");
        }
        from = ++i;
    }
}
void putUrl(Out& out, Text s)
{
    for (const char ch : s) {
        const int c = static_cast<unsigned char>(ch);
        if (c == '&') {
            out.add("&amp;");
        } else if (c == '\'') {
            out.add("&#x27;");
        } else if (isAlnum(c) || (c < 0x80 && isAsciiPunct(c) && c != '"' && c != '<' && c != '>' && c != '[' && c != '\\' && c != ']' && c != '^' && c != '`' &&
                                  c != '{' && c != '|' && c != '}')) {
            out.add(ch);
        } else {
            out.add('%');
            out.add("0123456789ABCDEF"[c >> 4]);
            out.add("0123456789ABCDEF"[c & 15]);
        }
    }
}
constexpr Text kFilteredTags[] = {"title", "textarea", "style", "xmp", "iframe", "noembed", "noframes", "script", "plaintext"};

class HtmlWriter
{
public:
    HtmlWriter(Document& document, Out& out) : d_(document), o_(document.options), out_(out) {}

    void block(const Block& b, bool tight)
    {
        switch (b.kind) {
        case Block::Para:
            if (tight) {
                inlines(d_.inlines(md::trimEnd(b.s)));
                open_ = true;
                break;
            }
            newLine();
            out_.add("<p>");
            inlines(d_.inlines(md::trimEnd(b.s)));
            out_.add("</p>\n");
            break;
        case Block::Heading: {
            const Node* const list = d_.inlines(md::trimEnd(b.s));
            const char level = char('0' + b.level);
            newLine();
            out_.add("<h");
            out_.add(level);
            if (o_.headingIds) {
                const std::string id = slugs_.of(list);
                out_.add(" id=\"");
                out_.add(Text(id));
                out_.add("\">");
                if (o_.headingLinks) {
                    out_.add("<a href=\"#");
                    out_.add(Text(id));
                    out_.add("\">");
                }
            } else {
                out_.add('>');
            }
            inlines(list);
            if (o_.headingIds && o_.headingLinks)
                out_.add("</a>");
            out_.add("</h");
            out_.add(level);
            out_.add(">\n");
            break;
        }
        case Block::Code: {
            newLine();
            const Text lang = unescaped(language(b.s), kept_);
            if (lang.empty()) {
                out_.add("<pre><code>");
            } else {
                out_.add("<pre><code class=\"language-");
                putEscaped(out_, lang);
                out_.add("\">");
            }
            for (const Text l : b.lines) {
                putEscaped(out_, l);
                out_.add('\n');
            }
            out_.add("</code></pre>\n");
            break;
        }
        case Block::Html:
            newLine();
            raw(join(d_.arena, b.lines));
            out_.add('\n');
            break;
        case Block::Rule:
            newLine();
            out_.add("<hr />\n");
            break;
        case Block::Quote:
            newLine();
            out_.add("<blockquote>\n");
            for (const Block* c = b.first; c; c = c->next)
                block(*c, false);
            newLine();
            out_.add("</blockquote>\n");
            break;
        case Block::Bullets:
            newLine();
            if (!b.ordered) {
                out_.add("<ul>\n");
            } else if (b.level == 1) {
                out_.add("<ol>\n");
            } else {
                out_.add("<ol start=\"");
                out_.add(Text(std::to_string(b.level)));
                out_.add("\">\n");
            }
            for (const Block* item = b.first; item; item = item->next) {
                if (item->task < 0) {
                    out_.add("<li>");
                } else {
                    out_.add("<li class=\"task-list-item\"><input type=\"checkbox\" class=\"task-list-item-checkbox\" disabled");
                    out_.add(item->task ? Text(" checked>") : Text(">"));
                }
                open_ = true;
                for (const Block* c = item->first; c; c = c->next)
                    block(*c, b.tight);
                out_.add("</li>\n");
                open_ = false;
            }
            out_.add(b.ordered ? Text("</ol>\n") : Text("</ul>\n"));
            break;
        case Block::Table:
            newLine();
            out_.add("<table>\n<thead>\n");
            row(b.rows[0], b.align, "th");
            out_.add("</thead>\n");
            if (b.rows.size > 1) {
                out_.add("<tbody>\n");
                for (std::uint32_t i = 1; i < b.rows.size; ++i)
                    row(b.rows[i], b.align, "td");
                out_.add("</tbody>\n");
            }
            out_.add("</table>\n");
            break;
        default: break;
        }
    }

private:
    void newLine()
    {
        if (open_)
            out_.add('\n');
        open_ = false;
    }
    void raw(Text s)
    {
        if (!o_.tagFilter) {
            out_.add(s);
            return;
        }
        for (std::size_t i = 0; i < s.size(); ++i) {
            if (s[i] == '<') {
                const std::size_t from = i + (at(s, i + 1) == '/' ? 2 : 1);
                const bool filtered = std::any_of(std::begin(kFilteredTags), std::end(kFilteredTags), [&](Text tag) {
                    const int d = at(s, from + tag.size());
                    return startsFolded(s, from, tag) && (d == -1 || d == '/' || d == '>' || isAsciiSpace(d));
                });
                if (filtered) {
                    out_.add("&lt;");
                    continue;
                }
            }
            out_.add(s[i]);
        }
    }
    void title(const Node& x)
    {
        if (!x.titled)
            return;
        out_.add(" title=\"");
        putEscaped(out_, unescaped(x.title, kept_));
        out_.add('"');
    }
    void inlines(const Node* x)
    {
        for (; x; x = x->next) {
            switch (x->kind) {
            case Node::Plain: putEscaped(out_, x->s); break;
            case Node::Code:
                out_.add("<code>");
                for (Text s = x->s;;) {
                    const std::size_t end = s.find('\n');
                    putEscaped(out_, s.substr(0, end));
                    if (end == Text::npos)
                        break;
                    out_.add(' ');
                    s.remove_prefix(end + 1);
                }
                out_.add("</code>");
                break;
            case Node::Html: raw(x->s); break;
            case Node::Break: out_.add("<br />\n"); break;
            case Node::SoftBreak: out_.add('\n'); break;
            case Node::Em:
                out_.add("<em>");
                inlines(x->child);
                out_.add("</em>");
                break;
            case Node::Strong:
                out_.add("<strong>");
                inlines(x->child);
                out_.add("</strong>");
                break;
            case Node::Del:
                out_.add("<del>");
                inlines(x->child);
                out_.add("</del>");
                break;
            case Node::Link:
                out_.add("<a href=\"");
                putUrl(out_, x->before);
                putUrl(out_, x->use ? x->s : unescaped(x->s, kept_));
                out_.add('"');
                title(*x);
                out_.add('>');
                inlines(x->child);
                out_.add("</a>");
                break;
            case Node::Image: {
                out_.add("<img src=\"");
                putUrl(out_, unescaped(x->s, kept_));
                out_.add("\" alt=\"");
                std::string alt;
                plainText(x->child, false, ' ', alt);
                putEscaped(out_, alt);
                out_.add('"');
                title(*x);
                out_.add(" />");
                break;
            }
            case Node::Wiki:
                out_.add("<x-wikilink data-target=\"");
                putEscaped(out_, x->s);
                out_.add("\">");
                inlines(x->child);
                out_.add("</x-wikilink>");
                break;
            case Node::Nul: out_.add(kReplacement); break;
            default: break;
            }
        }
    }
    void row(const List<Text>& cells, const List<std::uint8_t>& align, Text tag)
    {
        out_.add("<tr>");
        for (std::uint32_t i = 0; i < align.size; ++i) {
            out_.add('<');
            out_.add(tag);
            switch (align[i]) {
            case Left: out_.add(" align=\"left\""); break;
            case Right: out_.add(" align=\"right\""); break;
            case Center: out_.add(" align=\"center\""); break;
            default: break;
            }
            out_.add('>');
            if (i < cells.size && !cells[i].empty())
                inlines(d_.cell(cells[i]));
            out_.add("</");
            out_.add(tag);
            out_.add('>');
        }
        out_.add("</tr>\n");
    }

    Document& d_;
    const Options& o_;
    Out& out_;
    Slugs slugs_;
    std::string kept_;
    bool open_ = false;  ///< the output does not end with a line break
};

// ---- the events ----

class Teller
{
public:
    Teller(Document& document, Events& to) : d_(document), to_(to) {}

    void block(const Block& b)
    {
        to_.number(b.kind);
        switch (b.kind) {
        case Block::Para: all(d_.inlines(md::trimEnd(b.s))); break;
        case Block::Heading: {
            const Node* const list = d_.inlines(md::trimEnd(b.s));
            to_.number(b.level);
            if (d_.options.headingIds)
                to_.text(slugs_.of(list));
            else
                to_.nothing();
            all(list);
            break;
        }
        case Block::Code: to_.text(language(b.s)); [[fallthrough]];
        case Block::Html:
            to_.number(int(b.lines.size));
            for (const Text l : b.lines)
                to_.text(l);
            break;
        case Block::Bullets:
            to_.number(b.ordered);
            to_.number(b.level);
            to_.number(b.tight);
            children(b);
            break;
        case Block::Item:
            to_.number(b.task);
            children(b);
            break;
        case Block::Quote: children(b); break;
        case Block::Table:
            to_.number(int(b.align.size));
            for (const std::uint8_t a : b.align)
                to_.number(a);
            to_.number(int(b.rows.size));
            for (const List<Text>& row : b.rows)
                for (std::uint32_t i = 0; i < b.align.size; ++i)
                    all(i < row.size && !row[i].empty() ? d_.cell(row[i]) : nullptr);
            break;
        default: break;
        }
    }
    void children(const Block& b)
    {
        for (const Block* c = b.first; c; c = c->next)
            block(*c);
        to_.number(0);
    }

private:
    void all(const Node* list)
    {
        inlines(list);
        to_.number(0);
    }
    void inlines(const Node* x)
    {
        for (; x; x = x->next) {
            if (x->kind == Node::Plain) {
                to_.text(x->s);
                continue;
            }
            to_.number(16 + x->kind);
            switch (x->kind) {
            case Node::Code: case Node::Html: to_.text(x->s); break;
            case Node::Image: case Node::Link:
                to_.text(x->s);
                if (x->titled)
                    to_.text(x->title);
                else
                    to_.nothing();
                if (x->kind == Node::Image) {
                    std::string alt;
                    plainText(x->child, false, '\n', alt);
                    to_.text(alt);
                }
                all(x->child);
                break;
            case Node::Wiki: to_.text(x->s); [[fallthrough]];
            case Node::Em: case Node::Strong: case Node::Del: all(x->child); break;
            default: break;
            }
        }
    }

    Document& d_;
    Events& to_;
    Slugs slugs_;
};

}  // namespace

Arena::Arena()
{
    if (!kept.first)
        kept = {std::unique_ptr<char[]>(new char[kPart]), kPart};
    at_ = kept.first.get();
    left_ = kept.second;
    parts_.push_back(std::move(kept));
}
Arena::~Arena()
{
    if (parts_.back().second <= kKept)
        kept = std::move(parts_.back());
}
void Arena::grow(std::size_t bytes)
{
    left_ = std::max(bytes, 2 * parts_.back().second);
    parts_.emplace_back(std::unique_ptr<char[]>(new char[left_]), left_);
    at_ = parts_.back().first.get();
}

void Out::grow(std::size_t more)
{
    const std::size_t used = std::size_t(at_ - data_.get()), room = std::max(2 * std::size_t(end_ - data_.get()), used + more);
    std::unique_ptr<char[]> next(new char[room]);
    std::memcpy(next.get(), data_.get(), used);
    data_ = std::move(next);
    at_ = data_.get() + used;
    end_ = data_.get() + room;
}

Document::Document(Text source, const Options& options, Characters& characters) : options(options), characters(characters)
{
    root_ = Blocks(*this).read(source);
}
Node* Document::inlines(Text s) { return Inlines::read(*this, s); }
Node* Document::cell(Text s)
{
    if (s.find("\\|") != Text::npos) {
        char* const made = static_cast<char*>(arena.take(s.size()));
        char* to = made;
        for (std::size_t i = 0; i < s.size(); ++i)
            if (s[i] != '\\' || at(s, i + 1) != '|')
                *to++ = s[i];
        s = {made, std::size_t(to - made)};
    }
    return inlines(s);
}

Text trimEnd(Text s)
{
    std::size_t n = s.size();
    while (n && isBlank(static_cast<unsigned char>(s[n - 1])))
        --n;
    return s.substr(0, n);
}
Text language(Text info)
{
    std::size_t n = 0;
    while (n < info.size() && !isBlank(static_cast<unsigned char>(info[n])))
        ++n;
    return info.substr(0, n);
}
void plainText(const Node* x, bool forSlug, char brk, std::string& out)
{
    for (; x; x = x->next) {
        switch (x->kind) {
        case Node::Plain: out += x->s; break;
        case Node::Code:
            for (const char c : x->s)
                out += c == '\n' && !forSlug && brk == ' ' ? ' ' : c;
            break;
        case Node::SoftBreak: case Node::Break: out += brk; break;
        case Node::Html:
            if (!forSlug)
                out += x->s;
            break;
        case Node::Nul: out += kReplacement; break;
        default: plainText(x->child, forSlug, brk, out);
        }
    }
}
/// ASCII letters and digits in lower case, runs of spaces and '-' as one '-', every other character dropped; an id that comes
/// again gets '-1', '-2' and so on.
std::string Slugs::of(const Node* list)
{
    std::string text, id;
    plainText(list, true, ' ', text);
    bool dash = false;
    for (const char ch : text) {
        const int c = static_cast<unsigned char>(ch);
        if (isAlnum(c)) {
            if (dash && !id.empty())
                id += '-';
            dash = false;
            id += char(lower(c));
        } else if (c == ' ' || c == '-') {
            dash = true;
        }
    }
    const int count = seen_[id]++;
    return count ? id + '-' + std::to_string(count) : id;
}

void writeHtml(Document& document, Out& out)
{
    HtmlWriter writer(document, out);
    for (const Block* b = document.blocks().first; b; b = b->next)
        writer.block(*b, false);
}
void tell(Document& document, Events& events) { Teller(document, events).children(document.blocks()); }

}  // namespace pechka::md
