// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// native.html: the rewriter of an HTML document (html_rewriter.hpp) for js/web/html_rewriter.js, which calls the handlers.
//   selectors(registrations) -> their handle for `create`: see `registrationOf`
//   create(selectors, text, comments, doctype, end) -> handle; the numbers count the handlers of the document
//   feed(handle, string or view, last)
//   next(handle, state) -> the string of a chunk of text, or the number of another event; `state` (an Int32Array of 3 and one
//     for each registration) gets what the event is about
//   answer(handle, before, instead, after), answerElement(handle, flags, before, instead, afterStart, ends, name),
//   answerEndTag(handle, before, name, removed, after)
//   listening(handle, comments) -> the numbers of the registrations whose handlers of text (of comments) listen
//   text, tagName, attributes, getAttribute, setAttribute, removeAttribute: of the event
//   markdown(source, options, isPunctuation, fold) -> HTML; the options are a bit each, in the order of `md::Options`.
//     markdownEvents(…) -> what `md::Events` says, in an array; markdownAnsi(…, style, columns, imagePath) -> text for a terminal,
//     or undefined when it needs the widths of characters, which are not set yet (native.text.setWidths)
//   take(handle, asText) -> what was written since the last time, or undefined; written(handle) -> whether there is any
#include <algorithm>
#include <cstring>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>

#include "html_rewriter.hpp"
#include "markdown.hpp"
#include "pechka/rt/runtime.hpp"
#include "text_codec.hpp"
#include "text_width.hpp"

namespace pechka {

namespace {

using html::Rewriter;
using script::CallInfo;
using script::Value;

const int kKey = 0, kSelectorsKey = 0;
using Registrations = std::shared_ptr<const std::vector<html::Registration>>;

struct Document
{
    Rewriter rewriter;
    Value input;  ///< the string that the rewriter reads
};
Rewriter& rewriterOf(CallInfo& ci) { return static_cast<Document*>(ci.arg(0).nativeHandle(&kKey))->rewriter; }

/// An argument's text in UTF-8, or the bytes of a view, for as long as this lives.
struct Input
{
    std::string kept;
    std::string_view view;

    explicit Input(const Value& v)
    {
        if (!v.isString()) {
            const Value::Bytes b = v.bytes();
            view = {reinterpret_cast<const char*>(b.data), b.size};
            return;
        }
        view = v.latin1();
        if (view.data() && isAscii(view))
            return;
        std::string s = v.toString();
        if (s.find('\xED') == std::string::npos) {
            kept = std::move(s);
            view = kept;
            return;
        }
        // (A lone surrogate is three bytes that are not UTF-8: U+FFFD, once.)
        for (std::size_t i = 0; i < s.size(); ++i) {
            if (static_cast<unsigned char>(s[i]) == 0xED && i + 2 < s.size() && static_cast<unsigned char>(s[i + 1]) >= 0xA0) {
                kept += "\xEF\xBF\xBD";
                i += 2;
            } else {
                kept += s[i];
            }
        }
        view = kept;
    }
};
struct Optional
{
    std::optional<Input> input;
    explicit Optional(const Value& v)
    {
        if (v.isString())
            input.emplace(v);
    }
    const std::string_view* get() const noexcept { return input ? &input->view : nullptr; }
};

/// Reads what `flat` in js/web/html_rewriter.js has written.
struct Flat
{
    const Value& list;
    std::uint32_t at = 0;

    int number() { return list.get(at++).toInt(); }
    /// Text with one character for each byte.
    std::string bytes()
    {
        const Value v = list.get(at++);
        if (const std::string_view narrow = v.latin1(); narrow.data())
            return std::string(narrow);
        const std::u16string_view units = v.units();
        return std::string(units.begin(), units.end());
    }
    html::Name name()
    {
        html::Name n;
        n.set(bytes());
        return n;
    }
    std::vector<html::Condition> conditions()
    {
        std::vector<html::Condition> all;
        all.resize(std::size_t(number()));
        for (html::Condition& c : all) {
            c.kind = html::Condition::Kind(number());
            switch (c.kind) {
            case html::Condition::Id: case html::Condition::Class: c.value = bytes(); break;
            case html::Condition::Attr: {
                c.name = bytes();
                const std::string op = bytes();
                c.op = op.empty() ? 0 : op[0];
                c.value = bytes();
                c.fold = number() != 0;
                break;
            }
            case html::Condition::Nth:
                c.a = number();
                c.b = number();
                c.fold = number() != 0;
                break;
            case html::Condition::Not:
                c.star = number() != 0;
                c.tags.resize(std::size_t(number()));
                for (html::Name& t : c.tags)
                    t = name();
                c.conditions = conditions();
            }
        }
        return all;
    }
};
/// A registration as numbers and strings: which handlers it has (1 element, 2 text, 4 comments) and what its selectors look at
/// (8 ancestors, 16 types), then the count of its selectors, and each as the count of its parts and the parts from the subject on.
html::Registration registrationOf(const Value& list)
{
    Flat in{list};
    html::Registration r;
    const int flags = in.number();
    r.element = flags & 1;
    r.text = flags & 2;
    r.comments = flags & 4;
    r.ancestors = flags & 8;
    r.types = flags & 16;
    r.selectors.resize(std::size_t(in.number()));
    for (html::Selector& s : r.selectors) {
        s.resize(std::size_t(in.number()));
        for (html::Compound& c : s) {
            const int bits = in.number();  // 1: it has a tag, 2: it matches nothing, 4: `child`
            c.named = bits & 1;
            c.never = bits & 2;
            c.child = bits & 4;
            if (c.named)
                c.tag = in.name();
            c.conditions = in.conditions();
        }
    }
    return r;
}

md::Options markdownOptions(const Value& bits)
{
    const int b = bits.toInt();
    int at = 0;
    const auto next = [&] { return (b >> at++ & 1) != 0; };
    return {next(), next(), next(), next(), next(), next(), next(), next(), next(), next(), next(), next(), next(), next()};
}
/// Asks the program's engine for what it knows of characters.
class AskedCharacters final : public md::Characters
{
public:
    AskedCharacters(script::Context& ctx, const Value& isPunctuation, const Value& fold) : ctx_(ctx), isPunctuation_(isPunctuation), fold_(fold) {}
    bool isPunctuation(char32_t c) override
    {
        thread_local std::unordered_map<char32_t, bool> known;
        const auto [it, made] = known.try_emplace(c, false);
        if (made)
            it->second = isPunctuation_.call({Value(int(c))}).toBool();
        return it->second;
    }
    std::string folded(md::Text label) override { return fold_.call({utf8String(ctx_, label)}).toString(); }
    int width(md::Text s) override
    {
        if (!textWidthReady()) {
            noWidths = true;
            return 0;
        }
        const Value text = utf8String(ctx_, s);
        const std::string_view narrow = text.latin1();
        return narrow.data() ? textWidth(narrow, false, false) : textWidth(text.units(), false, false);
    }
    bool noWidths = false;

private:
    script::Context& ctx_;
    const Value &isPunctuation_, &fold_;
};
struct EventList final : md::Events
{
    script::Context& ctx;
    std::vector<Value> all;
    explicit EventList(script::Context& c) : ctx(c) {}
    void number(int n) override { all.emplace_back(n); }
    void text(md::Text s) override { all.push_back(utf8String(ctx, s)); }
    void nothing() override { all.push_back(Value::undefined()); }
};
struct AskedImages final : md::Images
{
    const Value& ask;
    explicit AskedImages(const Value& f) : ask(f) {}
    bool file(md::Text source, std::string& base64Path) override
    {
        const Value path = ask.call({utf8String(*ask.context(), source)});
        if (path.isString())
            base64Path = path.toString();
        return path.isString();
    }
};

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

}  // namespace

void installHtmlNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("html", n);

    def(ctx, n, "markdown", [&ctx](CallInfo& ci) -> Value {
        const Value source = ci.arg(0), isPunctuation = ci.arg(2), fold = ci.arg(3);
        const Input in(source);
        AskedCharacters characters(ctx, isPunctuation, fold);
        md::Document document(in.view, markdownOptions(ci.arg(1)), characters);
        md::Out out(in.view.size() + in.view.size() / 2 + 256);
        md::writeHtml(document, out);
        return utf8String(ctx, out.text());
    }, 4);
    def(ctx, n, "markdownEvents", [&ctx](CallInfo& ci) -> Value {
        const Value source = ci.arg(0), isPunctuation = ci.arg(2), fold = ci.arg(3);
        const Input in(source);
        AskedCharacters characters(ctx, isPunctuation, fold);
        md::Document document(in.view, markdownOptions(ci.arg(1)), characters);
        EventList events(ctx);
        md::tell(document, events);
        return ctx.array(events.all);
    }, 4);
    // `style`: 1 colors, 2 hyperlinks, 4 the images of the kitty protocol, 8 a light background
    def(ctx, n, "markdownAnsi", [&ctx](CallInfo& ci) -> Value {
        const Value source = ci.arg(0), isPunctuation = ci.arg(2), fold = ci.arg(3), imagePath = ci.arg(6);
        const Input in(source);
        AskedCharacters characters(ctx, isPunctuation, fold);
        md::Document document(in.view, markdownOptions(ci.arg(1)), characters);
        const int style = ci.arg(4).toInt();
        AskedImages images(imagePath);
        md::Out out(2 * in.view.size() + 256);
        md::writeAnsi(document, {(style & 1) != 0, (style & 2) != 0, (style & 4) != 0, (style & 8) != 0, ci.arg(5).toDouble()}, images, out);
        return characters.noWidths ? Value::undefined() : utf8String(ctx, out.text());
    }, 7);
    def(ctx, n, "selectors", [&ctx](CallInfo& ci) -> Value {
        std::vector<html::Registration> all;
        const Value list = ci.arg(0);
        const std::uint32_t count = list.length();
        for (std::uint32_t i = 0; i < count; ++i)
            all.push_back(registrationOf(list.get(i)));
        return ctx.native(&kSelectorsKey, new Registrations(std::make_shared<const std::vector<html::Registration>>(std::move(all))),
                          [](void* p) { delete static_cast<Registrations*>(p); });
    }, 1);
    def(ctx, n, "create", [&ctx](CallInfo& ci) -> Value {
        html::DocumentHandlers of;
        of.text = unsigned(ci.arg(1).toInt());
        of.comments = unsigned(ci.arg(2).toInt());
        of.doctype = unsigned(ci.arg(3).toInt());
        of.end = unsigned(ci.arg(4).toInt());
        return ctx.native(&kKey, new Document{Rewriter(*static_cast<Registrations*>(ci.arg(0).nativeHandle(&kSelectorsKey)), of), Value()},
                          [](void* p) { delete static_cast<Document*>(p); });
    }, 5);
    def(ctx, n, "feed", [](CallInfo& ci) -> Value {
        Document& d = *static_cast<Document*>(ci.arg(0).nativeHandle(&kKey));
        const Value v = ci.arg(1);
        const Input in(v);
        const bool lives = v.isString() && in.kept.empty();
        d.rewriter.feed(in.view, ci.arg(2).toBool(), lives);
        d.input = lives ? v : Value();
        return Value::undefined();
    }, 3);
    def(ctx, n, "next", [&ctx](CallInfo& ci) -> Value {
        Rewriter& r = rewriterOf(ci);
        auto* const state = reinterpret_cast<std::int32_t*>(ci.arg(1).bytes().data);
        const Rewriter::Event event = r.next();
        switch (event) {
        case Rewriter::Event::Text:
            state[0] = r.lastText();
            state[1] = r.textChanged();
            return utf8String(ctx, r.text());
        case Rewriter::Event::Comment: state[1] = r.commentsChanged(); break;
        case Rewriter::Event::EndTag: state[0] = std::int32_t(r.ended()); break;
        case Rewriter::Event::Element:
            state[0] = std::int32_t(r.matched().size());
            state[1] = r.selfClosing() | r.canHaveContent() << 1 | r.removed() << 2;
            state[2] = r.space();
            for (std::size_t i = 0; i < r.matched().size(); ++i)
                state[3 + i] = std::int32_t(r.matched()[i]);
            break;
        default: break;
        }
        return Value(int(event));
    }, 2);
    def(ctx, n, "listening", [&ctx](CallInfo& ci) -> Value {
        const Rewriter& r = rewriterOf(ci);
        const bool comments = ci.arg(1).toBool();
        std::vector<Value> out;
        for (std::size_t i = 0; i < r.registrations(); ++i)
            if (comments ? r.wantsComments(i) : r.wantsText(i))
                out.emplace_back(int(i));
        return ctx.array(out);
    }, 2);
    def(ctx, n, "text", [&ctx](CallInfo& ci) -> Value { return utf8String(ctx, rewriterOf(ci).text()); }, 1);
    def(ctx, n, "tagName", [&ctx](CallInfo& ci) -> Value { return utf8String(ctx, rewriterOf(ci).tagName()); }, 1);
    def(ctx, n, "answer", [](CallInfo& ci) -> Value {
        const Input before(ci.arg(1)), after(ci.arg(3));
        const Optional instead(ci.arg(2));
        rewriterOf(ci).answer(before.view, instead.get(), after.view);
        return Value::undefined();
    }, 4);
    // `flags`: 1 the tag closes itself, 2 its content goes
    def(ctx, n, "answerElement", [](CallInfo& ci) -> Value {
        const int flags = ci.arg(1).toInt();
        const Input before(ci.arg(2)), afterStart(ci.arg(4));
        const Optional instead(ci.arg(3)), name(ci.arg(6));
        Rewriter::ElementAnswer as;
        as.before = before.view;
        as.afterStart = afterStart.view;
        as.instead = instead.get();
        as.name = name.get();
        as.selfClosing = flags & 1;
        as.removeContent = flags & 2;
        as.wantsEnd = ci.arg(5).toBool();
        rewriterOf(ci).answerElement(as);
        return Value::undefined();
    }, 7);
    def(ctx, n, "answerEndTag", [](CallInfo& ci) -> Value {
        const Input before(ci.arg(1)), after(ci.arg(4));
        const Optional name(ci.arg(2));
        rewriterOf(ci).answerEndTag(before.view, name.get(), ci.arg(3).toBool(), after.view);
        return Value::undefined();
    }, 5);
    // attributes(handle) -> [name, value, ...]
    def(ctx, n, "attributes", [&ctx](CallInfo& ci) -> Value {
        std::vector<Value> out;
        for (const html::Attribute& a : rewriterOf(ci).attributes()) {
            out.push_back(utf8String(ctx, a.name));
            out.push_back(utf8String(ctx, a.value));
        }
        return ctx.array(out);
    }, 1);
    def(ctx, n, "getAttribute", [&ctx](CallInfo& ci) -> Value {
        const Input name(ci.arg(1));
        std::string_view value;
        const Rewriter& r = rewriterOf(ci);
        // (Most names are asked for in lower case.)
        std::string lowerCase;
        std::string_view key = name.view;
        if (std::any_of(key.begin(), key.end(), [](char c) { return c >= 'A' && c <= 'Z'; }))
            key = lowerCase = html::lower(key);
        return r.attribute(key, value) ? utf8String(ctx, value) : Value::null();
    }, 2);
    def(ctx, n, "setAttribute", [](CallInfo& ci) -> Value {
        const Input name(ci.arg(1)), value(ci.arg(2));
        rewriterOf(ci).setAttribute(name.view, value.view);
        return Value::undefined();
    }, 3);
    def(ctx, n, "removeAttribute", [](CallInfo& ci) -> Value {
        const Input name(ci.arg(1));
        rewriterOf(ci).removeAttribute(name.view);
        return Value::undefined();
    }, 2);
    def(ctx, n, "written", [](CallInfo& ci) -> Value { return Value(!rewriterOf(ci).output().empty()); }, 1);
    def(ctx, n, "take", [&ctx](CallInfo& ci) -> Value {
        std::string& out = rewriterOf(ci).output();
        if (out.empty())
            return Value::undefined();
        Value whole;
        if (ci.arg(1).toBool()) {
            whole = utf8String(ctx, out);
        } else {
            whole = ctx.newUint8ArrayUncleared(out.size());
            std::memcpy(whole.bytes().data, out.data(), out.size());
        }
        out = {};
        return whole;
    }, 2);
}

}  // namespace pechka
