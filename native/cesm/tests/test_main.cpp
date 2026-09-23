// Runner del harness CESM (sin deps externas).
#include "test_util.h"

int main() {
  for (auto &c : cases()) {
    std::printf("[RUN] %s\n", c.name);
    int before = failures();
    c.fn();
    std::printf(failures() == before ? "[ OK] %s\n" : "[FAIL] %s\n", c.name);
  }
  std::printf("== %zu tests, %d fallos ==\n", cases().size(), failures());
  return failures() ? 1 : 0;
}
