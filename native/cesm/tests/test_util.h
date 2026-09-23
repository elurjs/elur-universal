// Utilidades compartidas del harness CESM.
#pragma once
#include <cstdio>
#include <functional>
#include <vector>

struct Case { const char* name; std::function<void()> fn; };
inline std::vector<Case>& cases() { static std::vector<Case> c; return c; }
inline int& failures() { static int f = 0; return f; }

#define TEST(name)                                          \
    static void name();                                     \
    static const bool reg_##name = [] {                     \
        cases().push_back({#name, name}); return true; }(); \
    static void name()

#define CHECK(cond)                                            \
    do {                                                       \
        if (!(cond)) {                                         \
            ++failures();                                      \
            std::printf("  FAIL %s:%d: %s\n", __FILE__,        \
                        __LINE__, #cond);                      \
        }                                                      \
    } while (0)
