# Harness standalone CESM: compila y corre en el host (x86), sin Android.
# QuickJS se prueba con el runtime real (libqjs.a de ../quickjs-ng/build).
# Hermes: solo compile-check contra los headers JSI vendorizados (no hay
# libhermes enlazable en x86; el runtime se prueba en dispositivo).
#
#   cmake -B build -S . && cmake --build build && ./build/cesm_tests
#   QJS_ROOT=/path/to/quickjs-ng cmake -B build -S .   (si difiere)

cmake_minimum_required(VERSION 3.20)
project(cesm_tests CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(NOT DEFINED QJS_ROOT)
    set(QJS_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/../../../../quickjs-ng")
endif()
set(QJS_BUILD "${QJS_ROOT}/build")

find_library(QJS_LIB qjs PATHS "${QJS_BUILD}" NO_DEFAULT_PATH REQUIRED)
find_library(QJS_LIBC qjs-libc PATHS "${QJS_BUILD}" NO_DEFAULT_PATH REQUIRED)

add_executable(cesm_tests
    test_core.cpp
    test_ring.cpp
    test_slots.cpp
    test_sync.cpp
    test_quickjs_adapter.cpp
    test_main.cpp)

target_include_directories(cesm_tests PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/.."
    "${QJS_ROOT}")
target_link_libraries(cesm_tests PRIVATE
    "${QJS_LIB}" "${QJS_LIBC}" pthread m dl)

# Compile-check del adapter JSI (sin runtime enlazable en host).
set(HERMES_INCLUDE
    "${CMAKE_CURRENT_SOURCE_DIR}/../../../targets/android/app/src/main/cpp/hermes-libs/include")
if(EXISTS "${HERMES_INCLUDE}/jsi/jsi.h")
    add_library(cesm_hermes_compile_check OBJECT compile_check_hermes.cpp)
    target_include_directories(cesm_hermes_compile_check PRIVATE
        "${CMAKE_CURRENT_SOURCE_DIR}/.." "${HERMES_INCLUDE}")
    message(STATUS "CESM: hermes adapter compile-check habilitado")
else()
    message(STATUS "CESM: headers JSI no encontrados, se omite compile-check")
endif()

enable_testing()
add_test(NAME cesm COMMAND cesm_tests)
