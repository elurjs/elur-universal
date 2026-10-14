cmake_minimum_required(VERSION 3.22)
project(elur-linux CXX C)

# Host nativo Linux de Elur Universal (§19.4): QuickJS-ng embebido
# in-process + GTK4 + Pango + Yoga compartido (native/yoga, fase 0).
#
# Deps: pkg-config gtk4 (dev files). En máquinas sin libgtk-4-dev del
# sistema, los .pc locales se resuelven por PKG_CONFIG_PATH (ver
# targets/linux/README.md).
#
# QuickJS-ng: clone de referencia en <repo>/quickjs-ng (mismo árbol que
# el vendored Android, pin 60984dc / BC 28 — ADR-0156). Override con
# -DELUR_QJS_DIR=/ruta/quickjs-ng o cae a FetchContent del tarball pin.

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

find_package(PkgConfig REQUIRED)
pkg_check_modules(GTK4 REQUIRED IMPORTED_TARGET gtk4 fontconfig libsoup-3.0)
# ADR-0182: libcrypto (OpenSSL EVP) para el módulo builtin "crypto" —
# verificación ed25519 de envelopes SDUI. Opcional: sin él el módulo
# no se compila ni registra y negocia unavailable (fail-loud, no stub).
pkg_check_modules(LIBCRYPTO IMPORTED_TARGET libcrypto)

set(ELUR_NATIVE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../native)

# ── QuickJS-ng ─────────────────────────────────────────────────────
set(ELUR_QJS_DIR "" CACHE PATH "clone local de quickjs-ng (default ../../quickjs-ng)")
if(NOT ELUR_QJS_DIR)
    set(ELUR_QJS_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../../quickjs-ng)
endif()
if(EXISTS ${ELUR_QJS_DIR}/quickjs.c)
    set(QJS_SRC ${ELUR_QJS_DIR})
    message(STATUS "quickjs-ng desde clone local: ${QJS_SRC}")
else()
    include(FetchContent)
    FetchContent_Declare(
        quickjs
        URL https://github.com/quickjs-ng/quickjs/archive/60984dc07cbb6b7885303b9542944b114203e918.tar.gz
    )
    FetchContent_MakeAvailable(quickjs)
    set(QJS_SRC ${quickjs_SOURCE_DIR})
    message(STATUS "quickjs-ng via FetchContent: ${QJS_SRC}")
endif()

# 4 fuentes core (mismo set que el cmake de Android)
add_library(elur-quickjs STATIC
    ${QJS_SRC}/dtoa.c
    ${QJS_SRC}/libregexp.c
    ${QJS_SRC}/libunicode.c
    ${QJS_SRC}/quickjs.c
)
target_include_directories(elur-quickjs PUBLIC ${QJS_SRC})
target_compile_definitions(elur-quickjs PRIVATE _GNU_SOURCE)
target_compile_definitions(elur-quickjs PRIVATE QJS_DISABLE_DEBUGGER)
set_target_properties(elur-quickjs PROPERTIES POSITION_INDEPENDENT_CODE ON)

# ── Yoga compartido (native/yoga — fase 0, ADR-0110: 3.2.1 exige C++20)
file(GLOB_RECURSE YOGA_SOURCES ${ELUR_NATIVE_DIR}/yoga/*.cpp)
add_library(elur-yogacore STATIC ${YOGA_SOURCES})
target_include_directories(elur-yogacore PUBLIC ${ELUR_NATIVE_DIR})
target_compile_options(elur-yogacore PRIVATE -fexceptions -frtti)
set_target_properties(elur-yogacore PROPERTIES
    CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON POSITION_INDEPENDENT_CODE ON)

# ── Host ───────────────────────────────────────────────────────────
# Módulos de paquetes (bindings.linux, ADR-0076/0103): el toolchain
# emite generated/module_sources.cmake con las rutas de los .cpp de
# cada packages/*/linux + generated/elur_module_registrar.cpp con las
# llamadas register*. Sin bindings el archivo no existe — el weak
# symbol de elur_modules.cpp deja el registry vacío.
set(ELUR_MODULE_SOURCES "")
set(ELUR_MODULE_REGISTRAR "")
if(EXISTS ${CMAKE_CURRENT_SOURCE_DIR}/generated/module_sources.cmake)
    include(${CMAKE_CURRENT_SOURCE_DIR}/generated/module_sources.cmake)
    set(ELUR_MODULE_REGISTRAR
        ${CMAKE_CURRENT_SOURCE_DIR}/generated/elur_module_registrar.cpp)
endif()

add_executable(elur-linux
    src/main.cpp
    src/elur_host.cpp
    src/elur_applicator.cpp
    src/elur_yoga.cpp
    ${ELUR_NATIVE_DIR}/layout/elur_layout_style.cpp
    src/elur_modules.cpp
    src/elur_state_module.cpp
    src/elur_crypto_module.cpp
    src/elur_fonts.cpp
    src/elur_clip.cpp
    src/elur_tck_module.cpp
    ${ELUR_MODULE_REGISTRAR}
    ${ELUR_MODULE_SOURCES}
)
target_include_directories(elur-linux PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/src
    ${CMAKE_CURRENT_SOURCE_DIR}/../..)
target_link_libraries(elur-linux PRIVATE
    elur-quickjs elur-yogacore PkgConfig::GTK4 m dl pthread)
if(LIBCRYPTO_FOUND)
    target_link_libraries(elur-linux PRIVATE PkgConfig::LIBCRYPTO)
    target_compile_definitions(elur-linux PRIVATE ELUR_HAVE_CRYPTO)
    message(STATUS "módulo crypto: OpenSSL EVP Ed25519 habilitado")
else()
    message(STATUS "módulo crypto: sin libcrypto — negociará unavailable")
endif()
