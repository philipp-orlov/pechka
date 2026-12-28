// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Markdown for a terminal, as Bun prints it (`Bun.markdown.ansi`): styles, box drawing, words wrapped at `columns`, and the
// colors that Bun gives JavaScript and TypeScript in a block of code.
#include <algorithm>
#include <iterator>

#include "markdown.hpp"

namespace pechka::md {

namespace {

constexpr Text kReset = "\x1b[0m", kFaint = "\x1b[2m", kNoFaint = "\x1b[22m", kNoColor = "\x1b[39m", kNoColors = "\x1b[39m\x1b[49m";

inline int at(Text s, std::size_t i) { return i < s.size() ? static_cast<unsigned char>(s[i]) : -1; }
inline bool isDigit(int c) { return c >= '0' && c <= '9'; }
/// (A character beyond ASCII counts as a letter.)
inline bool isIdStart(int c) { return c >= 0x80 || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_' || c == '$'; }
inline bool isIdPart(int c) { return isIdStart(c) || isDigit(c); }

// ---- the colors of a line of JavaScript or TypeScript ----

constexpr Text kMagenta[] = {"async", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "do", "else",
                             "export", "extends", "finally", "for", "function", "if", "import", "in", "instanceof", "let", "new", "package",
                             "return", "static", "super", "switch", "throw", "try", "typeof", "var", "void", "while", "with", "yield"};
constexpr Text kBlue[] = {"abstract", "any", "as", "boolean", "declare", "enum", "implements", "interface", "namespace", "never", "number",
                          "object", "private", "protected", "public", "readonly", "string", "symbol", "type", "unknown"};
constexpr Text kYellow[] = {"false", "null", "this", "true", "undefined"};
constexpr Text kHighlighted[] = {"js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "javascript", "typescript"};
template <std::size_t N>
bool among(const Text (&words)[N], Text word) { return std::find(std::begin(words), std::end(words), word) != std::end(words); }
Text colorOf(Text word)
{
    return among(kMagenta, word) ? "\x1b[35m" : among(kBlue, word) ? "\x1b[34m" : among(kYellow, word) ? "\x1b[33m" : word == "delete" ? "\x1b[31m" : Text();
}

/// One line with Bun's colors. Each line stands alone: a comment or a template that goes on to the next line is plain.
void highlight(Text s, Out& out)
{
    Text prev;  // the last word of the language, while what followed could not end its effect
    const auto put = [&](Text open, Text text) {
        out.add(kReset);
        out.add(open);
        out.add(text);
        out.add(kReset);
    };
    const std::size_t n = s.size();
    for (std::size_t i = 0; i < n;) {
        const int c = at(s, i);
        std::size_t j = i + 1;
        if (isIdStart(c)) {
            while (isIdPart(at(s, j)))
                ++j;
            const Text word = s.substr(i, j - i), color = colorOf(word);
            if (!color.empty()) {
                put(color, word);
                // ('as' leaves the word before it in effect.)
                if (word != "as")
                    prev = word;
            } else if (prev == "new" && at(s, j) == '(') {
                put("\x1b[1m", word);
                prev = {};
            } else if (prev == "type" || prev == "interface" || prev == "declare" || prev == "namespace" || prev == "abstract") {
                put("\x1b[1m\x1b[34m", word);  // a name that is no word of the language
                prev = {};
            } else if (prev == "import") {
                if (word == "from") {
                    put("\x1b[35m", word);
                    prev = {};
                } else {
                    out.add(word);
                }
            } else {
                out.add(word);
                prev = {};
            }
        } else if (isDigit(c)) {
            for (bool hex = false; j < n; ++j) {
                const int d = at(s, j), l = d | 32;
                if (d == 'n') {  // ends a BigInt
                    ++j;
                    break;
                }
                if (l == 'x')
                    hex = true;
                else if (!(isDigit(d) || d == '.' || d == '_' || l == 'e' || l == 'b' || l == 'o' || (hex && l >= 'a' && l <= 'f')))
                    break;
            }
            put("\x1b[33m", s.substr(i, j - i));
            prev = {};
        } else if (c == '"' || c == '\'') {
            while (j < n && at(s, j) != c)
                j += s[j] == '\\' ? 2 : 1;
            j = std::min(j + 1, n);
            put("\x1b[32m", s.substr(i, j - i));
            prev = {};
        } else if (c == '`') {
            out.add(kReset);
            out.add("\x1b[32m`");
            for (;;) {
                if (j >= n) {
                    out.add(kReset);
                    break;
                }
                if (s[j] == '\\') {
                    out.add(s.substr(j, 2));
                    j += 2;
                } else if (s[j] == '`') {
                    out.add('`');
                    out.add(kReset);
                    ++j;
                    break;
                } else if (s[j] == '$' && at(s, j + 1) == '{') {
                    // The code of a substitution goes up to the first brace that closes.
                    const std::size_t end = std::min(s.find('}', j + 2), n);
                    out.add(kReset);
                    out.add("${");
                    highlight(s.substr(j + 2, end - j - 2), out);
                    if (end < n)
                        out.add('}');
                    out.add(kReset);
                    out.add("\x1b[32m");
                    j = std::min(end + 1, n);
                } else {
                    out.add(s[j++]);
                }
            }
            j = std::min(j, n);
            prev = {};
        } else if (c == '/' && at(s, j) == '/') {
            put(kFaint, s.substr(i));
            j = n;
        } else if (std::size_t end; c == '/' && at(s, j) == '*' && (end = s.find("*/", i + 3)) != Text::npos) {
            j = end + 2;
            put(kFaint, s.substr(i, j - i));
            prev = {};
        } else if (c == ';') {
            put("\x1b[2m", ";");
            prev = {};
        } else if (c == '<') {
            put({}, "<");
            prev = {};
        } else if (c == '.') {
            // A method that is called: the dot and the name, when '(' follows at once.
            if (at(s, j) == '#')
                ++j;
            while (isIdPart(at(s, j)))
                ++j;
            if (j > i + 1 && at(s, j) == '(' && s[j - 1] != '#') {
                put("\x1b[3m\x1b[1m", s.substr(i, j - i));
            } else {
                out.add('.');
                j = i + 1;
            }
            prev = {};
        } else {
            out.add(s[i]);
        }
        i = j;
    }
}

// ---- the writer ----

class AnsiWriter
{
public:
    AnsiWriter(Document& document, const AnsiOptions& o, Images& images, Out& out)
        : d_(document), images_(images), out_(&out), colors_(o.colors), links_(o.colors && o.hyperlinks), kitty_(o.colors && o.kitty),
          columns_(o.columns >= 1 ? std::int64_t(std::min(o.columns, 1e15)) : 0), limit_(columns_),
          codeOpen_(o.light ? "\x1b[48;5;254m\x1b[38;5;124m" : "\x1b[48;5;236m\x1b[38;5;215m")
    {
    }

    void blocks(const Block* b, bool tight)
    {
        for (; b; b = b->next)
            block(*b, tight);
    }

private:
    using Columns = std::int64_t;
    /// The inline content of a block, before it is laid out in lines.
    struct Piece
    {
        enum Kind : std::uint8_t { Word, Space, Code, Break, Raw } kind;
        std::int8_t style = 0;  ///< of a code: 1 opens a style that a cut word gives again on its next line, -1 ends the last one
        bool whole = false;     ///< not broken at its spaces: it moves to the next line as one, and is cut only when longer than a line
        Text text;
        Columns width = 0;
        Text before;            ///< a code that goes with the word to the next line
    };
    struct Line
    {
        std::string text;
        Columns width;
    };

    Columns widthOf(Text s) const
    {
        for (const char c : s)
            if (c < 0x20 || c > 0x7E)
                return d_.characters.width(s);
        return Columns(s.size());
    }
    Text keep(Text s)
    {
        char* const made = static_cast<char*>(d_.arena.take(s.size()));
        std::memcpy(made, s.data(), s.size());
        return {made, s.size()};
    }
    void put(Text s) { out_->add(s); }
    void styled(Text codes, Text s)
    {
        if (colors_)
            put(codes);
        put(s);
        if (colors_)
            put(kReset);
    }
    void repeat(Text s, Columns n)
    {
        for (; n > 0; --n)
            put(s);
    }

    Columns prefixWidth() const { return quotes_ * 2 + indent_; }
    void prefix()
    {
        if (quotes_) {
            if (colors_)
                put("\x1b[38;5;242m");
            repeat(colors_ ? Text("│ ") : Text("| "), quotes_);
            if (colors_)
                put(kNoColor);
        }
        out_->fill(' ', std::size_t(indent_));
    }
    void startLine()
    {
        prefix();
        column_ = prefixWidth();
    }
    void blankLine()
    {
        if (afterMarker_)
            put("\n");
        afterMarker_ = false;
        if (!needBlank_)
            return;
        needBlank_ = false;
        if (quotes_) {
            if (colors_)
                put("\x1b[38;5;242m");
            repeat(colors_ ? Text("│ ") : Text("| "), quotes_ - 1);
            put(colors_ ? Text("│") : Text("|"));
            if (colors_)
                put(kNoColor);
        }
        put("\n");
    }

    void code(Text s, int style = 0)
    {
        if (colors_)
            pieces_.push_back({Piece::Code, std::int8_t(style), false, s, 0, {}});
    }
    void unit(Text s) { pieces_.push_back({Piece::Word, 0, true, s, widthOf(s), {}}); }
    void text(Text s)
    {
        if (limit_ == 0) {
            pieces_.push_back({Piece::Word, 0, false, s, widthOf(s), {}});
            return;
        }
        for (std::size_t i = 0; i < s.size();) {
            if (s[i] == ' ') {
                if (pieces_.empty() || pieces_.back().kind != Piece::Space)
                    space();
                ++i;
                continue;
            }
            const std::size_t end = std::min(s.find(' ', i), s.size());
            const Text word = s.substr(i, end - i);
            pieces_.push_back({Piece::Word, 0, inCell_, word, widthOf(word), {}});
            i = end;
        }
    }
    void space() { pieces_.push_back({Piece::Space, 0, false, {}, 0, {}}); }
    void style(Text on, Text off, const Node* children)
    {
        code(on, 1);
        const std::size_t size = enclosing_.size();
        enclosing_ += on;
        inlines(children);
        enclosing_.resize(size);
        code(off, -1);
        code(base_);
    }
    /// The styles that hold again after one that ends all.
    void styleAgain()
    {
        if (colors_)
            code(enclosing_.empty() ? base_ : keep(std::string(base_) + enclosing_));
    }

    /// Writes the pieces as lines: a space becomes a line break when the words up to the next space do not fit.
    void layout()
    {
        std::vector<Piece> list;
        list.swap(pieces_);
        std::vector<Text> open;
        std::vector<const Piece*> held;
        bool pending = false;
        const Columns start = prefixWidth(), line = limit_ - start;
        const auto flush = [&] {
            for (const Piece* c : held) {
                put(c->text);
                if (c->style == 1)
                    open.push_back(c->text);
                else if (c->style == -1 && !open.empty())
                    open.pop_back();
            }
            held.clear();
        };
        const auto newLine = [&](bool reset) {
            reset = reset && !open.empty();
            if (reset)
                put(inCell_ ? kReset : kNoColors);
            put("\n");
            startLine();
            if (reset)
                for (const Text s : open)
                    put(s);
        };
        const auto blank = [&] {
            put(" ");
            ++column_;
        };
        for (std::size_t i = 0; i < list.size(); ++i) {
            const Piece& x = list[i];
            switch (x.kind) {
            case Piece::Code:
                // (A code after a space waits for the word: the line may break in between.)
                held.push_back(&x);
                if (!pending)
                    flush();
                continue;
            case Piece::Space:
                if (pending && (limit_ == 0 || column_ < limit_))
                    blank();
                else if (pending)
                    newLine(true);
                flush();
                pending = true;
                continue;
            case Piece::Break:
                pending = false;
                flush();
                newLine(false);
                continue;
            case Piece::Raw:
                if (pending)
                    put(" ");
                pending = false;
                flush();
                put(x.text);
                column_ = 0;
                continue;
            case Piece::Word: break;
            }
            const Columns w = x.width;
            if (limit_ == 0) {
                if (pending)
                    blank();
            } else if (pending) {
                // The words up to the next space stay together when a line can hold them.
                Columns run = 0;
                bool codes = false;
                std::size_t j = i;
                for (; j < list.size() && list[j].kind != Piece::Space && list[j].kind != Piece::Break; ++j) {
                    run += list[j].width;
                    codes = codes || list[j].kind == Piece::Code;
                }
                // (In a table cell the space after the words has to fit too.)
                if (inCell_ && j < list.size() && list[j].kind == Piece::Space)
                    ++run;
                if (column_ + 1 + run <= limit_)
                    blank();
                else if (column_ > start && run <= line)
                    newLine(inCell_ || codes);
                else if (column_ + 1 + w <= limit_)
                    blank();
                else if (column_ > start && (w <= line || x.whole))
                    newLine(true);
                else
                    blank();
            } else if (column_ + w > limit_ && column_ > start && (w <= line || x.whole)) {
                newLine(true);
            }
            pending = false;
            flush();
            put(x.before);
            if (limit_ == 0 || column_ + w <= limit_) {
                put(x.text);
                column_ += w;
                continue;
            }
            // Longer than what is left of the line: cut where the line ends.
            for (std::size_t p = 0; p < x.text.size();) {
                const auto c = static_cast<unsigned char>(x.text[p]);
                const Text one = x.text.substr(p, c < 0x80 ? 1 : c < 0xE0 ? 2 : c < 0xF0 ? 3 : 4);
                const Columns cw = widthOf(one);
                if (column_ + cw > limit_ && column_ > start)
                    newLine(true);
                put(one);
                column_ += cw;
                p += one.size();
            }
        }
        flush();
    }

    void inlines(const Node* x)
    {
        for (; x; x = x->next) {
            switch (x->kind) {
            case Node::Plain: text(x->s); break;
            case Node::Code: {
                code(codeOpen_, 1);
                Text s = x->s;
                if (s.find('\n') != Text::npos) {
                    std::string one(s);
                    std::replace(one.begin(), one.end(), '\n', ' ');
                    s = keep(one);
                }
                unit(s);
                code(kNoColors, -1);
                styleAgain();
                break;
            }
            case Node::Html:
                code(kFaint);
                text(x->s);
                if (colors_)
                    code(base_.empty() && enclosing_.empty() ? kNoFaint : keep(std::string(kNoFaint) + std::string(base_) + enclosing_));
                break;
            case Node::SoftBreak:
                if (limit_ == 0)
                    text(" ");
                else
                    space();
                break;
            case Node::Break: pieces_.push_back({Piece::Break, 0, false, {}, 0, {}}); break;
            case Node::Em: style("\x1b[3m", "\x1b[23m", x->child); break;
            case Node::Strong: style("\x1b[1m", kNoFaint, x->child); break;
            case Node::Del: style("\x1b[9m", "\x1b[29m", x->child); break;
            case Node::Link: {
                const Text href = *x->before ? keep(std::string(x->before) + std::string(x->s)) : x->s;
                if (links_)
                    code(keep("\x1b]8;;" + std::string(href) + "\x1b\\"));
                code("\x1b[34m\x1b[4m", 1);
                inlines(x->child);
                code("\x1b[24m\x1b[39m", -1);
                styleAgain();
                if (links_) {
                    code("\x1b]8;;\x1b\\");
                    break;
                }
                // (The space before the bracket is no place for a line break, and each bracket takes its code with it to the next line.)
                const Text faint = colors_ ? kFaint : Text();
                pieces_.push_back({Piece::Word, 0, false, " (", 2, faint});
                unit(href);
                pieces_.push_back({Piece::Word, 0, false, ")", 1, faint});
                code("\x1b[39m\x1b[22m");
                styleAgain();
                break;
            }
            case Node::Image: image(*x); break;
            case Node::Wiki:
                code("\x1b[34m", inCell_);
                pieces_.push_back({Piece::Word, 0, false, "[[", 2, {}});
                inlines(x->child);
                pieces_.push_back({Piece::Word, 0, false, "]]", 2, {}});
                code(kNoColor, -int(inCell_));
                styleAgain();
                break;
            case Node::Nul: text("\xEF\xBF\xBD"); break;
            default: break;
            }
        }
    }
    void image(const Node& x)
    {
        if (std::string path; kitty_ && images_.file(x.s, path)) {
            pieces_.push_back({Piece::Raw, 0, false, keep("\x1b_Ga=T,t=f,f=100,q=2;" + path + "\x1b\\\n"), 0, {}});
            return;
        }
        std::string alt;
        plainText(x.child, false, ' ', alt);
        if (alt.empty())
            alt = "(image)";
        if (links_)
            code(keep("\x1b]8;;" + std::string(x.s) + "\x1b\\"));
        code("\x1b[35m");
        // (The mark and the first word stay on one line.)
        const std::size_t space = limit_ == 0 ? std::string::npos : alt.find(' ');
        const Text first = keep((colors_ ? "📷 " : "[img] ") + alt.substr(0, space));
        pieces_.push_back({Piece::Word, 0, false, first, widthOf(first), {}});
        if (space != std::string::npos)
            text(keep(Text(alt).substr(space)));
        if (colors_)
            code(base_.empty() ? kReset : keep(std::string(kReset) + std::string(base_)));
        if (links_)
            code("\x1b]8;;\x1b\\");
    }

    /// A cell of a table as lines no wider than `w` (0: one line).
    std::vector<Line> cellLines(Text source, Columns w)
    {
        Out* const out = out_;
        const Columns column = column_, limit = limit_, quotes = quotes_, indent = indent_;
        Out own(source.size() * 2 + 64);
        out_ = &own;
        column_ = quotes_ = indent_ = 0;
        limit_ = w;
        inCell_ = true;
        if (!source.empty())
            inlines(d_.cell(source));
        layout();
        std::vector<Line> lines;
        for (Text rest = own.text();;) {
            const std::size_t end = rest.find('\n');
            const Text line = rest.substr(0, end);
            lines.push_back({std::string(line), widthOf(withoutCodes(line))});
            if (end == Text::npos)
                break;
            rest.remove_prefix(end + 1);
        }
        inCell_ = false;
        out_ = out;
        column_ = column;
        limit_ = limit;
        quotes_ = quotes;
        indent_ = indent;
        return lines;
    }
    Text withoutCodes(Text s)
    {
        if (s.find('\x1b') == Text::npos)
            return s;
        std::string plain;
        for (std::size_t i = 0; i < s.size();) {
            if (s[i] == '\x1b') {
                std::size_t j = i + 2;
                if (at(s, i + 1) == '[') {
                    while (isDigit(at(s, j)) || at(s, j) == ';')
                        ++j;
                    if (at(s, j) == 'm') {
                        i = j + 1;
                        continue;
                    }
                } else if (s.substr(i + 1, 4) == "]8;;" && (j = s.find('\x1b', i + 5)) != Text::npos && at(s, j + 1) == '\\') {
                    i = j + 2;
                    continue;
                }
            }
            plain += s[i++];
        }
        return keep(plain);
    }

    void rule(const std::vector<Columns>& w, Text left, Text middle, Text right)
    {
        startLine();
        if (colors_)
            put(kFaint);
        for (std::size_t i = 0; i < w.size(); ++i) {
            put(!colors_ ? Text("+") : i ? middle : left);
            repeat(colors_ ? Text("─") : Text("-"), w[i] + 2);
        }
        if (w.empty())
            put(colors_ ? left : Text("+"));
        put(colors_ ? right : Text("+"));
        if (colors_)
            put(kReset);
        put("\n");
    }
    void table(const Block& b)
    {
        const std::size_t n = b.align.size;
        const auto cellOf = [](const List<Text>& row, std::size_t i) { return i < row.size ? row[std::uint32_t(i)] : Text(); };
        std::vector<Columns> w(n, 3);
        for (const List<Text>& row : b.rows)
            for (std::size_t i = 0; i < n; ++i)
                w[i] = std::max(w[i], cellLines(cellOf(row, i), 0)[0].width);
        if (columns_ > 0) {
            // Too wide: the widest column gives a column at a time.
            const Columns room = columns_ - prefixWidth() - Columns(3 * n + 1);
            Columns total = 0;
            for (const Columns x : w)
                total += x;
            for (; total > room; --total) {
                const auto widest = std::max_element(w.begin(), w.end());
                if (widest == w.end() || *widest <= 3)
                    break;
                --*widest;
            }
        }
        const Text bar = colors_ ? Text("│") : Text("|");
        rule(w, "┌", "┬", "┐");
        for (std::uint32_t r = 0; r < b.rows.size; ++r) {
            std::vector<std::vector<Line>> cells;
            std::size_t height = 1;
            for (std::size_t i = 0; i < n; ++i) {
                cells.push_back(cellLines(cellOf(b.rows[r], i), w[i]));
                height = std::max(height, cells[i].size());
            }
            for (std::size_t k = 0; k < height; ++k) {
                startLine();
                styled(kFaint, bar);
                for (std::size_t i = 0; i < n; ++i) {
                    const Line* const line = k < cells[i].size() ? &cells[i][k] : nullptr;
                    const Columns extra = std::max<Columns>(0, w[i] - (line ? line->width : 0));
                    const Columns left = b.align[std::uint32_t(i)] == Right ? extra : b.align[std::uint32_t(i)] == Center ? extra >> 1 : 0;
                    put(" ");
                    if (r == 0 && colors_)
                        put("\x1b[1m");
                    out_->fill(' ', std::size_t(left));
                    if (line)
                        put(line->text);
                    if (r == 0 && colors_)
                        put(kReset);
                    out_->fill(' ', std::size_t(extra - left) + 1);
                    styled(kFaint, bar);
                }
                put("\n");
            }
            if (r == 0)
                rule(w, "├", "┼", "┤");
        }
        rule(w, "└", "┴", "┘");
    }

    void heading(const Block& b)
    {
        static constexpr Text kColors[] = {"\x1b[1m\x1b[35m", "\x1b[1m\x1b[36m", "\x1b[1m\x1b[33m", "\x1b[1m\x1b[32m", "\x1b[1m\x1b[34m", "\x1b[1m\x1b[37m"};
        blankLine();
        startLine();
        const Columns start = column_;
        limit_ = 0;
        base_ = colors_ ? kColors[b.level - 1] : Text();
        put(base_);
        inlines(d_.inlines(trimEnd(b.s)));
        layout();
        base_ = {};
        limit_ = columns_;
        if (colors_)
            put(kReset);
        put("\n");
        if (b.level <= 2) {
            Columns w = std::max<Columns>(3, column_ - start);
            if (columns_ > 0)
                w = std::min(w, columns_ - prefixWidth());
            prefix();
            if (colors_)
                put(kFaint);
            repeat(colors_ ? (b.level == 1 ? Text("═") : Text("─")) : b.level == 1 ? Text("=") : Text("-"), w);
            if (colors_)
                put(kReset);
            put("\n");
        }
    }
    void codeBlock(const Block& b)
    {
        blankLine();
        const Text lang = language(b.s);
        std::string folded(lang);
        for (char& c : folded)
            c = c >= 'A' && c <= 'Z' ? char(c + 32) : c;
        const bool colored = colors_ && among(kHighlighted, folded);
        if (colors_) {
            put(kFaint);
            prefix();
            if (lang.empty()) {
                put("\x1b[2m┌─");
            } else {
                put("┌─ \x1b[0m\x1b[2m\x1b[3m");
                put(lang);
            }
            put(kReset);
        } else {
            prefix();
            put("+-");
            if (!lang.empty())
                put(" ");
            put(lang);
        }
        put("\n");
        const Text none;
        for (const Text* l = b.lines.size ? b.lines.begin() : &none, *const end = l + std::max(b.lines.size, 1u); l != end; ++l) {
            const Text line = *l;
            prefix();
            put(colors_ ? Text("\x1b[2m│ \x1b[0m") : Text("| "));
            if (colored)
                highlight(line, *out_);
            else
                put(line);
            put("\n");
        }
        prefix();
        styled(kFaint, colors_ ? Text("└─") : Text("+-"));
        put("\n");
    }

    void block(const Block& b, bool tight)
    {
        switch (b.kind) {
        case Block::Para:
            if (afterMarker_) {
                afterMarker_ = needBlank_ = false;
            } else {
                blankLine();
                startLine();
            }
            inlines(d_.inlines(trimEnd(b.s)));
            layout();
            if (tight || !colors_) {
                put("\n");
            } else {
                put(kReset);
                if (column_ > 0)
                    put("\n");
            }
            break;
        case Block::Heading: heading(b); break;
        case Block::Code: codeBlock(b); break;
        case Block::Html:
            if (afterMarker_)
                put("\n");
            afterMarker_ = false;
            for (const Text line : b.lines) {
                // (Each space that starts a line is a text of its own, as the parser gives it.)
                std::size_t j = 0;
                for (; at(line, j) == ' '; ++j)
                    put(colors_ ? Text("\x1b[2m \x1b[22m") : Text(" "));
                column_ = Columns(j);
                if (colors_)
                    put(kFaint);
                text(line.substr(j));
                layout();
                if (!line.empty() && line.back() == ' ' && j < line.size())
                    put(" ");
                put(colors_ ? Text("\x1b[22m\x1b[2m\n\x1b[22m") : Text("\n"));
            }
            break;
        case Block::Rule:
            blankLine();
            prefix();
            if (colors_)
                put(kFaint);
            repeat(colors_ ? Text("─") : Text("-"), (columns_ > 0 ? std::min<Columns>(60, columns_) : 60) - prefixWidth());
            if (colors_)
                put(kReset);
            put("\n");
            break;
        case Block::Quote:
            blankLine();
            ++quotes_;
            blocks(b.first, false);
            --quotes_;
            break;
        case Block::Bullets: {
            if (afterMarker_)
                put("\n");
            afterMarker_ = false;
            Columns number = b.level;
            for (const Block* item = b.first; item; item = item->next, ++number)
                listItem(*item, b, number);
            break;
        }
        case Block::Table:
            blankLine();
            table(b);
            break;
        default: return;
        }
        needBlank_ = true;
    }
    void listItem(const Block& item, const Block& list, Columns number)
    {
        const Columns pad = list.ordered ? 3 : 2;
        Columns width = 0;
        prefix();
        out_->fill(' ', std::size_t(pad));
        if (item.task >= 0) {
            put(colors_ ? (item.task ? Text("\x1b[32m☒ \x1b[0m") : Text("\x1b[2m☐ \x1b[0m")) : item.task ? Text("[x] ") : Text("[ ] "));
            width = colors_ ? 2 : 4;
        } else {
            const std::string mark = list.ordered ? std::to_string(number) + ". " : colors_ ? "• " : "* ";
            styled("\x1b[36m", mark);
            width = list.ordered ? Columns(mark.size()) : 2;
        }
        column_ = prefixWidth() + pad + width;
        indent_ += pad + width;
        afterMarker_ = needBlank_ = true;
        blocks(item.first, list.tight);
        if (afterMarker_)
            put("\n");
        afterMarker_ = false;
        indent_ -= pad + width;
        needBlank_ = false;
    }

    Document& d_;
    Images& images_;
    Out* out_;
    const bool colors_, links_, kitty_;
    const Columns columns_;           ///< the width to wrap at; 0: no wrap
    Columns limit_;                   ///< the same, 0 while nothing wraps (a heading)
    const Text codeOpen_;
    Columns quotes_ = 0, indent_ = 0;  ///< the bars and the spaces that start a line
    Columns column_ = 0;
    bool needBlank_ = false;          ///< the next block comes after an empty line
    bool afterMarker_ = false;        ///< an item's mark ends the output: its first paragraph goes on the same line
    bool inCell_ = false;             ///< a cell of a table: a line there ends its styles
    Text base_;                       ///< a heading's style, given again after each style that ends
    std::string enclosing_;           ///< the styles open around the inline that is read
    std::vector<Piece> pieces_;
};

}  // namespace

void writeAnsi(Document& document, const AnsiOptions& options, Images& images, Out& out)
{
    AnsiWriter(document, options, images, out).blocks(document.blocks().first, false);
}

}  // namespace pechka::md
