// Oráculo de layout (ADR-0107): corre el Yoga vendored del target
// Android FUERA del device — mismo código C++, compilado host-side.
// Formato stdin (una línea por instrucción):
//   node <id> <parentId|-> <k=v>[,<k=v>…]      # k=v usa la notación del
//                                            #    vocabulario de estilos
//   layout <rootId> <w> <h>                   # calcula y vuelca rects
// Salida: una línea "id x y w h" por nodo, en orden de aparición.
// El CLI (cli/layout-oracle.mjs) compara contra los rects esperados del
// corpus (derivados del browser — §4.1 perfil L1).
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>
#include <layout/elur_layout_style.h>
#include <yoga/Yoga.h>

static YGConfigRef g_cfg;
static std::unordered_map<std::string, YGNodeRef> g_nodes;
static std::vector<std::string> g_order;

static void applyProp(YGNodeRef n, const std::string &kv) {
  auto eq = kv.find('=');
  if (eq == std::string::npos)
    return;
  std::string k = kv.substr(0, eq), v = kv.substr(eq + 1);
  // isNum = el literal es un número completo (contrato del wire);
  // "50%"/"auto"/"row" van por str igual que en los hosts.
  char *end = nullptr;
  float num = std::strtof(v.c_str(), &end);
  bool isNum = !v.empty() && end == v.c_str() + v.size();
  elur::layout::applyStyleProp(n, k, num, v, isNum);
}

static void dump(YGNodeRef n) {
  for (auto &id : g_order) {
    auto it = g_nodes.find(id);
    if (it == g_nodes.end())
      continue;
    printf("%s %.2f %.2f %.2f %.2f\n", id.c_str(),
           (double)YGNodeLayoutGetLeft(it->second),
           (double)YGNodeLayoutGetTop(it->second),
           (double)YGNodeLayoutGetWidth(it->second),
           (double)YGNodeLayoutGetHeight(it->second));
  }
}

int main() {
  g_cfg = YGConfigNew();
  YGConfigSetPointScaleFactor(g_cfg, 0.f); // sin rounding a px — raw
  YGConfigSetErrata(g_cfg, YGErrataNone);  // explícita — mismo contrato
                                           // que el bridge (ADR-0110)
  char line[8192];
  while (std::fgets(line, sizeof(line), stdin)) {
    std::istringstream ss(line);
    std::string cmd;
    ss >> cmd;
    if (cmd == "node") {
      std::string id, parent, props;
      ss >> id >> parent;
      std::getline(ss, props);
      YGNodeRef n = YGNodeNewWithConfig(g_cfg);
      std::istringstream ps(props);
      std::string kv;
      while (std::getline(ps, kv, ',')) {
        auto s = kv.find_first_not_of(" \t");
        if (s != std::string::npos)
          applyProp(n, kv.substr(s));
      }
      g_nodes[id] = n;
      g_order.push_back(id);
      if (parent != "-") {
        auto it = g_nodes.find(parent);
        if (it != g_nodes.end())
          YGNodeInsertChild(it->second, n, YGNodeGetChildCount(it->second));
      }
    } else if (cmd == "layout") {
      std::string root;
      float w, h;
      ss >> root >> w >> h;
      auto it = g_nodes.find(root);
      if (it != g_nodes.end())
        YGNodeCalculateLayout(it->second, w, h, YGDirectionLTR);
      dump(it->second);
    }
  }
  return 0;
}
