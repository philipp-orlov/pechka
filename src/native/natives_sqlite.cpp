// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// bun:sqlite's natives on libsql (match-bun.md T13-05; Q2: libsql files). Databases and statements are numbers:
//   open(path, readonly, create) -> id          (":memory:" and "" are a file of their own, removed on close)
//   close(id), inTransaction(id) -> bool, changes(id) -> [changes, lastInsertRowid]
//   exec(id, sql, params) -> [changes, lastInsertRowid]: every `;`-separated statement
//   prepare(id, sql) -> [stmt, paramsCount]
//   columns(stmt) -> names, finalize(stmt)
//   step(stmt, params, mode, safeIntegers) -> mode 0: [changes, lastInsertRowid]; 1: rows as objects; 2: rows as
//     arrays; 3: the first row as an object or null; 4: the first row as an array or null
// params: an array (by position) or an object (by name, its keys with or without `$`, `:`, `@`).
// An error is thrown with the message "CODE\x01message", code as SQLite names it ("SQLITE_CONSTRAINT_NOTNULL"):
// bun:sqlite makes the SQLiteError of it.
#include <unistd.h>

#include <cmath>
#include <cstdlib>
#include <cstring>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include "rt/runtime.hpp"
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

struct Db
{
    sql::Database db;
    std::string temp;  ///< the file of an in-memory database, removed on close
};

struct Stmt
{
    sql::Statement st;
    double db = 0;
    std::vector<std::string> columns;
    std::vector<Value> keys;  ///< the column names as strings of the engine, made once
    bool haveColumns = false;
};

struct State
{
    std::map<double, std::shared_ptr<Db>> dbs;
    std::map<double, std::shared_ptr<Stmt>> stmts;
    double next = 1;
};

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

/// Runs `f`; a libsql error becomes a throw whose message carries SQLite's code (bun:sqlite makes the SQLiteError).
template <class F>
Value guarded(CallInfo& ci, F&& f)
{
    std::string message;
    try {
        return f();
    } catch (const sql::Error& e) {
        message = std::string(codeName(e)) + "\x01" + e.what();
    } catch (const std::exception& e) {
        message = std::string("SQLITE_ERROR\x01") + e.what();
    }
    ci.fail(script::ErrorCode::Exception, message);
    return Value::undefined();
}

sql::Value toSql(const Value& v)
{
    if (v.isNullish())
        return sql::Value();
    if (v.isBool())
        return sql::Value(std::int64_t(v.toBool() ? 1 : 0));
    if (v.isNumber()) {
        const double d = v.toDouble();
        if (std::floor(d) == d && std::fabs(d) <= 9007199254740991.0)
            return sql::Value(std::int64_t(d));
        return sql::Value(d);
    }
    if (v.isBigInt())
        return sql::Value(std::int64_t(std::strtoll(v.toString().c_str(), nullptr, 10)));
    if (v.isString())
        return sql::Value(v.toString());
    if (v.isObject()) {
        const Value::Bytes b = v.bytes();
        if (b.data || b.size == 0)
            return sql::Value::blob(b.data, b.size);
    }
    return sql::Value(v.toString());
}

Value toJs(script::Context& ctx, const sql::Value& v, bool safeIntegers)
{
    switch (v.type()) {
        case sql::Type::Null: return Value::null();
        case sql::Type::Integer: {
            const std::int64_t i = v.integer();
            if (safeIntegers && i >= 0)
                return ctx.bigUint64(std::uint64_t(i));
            return Value(double(i));  // a negative one with safeIntegers: a number for now (no signed host bigint)
        }
        case sql::Type::Real: return Value(v.real());
        case sql::Type::Text: {
            const std::string_view t = v.text();
            return ctx.str(std::string(t));
        }
        case sql::Type::Blob: {
            const sql::BlobView b = v.blob();
            Value u8 = ctx.newUint8Array(b.size());
            if (b.size())
                std::memcpy(u8.bytes().data, b.data(), b.size());
            return u8;
        }
        case sql::Type::Datetime: return ctx.str(v.toText());
    }
    return Value::null();
}

void bindParams(sql::Statement& st, const Value& params)
{
    st.clear();
    if (params.isNullish())
        return;
    if (params.isArray()) {
        for (std::uint32_t i = 0, n = params.length(); i < n; ++i)
            st.bind(std::size_t(i) + 1, toSql(params.get(i)));
        return;
    }
    if (params.isObject()) {
        for (const std::string& k : params.keys()) {
            if (st.parameterIndex(k) == 0)
                continue;  // a key the statement does not name
            st.bind(std::string_view(k), toSql(params.get(std::string_view(k))));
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
        const auto it = st->stmts.find(ci.arg(0).toDouble());
        if (it == st->stmts.end())
            ci.fail(script::ErrorCode::Exception, "Statement has finalized");
        return it->second.get();
    };

    def(ctx, n, "open", [st](CallInfo& ci) -> Value {
        return guarded(ci, [&]() -> Value {
            std::string path = ci.arg(0).toString();
            auto d = std::make_shared<Db>();
            if (path.empty() || path == ":memory:") {
                const char* tmp = std::getenv("TMPDIR");
                d->temp = std::string(tmp && *tmp ? tmp : "/tmp") + "/pechka-sqlite-" + std::to_string(::getpid()) + "-" +
                          std::to_string(std::uint64_t(st->next)) + ".db";
                ::unlink(d->temp.c_str());
                path = d->temp;
            }
            auto options = sql::Database::configure();
            options.readOnly(ci.arg(1).toBool());
            options.createIfMissing(ci.arg(2).isUndefined() ? true : ci.arg(2).toBool());
            try {
                d->db = options.open(path);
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
        for (auto s = st->stmts.begin(); s != st->stmts.end();)
            s = s->second->db == id ? st->stmts.erase(s) : std::next(s);
        std::shared_ptr<Db> d = it->second;
        st->dbs.erase(it);
        d->db.close();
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
    def(ctx, n, "exec", [&ctx, dbOf](CallInfo& ci) -> Value {
        auto d = dbOf(ci);
        return guarded(ci, [&]() -> Value {
            const std::string text = ci.arg(1).toString();
            const Value params = ci.arg(2);
            if (params.isNullish() || (params.isArray() && params.length() == 0)) {
                d->db.exec(text);
            } else {
                sql::Statement s = d->db.prepare(text);
                bindParams(s, params);
                s.exec();
            }
            return ctx.array({Value(double(d->db.changes())), Value(double(d->db.lastInsertRowid()))});
        });
    }, 3);
    def(ctx, n, "prepare", [&ctx, st, dbOf](CallInfo& ci) -> Value {
        auto d = dbOf(ci);
        const double dbId = ci.arg(0).toDouble();
        return guarded(ci, [&]() -> Value {
            auto s = std::make_shared<Stmt>();
            s->st = d->db.prepare(ci.arg(1).toString());
            s->db = dbId;
            const double id = st->next++;
            st->stmts[id] = s;
            return ctx.array({Value(id), Value(double(s->st.parameters()))});
        });
    }, 2);
    def(ctx, n, "finalize", [st](CallInfo& ci) -> Value {
        st->stmts.erase(ci.arg(0).toDouble());
        return Value::undefined();
    }, 1);
    auto columnsOf = [&ctx](Stmt& s) {
        if (s.haveColumns)
            return;
        s.columns = s.st.columnNames();
        s.keys.clear();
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
    def(ctx, n, "step", [&ctx, st, stmtOf, columnsOf](CallInfo& ci) -> Value {
        Stmt* s = stmtOf(ci);
        const int mode = ci.arg(2).toInt();
        const bool safe = ci.arg(3).toBool();
        return guarded(ci, [&]() -> Value {
            bindParams(s->st, ci.arg(1));
            if (mode == 0) {
                s->st.exec();
                const auto d = st->dbs.find(s->db);
                if (d == st->dbs.end())
                    return ctx.array({Value(0), Value(0)});
                return ctx.array({Value(double(d->second->db.changes())), Value(double(d->second->db.lastInsertRowid()))});
            }
            const bool first = mode == 3 || mode == 4;
            const bool objects = mode == 1 || mode == 3;
            Value rows = first ? Value::undefined() : ctx.array();
            Value one = Value::null();
            bool named = false;
            s->st.each([&](const sql::RowView& row) {
                if (!named) {
                    // The names come from the first row, which knows them even before the statement was planned.
                    if (!s->haveColumns) {
                        s->columns = row.columns();
                        s->keys.clear();
                        for (const std::string& c : s->columns)
                            s->keys.push_back(ctx.str(c));
                        s->haveColumns = true;
                    }
                    named = true;
                }
                Value r = objects ? ctx.object() : ctx.array();
                for (std::size_t i = 0; i < row.size(); ++i) {
                    Value v = toJs(ctx, row[i], safe);
                    if (objects)
                        r.set(i < s->keys.size() ? s->keys[i] : ctx.str(std::to_string(i)), v);
                    else
                        r.push(v);
                }
                if (first) {
                    one = r;
                    return false;
                }
                rows.push(r);
                return true;
            });
            (void)columnsOf;
            return first ? one : rows;
        });
    }, 4);
}

}  // namespace pechka
