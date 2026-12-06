// elurYoga.cpp — árbol de layout único en C++ para Android sobre la C-ABI
// agnóstica `native/layout/elur_layout.h` (respaldada por Taffy: Flexbox L1 +
// CSS Grid + Block + RTL + display:contents, ADR-0239). Sin dependencia de Yoga.

#include "elurLayout.h"
#include <android/log.h>
#include <array>
#include <cmath>
#include <cstring>
#include <deque>
#include <layout/elur_layout.h>
#include <limits>
#include <unordered_map>
#include <vector>

#define LOG_TAG "elur-layout"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)

namespace elur {

namespace {

struct Entry {
  ElurLayoutNode node = 0;
  std::string type;
  int parentId = 0;
  bool emitted = false;
  float lastL = 0, lastT = 0, lastW = -1, lastH = -1;
  // ADR-0122: nodo con delegado de layout — sus dims auto las fija el
  // delegado y los rects de sus hijos llegan vía g_customRects.
  bool custom = false;
  bool hasExplicitWidth = false;
  bool hasExplicitHeight = false;
  float lastCustomW = -1.f;
  float lastCustomH = -1.f;
};

ElurLayoutTree *g_tree = nullptr;
std::unordered_map<int, Entry> g_nodes;
std::unordered_map<ElurLayoutNode, int> g_nodeToId;
ElurLayoutNode g_root = 0;
JavaVM *g_jvm = nullptr;
jobject g_renderer = nullptr;
jmethodID g_measureMid = nullptr;
jmethodID g_baselineMid = nullptr;
jmethodID g_deferMid = nullptr;
jmethodID g_drainMid = nullptr;
jmethodID g_customMeasureMid = nullptr;
jmethodID g_customLayoutMid = nullptr;
float g_vpW = 0, g_vpH = 0, g_density = 1;
bool g_rtl = false;
bool g_dirty = false;
bool g_hasViewport = false;
std::unordered_map<int, int> g_absorbedByButton;
std::unordered_map<int, std::array<float, 4>> g_customRects;

// ── ADR-0121: árboles de fila (ElurListView) ────────────────────────
struct RowCtx {
  int treeId;
  int key;
};

struct RowTree {
  ElurLayoutTree *tree = nullptr;
  ElurLayoutNode root = 0;
  std::unordered_map<int, ElurLayoutNode> nodes;
  std::deque<RowCtx> ctxs;
};
std::unordered_map<int, RowTree> g_rowTrees;
int g_nextRowTreeId = 1;
jobject g_rowYoga = nullptr;
jmethodID g_rowMeasureMid = nullptr;

bool isRowContainer(const std::string &type) {
  return type == "row" || type == "column" || type == "list";
}

bool isLeafType(const std::string &type) {
  return type == "text" || type == "image" || type == "text-input" ||
         type == "switch" || type == "slider";
}

int idOf(ElurLayoutNode node) {
  auto it = g_nodeToId.find(node);
  return it == g_nodeToId.end() ? 0 : it->second;
}

void setStyleStr(ElurLayoutTree *tree, ElurLayoutNode n, const char *key,
                 const char *val) {
  elur_layout_set_style(tree, n, key, std::strlen(key), 0.0, val,
                        std::strlen(val), false);
}

void setStyleNum(ElurLayoutTree *tree, ElurLayoutNode n, const char *key,
                 double val) {
  elur_layout_set_style(tree, n, key, std::strlen(key), val, "", 0, true);
}

JNIEnv *getEnv(bool &attached) {
  attached = false;
  JNIEnv *env = nullptr;
  if (g_jvm->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6) !=
      JNI_OK) {
    g_jvm->AttachCurrentThread(&env, nullptr);
    attached = true;
  }
  return env;
}

void measureRowLeaf(void *ctxPtr, float w, uint8_t wMode, float h,
                    uint8_t hMode, float *outW, float *outH) {
  *outW = 0.f;
  *outH = 0.f;
  if (!ctxPtr || !g_rowYoga || !g_rowMeasureMid || !g_jvm)
    return;
  const RowCtx *rc = static_cast<const RowCtx *>(ctxPtr);
  bool attached = false;
  JNIEnv *env = getEnv(attached);
  jlong packed = env->CallLongMethod(g_rowYoga, g_rowMeasureMid, rc->treeId,
                                     rc->key, w * g_density,
                                     static_cast<jint>(wMode), h * g_density,
                                     static_cast<jint>(hMode));
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
    if (attached)
      g_jvm->DetachCurrentThread();
    return;
  }
  if (attached)
    g_jvm->DetachCurrentThread();
  *outW = static_cast<float>(static_cast<int32_t>(packed >> 32)) / g_density;
  *outH = static_cast<float>(static_cast<int32_t>(packed & 0xffffffffLL)) /
          g_density;
}

void measureLeaf(void *ctx, float w, uint8_t wMode, float h, uint8_t hMode,
                 float *outW, float *outH) {
  *outW = 0.f;
  *outH = 0.f;
  int id = static_cast<int>(reinterpret_cast<intptr_t>(ctx));
  if (id == 0 || !g_renderer || !g_measureMid || !g_jvm)
    return;
  bool attached = false;
  JNIEnv *env = getEnv(attached);
  jlong packed = env->CallLongMethod(g_renderer, g_measureMid, id,
                                     w * g_density, static_cast<jint>(wMode),
                                     h * g_density, static_cast<jint>(hMode));
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
    if (attached)
      g_jvm->DetachCurrentThread();
    return;
  }
  if (attached)
    g_jvm->DetachCurrentThread();
  *outW = static_cast<float>(static_cast<int32_t>(packed >> 32)) / g_density;
  *outH = static_cast<float>(static_cast<int32_t>(packed & 0xffffffffLL)) /
          g_density;
}

float baselineLeaf(void *ctx, float w, float h) {
  int id = static_cast<int>(reinterpret_cast<intptr_t>(ctx));
  if (id == 0 || !g_renderer || !g_baselineMid || !g_jvm)
    return h;
  bool attached = false;
  JNIEnv *env = getEnv(attached);
  jfloat b = env->CallFloatMethod(g_renderer, g_baselineMid, id, w * g_density,
                                  h * g_density);
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
    if (attached)
      g_jvm->DetachCurrentThread();
    return h;
  }
  if (attached)
    g_jvm->DetachCurrentThread();
  return b <= 0 ? h : b / g_density;
}

bool sameLayout(float a, float b) {
  return a == b || (a != a && b != b);
}

void emitLayout(ElurLayoutNode node, int id, DLBuf &out, int &count) {
  float l = 0, t = 0, w = 0, h = 0;
  elur_layout_get_rect(g_tree, node, &l, &t, &w, &h);
  auto cr = g_customRects.find(id);
  if (cr != g_customRects.end()) {
    l = cr->second[0];
    t = cr->second[1];
    w = cr->second[2];
    h = cr->second[3];
  }
  const bool needH = h <= 0 && cr == g_customRects.end();
  const bool needW = w <= 0 && cr == g_customRects.end();
  uint32_t nChildren = elur_layout_child_count(g_tree, node);
  if (needH || needW) {
    for (uint32_t i = 0; i < nChildren; i++) {
      ElurLayoutNode c = elur_layout_child_at(g_tree, node, i);
      float cl = 0, ct = 0, cw = 0, ch = 0;
      elur_layout_get_rect(g_tree, c, &cl, &ct, &cw, &ch);
      if (needH) {
        const float cb = ct + ch;
        if (cb > h)
          h = cb;
      }
      if (needW) {
        const float crEdge = cl + cw;
        if (crEdge > w)
          w = crEdge;
      }
    }
  }
  auto it = g_nodes.find(id);
  Entry *e = it != g_nodes.end() ? &it->second : nullptr;
  if (!e || !e->emitted || !sameLayout(e->lastL, l) ||
      !sameLayout(e->lastT, t) || !sameLayout(e->lastW, w) ||
      !sameLayout(e->lastH, h)) {
    out.u8(static_cast<uint8_t>(DLOp::Layout));
    out.i32(id);
    out.f32(l);
    out.f32(t);
    out.f32(w);
    out.f32(h);
    count++;
    if (e) {
      e->emitted = true;
      e->lastL = l;
      e->lastT = t;
      e->lastW = w;
      e->lastH = h;
    }
  }
  for (uint32_t i = 0; i < nChildren; i++) {
    ElurLayoutNode child = elur_layout_child_at(g_tree, node, i);
    int cid = idOf(child);
    emitLayout(child, cid, out, count);
  }
}

void collectCustom(ElurLayoutNode node, std::vector<int> &out) {
  int id = idOf(node);
  auto it = g_nodes.find(id);
  if (it != g_nodes.end() && it->second.custom)
    out.push_back(id);
  uint32_t n = elur_layout_child_count(g_tree, node);
  for (uint32_t i = 0; i < n; i++) {
    collectCustom(elur_layout_child_at(g_tree, node, i), out);
  }
}

void ensureTreeAndRoot() {
  if (!g_tree)
    g_tree = elur_layout_tree_new(g_density);
  if (g_root == 0)
    g_root = elur_layout_node_new(g_tree);
}

} // namespace

void yogaInit(JavaVM *jvm, jobject renderer) {
  g_jvm = jvm;
  yogaReset();
  bool attached = false;
  JNIEnv *env = getEnv(attached);
  if (g_renderer)
    env->DeleteGlobalRef(g_renderer);
  g_renderer = env->NewGlobalRef(renderer);
  jclass cls = env->GetObjectClass(g_renderer);
  g_measureMid = env->GetMethodID(cls, "measureNode", "(IFIFI)J");
  g_baselineMid = env->GetMethodID(cls, "baselineNode", "(IFF)F");
  auto optMid = [&](const char *n, const char *sig) {
    jmethodID m = env->GetMethodID(cls, n, sig);
    if (env->ExceptionCheck())
      env->ExceptionClear();
    return m;
  };
  g_deferMid = optMid("setMeasureDefer", "(Z)V");
  g_drainMid = optMid("drainMeasureBatch", "()[I");
  g_customMeasureMid = optMid("customMeasure", "(IFF)J");
  g_customLayoutMid = optMid("customLayout", "(IFF)[I");
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();

  ensureTreeAndRoot();
}

void yogaReset() {
  if (g_tree) {
    elur_layout_tree_free(g_tree);
    g_tree = nullptr;
  }
  g_nodes.clear();
  g_nodeToId.clear();
  g_absorbedByButton.clear();
  g_customRects.clear();
  g_root = 0;
  g_dirty = false;
  for (auto &[tid, t] : g_rowTrees) {
    if (t.tree)
      elur_layout_tree_free(t.tree);
  }
  g_rowTrees.clear();
  if (g_renderer && g_jvm) {
    bool attached = false;
    JNIEnv *env = getEnv(attached);
    env->DeleteGlobalRef(g_renderer);
    g_renderer = nullptr;
    if (attached)
      g_jvm->DetachCurrentThread();
  }
}

int yogaNodeCount() { return static_cast<int>(g_nodes.size()); }

void yogaCreateNode(int id, const std::string &type) {
  ensureTreeAndRoot();
  ElurLayoutNode node = elur_layout_node_new(g_tree);
  if (type == "column")
    setStyleStr(g_tree, node, "flexDirection", "column");
  else if (type == "row")
    setStyleStr(g_tree, node, "flexDirection", "row");
  else if (type == "scroll-view")
    setStyleStr(g_tree, node, "overflow", "scroll");
  void *ctx = reinterpret_cast<void *>(static_cast<intptr_t>(id));
  if (isLeafType(type)) {
    elur_layout_set_measure(g_tree, node, measureLeaf, ctx);
    elur_layout_set_baseline(g_tree, node, baselineLeaf, ctx);
  }
  Entry e;
  e.node = node;
  e.type = type;
  g_nodes[id] = std::move(e);
  g_nodeToId[node] = id;
  g_dirty = true;
}

void yogaInsertChild(int parentId, int childId, int index) {
  auto c = g_nodes.find(childId);
  if (c == g_nodes.end())
    return;
  ensureTreeAndRoot();
  ElurLayoutNode parent = 0;
  if (parentId == 0) {
    parent = g_root;
  } else {
    auto p = g_nodes.find(parentId);
    if (p == g_nodes.end())
      return;
    if (p->second.type == "button" && c->second.type == "text" &&
        elur_layout_child_count(g_tree, p->second.node) == 0) {
      void *ctx = reinterpret_cast<void *>(static_cast<intptr_t>(parentId));
      elur_layout_set_measure(g_tree, p->second.node, measureLeaf, ctx);
      elur_layout_set_baseline(g_tree, p->second.node, baselineLeaf, ctx);
      g_absorbedByButton[childId] = parentId;
      elur_layout_clear_padding(g_tree, p->second.node);
      return;
    }
    parent = p->second.node;
  }
  uint32_t count = elur_layout_child_count(g_tree, parent);
  uint32_t idx = static_cast<uint32_t>(index) > count
                     ? count
                     : static_cast<uint32_t>(index);
  elur_layout_insert_child(g_tree, parent, c->second.node, idx);
  c->second.parentId = parentId;
  g_dirty = true;
}

void yogaRemoveChild(int parentId, int childId) {
  auto c = g_nodes.find(childId);
  if (c == g_nodes.end() || !g_tree)
    return;
  auto absorbed = g_absorbedByButton.find(childId);
  if (absorbed != g_absorbedByButton.end() && absorbed->second == parentId) {
    g_absorbedByButton.erase(absorbed);
    auto p = g_nodes.find(parentId);
    if (p != g_nodes.end() && elur_layout_has_measure(g_tree, p->second.node))
      elur_layout_mark_dirty(g_tree, p->second.node);
    g_dirty = true;
    return;
  }
  ElurLayoutNode parent = 0;
  if (parentId == 0) {
    if (g_root == 0)
      return;
    parent = g_root;
  } else {
    auto p = g_nodes.find(parentId);
    if (p == g_nodes.end())
      return;
    parent = p->second.node;
  }
  elur_layout_remove_child(g_tree, parent, c->second.node);
  if (c->second.parentId == parentId)
    c->second.parentId = 0;
  g_dirty = true;
}

void yogaMoveChild(int parentId, int childId, int index) {
  yogaRemoveChild(parentId, childId);
  yogaInsertChild(parentId, childId, index);
}

void yogaMarkLeafDirty(int id) {
  if (!g_tree)
    return;
  auto redir = g_absorbedByButton.find(id);
  if (redir != g_absorbedByButton.end())
    id = redir->second;
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  if (it->second.custom) {
    g_dirty = true;
    return;
  }
  if (elur_layout_has_measure(g_tree, it->second.node)) {
    elur_layout_mark_dirty(g_tree, it->second.node);
    g_dirty = true;
  }
}

void yogaDeleteNode(int id) {
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  ElurLayoutNode node = it->second.node;
  if (g_tree)
    elur_layout_node_free(g_tree, node);
  g_nodeToId.erase(node);
  g_nodes.erase(it);
  g_absorbedByButton.erase(id);
  g_customRects.erase(id);
  for (auto ab = g_absorbedByButton.begin(); ab != g_absorbedByButton.end();) {
    ab = (ab->second == id) ? g_absorbedByButton.erase(ab) : std::next(ab);
  }
  g_dirty = true;
}

void yogaSetCustomLayout(int id, bool on) {
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  if (it->second.custom == on)
    return;
  it->second.custom = on;
  g_dirty = true;
}

bool yogaMeasureChild(int id, float wPx, float hPx, float out[2]) {
  if (!g_tree)
    return false;
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return false;
  ElurLayoutNode n = it->second.node;
  const float hLogical =
      hPx >= 0 ? hPx / g_density : std::numeric_limits<float>::quiet_NaN();
  elur_layout_compute(g_tree, n, wPx / g_density, hLogical, g_rtl);
  float x = 0, y = 0, w = 0, h = 0;
  elur_layout_get_rect(g_tree, n, &x, &y, &w, &h);
  out[0] = w * g_density;
  out[1] = h * g_density;
  return true;
}

void yogaSetStyle(int id, const std::string &key, double num,
                  const std::string &str, bool isNum) {
  if (!g_tree)
    return;
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  if (key == "layout") {
    yogaSetCustomLayout(id, !str.empty());
    return;
  }
  if (key.rfind("padding", 0) == 0 &&
      elur_layout_has_measure(g_tree, it->second.node)) {
    return;
  }
  if (key == "width") {
    it->second.hasExplicitWidth = isNum || (!str.empty() && str != "auto");
  } else if (key == "height") {
    it->second.hasExplicitHeight = isNum || (!str.empty() && str != "auto");
  }
  if (elur_layout_set_style(g_tree, it->second.node, key.data(), key.size(),
                            num, str.data(), str.size(), isNum)) {
    g_dirty = true;
  }
}

// ── ADR-0121: árboles de fila ───────────────────────────────────────
int yogaRowTreeCreate(JNIEnv *env, jobject rowYoga) {
  if (!g_rowYoga) {
    g_rowYoga = env->NewGlobalRef(rowYoga);
    jclass cls = env->GetObjectClass(rowYoga);
    g_rowMeasureMid = env->GetMethodID(cls, "measureRowNode", "(IIFIFI)J");
    env->DeleteLocalRef(cls);
  }
  int id = g_nextRowTreeId++;
  RowTree t;
  t.tree = elur_layout_tree_new(g_density);
  t.root = elur_layout_node_new(t.tree);
  g_rowTrees.emplace(id, std::move(t));
  return id;
}

void yogaRowNode(int treeId, int key, int parentKey, const std::string &type) {
  auto t = g_rowTrees.find(treeId);
  if (t == g_rowTrees.end() || !t->second.tree)
    return;
  ElurLayoutTree *tree = t->second.tree;
  ElurLayoutNode n = elur_layout_node_new(tree);
  t->second.nodes[key] = n;
  if (type == "column")
    setStyleStr(tree, n, "flexDirection", "column");
  else if (type == "row")
    setStyleStr(tree, n, "flexDirection", "row");
  if (!isRowContainer(type)) {
    t->second.ctxs.push_back(RowCtx{treeId, key});
    elur_layout_set_measure(tree, n, measureRowLeaf, &t->second.ctxs.back());
  }
  ElurLayoutNode parent = parentKey == 0 ? t->second.root
                          : t->second.nodes.count(parentKey)
                              ? t->second.nodes[parentKey]
                              : t->second.root;
  elur_layout_insert_child(tree, parent, n,
                           elur_layout_child_count(tree, parent));
}

void yogaRowStyle(int treeId, int key, const std::string &name, bool isNum,
                  double num, const std::string &str) {
  auto t = g_rowTrees.find(treeId);
  if (t == g_rowTrees.end() || !t->second.tree)
    return;
  auto n = t->second.nodes.find(key);
  if (n == t->second.nodes.end())
    return;
  if (name == "layout")
    return;
  if (name.rfind("padding", 0) == 0 &&
      elur_layout_has_measure(t->second.tree, n->second))
    return;
  elur_layout_set_style(t->second.tree, n->second, name.data(), name.size(),
                        num, str.data(), str.size(), isNum);
}

void yogaRowStyleReset(int treeId, int key, const std::string &name) {
  auto t = g_rowTrees.find(treeId);
  if (t == g_rowTrees.end() || !t->second.tree)
    return;
  auto n = t->second.nodes.find(key);
  if (n == t->second.nodes.end())
    return;
  elur_layout_reset_style(t->second.tree, n->second, name.data(), name.size());
}

jintArray yogaRowLayout(JNIEnv *env, int treeId, float wPx, bool forceWidth) {
  auto t = g_rowTrees.find(treeId);
  if (t == g_rowTrees.end() || !t->second.tree)
    return nullptr;
  ElurLayoutTree *tree = t->second.tree;
  elur_layout_tree_set_scale(tree, g_density);
  const float nan = std::numeric_limits<float>::quiet_NaN();
  const float wLogical = wPx >= 0 ? wPx / g_density : nan;
  if (forceWidth && wPx >= 0) {
    setStyleNum(tree, t->second.root, "width", wLogical);
  } else {
    elur_layout_reset_style(tree, t->second.root, "width", 5);
  }
  // Al reciclar un ViewHolder cambia el texto de hojas medidas (TextView/Button):
  // marcar las hojas dirty obliga a Taffy a re-medir con el texto nuevo en vez de
  // reusar el ancho cacheado del ítem previo.
  for (auto &[key, node] : t->second.nodes) {
    if (elur_layout_has_measure(tree, node)) {
      elur_layout_mark_dirty(tree, node);
    }
  }
  elur_layout_compute(tree, t->second.root, wLogical, nan, g_rtl);
  jintArray out = env->NewIntArray(static_cast<jsize>(t->second.nodes.size() * 5));
  std::vector<jint> buf;
  buf.reserve(t->second.nodes.size() * 5);
  for (auto &[key, node] : t->second.nodes) {
    float x = 0, y = 0, w = 0, h = 0;
    elur_layout_get_rect(tree, node, &x, &y, &w, &h);
    buf.push_back(key);
    buf.push_back(static_cast<jint>(lroundf(x * g_density)));
    buf.push_back(static_cast<jint>(lroundf(y * g_density)));
    buf.push_back(static_cast<jint>(lroundf(w * g_density)));
    buf.push_back(static_cast<jint>(lroundf(h * g_density)));
  }
  env->SetIntArrayRegion(out, 0, static_cast<jsize>(buf.size()), buf.data());
  return out;
}

void yogaRowFree(int treeId) {
  auto t = g_rowTrees.find(treeId);
  if (t == g_rowTrees.end())
    return;
  if (t->second.tree)
    elur_layout_tree_free(t->second.tree);
  g_rowTrees.erase(t);
}

void yogaSetViewport(float w, float h, float density, bool rtl) {
  g_density = density > 0 ? density : 1;
  g_vpW = w / g_density;
  g_vpH = h / g_density;
  g_rtl = rtl;
  if (g_tree)
    elur_layout_tree_set_scale(g_tree, g_density);
  g_hasViewport = true;
  g_dirty = true;
  yogaFlushLayoutFrame(0);
}

int yogaLayoutIfDirty(DLBuf &out) {
  if (!g_dirty || !g_hasViewport || g_root == 0 || !g_tree)
    return 0;
  g_dirty = false;
  setStyleNum(g_tree, g_root, "width", g_vpW);
  setStyleNum(g_tree, g_root, "height", g_vpH);
  uint32_t rootChildren = elur_layout_child_count(g_tree, g_root);
  for (uint32_t i = 0; i < rootChildren; i++) {
    ElurLayoutNode child = elur_layout_child_at(g_tree, g_root, i);
    setStyleNum(g_tree, child, "width", g_vpW);
    setStyleNum(g_tree, child, "height", g_vpH);
  }
  bool attached = false;
  JNIEnv *env = g_renderer && g_jvm ? getEnv(attached) : nullptr;
  bool needFinal = false;
  if (env && g_deferMid && g_drainMid) {
    for (int round = 0; round < 3; round++) {
      env->CallVoidMethod(g_renderer, g_deferMid, JNI_TRUE);
      elur_layout_compute(g_tree, g_root, g_vpW, g_vpH, g_rtl);
      jobject idsObj = env->CallObjectMethod(g_renderer, g_drainMid);
      env->CallVoidMethod(g_renderer, g_deferMid, JNI_FALSE);
      if (env->ExceptionCheck()) {
        env->ExceptionClear();
        needFinal = true;
        if (idsObj)
          env->DeleteLocalRef(idsObj);
        break;
      }
      if (!idsObj) {
        needFinal = true;
        break;
      }
      jintArray ids = static_cast<jintArray>(idsObj);
      jsize n = env->GetArrayLength(ids);
      if (n == 0) {
        env->DeleteLocalRef(idsObj);
        break;
      }
      jint *elems = env->GetIntArrayElements(ids, nullptr);
      for (jsize i = 0; i < n; i++) {
        auto it = g_nodes.find(elems[i]);
        if (it != g_nodes.end() &&
            elur_layout_has_measure(g_tree, it->second.node)) {
          elur_layout_mark_dirty(g_tree, it->second.node);
        }
      }
      env->ReleaseIntArrayElements(ids, elems, JNI_ABORT);
      env->DeleteLocalRef(idsObj);
      if (round == 2)
        needFinal = true;
    }
    if (needFinal)
      elur_layout_compute(g_tree, g_root, g_vpW, g_vpH, g_rtl);
  } else {
    elur_layout_compute(g_tree, g_root, g_vpW, g_vpH, g_rtl);
  }
  if (attached)
    g_jvm->DetachCurrentThread();

  // ADR-0122: nodos `custom` — dos fases post-pasada.
  g_customRects.clear();
  {
    std::vector<int> customIds;
    collectCustom(g_root, customIds);
    if (!customIds.empty()) {
      bool envAttached = false;
      JNIEnv *cenv = g_renderer && g_jvm ? getEnv(envAttached) : nullptr;
      bool dimsChanged = false;
      for (int id : customIds) {
        auto it = g_nodes.find(id);
        if (it == g_nodes.end())
          continue;
        if (it->second.parentId != 0) {
          auto oe = g_nodes.find(it->second.parentId);
          if (oe != g_nodes.end() && oe->second.custom)
            continue;
        }
        if (!cenv || !g_customMeasureMid)
          break;
        float nx = 0, ny = 0, nw = 0, nh = 0;
        elur_layout_get_rect(g_tree, it->second.node, &nx, &ny, &nw, &nh);
        jlong packed = cenv->CallLongMethod(g_renderer, g_customMeasureMid, id,
                                            nw * g_density, nh * g_density);
        if (cenv->ExceptionCheck()) {
          cenv->ExceptionClear();
          break;
        }
        const float mw =
            static_cast<float>(static_cast<int32_t>(packed >> 32)) / g_density;
        const float mh =
            static_cast<float>(static_cast<int32_t>(packed & 0xffffffffLL)) /
            g_density;
        if (!it->second.hasExplicitWidth && mw > 0 &&
            mw != it->second.lastCustomW) {
          setStyleNum(g_tree, it->second.node, "width", mw);
          it->second.lastCustomW = mw;
          dimsChanged = true;
        }
        if (!it->second.hasExplicitHeight && mh > 0 &&
            mh != it->second.lastCustomH) {
          setStyleNum(g_tree, it->second.node, "height", mh);
          it->second.lastCustomH = mh;
          dimsChanged = true;
        }
      }
      if (dimsChanged)
        elur_layout_compute(g_tree, g_root, g_vpW, g_vpH, g_rtl);
      for (int id : customIds) {
        auto it = g_nodes.find(id);
        if (it == g_nodes.end())
          continue;
        float wLog = 0, hLog = 0;
        auto cr = g_customRects.find(id);
        if (cr != g_customRects.end()) {
          wLog = cr->second[2];
          hLog = cr->second[3];
        } else {
          float nx = 0, ny = 0;
          elur_layout_get_rect(g_tree, it->second.node, &nx, &ny, &wLog, &hLog);
        }
        if (!cenv || !g_customLayoutMid)
          break;
        jobject res = cenv->CallObjectMethod(g_renderer, g_customLayoutMid, id,
                                             wLog * g_density, hLog * g_density);
        if (cenv->ExceptionCheck()) {
          cenv->ExceptionClear();
          break;
        }
        if (!res)
          continue;
        jintArray flat = static_cast<jintArray>(res);
        jsize n = cenv->GetArrayLength(flat);
        jint *elems = cenv->GetIntArrayElements(flat, nullptr);
        for (jsize i = 0; i + 4 < n; i += 5) {
          g_customRects[elems[i]] = {
              elems[i + 1] / g_density, elems[i + 2] / g_density,
              elems[i + 3] / g_density, elems[i + 4] / g_density};
        }
        cenv->ReleaseIntArrayElements(flat, elems, JNI_ABORT);
        cenv->DeleteLocalRef(res);
      }
      if (envAttached)
        g_jvm->DetachCurrentThread();
    }
  }
  int count = 0;
  for (uint32_t i = 0; i < rootChildren; i++) {
    ElurLayoutNode child = elur_layout_child_at(g_tree, g_root, i);
    int cid = idOf(child);
    emitLayout(child, cid, out, count);
  }
  return count;
}

void yogaFlushLayoutFrame(int reqSeq) {
  if (!g_dirty)
    return;
  DLBuf w;
  int layoutOps = yogaLayoutIfDirty(w);
  if (layoutOps == 0)
    return;
  static int g_internalLayoutSeq = 0;
  const int seq = reqSeq > 0 ? reqSeq : (1000000 + ++g_internalLayoutSeq);
  DLBuf frame;
  frame.header(-seq, layoutOps);
  frame.bytes.insert(frame.bytes.end(), w.bytes.begin(), w.bytes.end());

  if (!g_renderer || !g_jvm)
    return;
  bool attached = false;
  JNIEnv *env = getEnv(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "applyDisplayListBinary", "([B)V");
  if (mid) {
    jbyteArray jarr = env->NewByteArray(static_cast<jsize>(frame.bytes.size()));
    env->SetByteArrayRegion(
        jarr, 0, static_cast<jsize>(frame.bytes.size()),
        reinterpret_cast<const jbyte *>(frame.bytes.data()));
    env->CallVoidMethod(g_renderer, mid, jarr);
    env->DeleteLocalRef(jarr);
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
}

} // namespace elur

extern "C" JNIEXPORT jint JNICALL
Java_com_elur_universal_ElurRowLayout_nativeTreeCreate(JNIEnv *env,
                                                     jobject thiz) {
  return elur::yogaRowTreeCreate(env, thiz);
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurRowLayout_nativeRowNode(JNIEnv *env, jobject thiz,
                                                  jint treeId, jint key,
                                                  jint parentKey,
                                                  jstring type) {
  const char *c = env->GetStringUTFChars(type, nullptr);
  elur::yogaRowNode(treeId, key, parentKey, c ? c : "");
  if (c)
    env->ReleaseStringUTFChars(type, c);
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurRowLayout_nativeRowStyle(JNIEnv *env, jobject thiz,
                                                   jint treeId, jint key,
                                                   jstring name, jboolean isNum,
                                                   jdouble num, jstring str) {
  const char *n = env->GetStringUTFChars(name, nullptr);
  const char *s = str ? env->GetStringUTFChars(str, nullptr) : nullptr;
  elur::yogaRowStyle(treeId, key, n ? n : "", isNum, num, s ? s : "");
  if (n)
    env->ReleaseStringUTFChars(name, n);
  if (s)
    env->ReleaseStringUTFChars(str, s);
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurRowLayout_nativeRowStyleReset(JNIEnv *env,
                                                        jobject thiz,
                                                        jint treeId, jint key,
                                                        jstring name) {
  const char *n = env->GetStringUTFChars(name, nullptr);
  elur::yogaRowStyleReset(treeId, key, n ? n : "");
  if (n)
    env->ReleaseStringUTFChars(name, n);
}

extern "C" JNIEXPORT jintArray JNICALL
Java_com_elur_universal_ElurRowLayout_nativeRowLayout(JNIEnv *env, jobject thiz,
                                                    jint treeId, jfloat wPx,
                                                    jboolean forceWidth) {
  return elur::yogaRowLayout(env, treeId, wPx, forceWidth == JNI_TRUE);
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurRowLayout_nativeRowFree(JNIEnv *env, jobject thiz,
                                                  jint treeId) {
  elur::yogaRowFree(treeId);
}

extern "C" JNIEXPORT jintArray JNICALL
Java_com_elur_universal_ElurCustomLayout_nativeMeasureChild(JNIEnv *env,
                                                            jobject thiz,
                                                            jint id, jfloat wPx,
                                                            jfloat hPx) {
  float out[2];
  if (!elur::yogaMeasureChild(id, wPx, hPx, out))
    return nullptr;
  jintArray r = env->NewIntArray(2);
  jint buf[2] = {static_cast<jint>(lroundf(out[0])),
                 static_cast<jint>(lroundf(out[1]))};
  env->SetIntArrayRegion(r, 0, 2, buf);
  return r;
}
