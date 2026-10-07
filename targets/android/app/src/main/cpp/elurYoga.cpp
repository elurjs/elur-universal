// elurYoga.cpp — árbol Yoga único en C++ (P1-TREE)
// Reemplaza el árbol Yoga Java de ElurRenderer: un YGNodeRef por id,
// medición de hojas via JNI a Kotlin (view.measure), layout fuera del
// UI thread. Emite ops `layout` (ABI 17) — Kotlin las aplica como
// LayoutParams absolutos; el path Skia los consumirá directo nativo.

#include "elurYoga.h"
#include "yoga/Yoga.h"
#include <android/log.h>
#include <array>
#include <cmath>
#include <unordered_map>
#include <vector>

#define LOG_TAG "elur-yoga"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)

namespace elur {

namespace {

struct Entry {
  YGNodeRef node;
  std::string type;
  // Último layout emitido por wire — el DFS re-corre el árbol entero
  // cada frame dirty; sin este cache cada flush enviaría ~N ops layout
  // (medido: ~30ms/flush con ~2700 nodos, stress 2026-09-11). Emitir
  // solo el delta → O(cambio) en vez de O(árbol).
  bool emitted = false;
  float lastL = 0, lastT = 0, lastW = -1, lastH = -1;
  // ADR-0122: nodo con delegado de layout — sus dims auto las fija el
  // delegado y los rects de sus hijos llegan vía g_customRects.
  bool custom = false;
};

std::unordered_map<int, Entry> g_nodes;
YGNodeRef g_root = nullptr;
YGConfigRef g_config = nullptr;
JavaVM *g_jvm = nullptr;
jobject g_renderer = nullptr;
jmethodID g_measureMid = nullptr;
jmethodID g_baselineMid = nullptr;
jmethodID g_deferMid = nullptr;
jmethodID g_drainMid = nullptr;
jmethodID g_customMeasureMid = nullptr;
jmethodID g_customLayoutMid = nullptr;
float g_vpW = 0, g_vpH = 0, g_density = 1;
// Dirección ambiente del layout (force_rtl / locale RTL). Los nodos con
// direction:Inherit la heredan desde el root — ADR-0118, mismo rol que
// dir=rtl en <html> en web.
YGDirection g_direction = YGDirectionLTR;
bool g_dirty = false;
bool g_hasViewport = false;
// Hijos text absorbidos por un button (caso label): su nodo queda
// huérfano del árbol — el button es la hoja real que mide. Redirige
// update-text del hijo → dirty del button.
std::unordered_map<int, int> g_absorbedByButton;

// ADR-0122: rects delegados [l,t,w,h] en unidades lógicas — hijos
// directos de nodos `custom` (su posición la decide el delegado, no
// Yoga). Se reconstruye en cada pasada de layout antes de emitir.
std::unordered_map<int, std::array<float, 4>> g_customRects;

// ── ADR-0121: árboles Yoga de fila (ElurListView) ───────────────────
// Un árbol por view-holder: la plantilla se registra al inflar y los
// binds de estilo parchean el mismo nodo. El contexto del nodo marca
// fila con el bit 62 para que measureLeaf enrute a measureRowNode en
// vez de al renderer principal.
constexpr int64_t ROW_CTX_MARK = 1LL << 62;

struct RowTree {
  YGNodeRef root;
  std::unordered_map<int, YGNodeRef> nodes;
};
std::unordered_map<int, RowTree> g_rowTrees;
int g_nextRowTreeId = 1;
jobject g_rowYoga = nullptr; // singleton ElurRowYoga (global ref)
jmethodID g_rowMeasureMid = nullptr;

int64_t rowCtx(int treeId, int key) {
  return ROW_CTX_MARK | ((int64_t)(treeId & 0x3fffffff) << 32) | (uint32_t)key;
}

bool isRowContainer(const std::string &type) {
  return type == "row" || type == "column" || type == "list";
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

// Medida de hojas de fila (contexto marcado ROW_CTX_MARK): delega en
// ElurRowYoga.measureRowNode(treeId, key, w, wMode, h, hMode) — la View
// reciclada real se mide en el mismo thread que CalculateLayout (UI).
bool rowMeasure(int64_t ctx, float w, YGMeasureMode wMode, float h,
                YGMeasureMode hMode, YGSize &out) {
  if (!g_rowYoga || !g_rowMeasureMid)
    return false;
  int treeId = static_cast<int>((ctx >> 32) & 0x3fffffff);
  int key = static_cast<int>(static_cast<uint32_t>(ctx & 0xffffffff));
  bool attached;
  JNIEnv *env = getEnv(attached);
  jlong packed = env->CallLongMethod(g_rowYoga, g_rowMeasureMid, treeId, key,
                                     w * g_density, static_cast<jint>(wMode),
                                     h * g_density, static_cast<jint>(hMode));
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
    if (attached)
      g_jvm->DetachCurrentThread();
    return false;
  }
  if (attached)
    g_jvm->DetachCurrentThread();
  out.width =
      static_cast<float>(static_cast<int32_t>(packed >> 32)) / g_density;
  out.height = static_cast<float>(static_cast<int32_t>(packed & 0xffffffffLL)) /
               g_density;
  return true;
}

// MeasureFunc de hojas → Kotlin measureNode(id, w, wMode, h, hMode) → long
// (width<<32 | height en bits de int). Corre en el hilo JS durante
// calculateLayout — view.measure() no exige UI thread.
// Yoga 3.x (ADR-0110): el callback recibe YGNodeConstRef.
YGSize measureLeaf(YGNodeConstRef node, float w, YGMeasureMode wMode, float h,
                   YGMeasureMode hMode) {
  int64_t ctx =
      static_cast<int64_t>(reinterpret_cast<intptr_t>(YGNodeGetContext(node)));
  if (ctx == 0)
    return {0, 0};
  // ADR-0121: hojas de árbol de fila — su contexto va marcado y mide la
  // View reciclada real vía ElurRowYoga.measureRowNode.
  if (ctx & ROW_CTX_MARK) {
    YGSize out{0, 0};
    rowMeasure(ctx, w, wMode, h, hMode, out);
    return out;
  }
  if (!g_renderer || !g_measureMid)
    return {0, 0};
  int id = static_cast<int>(ctx);

  bool attached;
  JNIEnv *env = getEnv(attached);
  // ADR-0120: el contrato JNI de medida sigue en px (Android mide px);
  // el árbol corre en unidades lógicas — conversión en el borde.
  jlong packed = env->CallLongMethod(g_renderer, g_measureMid, id,
                                     w * g_density, static_cast<jint>(wMode),
                                     h * g_density, static_cast<jint>(hMode));
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
    if (attached)
      g_jvm->DetachCurrentThread();
    return {0, 0};
  }
  if (attached)
    g_jvm->DetachCurrentThread();
  YGSize out;
  out.width =
      static_cast<float>(static_cast<int32_t>(packed >> 32)) / g_density;
  out.height = static_cast<float>(static_cast<int32_t>(packed & 0xffffffffLL)) /
               g_density;
  return out;
}

// ADR-0122: la medida delegada NO es una measure func de Yoga — 3.2.1
// prohíbe hijos en nodos con measure func (assertFatal). En su lugar el
// nodo custom queda contenedor normal: post-pasada, customMeasure fija
// las dims auto vía SetWidth/Height y customLayout sustituye los rects
// de los hijos (ver yogaLayoutIfDirty).

// BaselineFunc de hojas → Kotlin baselineNode(id, w, h) — corre en el
// hilo JS durante calculateLayout, igual que measureLeaf. Yoga llama a
// la baseline solo si algún hermano usa align baseline. Fallback h =
// borde inferior, la semántica por defecto de Yoga sin baseline func.
float baselineLeaf(YGNodeConstRef node, float w, float h) {
  int64_t ctx =
      static_cast<int64_t>(reinterpret_cast<intptr_t>(YGNodeGetContext(node)));
  // Las hojas de fila no llevan baseline func (baseline=bottom por
  // defecto) — el check es defensivo por si se habilitara.
  if (ctx == 0 || (ctx & ROW_CTX_MARK))
    return h;
  if (!g_renderer || !g_baselineMid)
    return h;
  int id = static_cast<int>(ctx);
  bool attached;
  JNIEnv *env = getEnv(attached);
  // ADR-0120: w/h llegan en unidades lógicas; baselineNode devuelve px.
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

bool isLeafType(const std::string &type) {
  return type == "text" || type == "image" || type == "text-input" ||
         type == "switch" || type == "slider";
}

void clearPadding(YGNodeRef node) {
  for (int e = YGEdgeLeft; e <= YGEdgeAll; e++)
    YGNodeStyleSetPadding(node, static_cast<YGEdge>(e), YGUndefined);
}

// ADR-0118: edges físicos + lógicos (Start/End resuelven por direction
// del nodo — RTL flex) + shorthands Horizontal/Vertical. Sufijos
// "InlineStart"/"InlineEnd" (nombres CSS lógicos) equivalen a Start/End.
YGEdge edgeOf(const std::string &suffix) {
  if (suffix.empty() || suffix == "All" || suffix == "all")
    return YGEdgeAll;
  if (suffix == "Top" || suffix == "top")
    return YGEdgeTop;
  if (suffix == "Right" || suffix == "right")
    return YGEdgeRight;
  if (suffix == "Bottom" || suffix == "bottom")
    return YGEdgeBottom;
  if (suffix == "Start" || suffix == "start" || suffix == "InlineStart" ||
      suffix == "inlineStart")
    return YGEdgeStart;
  if (suffix == "End" || suffix == "end" || suffix == "InlineEnd" ||
      suffix == "inlineEnd")
    return YGEdgeEnd;
  // Block edges: Yoga no tiene ejes de escritura — horizontal-tb fijo
  // (BlockStart→Top, BlockEnd→Bottom); writing-mode vertical es §5.4.
  if (suffix == "BlockStart" || suffix == "blockStart")
    return YGEdgeTop;
  if (suffix == "BlockEnd" || suffix == "blockEnd")
    return YGEdgeBottom;
  if (suffix == "Horizontal" || suffix == "horizontal" || suffix == "Inline" ||
      suffix == "inline")
    return YGEdgeHorizontal;
  if (suffix == "Vertical" || suffix == "vertical" || suffix == "Block" ||
      suffix == "block")
    return YGEdgeVertical;
  return YGEdgeLeft;
}

bool sameLayout(float a, float b) {
  // NaN (nodo aún no medido) debe comparar igual — si no, cada frame
  // re-emitiría los nodos sin layout.
  return a == b || (a != a && b != b);
}

// DFS: emite ops layout SOLO de nodos cuyo rect cambió (delta vs el
// último emitido — Entry.emitted/lastL…). Las coords son relativas al
// padre: si el padre se movió, el hijo no re-emite — la View ya viaja
// con él (LayoutParams margins en Kotlin).
void emitLayout(YGNodeRef node, int id, DLBuf &out, int &count) {
  float l = YGNodeLayoutGetLeft(node);
  float t = YGNodeLayoutGetTop(node);
  float w = YGNodeLayoutGetWidth(node);
  float h = YGNodeLayoutGetHeight(node);
  // ADR-0122: hijo directo de un nodo `custom` — su rect lo decidió
  // el delegado, no el flex de la pasada principal.
  auto cr = g_customRects.find(id);
  if (cr != g_customRects.end()) {
    l = cr->second[0];
    t = cr->second[1];
    w = cr->second[2];
    h = cr->second[3];
  }
  // Contenedores lógicos (list): hijas absolutas no aportan altura al
  // padre → Yoga da 0 y View.draw() early-return las haría invisibles.
  // FrameLayout sin layout-op wrappea contenido: replicarlo aquí —
  // bounds del padre cubren el bbox de sus hijas. ADR-0118: el mismo
  // caso aplica a display:contents — Yoga la deja 0x0 y sus hijas
  // vienen en coords del abuelo; la View contents a 0,0 expandida al
  // bbox deja a las hijas dentro de sus bounds para que HWUI las
  // despache (sin la expansión una View 0x0 no dibuja descendientes).
  // La View no pinta caja propia: Kotlin omite su background/borde.
  const bool needH = h <= 0 && cr == g_customRects.end();
  const bool needW = w <= 0 && cr == g_customRects.end();
  if (needH || needW) {
    for (uint32_t i = 0; i < YGNodeGetChildCount(node); i++) {
      YGNodeRef c = YGNodeGetChild(node, i);
      if (needH) {
        const float cb = YGNodeLayoutGetTop(c) + YGNodeLayoutGetHeight(c);
        if (cb > h)
          h = cb;
      }
      if (needW) {
        const float cr = YGNodeLayoutGetLeft(c) + YGNodeLayoutGetWidth(c);
        if (cr > w)
          w = cr;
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
  for (uint32_t i = 0; i < YGNodeGetChildCount(node); i++) {
    YGNodeRef child = YGNodeGetChild(node, i);
    int cid =
        static_cast<int>(reinterpret_cast<intptr_t>(YGNodeGetContext(child)));
    emitLayout(child, cid, out, count);
  }
}

// ADR-0122: DFS pre-orden sobre el árbol — ids de nodos con delegado
// de layout (un custom dentro del hijo de otro queda después de su
// ancestro: al procesarlo ya tiene rect delegado).
void collectCustom(YGNodeRef node, std::vector<int> &out) {
  int id = static_cast<int>(reinterpret_cast<intptr_t>(YGNodeGetContext(node)));
  auto it = g_nodes.find(id);
  if (it != g_nodes.end() && it->second.custom)
    out.push_back(id);
  for (uint32_t i = 0; i < YGNodeGetChildCount(node); i++) {
    collectCustom(YGNodeGetChild(node, i), out);
  }
}

} // namespace

void yogaInit(JavaVM *jvm, jobject renderer) {
  g_jvm = jvm;
  yogaReset();
  bool attached;
  JNIEnv *env = getEnv(attached);
  if (g_renderer)
    env->DeleteGlobalRef(g_renderer);
  g_renderer = env->NewGlobalRef(renderer);
  jclass cls = env->GetObjectClass(g_renderer);
  g_measureMid = env->GetMethodID(cls, "measureNode", "(IFIFI)J");
  g_baselineMid = env->GetMethodID(cls, "baselineNode", "(IFF)F");
  g_deferMid = env->GetMethodID(cls, "setMeasureDefer", "(Z)V");
  g_drainMid = env->GetMethodID(cls, "drainMeasureBatch", "()[I");
  // ADR-0122: delegados de layout — dims auto (customMeasure) y rects
  // de hijos (customLayout) resueltos por el registro de Kotlin.
  g_customMeasureMid = env->GetMethodID(cls, "customMeasure", "(IFF)J");
  g_customLayoutMid = env->GetMethodID(cls, "customLayout", "(IFF)[I");
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();

  if (!g_config) {
    g_config = YGConfigNew();
    // ADR-0110 / decisión de stack §1: errata None explícita — Yoga 3.2
    // default ya es W3C-conforme (main activaba MinSizeUndefinedInsteadOfAuto
    // |FlexFirstPassUsesRunningTotals); fijarlo explícito blinda el contrato
    // si el default upstream cambia.
    YGConfigSetErrata(g_config, YGErrataNone);
  }
}

void yogaReset() {
  for (auto &[id, e] : g_nodes)
    YGNodeFree(e.node);
  g_nodes.clear();
  g_absorbedByButton.clear();
  g_customRects.clear();
  g_root = nullptr;
  g_dirty = false;
  // ADR-0121: los árboles de fila mueren con el renderer — las listas
  // que los poseían quedan destruidas con el resto del árbol.
  for (auto &[tid, t] : g_rowTrees) {
    for (auto &[key, node] : t.nodes)
      YGNodeFree(node);
    if (t.root)
      YGNodeFree(t.root);
  }
  g_rowTrees.clear();
  if (g_renderer && g_jvm) {
    bool attached;
    JNIEnv *env = getEnv(attached);
    env->DeleteGlobalRef(g_renderer);
    g_renderer = nullptr;
    if (attached)
      g_jvm->DetachCurrentThread();
  }
}

// Métrica del registro real — JsThread-confined (ver elurYoga.h).
int yogaNodeCount() { return static_cast<int>(g_nodes.size()); }

void yogaCreateNode(int id, const std::string &type) {
  YGNodeRef node = YGNodeNewWithConfig(g_config);
  if (type == "column")
    YGNodeStyleSetFlexDirection(node, YGFlexDirectionColumn);
  else if (type == "row")
    YGNodeStyleSetFlexDirection(node, YGFlexDirectionRow);
  else if (type == "scroll-view")
    // ADR-0128: contenedor de scroll — los hijos se miden sin límite en
    // el eje principal (mismo efecto que el bloque con overflow:auto web).
    YGNodeStyleSetOverflow(node, YGOverflowScroll);
  if (isLeafType(type)) {
    YGNodeSetMeasureFunc(node, measureLeaf);
    YGNodeSetBaselineFunc(node, baselineLeaf);
  }
  g_nodes[id] = {node, type};
  YGNodeSetContext(node, reinterpret_cast<void *>(static_cast<intptr_t>(id)));
  if (g_root == nullptr)
    g_root = node;
  g_dirty = true;
}

void yogaInsertChild(int parentId, int childId, int index) {
  auto p = g_nodes.find(parentId);
  auto c = g_nodes.find(childId);
  if (p == g_nodes.end() || c == g_nodes.end())
    return;
  // button absorbe el hijo text como label (mismo caso que Kotlin):
  // no entra al árbol; el padre pasa a medirse como hoja.
  if (p->second.type == "button") {
    YGNodeSetMeasureFunc(p->second.node, measureLeaf);
    YGNodeSetBaselineFunc(p->second.node, baselineLeaf);
    g_absorbedByButton[childId] = parentId;
    // Pasa a hoja medida: el padding que llegó antes vive ya en la View.
    clearPadding(p->second.node);
    return;
  }
  // Re-parenting/reorder: el reconciler puede re-insertar un hijo ya
  // montado (popPreview del swipe-back, move-child). YGNodeInsertChild
  // aborta si el hijo ya tiene owner → detach primero.
  if (YGNodeRef owner = YGNodeGetOwner(c->second.node)) {
    YGNodeRemoveChild(owner, c->second.node);
  }
  uint32_t count = YGNodeGetChildCount(p->second.node);
  YGNodeInsertChild(p->second.node, c->second.node,
                    static_cast<uint32_t>(index) > count
                        ? count
                        : static_cast<uint32_t>(index));
  g_dirty = true;
}

void yogaRemoveChild(int parentId, int childId) {
  auto p = g_nodes.find(parentId);
  auto c = g_nodes.find(childId);
  if (p == g_nodes.end() || c == g_nodes.end())
    return;
  // Hijo absorbido: nunca se insertó en el árbol — solo limpiar la
  // redirección o un markLeafDirty futuro caería en el padre equivocado.
  if (g_absorbedByButton.erase(childId) > 0) {
    if (YGNodeHasMeasureFunc(p->second.node))
      YGNodeMarkDirty(p->second.node);
    g_dirty = true;
    return;
  }
  YGNodeRemoveChild(p->second.node, c->second.node);
  g_dirty = true;
}

void yogaMoveChild(int parentId, int childId, int index) {
  yogaRemoveChild(parentId, childId);
  yogaInsertChild(parentId, childId, index);
}

// Re-medida post-apply: Kotlin llama tras aplicar update-text/props.
// YGNodeMarkDirty solo aplica a nodos con measureFunc — el check es por
// la función real, no por el tipo: el reconciler recicla ids y el set
// `measuredIds` de Kotlin puede apuntar a un nodo recreado de otro tipo
// (un button sin hijo absorbido no tiene measureFunc — aborta Yoga).
void yogaMarkLeafDirty(int id) {
  // Texto absorbido por un button → la hoja real es el button.
  auto redir = g_absorbedByButton.find(id);
  if (redir != g_absorbedByButton.end())
    id = redir->second;
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  // ADR-0122: contenedor con delegado — MarkDirty solo sirve en
  // measure-funcs; basta re-correr la pasada (los delegados vuelven
  // a resolver en collectCustom).
  if (it->second.custom) {
    g_dirty = true;
    return;
  }
  if (YGNodeHasMeasureFunc(it->second.node)) {
    YGNodeMarkDirty(it->second.node);
    g_dirty = true;
  }
}

void yogaDeleteNode(int id) {
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  YGNodeRef node = it->second.node;
  if (YGNodeRef owner = YGNodeGetOwner(node))
    YGNodeRemoveChild(owner, node);
  // destroy libera el nodo (detach no). Hijos: detach primero, luego free.
  while (YGNodeGetChildCount(node) > 0) {
    YGNodeRemoveChild(node, YGNodeGetChild(node, 0));
  }
  YGNodeFree(node);
  g_nodes.erase(it);
  g_absorbedByButton.erase(id);
  g_customRects.erase(id);
  // Si el borrado es un Button padre, sus hijos absorbidos quedan huérfanos
  // de redirección — purgar los que apuntaban a él.
  for (auto ab = g_absorbedByButton.begin(); ab != g_absorbedByButton.end();) {
    ab = (ab->second == id) ? g_absorbedByButton.erase(ab) : std::next(ab);
  }
  if (g_root == node)
    g_root = nullptr;
  g_dirty = true;
}

// ADR-0122: marca un nodo con delegado de layout. No instala measure
// func — Yoga 3.2.1 prohíbe hijos en nodos con measure (assertFatal);
// el delegado se resuelve post-pasada en yogaLayoutIfDirty.
void yogaSetCustomLayout(int id, bool on) {
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  Entry &e = it->second;
  if (e.custom == on)
    return;
  e.custom = on;
  g_dirty = true;
}

// ADR-0122: re-medida de un hijo al ancho/alto que el delegado ofrece —
// corre CalculateLayout standalone de su subárbol (adjunto: re-deriva
// sus coords internas al ancho del delegado; su rect propio lo sustituye
// g_customRects). h<0 = YGUndefined. Devuelve el tamaño en px.
bool yogaMeasureChild(int id, float wPx, float hPx, float out[2]) {
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return false;
  YGNodeRef n = it->second.node;
  YGNodeCalculateLayout(n, wPx / g_density,
                        hPx >= 0 ? hPx / g_density : YGUndefined, g_direction);
  out[0] = YGNodeLayoutGetWidth(n) * g_density;
  out[1] = YGNodeLayoutGetHeight(n) * g_density;
  return true;
}

// "<n>%" → pct (0..100+). R4.6: valores string porcentuales deben llegar
// a las variantes *Percent de Yoga — antes `isNum=false` caía con num=0
// y la dimensión quedaba en 0.
static bool pctOf(const std::string &s, float &out) {
  if (s.size() < 2 || s.back() != '%')
    return false;
  out = strtof(s.c_str(), nullptr);
  return true;
}

// Núcleo de estilos compartido entre el árbol principal (yogaSetStyle)
// y los árboles de fila de ElurListView (ADR-0121 — yogaRowStyle).
// Devuelve true si la clave afecta layout (dirty); false si es visual.
bool applyStyleProp(YGNodeRef n, const std::string &key, double num,
                    const std::string &str, bool isNum) {
  // ADR-0120: unidades lógicas — sin ×density (solo la medida y la
  // emisión convierten en el borde JNI/emisor).
  // Valor ausente (null → str vacío desde los encoders): ausente, no
  // "0" — sin este guard un {gap:null} apagaría el gap en vez de
  // conservarlo (`layout` se resuelve antes, no pasa por aquí).
  if (!isNum && str.empty())
    return false;
  float v = static_cast<float>(num);
  float pct = 0.f;

  if (key == "flexDirection") {
    if (str == "column")
      YGNodeStyleSetFlexDirection(n, YGFlexDirectionColumn);
    else if (str == "row")
      YGNodeStyleSetFlexDirection(n, YGFlexDirectionRow);
  } else if (key == "justifyContent") {
    if (str == "center")
      YGNodeStyleSetJustifyContent(n, YGJustifyCenter);
    else if (str == "flex-start")
      YGNodeStyleSetJustifyContent(n, YGJustifyFlexStart);
    else if (str == "flex-end")
      YGNodeStyleSetJustifyContent(n, YGJustifyFlexEnd);
    else if (str == "space-between")
      YGNodeStyleSetJustifyContent(n, YGJustifySpaceBetween);
    else if (str == "space-around")
      YGNodeStyleSetJustifyContent(n, YGJustifySpaceAround);
    else if (str == "space-evenly")
      YGNodeStyleSetJustifyContent(n, YGJustifySpaceEvenly);
  } else if (key == "alignItems") {
    if (str == "center")
      YGNodeStyleSetAlignItems(n, YGAlignCenter);
    else if (str == "flex-start")
      YGNodeStyleSetAlignItems(n, YGAlignFlexStart);
    else if (str == "flex-end")
      YGNodeStyleSetAlignItems(n, YGAlignFlexEnd);
    else if (str == "stretch")
      YGNodeStyleSetAlignItems(n, YGAlignStretch);
    else if (str == "baseline")
      YGNodeStyleSetAlignItems(n, YGAlignBaseline);
  } else if (key == "alignContent") {
    if (str == "center")
      YGNodeStyleSetAlignContent(n, YGAlignCenter);
    else if (str == "flex-start")
      YGNodeStyleSetAlignContent(n, YGAlignFlexStart);
    else if (str == "flex-end")
      YGNodeStyleSetAlignContent(n, YGAlignFlexEnd);
    else if (str == "stretch")
      YGNodeStyleSetAlignContent(n, YGAlignStretch);
    else if (str == "space-between")
      YGNodeStyleSetAlignContent(n, YGAlignSpaceBetween);
    else if (str == "space-around")
      YGNodeStyleSetAlignContent(n, YGAlignSpaceAround);
    else if (str == "space-evenly")
      YGNodeStyleSetAlignContent(n, YGAlignSpaceEvenly);
    else if (str == "baseline")
      YGNodeStyleSetAlignContent(n, YGAlignBaseline);
    else
      return false;
  } else if (key == "aspectRatio") {
    // ADR-0118: ratio w/h unitless — sin density (num crudo como
    // flexGrow/flexShrink). Yoga lo aplica cuando una dimensión queda
    // indefinida; min/max ganan al ratio.
    if (!isNum)
      return false;
    YGNodeStyleSetAspectRatio(n, static_cast<float>(num));
  } else if (key == "gap") {
    YGNodeStyleSetGap(n, YGGutterAll, v);
  } else if (key == "rowGap") {
    YGNodeStyleSetGap(n, YGGutterRow, v);
  } else if (key == "columnGap") {
    YGNodeStyleSetGap(n, YGGutterColumn, v);
  } else if (key.rfind("padding", 0) == 0) {
    YGEdge e = edgeOf(key.substr(7));
    if (isNum)
      YGNodeStyleSetPadding(n, e, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetPaddingPercent(n, e, pct);
    else
      return false;
  } else if (key.rfind("margin", 0) == 0) {
    YGEdge e = edgeOf(key.substr(6));
    if (isNum)
      YGNodeStyleSetMargin(n, e, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetMarginPercent(n, e, pct);
    else if (str == "auto")
      YGNodeStyleSetMarginAuto(n, e);
    else
      return false;
  } else if (key == "width") {
    if (isNum)
      YGNodeStyleSetWidth(n, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetWidthPercent(n, pct);
    else if (str == "auto")
      YGNodeStyleSetWidthAuto(n);
    else
      return false;
  } else if (key == "height") {
    if (isNum)
      YGNodeStyleSetHeight(n, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetHeightPercent(n, pct);
    else if (str == "auto")
      YGNodeStyleSetHeightAuto(n);
    else
      return false;
  } else if (key == "flexGrow") {
    YGNodeStyleSetFlexGrow(n,
                           static_cast<float>(num)); // unitless — sin density
  } else if (key == "flexShrink") {
    YGNodeStyleSetFlexShrink(n, static_cast<float>(num));
  } else if (key == "position") {
    // ADR-0118: static — el nodo no participa de offsets (top/left no
    // aplican), a diferencia de relative que sí los desplaza.
    YGNodeStyleSetPositionType(n, str == "absolute" ? YGPositionTypeAbsolute
                                  : str == "static" ? YGPositionTypeStatic
                                                    : YGPositionTypeRelative);
  } else if (key == "top" || key == "bottom" || key == "left" ||
             key == "right" || key == "start" || key == "end" ||
             key == "insetInlineStart" || key == "insetInlineEnd" ||
             key == "insetBlockStart" || key == "insetBlockEnd" ||
             key == "inset") {
    // ADR-0118: edges físicos + lógicos. inset*= posición por borde
    // lógico; inset solo = todos los edges (CSS inset shorthand).
    std::string suffix = key;
    if (key == "insetInlineStart")
      suffix = "InlineStart";
    else if (key == "insetInlineEnd")
      suffix = "InlineEnd";
    else if (key == "insetBlockStart")
      suffix = "BlockStart";
    else if (key == "insetBlockEnd")
      suffix = "BlockEnd";
    else if (key == "inset")
      suffix = "";
    YGEdge e = edgeOf(suffix);
    if (isNum)
      YGNodeStyleSetPosition(n, e, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetPositionPercent(n, e, pct);
    else
      return false;
  } else if (key == "flexWrap") {
    YGNodeStyleSetFlexWrap(n, str == "wrap" ? YGWrapWrap : YGWrapNoWrap);
  } else if (key == "alignSelf") {
    if (str == "center")
      YGNodeStyleSetAlignSelf(n, YGAlignCenter);
    else if (str == "flex-start")
      YGNodeStyleSetAlignSelf(n, YGAlignFlexStart);
    else if (str == "flex-end")
      YGNodeStyleSetAlignSelf(n, YGAlignFlexEnd);
    else if (str == "stretch")
      YGNodeStyleSetAlignSelf(n, YGAlignStretch);
    else if (str == "baseline")
      YGNodeStyleSetAlignSelf(n, YGAlignBaseline);
  } else if (key == "flexBasis") {
    if (isNum)
      YGNodeStyleSetFlexBasis(n, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetFlexBasisPercent(n, pct);
    else if (str == "auto")
      YGNodeStyleSetFlexBasisAuto(n);
    else
      return false;
  } else if (key == "minWidth") {
    if (isNum)
      YGNodeStyleSetMinWidth(n, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetMinWidthPercent(n, pct);
    else
      return false;
  } else if (key == "maxWidth") {
    if (isNum)
      YGNodeStyleSetMaxWidth(n, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetMaxWidthPercent(n, pct);
    else
      return false;
  } else if (key == "minHeight") {
    if (isNum)
      YGNodeStyleSetMinHeight(n, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetMinHeightPercent(n, pct);
    else
      return false;
  } else if (key == "maxHeight") {
    if (isNum)
      YGNodeStyleSetMaxHeight(n, v);
    else if (pctOf(str, pct))
      YGNodeStyleSetMaxHeightPercent(n, pct);
    else
      return false;
  } else if (key == "display") {
    // "none" colapsa el nodo del layout (GONE visual va en Kotlin).
    // ADR-0118: "contents" — el nodo no genera caja; sus hijos se
    // elevan al flex del abuelo. Kotlin mantiene la View VISIBLE y
    // sin clip para que los hijos rendericen fuera de sus bounds.
    YGNodeStyleSetDisplay(n, str == "none"       ? YGDisplayNone
                             : str == "contents" ? YGDisplayContents
                                                 : YGDisplayFlex);
  } else if (key == "boxSizing") {
    // ADR-0118: content-box — width/height excluyen padding+border.
    YGNodeStyleSetBoxSizing(n, str == "content-box" ? YGBoxSizingContentBox
                                                    : YGBoxSizingBorderBox);
  } else if (key == "direction") {
    // ADR-0118: direction por nodo (estilo) — resuelve Start/End y el
    // orden del flex. El prop `dir` (View layoutDirection/textDirection)
    // sigue para el lado visual del texto.
    YGNodeStyleSetDirection(n, str == "rtl" ? YGDirectionRTL : YGDirectionLTR);
  } else if (key == "borderWidth" ||
             (key.rfind("border", 0) == 0 && key.size() > 11 &&
              key.compare(key.size() - 5, 5, "Width") == 0)) {
    // ADR-0118: bordes en el árbol — borderWidth/Edges ocupan espacio
    // de layout (border-box los incluye). La parte visual (stroke por
    // gradient) sigue en Kotlin; aquí solo importa el ancho.
    std::string edge = key.substr(6);
    edge = edge.substr(0, edge.size() - 5); // quita "Width"
    if (isNum)
      YGNodeStyleSetBorder(n, edgeOf(edge), v);
    else
      return false;
  } else {
    return false; // estilo visual (color, fontSize…) — no afecta layout
  }
  return true;
}

void yogaSetStyle(int id, const std::string &key, double num,
                  const std::string &str, bool isNum) {
  auto it = g_nodes.find(id);
  if (it == g_nodes.end())
    return;
  // ADR-0122: `layout` activa el delegado del nodo — va por el canal
  // de estilo (JsThread) porque el árbol es JsThread-confined.
  if (key == "layout") {
    yogaSetCustomLayout(id, !str.empty());
    return;
  }
  // Hoja medida: el padding lo lleva la View (Kotlin applyLeafPadding) y
  // la medida de texto ya lo incluye — aplicarlo también aquí lo contaría
  // dos veces en la caja.
  if (key.rfind("padding", 0) == 0 && YGNodeHasMeasureFunc(it->second.node))
    return;
  if (applyStyleProp(it->second.node, key, num, str, isNum))
    g_dirty = true;
}

// ── ADR-0121: API pública de los árboles de fila — el estado vive en
// el namespace anónimo junto a ROW_CTX_MARK (ver arriba). Los rects se
// devuelven en px (la conversión vive aquí — Kotlin solo posiciona).
int yogaRowTreeCreate(JNIEnv *env, jobject rowYoga) {
  if (!g_rowYoga) {
    g_rowYoga = env->NewGlobalRef(rowYoga);
    jclass cls = env->GetObjectClass(rowYoga);
    g_rowMeasureMid = env->GetMethodID(cls, "measureRowNode", "(IIFIFI)J");
    env->DeleteLocalRef(cls);
  }
  int id = g_nextRowTreeId++;
  RowTree t;
  t.root = g_config ? YGNodeNewWithConfig(g_config) : YGNodeNew();
  g_rowTrees[id] = t;
  return id;
}

void yogaRowNode(int treeId, int key, int parentKey, const std::string &type) {
  auto t = g_rowTrees.find(treeId);
  if (t == g_rowTrees.end())
    return;
  YGNodeRef n = g_config ? YGNodeNewWithConfig(g_config) : YGNodeNew();
  t->second.nodes[key] = n;
  // La dirección por defecto viene del tipo, igual que en yogaCreateNode
  // del árbol principal — un flexDirection de estilo la sobrescribe.
  if (type == "column")
    YGNodeStyleSetFlexDirection(n, YGFlexDirectionColumn);
  else if (type == "row")
    YGNodeStyleSetFlexDirection(n, YGFlexDirectionRow);
  // Hojas: medida intrínseca vía measureRowNode (la View real). El
  // contexto marcado enruta measureLeaf al mid de fila. Sin baseline
  // func en filas — Yoga aplica baseline=bottom por defecto.
  if (!isRowContainer(type)) {
    YGNodeSetMeasureFunc(n, measureLeaf);
    YGNodeSetContext(n, reinterpret_cast<void *>(
                            static_cast<intptr_t>(rowCtx(treeId, key))));
  }
  YGNodeRef parent = parentKey == 0 ? t->second.root
                     : t->second.nodes.count(parentKey)
                         ? t->second.nodes[parentKey]
                         : t->second.root;
  YGNodeInsertChild(parent, n, YGNodeGetChildCount(parent));
}

void yogaRowStyle(int treeId, int key, const std::string &name, bool isNum,
                  double num, const std::string &str) {
  auto t = g_rowTrees.find(treeId);
  if (t == g_rowTrees.end())
    return;
  auto n = t->second.nodes.find(key);
  if (n == t->second.nodes.end())
    return;
  // ADR-0122: los delegados no aplican dentro de filas (la medida
  // delegada es del árbol principal) — `layout` se ignora aquí.
  if (name == "layout")
    return;
  if (name.rfind("padding", 0) == 0 && YGNodeHasMeasureFunc(n->second))
    return;
  applyStyleProp(n->second, name, num, str, isNum);
}

// Reset de una propiedad bound: el campo resolvió a null → Undefined
// (o su default numérico/enum). Cobertura = keys de layout que pueden
// venir por bind; el resto no se resetea porque nunca llegó por esta
// vía.
void yogaRowStyleReset(int treeId, int key, const std::string &name) {
  auto t = g_rowTrees.find(treeId);
  if (t == g_rowTrees.end())
    return;
  auto n = t->second.nodes.find(key);
  if (n == t->second.nodes.end())
    return;
  YGNodeRef node = n->second;
  if (name == "width")
    YGNodeStyleSetWidth(node, YGUndefined);
  else if (name == "height")
    YGNodeStyleSetHeight(node, YGUndefined);
  else if (name == "minWidth")
    YGNodeStyleSetMinWidth(node, YGUndefined);
  else if (name == "minHeight")
    YGNodeStyleSetMinHeight(node, YGUndefined);
  else if (name == "maxWidth")
    YGNodeStyleSetMaxWidth(node, YGUndefined);
  else if (name == "maxHeight")
    YGNodeStyleSetMaxHeight(node, YGUndefined);
  else if (name == "flexGrow")
    YGNodeStyleSetFlexGrow(node, 0);
  else if (name == "flexShrink")
    YGNodeStyleSetFlexShrink(node, 0);
  else if (name == "aspectRatio")
    YGNodeStyleSetAspectRatio(node, YGUndefined);
  else if (name.rfind("margin", 0) == 0)
    YGNodeStyleSetMargin(node, edgeOf(name.substr(6)), YGUndefined);
  else if (name.rfind("padding", 0) == 0)
    YGNodeStyleSetPadding(node, edgeOf(name.substr(7)), YGUndefined);
  else if (name == "gap" || name == "rowGap" || name == "columnGap")
    YGNodeStyleSetGap(node, YGGutterAll, YGUndefined);
  else if (name == "position")
    YGNodeStyleSetPositionType(node, YGPositionTypeRelative);
  else if (name.rfind("inset", 0) == 0 || name == "left" || name == "top" ||
           name == "right" || name == "bottom" || name == "start" ||
           name == "end")
    YGNodeStyleSetPosition(node, edgeOf(name.substr(5)), YGUndefined);
}

jintArray yogaRowLayout(JNIEnv *env, int treeId, float wPx) {
  auto t = g_rowTrees.find(treeId);
  if (t == g_rowTrees.end())
    return nullptr;
  const float wLogical = wPx / g_density;
  YGNodeStyleSetWidth(t->second.root, wLogical);
  YGNodeCalculateLayout(t->second.root, wLogical, YGUndefined, g_direction);
  // [key, l, t, w, h] en px — mismo rounding que applyLayout (ADR-0120).
  jintArray out = env->NewIntArray(t->second.nodes.size() * 5);
  std::vector<jint> buf;
  buf.reserve(t->second.nodes.size() * 5);
  for (auto &[key, node] : t->second.nodes) {
    buf.push_back(key);
    buf.push_back(
        static_cast<jint>(lroundf(YGNodeLayoutGetLeft(node) * g_density)));
    buf.push_back(
        static_cast<jint>(lroundf(YGNodeLayoutGetTop(node) * g_density)));
    buf.push_back(
        static_cast<jint>(lroundf(YGNodeLayoutGetWidth(node) * g_density)));
    buf.push_back(
        static_cast<jint>(lroundf(YGNodeLayoutGetHeight(node) * g_density)));
  }
  env->SetIntArrayRegion(out, 0, buf.size(), buf.data());
  return out;
}

void yogaRowFree(int treeId) {
  auto t = g_rowTrees.find(treeId);
  if (t == g_rowTrees.end())
    return;
  for (auto &[key, node] : t->second.nodes)
    YGNodeFree(node);
  if (t->second.root)
    YGNodeFree(t->second.root);
  g_rowTrees.erase(t);
}

void yogaSetViewport(float w, float h, float density, bool rtl) {
  // ADR-0120: el viewport entra en px físicos; el árbol corre en
  // unidades lógicas (px/density) y PointScaleFactor redondea el
  // resultado al grid de px en el borde absoluto de cada nodo.
  g_density = density > 0 ? density : 1;
  g_vpW = w / g_density;
  g_vpH = h / g_density;
  // RTL ambiente: el parámetro direction de CalculateLayout resuelve los
  // nodos con direction:Inherit — el equivalente de dir=rtl en <html>.
  g_direction = rtl ? YGDirectionRTL : YGDirectionLTR;
  if (g_config)
    YGConfigSetPointScaleFactor(g_config, g_density);
  g_hasViewport = true;
  g_dirty = true;
  // resize del viewport: la app puede no tener ops pendientes —
  // el árbol es nativo, emitimos el frame de layout directo.
  yogaFlushLayoutFrame(0);
}

int yogaLayoutIfDirty(DLBuf &out) {
  if (!g_dirty || !g_hasViewport || !g_root)
    return 0;
  g_dirty = false;
  YGNodeStyleSetWidth(g_root, g_vpW);
  YGNodeStyleSetHeight(g_root, g_vpH);
  // R4.3/ADR-0085: medición agrupada — rondas collect→drain→re-dirty.
  // En la pasada collect measureNode encola lo no cacheado y devuelve
  // la última medida sin bloquear; drainMeasureBatch mide el lote en
  // main (un latch por pasada, no uno por hoja) y devuelve los ids
  // resueltos → se re-marcan dirty y el layout recorre con medidas
  // exactas. Converge cuando una pasada no pide nada nuevo; cota 3
  // rondas + pasada final sin defer (latch por hoja) para residuales.
  bool attached = false;
  JNIEnv *env = g_renderer ? getEnv(attached) : nullptr;
  bool needFinal = false;
  if (env && g_deferMid && g_drainMid) {
    for (int round = 0; round < 3; round++) {
      env->CallVoidMethod(g_renderer, g_deferMid, JNI_TRUE);
      YGNodeCalculateLayout(g_root, g_vpW, g_vpH, g_direction);
      jobject idsObj = env->CallObjectMethod(g_renderer, g_drainMid);
      env->CallVoidMethod(g_renderer, g_deferMid, JNI_FALSE);
      if (env->ExceptionCheck()) {
        env->ExceptionClear();
        needFinal = true;
        if (idsObj)
          env->DeleteLocalRef(idsObj);
        break;
      }
      if (!idsObj) { // drain falló (post/timeout) → pasada bloqueante
        needFinal = true;
        break;
      }
      jintArray ids = static_cast<jintArray>(idsObj);
      jsize n = env->GetArrayLength(ids);
      if (n == 0) { // convergió — las medidas exactas ya están en cache
        env->DeleteLocalRef(idsObj);
        break;
      }
      jint *elems = env->GetIntArrayElements(ids, nullptr);
      for (jsize i = 0; i < n; i++) {
        auto it = g_nodes.find(elems[i]);
        if (it != g_nodes.end() && YGNodeHasMeasureFunc(it->second.node))
          YGNodeMarkDirty(it->second.node);
      }
      env->ReleaseIntArrayElements(ids, elems, JNI_ABORT);
      env->DeleteLocalRef(idsObj);
      if (round == 2)
        needFinal = true;
    }
    if (needFinal)
      YGNodeCalculateLayout(g_root, g_vpW, g_vpH, g_direction);
  } else {
    YGNodeCalculateLayout(g_root, g_vpW, g_vpH, g_direction);
  }
  if (attached)
    g_jvm->DetachCurrentThread();
  // ADR-0122: nodos `custom` — dos fases post-pasada.
  // A) medida: el delegado responde customMeasure(w,h computados) y las
  //    dims cuyo estilo es auto se fijan con SetWidth/Height → un
  //    recálculo las materializa. Se salta si el padre también es
  //    custom: entonces su rect lo decide el delegado del padre.
  // B) rects: customLayout devuelve los rects de los hijos
  //    (measureChild dentro corre el CalculateLayout del subárbol).
  //    DFS pre-orden ⇒ un custom anidado dentro del hijo de otro ya
  //    tiene su rect en g_customRects cuando le toca.
  g_customRects.clear();
  {
    std::vector<int> customIds;
    collectCustom(g_root, customIds);
    if (!customIds.empty()) {
      bool envAttached = false;
      JNIEnv *env = g_renderer ? getEnv(envAttached) : nullptr;
      // Fase A — dims auto las decide el delegado.
      bool dimsChanged = false;
      for (int id : customIds) {
        auto it = g_nodes.find(id);
        if (it == g_nodes.end())
          continue;
        YGNodeRef node = it->second.node;
        if (YGNodeRef owner = YGNodeGetOwner(node)) {
          int oid = static_cast<int>(
              reinterpret_cast<intptr_t>(YGNodeGetContext(owner)));
          auto oe = g_nodes.find(oid);
          if (oe != g_nodes.end() && oe->second.custom)
            continue; // el delegado del padre decide su rect
        }
        if (!env || !g_customMeasureMid)
          break;
        jlong packed =
            env->CallLongMethod(g_renderer, g_customMeasureMid, id,
                                YGNodeLayoutGetWidth(node) * g_density,
                                YGNodeLayoutGetHeight(node) * g_density);
        if (env->ExceptionCheck()) {
          env->ExceptionClear();
          break;
        }
        const float mw =
            static_cast<float>(static_cast<int32_t>(packed >> 32)) / g_density;
        const float mh =
            static_cast<float>(static_cast<int32_t>(packed & 0xffffffffLL)) /
            g_density;
        const auto sw = YGNodeStyleGetWidth(node);
        const auto sh = YGNodeStyleGetHeight(node);
        if ((sw.unit == YGUnitUndefined || sw.unit == YGUnitAuto) && mw > 0 &&
            mw != sw.value) {
          YGNodeStyleSetWidth(node, mw);
          dimsChanged = true;
        }
        if ((sh.unit == YGUnitUndefined || sh.unit == YGUnitAuto) && mh > 0 &&
            mh != sh.value) {
          YGNodeStyleSetHeight(node, mh);
          dimsChanged = true;
        }
      }
      if (dimsChanged)
        YGNodeCalculateLayout(g_root, g_vpW, g_vpH, g_direction);
      // Fase B — rects de hijos directos por delegado.
      for (int id : customIds) {
        auto it = g_nodes.find(id);
        if (it == g_nodes.end())
          continue;
        float wLog, hLog;
        auto cr = g_customRects.find(id);
        if (cr != g_customRects.end()) {
          wLog = cr->second[2];
          hLog = cr->second[3];
        } else {
          wLog = YGNodeLayoutGetWidth(it->second.node);
          hLog = YGNodeLayoutGetHeight(it->second.node);
        }
        if (!env || !g_customLayoutMid)
          break;
        jobject res = env->CallObjectMethod(g_renderer, g_customLayoutMid, id,
                                            wLog * g_density, hLog * g_density);
        if (env->ExceptionCheck()) {
          env->ExceptionClear();
          break;
        }
        if (!res)
          continue;
        jintArray flat = static_cast<jintArray>(res);
        jsize n = env->GetArrayLength(flat);
        jint *elems = env->GetIntArrayElements(flat, nullptr);
        for (jsize i = 0; i + 4 < n; i += 5) {
          g_customRects[elems[i]] = {
              elems[i + 1] / g_density, elems[i + 2] / g_density,
              elems[i + 3] / g_density, elems[i + 4] / g_density};
        }
        env->ReleaseIntArrayElements(flat, elems, JNI_ABORT);
        env->DeleteLocalRef(res);
      }
      if (envAttached)
        g_jvm->DetachCurrentThread();
    }
  }
  int count = 0;
  for (uint32_t i = 0; i < YGNodeGetChildCount(g_root); i++) {
    YGNodeRef child = YGNodeGetChild(g_root, i);
    int cid =
        static_cast<int>(reinterpret_cast<intptr_t>(YGNodeGetContext(child)));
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
  // V12 + R4.4/ADR-0085: id negativo monotónico — frame host-initiated,
  // distinguible de los commits JS (positivos): el renderer los aplica
  // pero nunca los ack-ea. reqSeq > 0: la respuesta lleva -reqSeq y
  // queda ligada al requestLeafRemeasure que la originó (el renderer
  // descarta respuestas con seq superado = geometría de contenido ya
  // obsoleto). reqSeq <= 0: sin request (resize) — contador interno
  // con base 1e6 para no colisionar con los seq del renderer.
  static int g_internalLayoutSeq = 0;
  const int seq = reqSeq > 0 ? reqSeq : (1000000 + ++g_internalLayoutSeq);
  DLBuf frame;
  frame.header(-seq, layoutOps);
  frame.bytes.insert(frame.bytes.end(), w.bytes.begin(), w.bytes.end());

  if (!g_renderer)
    return;
  bool attached;
  JNIEnv *env = getEnv(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "applyDisplayListBinary", "([B)V");
  if (mid) {
    jbyteArray jarr = env->NewByteArray(frame.bytes.size());
    env->SetByteArrayRegion(
        jarr, 0, frame.bytes.size(),
        reinterpret_cast<const jbyte *>(frame.bytes.data()));
    env->CallVoidMethod(g_renderer, mid, jarr);
    env->DeleteLocalRef(jarr);
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
}

} // namespace elur

// ── ADR-0121: exports JNI de árboles de fila ────────────────────────
// Los símbolos viven en ambas variantes del bridge (elurYoga.cpp se
// compila en elur-bridge y elur-bridge-hermes): ElurRowYoga no carga
// librería propia — los nombres se resuelven contra la lib del engine
// activo, ya cargada antes de que exista ninguna lista.
extern "C" JNIEXPORT jint JNICALL
Java_com_elur_universal_ElurRowYoga_nativeTreeCreate(JNIEnv *env,
                                                     jobject thiz) {
  return elur::yogaRowTreeCreate(env, thiz);
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurRowYoga_nativeRowNode(JNIEnv *env, jobject thiz,
                                                  jint treeId, jint key,
                                                  jint parentKey,
                                                  jstring type) {
  const char *c = env->GetStringUTFChars(type, nullptr);
  elur::yogaRowNode(treeId, key, parentKey, c ? c : "");
  if (c)
    env->ReleaseStringUTFChars(type, c);
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurRowYoga_nativeRowStyle(JNIEnv *env, jobject thiz,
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
Java_com_elur_universal_ElurRowYoga_nativeRowStyleReset(JNIEnv *env,
                                                        jobject thiz,
                                                        jint treeId, jint key,
                                                        jstring name) {
  const char *n = env->GetStringUTFChars(name, nullptr);
  elur::yogaRowStyleReset(treeId, key, n ? n : "");
  if (n)
    env->ReleaseStringUTFChars(name, n);
}

extern "C" JNIEXPORT jintArray JNICALL
Java_com_elur_universal_ElurRowYoga_nativeRowLayout(JNIEnv *env, jobject thiz,
                                                    jint treeId, jfloat wPx) {
  return elur::yogaRowLayout(env, treeId, wPx);
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurRowYoga_nativeRowFree(JNIEnv *env, jobject thiz,
                                                  jint treeId) {
  elur::yogaRowFree(treeId);
}

// ── ADR-0122: delegados de layout por subárbol ──────────────────────
// Mismo patrón que ElurRowYoga: símbolos en ambas variantes del bridge,
// resolución lazy contra la lib del engine activo.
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
