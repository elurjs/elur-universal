// Oráculo de layout (ADR-0107): corre el Yoga vendored del target
// Android FUERA del device — mismo código C++, compilado host-side.
// Formato stdin (una línea por instrucción):
//   node <id> <parentId|-> <k=v>[,<k=v>…]      # k=v usa la notación del
//                                            #    vocabulario de estilos
//   node <id> <parentId|-> measure=<w>x<h>x<lineH>[x<maxL>][,<k=v>…]
//                                            # measure = tamaño intrínseco
//                                            # estimado (texto): w/h de una
//                                            # línea, lineH por línea extra
//                                            # al envolver; maxL>0 = tope
//   layout <rootId> <w> <h>                   # calcula y vuelca rects
// Salida: una línea "id x y w h" por nodo, en orden de aparición.
// El CLI (cli/layout-oracle.mjs) compara contra los rects esperados del
// corpus (derivados del browser — §4.1 perfil L1); `sdui render` lo usa
// como oráculo de layout nativo (ADR-0182 P2).
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <layout/elur_layout_style.h>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>
#include <yoga/Yoga.h>

static YGConfigRef g_cfg;
static std::unordered_map<std::string, YGNodeRef> g_nodes;
static std::vector<std::string> g_order;

// Medida intrínseca estimada por nodo (texto del render SDUI): el host
// real remide las vistas hoja (requestLeafRemeasure); el oráculo no
// puede medir fuentes — el estimado llega del CLI marcado est:true.
struct MeasureSpec {
  float w = 0, h = 0, lineH = 0;
  int maxLines = 0;
};
static std::unordered_map<YGNodeRef, MeasureSpec> g_measures;

static YGSize measureCb(YGNodeConstRef n, float w, YGMeasureMode wm, float h,
                        YGMeasureMode hm) {
  auto it = g_measures.find(const_cast<YGNodeRef>(n));
  MeasureSpec m = it != g_measures.end() ? it->second : MeasureSpec{};
  float outW = m.w;
  if (wm == YGMeasureModeExactly)
    outW = w;
  else if (wm == YGMeasureModeAtMost && w < outW)
    outW = w;
  // Envoltura: si el ancho final recorta la línea estimada, el texto
  // crece en líneas enteras (modelo de línea uniforme).
  float lines = 1.f;
  if (m.lineH > 0.f && outW < m.w - 0.5f && outW > 0.f)
    lines = std::ceil(m.w / outW);
  if (m.maxLines > 0 && lines > (float)m.maxLines)
    lines = (float)m.maxLines;
  float outH = m.lineH > 0.f ? m.lineH * lines : m.h;
  if (hm == YGMeasureModeExactly)
    outH = h;
  else if (hm == YGMeasureModeAtMost && h < outH)
    outH = h;
  return {outW, outH};
}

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
        if (s == std::string::npos)
          continue;
        std::string p = kv.substr(s);
        if (p.rfind("measure=", 0) == 0) {
          MeasureSpec ms;
          std::sscanf(p.c_str() + 8, "%fx%fx%fx%d", &ms.w, &ms.h, &ms.lineH,
                      &ms.maxLines);
          g_measures[n] = ms;
          YGNodeSetMeasureFunc(n, measureCb);
          continue;
        }
        applyProp(n, p);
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
