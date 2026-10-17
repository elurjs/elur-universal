// elur_skia_app.cpp — aplicador del carril Skia opt-in (Linux, fase 0
// de docs/propuestas/skia-renderer-arbol.md): DisplayOp → SkiaTree
// compartido (native/skia-tree) + espejo Yoga + GtkDrawingArea.
//
// Alcance fase 0 (declarado): pinta el árbol completo a un surface
// raster por draw_func; press por hit-test; medida de texto por
// SkFont+FreeType/fontconfig. Sin GPU (raster CPU), sin input/scroll
// gestual, sin IME ni árbol AT-SPI virtual — fases 1-3 del documento.
// Ops fuera de alcance → warn-once explícito, nunca silencio.

#include "elur_skia_app.h"

#if ELUR_HAS_SKIA

#include "elur_fonts.h"
#include "elur_js.h"
#include "elur_yoga.h"
#include "native/skia-tree/elur_skia_tree.h"

#include <cairo.h>
#include <cstdlib>
#include <unordered_map>
#include <unordered_set>

#include "include/core/SkBitmap.h"
#include "include/core/SkCanvas.h"
#include "include/ports/SkFontMgr_fontconfig.h"
#include "include/ports/SkFontScanner_FreeType.h"

namespace elur {

namespace {

class SkiaApplicator : public HostRenderer {
public:
  void init(GtkWidget *surface, HostCallbacks cb) override;
  void shutdown() override;
  void applyFrame(JSContext *ctx, JSValueConst v) override;
  void setViewport(int w, int h) override;
  void setRtl(bool rtl) override;
  void setTrace(bool on) override { trace_ = on; }

  // Públicos: el draw_func y la gesture son callbacks C de GTK.
  GtkWidget *area_ = nullptr;
  HostCallbacks cb_;
  skia::SkiaTree tree_;
  bool trace_ = false;

  void relayout();
  void warnOnce(std::unordered_map<std::string, int> &m, const char *kind,
                const std::string &what);

private:
  int vpW_ = 0, vpH_ = 0;
  bool rtl_ = false;
  bool densityReported_ = false;
  std::unordered_map<std::string, int> unknownOps_;
  std::unordered_map<std::string, int> unknownTypes_;
  std::unordered_map<std::string, int> unknownProps_;
  std::unordered_map<std::string, int> unknownStyles_;
};

SkiaApplicator g_skia;

void skiaDrawFunc(GtkDrawingArea *, cairo_t *cr, int w, int h, gpointer) {
  if (w <= 0 || h <= 0)
    return;
  // Raster CPU (fase 0): el buffer lo posee cairo (ARGB32 premul ≡
  // N32-premul en LE) y Skia pinta sobre el mismo puntero — cero copia
  // y la vida del dato no depende del stack del draw (el cr que llega
  // puede ser de recording/snapshot: relee el source después).
  cairo_surface_t *img = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, w, h);
  unsigned char *data = cairo_image_surface_get_data(img);
  int stride = cairo_image_surface_get_stride(img);
  SkImageInfo info = SkImageInfo::MakeN32Premul(w, h);
  SkBitmap bmp;
  if (bmp.installPixels(info, data, (size_t)stride)) {
    bmp.eraseColor(SK_ColorWHITE); // base de ventana como el GtkWindow
    SkCanvas canvas(bmp);
    g_skia.tree_.paint(canvas);
  }
  cairo_surface_mark_dirty(img);
  cairo_set_source_surface(cr, img, 0, 0);
  cairo_paint(cr);
  cairo_surface_destroy(img);
}

void skiaPressReleased(GtkGestureClick *, int, double x, double y, gpointer) {
  int id = g_skia.tree_.hitTest((float)x, (float)y, "press");
  if (!id)
    return;
  auto it = g_skia.tree_.nodes.find(id);
  if (it == g_skia.tree_.nodes.end())
    return;
  auto be = it->second.events.find("press");
  if (be == it->second.events.end())
    return;
  const skia::SkiaBind &b = be->second;
  emitHostEvent(g_skia.cb_, EventBind{b.handler, b.continuous, b.payload},
                "press", "native", "{}");
}

} // namespace

void SkiaApplicator::init(GtkWidget *surface, HostCallbacks cb) {
  area_ = surface;
  cb_ = std::move(cb);
  // fontconfig del proceso ya lleva las fuentes del bundle
  // (registerBundleFonts corrió en activate) — el scanner FreeType
  // debe usar el MISMO FcConfig, no uno nuevo: con nullptr Skia crea
  // una config default y las caras del bundle quedarían invisibles.
  // FcConfigReference transfiere la ref extra — Skia la destruye al
  // morir el mgr sin tumbar la config del proceso.
  FcConfig *fc = FcConfigGetCurrent();
  if (fc)
    FcConfigReference(fc);
  tree_.setFontMgr(SkFontMgr_New_FontConfig(fc, SkFontScanner_Make_FreeType()));
  if (const char *s = getenv("ELUR_FONT_SCALE"))
    tree_.setFontScale(atof(s));

  gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(area_), skiaDrawFunc, nullptr,
                                 nullptr);
  GtkGesture *g = gtk_gesture_click_new();
  g_signal_connect(g, "released", G_CALLBACK(skiaPressReleased), nullptr);
  gtk_widget_add_controller(area_, GTK_EVENT_CONTROLLER(g));

  yoga::init();
  yoga::setMeasureHook(
      [](int id, float w, int wMode, float h, int hMode, float &ow, float &oh) {
        g_skia.tree_.measure(id, w, wMode, h, hMode, ow, oh);
      });
  yoga::setBaselineHook(
      [](int id, float w, float h) { return g_skia.tree_.baseline(id, w, h); });
}

void SkiaApplicator::shutdown() { yoga::shutdown(); }

void SkiaApplicator::warnOnce(std::unordered_map<std::string, int> &m,
                              const char *kind, const std::string &what) {
  int &c = m[what];
  c++;
  if (c == 1)
    g_warning("[elur-linux:skia] %s sin soporte aún: %s", kind, what.c_str());
}

void SkiaApplicator::setViewport(int w, int h) {
  vpW_ = w;
  vpH_ = h;
  yoga::setViewport((float)w, (float)h, rtl_);
  relayout();
  if (!densityReported_) {
    densityReported_ = true;
    cb_.callHandlerStr("onDensity", "1");
  }
  if (h > 0) {
    char buf[32];
    snprintf(buf, sizeof(buf), "%d", h);
    cb_.callHandlerStr("onViewportResize", buf);
  }
}

void SkiaApplicator::setRtl(bool rtl) {
  rtl_ = rtl;
  tree_.setRtl(rtl);
  yoga::setViewport((float)vpW_, (float)vpH_, rtl);
}

void SkiaApplicator::relayout() {
  int n = yoga::layoutIfDirty([](int id, float x, float y, float w, float h) {
    g_skia.tree_.setRect(id, x, y, w, h);
  });
  if (n > 0 && area_)
    gtk_widget_queue_draw(area_);
  if (trace_ && n > 0)
    yoga::dumpRects(stderr);
}

void SkiaApplicator::applyFrame(JSContext *ctx, JSValueConst v) {
  JSValue ops = jsGet(ctx, v, "ops");
  if (!JS_IsArray(ops)) {
    JS_FreeValue(ctx, ops);
    return;
  }
  int64_t len = 0;
  JS_GetLength(ctx, ops, &len);

  for (int64_t i = 0; i < len; i++) {
    JSValue op = JS_GetPropertyInt64(ctx, ops, i);
    std::string name = jsGetStr(ctx, op, "op");
    int id = jsInt(ctx, op, "id");
    if (getenv("ELUR_DEBUG"))
      g_warning("[op:skia] %s id=%d p=%d c=%d i=%d", name.c_str(), id,
                jsInt(ctx, op, "parentId"), jsInt(ctx, op, "childId"),
                jsInt(ctx, op, "index"));

    if (name == "create-node") {
      std::string type = jsGetStr(ctx, op, "type");
      tree_.createNode(id, type);
      yoga::nodeCreate(id, type);
      // Tipos del vocabulario fuera del set pintado en fase 0.
      static const std::unordered_set<std::string> known = {
          "view",   "column",      "row",   "text",   "button",    "image",
          "scroll", "scroll-view", "shell", "screen", "text-input"};
      if (!known.count(type))
        warnOnce(unknownTypes_, "tipo", type);
    } else if (name == "update-text") {
      tree_.updateText(id, jsGetStr(ctx, op, "value"));
      yoga::nodeSetText(id);
    } else if (name == "update-style") {
      JSValue st = jsGet(ctx, op, "style");
      JSPropertyEnum *tab = nullptr;
      uint32_t n = 0;
      if (JS_GetOwnPropertyNames(ctx, &tab, &n, st,
                                 JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
        for (uint32_t k = 0; k < n; k++) {
          JSValue key = JS_AtomToValue(ctx, tab[k].atom);
          JSValue val = JS_GetProperty(ctx, st, tab[k].atom);
          std::string ks = jsStr(ctx, key);
          bool isNum = JS_IsNumber(val);
          double d = 0;
          std::string vs;
          if (isNum)
            JS_ToFloat64(ctx, &d, val);
          else
            vs = jsStr(ctx, val);
          yoga::nodeSetStyle(id, ks, isNum, d, vs);
          // El alias familia-declarada→familia-real lo sirve el target
          // (elur_fonts), no fontconfig — igual que el path Pango.
          if (ks == "fontFamily")
            vs = elur::fonts::resolveStack(vs);
          // Sin warn de clave desconocida — paridad con el aplicador
          // views: las no-visuales las resuelve la tabla Yoga y las
          // ajenas se ignoran igual en ambos renderers.
          tree_.setStyle(id, ks, isNum, d, vs);
          JS_FreeValue(ctx, val);
          JS_FreeValue(ctx, key);
        }
        JS_FreePropertyEnum(ctx, tab, n);
      }
      JS_FreeValue(ctx, st);
    } else if (name == "update-props" || name == "update-platform-view-props") {
      JSValue pr = jsGet(ctx, op, "changedProps");
      JSPropertyEnum *tab = nullptr;
      uint32_t n = 0;
      if (JS_GetOwnPropertyNames(ctx, &tab, &n, pr,
                                 JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
        for (uint32_t k = 0; k < n; k++) {
          JSValue key = JS_AtomToValue(ctx, tab[k].atom);
          JSValue val = JS_GetProperty(ctx, pr, tab[k].atom);
          std::string ks = jsStr(ctx, key);
          if (JS_IsString(val)) {
            tree_.setProp(id, ks, jsStr(ctx, val));
          } else if (JS_IsNumber(val)) {
            double d = 0;
            JS_ToFloat64(ctx, &d, val);
            char b[40];
            snprintf(b, sizeof(b), "%.10g", d);
            tree_.setProp(id, ks, b);
          } else if (JS_IsBool(val)) {
            tree_.setProp(id, ks, JS_ToBool(ctx, val) ? "true" : "false");
          } else if (JS_IsNull(val) || JS_IsUndefined(val)) {
            tree_.setProp(id, ks, "");
          } else {
            // Objetos/arrays (spans, stateStyle, animate…) — fases
            // posteriores; warn-once como el aplicador de views.
            warnOnce(unknownProps_, "prop", ks);
          }
          if (ks == "value")
            yoga::nodeSetText(id); // value programático remide la hoja
          JS_FreeValue(ctx, val);
          JS_FreeValue(ctx, key);
        }
        JS_FreePropertyEnum(ctx, tab, n);
      }
      JS_FreeValue(ctx, pr);
    } else if (name == "insert-child") {
      int parentId = jsInt(ctx, op, "parentId");
      int childId = jsInt(ctx, op, "childId");
      int index = jsInt(ctx, op, "index");
      tree_.insertChild(parentId, childId, index);
      yoga::nodeInsert(parentId, childId, index);
    } else if (name == "remove-child") {
      int parentId = jsInt(ctx, op, "parentId");
      int childId = jsInt(ctx, op, "childId");
      tree_.removeChild(parentId, childId);
      yoga::nodeRemove(parentId, childId);
    } else if (name == "move-child") {
      int parentId = jsInt(ctx, op, "parentId");
      int childId = jsInt(ctx, op, "childId");
      int index = jsInt(ctx, op, "index");
      tree_.moveChild(parentId, childId, index);
      yoga::nodeMove(parentId, childId, index);
    } else if (name == "delete-node") {
      tree_.deleteNode(id);
      yoga::nodeDelete(id);
    } else if (name == "attach-event") {
      tree_.attachEvent(id, jsGetStr(ctx, op, "event"),
                        jsGetStr(ctx, op, "handler"),
                        jsGetStr(ctx, op, "class") == "continuous",
                        jsGetStr(ctx, op, "payload"));
    } else if (name == "detach-event") {
      tree_.detachEvent(id, jsGetStr(ctx, op, "event"));
    } else if (name == "reset-node") {
      tree_.resetNode(id);
    } else {
      // update-semantics/nav-*/platform-view/list-*/layout — fases
      // posteriores del carril Skia; warn-once explícito.
      warnOnce(unknownOps_, "op", name);
    }
    JS_FreeValue(ctx, op);
  }
  JS_FreeValue(ctx, ops);

  relayout();
  int frame = jsInt(ctx, v, "frame");
  char fbuf[32];
  snprintf(fbuf, sizeof(fbuf), "%d", frame);
  cb_.callHandlerStr("__elur_commit_ack", fbuf);
}

HostRenderer *skiaHostRenderer() { return &g_skia; }

bool skiaAvailable() { return true; }

} // namespace elur

#else // !ELUR_HAS_SKIA

namespace elur {
HostRenderer *skiaHostRenderer() { return nullptr; }
bool skiaAvailable() { return false; }
} // namespace elur

#endif // ELUR_HAS_SKIA
