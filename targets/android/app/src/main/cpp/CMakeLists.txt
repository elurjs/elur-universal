cmake_minimum_required(VERSION 3.22)
project(elur-bridge)

# QuickJS-ng v0.16.2 (upstream) via FetchContent — la misma fuente que el
# clone de referencia en la raíz del workspace. Sin vendoring.
include(FetchContent)
FetchContent_Declare(
    quickjs
    URL https://github.com/quickjs-ng/quickjs/archive/refs/tags/v0.16.2.tar.gz
)
FetchContent_MakeAvailable(quickjs)

# 4 fuentes core de quickjs-ng (qjs_sources en su CMakeLists)
set(QJS_SOURCES
    ${quickjs_SOURCE_DIR}/dtoa.c
    ${quickjs_SOURCE_DIR}/libregexp.c
    ${quickjs_SOURCE_DIR}/libunicode.c
    ${quickjs_SOURCE_DIR}/quickjs.c
)

add_library(quickjs STATIC ${QJS_SOURCES})
target_include_directories(quickjs PUBLIC ${quickjs_SOURCE_DIR})
target_compile_definitions(quickjs PRIVATE _GNU_SOURCE)
# El runtime embebido no usa std/os modules
target_compile_definitions(quickjs PRIVATE QJS_DISABLE_DEBUGGER)

add_library(elur-bridge SHARED elurBridge.cpp)
target_link_libraries(elur-bridge PRIVATE quickjs log)
