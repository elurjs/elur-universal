# Oráculo de layout host-side (ADR-0107): compila el Yoga vendored del
# target Android — el oracle prueba el MISMO engine que se shipa, no
# un npm paralelo. Build:
#   cmake -B build && cmake --build build && ./build/yoga_oracle
cmake_minimum_required(VERSION 3.18)
project(elur_layout_oracle CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(YOGA_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../targets/android/app/src/main/cpp/yoga)
file(GLOB YOGA_SOURCES ${YOGA_DIR}/*.cpp ${YOGA_DIR}/event/*.cpp)

add_library(yogacore STATIC ${YOGA_SOURCES})
# Los .cpp incluyen <yoga/…> — el include dir es el padre de yoga/.
target_include_directories(yogacore PUBLIC ${YOGA_DIR}/..)
target_compile_options(yogacore PRIVATE -fexceptions -frtti)

add_executable(yoga_oracle oracle.cpp)
target_link_libraries(yoga_oracle PRIVATE yogacore)
