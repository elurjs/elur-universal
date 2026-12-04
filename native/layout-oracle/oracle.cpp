// native/layout-oracle/oracle.cpp — wrapper CLI sobre `elur_oracle_eval`
// (ADR-0107 / ADR-0231): lee instrucciones por stdin y vuelca rects por stdout
// con 0.0 px de deriva respecto a `libelur_oracle` y `yoga_oracle.wasm`.

#include "elur_oracle.h"

#include <cstdio>
#include <string>
#include <vector>

int main() {
  std::string input;
  char chunk[8192];
  size_t nread = 0;
  while ((nread = std::fread(chunk, 1, sizeof(chunk), stdin)) > 0) {
    input.append(chunk, nread);
  }
  if (input.empty())
    return 0;

  int32_t cap = 65536;
  std::vector<char> out((size_t)cap);
  int32_t n = elur_oracle_eval(input.data(), (int32_t)input.size(), out.data(), cap);
  if (n < 0) {
    int32_t needed = -n;
    if (needed <= 0)
      return 1;
    out.resize((size_t)needed);
    n = elur_oracle_eval(input.data(), (int32_t)input.size(), out.data(), needed);
  }
  if (n > 0)
    std::fwrite(out.data(), 1, (size_t)n, stdout);
  return 0;
}
