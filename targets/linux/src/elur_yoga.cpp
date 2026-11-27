// elur_yoga.cpp — ver header. Árbol Yoga del host Linux: la tabla
// clave→setter vive en native/layout (elur::layout, ADR-0174); aquí
// solo queda el estado del árbol, la medida de hojas y la guarda de
// padding en hojas con measureFunc (el host lo suma al widget). Se
// omiten: JNI/density (in-process), rowTrees (cap native-list ausente)
// y delegado `layout` (pendiente).

#include "elur_yoga.h"
#include <cstdio>
#include <functional>
#include <layout/elur_layout_style.h>
#include <unordered_map>
#include <vector>

namespace elur::yoga {
namespace {

struct Entry {
  YGNodeRef node = nullptr;
  std::string type;
  bool emitted = false;
  float lastX = 0, lastY = 0, lastW = -1, lastH = -1;
  // Padding resuelto por edge físico — solo lo consume el host en
  // hojas con measureFunc (Yoga lo salta ahí); en contenedores el
  // padding vive en el árbol y esto queda a 0.
  float padL = 0, padT = 0, padR = 0, padB = 0;
};

std::unordered_map<int, Entry> g_nodes;
YGNodeRef g_root = nullptr;
YGConfigRef g_config = nullptr;
float g_vpW = 0, g_vpH = 0;
bool g_rtl = false;
bool g_dirty = false;
bool g_hasViewport = false;
MeasureHook g_measure;
BaselineHook g_baseline;
std::unordered_map<int, int> g_absorbedByButton;

bool isLeafType(const std::string &t) {
  return t == "text" || t == "image" || t == "text-input" || t == "switch" ||
         t == "slider";
}

YGSize measureLeaf(YGNodeConstRef node, float w, YGMeasureMode wMode, float h,
                   YGMeasureMode hMode) {
  intptr_t ctx = reinterpret_cast<intptr_t>(YGNodeGetContext(node));
  if (ctx == 0 || !g_measure)
    return {0, 0};
  float ow = 0, oh = 0;
  g_measure(static_cast<int>(ctx), w, static_cast<int>(wMode), h,
            static_cast<int>(hMode), ow, oh);
  return {ow, oh};
}

float baselineLeaf(YGNodeConstRef node, float w, float h) {
  intptr_t ctx = reinterpret_cast<intptr_t>(YGNodeGetContext(node));
  if (ctx == 0 || !g_baseline)
    return h;
  return g_baseline(static_cast<int>(ctx), w, h);
}

void emitDfs(YGNodeRef yg, int skipId, const RectSink &sink, int &count) {
  (void)skipId;
  uint32_t n = YGNodeGetChildCount(yg);
  for (uint32_t i = 0; i < n; i++) {
    YGNodeRef child = YGNodeGetChild(yg, i);
    int id =
        static_cast<int>(reinterpret_cast<intptr_t>(YGNodeGetContext(child)));
    if (id != 0) {
      auto it = g_nodes.find(id);
      if (it != g_nodes.end()) {
        Entry &e = it->second;
        float x = YGNodeLayoutGetLeft(child);
        float y = YGNodeLayoutGetTop(child);
        float w = YGNodeLayoutGetWidth(child);
        float h = YGNodeLayoutGetHeight(child);
        if (!e.emitted || x != e.lastX || y != e.lastY || w != e.lastW ||
            h != e.lastH) {
          e.emitted = true;
          e.lastX = x;
          e.lastY = y;
          e.lastW = w;
          e.lastH = h;
          sink(id, x, y, w, h);
          count++;
        }
      }
    }
    emitDfs(child, skipId, sink, count);
  }
}

} // namespace

void init() {
  g_config = YGConfigNew();
  // Paridad con Android (ADR-0110): errata None explícita — Yoga 3.2 es
  // W3C-conforme por defecto; fijarlo blinda el contrato ante upstream.
  YGConfigSetErrata(g_config, YGErrataNone);
  // PointScaleFactor: default 1.0 igual que Android (que tampoco lo
  // fija — el grid es en unidades lógicas, la density se divide en la
  // frontera). Yoga ceil-ea medidas de hoja al grid (14.4→15/16
  // mientras la fila floor-ea a 14) — divergencia Yoga↔CSS compartida
  // con Android, no específica de Linux.
}

void shutdown() {
  // g_root es también entrada de g_nodes (se asigna en nodeCreate) —
  // un solo free por nodo: el loop los libera todos.
  for (auto &kv : g_nodes)
    YGNodeFree(kv.second.node);
  g_nodes.clear();
  g_root = nullptr;
  if (g_config)
    YGConfigFree(g_config);
  g_config = nullptr;
}

void setViewport(float w, float h, bool rtl) {
  g_vpW = w;
  g_vpH = h;
  g_rtl = rtl;
  g_hasViewport = w > 0 && h > 0;
  g_dirty = true;
}

bool hasViewport() { return g_hasViewport; }
void markDirty() { g_dirty = true; }

void markAllLeavesDirty() {
  for (auto &kv : g_nodes)
    if (YGNodeHasMeasureFunc(kv.second.node))
      YGNodeMarkDirty(kv.second.node);
  g_dirty = true;
}
void setMeasureHook(MeasureHook hook) { g_measure = std::move(hook); }
void setBaselineHook(BaselineHook hook) { g_baseline = std::move(hook); }

void nodeCreate(int id, const std::string &type) {
  Entry e;
  e.type = type;
  e.node = YGNodeNewWithConfig(g_config);
  if (type == "column")
    YGNodeStyleSetFlexDirection(e.node, YGFlexDirectionColumn);
  else if (type == "row")
    YGNodeStyleSetFlexDirection(e.node, YGFlexDirectionRow);
  else if (type == "scroll-view")
    // ADR-0128: contenedor de scroll — los hijos se miden sin límite
    // en el eje principal (overflow:auto web).
    YGNodeStyleSetOverflow(e.node, YGOverflowScroll);
  YGNodeSetContext(e.node, reinterpret_cast<void *>(static_cast<intptr_t>(id)));
  if (isLeafType(type)) {
    YGNodeSetMeasureFunc(e.node, measureLeaf);
    YGNodeSetBaselineFunc(e.node, baselineLeaf);
  }
  g_nodes[id] = e;
  // El primer nodo creado es la raíz (paridad Android: no hay root
  // sintético — el shell recibe las dims del viewport directas).
  if (!g_root)
    g_root = e.node;
  g_dirty = true;
}

void nodeDelete(int id) {
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  YGNodeRef yg = it->second.node;
  if (YGNodeRef owner = YGNodeGetOwner(yg))
    YGNodeRemoveChild(owner, yg);
  // destroy libera el nodo (detach no): hijos detach primero, luego free.
  while (YGNodeGetChildCount(yg) > 0)
    YGNodeRemoveChild(yg, YGNodeGetChild(yg, 0));
  YGNodeFree(yg);
  if (g_root == yg)
    g_root = nullptr;
  for (auto &kv : g_absorbedByButton)
    if (kv.second == id)
      kv.second = 0;
  g_absorbedByButton.erase(id);
  g_nodes.erase(it);
  g_dirty = true;
}

void clearPadding(YGNodeRef n) {
  for (int e = YGEdgeLeft; e <= YGEdgeAll; e++)
    YGNodeStyleSetPadding(n, static_cast<YGEdge>(e), YGUndefined);
}

void markLeafDirty(int id) {
  auto ab = g_absorbedByButton.find(id);
  if (ab != g_absorbedByButton.end() && ab->second != 0)
    id = ab->second;
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  if (YGNodeHasMeasureFunc(it->second.node)) {
    YGNodeMarkDirty(it->second.node);
    g_dirty = true;
  }
}

void nodeInsert(int parentId, int childId, int index) {
  auto p = g_nodes.find(parentId);
  auto c = g_nodes.find(childId);
  // La raíz (shell) no tiene padre en el árbol — insert-child a 0 solo
  // ancla el widget en el surface del host, no entra a Yoga.
  if (p == g_nodes.end() || c == g_nodes.end())
    return;
  YGNodeRef parent = p->second.node;
  // button absorbe hijos text únicos como label: no entran al árbol y el
  // padre pasa a medirse como hoja (paridad Windows/Android). Hijos
  // compuestos (row/column, p.ej. A2UI Button) sí entran al árbol Yoga.
  if (p->second.type == "button" && c->second.type == "text" &&
      YGNodeGetChildCount(parent) == 0) {
    YGNodeSetMeasureFunc(p->second.node, measureLeaf);
    g_absorbedByButton[childId] = parentId;
    clearPadding(p->second.node);
    g_dirty = true;
    return;
  }
  // Re-parenting/reorder: InsertChild aborta si el hijo ya tiene
  // owner (move-child, popPreview) → detach primero.
  if (YGNodeRef owner = YGNodeGetOwner(c->second.node))
    YGNodeRemoveChild(owner, c->second.node);
  uint32_t count = YGNodeGetChildCount(parent);
  YGNodeInsertChild(parent, c->second.node,
                    static_cast<uint32_t>(index) > count
                        ? count
                        : static_cast<uint32_t>(index));
  g_dirty = true;
}

void nodeRemove(int parentId, int childId) {
  auto p = g_nodes.find(parentId);
  auto c = g_nodes.find(childId);
  if (p == g_nodes.end() || c == g_nodes.end())
    return;
  YGNodeRef parent = p->second.node;
  // Hijo absorbido: nunca se insertó — solo limpiar la redirección.
  if (g_absorbedByButton.erase(childId) > 0) {
    if (YGNodeHasMeasureFunc(parent))
      YGNodeMarkDirty(parent);
    g_dirty = true;
    return;
  }
  YGNodeRemoveChild(parent, c->second.node);
  g_dirty = true;
}

void nodeMove(int parentId, int childId, int index) {
  nodeRemove(parentId, childId);
  nodeInsert(parentId, childId, index);
}

void nodeSetStyle(int id, const std::string &key, bool isNum, double num,
                  const std::string &str) {
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  // Padding en hoja con measure func: lo lleva el widget en su
  // medida — aplicarlo también aquí lo contaría dos veces (igual
  // que Android: applyLeafPadding host-side).
  if (key.rfind("padding", 0) == 0 && YGNodeHasMeasureFunc(it->second.node)) {
    // Hoja medida: el padding lo suma el host a la medida (padW/padH
    // Android) y lo aplica al widget — no entra al árbol.
    float pv = static_cast<float>(num);
    switch (elur::layout::edgeOf(key.substr(7))) {
    case YGEdgeAll:
      it->second.padL = it->second.padR = it->second.padT = it->second.padB =
          pv;
      break;
    case YGEdgeHorizontal:
      it->second.padL = it->second.padR = pv;
      break;
    case YGEdgeVertical:
      it->second.padT = it->second.padB = pv;
      break;
    case YGEdgeLeft:
      it->second.padL = pv;
      break;
    case YGEdgeRight:
      it->second.padR = pv;
      break;
    case YGEdgeTop:
      it->second.padT = pv;
      break;
    case YGEdgeBottom:
      it->second.padB = pv;
      break;
    case YGEdgeStart:
      if (g_rtl)
        it->second.padR = pv;
      else
        it->second.padL = pv;
      break;
    case YGEdgeEnd:
      if (g_rtl)
        it->second.padL = pv;
      else
        it->second.padR = pv;
      break;
    default:
      break;
    }
    g_dirty = true; // la medida de la hoja cambia
    YGNodeMarkDirty(it->second.node);
    return;
  }
  if (elur::layout::applyStyleProp(it->second.node, key, num, str, isNum))
    g_dirty = true;
}

void nodeSetText(int id) { markLeafDirty(id); }

void nodeSetDir(int id, bool rtl) {
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  YGNodeStyleSetDirection(it->second.node,
                          rtl ? YGDirectionRTL : YGDirectionLTR);
  g_dirty = true;
}

void absorbIntoButton(int textId, int buttonId) {
  g_absorbedByButton[textId] = buttonId;
}

int layoutIfDirty(const RectSink &sink) {
  if (!g_dirty || !g_hasViewport || !g_root)
    return 0;
  g_dirty = false;
  YGNodeStyleSetWidth(g_root, g_vpW);
  YGNodeStyleSetHeight(g_root, g_vpH);
  YGNodeCalculateLayout(g_root, g_vpW, g_vpH,
                        g_rtl ? YGDirectionRTL : YGDirectionLTR);
  int count = 0;
  // La raíz (shell) también emite: es el viewport de pantallas y su
  // widget nativo necesita la caja para recortar transiciones nav-*
  // (ElurClip — sin box propio reportaría la unión de hijos y la
  // ventana crecería con el off-canvas).
  int rid =
      static_cast<int>(reinterpret_cast<intptr_t>(YGNodeGetContext(g_root)));
  if (rid != 0) {
    auto it = g_nodes.find(rid);
    if (it != g_nodes.end()) {
      Entry &e = it->second;
      float x = YGNodeLayoutGetLeft(g_root);
      float y = YGNodeLayoutGetTop(g_root);
      float w = YGNodeLayoutGetWidth(g_root);
      float h = YGNodeLayoutGetHeight(g_root);
      if (!e.emitted || x != e.lastX || y != e.lastY || w != e.lastW ||
          h != e.lastH) {
        e.emitted = true;
        e.lastX = x;
        e.lastY = y;
        e.lastW = w;
        e.lastH = h;
        sink(rid, x, y, w, h);
        count++;
      }
    }
  }
  emitDfs(g_root, 0, sink, count);
  return count;
}

void dumpRects(FILE *out) {
  if (!g_root)
    return;
  auto num = [](float v, char *b) {
    snprintf(b, 24, "%.4g", v);
    for (char *p = b; *p; p++)
      if (*p == ',')
        *p = '.';
    return b;
  };
  fprintf(out, "[rect] begin\n");
  int rid =
      static_cast<int>(reinterpret_cast<intptr_t>(YGNodeGetContext(g_root)));
  if (rid) {
    char x[24], y[24], w[24], h[24];
    fprintf(out, "[rect] id=%d p=-1 %s,%s,%s,%s\n", rid,
            num(YGNodeLayoutGetLeft(g_root), x),
            num(YGNodeLayoutGetTop(g_root), y),
            num(YGNodeLayoutGetWidth(g_root), w),
            num(YGNodeLayoutGetHeight(g_root), h));
  }
  std::function<void(YGNodeRef)> dfs = [&](YGNodeRef yg) {
    int pid =
        static_cast<int>(reinterpret_cast<intptr_t>(YGNodeGetContext(yg)));
    uint32_t n = YGNodeGetChildCount(yg);
    for (uint32_t i = 0; i < n; i++) {
      YGNodeRef child = YGNodeGetChild(yg, i);
      // display:none no genera caja — el colector web filtra los suyos
      // (cs.display==="none" → skip); misma semántica para que el
      // árbol de comparación no cuente nodos fantasma.
      if (YGNodeStyleGetDisplay(child) == YGDisplayNone)
        continue;
      int id =
          static_cast<int>(reinterpret_cast<intptr_t>(YGNodeGetContext(child)));
      if (id) {
        char x[24], y[24], w[24], h[24];
        fprintf(out, "[rect] id=%d p=%d %s,%s,%s,%s\n", id, pid,
                num(YGNodeLayoutGetLeft(child), x),
                num(YGNodeLayoutGetTop(child), y),
                num(YGNodeLayoutGetWidth(child), w),
                num(YGNodeLayoutGetHeight(child), h));
      }
      dfs(child);
    }
  };
  dfs(g_root);
  fprintf(out, "[rect] end\n");
}

void padOf(int id, float &l, float &t, float &r, float &b) {
  auto it = g_nodes.find(id);
  if (it == g_nodes.end()) {
    l = t = r = b = 0;
    return;
  }
  l = it->second.padL;
  t = it->second.padT;
  r = it->second.padR;
  b = it->second.padB;
}

bool rectOf(int id, float &x, float &y, float &w, float &h) {
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return false;
  x = YGNodeLayoutGetLeft(it->second.node);
  y = YGNodeLayoutGetTop(it->second.node);
  w = YGNodeLayoutGetWidth(it->second.node);
  h = YGNodeLayoutGetHeight(it->second.node);
  return true;
}

std::string nodeType(int id) {
  auto it = g_nodes.find(id);
  return it == g_nodes.end() ? std::string() : it->second.type;
}

float nodeStyleMargin(int id, YGEdge edge) {
  auto it = g_nodes.find(id);
  if (it == g_nodes.end() || !it->second.node)
    return 0.f;
  YGValue v = YGNodeStyleGetMargin(it->second.node, edge);
  return v.unit == YGUnitPoint ? v.value : 0.f;
}

} // namespace elur::yoga
