cmake_minimum_required(VERSION 3.22)
project(elur-bridge)

# QuickJS-ng @60984dc (post-v0.17.0) via FetchContent — pineado al mismo
# commit que el clone de referencia en la raíz del workspace, para que el
# oracle de paridad dev (QJS_BIN) y el runtime de device no diverjan.
# BC_VERSION 28 (bump respecto al tag 0.16.2) — ADR-0156.
include(FetchContent)
FetchContent_Declare(
    quickjs
    URL https://github.com/quickjs-ng/quickjs/archive/60984dc07cbb6b7885303b9542944b114203e918.tar.gz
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

# CESM (ADR-0055) + Yoga: código C++ compartido en framework/native/ —
# engine-agnostic y platform-agnostic; Android solo lo consume.
set(ELUR_NATIVE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../native)

# Motor de layout Taffy via C-ABI `native/layout/elur_layout.h` (ADR-0239).
# Busca primero `taffy-libs/<ABI>/libelur_layout_taffy.a`, luego
# `native/layout-taffy/target/<triple>/release/libelur_layout_taffy.a`, y si no
# existe lo compila automáticamente con `cargo`.
if(ANDROID_ABI STREQUAL "arm64-v8a")
    set(TAFFY_RUST_TRIPLE "aarch64-linux-android")
elseif(ANDROID_ABI STREQUAL "x86_64")
    set(TAFFY_RUST_TRIPLE "x86_64-linux-android")
elseif(ANDROID_ABI STREQUAL "armeabi-v7a")
    set(TAFFY_RUST_TRIPLE "armv7-linux-androideabi")
else()
    set(TAFFY_RUST_TRIPLE "i686-linux-android")
endif()
set(TAFFY_LIB "${CMAKE_CURRENT_SOURCE_DIR}/taffy-libs/${ANDROID_ABI}/libelur_layout_taffy.a")
if(NOT EXISTS "${TAFFY_LIB}")
    set(TAFFY_LIB "${ELUR_NATIVE_DIR}/layout-taffy/target/${TAFFY_RUST_TRIPLE}/release/libelur_layout_taffy.a")
endif()
if(NOT EXISTS "${TAFFY_LIB}")
    find_program(CARGO_EXECUTABLE cargo)
    if(NOT CARGO_EXECUTABLE)
        message(FATAL_ERROR "libelur_layout_taffy.a no encontrado para ${ANDROID_ABI} y cargo no está disponible")
    endif()
    add_custom_command(
        OUTPUT "${TAFFY_LIB}"
        COMMAND ${CARGO_EXECUTABLE} rustc --release --lib --crate-type staticlib --target ${TAFFY_RUST_TRIPLE}
        WORKING_DIRECTORY "${ELUR_NATIVE_DIR}/layout-taffy"
        COMMENT "Compilando libelur_layout_taffy.a para ${TAFFY_RUST_TRIPLE}"
    )
    add_custom_target(elur-layout-taffy-build DEPENDS "${TAFFY_LIB}")
endif()
add_library(elur-layout STATIC IMPORTED)
set_property(TARGET elur-layout PROPERTY IMPORTED_LOCATION "${TAFFY_LIB}")
if(TARGET elur-layout-taffy-build)
    add_dependencies(elur-layout elur-layout-taffy-build)
endif()
message(STATUS "Layout engine for ${ANDROID_ABI}: Taffy (${TAFFY_LIB})")

add_library(elur-cesm INTERFACE)
target_include_directories(elur-cesm INTERFACE ${ELUR_NATIVE_DIR})

add_library(elur-bridge SHARED elurBridge.cpp dlEncoderQjs.cpp elurLayout.cpp elurUiWorklet.cpp)
target_include_directories(elur-bridge PRIVATE ${ELUR_NATIVE_DIR})
target_link_libraries(elur-bridge PRIVATE quickjs elur-layout elur-cesm log)
# T-6: 16KB page size (Play, nov 2025) — los .so propios salen con
# p_align=4096 por default del NDK; max-page-size=16384 alinea los
# segmentos PT_LOAD para dispositivos 16KB (arm64/x86_64).
target_link_options(elur-bridge PRIVATE -Wl,-z,max-page-size=16384)

# Skia raster backend para `canvas` renderPolicy:"custom" (ADR-0123, §5.6):
# lib propia (carga lazy desde ElurSkiaCanvasView) — si el prebuilt no está,
# la cap `skia` reporta false y el nodo cae al backend Platform Views.
# Los artefactos (libskia.a + include/) son locales (gitignored): copiar
# desde el build del PoC o reconstruir Skia m147a.
set(SKIA_LIBS_DIR ${CMAKE_CURRENT_SOURCE_DIR}/skia-libs/${ANDROID_ABI})
if(EXISTS "${SKIA_LIBS_DIR}/libskia.a")
    add_library(skia STATIC IMPORTED)
    set_property(TARGET skia PROPERTY IMPORTED_LOCATION ${SKIA_LIBS_DIR}/libskia.a)
    add_library(elur-skia SHARED elurSkia.cpp)
    target_include_directories(elur-skia PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/skia-libs)
    target_compile_options(elur-skia PRIVATE -fexceptions -frtti)
    set_target_properties(elur-skia PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
    target_link_libraries(elur-skia PRIVATE skia jnigraphics log)
    target_link_options(elur-skia PRIVATE -Wl,-z,max-page-size=16384)
    message(STATUS "Skia prebuilt found for ${ANDROID_ABI} — building elur-skia")

    # Carril Skia de árbol completo (propuesta skia-renderer-arbol, fase
    # 4 — surface:"custom" en elur.app.json / -e surface custom en dev).
    # Monta native/skia-tree compartido; el glue aquí es solo superficie
    # ANativeWindow raster + ops/input/medida por JNI. Sin prebuilt la
    # cap `skiaTree` reporta false y el host cae a views con warn.
    add_library(elur-skiatree SHARED
        elurSkiaTree.cpp
        ${ELUR_NATIVE_DIR}/skia-tree/elur_skia_tree.cpp)
    target_include_directories(elur-skiatree PRIVATE
        ${CMAKE_CURRENT_SOURCE_DIR}/skia-libs
        ${ELUR_NATIVE_DIR})
    target_compile_options(elur-skiatree PRIVATE -fexceptions -frtti)
    set_target_properties(elur-skiatree PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
    target_link_libraries(elur-skiatree PRIVATE skia android log)
    target_link_options(elur-skiatree PRIVATE -Wl,-z,max-page-size=16384)
else()
    message(STATUS "Skia prebuilt not found for ${ANDROID_ABI} — canvas 'custom' y surface 'custom' degradarán a views")
endif()

# Hermes V1 (libhermesvm.so, HBC 99 — matchea hermesc 260318099.0.2) vendorizado
# en hermes-libs/<abi>/ desde com.facebook.hermes:hermes-android 260318099.0.2.
# jsi se compila desde hermes@260318099.0.0-stable (su IRuntime ABI no es la
# de react-android). Requiere ANDROID_STL=c++_shared (DT_NEEDED de libhermesvm).
set(HERMES_LIBS_DIR ${CMAKE_CURRENT_SOURCE_DIR}/hermes-libs/${ANDROID_ABI})
if(EXISTS "${HERMES_LIBS_DIR}/libhermesvm.so")
    add_library(hermesvm SHARED IMPORTED)
    set_property(TARGET hermesvm PROPERTY IMPORTED_LOCATION ${HERMES_LIBS_DIR}/libhermesvm.so)

    # jsi compilado desde hermes@260318099.0.0-stable — la API IRuntime de
    # Hermes V1 no es la de react-android (Runtime& vs IRuntime&). Nuestro
    # libjsi.so satisface el DT_NEEDED de libhermesvm.so y el bridge.
    add_library(jsi SHARED hermes-libs/jsi-impl/jsi.cpp)
    target_include_directories(jsi PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/hermes-libs/include)
    target_compile_options(jsi PRIVATE -Wno-non-virtual-dtor -fexceptions -frtti)
    set_target_properties(jsi PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
    target_link_options(jsi PRIVATE -Wl,-z,max-page-size=16384)

    add_library(elur-bridge-hermes SHARED elurBridgeHermes.cpp dlEncoderJsi.cpp elurLayout.cpp)
    target_include_directories(elur-bridge-hermes PRIVATE
        ${CMAKE_CURRENT_SOURCE_DIR}/hermes-libs/include ${ELUR_NATIVE_DIR})
    target_compile_options(elur-bridge-hermes PRIVATE -fexceptions -frtti)
    set_target_properties(elur-bridge-hermes PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
    target_link_libraries(elur-bridge-hermes PRIVATE hermesvm jsi elur-layout elur-cesm log)
    target_link_options(elur-bridge-hermes PRIVATE -Wl,-z,max-page-size=16384)
    message(STATUS "Hermes V1 found for ${ANDROID_ABI} — building elur-bridge-hermes")
else()
    message(STATUS "Hermes V1 not found for ${ANDROID_ABI} — skipping elur-bridge-hermes")
endif()
