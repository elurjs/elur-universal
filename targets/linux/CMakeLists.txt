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

set(ELUR_NATIVE_DIR "" CACHE PATH "directorio native compartido")
if(NOT ELUR_NATIVE_DIR)
    if(EXISTS ${CMAKE_CURRENT_SOURCE_DIR}/../../native/layout)
        set(ELUR_NATIVE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../native)
    elseif(EXISTS ${CMAKE_CURRENT_SOURCE_DIR}/../../universal/native/layout)
        set(ELUR_NATIVE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../universal/native)
    endif()
endif()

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

# ── Motor de layout Taffy via C-ABI `native/layout/elur_layout.h` (ADR-0239)
set(ELUR_LAYOUT_TAFFY_LIB "" CACHE FILEPATH "ruta a libelur_layout_taffy.a")
if(NOT ELUR_LAYOUT_TAFFY_LIB)
    if(EXISTS ${ELUR_NATIVE_DIR}/layout-taffy/target/release/libelur_layout_taffy.a)
        set(ELUR_LAYOUT_TAFFY_LIB ${ELUR_NATIVE_DIR}/layout-taffy/target/release/libelur_layout_taffy.a)
    endif()
endif()
if(NOT ELUR_LAYOUT_TAFFY_LIB OR NOT EXISTS ${ELUR_LAYOUT_TAFFY_LIB})
    find_program(CARGO_EXECUTABLE cargo)
    if(NOT CARGO_EXECUTABLE)
        message(FATAL_ERROR "libelur_layout_taffy.a no encontrado y cargo no disponible")
    endif()
    set(ELUR_LAYOUT_TAFFY_LIB ${ELUR_NATIVE_DIR}/layout-taffy/target/release/libelur_layout_taffy.a)
    add_custom_command(
        OUTPUT ${ELUR_LAYOUT_TAFFY_LIB}
        COMMAND ${CARGO_EXECUTABLE} build --release --lib
        WORKING_DIRECTORY ${ELUR_NATIVE_DIR}/layout-taffy
        COMMENT "Compilando libelur_layout_taffy.a (Taffy C-ABI)"
    )
    add_custom_target(elur-layout-taffy-build DEPENDS ${ELUR_LAYOUT_TAFFY_LIB})
endif()
add_library(elur-layout STATIC IMPORTED GLOBAL)
set_target_properties(elur-layout PROPERTIES
    IMPORTED_LOCATION ${ELUR_LAYOUT_TAFFY_LIB})
if(TARGET elur-layout-taffy-build)
    add_dependencies(elur-layout elur-layout-taffy-build)
endif()
message(STATUS "layout engine: Taffy (${ELUR_LAYOUT_TAFFY_LIB})")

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

# ADR-0187 — perfil de hilos. OFF (default): perfil S, js = ui = hilo
# GTK. ON: perfil D, el runtime QuickJS corre en un hilo propio con
# cola de tareas; las ops cruzan al ui como JSON (boundary de marshal
# real — flushOps/JSValue no cruzan hilos). Pensado para ejercitar el
# interleaving que Android ya tiene; combinar con -DCMAKE_BUILD_TYPE=
# Debug + sanitizers para CI de carreras.
option(ELUR_THREAD_MODEL_D "Perfil D: hilo JS propio + GTK como ui" OFF)
# TSan sobre el perfil D: -DELUR_TSAN=ON -DELUR_THREAD_MODEL_D=ON.
option(ELUR_TSAN "ThreadSanitizer (build de CI para perfil D)" OFF)

# Carril Skia opt-in (ADR-0123, propuesta skia-renderer-arbol fase 0):
# libskia.a estática local en targets/linux/skia-libs (gitignored,
# mismo patrón que skia-libs/<ABI> de Android). Sin la lib el host
# compila igual — el aplicador queda como stub y renderer=skia cae a
# views con warn explícito.
set(ELUR_SKIA_LIBS_DIR ${CMAKE_CURRENT_SOURCE_DIR}/skia-libs)
if(EXISTS ${ELUR_SKIA_LIBS_DIR}/libskia.a)
    pkg_check_modules(FREETYPE REQUIRED IMPORTED_TARGET freetype2)
    add_library(elur-skiatree STATIC
        ${ELUR_NATIVE_DIR}/skia-tree/elur_skia_tree.cpp)
    target_include_directories(elur-skiatree PUBLIC
        ${ELUR_NATIVE_DIR}/skia-tree ${ELUR_SKIA_LIBS_DIR})
    target_compile_options(elur-skiatree PRIVATE -fexceptions -frtti)
    set_target_properties(elur-skiatree PROPERTIES
        CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON)
    set(ELUR_SKIA_LIB ${ELUR_SKIA_LIBS_DIR}/libskia.a
        ${ELUR_SKIA_LIBS_DIR}/libskcms.a)
    message(STATUS "skia opt-in: ${ELUR_SKIA_LIBS_DIR}/libskia.a")
    # Fase 3 — módulos de texto (rebuild con harfbuzz+icu bundled,
    # args del vendor/skia out/linux-text): paragraph+shaper+unicode.
    # Sin libskparagraph.a el árbol cae al path measureText/drawString
    # (ELUR_SKIA_TEXT=1 marca el path completo — PUBLIC: la cabecera
    # cambia de layout y el flag debe llegar a todo consumidor).
    if(EXISTS ${ELUR_SKIA_LIBS_DIR}/libskparagraph.a)
        target_compile_definitions(elur-skiatree PUBLIC ELUR_SKIA_TEXT=1)
        foreach(m skparagraph skshaper skunicode_icu skunicode_core
                  icu harfbuzz)
            if(EXISTS ${ELUR_SKIA_LIBS_DIR}/lib${m}.a)
                list(APPEND ELUR_SKIA_LIB ${ELUR_SKIA_LIBS_DIR}/lib${m}.a)
            endif()
        endforeach()
    endif()
    # Fase 4 — backend GPU opt-in: si la libskia trae Ganesh GL
    # (rebuild con skia_use_gl/egl/epoxy_egl) expone ELUR_SKIA_GL y
    # enlaza epoxy; sin esos símbolos backend=gl cae a raster con warn.
    find_program(NM_EXECUTABLE nm)
    if(NM_EXECUTABLE)
        execute_process(COMMAND ${NM_EXECUTABLE} ${ELUR_SKIA_LIBS_DIR}/libskia.a
            OUTPUT_VARIABLE ELUR_SKIA_SYMS ERROR_QUIET)
        if(ELUR_SKIA_SYMS MATCHES "GrDirectContexts6MakeGL")
            target_compile_definitions(elur-skiatree PUBLIC ELUR_SKIA_GL=1)
            pkg_check_modules(EPOXY REQUIRED IMPORTED_TARGET epoxy)
            list(APPEND ELUR_SKIA_LIB PkgConfig::EPOXY)
            message(STATUS "skia gpu: backend gl disponible (--skia-backend gl)")
        endif()
    endif()
endif()

add_executable(elur-linux
    src/main.cpp
    src/elur_host.cpp
    src/elur_applicator.cpp
    src/elur_skia_app.cpp
    src/elur_skia_a11y.cpp
    src/elur_shot.cpp
    src/elur_layout_host.cpp
    src/elur_modules.cpp
    src/elur_state_module.cpp
    src/elur_http_module.cpp
    src/elur_realtime_module.cpp
    src/elur_ui_module.cpp
    src/elur_crypto_module.cpp
    src/elur_fonts.cpp
    src/elur_clip.cpp
    src/elur_tck_module.cpp
    ${ELUR_MODULE_REGISTRAR}
    ${ELUR_MODULE_SOURCES}
)
target_include_directories(elur-linux PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/src
    ${ELUR_NATIVE_DIR}
    ${CMAKE_CURRENT_SOURCE_DIR}/../..)
target_link_libraries(elur-linux PRIVATE
    elur-quickjs elur-layout PkgConfig::GTK4 m dl pthread)
if(ELUR_SKIA_LIB)
    target_include_directories(elur-linux PRIVATE
        ${ELUR_SKIA_LIBS_DIR})
    target_compile_definitions(elur-linux PRIVATE ELUR_HAS_SKIA=1)
    # Skia estático: fontconfig del sistema (ya viene por GTK4) +
    # freetype (skia_use_system_freetype2 de la build oficial).
    target_link_libraries(elur-linux PRIVATE elur-skiatree
        ${ELUR_SKIA_LIB} PkgConfig::FREETYPE fontconfig)
endif()
if(ELUR_THREAD_MODEL_D)
    target_compile_definitions(elur-linux PRIVATE ELUR_THREAD_MODEL_D=1)
    message(STATUS "perfil de hilos: D (hilo js propio + ui GTK)")
else()
    message(STATUS "perfil de hilos: S (js = ui = GTK)")
endif()
if(ELUR_TSAN)
    target_compile_options(elur-linux PRIVATE -fsanitize=thread -g)
    target_link_options(elur-linux PRIVATE -fsanitize=thread)
    # quickjs también bajo TSan — un .o sin instrumentar deja huecos en el grafo.
    target_compile_options(elur-quickjs PRIVATE -fsanitize=thread -g)
    target_link_libraries(elur-quickjs PRIVATE -fsanitize=thread)
    message(STATUS "TSan habilitado (usar con ELUR_THREAD_MODEL_D=ON)")
endif()
if(LIBCRYPTO_FOUND)
    target_link_libraries(elur-linux PRIVATE PkgConfig::LIBCRYPTO)
    target_compile_definitions(elur-linux PRIVATE ELUR_HAVE_CRYPTO)
    message(STATUS "módulo crypto: OpenSSL EVP Ed25519 habilitado")
else()
    message(STATUS "módulo crypto: sin libcrypto — negociará unavailable")
endif()
