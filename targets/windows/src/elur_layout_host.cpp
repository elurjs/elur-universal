// elur_yoga.cpp — árbol de layout del host Linux sobre la C-ABI agnóstica
// `native/layout/elur_layout.h` (respaldada por Taffy: Flexbox L1 + CSS Grid +
// Block + RTL + display:contents, ADR-0239). Sin dependencia de Yoga.

#include "elur_layout_host.h"
#include <cstdio>
#include <cstring>
#include <functional>
#include <unordered_map>
#include <vector>

namespace elur::yoga {
namespace {

struct Entry {
  ElurLayoutNode node = 0;
  std::string type;
  bool emitted = false;
  float lastX = 0, lastY = 0, lastW = -1, lastH = -1;
  // Padding resuelto por edge físico — solo lo consume el host en hojas con
  // measure hook (el host lo suma al widget); en contenedores vive en Taffy.
  float padL = 0, padT = 0, padR = 0, padB = 0;
};

ElurLayoutTree *g_tree = nullptr;
std::unordered_map<int, Entry> g_nodes;
std::unordered_map<ElurLayoutNode, int> g_nodeToId;
ElurLayoutNode g_root = 0;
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

void measureLeaf(void *ctx, float w, uint8_t wMode, float h, uint8_t hMode,
                 float *outW, float *outH) {
  int id = static_cast<int>(reinterpret_cast<intptr_t>(ctx));
  if (id == 0 || !g_measure) {
    *outW = 0.f;
    *outH = 0.f;
    return;
  }
  float ow = 0.f, oh = 0.f;
  g_measure(id, w, static_cast<int>(wMode), h, static_cast<int>(hMode), ow, oh);
  *outW = ow;
  *outH = oh;
}

float baselineLeaf(void *ctx, float w, float h) {
  int id = static_cast<int>(reinterpret_cast<intptr_t>(ctx));
  if (id == 0 || !g_baseline)
    return h;
  return g_baseline(id, w, h);
}

int idOf(ElurLayoutNode node) {
  auto it = g_nodeToId.find(node);
  return it == g_nodeToId.end() ? 0 : it->second;
}

void setStyleStr(ElurLayoutNode n, const char *key, const char *val) {
  elur_layout_set_style(g_tree, n, key, std::strlen(key), 0.0, val,
                        std::strlen(val), false);
}

void setStyleNum(ElurLayoutNode n, const char *key, double val) {
  elur_layout_set_style(g_tree, n, key, std::strlen(key), val, "", 0, true);
}

void emitDfs(ElurLayoutNode parent, int skipId, const RectSink &sink,
             int &count) {
  (void)skipId;
  uint32_t n = elur_layout_child_count(g_tree, parent);
  for (uint32_t i = 0; i < n; i++) {
    ElurLayoutNode child = elur_layout_child_at(g_tree, parent, i);
    int id = idOf(child);
    if (id != 0) {
      auto it = g_nodes.find(id);
      if (it != g_nodes.end()) {
        Entry &e = it->second;
        float x = 0, y = 0, w = 0, h = 0;
        elur_layout_get_rect(g_tree, child, &x, &y, &w, &h);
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

void applyLeafPadding(Entry &e, const std::string &suffix, float pv) {
  if (suffix.empty() || suffix == "All" || suffix == "all") {
    e.padL = e.padR = e.padT = e.padB = pv;
  } else if (suffix == "Horizontal" || suffix == "horizontal" ||
             suffix == "Inline" || suffix == "inline") {
    e.padL = e.padR = pv;
  } else if (suffix == "Vertical" || suffix == "vertical" ||
             suffix == "Block" || suffix == "block") {
    e.padT = e.padB = pv;
  } else if (suffix == "Left" || suffix == "left") {
    e.padL = pv;
  } else if (suffix == "Right" || suffix == "right") {
    e.padR = pv;
  } else if (suffix == "Top" || suffix == "top" || suffix == "BlockStart" ||
             suffix == "blockStart") {
    e.padT = pv;
  } else if (suffix == "Bottom" || suffix == "bottom" ||
             suffix == "BlockEnd" || suffix == "blockEnd") {
    e.padB = pv;
  } else if (suffix == "Start" || suffix == "start" ||
             suffix == "InlineStart" || suffix == "inlineStart") {
    if (g_rtl)
      e.padR = pv;
    else
      e.padL = pv;
  } else if (suffix == "End" || suffix == "end" || suffix == "InlineEnd" ||
             suffix == "inlineEnd") {
    if (g_rtl)
      e.padL = pv;
    else
      e.padR = pv;
  }
}

} // namespace

void init() {
  if (!g_tree)
    g_tree = elur_layout_tree_new(1.0f);
}

void shutdown() {
  if (g_tree) {
    elur_layout_tree_free(g_tree);
    g_tree = nullptr;
  }
  g_nodes.clear();
  g_nodeToId.clear();
  g_absorbedByButton.clear();
  g_root = 0;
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
  if (!g_tree)
    return;
  for (auto &kv : g_nodes)
    if (elur_layout_has_measure(g_tree, kv.second.node))
      elur_layout_mark_dirty(g_tree, kv.second.node);
  g_dirty = true;
}
void setMeasureHook(MeasureHook hook) { g_measure = std::move(hook); }
void setBaselineHook(BaselineHook hook) { g_baseline = std::move(hook); }

void nodeCreate(int id, const std::string &type) {
  if (!g_tree)
    init();
  Entry e;
  e.type = type;
  e.node = elur_layout_node_new(g_tree);
  if (type == "column")
    setStyleStr(e.node, "flexDirection", "column");
  else if (type == "row")
    setStyleStr(e.node, "flexDirection", "row");
  else if (type == "scroll-view")
    setStyleStr(e.node, "overflow", "scroll");
  void *ctx = reinterpret_cast<void *>(static_cast<intptr_t>(id));
  if (isLeafType(type)) {
    elur_layout_set_measure(g_tree, e.node, measureLeaf, ctx);
    elur_layout_set_baseline(g_tree, e.node, baselineLeaf, ctx);
  }
  g_nodes[id] = e;
  g_nodeToId[e.node] = id;
  if (g_root == 0)
    g_root = e.node;
  g_dirty = true;
}

void nodeDelete(int id) {
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  ElurLayoutNode node = it->second.node;
  if (g_tree)
    elur_layout_node_free(g_tree, node);
  if (g_root == node)
    g_root = 0;
  g_nodeToId.erase(node);
  for (auto &kv : g_absorbedByButton)
    if (kv.second == id)
      kv.second = 0;
  g_absorbedByButton.erase(id);
  g_nodes.erase(it);
  g_dirty = true;
}

void markLeafDirty(int id) {
  auto ab = g_absorbedByButton.find(id);
  if (ab != g_absorbedByButton.end() && ab->second != 0)
    id = ab->second;
  auto it = g_nodes.find(id);
  if (it == g_nodes.end() || !g_tree)
    return;
  if (elur_layout_has_measure(g_tree, it->second.node)) {
    elur_layout_mark_dirty(g_tree, it->second.node);
    g_dirty = true;
  }
}

void nodeInsert(int parentId, int childId, int index) {
  if (!g_tree)
    return;
  auto p = g_nodes.find(parentId);
  auto c = g_nodes.find(childId);
  if (p == g_nodes.end() || c == g_nodes.end())
    return;
  ElurLayoutNode parent = p->second.node;
  if (p->second.type == "button" && c->second.type == "text" &&
      elur_layout_child_count(g_tree, parent) == 0) {
    void *ctx = reinterpret_cast<void *>(static_cast<intptr_t>(parentId));
    elur_layout_set_measure(g_tree, parent, measureLeaf, ctx);
    g_absorbedByButton[childId] = parentId;
    elur_layout_clear_padding(g_tree, parent);
    g_dirty = true;
    return;
  }
  uint32_t count = elur_layout_child_count(g_tree, parent);
  uint32_t idx = static_cast<uint32_t>(index) > count
                     ? count
                     : static_cast<uint32_t>(index);
  elur_layout_insert_child(g_tree, parent, c->second.node, idx);
  g_dirty = true;
}

void nodeRemove(int parentId, int childId) {
  if (!g_tree)
    return;
  auto p = g_nodes.find(parentId);
  auto c = g_nodes.find(childId);
  if (p == g_nodes.end() || c == g_nodes.end())
    return;
  ElurLayoutNode parent = p->second.node;
  if (g_absorbedByButton.erase(childId) > 0) {
    if (elur_layout_has_measure(g_tree, parent))
      elur_layout_mark_dirty(g_tree, parent);
    g_dirty = true;
    return;
  }
  elur_layout_remove_child(g_tree, parent, c->second.node);
  g_dirty = true;
}

void nodeMove(int parentId, int childId, int index) {
  if (!g_tree)
    return;
  auto p = g_nodes.find(parentId);
  auto c = g_nodes.find(childId);
  if (p == g_nodes.end() || c == g_nodes.end())
    return;
  elur_layout_move_child(g_tree, p->second.node, c->second.node,
                         static_cast<uint32_t>(index < 0 ? 0 : index));
  g_dirty = true;
}

void nodeSetStyle(int id, const std::string &key, bool isNum, double num,
                  const std::string &str) {
  if (!g_tree)
    return;
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  if (key.rfind("padding", 0) == 0 &&
      elur_layout_has_measure(g_tree, it->second.node)) {
    applyLeafPadding(it->second, key.substr(7), static_cast<float>(num));
    g_dirty = true;
    elur_layout_mark_dirty(g_tree, it->second.node);
    return;
  }
  if (elur_layout_set_style(g_tree, it->second.node, key.data(), key.size(),
                            num, str.data(), str.size(), isNum)) {
    g_dirty = true;
  }
}

void nodeSetText(int id) { markLeafDirty(id); }

void nodeSetDir(int id, bool rtl) {
  if (!g_tree)
    return;
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  elur_layout_set_dir(g_tree, it->second.node,
                      rtl ? ELUR_DIR_RTL : ELUR_DIR_LTR);
  g_dirty = true;
}

void absorbIntoButton(int textId, int buttonId) {
  g_absorbedByButton[textId] = buttonId;
}

int layoutIfDirty(const RectSink &sink) {
  if (!g_dirty || !g_hasViewport || g_root == 0 || !g_tree)
    return 0;
  g_dirty = false;
  setStyleNum(g_root, "width", g_vpW);
  setStyleNum(g_root, "height", g_vpH);
  elur_layout_compute(g_tree, g_root, g_vpW, g_vpH, g_rtl);
  int count = 0;
  int rid = idOf(g_root);
  if (rid != 0) {
    auto it = g_nodes.find(rid);
    if (it != g_nodes.end()) {
      Entry &e = it->second;
      float x = 0, y = 0, w = 0, h = 0;
      elur_layout_get_rect(g_tree, g_root, &x, &y, &w, &h);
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
  if (g_root == 0 || !g_tree)
    return;
  auto num = [](float v, char *b) {
    snprintf(b, 24, "%.4g", v);
    for (char *p = b; *p; p++)
      if (*p == ',')
        *p = '.';
    return b;
  };
  fprintf(out, "[rect] begin\n");
  int rid = idOf(g_root);
  if (rid) {
    float rx = 0, ry = 0, rw = 0, rh = 0;
    elur_layout_get_rect(g_tree, g_root, &rx, &ry, &rw, &rh);
    char x[24], y[24], w[24], h[24];
    fprintf(out, "[rect] id=%d p=-1 %s,%s,%s,%s\n", rid, num(rx, x), num(ry, y),
            num(rw, w), num(rh, h));
  }
  std::function<void(ElurLayoutNode)> dfs = [&](ElurLayoutNode parent) {
    int pid = idOf(parent);
    uint32_t n = elur_layout_child_count(g_tree, parent);
    for (uint32_t i = 0; i < n; i++) {
      ElurLayoutNode child = elur_layout_child_at(g_tree, parent, i);
      if (elur_layout_is_display_none(g_tree, child))
        continue;
      int id = idOf(child);
      if (id) {
        float rx = 0, ry = 0, rw = 0, rh = 0;
        elur_layout_get_rect(g_tree, child, &rx, &ry, &rw, &rh);
        char x[24], y[24], w[24], h[24];
        fprintf(out, "[rect] id=%d p=%d %s,%s,%s,%s\n", id, pid, num(rx, x),
                num(ry, y), num(rw, w), num(rh, h));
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
  if (!g_tree)
    return false;
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return false;
  return elur_layout_get_rect(g_tree, it->second.node, &x, &y, &w, &h);
}

std::string nodeType(int id) {
  auto it = g_nodes.find(id);
  return it == g_nodes.end() ? std::string() : it->second.type;
}

float nodeStyleMargin(int id, uint8_t edge) {
  if (!g_tree)
    return 0.f;
  auto it = g_nodes.find(id);
  if (it == g_nodes.end() || it->second.node == 0)
    return 0.f;
  return elur_layout_get_margin(g_tree, it->second.node, edge);
}

} // namespace elur::yoga
