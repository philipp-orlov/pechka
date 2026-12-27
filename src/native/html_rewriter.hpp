// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The rewriting of one HTML document as a stream of bytes: the tokenizer, the open elements and the selectors of HTMLRewriter
// (js/web/html_rewriter.js), after lol-html. HTML's syntax is ASCII, so the bytes that no handler changes go out exactly as they
// came in, and only what a handler reads or writes is looked at as text. Only the token that is not complete yet is kept between
// two chunks.
#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace pechka::html {

/// In lower case, ASCII only: the bytes of a UTF-8 sequence stay as they are.
std::string lower(std::string_view s);

/// The name of an element in lower case, compared by its length and first eight bytes first.
struct Name
{
    std::uint64_t head = 0;
    std::uint32_t size = 0;
    std::string rest;  ///< from the ninth byte

    void set(std::string_view name);
    bool operator==(const Name& o) const noexcept { return head == o.head && size == o.size && (size <= 8 || rest == o.rest); }
};

struct Attribute
{
    std::string name, value;  ///< the name in lower case
    std::string raw;          ///< as the tag has it
};

struct Condition
{
    enum Kind : std::uint8_t { Id, Class, Attr, Nth, Not };
    Kind kind = Id;
    std::string value;          ///< of Id, Class and Attr
    std::string name;           ///< of Attr
    char op = 0;                ///< of Attr: 0 (it is there) or one of = ~ | ^ $ *
    bool fold = false;          ///< of Attr: with no regard to case (`value` is in lower case); of Nth: of its type
    std::int64_t a = 0, b = 0;  ///< of Nth: an + b
    bool star = false;          ///< of Not: "*"
    std::vector<Name> tags;     ///< of Not
    std::vector<Condition> conditions;  ///< of Not: none of these
};
struct Compound
{
    Name tag;
    bool named = false, never = false;
    bool child = false;  ///< its left neighbor in the selector ends in ">": this is the parent of the part before it
    std::vector<Condition> conditions;
};
/// From the subject to the left.
using Selector = std::vector<Compound>;
/// What one call of `on` asks for.
struct Registration
{
    std::vector<Selector> selectors;
    bool element = false, text = false, comments = false;
    bool ancestors = false, types = false;  ///< the selectors look at the attributes of ancestors, at the elements of one type
};
/// How many handlers of the document there are for each.
struct DocumentHandlers
{
    unsigned text = 0, comments = 0, doctype = 0, end = 0;
};

class Rewriter
{
public:
    Rewriter(std::shared_ptr<const std::vector<Registration>> registrations, DocumentHandlers document);

    /// `lives`: `chunk` stays as it is until the next call of this, so that it is not copied.
    void feed(std::string_view chunk, bool last, bool lives);

    enum class Event : std::uint8_t
    {
        More,      ///< all of the input is read
        Text,      ///< `text`, and whether it is `lastText` of its node
        Comment,   ///< `text`
        Doctype,   ///< `text`: what is after "<!doctype"
        Element,   ///< `matched`, `attributes` and the rest of `element`
        EndTag,    ///< of `ended` elements whose answers have `wantsEnd`
        End,       ///< the document's
        Done,      ///< nothing comes after it
    };
    /// Up to the next thing a handler wants to know of. What the last event was about goes out first, as it came in unless one of
    /// the three calls below has said otherwise.
    Event next();
    /// Of Text, Comment, Doctype and End: `before`, then the thing itself or `*instead`, then `after`.
    void answer(std::string_view before, const std::string_view* instead, std::string_view after);
    struct ElementAnswer
    {
        std::string_view before, afterStart;
        const std::string_view* instead = nullptr;  ///< of the start tag
        const std::string_view* name = nullptr;
        bool selfClosing = false, removeContent = false;
        bool wantsEnd = false;  ///< an event for its end tag
    };
    void answerElement(const ElementAnswer& answer);
    void answerEndTag(std::string_view before, const std::string_view* name, bool removed, std::string_view after);

    std::string_view text() const noexcept { return text_; }
    bool lastText() const noexcept { return lastText_; }
    /// Whether the handlers of text (of comments) are others than at the last event of text (of comments).
    bool textChanged() noexcept { return std::exchange(textChanged_, false); }
    bool commentsChanged() noexcept { return std::exchange(commentsChanged_, false); }
    std::size_t registrations() const noexcept { return registrations_.size(); }
    bool wantsText(std::size_t registration) const noexcept { return textCount_[registration] != 0; }
    bool wantsComments(std::size_t registration) const noexcept { return commentCount_[registration] != 0; }

    const std::vector<std::uint32_t>& matched() const noexcept { return matched_; }
    std::uint32_t ended() const noexcept { return ended_; }
    std::string_view tagName() const noexcept { return tagName_; }  ///< as it is written
    bool selfClosing() const noexcept { return selfClosing_; }
    bool canHaveContent() const noexcept { return can_; }
    bool removed() const noexcept { return suppress_ != 0; }
    int space() const noexcept { return ns_; }  ///< 0 HTML, 1 SVG, 2 MathML
    const std::vector<Attribute>& attributes();
    /// False when it has none of the name, which is in lower case.
    bool attribute(std::string_view name, std::string_view& value) const noexcept;
    void setAttribute(std::string_view name, std::string_view value);
    void removeAttribute(std::string_view name);

    /// What was written since the last time.
    std::string& output() noexcept { return out_; }

private:
    enum class Mode : std::uint8_t { Data, Rcdata, Rawtext, Script, Plaintext, Cdata };
    /// What a step of the tokenizer gives: more input is needed, it goes on, or there is an event.
    enum class Step : std::uint8_t { More, Go, Event };
    struct Place  ///< of an attribute in `buf_`
    {
        std::size_t name, nameEnd, value, valueEnd, end;
    };
    struct More  ///< what few elements have
    {
        std::vector<std::uint32_t> registrations;  ///< those whose handlers of text and comments listen until it ends
        std::vector<std::pair<Name, std::uint32_t>> types;  ///< its children so far by name
        std::vector<Attribute> attributes;
    };
    struct Open
    {
        Name name;
        std::uint32_t index = 0, typeIndex = 0;
        std::uint32_t children = 0;
        bool wantsEnd = false, removeContent = false;
        std::unique_ptr<More> more;
        More& rest();
    };

    int at(std::size_t i) const noexcept { return i < buf_.size() ? static_cast<unsigned char>(buf_[i]) : -1; }
    void put(std::string_view s);
    void flushTo(std::size_t p);
    void settle();

    Step run();
    Step onText(std::size_t from, std::size_t to);
    bool endTextNode(std::size_t at);
    Step textAtEnd(std::size_t lt);
    Step cutAtEnd(std::size_t lt);
    Step cdata(std::size_t pos);
    Step tagOpen(std::size_t lt);
    Step markup(std::size_t lt);
    Step comment(std::size_t lt);
    Step bogusComment(std::size_t lt, std::size_t from);
    Step commentToken(std::size_t lt, std::size_t end, std::size_t from, std::size_t to);
    Step doctype(std::size_t lt);
    Step rawText(std::size_t pos);
    Step script(std::size_t pos);
    Step scriptDouble(std::size_t pos, std::size_t lt);
    Step startTag(std::size_t lt);
    Step endTag(std::size_t lt);
    std::ptrdiff_t endTagName(std::size_t lt) const;
    std::ptrdiff_t scriptWord(std::size_t i);
    std::size_t readName(std::size_t from) const noexcept;
    std::size_t scanAttributes(std::size_t i);
    void opened(bool removeContent, bool wantsEnd);
    void listens(const Registration& reg, std::uint32_t r, int more);
    void enterSpace(int space);
    void leaveSpace();

    bool matches(const Compound& c, std::size_t depth) const noexcept;
    bool matchesAll(const std::vector<Condition>& conditions, std::size_t depth, bool none) const noexcept;
    bool matchesRest(const Selector& s, std::size_t k, std::size_t depth) const noexcept;
    bool attributeOf(std::size_t depth, std::string_view name, std::string_view& value) const noexcept;

    std::shared_ptr<const std::vector<Registration>> shared_;
    const std::vector<Registration>& registrations_;
    DocumentHandlers document_;
    bool needAncestors_ = false, needTypes_ = false;

    std::string kept_;       ///< what `buf_` is a view of, if it is not a chunk that lives
    std::string_view buf_;   ///< the input that is not written yet
    std::size_t pos_ = 0;       ///< the start of the text or of the token that is not handled yet
    std::size_t skip_ = 0;      ///< script data: bytes from `pos_` that are known to be text
    std::size_t rawStart_ = 0;  ///< the input from here to `pos_` is not written yet
    bool last_ = false;         ///< no more input comes
    int phase_ = 0;             ///< the steps of the end of the document
    std::string out_;

    Mode mode_ = Mode::Data;
    std::string rawName_;  ///< the element whose end tag ends RCDATA, RAWTEXT or script data
    int escaped_ = 0;      ///< script data: 1 escaped, 2 double escaped
    int dashes_ = 0;
    bool scriptExact_ = false;
    bool afterEnd_ = false;  ///< the last tag was an end tag
    int ns_ = 0;
    std::vector<std::uint8_t> spaces_{0};
    std::vector<Open> open_;
    std::size_t depth_ = 0;  ///< how many of `open_` are open: the rest wait to be used again
    Open root_;
    unsigned suppress_ = 0;  ///< open elements whose content is removed: nothing is written while there is one
    bool inText_ = false;
    std::string pending_;    ///< the bytes of a UTF-8 sequence that the next text completes
    std::vector<std::uint32_t> textCount_, commentCount_;
    std::uint32_t textN_ = 0, commentN_ = 0;  ///< handlers that listen now
    bool textChanged_ = true, commentsChanged_ = true;

    // The event.
    Event event_ = Event::More;
    std::string_view raw_;    ///< the token as it goes out when nobody says otherwise
    std::string_view text_;
    std::string decoded_;     ///< `raw_` and `text_` of text that was not whole or not valid
    bool lastText_ = false;
    std::vector<std::uint32_t> matched_;
    std::uint32_t ended_ = 0;

    // The tag that is read now.
    Name name_;
    std::string_view tagName_;
    bool selfClosing_ = false, can_ = false;
    std::uint32_t index_ = 0, typeIndex_ = 0;
    std::vector<Place> places_;
    std::vector<Attribute> attributes_;
    bool attributesRead_ = false, attributesChanged_ = false;
};

}  // namespace pechka::html
