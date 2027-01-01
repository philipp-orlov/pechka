# pechka: a Bun-class JavaScript runtime on libscript. See README.md and ../match-bun.md.
#
# The engine, the loop, the file system and the rest are libraries of their own (git submodules in deps/); pechka binds them to JavaScript
# ("thin native, thick JavaScript"): include/ holds the headers, src/ the bindings, js/ the modules a program sees.
cmake_minimum_required(VERSION 3.16...3.28)
project(pechka VERSION 1.0.26.1205 LANGUAGES CXX)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
endif()

# Windows: the C++ runtime is linked in (/MT), so pechka.exe needs no Visual C++ Redistributable. Every library linked
# in must be built so too (CMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded): the sibling libraries take it from here. The
# Universal CRT stays the system's (below).
if(MSVC)
    set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
endif()

option(PECHKA_BUILD_TESTS "Build the test suite" ON)
# The libraries are git submodules in deps/. To build against another checkout of one (to work on it), set its
# directory.
set(PECHKA_SCRIPT_DIR "${CMAKE_CURRENT_SOURCE_DIR}/deps/libscript" CACHE PATH "Source directory of libscript")
set(PECHKA_CORE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/deps/libcore" CACHE PATH "Source directory of libcore")
set(PECHKA_HTTP_DIR "${CMAKE_CURRENT_SOURCE_DIR}/deps/libhttp" CACHE PATH "Source directory of libhttp")
set(PECHKA_SQL_DIR "${CMAKE_CURRENT_SOURCE_DIR}/deps/libsql" CACHE PATH "Source directory of libsql")
set(PECHKA_NOSQL_DIR "${CMAKE_CURRENT_SOURCE_DIR}/deps/libnosql" CACHE PATH "Source directory of libnosql")
set(PECHKA_WASM_DIR "${CMAKE_CURRENT_SOURCE_DIR}/deps/libwasm" CACHE PATH "Source directory of libwasm")
foreach(dir "${PECHKA_SCRIPT_DIR}" "${PECHKA_CORE_DIR}" "${PECHKA_HTTP_DIR}" "${PECHKA_SQL_DIR}" "${PECHKA_NOSQL_DIR}"
            "${PECHKA_WASM_DIR}")
    if(NOT EXISTS "${dir}/CMakeLists.txt")
        message(FATAL_ERROR "${dir} is empty. Run: git submodule update --init")
    endif()
endforeach()

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(CMAKE_CURRENT_SOURCE_DIR STREQUAL CMAKE_SOURCE_DIR)
    enable_testing()
endif()
find_package(Threads REQUIRED)

# OpenSSL, zlib and zstd built into the executable, as Bun has them: it then needs no shared library but the C and C++
# runtimes. OFF links the system's shared libraries (a smaller executable; security updates of the system reach it).
option(PECHKA_STATIC_DEPS "Link OpenSSL, zlib and zstd statically" ON)
# The start: a position-independent executable that links the shared C++ runtime makes the dynamic linker resolve some
# 26,000 relocations before main (40% of a start of 3 ms). As Bun's, pechka is then a position-dependent executable with
# the C++ runtime inside: a few hundred relocations against libc. The price is that the executable's own code is not
# placed at random addresses (shared libraries and the stack still are). OFF builds a position-independent executable.
option(PECHKA_FAST_START "Link pechka position-dependent, with the C++ runtime inside" ON)
# (macOS: an arm64 executable is always position-independent, and the system has no static C++ runtime.)
if(PECHKA_FAST_START AND NOT MSVC AND NOT APPLE)
    add_compile_options(-fno-pie)
    add_link_options(-no-pie -static-libstdc++ -static-libgcc)
endif()
# What a start touches is some 900 functions of 25,000: side by side they are 1 MB of the file, not 8 (src/start_order.txt,
# by cmake/start_order.cmake). And what nothing calls is left out: 2 MB.
if(NOT MSVC)
    add_compile_options(-ffunction-sections -fdata-sections)
endif()
# A build directory configured before with the other choice keeps the libraries it found in the cache: those of the
# wrong kind are found again.
foreach(var OPENSSL_SSL_LIBRARY OPENSSL_CRYPTO_LIBRARY ZLIB_LIBRARY ZLIB_LIBRARY_RELEASE ZSTD_LIBRARY)
    if(DEFINED CACHE{${var}} AND NOT MSVC)
        string(REGEX MATCH "\\.a$" pechka_is_static "${${var}}")
        if((PECHKA_STATIC_DEPS AND NOT pechka_is_static) OR (NOT PECHKA_STATIC_DEPS AND pechka_is_static))
            unset(${var} CACHE)
        endif()
    endif()
endforeach()
if(PECHKA_STATIC_DEPS)
    # Before the siblings look for them: FindOpenSSL takes the .a files, and FindZLIB and libzip's find_library keep a
    # path already in the cache.
    # On Windows the static zlib and zstd are zlibstatic.lib and zstd_static.lib; there is no OpenSSL (below).
    if(NOT MSVC)
        set(OPENSSL_USE_STATIC_LIBS TRUE)
    endif()
    find_library(PECHKA_ZLIB_STATIC NAMES libz.a zlibstatic)
    find_library(PECHKA_ZSTD_STATIC NAMES libzstd.a zstd_static)
    if(NOT PECHKA_ZLIB_STATIC OR NOT PECHKA_ZSTD_STATIC)
        message(FATAL_ERROR "PECHKA_STATIC_DEPS: the static zlib or zstd not found (install the -dev packages, or set "
                            "-DPECHKA_STATIC_DEPS=OFF)")
    endif()
    set(ZLIB_LIBRARY "${PECHKA_ZLIB_STATIC}" CACHE FILEPATH "" FORCE)
    set(ZSTD_LIBRARY "${PECHKA_ZSTD_STATIC}" CACHE FILEPATH "" FORCE)
endif()
# OpenSSL 3 (libcrypto) for node:crypto and TLS: the system's, linked as PECHKA_STATIC_DEPS says. Windows has its own:
# CNG for node:crypto (src/native/natives_crypto_cng.inc) and SChannel for TLS (libhttp's HTTP_TLS_SCHANNEL).
if(WIN32)
    set(PECHKA_CRYPTO_LIBRARY "")
else()
    find_package(OpenSSL 3 REQUIRED)
    set(PECHKA_CRYPTO_LIBRARY OpenSSL::Crypto)
endif()

# --- siblings -----------------------------------------------------------------------------------------------
if(NOT TARGET core::mem)
    set(CORE_BUILD_TESTS OFF CACHE BOOL "" FORCE)
    add_subdirectory("${PECHKA_CORE_DIR}" libcore)
endif()
# libzip takes brotli and libdeflate when the system has them, and falls back to zlib otherwise. Without them, gzip
# output differs from Bun's byte for byte (libdeflate writes OS 255, zlib 3) and brotli is missing: say so here, not
# in a test.
foreach(var LIBDEFLATE_LIBRARY BROTLIENC_LIBRARY BROTLIDEC_LIBRARY BROTLICOMMON_LIBRARY)
    if(NOT ${var})
        message(FATAL_ERROR "${var} not found: install libdeflate-dev and libbrotli-dev (see README.md, Build)")
    endif()
endforeach()
if(NOT TARGET script::script)
    set(SCRIPT_LIBCORE_DIR "${PECHKA_CORE_DIR}" CACHE PATH "" FORCE)
    set(SCRIPT_BUILD_TESTS OFF CACHE BOOL "" FORCE)
    set(SCRIPT_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
    set(SCRIPT_BUILD_TOOLS OFF CACHE BOOL "" FORCE)
    # pechka runs JavaScript and TypeScript only.
    foreach(lang CSHARP PYTHON C CPP LUA)
        set(SCRIPT_LANG_${lang} OFF CACHE BOOL "" FORCE)
    endforeach()
    add_subdirectory("${PECHKA_SCRIPT_DIR}" libscript)
endif()

if(NOT TARGET http)
    set(HTTP_LIBCORE_DIR "${PECHKA_CORE_DIR}" CACHE PATH "" FORCE)
    set(HTTP_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
    set(HTTP_BUILD_TESTS OFF CACHE BOOL "" FORCE)
    set(HTTP_BUILD_BENCHMARKS OFF CACHE BOOL "" FORCE)
    set(HTTP_WITH_SYNC_WS_CLIENT OFF CACHE BOOL "" FORCE)  # WebSocket is on http::Client
    set(HTTP_WITH_SSL ON CACHE BOOL "" FORCE)  # https in fetch and node:https: the TLS client
    set(HTTP_TLS_SCHANNEL ON CACHE BOOL "" FORCE)  # on Windows: SChannel, not OpenSSL
    add_subdirectory("${PECHKA_HTTP_DIR}" libhttp)
endif()

# bun:sqlite on libsql (match-bun.md T13-05, Q2: libsql files, not SQLite's). Only the engine: no remote, reports,
# tools or tests.
if(NOT TARGET sql)
    set(SQL_LIBCORE_DIR "${PECHKA_CORE_DIR}" CACHE PATH "" FORCE)
    set(SQL_NOSQL_DIR "${PECHKA_NOSQL_DIR}" CACHE PATH "" FORCE)
    foreach(opt SQL_WITH_REMOTE SQL_WITH_REPORTS SQL_WITH_BUFS SQL_WITH_TLS SQL_BUILD_TESTS SQL_BUILD_EXAMPLES SQL_BUILD_TOOLS
                SQL_BUILD_BENCHMARKS SQL_BUILD_CONFORMANCE SQL_BUILD_C_API SQL_BUILD_PYTHON)
        set(${opt} OFF CACHE BOOL "" FORCE)
    endforeach()
    add_subdirectory("${PECHKA_SQL_DIR}" libsql)
endif()

# WebAssembly on libwasm: the engine and its JavaScript API (wasm::js, made since libscript is there).
if(NOT TARGET wasm)
    set(WASM_LIBCORE_DIR "${PECHKA_CORE_DIR}" CACHE PATH "" FORCE)
    set(WASM_BUILD_TESTS OFF CACHE BOOL "" FORCE)
    set(WASM_BUILD_TOOLS OFF CACHE BOOL "" FORCE)
    add_subdirectory("${PECHKA_WASM_DIR}" libwasm)
endif()

# --- the JavaScript side, embedded -------------------------------------------------------------------------
file(GLOB_RECURSE PECHKA_JS CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/js/*.js")
# libwasm's JavaScript API (its src/js/webassembly.js) goes in as wasm/webassembly.js; js/web/webassembly.js runs it.
get_target_property(PECHKA_WASM_SOURCE_DIR wasm SOURCE_DIR)
set(PECHKA_JS_EXTRA "wasm/webassembly.js=${PECHKA_WASM_SOURCE_DIR}/src/js/webassembly.js")
set(PECHKA_EMBED_CPP "${CMAKE_CURRENT_BINARY_DIR}/embed/js_sources.cpp")
add_custom_command(
    OUTPUT "${PECHKA_EMBED_CPP}"
    COMMAND ${CMAKE_COMMAND} -DROOT=${CMAKE_CURRENT_SOURCE_DIR}/js -DOUT=${PECHKA_EMBED_CPP} "-DEXTRA=${PECHKA_JS_EXTRA}"
            -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed.cmake
    DEPENDS ${PECHKA_JS} ${PECHKA_WASM_SOURCE_DIR}/src/js/webassembly.js ${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed.cmake
    COMMENT "Embedding the JavaScript sources")

# The image of each source's compiled code, made by a tool that runs on the build machine. A cross build has no tool to
# run: its table is empty, and pechka compiles each source when it is first used.
set(PECHKA_IMAGES_CPP "${CMAKE_CURRENT_BINARY_DIR}/embed/js_images.cpp")
if(CMAKE_CROSSCOMPILING)
    file(WRITE "${PECHKA_IMAGES_CPP}" "#include \"pechka/rt/embed.hpp\"\nnamespace pechka {\nnamespace embed {\nextern const Image kImages[1024] = {};\nextern const Image kIntlImage = {};\nextern const Image kTemporalImage = {};\n}\n}\n")
else()
    add_executable(pechka_mkimage tools/mkimage.cpp ${PECHKA_EMBED_CPP})
    target_include_directories(pechka_mkimage PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/include)
    target_link_libraries(pechka_mkimage PRIVATE script::script)
    add_custom_command(
        OUTPUT "${PECHKA_IMAGES_CPP}"
        COMMAND pechka_mkimage "${PECHKA_IMAGES_CPP}"
        DEPENDS pechka_mkimage
        COMMENT "Compiling the JavaScript sources to images")
endif()

# --- the runtime -------------------------------------------------------------------------------------------
add_library(pechka_rt STATIC
    src/rt/runtime.cpp
    src/rt/blocking_pool.cpp
    src/rt/os.cpp
    src/rt/standalone.cpp
    src/native/module_files.cpp
    src/native/modules_ahead.cpp
    src/native/natives_core.cpp
    src/native/bundle_graph.cpp
    src/native/natives_fs.cpp
    src/native/natives_text.cpp
    src/native/natives_io.cpp
    src/native/natives_serve.cpp
    src/native/natives_client.cpp
    src/native/natives_crypto.cpp
    src/native/natives_pkey.cpp
    src/native/kdf.cpp
    src/native/curve25519.cpp
    src/native/p384.cpp
    src/native/natives_zip.cpp
    src/native/natives_html.cpp
    src/native/markdown.cpp
    src/native/markdown_ansi.cpp
    src/native/text_width.cpp
    src/native/html_rewriter.cpp
    src/native/legacy_text.cpp
    src/native/url.cpp
    src/native/deflate.cpp
    src/native/inflate.cpp
    src/native/zip_streams.cpp
    src/native/brotli_decode.cpp
    src/native/brotli_encode.cpp
    src/native/zstd_decode.cpp
    src/native/zstd_encode.cpp
    src/native/packages.cpp
    src/native/natives_pass.cpp
    src/native/natives_net.cpp
    src/native/natives_dns.cpp
    src/native/natives_udp.cpp
    src/native/natives_process.cpp
    src/native/natives_fs_more.cpp
    src/native/natives_image.cpp
    src/native/image_png.cpp
    src/native/image_jpeg.cpp
    src/native/image_ops.cpp
    src/native/natives_sqlite.cpp
    src/native/natives_hash.cpp
    src/native/natives_proto.cpp
    src/native/natives_ffi.cpp
    src/native/natives_secrets.cpp
    src/native/natives_worker.cpp
    src/native/natives_channel.cpp
    src/native/natives_check.cpp
    ${PECHKA_EMBED_CPP}
    ${PECHKA_IMAGES_CPP})
target_include_directories(pechka_rt PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_include_directories(pechka_rt SYSTEM PRIVATE ${LIBDEFLATE_INCLUDE_DIR})
target_link_libraries(pechka_rt PUBLIC script::script http ${PECHKA_CRYPTO_LIBRARY} core::mem core::zip core::tar core::json core::pass core::hash core::net core::sched core::sys core::base Threads::Threads sql wasm::js)
if(WIN32)
    # The lean windows.h (no winsock.h of its own to clash with winsock2.h), and no min and max macros.
    target_compile_definitions(pechka_rt PUBLIC WIN32_LEAN_AND_MEAN NOMINMAX _CRT_SECURE_NO_WARNINGS)
    target_link_libraries(pechka_rt PUBLIC ws2_32 dnsapi bcrypt)
    target_sources(pechka_rt PRIVATE src/native/natives_zone.cpp)  # time zones: Windows has no zone files
else()
    target_link_libraries(pechka_rt PUBLIC resolv)
    target_link_libraries(pechka_rt PUBLIC ${CMAKE_DL_LIBS})  # dlopen, for bun:ffi (in libc on a current system)
    find_package(Iconv REQUIRED)  # the code pages of zip paths (in libc on Linux)
    target_link_libraries(pechka_rt PUBLIC Iconv::Iconv)
endif()
target_compile_options(pechka_rt PRIVATE $<$<CXX_COMPILER_ID:GNU,Clang>:-Wall -Wextra>)
if(PECHKA_STATIC_DEPS)
    set_source_files_properties(src/native/natives_zip.cpp PROPERTIES COMPILE_DEFINITIONS PECHKA_ZSTD_PARTS)
endif()
if(SCRIPT_PGO STREQUAL "generate")
    target_compile_definitions(pechka_rt PRIVATE PECHKA_PROFILE)  # the training build of tests/scripts/release_pgo.sh
endif()

include(cmake/start_order.cmake)
add_executable(pechka src/main.cpp)
target_link_libraries(pechka PRIVATE pechka_rt)
if(WIN32)
    # UTF-8 as the process's code page and long paths (src/pechka.manifest), as on the other systems.
    target_sources(pechka PRIVATE src/pechka.manifest)
    # The Universal CRT of Windows 10 and later, not a copy of it: the static C++ runtime then adds 66 KB, not 356 KB.
    target_link_options(pechka PRIVATE /NODEFAULTLIB:libucrt.lib ucrt.lib)
    # The DNS resolver's, TLS's and CNG's libraries are loaded at their first use, not at every start.
    target_link_options(pechka PRIVATE /DELAYLOAD:DNSAPI.dll /DELAYLOAD:bcrypt.dll /DELAYLOAD:Secur32.dll /DELAYLOAD:CRYPT32.dll
                        /DELAYLOAD:ncrypt.dll)
    target_link_libraries(pechka PRIVATE delayimp)
    # The program runs on the main thread: 256 MiB reserved for its stack, 64 KiB of it committed.
    target_link_options(pechka PRIVATE /STACK:268435456,65536)
elseif(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    # The stack of a thread that asks for none: musl's own default is 128 KiB, too little for the parsers.
    target_link_options(pechka PRIVATE -Wl,-z,stack-size=2097152)
endif()
if(PECHKA_START_ORDER)
    target_link_options(pechka PRIVATE "-Wl,-T,${PECHKA_START_ORDER}" -Wl,--gc-sections)
    set_property(TARGET pechka APPEND PROPERTY LINK_DEPENDS "${PECHKA_START_ORDER}")
endif()
if(APPLE)
    # Nothing loads symbols from the program. With its 17,000 weak C++ symbols exported, the system's loader compares each
    # with those of libc++ at every start: 3.3 ms.
    target_link_options(pechka PRIVATE -Wl,-no_exported_symbols)
endif()
target_compile_options(pechka PRIVATE $<$<CXX_COMPILER_ID:GNU,Clang>:-Wall -Wextra>)

if(PECHKA_BUILD_TESTS)
    if(NOT CMAKE_CROSSCOMPILING)
        add_executable(pechka_unit_tests tests/unit/unit_tests.cpp)
        target_link_libraries(pechka_unit_tests PRIVATE pechka_rt)
        target_compile_options(pechka_unit_tests PRIVATE $<$<CXX_COMPILER_ID:GNU,Clang>:-Wall -Wextra>)
        add_test(NAME pechka.unit COMMAND pechka_unit_tests)
    endif()
    add_test(NAME pechka.js COMMAND ${CMAKE_CURRENT_SOURCE_DIR}/tests/run_js_tests.sh $<TARGET_FILE:pechka>)
    add_test(NAME pechka.serve COMMAND ${CMAKE_CURRENT_SOURCE_DIR}/tests/run_serve_test.sh $<TARGET_FILE:pechka>)
    add_test(NAME pechka.compile COMMAND ${CMAKE_CURRENT_SOURCE_DIR}/tests/run_compile_test.sh $<TARGET_FILE:pechka>)
endif()
