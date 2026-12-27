// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "html_rewriter.hpp"

#include <algorithm>
#include <array>
#include <cstring>

#include "text_codec.hpp"

namespace pechka::html {

namespace {

constexpr std::size_t npos = std::string::npos;

enum CharClass : std::uint8_t { kWhite = 1, kSlash = 2, kGreater = 4, kEqual = 8 };
constexpr std::array<std::uint8_t, 256> kClasses = [] {
    std::array<std::uint8_t, 256> t{};
    for (const char c : {' ', '\n', '\t', '\r', '\f'})
        t[static_cast<unsigned char>(c)] = kWhite;
    t['/'] = kSlash;
    t['>'] = kGreater;
    t['='] = kEqual;
    return t;
}();
std::uint8_t classOf(char c) noexcept { return kClasses[static_cast<unsigned char>(c)]; }
bool isWhite(int c) noexcept { return c == 32 || c == 10 || c == 9 || c == 13 || c == 12; }
bool isLetter(int c) noexcept { return (c | 32) >= 'a' && (c | 32) <= 'z' && c > 0; }
char lowered(char c) noexcept { return c >= 'A' && c <= 'Z' ? char(c + 32) : c; }

/// Whether `s` in lower case is `lowerCase`.
bool sameLowered(std::string_view s, std::string_view lowerCase) noexcept
{
    return s.size() == lowerCase.size() && std::equal(s.begin(), s.end(), lowerCase.begin(), [](char a, char b) { return lowered(a) == b; });
}
bool startsWith(std::string_view s, std::string_view with) noexcept { return s.substr(0, with.size()) == with; }

/// What is special about an element of a name.
struct Known
{
    enum Flags : std::uint16_t {
        Void = 1,
        Breakout = 2,   ///< its start tag ends foreign content (SVG, MathML), as the HTML parser has it
        SvgHtml = 4,    ///< what it holds in SVG is HTML
        MathHtml = 8,   ///< the same in MathML
        Svg = 16, Math = 32, Font = 64, AnnotationXml = 128,
        Rcdata = 256, Rawtext = 512, Script = 1024, Plaintext = 2048,
        TextModes = Rcdata | Rawtext | Script | Plaintext,
    };
    Name name;
    std::uint16_t flags = 0;
};
class KnownNames
{
public:
    KnownNames()
    {
        add(Known::Void, {"area", "base", "basefont", "bgsound", "br", "col", "embed", "hr", "img", "input", "keygen", "link", "meta",
                          "param", "source", "track", "wbr"});
        add(Known::Breakout, {"b", "big", "blockquote", "body", "br", "center", "code", "dd", "div", "dl", "dt", "em", "embed", "h1", "h2",
                              "h3", "h4", "h5", "h6", "head", "hr", "i", "img", "li", "listing", "menu", "meta", "nobr", "ol", "p", "pre",
                              "ruby", "s", "small", "span", "strong", "strike", "sub", "sup", "table", "tt", "u", "ul", "var"});
        add(Known::SvgHtml, {"foreignobject", "desc", "title"});
        add(Known::MathHtml, {"mi", "mo", "mn", "ms", "mtext", "annotation-xml"});
        add(Known::Svg, {"svg"});
        add(Known::Math, {"math"});
        add(Known::Font, {"font"});
        add(Known::AnnotationXml, {"annotation-xml"});
        add(Known::Rcdata, {"textarea", "title"});
        add(Known::Rawtext, {"style", "xmp", "iframe", "noembed", "noframes", "noscript"});
        add(Known::Script, {"script"});
        add(Known::Plaintext, {"plaintext"});
    }
    std::uint16_t of(const Name& name) const noexcept { return table_[placeOf(name)].flags; }

private:
    static constexpr std::size_t kSize = 512;
    std::size_t placeOf(const Name& name) const noexcept
    {
        std::size_t i = std::size_t((name.head * 0x9E3779B97F4A7C15u) >> 55);
        while (table_[i].flags && !(table_[i].name == name))
            i = (i + 1) % kSize;
        return i;
    }
    void add(std::uint16_t flag, std::initializer_list<std::string_view> names)
    {
        for (const std::string_view n : names) {
            Name name;
            name.set(n);
            Known& k = table_[placeOf(name)];
            k.name = std::move(name);
            k.flags |= flag;
        }
    }
    std::array<Known, kSize> table_;
};
std::uint16_t flagsOf(const Name& name) noexcept
{
    static const KnownNames& known = *new KnownNames;
    return known.of(name);
}

bool hasWord(std::string_view value, std::string_view word) noexcept
{
    for (std::size_t from = 0;;) {
        const std::size_t i = value.find(word, from);
        if (i == npos)
            return false;
        const std::size_t e = i + word.size();
        if ((i == 0 || isWhite(value[i - 1])) && (e == value.size() || isWhite(value[e])))
            return true;
        from = i + 1;
    }
}
/// Whether one of the pieces of `value` between its white space is `word`: two spaces have an empty piece between them.
bool hasPiece(std::string_view value, std::string_view word) noexcept
{
    for (std::size_t from = 0;;) {
        std::size_t to = from;
        while (to < value.size() && !isWhite(value[to]))
            ++to;
        if (value.substr(from, to - from) == word)
            return true;
        if (to == value.size())
            return false;
        from = to + 1;
    }
}

}  // namespace

std::string lower(std::string_view s)
{
    std::string out(s);
    for (char& c : out)
        c = lowered(c);
    return out;
}

void Name::set(std::string_view name)
{
    head = 0;
    size = std::uint32_t(name.size());
    const std::size_t n = std::min<std::size_t>(name.size(), 8);
    for (std::size_t i = 0; i < n; ++i)
        head |= std::uint64_t(static_cast<unsigned char>(lowered(name[i]))) << (8 * i);
    if (name.size() > 8)
        rest = lower(name.substr(8));
}

Rewriter::More& Rewriter::Open::rest()
{
    if (!more)
        more = std::make_unique<More>();
    return *more;
}

Rewriter::Rewriter(std::shared_ptr<const std::vector<Registration>> registrations, DocumentHandlers document)
    : shared_(std::move(registrations)), registrations_(*shared_), document_(document), textCount_(registrations_.size()), commentCount_(registrations_.size()),
      textN_(document.text), commentN_(document.comments)
{
    for (const Registration& r : registrations_) {
        needAncestors_ |= r.ancestors;
        needTypes_ |= r.types;
    }
}

// ---- output ----

void Rewriter::put(std::string_view s)
{
    if (suppress_ == 0)
        out_.append(s);
}

void Rewriter::flushTo(std::size_t p)
{
    if (p > rawStart_) {
        put(buf_.substr(rawStart_, p - rawStart_));
        rawStart_ = p;
    }
}

void Rewriter::answer(std::string_view before, const std::string_view* instead, std::string_view after)
{
    if (event_ == Event::End) {
        // (Also after an element that removes its content and has no end tag.)
        out_.append(after);
    } else {
        put(before);
        put(instead ? *instead : raw_);
        put(after);
    }
    event_ = Event::More;
}

void Rewriter::settle()
{
    switch (event_) {
    case Event::Text: case Event::Comment: case Event::Doctype: answer({}, nullptr, {}); break;
    case Event::Element: {
        ElementAnswer as;
        as.selfClosing = selfClosing_;
        answerElement(as);
        break;
    }
    case Event::EndTag: answerEndTag({}, nullptr, false, {}); break;
    default: break;
    }
    event_ = Event::More;
}

// ---- input ----

void Rewriter::feed(std::string_view chunk, bool last, bool lives)
{
    settle();
    if (lives && pos_ == buf_.size()) {
        buf_ = chunk;
    } else {
        if (buf_.data() == kept_.data())
            kept_.erase(0, pos_);
        else
            kept_ = buf_.substr(pos_);
        kept_.append(chunk);
        buf_ = kept_;
    }
    out_.reserve(out_.size() + buf_.size());
    pos_ = rawStart_ = 0;
    last_ = last;
}

Rewriter::Event Rewriter::next()
{
    settle();
    if (run() == Step::Event)
        return event_;
    if (!last_) {
        flushTo(pos_);
        return Event::More;
    }
    if (phase_ == 0) {
        phase_ = 1;
        if (endTextNode(pos_))
            return event_;
    }
    if (phase_ == 1) {
        phase_ = 2;
        flushTo(buf_.size());
        if (document_.end)
            return event_ = Event::End;
    }
    kept_ = {};
    buf_ = {};
    pos_ = 0;
    return Event::Done;
}

// ---- text ----

Rewriter::Step Rewriter::onText(std::size_t from, std::size_t to)
{
    inText_ = true;
    if (textN_ == 0)
        return Step::Go;
    flushTo(from);
    rawStart_ = to;
    raw_ = buf_.substr(from, to - from);
    if (!pending_.empty() || !isAscii(raw_)) {
        std::string whole = std::move(pending_);
        whole.append(raw_);
        decoded_.clear();
        pending_.clear();
        sanitizeUtf8(whole, decoded_, false, true, &pending_);
        if (decoded_.empty())
            return Step::Go;
        raw_ = decoded_;
    }
    text_ = raw_;
    lastText_ = false;
    event_ = Event::Text;
    return Step::Event;
}

/// The text node ends before the token at `at`. True when its last chunk is the event: the token is read again after it.
bool Rewriter::endTextNode(std::size_t at)
{
    if (!inText_)
        return false;
    inText_ = false;
    if (textN_ == 0)
        return false;
    flushTo(at);
    decoded_.assign(pending_.empty() ? "" : "\xEF\xBF\xBD");
    pending_.clear();
    raw_ = text_ = decoded_;
    lastText_ = true;
    event_ = Event::Text;
    return true;
}

/// The input ends in what can be the start of a token: text when the document ends here.
Rewriter::Step Rewriter::textAtEnd(std::size_t lt)
{
    if (!last_)
        return Step::More;
    pos_ = buf_.size();
    return onText(lt, pos_);
}
/// A token that the end of the document cuts short: it is written as it is, and no handler sees it.
Rewriter::Step Rewriter::cutAtEnd(std::size_t lt)
{
    if (!last_)
        return Step::More;
    pos_ = buf_.size();
    return endTextNode(lt) ? Step::Event : Step::Go;
}

// ---- the tokenizer ----

Rewriter::Step Rewriter::run()
{
    while (pos_ < buf_.size()) {
        const std::size_t pos = pos_;
        Step step = Step::Go;
        switch (mode_) {
        case Mode::Data: {
            const std::size_t lt = buf_.find('<', pos);
            if (lt == pos) {
                step = tagOpen(lt);
            } else {
                pos_ = lt == npos ? buf_.size() : lt;
                step = onText(pos, pos_);
            }
            break;
        }
        case Mode::Plaintext:
            pos_ = buf_.size();
            step = onText(pos, pos_);
            break;
        case Mode::Cdata: step = cdata(pos); break;
        case Mode::Script: step = script(pos); break;
        default: step = rawText(pos);
        }
        if (step != Step::Go)
            return step;
    }
    return Step::More;
}

/// A CDATA section (in SVG and MathML): text up to "]]>". lol-html gives a "]" that does not end it as a chunk of its own.
Rewriter::Step Rewriter::cdata(std::size_t pos)
{
    const std::size_t len = buf_.size(), b = buf_.find(']', pos);
    if (b != pos) {
        pos_ = b == npos ? len : b;
        return onText(pos, pos_);
    }
    if (b + 2 >= len && !last_ && startsWith("]]>", buf_.substr(b)))
        return Step::More;
    if (buf_.compare(b, 3, "]]>") == 0) {
        if (endTextNode(b))
            return Step::Event;
        pos_ = b + 3;
        mode_ = Mode::Data;
        return Step::Go;
    }
    pos_ = b + 1;
    return onText(b, b + 1);
}

/// A "<" in the data state.
Rewriter::Step Rewriter::tagOpen(std::size_t lt)
{
    const std::size_t len = buf_.size();
    if (lt + 1 >= len)
        return textAtEnd(lt);
    int c = at(lt + 1);
    if (isLetter(c))
        return startTag(lt);
    if (c == '/') {
        if (lt + 2 >= len)
            return textAtEnd(lt);
        c = at(lt + 2);
        if (isLetter(c))
            return endTag(lt);
        if (c == '>') {
            if (endTextNode(lt))
                return Step::Event;
            pos_ = lt + 3;
            return Step::Go;
        }
        return bogusComment(lt, lt + 2);
    }
    if (c == '!')
        return markup(lt);
    if (c == '?')
        return bogusComment(lt, lt + 1);
    pos_ = lt + 1;
    return onText(lt, lt + 1);
}

Rewriter::Step Rewriter::markup(std::size_t lt)
{
    const std::string_view have = buf_.substr(lt + 2, 7);
    if (startsWith(have, "--"))
        return comment(lt);
    if (have.size() == 7) {
        if (sameLowered(have, "doctype"))
            return doctype(lt);
        if (have == "[CDATA[" && ns_ != 0) {
            if (endTextNode(lt))
                return Step::Event;
            pos_ = lt + 9;
            mode_ = Mode::Cdata;
            return Step::Go;
        }
    } else if (!last_ && (startsWith("--", have) || startsWith("doctype", lower(have)) || startsWith("[CDATA[", have))) {
        return Step::More;
    }
    return bogusComment(lt, lt + 2);
}

Rewriter::Step Rewriter::comment(std::size_t lt)
{
    const std::size_t len = buf_.size(), s = lt + 4;
    std::size_t to, end;
    if (at(s) == '>') {
        to = s;
        end = s + 1;
    } else if (at(s) == '-' && at(s + 1) == '>') {
        to = s;
        end = s + 2;
    } else {
        if (!last_ && s + 2 > len)
            return Step::More;
        // (One search for the two ends, "-->" and "--!>": a search for an end that the document does not have would read all of
        // it for each comment.)
        std::size_t j = buf_.find("--", s);
        for (; j != npos; j = buf_.find("--", j + 1))
            if (at(j + 2) == '>' || (at(j + 2) == '!' && at(j + 3) == '>'))
                break;
        if (j == npos) {
            if (!last_)
                return Step::More;
            // (The document ends in the comment: dashes that could have closed it are not its text.)
            end = to = len;
            for (const std::string_view tail : {std::string_view("--!"), std::string_view("--"), std::string_view("-")})
                if (len - s >= tail.size() && buf_.substr(len - tail.size()) == tail) {
                    to = len - tail.size();
                    break;
                }
        } else {
            to = j;
            end = j + (at(j + 2) == '>' ? 3 : 4);
        }
    }
    return commentToken(lt, end, s, to);
}

Rewriter::Step Rewriter::bogusComment(std::size_t lt, std::size_t from)
{
    const std::size_t gt = buf_.find('>', from);
    if (gt == npos)
        return last_ ? commentToken(lt, buf_.size(), from, buf_.size()) : Step::More;
    return commentToken(lt, gt + 1, from, gt);
}

Rewriter::Step Rewriter::commentToken(std::size_t lt, std::size_t end, std::size_t from, std::size_t to)
{
    if (endTextNode(lt))
        return Step::Event;
    pos_ = end;
    if (commentN_ == 0)
        return Step::Go;
    flushTo(lt);
    rawStart_ = end;
    raw_ = buf_.substr(lt, end - lt);
    text_ = buf_.substr(from, to - from);
    event_ = Event::Comment;
    return Step::Event;
}

Rewriter::Step Rewriter::doctype(std::size_t lt)
{
    std::size_t gt = buf_.find('>', lt + 9), end = gt + 1;
    if (gt == npos) {
        if (!last_)
            return Step::More;
        gt = end = buf_.size();
    }
    if (endTextNode(lt))
        return Step::Event;
    pos_ = end;
    if (document_.doctype == 0)
        return Step::Go;
    flushTo(lt);
    rawStart_ = end;
    raw_ = buf_.substr(lt, end - lt);
    text_ = buf_.substr(lt + 9, gt - lt - 9);
    event_ = Event::Doctype;
    return Step::Event;
}

/// Text that ends with the end tag of `rawName_` (RCDATA and RAWTEXT).
Rewriter::Step Rewriter::rawText(std::size_t pos)
{
    const std::size_t lt = buf_.find('<', pos);
    if (lt != pos) {
        pos_ = lt == npos ? buf_.size() : lt;
        return onText(pos, pos_);
    }
    if (lt + 1 >= buf_.size())
        return textAtEnd(lt);
    if (at(lt + 1) != '/') {
        pos_ = lt + 1;
        return onText(lt, lt + 1);
    }
    const std::ptrdiff_t j = endTagName(lt);
    if (j == -1)
        return textAtEnd(lt);
    if (j == 0)
        return endTag(lt);
    pos_ = std::size_t(j);
    return onText(lt, pos_);
}

/// The name after the "</" at `lt`: 0 when it is the end tag of `rawName_`, -1 when the input ends before that is known, else
/// where the text goes on.
std::ptrdiff_t Rewriter::endTagName(std::size_t lt) const
{
    const std::size_t len = buf_.size(), from = lt + 2;
    std::size_t j = from;
    while (j < len && isLetter(at(j)))
        ++j;
    if (j >= len)
        return -1;
    const int c = at(j);
    if (j != from && (isWhite(c) || c == '/' || c == '>') && sameLowered(buf_.substr(from, j - from), rawName_))
        return 0;
    return std::ptrdiff_t(j);
}

/// Script data, with the comment-like sections where "</script>" is text ("<!--" then "<script"). The text is cut where lol-html
/// cuts it.
Rewriter::Step Rewriter::script(std::size_t pos)
{
    const std::size_t len = buf_.size();
    std::size_t i = pos + skip_, lt = npos;
    if (escaped_ == 0) {
        lt = buf_.find('<', i);
    } else {
        int dashes = dashes_;
        for (; i < len; ++i) {
            const char c = buf_[i];
            if (c == '<') {
                lt = i;
                break;
            }
            if (c == '-') {
                dashes = std::min(dashes + 1, 2);
            } else if (c == '>' && dashes == 2) {
                // "-->" ends the section; the text goes on from the ">".
                escaped_ = dashes_ = 0;
                skip_ = 0;
                pos_ = i;
                return i > pos ? onText(pos, i) : Step::Go;
            } else {
                dashes = 0;
            }
        }
        dashes_ = dashes;
        // (The text of such a section is given at a "<" or at its end, not at the end of a chunk.)
        if (lt == npos && !last_) {
            skip_ = len - pos;
            return Step::More;
        }
    }
    if (lt == npos) {
        pos_ = len;
        skip_ = 0;
        return onText(pos, len);
    }
    if (escaped_ == 2)
        return scriptDouble(pos, lt);
    if (lt > pos) {
        pos_ = lt;
        skip_ = 0;
        return onText(pos, lt);
    }
    if (lt + 1 >= len)
        return textAtEnd(lt);
    const int c = at(lt + 1);
    if (c == '/') {
        const std::ptrdiff_t j = endTagName(lt);
        if (j == -1)
            return textAtEnd(lt);
        if (j == 0) {
            escaped_ = 0;
            return endTag(lt);
        }
        dashes_ = 0;
        pos_ = std::size_t(j);
        return onText(lt, pos_);
    }
    if (escaped_ == 0) {
        if (c == '!') {
            if (lt + 3 >= len && !last_ && startsWith("!--", buf_.substr(lt + 1)))
                return Step::More;
            if (buf_.compare(lt + 1, 3, "!--") == 0) {
                escaped_ = 1;
                dashes_ = 2;
                skip_ = 4;
                return Step::Go;
            }
            pos_ = lt + 2;
            return onText(lt, lt + 2);
        }
    } else if (isLetter(c)) {
        const std::ptrdiff_t j = scriptWord(lt + 1);
        if (j == -1)
            return Step::More;
        if (j > 0) {
            if (scriptExact_)
                escaped_ = 2;
            dashes_ = 0;
            skip_ = std::size_t(j) - lt;
            return Step::Go;
        }
    }
    dashes_ = 0;
    pos_ = lt + 1;
    return onText(lt, lt + 1);
}

/// A "<" in a double escaped section: "</script" ends it. The text before the "<" is given, but not after "--".
Rewriter::Step Rewriter::scriptDouble(std::size_t pos, std::size_t lt)
{
    const std::size_t len = buf_.size();
    if (lt > pos && dashes_ != 2) {
        pos_ = lt;
        skip_ = 0;
        return onText(pos, lt);
    }
    std::size_t next = lt + 1;
    if (next >= len || at(next) == '/') {
        const std::ptrdiff_t j = next >= len ? -1 : scriptWord(lt + 2);
        if (j == -1) {
            if (!last_) {
                skip_ = lt - pos;
                return Step::More;
            }
        } else if (j > 0 && scriptExact_) {
            escaped_ = 1;
            next = std::size_t(j);
        }
    }
    dashes_ = 0;
    skip_ = next - pos;
    return Step::Go;
}

/// The letters at `i` when they start with "script": where they end, with `scriptExact_` set when they are that word alone and a
/// space, "/" or ">" follows. 0 when they do not; -1 when the input ends before that is known.
std::ptrdiff_t Rewriter::scriptWord(std::size_t i)
{
    const std::size_t len = buf_.size();
    std::size_t j = i;
    while (j < len && isLetter(at(j)))
        ++j;
    if (j >= len && !last_)
        return -1;
    if (j - i < 6 || !sameLowered(buf_.substr(i, 6), "script"))
        return 0;
    const int c = at(j);
    scriptExact_ = j - i == 6 && (isWhite(c) || c == '/' || c == '>');
    return std::ptrdiff_t(j);
}

/// Where the name of a tag ends that starts at `from`.
std::size_t Rewriter::readName(std::size_t from) const noexcept
{
    std::size_t i = from;
    while (i < buf_.size() && !(classOf(buf_[i]) & (kWhite | kSlash | kGreater)))
        ++i;
    return i;
}

/// Reads the attributes of a tag from `i`, after its name, into `places_`, to the ">" that ends it: the place after that, or npos
/// when the tag is not complete.
std::size_t Rewriter::scanAttributes(std::size_t i)
{
    const char* const s = buf_.data();
    const std::size_t len = buf_.size();
    places_.clear();
    selfClosing_ = false;
    for (;;) {
        while (i < len && classOf(s[i]) == kWhite)
            ++i;
        if (i >= len)
            return npos;
        if (s[i] == '>')
            return i + 1;
        if (s[i] == '/') {
            if (i + 1 >= len)
                return npos;
            if (s[i + 1] == '>') {
                selfClosing_ = true;
                return i + 2;
            }
            ++i;
            continue;
        }
        Place p;
        p.name = i++;
        while (i < len && !classOf(s[i]))
            ++i;
        if (i >= len)
            return npos;
        p.nameEnd = p.value = p.valueEnd = p.end = i;
        while (i < len && classOf(s[i]) == kWhite)
            ++i;
        if (i >= len)
            return npos;
        if (s[i] == '=') {
            ++i;
            while (i < len && classOf(s[i]) == kWhite)
                ++i;
            if (i >= len)
                return npos;
            if (s[i] == '"' || s[i] == '\'') {
                const void* const q = std::memchr(s + i + 1, s[i], len - i - 1);
                if (!q)
                    return npos;
                p.value = i + 1;
                p.valueEnd = std::size_t(static_cast<const char*>(q) - s);
                i = p.end = p.valueEnd + 1;
            } else if (s[i] == '>') {
                p.value = p.valueEnd = i;
            } else {
                p.value = i;
                while (i < len && !(classOf(s[i]) & (kWhite | kGreater)))
                    ++i;
                if (i >= len)
                    return npos;
                p.valueEnd = p.end = i;
            }
        }
        places_.push_back(p);
    }
}

// ---- namespaces: what the HTML parser's tree builder would be in, from the tags alone ----

void Rewriter::enterSpace(int space)
{
    spaces_.push_back(std::uint8_t(space));
    ns_ = space;
}
void Rewriter::leaveSpace()
{
    if (spaces_.size() > 1)
        spaces_.pop_back();
    ns_ = spaces_.back();
}

// ---- the selectors ----

/// `depth`: which of `open_`, or `depth_` for the tag that is read now.
bool Rewriter::attributeOf(std::size_t depth, std::string_view name, std::string_view& value) const noexcept
{
    if (depth == depth_)
        return attribute(name, value);
    if (const More* const more = open_[depth].more.get())
        for (const Attribute& a : more->attributes)
            if (a.name == name) {
                value = a.value;
                return true;
            }
    return false;
}

bool Rewriter::matches(const Compound& c, std::size_t depth) const noexcept
{
    if (c.never || (c.named && !(c.tag == (depth == depth_ ? name_ : open_[depth].name))))
        return false;
    return matchesAll(c.conditions, depth, false);
}

/// Whether each of the conditions holds for the element; with `none`, whether none of them does.
bool Rewriter::matchesAll(const std::vector<Condition>& conditions, std::size_t depth, bool none) const noexcept
{
    for (const Condition& c : conditions) {
        bool ok = false;
        std::string_view v;
        switch (c.kind) {
        case Condition::Nth: {
            const bool now = depth == depth_;
            const std::int64_t n = std::int64_t(c.fold ? (now ? typeIndex_ : open_[depth].typeIndex) : (now ? index_ : open_[depth].index)) - c.b;
            ok = c.a == 0 ? n == 0 : n % c.a == 0 && (n == 0 || (n > 0) == (c.a > 0));
            break;
        }
        case Condition::Not: {
            const Name& name = depth == depth_ ? name_ : open_[depth].name;
            ok = !c.star && std::find(c.tags.begin(), c.tags.end(), name) == c.tags.end() && matchesAll(c.conditions, depth, true);
            break;
        }
        case Condition::Id: ok = attributeOf(depth, "id", v) && v == c.value; break;
        case Condition::Class: ok = attributeOf(depth, "class", v) && hasWord(v, c.value); break;
        case Condition::Attr: {
            ok = attributeOf(depth, c.name, v);
            if (!ok || !c.op)
                break;
            const std::string folded = c.fold ? lower(v) : std::string();
            if (c.fold)
                v = folded;
            const std::string& w = c.value;
            switch (c.op) {
            case '=': ok = v == w; break;
            case '~': ok = hasPiece(v, w); break;
            case '|': ok = v == w || (startsWith(v, w) && v.size() > w.size() && v[w.size()] == '-'); break;
            case '^': ok = !w.empty() && startsWith(v, w); break;
            case '$': ok = !w.empty() && v.size() >= w.size() && v.compare(v.size() - w.size(), npos, w) == 0; break;
            default: ok = !w.empty() && v.find(w) != npos;
            }
        }
        }
        if (ok == none)
            return false;
    }
    return true;
}

/// Whether the parts of `s` from `k` on match the open elements below `depth`.
bool Rewriter::matchesRest(const Selector& s, std::size_t k, std::size_t depth) const noexcept
{
    if (k == s.size())
        return true;
    if (s[k - 1].child)
        return depth > 0 && matches(s[k], depth - 1) && matchesRest(s, k + 1, depth - 1);
    for (std::size_t j = depth; j-- > 0;)
        if (matches(s[k], j) && matchesRest(s, k + 1, j))
            return true;
    return false;
}

// ---- tags ----

Rewriter::Step Rewriter::startTag(std::size_t lt)
{
    const std::size_t i = readName(lt + 1);
    const std::size_t end = i >= buf_.size() ? npos : scanAttributes(i);
    if (end == npos)
        return cutAtEnd(lt);
    if (endTextNode(lt))
        return Step::Event;
    tagName_ = buf_.substr(lt + 1, i - lt - 1);
    name_.set(tagName_);
    pos_ = end;
    attributesRead_ = attributesChanged_ = false;
    const std::uint16_t known = flagsOf(name_);
    // The namespace, and the kind of text that follows.
    const int before = ns_;
    std::string_view value;
    const std::uint16_t integrates = before == 1 ? Known::SvgHtml : Known::MathHtml;
    if (known & Known::Svg) {
        enterSpace(1);
    } else if (known & Known::Math) {
        enterSpace(2);
    } else if (before != 0) {
        if ((known & Known::Breakout) || ((known & Known::Font) && (attribute("color", value) || attribute("face", value) || attribute("size", value)))) {
            leaveSpace();
        } else if (!selfClosing_ && (known & integrates)) {
            bool html = true;
            if (known & Known::AnnotationXml) {
                html = attribute("encoding", value) && (sameLowered(value, "text/html") || sameLowered(value, "application/xhtml+xml"));
            }
            if (html)
                enterSpace(0);
        }
    } else if (known & Known::TextModes) {
        mode_ = known & Known::Rcdata ? Mode::Rcdata : known & Known::Rawtext ? Mode::Rawtext : known & Known::Script ? Mode::Script : Mode::Plaintext;
        rawName_ = lower(tagName_);
        escaped_ = dashes_ = 0;
        skip_ = 0;
    }
    // lol-html does not give the selectors a start tag in SVG or MathML whose handling depends on its attributes or on "/>" (an
    // integration point, font, annotation-xml) when the tag before it was an end tag and no handler reads text, comments or the
    // doctype. Bun has that behavior, so it is kept.
    if (std::exchange(afterEnd_, false) && before != 0 && textN_ == 0 && commentN_ == 0 && document_.doctype == 0 && (known & (Known::Font | integrates)))
        return Step::Go;
    can_ = ns_ == 0 ? !(known & Known::Void) : !selfClosing_;
    // Its place among the children of its parent.
    Open& parent = depth_ ? open_[depth_ - 1] : root_;
    index_ = ++parent.children;
    typeIndex_ = 0;
    if (needTypes_) {
        auto& types = parent.rest().types;
        auto it = std::find_if(types.begin(), types.end(), [&](const auto& t) { return t.first == name_; });
        if (it == types.end())
            it = types.insert(it, {name_, 0});
        typeIndex_ = ++it->second;
    }
    matched_.clear();
    bool handled = false;
    for (std::uint32_t r = 0; r < registrations_.size(); ++r)
        for (const Selector& s : registrations_[r].selectors)
            if (matches(s[0], depth_) && matchesRest(s, 1, depth_)) {
                matched_.push_back(r);
                handled |= registrations_[r].element;
                break;
            }
    if (!handled) {
        opened(false, false);
        return Step::Go;
    }
    flushTo(lt);
    rawStart_ = end;
    raw_ = buf_.substr(lt, end - lt);
    event_ = Event::Element;
    return Step::Event;
}

/// The element of the tag that is read now is open, if it can have content.
void Rewriter::opened(bool removeContent, bool wantsEnd)
{
    if (!can_)
        return;
    if (depth_ == open_.size())
        open_.emplace_back();
    Open& o = open_[depth_];
    o.name = name_;
    o.index = index_;
    o.typeIndex = typeIndex_;
    o.children = 0;
    o.wantsEnd = wantsEnd;
    o.removeContent = removeContent;
    o.more.reset();
    // The text and comment handlers of the selectors that matched listen until the element ends.
    for (const std::uint32_t r : matched_) {
        const Registration& reg = registrations_[r];
        if (!reg.text && !reg.comments)
            continue;
        o.rest().registrations.push_back(r);
        listens(reg, r, 1);
    }
    if (needAncestors_ && (attributesRead_ || !places_.empty())) {
        attributes();
        o.rest().attributes = std::move(attributes_);
        attributes_.clear();
    }
    suppress_ += removeContent;
    ++depth_;
}

void Rewriter::listens(const Registration& reg, std::uint32_t r, int more)
{
    if (reg.text) {
        textCount_[r] += std::uint32_t(more);
        textN_ += std::uint32_t(more);
        textChanged_ = true;
    }
    if (reg.comments) {
        commentCount_[r] += std::uint32_t(more);
        commentN_ += std::uint32_t(more);
        commentsChanged_ = true;
    }
}

void Rewriter::answerElement(const ElementAnswer& as)
{
    event_ = Event::More;
    put(as.before);
    if (as.instead) {
        put(*as.instead);
    } else if (as.name || attributesChanged_) {
        put("<");
        put(as.name ? *as.name : tagName_);
        for (const Attribute& a : attributes()) {
            put(" ");
            put(a.raw);
        }
        put(!as.selfClosing ? ">" : attributes_.empty() ? "/>" : " />");
    } else {
        put(raw_);
    }
    put(as.afterStart);
    opened(as.removeContent, as.wantsEnd);
}

Rewriter::Step Rewriter::endTag(std::size_t lt)
{
    const std::size_t i = readName(lt + 2);
    const std::size_t end = i >= buf_.size() ? npos : scanAttributes(i);
    if (end == npos)
        return cutAtEnd(lt);
    if (endTextNode(lt))
        return Step::Event;
    tagName_ = buf_.substr(lt + 2, i - lt - 2);
    name_.set(tagName_);
    pos_ = end;
    mode_ = Mode::Data;
    // (See startTag: an end tag that no handler looks at, read while no handler reads text or comments.)
    afterEnd_ = textN_ == 0 && commentN_ == 0;
    // The namespace. (Most documents have one.)
    if (spaces_.size() > 1) {
        const std::uint16_t known = flagsOf(name_);
        if (ns_ == 0) {
            const int outer = spaces_[spaces_.size() - 2];
            if (outer && (known & (outer == 1 ? Known::SvgHtml : Known::MathHtml)))
                leaveSpace();
        } else if ((known & (ns_ == 1 ? Known::Svg : Known::Math)) || (name_.size == 1 && name_.head == 'p') || (name_.size == 2 && name_.head == ('b' | 'r' << 8))) {
            leaveSpace();
        }
    }
    // The element it ends, with those that are open in it.
    std::size_t k = depth_;
    while (k > 0 && !(open_[k - 1].name == name_))
        --k;
    if (k == 0)
        return Step::Go;
    ended_ = 0;
    for (std::size_t j = depth_; j-- > k - 1;) {
        const Open& o = open_[j];
        if (o.more)
            for (const std::uint32_t r : o.more->registrations)
                listens(registrations_[r], r, -1);
        // (What is not written yet is its content, which is not to go out.)
        if (o.removeContent) {
            flushTo(lt);
            --suppress_;
        }
        ended_ += o.wantsEnd;
    }
    depth_ = k - 1;
    if (ended_ == 0)
        return Step::Go;
    afterEnd_ = false;
    flushTo(lt);
    rawStart_ = end;
    raw_ = buf_.substr(lt, end - lt);
    event_ = Event::EndTag;
    return Step::Event;
}

void Rewriter::answerEndTag(std::string_view before, const std::string_view* name, bool removed, std::string_view after)
{
    event_ = Event::More;
    put(before);
    if (!removed && name) {
        put("</");
        put(*name);
        put(">");
    } else if (!removed) {
        put(raw_);
    }
    put(after);
}

// ---- the attributes of the tag that is read now ----

const std::vector<Attribute>& Rewriter::attributes()
{
    if (!attributesRead_) {
        attributesRead_ = true;
        attributes_.clear();
        const std::string_view s = buf_;
        for (const Place& p : places_)
            attributes_.push_back({lower(s.substr(p.name, p.nameEnd - p.name)), std::string(s.substr(p.value, p.valueEnd - p.value)),
                                   std::string(s.substr(p.name, p.end - p.name))});
    }
    return attributes_;
}

bool Rewriter::attribute(std::string_view name, std::string_view& value) const noexcept
{
    if (attributesRead_) {
        for (const Attribute& a : attributes_)
            if (a.name == name) {
                value = a.value;
                return true;
            }
        return false;
    }
    const std::string_view s = buf_;
    for (const Place& p : places_)
        if (sameLowered(s.substr(p.name, p.nameEnd - p.name), name)) {
            value = s.substr(p.value, p.valueEnd - p.value);
            return true;
        }
    return false;
}

void Rewriter::setAttribute(std::string_view name, std::string_view value)
{
    attributes();
    attributesChanged_ = true;
    const std::string key = lower(name);
    auto a = std::find_if(attributes_.begin(), attributes_.end(), [&](const Attribute& x) { return x.name == key; });
    if (a == attributes_.end())
        a = attributes_.insert(a, {key, {}, key});
    a->value = value;
    a->raw.resize(key.size());  // (the name as it is written)
    a->raw += "=\"";
    for (const char c : value) {
        if (c == '"')
            a->raw += "&quot;";
        else
            a->raw += c;
    }
    a->raw += '"';
}

void Rewriter::removeAttribute(std::string_view name)
{
    attributes();
    const auto a = std::find_if(attributes_.begin(), attributes_.end(), [key = lower(name)](const Attribute& x) { return x.name == key; });
    if (a == attributes_.end())
        return;
    attributes_.erase(a);
    attributesChanged_ = true;
}

}  // namespace pechka::html
