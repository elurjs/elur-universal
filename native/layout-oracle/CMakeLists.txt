# Oráculo de layout host-side + C ABI + WASM/WASI (ADR-0107 / ADR-0231):
# compila el Yoga 3.2.1 vendored para:
#   1. Ejecutable CLI `yoga_oracle`
#   2. Librería compartida `libelur_oracle.{so,dylib,dll}` (C ABI)
#   3. Módulo WASM/WASI `yoga_oracle.wasm` con -DELUR_BUILD_WASM=ON
cmake_minimum_required(VERSION 3.18)
project(elur_layout_oracle CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

option(ELUR_BUILD_WASM "Compila el target WASI reactor yoga_oracle.wasm" OFF)

set(YOGA_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../yoga)
file(GLOB_RECURSE YOGA_SOURCES ${YOGA_DIR}/*.cpp)

add_library(yogacore STATIC ${YOGA_SOURCES})
target_include_directories(yogacore PUBLIC ${YOGA_DIR}/..)
if(ELUR_BUILD_WASM)
  target_compile_options(yogacore PRIVATE -fno-exceptions)
else()
  target_compile_options(yogacore PRIVATE -fexceptions -frtti)
endif()

add_library(oracle_core STATIC oracle_core.cpp ../layout/elur_layout_style.cpp)
target_include_directories(oracle_core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR} ${YOGA_DIR}/..)
target_link_libraries(oracle_core PUBLIC yogacore)
if(ELUR_BUILD_WASM)
  target_compile_options(oracle_core PRIVATE -fno-exceptions)
endif()

if(ELUR_BUILD_WASM)
  add_executable(yoga_oracle_wasm oracle_core.cpp ../layout/elur_layout_style.cpp)
  target_include_directories(yoga_oracle_wasm PRIVATE ${CMAKE_CURRENT_SOURCE_DIR} ${YOGA_DIR}/..)
  target_compile_options(yoga_oracle_wasm PRIVATE -fno-exceptions)
  target_link_libraries(yoga_oracle_wasm PRIVATE yogacore)
  set_target_properties(yoga_oracle_wasm PROPERTIES
    OUTPUT_NAME "yoga_oracle"
    SUFFIX ".wasm"
  )
  target_link_options(yoga_oracle_wasm PRIVATE
    -mexec-model=reactor
    -Wl,--export=elur_oracle_eval
    -Wl,--export=elur_oracle_alloc
    -Wl,--export=elur_oracle_free
    -Wl,--export=elur_oracle_abi_version
    -Wl,--no-entry
  )
else()
  add_library(elur_oracle SHARED oracle_core.cpp ../layout/elur_layout_style.cpp)
  target_include_directories(elur_oracle PUBLIC ${CMAKE_CURRENT_SOURCE_DIR} ${YOGA_DIR}/..)
  target_link_libraries(elur_oracle PRIVATE yogacore)

  add_executable(yoga_oracle oracle.cpp)
  target_link_libraries(yoga_oracle PRIVATE oracle_core)
endif()
