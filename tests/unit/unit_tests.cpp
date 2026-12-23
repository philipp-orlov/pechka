// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// What makes pechka slow and changes no output, so that no test in tests/js sees it.
#include <cstdio>
#include <cstring>
#include <set>
#include <string>
#include <string_view>
#include <vector>

#include "pechka/native/bundle_graph.hpp"
#include "pechka/rt/embed.hpp"
#include "script/script.hpp"

using namespace pechka;

namespace {

int failures = 0;

void check(bool ok, const std::string& what)
{
    if (!ok) {
        ++failures;
        std::printf("FAIL %s\n", what.c_str());
    }
}

/// A file that may call import.meta.glob makes the bundler leave its native walk of the graph, which takes twice as long.
void globCalls()
{
    for (const char* source : {
             "import.meta.glob('./*.ts')", "import . meta\n  . glob ('./*.ts')", "(import.meta as any).glob('./*.ts')",
             "(import.meta.glob)('./*.ts')", "import.meta.glob<Module>('./*.ts')", "const a = import.meta.url; import.meta.glob('./*.ts')"})
        check(mayCallGlob(source), std::string("a call is not seen: ") + source);
    // TypeScript's compiler and Babel's parser have `import.meta` in a message and a longer word with "glob" after it.
    for (const std::string& source : {
             std::string("const m = 'import.meta'; const Cannot_find_global_type_0 = 1;"), std::string("import.meta.url; _global.x = 1;"),
             std::string("import.meta.url; globalThis.x = 1;"), std::string("import glob from 'glob'; glob('*');"), std::string("import.meta.url"),
             std::string("import.meta.url;") + std::string(300, ' ') + "glob('*');", std::string("important.meta.glob('*')"), std::string()})
        check(!mayCallGlob(source), "seen as a call: " + source);
}

/// A function that an image holds without its code is parsed and compiled at each start.
void images()
{
    // These have none: the engine cannot write them yet. A module that gets an image leaves this list.
    std::set<std::string> without = {"node/fs_promises.js", "node/stream.js", "node/stream_consumers.js", "node/undici.js"};
    script::Context ctx;
    for (std::size_t i = 0; i < embed::kSourceCount; ++i) {
        const embed::Source& s = embed::kSources[i];
        const embed::Image& image = embed::kImages[i];
        if (image.size == 0) {
            check(without.erase(s.name) == 1, std::string("no image of ") + s.name);
            continue;
        }
        script::ModuleInfo info;
        info.hostScope = true;
        const std::vector<std::uint8_t> whole = ctx.compileModule(std::string_view(s.data, s.size), embed::moduleName(s.name), info,
                                                                  embed::moduleParams(s.name), script::Language::JavaScript, /*lazy=*/false).serialize();
        check(whole.size() == image.size && std::memcmp(whole.data(), image.data, image.size) == 0,
              std::string("the image is not the one of the whole source, with the code of each function: ") + s.name);
    }
    for (const std::string& name : without)
        check(false, name + " has an image now: take it out of the list");
}

}  // namespace

int main()
{
    globCalls();
    images();
    std::printf("unit: %s\n", failures ? "failed" : "passed");
    return failures != 0;
}
