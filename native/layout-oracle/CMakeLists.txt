# Oráculo de layout host-side (ADR-0107): compila el Yoga vendored del
# target Android — el oracle prueba el MISMO engine que se shipa, no
# un npm paralelo. Build:
#   cmake -B build && cmake --build build && ./build/yoga_oracle
cmake_minimum_required(VERSION 3.18)
project(elur_layout_oracle CXX)
# Yoga 3.2.1 (ADR-0110) exige C++20 (concepts en enums/YogaEnums.h).
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(YOGA_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../targets/android/app/src/main/cpp/yoga)
# 3.x: fuentes repartidas en subdirs (algorithm/, node/, style/…) — glob
# recursivo, sin tests ni mains propios en el árbol vendored.
file(GLOB_RECURSE YOGA_SOURCES ${YOGA_DIR}/*.cpp)

add_library(yogacore STATIC ${YOGA_SOURCES})
# Los .cpp incluyen <yoga/…> — el include dir es el padre de yoga/.
target_include_directories(yogacore PUBLIC ${YOGA_DIR}/..)
target_compile_options(yogacore PRIVATE -fexceptions -frtti)

add_executable(yoga_oracle oracle.cpp)
target_link_libraries(yoga_oracle PRIVATE yogacore)
