// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// bun:sqlite's natives on libsql (match-bun.md T13-05; Q2: libsql files). Databases and statements are numbers:
//   open(path, readonly, create) -> id          (":memory:" and "" are a file of their own, removed on close)
//   close(id), inTransaction(id) -> bool, changes(id) -> [changes, lastInsertRowid]
//   exec(id, sql, params) -> [changes, lastInsertRowid]: every `;`-separated statement
//   prepare(id, sql) -> [stmt, paramsCount]
//   columns(stmt) -> names, finalize(stmt)
//   step(stmt, params, mode, safeIntegers) -> mode 0: undefined, with the changes and the last insert rowid written
//     as two doubles into `counts()`; 1: rows as objects; 2: rows as arrays; 3: the first row as an object or null;
//     4: the first row as an array or null
//   stepArgs(stmt, mode + 8 * safeIntegers, ...values) -> as step, with the positional parameters as the arguments
//     of the call that follow
//   counts() -> the Uint8Array of 16 bytes that step's mode 0 writes
//   defineFunction(id, name, argCount, flags, fn): a SQL function; flags: 1 deterministic, 2 direct only, 4 integers as
//     BigInt; argCount -1: any number
//   defineAggregate(id, name, argCount, flags, start, step, inverse, result): inverse null: no window function
//   setHook(id, fn, safeIntegers): fn(change, table, rowid, schema) for each row written, change 0 insert, 1 update,
//     2 delete; fn null: none
// What a function of these throws is not kept here: bun:sqlite's wrappers keep it, and throw it from the call.
// A statement that only reads, outside a transaction, runs in a read transaction that is kept for the reads that
// follow in the same turn (`readTxn` below): a point query costs a third of one that opens its own.
// params: an array (by position) or an object (by name, its keys with or without `$`, `:`, `@`).
// An error is thrown with the message "CODE\x01message", code as SQLite names it ("SQLITE_CONSTRAINT_NOTNULL"):
// bun:sqlite makes the SQLiteError of it.
#if defined(_WIN32)
#include <io.h>
#include <process.h>
#define getpid _getpid
#define unlink _unlink
#else
#include <unistd.h>
#endif

#include <cmath>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "pechka/rt/runtime.hpp"
#include "sql/error.hpp"
#include "sql/sql.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

/// The files open in this process. libsql opens a file once in a process; a second `new Database(path)`, in this
/// thread or in a worker, gets another handle on the same open store (`openHandle`, `openReader`), as two SQLite
/// connections would be. The first opener's mode is the store's: after a read-only open, later ones are read-only.
struct OpenFiles
{
    struct Entry
    {
        sql::Database base;  ///< holds the store open; programs use handles made from it
        int users = 0;
    };
    std::mutex mutex;
    std::map<std::string, Entry> files;
};
OpenFiles& openFiles()
{
    static OpenFiles all;
    return all;
}

/// The JavaScript functions of one SQL function. The engine's values go at shutdown, before libsql's copies of the
/// callbacks do.
struct Callbacks
{
    Value fn;  ///< of a scalar function; of an aggregate its step
    Value start, inverse, result;
    void clear() { fn = start = inverse = result = Value(); }
};

struct Db
{
    std::map<std::string, std::shared_ptr<Callbacks>> functions;  ///< by "name/argCount"
    std::shared_ptr<Value> hook;  ///< the update hook
    sql::Database db;
    std::string file;  ///< its key in `openFiles`
    std::string temp;  ///< the file of an in-memory database, removed on close
    sql::Transaction read;  ///< the read transaction of this turn's reads, when one is open
};

struct Stmt
{
    sql::Statement st;
    double db = 0;
    std::size_t parameters = 0;
    std::vector<std::string> names;  ///< of the parameters, asked for at the first run with names
    bool borrows = false;  ///< a parameter is the program's bytes: only during a run
    Db* owner = nullptr;  ///< the database, which outlives its statements (close drops them first)
    bool writes = false;
    std::vector<std::string> columns;
    std::vector<Value> keys;  ///< the column names as strings of the engine, made once
    Value like;  ///< an object with these names: the next rows take its shape (Context::objectLike)
    std::size_t likeWidth = 0;  ///< the columns `like` was made for; 0: none
    bool haveColumns = false;
};

struct State
{
    std::map<double, std::shared_ptr<Db>> dbs;
    /// The place of a statement. A finalized one leaves it to another, whose id is not the same: the place + kPlaces for
    /// each use before (an id of `db.prepare` may outlive its database).
    struct Place
    {
        std::unique_ptr<Stmt> stmt;
        double id = 0;
    };
    static constexpr double kPlaces = 16777216;
    std::vector<Place> stmts;
    std::vector<std::uint32_t> freePlaces;
    std::string text;  ///< the UTF-8 of a parameter
    double next = 1;
    std::vector<Value> cells;  ///< the values of the row being made
    std::vector<script::Context::RowCell> rowCells;  ///< the same where the row goes straight into the array of all
    std::vector<Value> blank;  ///< undefined values, for the object that gives rows their shape
    Value counts;  ///< 16 bytes: the changes and the last insert rowid of the last `step` in mode 0
    unsigned char* countsData = nullptr;  ///< where `counts` keeps them (its buffer lives as long as `counts`)
    /// The place of the statement `id`, or null for one that is finalized.
    Place* place(double id)
    {
        if (!(id >= 0))
            return nullptr;
        const std::size_t at = id < kPlaces ? std::size_t(id) : std::size_t(std::uint64_t(id) % std::uint64_t(kPlaces));
        return at < stmts.size() && stmts[at].stmt && stmts[at].id == id ? &stmts[at] : nullptr;
    }
    void finalize(Place& p)
    {
        p.stmt.reset();
        freePlaces.push_back(std::uint32_t(&p - stmts.data()));
    }

    bool readsOpen = false;  ///< some Db has a read transaction, and the end-of-turn hook is set
};

void dropRead(Db& d) noexcept
{
    if (d.read.valid()) {
        try {
            d.read.rollback();
        } catch (...) {
        }
        d.read = sql::Transaction();
    }
}

/// The read transaction a statement of `d` that only reads runs in, or null inside a transaction the program opened
/// (the statement then runs in that). One is kept while it shows the newest data (`Transaction::latest`, two atomic
/// loads), so what a statement sees is what it would see in a transaction of its own. It ends before any statement
/// that writes, and at the end of the turn: no snapshot is held while the program waits.
sql::Transaction* readTxn(Runtime& rt, State& st, Db& d)
{
    if (d.db.inTransaction()) {
        dropRead(d);
        return nullptr;
    }
    if (d.read.valid() && d.read.latest())
        return &d.read;
    dropRead(d);
    d.read = d.db.beginRead();
    if (!st.readsOpen) {
        st.readsOpen = true;
        State* state = &st;
        rt.atTurnEnd([state] {
            state->readsOpen = false;
            for (auto& [id, db] : state->dbs)
                dropRead(*db);
        });
    }
    return &d.read;
}

const char* codeName(const sql::Error& e)
{
    switch (e.code()) {
        case sql::ErrorCode::ConstraintViolation:
            switch (e.constraint()) {
                case sql::Constraint::PrimaryKey: return "SQLITE_CONSTRAINT_PRIMARYKEY";
                case sql::Constraint::Unique: return "SQLITE_CONSTRAINT_UNIQUE";
                case sql::Constraint::NotNull: return "SQLITE_CONSTRAINT_NOTNULL";
                case sql::Constraint::Check: return "SQLITE_CONSTRAINT_CHECK";
                case sql::Constraint::ForeignKey: return "SQLITE_CONSTRAINT_FOREIGNKEY";
                case sql::Constraint::Trigger: return "SQLITE_CONSTRAINT_TRIGGER";
                case sql::Constraint::Datatype: return "SQLITE_CONSTRAINT_DATATYPE";
                default: return "SQLITE_CONSTRAINT";
            }
        case sql::ErrorCode::ReadOnly: return "SQLITE_READONLY";
        case sql::ErrorCode::Busy: return "SQLITE_BUSY";
        case sql::ErrorCode::Interrupted: return "SQLITE_INTERRUPT";
        case sql::ErrorCode::TypeMismatch: return "SQLITE_MISMATCH";
        case sql::ErrorCode::InvalidArgument: return "SQLITE_RANGE";
        case sql::ErrorCode::Ok: return "SQLITE_CANTOPEN";  // only open() throws with Ok: the file could not be opened
        default: return "SQLITE_ERROR";
    }
}

/// A value that SQLite has no type for.
struct BindError
{
};

/// Runs `f`; a libsql error becomes a throw whose message carries SQLite's code (bun:sqlite makes the SQLiteError).
template <class F>
Value guarded(CallInfo& ci, F&& f)
{
    std::string message;
    try {
        return f();
    } catch (const BindError&) {
        ci.fail(script::ErrorCode::TypeError, "Binding expected string, TypedArray, boolean, number, bigint or null");
    } catch (const sql::Error& e) {
        message = std::string(codeName(e)) + "\x01" + e.what();
    } catch (const std::exception& e) {
        message = std::string("SQLITE_ERROR\x01") + e.what();
    }
    ci.fail(script::ErrorCode::Exception, message);
    return Value::undefined();
}

/// A double as SQLite stores it: an integer when it is one (-0 is not), and NaN is NULL.
bool isSqlInteger(double d) { return std::floor(d) == d && std::fabs(d) <= 9007199254740991.0 && !(d == 0 && std::signbit(d)); }

sql::Value toSql(const Value& v)
{
    if (v.isNullish())
        return sql::Value();
    if (v.isBool())
        return sql::Value(std::int64_t(v.toBool() ? 1 : 0));
    if (v.isNumber()) {
        const double d = v.toDouble();
        if (isSqlInteger(d))
            return sql::Value(std::int64_t(d));
        return std::isnan(d) ? sql::Value() : sql::Value(d);
    }
    if (v.isBigInt()) {
        // The low 64 bits, as Bun takes them.
        std::uint64_t u = 0;
        const std::string digits = v.toString();
        for (const char c : digits)
            if (c != '-')
                u = u * 10 + std::uint64_t(c - '0');
        return sql::Value(std::int64_t(digits[0] == '-' ? 0 - u : u));
    }
    if (v.isString())
        return sql::Value(v.toString());
    if (v.isObject()) {
        try {
            const Value::Bytes b = v.bytes();
            return sql::Value::blob(b.data, b.size);
        } catch (const script::Error&) {
        }
    }
    throw BindError();
}

Value toJs(script::Context& ctx, const sql::Value& v, bool safeIntegers)
{
    switch (v.type()) {
        case sql::Type::Null: return Value::null();
        case sql::Type::Integer: {
            const std::int64_t i = v.integer();
            if (safeIntegers)
                return ctx.bigInt64(i);
            return Value(double(i));
        }
        case sql::Type::Real: return Value(v.real());
        case sql::Type::Text: return ctx.text(v.text());  // data: not entered in the table of names
        case sql::Type::Blob: {
            const sql::BlobView b = v.blob();
            Value u8 = ctx.newUint8ArrayUncleared(b.size());
            if (b.size())
                std::memcpy(u8.bytes().data, b.data(), b.size());
            return u8;
        }
        case sql::Type::Datetime: return ctx.str(v.toText());
    }
    return Value::null();
}

/// Calls a JavaScript function of a SQL function with the arguments, after the accumulator when there is one. What it
/// throws ends the statement.
Value callJs(script::Context& ctx, const Value& fn, const Value* accumulator, const sql::Value* const* args, int count, bool safe)
{
    std::vector<Value> values;
    values.reserve(std::size_t(count) + 1);
    if (accumulator)
        values.push_back(*accumulator);
    for (int i = 0; i < count; ++i)
        values.push_back(toJs(ctx, *args[i], safe));
    try {
        return fn.call(values);
    } catch (const script::Exception& e) {
        throw sql::Error(sql::ErrorCode::Runtime, e.what());
    }
}

/// One group of an aggregate function of the program's.
class JsAggregate : public sql::Aggregate
{
public:
    JsAggregate(script::Context& ctx, std::shared_ptr<Callbacks> f, bool safe) : ctx_(ctx), f_(std::move(f)), safe_(safe)
    {
        accumulator_ = callJs(ctx_, f_->start, nullptr, nullptr, 0, safe_);
    }
    void step(const sql::Value* const* args, int count) override { accumulator_ = callJs(ctx_, f_->fn, &accumulator_, args, count, safe_); }
    void inverse(const sql::Value* const* args, int count) override
    {
        accumulator_ = callJs(ctx_, f_->inverse, &accumulator_, args, count, safe_);
    }
    void result(sql::Value& out) override { out = toSql(callJs(ctx_, f_->result, &accumulator_, nullptr, 0, safe_)); }

private:
    script::Context& ctx_;
    std::shared_ptr<Callbacks> f_;
    Value accumulator_;
    bool safe_;
};

/// Binds positional parameter `i` (0-based) in its cell: a number or a short ASCII string goes in with no value made
/// on the way, and long text or bytes with one copy. `text8` is a buffer to use. With `borrows`, many bytes are not
/// copied: the cell refers to the program's, and `*borrows` is set.
void bindArg(sql::Statement& st, std::size_t i, const Value& v, std::string& text8, bool* borrows)
{
    if (v.isNumber()) {
        sql::Value& cell = st.parameter(i + 1);
        const double d = v.toDouble();
        if (isSqlInteger(d))
            cell.setInteger(std::int64_t(d));
        else if (std::isnan(d))
            cell = sql::Value();
        else
            cell.setReal(d);
        return;
    }
    if (v.isString()) {
        // Bytes the engine keeps (base64, hex and the like) are read as they are; text is UTF-16 units.
        if (const std::string_view bytes = v.latin1(); bytes.data()) {
            bool ascii = true;
            for (const char c : bytes)
                ascii = ascii && static_cast<unsigned char>(c) < 0x80;
            if (ascii) {
                st.parameter(i + 1).setText(bytes);
                return;
            }
        }
        const std::u16string_view units = v.units();
        char text[128];
        if (units.size() <= sizeof text) {
            std::size_t n = 0;
            while (n < units.size() && units[n] < 0x80) {
                text[n] = char(units[n]);
                ++n;
            }
            if (n == units.size()) {
                st.parameter(i + 1).setText(std::string_view(text, n));
                return;
            }
        }
        text8.resize(v.utf8Length());
        v.putUtf8(text8.data());
        st.parameter(i + 1).setText(text8);
        if (text8.capacity() > 65536)
            text8 = std::string();
        return;
    }
    if (v.isObject()) {
        Value::Bytes b;
        try {
            b = v.bytes();
        } catch (const script::Error&) {
            throw BindError();
        }
        if (borrows && b.size >= 4096) {
            st.parameter(i + 1).setBlobRef(b.data, b.size);
            *borrows = true;
        } else {
            st.parameter(i + 1).setBlob(b.data, b.size);
        }
        return;
    }
    st.bind(i + 1, toSql(v));
}

void bindParams(Stmt& s, const Value& params, std::string& text8, bool* borrows)
{
    sql::Statement& st = s.st;
    if (params.isArray()) {
        Value few[8];
        const std::uint32_t n = params.elements(few, 8);
        if (n > s.parameters)
            st.bind(std::size_t(n), sql::Value());  // (says that there is no such parameter)
        if (n < s.parameters)
            st.clear();  // the ones not given are NULL; when all are given, each is set below
        for (std::uint32_t i = 0; i < n; ++i)
            bindArg(st, i, i < 8 ? few[i] : params.get(i), text8, borrows);
        return;
    }
    st.clear();
    if (!params.isObject())
        return;
    if (s.names.empty())
        for (std::size_t i = 1; i <= s.parameters; ++i)
            s.names.push_back(st.parameterName(i));
    for (std::size_t i = 0; i < s.names.size(); ++i) {
        const std::string_view name = s.names[i];
        if (name.empty())
            continue;  // a plain `?`
        // (With its prefix or without; a key that the statement does not name is not looked at.)
        for (const std::string_view key : {name, name.substr(1)})
            if (params.hasOwn(key)) {
                bindArg(st, i, params.get(key), text8, borrows);
                break;
            }
    }
}

}  // namespace

void installSqliteNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("sqlite", n);
    auto st = std::make_shared<State>();
    auto dbOf = [st](CallInfo& ci) -> std::shared_ptr<Db> {
        const auto it = st->dbs.find(ci.arg(0).toDouble());
        if (it == st->dbs.end())
            ci.fail(script::ErrorCode::Exception, "Cannot use a closed database");
        return it->second;
    };
    // A raw pointer: the map keeps the statement alive for the call (no reference count touched per row or call).
    auto stmtOf = [st](CallInfo& ci) -> Stmt* {
        const script::CallInfo::Args args = ci.args();
        const double id = args.empty() ? -1 : args[0].toDouble();
        if (State::Place* p = st->place(id))
            return p->stmt.get();
        ci.fail(script::ErrorCode::Exception, "Statement has finalized");
    };

    def(ctx, n, "open", [st](CallInfo& ci) -> Value {
        return guarded(ci, [&]() -> Value {
            std::string path = ci.arg(0).toString();
            auto d = std::make_shared<Db>();
            if (path.empty() || path == ":memory:") {
#if defined(_WIN32)
                const char* tmp = std::getenv("TEMP");
                const char* kTmp = ".";
#else
                const char* tmp = std::getenv("TMPDIR");
                const char* kTmp = "/tmp";
#endif
                d->temp = std::string(tmp && *tmp ? tmp : kTmp) + "/pechka-sqlite-" + std::to_string(::getpid()) + "-" +
                          std::to_string(std::uint64_t(st->next)) + ".db";
                ::unlink(d->temp.c_str());
                path = d->temp;
            }
            auto options = sql::Database::configure();
            if (!d->temp.empty())
                options.durable(false);  // an in-memory database is gone at close: nothing to flush at a commit
            options.flushDriveCache(false);  // as SQLite: `PRAGMA fullfsync = ON` asks for it
            options.readOnly(ci.arg(1).toBool());
            options.createIfMissing(ci.arg(2).isUndefined() ? true : ci.arg(2).toBool());
            try {
                std::error_code ec;
                const std::filesystem::path full = std::filesystem::weakly_canonical(path, ec);
                d->file = ec ? path : full.string();
                OpenFiles& all = openFiles();
                std::lock_guard<std::mutex> lock(all.mutex);
                OpenFiles::Entry& entry = all.files[d->file];
                try {
                    if (entry.users == 0)
                        entry.base = options.open(path);
                    d->db = ci.arg(1).toBool() ? entry.base.openReader() : entry.base.openHandle();
                    // The open file keeps the data; without a name, no exit (a signal too) leaves the file behind.
                    if (!d->temp.empty())
                        ::unlink(d->temp.c_str());
                } catch (...) {
                    if (entry.users == 0)
                        all.files.erase(d->file);
                    throw;
                }
                ++entry.users;
            } catch (const std::exception&) {
                throw sql::Error(sql::ErrorCode::Ok, "unable to open database file");  // SQLITE_CANTOPEN, below
            }
            const double id = st->next++;
            st->dbs[id] = d;
            return Value(id);
        });
    }, 3);
    def(ctx, n, "close", [st](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        const auto it = st->dbs.find(id);
        if (it == st->dbs.end())
            return Value::undefined();
        for (State::Place& p : st->stmts)
            if (p.stmt && p.stmt->db == id)
                st->finalize(p);
        std::shared_ptr<Db> d = it->second;
        st->dbs.erase(it);
        dropRead(*d);
        d->db.close();
        {
            OpenFiles& all = openFiles();
            std::lock_guard<std::mutex> lock(all.mutex);
            const auto entry = all.files.find(d->file);
            if (entry != all.files.end() && --entry->second.users == 0) {
                entry->second.base.close();
                all.files.erase(entry);
            }
        }
        if (!d->temp.empty()) {
            ::unlink(d->temp.c_str());
            for (const char* suffix : {"-wal", "-shm", ".lock", "-journal"})
                ::unlink((d->temp + suffix).c_str());
        }
        return Value::undefined();
    }, 1);
    def(ctx, n, "inTransaction", [dbOf](CallInfo& ci) -> Value { return Value(dbOf(ci)->db.inTransaction()); }, 1);
    def(ctx, n, "changes", [&ctx, dbOf](CallInfo& ci) -> Value {
        auto d = dbOf(ci);
        return ctx.array({Value(double(d->db.changes())), Value(double(d->db.lastInsertRowid()))});
    }, 1);
    def(ctx, n, "exec", [&ctx, st, dbOf](CallInfo& ci) -> Value {
        auto d = dbOf(ci);
        dropRead(*d);
        return guarded(ci, [&]() -> Value {
            const std::string text = ci.arg(1).toString();
            const Value params = ci.arg(2);
            if (params.isNullish() || (params.isArray() && params.length() == 0)) {
                d->db.exec(text);
            } else {
                Stmt s;
                s.st = d->db.prepare(text);
                s.parameters = s.st.parameters();
                bindParams(s, params, st->text, nullptr);
                s.st.exec();
            }
            return ctx.array({Value(double(d->db.changes())), Value(double(d->db.lastInsertRowid()))});
        });
    }, 3);
    def(ctx, n, "prepare", [&ctx, st, dbOf](CallInfo& ci) -> Value {
        auto d = dbOf(ci);
        const double dbId = ci.arg(0).toDouble();
        return guarded(ci, [&]() -> Value {
            auto s = std::make_unique<Stmt>();
            s->st = d->db.prepare(ci.arg(1).toString());
            s->db = dbId;
            s->owner = d.get();
            s->writes = s->st.writes();
            s->parameters = s->st.parameters();
            if (st->stmts.empty())
                st->stmts.emplace_back();  // 0 is no statement's id
            if (st->freePlaces.empty()) {
                const std::size_t at = st->stmts.size();
                st->stmts.emplace_back().id = double(at) - State::kPlaces;
                st->freePlaces.push_back(std::uint32_t(at));
            }
            State::Place& p = st->stmts[st->freePlaces.back()];
            st->freePlaces.pop_back();
            p.id += State::kPlaces;
            p.stmt = std::move(s);
            return ctx.array({Value(p.id), Value(double(p.stmt->parameters))});
        });
    }, 2);
    def(ctx, n, "finalize", [st](CallInfo& ci) -> Value {
        if (State::Place* p = st->place(ci.arg(0).toDouble()))
            st->finalize(*p);
        return Value::undefined();
    }, 1);
    auto columnsOf = [&ctx](Stmt& s) {
        if (s.haveColumns)
            return;
        s.columns = s.st.columnNames();
        s.keys.clear();
        s.like = Value();
        s.likeWidth = 0;
        for (const std::string& c : s.columns)
            s.keys.push_back(ctx.str(c));
        s.haveColumns = true;
    };
    def(ctx, n, "columns", [&ctx, stmtOf, columnsOf](CallInfo& ci) -> Value {
        Stmt* s = stmtOf(ci);
        return guarded(ci, [&]() -> Value {
            columnsOf(*s);
            return ctx.array(s->keys);
        });
    }, 1);
    def(ctx, n, "counts", [&ctx, st](CallInfo&) -> Value {
        if (!st->counts.isObject()) {
            st->counts = ctx.newUint8Array(16);
            st->countsData = static_cast<unsigned char*>(st->counts.bytes().data);
        }
        return st->counts;
    }, 0);
    /// Keeps the callbacks of a SQL function; those of the one it replaces go.
    auto keep = [](Db& d, const std::string& name, int argc, std::shared_ptr<Callbacks> f) {
        std::string key = name + "/" + std::to_string(argc);
        for (char& c : key)
            c = c >= 'A' && c <= 'Z' ? char(c + 32) : c;
        std::shared_ptr<Callbacks>& slot = d.functions[key];
        if (slot)
            slot->clear();
        slot = std::move(f);
    };
    auto optionsFrom = [](int flags) {
        sql::FunctionOptions o;
        o.deterministic = (flags & 1) != 0;
        o.directOnly = (flags & 2) != 0;
        return o;
    };
    def(ctx, n, "defineFunction", [&ctx, dbOf, keep, optionsFrom](CallInfo& ci) -> Value {
        auto d = dbOf(ci);
        dropRead(*d);
        return guarded(ci, [&]() -> Value {
            const std::string name = ci.arg(1).toString();
            const int argc = ci.arg(2).toInt(), flags = ci.arg(3).toInt();
            const bool safe = (flags & 4) != 0;
            auto f = std::make_shared<Callbacks>();
            f->fn = ci.arg(4);
            d->db.createFunction(name, argc, [&ctx, f, safe](const sql::Value* const* args, int count, sql::Value& out) {
                out = toSql(callJs(ctx, f->fn, nullptr, args, count, safe));
            }, optionsFrom(flags));
            keep(*d, name, argc, f);
            return Value::undefined();
        });
    }, 5);
    def(ctx, n, "defineAggregate", [&ctx, dbOf, keep, optionsFrom](CallInfo& ci) -> Value {
        auto d = dbOf(ci);
        dropRead(*d);
        return guarded(ci, [&]() -> Value {
            const std::string name = ci.arg(1).toString();
            const int argc = ci.arg(2).toInt(), flags = ci.arg(3).toInt();
            const bool safe = (flags & 4) != 0;
            auto f = std::make_shared<Callbacks>();
            f->start = ci.arg(4);
            f->fn = ci.arg(5);
            f->inverse = ci.arg(6);
            f->result = ci.arg(7);
            sql::FunctionOptions o = optionsFrom(flags);
            o.window = f->inverse.isFunction();
            d->db.createAggregate(name, argc, [&ctx, f, safe] { return std::make_unique<JsAggregate>(ctx, f, safe); }, o);
            keep(*d, name, argc, f);
            return Value::undefined();
        });
    }, 8);
    def(ctx, n, "setHook", [&ctx, dbOf](CallInfo& ci) -> Value {
        auto d = dbOf(ci);
        return guarded(ci, [&]() -> Value {
            if (d->hook)
                *d->hook = Value();
            d->hook.reset();
            if (!ci.arg(1).isFunction()) {
                d->db.setUpdateHook(nullptr);
                return Value::undefined();
            }
            auto fn = d->hook = std::make_shared<Value>(ci.arg(1));
            const bool safe = ci.arg(2).toBool();
            d->db.setUpdateHook([&ctx, fn, safe](sql::RowChange change, std::string_view schema, std::string_view table, std::int64_t rowid) {
                fn->call({Value(int(change)), ctx.text(table), safe ? ctx.bigInt64(rowid) : Value(double(rowid)), ctx.text(schema)});
            });
            return Value::undefined();
        });
    }, 3);
    rt.atShutdown([st] {
        for (auto& [id, d] : st->dbs) {
            for (auto& [name, f] : d->functions)
                f->clear();
            if (d->hook)
                *d->hook = Value();
        }
        st->counts = Value();
        st->countsData = nullptr;
        st->cells.clear();
        st->blank.clear();
        for (State::Place& p : st->stmts)
            if (p.stmt) {
                p.stmt->keys.clear();
                p.stmt->like = Value();
                p.stmt->likeWidth = 0;
            }
    });
    // The statement runs with the parameters bound already.
    auto run = [&ctx, &rt, st, columnsOf](CallInfo& ci, Stmt* s, int mode, bool safe, bool bindArgs) -> Value {
        return guarded(ci, [&]() -> Value {
            // (A function of the program's could take the bytes away while the statement runs: `transfer`.)
            bool* const borrows = s->owner->functions.empty() && !s->owner->hook ? &s->borrows : nullptr;
            struct GiveBack
            {
                Stmt* s;
                ~GiveBack()
                {
                    if (s->borrows)
                        s->st.clear();
                    s->borrows = false;
                }
            } const giveBack{s};
            if (bindArgs) {
                // stepArgs: up to four values, each an argument of the call (no array is made for them).
                const script::CallInfo::Args args = ci.args();
                const std::size_t given = args.size() > 2 ? args.size() - 2 : 0;
                if (given < s->parameters)
                    s->st.clear();
                for (std::size_t i = 0; i < given; ++i)
                    bindArg(s->st, i, args[2 + i], st->text, borrows);
            } else {
                bindParams(*s, ci.arg(1), st->text, borrows);
            }
            Db& d = *s->owner;
            if (mode == 0) {
                dropRead(d);
                s->st.each([](const sql::RowView&) { return false; });  // no Result is made for rows nobody reads
                const double counts[2] = {double(d.db.changes()), double(d.db.lastInsertRowid())};
                if (st->countsData)
                    std::memcpy(st->countsData, counts, sizeof counts);
                return Value::undefined();
            }
            sql::Transaction* txn = nullptr;
            if (s->writes)
                dropRead(d);  // INSERT ... RETURNING and the like: in a transaction of its own
            else
                txn = readTxn(rt, *st, d);
            const bool first = mode == 3 || mode == 4;
            const bool objects = mode == 1 || mode == 3;
            Value rows = first ? Value::undefined() : ctx.array();
            Value one = Value::null();
            bool named = false;
            std::vector<Value>& cells = st->cells;
            const auto onRow = [&](const sql::RowView& row) {
                if (!named) {
                    // The names come from the first row, which knows them even before the statement was planned.
                    if (!s->haveColumns) {
                        s->columns = row.columns();
                        s->keys.clear();
                        s->like = Value();
                        s->likeWidth = 0;
                        for (const std::string& c : s->columns)
                            s->keys.push_back(ctx.str(c));
                        s->haveColumns = true;
                    }
                    named = true;
                }
                // The row's values, then the row in one call (an object by the column names, or an array).
                const std::size_t width = row.size();
                cells.resize(width);
                // Of many rows with the shape known: straight into the array (Context::appendRow).
                if (!first && !(objects && s->likeWidth != width)) {
                    using Cell = script::Context::RowCell;
                    st->rowCells.resize(width);
                    for (std::size_t i = 0; i < width; ++i) {
                        Cell& c = st->rowCells[i];
                        const sql::Value& v = row[i];
                        switch (v.type()) {
                            case sql::Type::Null: c.kind = Cell::Null; break;
                            case sql::Type::Real: c.kind = Cell::Number, c.number = v.real(); break;
                            case sql::Type::Text: c.kind = Cell::Text, c.text = v.text(); break;
                            case sql::Type::Integer:
                                if (!safe) {
                                    c.kind = Cell::Number, c.number = double(v.integer());
                                    break;
                                }
                                [[fallthrough]];
                            default: cells[i] = toJs(ctx, v, safe), c.kind = Cell::Held, c.held = &cells[i];
                        }
                    }
                    if (ctx.appendRow(rows, objects ? &s->like : nullptr, st->rowCells.data(), width))
                        return true;
                }
                for (std::size_t i = 0; i < width; ++i)
                    cells[i] = toJs(ctx, row[i], safe);
                while (objects && s->keys.size() < width)
                    s->keys.push_back(ctx.str(std::to_string(s->keys.size())));
                Value r = Value::undefined();
                if (objects) {
                    // The shape of the statement's first row, when the names are as then; else by the names.
                    if (s->likeWidth == width)
                        r = ctx.objectLike(s->like, cells.data(), width);
                    if (r.isUndefined()) {
                        r = ctx.object(s->keys.data(), cells.data(), width);
                        if (s->likeWidth != width) {
                            st->blank.assign(width, Value::undefined());
                            s->like = ctx.object(s->keys.data(), st->blank.data(), width);
                            s->likeWidth = width;
                        }
                    }
                } else {
                    r = ctx.array(cells.data(), width);
                }
                if (first) {
                    one = r;
                    return false;
                }
                rows.push(r);
                return true;
            };
            if (txn)
                s->st.each(*txn, onRow);
            else
                s->st.each(onRow);
            (void)columnsOf;
            return first ? one : rows;
        });
    };
    def(ctx, n, "step", [stmtOf, run](CallInfo& ci) -> Value {
        return run(ci, stmtOf(ci), ci.arg(2).toInt(), ci.arg(3).toBool(), false);
    }, 4);
    // stepArgs(stmt, mode + 8 * safeIntegers, ...values): as step, the parameters by position as the arguments that
    // follow (the call gives as many as the statement gets).
    def(ctx, n, "stepArgs", [stmtOf, run](CallInfo& ci) -> Value {
        const script::CallInfo::Args args = ci.args();
        const int bits = args.size() > 1 ? args[1].toInt() : 0;
        return run(ci, stmtOf(ci), bits & 7, (bits & 8) != 0, true);
    }, 6);
}

}  // namespace pechka
