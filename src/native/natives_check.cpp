// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The type checker (script/typecheck.hpp of libscript) for js/internal/check.js, as native.checker:
//   command(args) -> exit code        what `pechka check` does with its arguments
//   check(request) -> result          `--check` and Bun.build({ check })
//     request: { entries, sources: [name, text, ...], wholeProject, tsconfig, conditions, loaders: [ext, loader, ...],
//                runExternalCode, print }
//     result: { ok, errors: [{ file, line, column, lineText, code, message, related }], files }
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "pechka/rt/os.hpp"
#include "pechka/rt/runtime.hpp"
#include "script/typecheck.hpp"

namespace pechka {

using script::CallInfo;
using script::Value;

namespace {

std::vector<std::string> strings(const Value& list)
{
    std::vector<std::string> out;
    for (std::uint32_t i = 0, n = list.isNullish() ? 0 : list.length(); i < n; ++i)
        out.push_back(list.get(i).toString());
    return out;
}

script::TypeCheckHost hostOf(const Value& o)
{
    script::TypeCheckHost host;
    host.commandName = o.get("name").toString();
    host.version = o.get("version").toString();
    host.terminal = o.get("terminal").toBool();
    host.colors = o.get("colors").toBool();
    host.runtimeProgram = o.get("program").toString();
    host.threads = unsigned(os::usableCores());
    return host;
}

Value errorsOf(script::Context& ctx, const std::vector<script::TypeCheckError>& errors)
{
    Value out = ctx.array();
    for (const script::TypeCheckError& e : errors) {
        Value v = ctx.object();
        v.set("file", ctx.str(e.file));
        v.set("line", Value(double(e.line)));
        v.set("column", Value(double(e.column)));
        v.set("length", Value(double(e.endLine == e.line && e.endColumn > e.column ? e.endColumn - e.column : 0)));
        v.set("lineText", ctx.str(e.lineText));
        v.set("code", ctx.str(e.code));
        v.set("message", ctx.str(e.message));
        v.set("related", errorsOf(ctx, e.related));
        out.push(v);
    }
    return out;
}

}  // namespace

void installCheckNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value checker = ctx.object();
    native.set("checker", checker);
    checker.set("command", ctx.function("command", [](CallInfo& ci) -> Value {
        script::TypeCheckHost host = hostOf(ci.arg(1));
        host.processEnds = true;
        return Value(script::typeCheckCommand(strings(ci.arg(0)), host));
    }, 2));
    checker.set("check", ctx.function("check", [&ctx](CallInfo& ci) -> Value {
        const Value o = ci.arg(0);
        script::TypeCheckRequest request;
        request.entries = strings(o.get("entries"));
        const std::vector<std::string> sources = strings(o.get("sources")), loaders = strings(o.get("loaders"));
        for (std::size_t i = 0; i + 1 < sources.size(); i += 2)
            request.sources.push_back({sources[i], sources[i + 1]});
        for (std::size_t i = 0; i + 1 < loaders.size(); i += 2)
            request.loaders.emplace_back(loaders[i], loaders[i + 1]);
        request.wholeProject = o.get("wholeProject").toBool();
        if (const Value tsconfig = o.get("tsconfig"); !tsconfig.isNullish())
            request.tsconfig = tsconfig.toString();
        request.conditions = strings(o.get("conditions"));
        request.runExternalCode = o.get("runExternalCode").toBool();
        request.print = o.get("print").toBool();
        const script::TypeCheckResult result = script::typeCheck(request, hostOf(ci.arg(1)));
        Value out = ctx.object();
        out.set("ok", Value(result.ok));
        out.set("errors", errorsOf(ctx, result.errors));
        Value files = ctx.array();
        for (const std::string& f : result.files)
            files.push(ctx.str(f));
        out.set("files", files);
        return out;
    }, 2));
}

}  // namespace pechka
