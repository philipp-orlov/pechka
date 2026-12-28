// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Markdown as Bun reads it (`Bun.markdown`): the blocks and inlines of CommonMark and GFM, in UTF-8, and what is written of them.
#pragma once

#include <cstdint>
#include <cstring>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace pechka::md {

using Text = std::string_view;

struct Options
{
    bool tables, strikethrough, tasklists, wikiLinks, permissiveAtx, noIndentedCode, noHtmlBlocks, noHtmlSpans, tagFilter;
    bool autoUrl, autoWww, autoEmail, headingIds, headingLinks;
};

/// What takes the tables of Unicode, which the engine has.
class Characters
{
public:
    virtual ~Characters() = default;
    virtual bool isPunctuation(char32_t c) = 0;
    /// The text of a label, its spaces made one each, in the case that labels are compared in.
    virtual std::string folded(Text label) = 0;
    /// The columns that a text takes in a terminal.
    virtual int width(Text s) = 0;
};

/// The memory of a document, given back as one.
class Arena
{
public:
    Arena();
    ~Arena();
    Arena(const Arena&) = delete;
    Arena& operator=(const Arena&) = delete;
    void* take(std::size_t bytes)
    {
        bytes = (bytes + 7) & ~std::size_t(7);
        if (bytes > left_)
            grow(bytes);
        void* const at = at_;
        at_ += bytes;
        left_ -= bytes;
        return at;
    }
    template <class T>
    T* make() { return new (take(sizeof(T))) T(); }

private:
    void grow(std::size_t bytes);
    std::vector<std::pair<std::unique_ptr<char[]>, std::size_t>> parts_;
    char* at_ = nullptr;
    std::size_t left_ = 0;
};

/// An array in an arena.
template <class T>
struct List
{
    T* data = nullptr;
    std::uint32_t size = 0, room = 0;

    void push(Arena& arena, const T& value)
    {
        if (size == room) {
            room = room ? 2 * room : 4;
            T* const more = static_cast<T*>(arena.take(room * sizeof(T)));
            if (size)
                std::memcpy(static_cast<void*>(more), data, size * sizeof(T));
            data = more;
        }
        data[size++] = value;
    }
    const T& operator[](std::uint32_t i) const { return data[i]; }
    T& last() const { return data[size - 1]; }
    T* begin() const { return data; }
    T* end() const { return data + size; }
};

struct Block
{
    enum Kind : std::uint8_t { Doc, Quote, Bullets, Item, Para, Heading, Code, Html, Rule, Table };

    Kind kind = Doc;
    bool open = true, fenced = false, ordered = false, tight = true;
    signed char task = -1;  ///< 0 or 1 for an item of a task list
    int mark = 0;           ///< the character of a fence, of a bullet, or after the number of an item
    int level = 0;          ///< of a heading; the kind of an HTML block (`kHtmlEnds`), the number that a list starts with
    int fenceSize = 0, fenceOff = 0, padding = 0, markerOff = 0, startLine = 0;
    Block *parent = nullptr, *first = nullptr, *last = nullptr, *prev = nullptr, *next = nullptr;
    List<Text> lines;       ///< of a paragraph still open, of code, of HTML
    Text s;                 ///< the inlines of a paragraph or a heading, the info string of code
    List<std::uint8_t> align;  ///< of the columns of a table (`Align`)
    List<List<Text>> rows;     ///< of a table, its head first

    bool container() const { return kind <= Item; }
};
enum Align : std::uint8_t { None, Left, Right, Center };

struct Node
{
    enum Kind : std::int8_t { Head = -1, Plain, Code, Html, Break, SoftBreak, Em, Strong, Del, Link, Image, Wiki, Nul };
    enum Use : std::uint8_t { Opened = 1, Closed = 2, Permissive = 4, Automatic = 8 };

    Kind kind = Plain;
    std::uint8_t use = 0;
    bool titled = false;
    const char* before = "";  ///< of a link found in the text: what its destination starts with
    Text s;                   ///< the text; the destination of a link
    Text title;
    Node *prev = nullptr, *next = nullptr, *child = nullptr;
    std::int64_t at = -1;     ///< where it starts in the source; of a permissive link where it was found
};

struct Reference
{
    Text destination, title;
    bool titled = false, setext = false;
};

/// A document: its blocks, and the inlines of each text when asked for.
class Document
{
public:
    Document(Text source, const Options& options, Characters& characters);

    const Block& blocks() const { return *root_; }
    /// The inlines of a text of a block, the first of them.
    Node* inlines(Text s);
    /// Those of a cell of a table, where `\|` is a bar.
    Node* cell(Text s);

    const Options options;
    Characters& characters;
    Arena arena;
    std::unordered_map<std::string, Reference> references;

private:
    Block* root_;
};

Text trimEnd(Text s);
/// The first word of an info string.
Text language(Text info);
/// The text of inlines without their marks. `brk`: what a line break gives.
void plainText(const Node* list, bool forSlug, char brk, std::string& out);

/// The ids of the headings of a document.
class Slugs
{
public:
    std::string of(const Node* list);

private:
    std::unordered_map<std::string, int> seen_;
};

/// The text that a buffer grows by.
class Out
{
public:
    explicit Out(std::size_t room) : data_(new char[room]), at_(data_.get()), end_(at_ + room) {}
    void add(Text s)
    {
        if (s.empty())
            return;
        if (s.size() > std::size_t(end_ - at_))
            grow(s.size());
        std::memcpy(at_, s.data(), s.size());
        at_ += s.size();
    }
    template <std::size_t N>
    void add(const char (&s)[N])
    {
        if (std::size_t(end_ - at_) < N)
            grow(N);
        std::memcpy(at_, s, N - 1);
        at_ += N - 1;
    }
    void add(char c)
    {
        if (at_ == end_)
            grow(1);
        *at_++ = c;
    }
    void fill(char c, std::size_t n)
    {
        if (n > std::size_t(end_ - at_))
            grow(n);
        std::memset(at_, c, n);
        at_ += n;
    }
    Text text() const { return {data_.get(), std::size_t(at_ - data_.get())}; }

private:
    void grow(std::size_t more);
    std::unique_ptr<char[]> data_;
    char *at_, *end_;
};

void writeHtml(Document& document, Out& out);

struct AnsiOptions
{
    bool colors, hyperlinks, kitty, light;
    double columns;  ///< the width to wrap at; 0: no wrap
};
/// `file(source)`: the bytes of an image that is a file here, for a terminal that shows it.
class Images
{
public:
    virtual ~Images() = default;
    virtual bool file(Text source, std::string& base64Path) = 0;
};
void writeAnsi(Document& document, const AnsiOptions& options, Images& images, Out& out);

/// What js/bun/markdown.js makes of a document, in the order it is read. Numbers are kinds (`Block::Kind`, 16 more for
/// `Node::Kind`) and what goes with them; 0 ends the children.
class Events
{
public:
    virtual ~Events() = default;
    virtual void number(int n) = 0;
    virtual void text(Text s) = 0;
    virtual void nothing() = 0;
};
void tell(Document& document, Events& events);

}  // namespace pechka::md
