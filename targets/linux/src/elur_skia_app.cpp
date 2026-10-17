// elur_skia_app.cpp — aplicador del carril Skia opt-in (Linux, fases
// 0-1 de docs/propuestas/skia-renderer-arbol.md): DisplayOp → SkiaTree
// compartido (native/skia-tree) + espejo Yoga + GtkDrawingArea.
//
// Alcance (declarado): pinta el árbol completo a un surface raster
// por draw_func; press/longPress/pan por hit-test; scroll gestual
// host-side (drag + fling exponencial + rueda) con clamp al extent;
// switch/slider pintados e interactivos; image local vía loaders
// GTK4. Sin GPU (raster CPU), sin IME ni árbol AT-SPI virtual, sin
// pipeline remoto de imágenes — fases 2-3 del documento. Ops fuera
// de alcance → warn-once explícito, nunca silencio.

#include "elur_skia_app.h"
#include "elur_skia_a11y.h"

#if ELUR_HAS_SKIA

#include "elur_fonts.h"
#include "elur_host.h"
#include "elur_js.h"
#include "elur_yoga.h"
#include "native/skia-tree/elur_skia_tree.h"

#include <algorithm>
#include <cairo.h>
#include <cmath>
#include <cstdlib>
#include <libsoup/soup.h>
#include <list>
#include <unordered_map>
#include <unordered_set>

#include "include/core/SkBitmap.h"
#include "include/core/SkCanvas.h"
#include "include/core/SkImage.h"
#include "include/ports/SkFontMgr_fontconfig.h"
#include "include/ports/SkFontScanner_FreeType.h"

namespace elur {

namespace {

class SkiaApplicator : public HostRenderer {
public:
  void init(GtkWidget *surface, const HostOptions &opts,
            HostCallbacks cb) override;
  void shutdown() override;
  void applyFrame(JSContext *ctx, JSValueConst v) override;
  void setViewport(int w, int h) override;
  void setRtl(bool rtl) override;
  void setTrace(bool on) override { trace_ = on; }

  // Públicos: el draw_func y las gesture son callbacks C de GTK.
  GtkWidget *area_ = nullptr;
  HostCallbacks cb_;
  skia::SkiaTree tree_;
  SkiaA11y a11y_; // árbol AT-SPI virtual (fase 2)
  bool trace_ = false;
  std::string bundleDir_;

  void relayout();
  void warnOnce(std::unordered_map<std::string, int> &m, const char *kind,
                const std::string &what);
  void emitBound(int nodeId, const char *ev, const std::string &data);
  void emitScrollState(int id);
  void loadImage(int id, const std::string &src);
  void imgDeliver(const std::string &src, sk_sp<SkImage> img, int bytes);
  void imgDropWaiter(int nodeId);
  void stopFling();

  // Estado del gesto en curso — un drag sirve a pan / scroll / slider
  // (decisión en drag-begin por hit-test; parity fase BUBBLE de GTK).
  struct {
    int mode = 0; // 0 idle · 1 scroll · 2 pan · 3 slider
    int target = 0;
    double ox0 = 0, oy0 = 0; // punto del begin (coords del área)
    float lx = 0, ly = 0;    // últimos offsets acumulados
    float vx = 0, vy = 0;    // velocidad px/s (EMA)
    gint64 lastT = 0;
    bool panStarted = false;
    bool consumed = false; // control/longpress ya respondió al gesto
  } drag_;
  // Fling en curso (tick callback del frame clock).
  int flingNode_ = 0;
  float flingVx_ = 0, flingVy_ = 0;
  gint64 flingT_ = 0;

  // Pipeline de imagen (ADR-0071 — mismas cotas que el carril views:
  // dedup por src, cache LRU por bytes, presión live).
  SoupSession *soup_ = nullptr;
  GCancellable *imgCanc_ = nullptr;
  std::unordered_map<std::string, std::vector<int>> imgInFlight_;
  struct ImgEnt {
    sk_sp<SkImage> img;
    int bytes = 0;
    std::list<std::string>::iterator lru;
  };
  std::unordered_map<std::string, ImgEnt> imgCache_;
  std::list<std::string> imgLru_;
  long imgCacheBytes_ = 0, imgLiveBytes_ = 0;
  std::unordered_map<int, std::string> imgSrc_; // src vigente por nodo
  std::unordered_map<int, int> imgBytes_;       // live accounting por nodo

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

static std::string xyJson(double x, double y) {
  char b1[24], b2[24];
  return std::string("{\"x\":") + g_ascii_dtostr(b1, sizeof(b1), x) +
         ",\"y\":" + g_ascii_dtostr(b2, sizeof(b2), y) + "}";
}

void SkiaApplicator::emitBound(int nodeId, const char *ev,
                               const std::string &data) {
  auto it = tree_.nodes.find(nodeId);
  if (it == tree_.nodes.end())
    return;
  auto eb = it->second.events.find(ev);
  if (eb == it->second.events.end())
    return;
  emitHostEvent(
      cb_,
      EventBind{eb->second.handler, eb->second.continuous, eb->second.payload},
      ev, "user", data);
}

void SkiaApplicator::emitScrollState(int id) {
  auto it = tree_.nodes.find(id);
  if (it == tree_.nodes.end())
    return;
  char b1[24], b2[24], buf[160];
  snprintf(buf, sizeof(buf), "{\"y\":%s,\"vh\":%s,\"node\":%d}",
           g_ascii_dtostr(b1, sizeof(b1), (double)it->second.scrollY),
           g_ascii_dtostr(b2, sizeof(b2), (double)it->second.rh), id);
  emitBound(id, "scroll", buf);
}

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
  if (g_skia.drag_.consumed) {
    g_skia.drag_.consumed = false;
    return; // longPress/control ya respondió — el click no es press
  }
  int hit = g_skia.tree_.nodeAt((float)x, (float)y);
  if (hit) {
    auto it = g_skia.tree_.nodes.find(hit);
    if (it != g_skia.tree_.nodes.end()) {
      if (it->second.type == "switch") {
        bool on = g_skia.tree_.switchToggle(hit);
        g_skia.emitBound(hit, "change",
                         std::string("{\"checked\":") +
                             (on ? "true}" : "false}"));
        gtk_widget_queue_draw(g_skia.area_);
        return;
      }
      if (it->second.type == "slider") {
        float lx = 0, ly = 0;
        g_skia.tree_.pointInNode(hit, (float)x, (float)y, lx, ly);
        float v = g_skia.tree_.sliderSetAt(hit, lx);
        char b1[24], b2[24], buf[160];
        snprintf(buf, sizeof(buf),
                 "{\"progress\":%s,\"text\":\"%s\",\"composing\":false}",
                 g_ascii_dtostr(b1, sizeof(b1), (double)v),
                 g_ascii_dtostr(b2, sizeof(b2), (double)v));
        g_skia.emitBound(hit, "input", buf);
        gtk_widget_queue_draw(g_skia.area_);
        return;
      }
    }
  }
  int id = g_skia.tree_.hitTest((float)x, (float)y, "press");
  if (!id)
    return;
  g_skia.emitBound(id, "press", "{}");
}

// ── Gestos fase 1: scroll físico / pan / longPress ────────────────
// Un GtkGestureDrag único sobre el área decide en drag-begin qué
// reclama el gesto: pan bindado > slider > scrollable ancestro —
// paridad con la captura por widget del carril views (la gesture del
// nodo con handler gana; el scroll nativo cede en slop).

static double panSlop() {
  int t = 8;
  g_object_get(gtk_settings_get_default(), "gtk-dnd-drag-threshold", &t,
               nullptr);
  return t;
}

void skiaDragBegin(GtkGestureDrag *, double x, double y, gpointer) {
  auto &d = g_skia.drag_;
  d = {};
  d.ox0 = x;
  d.oy0 = y;
  d.lastT = g_get_monotonic_time();
  int pan = g_skia.tree_.hitTest((float)x, (float)y, "pan");
  if (pan) {
    d.mode = 2;
    d.target = pan;
  } else {
    int hit = g_skia.tree_.nodeAt((float)x, (float)y);
    if (hit) {
      auto it = g_skia.tree_.nodes.find(hit);
      if (it != g_skia.tree_.nodes.end() && it->second.type == "slider") {
        d.mode = 3;
        d.target = hit;
        d.consumed = true;
        float lx = 0, ly = 0;
        g_skia.tree_.pointInNode(hit, (float)x, (float)y, lx, ly);
        float v = g_skia.tree_.sliderSetAt(hit, lx);
        char b1[24], b2[24], buf[160];
        snprintf(buf, sizeof(buf),
                 "{\"progress\":%s,\"text\":\"%s\",\"composing\":false}",
                 g_ascii_dtostr(b1, sizeof(b1), (double)v),
                 g_ascii_dtostr(b2, sizeof(b2), (double)v));
        g_skia.emitBound(hit, "input", buf);
        gtk_widget_queue_draw(g_skia.area_);
      }
    }
    if (!d.mode) {
      int sc = g_skia.tree_.scrollableAt((float)x, (float)y);
      if (sc) {
        d.mode = 1;
        d.target = sc;
        g_skia.stopFling(); // agarrar el contenido corta el fling
      }
    }
  }
  if (getenv("ELUR_DEBUG"))
    g_warning("[drag:skia] begin x=%.0f y=%.0f mode=%d target=%d", x, y, d.mode,
              d.target);
}

void skiaDragUpdate(GtkGestureDrag *, double ox, double oy, gpointer) {
  auto &d = g_skia.drag_;
  if (!d.mode)
    return;
  double px = d.ox0 + ox, py = d.oy0 + oy;
  if (d.mode == 2) {
    // Slop + fases start/move — paridad onPanUpdate del carril views.
    if (!d.panStarted) {
      if (std::hypot(ox, oy) <= panSlop())
        return;
      d.panStarted = true;
      d.consumed = true;
      char b[4][24];
      std::string s = std::string("{\"phase\":\"start\",\"x\":") +
                      g_ascii_dtostr(b[0], 24, px) +
                      ",\"y\":" + g_ascii_dtostr(b[1], 24, py) +
                      ",\"dx\":" + g_ascii_dtostr(b[2], 24, ox) +
                      ",\"dy\":" + g_ascii_dtostr(b[3], 24, oy) + "}";
      g_skia.emitBound(d.target, "pan", s);
    }
    char b[4][24];
    std::string m = std::string("{\"phase\":\"move\",\"x\":") +
                    g_ascii_dtostr(b[0], 24, px) +
                    ",\"y\":" + g_ascii_dtostr(b[1], 24, py) +
                    ",\"dx\":" + g_ascii_dtostr(b[2], 24, ox) +
                    ",\"dy\":" + g_ascii_dtostr(b[3], 24, oy) + "}";
    g_skia.emitBound(d.target, "pan", m);
    return;
  }
  if (d.mode == 3) {
    float lx = 0, ly = 0;
    g_skia.tree_.pointInNode(d.target, (float)px, (float)py, lx, ly);
    float v = g_skia.tree_.sliderSetAt(d.target, lx);
    char b1[24], b2[24], buf[160];
    snprintf(buf, sizeof(buf),
             "{\"progress\":%s,\"text\":\"%s\",\"composing\":false}",
             g_ascii_dtostr(b1, sizeof(b1), (double)v),
             g_ascii_dtostr(b2, sizeof(b2), (double)v));
    g_skia.emitBound(d.target, "input", buf);
    gtk_widget_queue_draw(g_skia.area_);
    return;
  }
  // Scroll por arrastre (touch-style): el offset del gesto se resta —
  // arrastrar hacia arriba baja el contenido (scrollY crece).
  float incX = (float)ox - d.lx, incY = (float)oy - d.ly;
  d.lx = (float)ox;
  d.ly = (float)oy;
  gint64 now = g_get_monotonic_time();
  double dt = (now - d.lastT) / 1e6;
  d.lastT = now;
  if (dt > 0) {
    // EMA de velocidad para el fling (px/s).
    float ivx = -incX / (float)dt, ivy = -incY / (float)dt;
    d.vx = d.vx * 0.5f + ivx * 0.5f;
    d.vy = d.vy * 0.5f + ivy * 0.5f;
  }
  bool moved = g_skia.tree_.scrollBy(d.target, -incX, -incY);
  if (getenv("ELUR_DEBUG"))
    g_warning("[drag:skia] upd inc=%.0f,%.0f moved=%d maxY=%.0f", incX, incY,
              moved, g_skia.tree_.maxScrollY(d.target));
  if (moved) {
    d.consumed = true;
    g_skia.emitScrollState(d.target);
    gtk_widget_queue_draw(g_skia.area_);
  }
}

gboolean skiaFlingTick(GtkWidget *, GdkFrameClock *clock, gpointer) {
  gint64 now = gdk_frame_clock_get_frame_time(clock);
  double dt = (now - g_skia.flingT_) / 1e6;
  g_skia.flingT_ = now;
  if (dt <= 0 || dt > 0.1)
    dt = 0.016;
  // Fricción exponencial (~OverScroller/DecelerateInterpolator).
  float k = (float)std::exp(-4.0 * dt);
  g_skia.flingVx_ *= k;
  g_skia.flingVy_ *= k;
  if (std::fabs(g_skia.flingVx_) < 12 && std::fabs(g_skia.flingVy_) < 12) {
    g_skia.flingNode_ = 0;
    return G_SOURCE_REMOVE;
  }
  if (!g_skia.tree_.scrollBy(g_skia.flingNode_, g_skia.flingVx_ * (float)dt,
                             g_skia.flingVy_ * (float)dt)) {
    g_skia.flingNode_ = 0; // topó el límite — termina
    return G_SOURCE_REMOVE;
  }
  g_skia.emitScrollState(g_skia.flingNode_);
  gtk_widget_queue_draw(g_skia.area_);
  return G_SOURCE_CONTINUE;
}

void skiaDragEnd(GtkGestureDrag *, double ox, double oy, gpointer) {
  auto &d = g_skia.drag_;
  if (d.mode == 2 && d.panStarted) {
    char b[4][24];
    std::string s = std::string("{\"phase\":\"end\",\"x\":") +
                    g_ascii_dtostr(b[0], 24, d.ox0 + ox) +
                    ",\"y\":" + g_ascii_dtostr(b[1], 24, d.oy0 + oy) +
                    ",\"dx\":" + g_ascii_dtostr(b[2], 24, ox) +
                    ",\"dy\":" + g_ascii_dtostr(b[3], 24, oy) + "}";
    g_skia.emitBound(d.target, "pan", s);
  } else if (d.mode == 1) {
    // Fling si queda velocidad al soltar (umbral ~ OverScroller).
    float v = std::hypot(d.vx, d.vy);
    if (v > 120.f && d.target) {
      g_skia.flingNode_ = d.target;
      g_skia.flingVx_ = d.vx;
      g_skia.flingVy_ = d.vy;
      g_skia.flingT_ = g_get_monotonic_time();
      gtk_widget_add_tick_callback(g_skia.area_, skiaFlingTick, nullptr,
                                   nullptr);
    }
  }
  d.mode = 0;
  d.target = 0;
}

void skiaDragCancel(GtkGestureDrag *, GdkEventSequence *, gpointer) {
  auto &d = g_skia.drag_;
  if (d.mode == 2 && d.panStarted) {
    // GTK emite cancel y luego end: cancel cierra el pan (end ignora).
    char b[4][24];
    std::string s = std::string("{\"phase\":\"end\",\"x\":") +
                    g_ascii_dtostr(b[0], 24, d.ox0 + d.lx) +
                    ",\"y\":" + g_ascii_dtostr(b[1], 24, d.oy0 + d.ly) +
                    ",\"dx\":" + g_ascii_dtostr(b[2], 24, (double)d.lx) +
                    ",\"dy\":" + g_ascii_dtostr(b[3], 24, (double)d.ly) + "}";
    g_skia.emitBound(d.target, "pan", s);
  }
  d.mode = 0;
  d.target = 0;
}

void skiaLongPressed(GtkGestureLongPress *g, double x, double y, gpointer) {
  int id = g_skia.tree_.hitTest((float)x, (float)y, "longPress");
  if (!id)
    return;
  g_skia.drag_.consumed = true; // el release posterior no es press
  gtk_gesture_set_state(GTK_GESTURE(g), GTK_EVENT_SEQUENCE_CLAIMED);
  g_skia.emitBound(id, "longPress", xyJson(x, y));
}

gboolean skiaWheelScroll(GtkEventControllerScroll *c, double dx, double dy,
                         gpointer) {
  GdkEvent *ev =
      gtk_event_controller_get_current_event(GTK_EVENT_CONTROLLER(c));
  if (!ev)
    return FALSE;
  double px = 0, py = 0;
  gdk_event_get_position(ev, &px, &py);
  int id = g_skia.tree_.scrollableAt((float)px, (float)py);
  if (!id)
    return FALSE;
  // Unidad GdkScroll = detent de rueda ≈ 3 líneas del widget (GTK usa
  // ~potencia de 2 del unit; 40px/detent = ~3×13px de línea GTK).
  g_skia.stopFling();
  if (g_skia.tree_.scrollBy(id, (float)dx * 40.f, (float)dy * 40.f)) {
    g_skia.emitScrollState(id);
    gtk_widget_queue_draw(g_skia.area_);
  }
  return TRUE;
}

} // namespace

void SkiaApplicator::init(GtkWidget *surface, const HostOptions &opts,
                          HostCallbacks cb) {
  area_ = surface;
  cb_ = std::move(cb);
  bundleDir_ = opts.bundleDir;
  if (const char *d = getenv("ELUR_BUNDLE_DIR"))
    bundleDir_ = d; // escape de depuración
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

  // Intrínsecos de switch/slider medidos de widgets GTK reales
  // (unrealized — measure resuelve estilo sin realization). Paridad
  // exacta con lo que el carril views informa, sin constantes.
  {
    GtkWidget *sw = gtk_switch_new();
    GtkWidget *sl = gtk_scale_new(GTK_ORIENTATION_HORIZONTAL, nullptr);
    int mn, nw, nh;
    gtk_widget_measure(sw, GTK_ORIENTATION_HORIZONTAL, -1, &mn, &nw, nullptr,
                       nullptr);
    gtk_widget_measure(sw, GTK_ORIENTATION_VERTICAL, -1, &mn, &nh, nullptr,
                       nullptr);
    int lw, lh;
    gtk_widget_measure(sl, GTK_ORIENTATION_HORIZONTAL, -1, &mn, &lw, nullptr,
                       nullptr);
    gtk_widget_measure(sl, GTK_ORIENTATION_VERTICAL, -1, &mn, &lh, nullptr,
                       nullptr);
    tree_.setIntrinsics((float)nw, (float)nh, (float)lw, (float)lh);
    // Widgets toplevel = floating ref: sink antes del unref.
    g_object_ref_sink(sw);
    g_object_unref(sw);
    g_object_ref_sink(sl);
    g_object_unref(sl);
  }

  gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(area_), skiaDrawFunc, nullptr,
                                 nullptr);
  GtkGesture *g = gtk_gesture_click_new();
  gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(g), 0);
  g_signal_connect(g, "released", G_CALLBACK(skiaPressReleased), nullptr);
  gtk_widget_add_controller(area_, GTK_EVENT_CONTROLLER(g));
  GtkGesture *dg = gtk_gesture_drag_new();
  g_signal_connect(dg, "drag-begin", G_CALLBACK(skiaDragBegin), nullptr);
  g_signal_connect(dg, "drag-update", G_CALLBACK(skiaDragUpdate), nullptr);
  g_signal_connect(dg, "drag-end", G_CALLBACK(skiaDragEnd), nullptr);
  g_signal_connect(dg, "cancel", G_CALLBACK(skiaDragCancel), nullptr);
  gtk_widget_add_controller(area_, GTK_EVENT_CONTROLLER(dg));
  GtkGesture *lp = gtk_gesture_long_press_new();
  g_signal_connect(lp, "pressed", G_CALLBACK(skiaLongPressed), nullptr);
  gtk_widget_add_controller(area_, GTK_EVENT_CONTROLLER(lp));
  GtkEventController *wh =
      gtk_event_controller_scroll_new(GTK_EVENT_CONTROLLER_SCROLL_BOTH_AXES);
  g_signal_connect(wh, "scroll", G_CALLBACK(skiaWheelScroll), nullptr);
  gtk_widget_add_controller(area_, wh);

  a11y_.init(area_, &tree_);
  yoga::init();
  yoga::setMeasureHook(
      [](int id, float w, int wMode, float h, int hMode, float &ow, float &oh) {
        g_skia.tree_.measure(id, w, wMode, h, hMode, ow, oh);
      });
  yoga::setBaselineHook(
      [](int id, float w, float h) { return g_skia.tree_.baseline(id, w, h); });
}

void SkiaApplicator::shutdown() {
  a11y_.shutdown();
  if (imgCanc_)
    g_cancellable_cancel(imgCanc_);
  // Las respuestas canceladas llegan igualmente al finish — el
  // shutdown no puede desregistrar callbacks de libsoup ya armados,
  // así que las estructuras sobreviven hasta el cierre del proceso
  // (paridad con el carril views, que tampoco drena en shutdown).
  if (soup_)
    soup_session_abort(soup_);
  yoga::shutdown();
}

void SkiaApplicator::stopFling() { flingNode_ = 0; }

// image src local → GdkTexture (loaders GTK4: PNG/JPEG/WebP) →
// píxeles RGBA-premul → SkImage raster. Remoto/data: queda al
// pipeline ImageService (fase 2 — warn explícito, nunca silencio).
// Cotas del pipeline de imagen — mismas constantes que el carril
// views (ADR-0071): fetch deduplicado por src, cache LRU acotado por
// bytes, entrega sin cachear cuando la presión live supera el
// presupuesto. Decode siempre por loaders GTK4 (la lib no enlaza
// SkCodec) → RGBA premul → bitmap inmutable.
static constexpr int IMG_MAX_BYTES = 16 * 1024 * 1024;
static constexpr long IMG_MAX_CACHE = 16L * 1024 * 1024;
static constexpr long IMG_MAX_LIVE = 64L * 1024 * 1024;
static constexpr int IMG_MAX_WAITERS = 64;

static sk_sp<SkImage> texToImage(GdkTexture *tex) {
  GdkTextureDownloader *dl = gdk_texture_downloader_new(tex);
  gdk_texture_downloader_set_format(dl, GDK_MEMORY_R8G8B8A8_PREMULTIPLIED);
  gsize stride = 0;
  GBytes *bytes = gdk_texture_downloader_download_bytes(dl, &stride);
  gdk_texture_downloader_free(dl);
  int w = gdk_texture_get_width(tex), h = gdk_texture_get_height(tex);
  if (!bytes)
    return nullptr;
  gsize len = 0;
  const void *px = g_bytes_get_data(bytes, &len);
  SkImageInfo info =
      SkImageInfo::Make(w, h, kRGBA_8888_SkColorType, kPremul_SkAlphaType);
  // El bitmap posee su buffer (allocPixels copia por filas — respeta
  // el stride del downloader) — asImage comparte sin depender de
  // SkImages.h ni de la vida del GBytes.
  SkBitmap bmp;
  bmp.allocPixels(info);
  if (getenv("ELUR_DEBUG"))
    g_warning("[image:skia] texToImage %dx%d stride=%zu len=%zu need=%zu", w, h,
              stride, len, (size_t)h * stride);
  if (stride && (size_t)len >= (size_t)h * stride) {
    for (int r = 0; r < h; r++)
      memcpy((char *)bmp.getPixels() + r * bmp.rowBytes(),
             (const char *)px + r * stride, (size_t)w * 4);
  } else {
    bmp.eraseColor(SK_ColorTRANSPARENT);
  }
  bmp.setImmutable();
  g_bytes_unref(bytes);
  return bmp.asImage();
}

void SkiaApplicator::imgDropWaiter(int nodeId) {
  for (auto &kv : imgInFlight_)
    kv.second.erase(std::remove(kv.second.begin(), kv.second.end(), nodeId),
                    kv.second.end());
}

void SkiaApplicator::imgDeliver(const std::string &src, sk_sp<SkImage> img,
                                int bytes) {
  std::vector<int> waiters;
  auto it = imgInFlight_.find(src);
  if (it != imgInFlight_.end()) {
    waiters = std::move(it->second);
    imgInFlight_.erase(it);
  }
  if (img && imgLiveBytes_ <= IMG_MAX_LIVE) {
    auto old = imgCache_.find(src);
    if (old != imgCache_.end()) {
      imgCacheBytes_ -= old->second.bytes;
      imgLru_.erase(old->second.lru);
      imgCache_.erase(old);
    }
    ImgEnt e;
    e.img = img; // copia — los waiters de abajo reciben el mismo sk_sp
    e.bytes = bytes;
    imgLru_.push_front(src);
    e.lru = imgLru_.begin();
    imgCache_[src] = e;
    imgCacheBytes_ += bytes;
    while (imgCacheBytes_ > IMG_MAX_CACHE && !imgLru_.empty()) {
      const std::string &k = imgLru_.back();
      auto eit = imgCache_.find(k);
      if (eit != imgCache_.end()) {
        imgCacheBytes_ -= eit->second.bytes;
        imgCache_.erase(eit);
      }
      imgLru_.pop_back();
    }
  }
  for (int id : waiters) {
    auto si = imgSrc_.find(id);
    if (si == imgSrc_.end() || si->second != src) {
      if (getenv("ELUR_DEBUG"))
        g_warning("[image:skia]   waiter %d caducó (src=%s)", id,
                  si == imgSrc_.end() ? "-" : si->second.c_str());
      continue; // rebind/delete supersede — el waiter caducó
    }
    auto ni = tree_.nodes.find(id);
    if (ni == tree_.nodes.end())
      continue;
    if (getenv("ELUR_DEBUG"))
      g_warning("[image:skia]   aplica id=%d type=%s hasRect=%d %gx%g", id,
                ni->second.type.c_str(), (int)ni->second.hasRect, ni->second.rw,
                ni->second.rh);
    imgLiveBytes_ -= imgBytes_[id];
    imgBytes_[id] = img ? bytes : 0;
    imgLiveBytes_ += imgBytes_[id];
    tree_.setImage(id, img);
    yoga::nodeSetText(id); // el natural de la imagen remide la hoja
    relayout();
    gtk_widget_queue_draw(area_);
  }
}

struct SkiaImgFetch {
  std::string src;
  SoupMessage *msg;
};

static void skiaOnImgFetched(GObject *, GAsyncResult *res, gpointer d) {
  SkiaImgFetch *c = static_cast<SkiaImgFetch *>(d);
  GError *err = nullptr;
  GBytes *body = soup_session_send_and_read_finish(g_skia.soup_, res, &err);
  sk_sp<SkImage> img;
  int bytes = 0;
  if (!err && body && g_bytes_get_size(body) <= (gsize)IMG_MAX_BYTES &&
      soup_message_get_status(c->msg) == SOUP_STATUS_OK) {
    GdkTexture *tex = gdk_texture_new_from_bytes(body, nullptr);
    if (tex) {
      img = texToImage(tex);
      bytes = gdk_texture_get_width(tex) * gdk_texture_get_height(tex) * 4;
      g_object_unref(tex);
    } else if (getenv("ELUR_DEBUG"))
      g_warning("[image:skia] decode falló");
  } else if (getenv("ELUR_DEBUG"))
    g_warning("[image:skia] fetch falló: %s (status %u) %s",
              err ? err->message : "?", soup_message_get_status(c->msg),
              c->src.c_str());
  if (getenv("ELUR_DEBUG"))
    g_warning("[image:skia] deliver %s img=%d bytes=%d", c->src.c_str(),
              img != nullptr, bytes);
  g_skia.imgDeliver(c->src, img, bytes);
  if (body)
    g_bytes_unref(body);
  if (err)
    g_error_free(err);
  g_object_unref(c->msg);
  delete c;
}

void SkiaApplicator::loadImage(int id, const std::string &src) {
  auto si = imgSrc_.find(id);
  const std::string prev = si == imgSrc_.end() ? "" : si->second;
  if (getenv("ELUR_DEBUG"))
    g_warning("[image:skia] loadImage id=%d prev=%s src=%s", id, prev.c_str(),
              src.c_str());
  if (prev == src)
    return;
  // Rebind: supersede — fuera de waiters previos y descuenta lo que
  // el nodo retenía del src anterior.
  imgDropWaiter(id);
  imgLiveBytes_ -= imgBytes_[id];
  imgBytes_[id] = 0;
  imgSrc_[id] = src;
  tree_.setImage(id, nullptr);
  if (src.empty())
    return;

  if (src.rfind("data:", 0) == 0) {
    // Estimación previa (3B/4chars base64): un data: enorme se
    // rechaza sin decodificar un byte (ADR-0071).
    size_t comma = src.find(',');
    long est = comma == std::string::npos
                   ? 0
                   : (long)((src.size() - comma - 1) * 3 / 4);
    if (est > 0 && est <= IMG_MAX_BYTES) {
      gsize outLen = 0;
      guchar *raw = g_base64_decode(src.c_str() + comma + 1, &outLen);
      if (raw && outLen <= (gsize)IMG_MAX_BYTES) {
        GBytes *gb = g_bytes_new_take(raw, outLen);
        GdkTexture *tex = gdk_texture_new_from_bytes(gb, nullptr);
        g_bytes_unref(gb);
        if (tex) {
          sk_sp<SkImage> img = texToImage(tex);
          int bytes =
              gdk_texture_get_width(tex) * gdk_texture_get_height(tex) * 4;
          g_object_unref(tex);
          imgBytes_[id] = bytes;
          imgLiveBytes_ += bytes;
          tree_.setImage(id, img);
          yoga::nodeSetText(id);
          relayout();
          gtk_widget_queue_draw(area_);
          return;
        }
        g_warning("[image:skia] data: decode falló");
      } else {
        g_free(raw);
      }
    } else if (est > IMG_MAX_BYTES && getenv("ELUR_DEBUG"))
      g_warning("[image:skia] data: over %dB", IMG_MAX_BYTES);
    return;
  }

  if (src.rfind("http", 0) == 0) {
    auto ci = imgCache_.find(src);
    if (ci != imgCache_.end()) {
      imgLru_.splice(imgLru_.begin(), imgLru_, ci->second.lru);
      imgBytes_[id] = ci->second.bytes;
      imgLiveBytes_ += ci->second.bytes;
      tree_.setImage(id, ci->second.img);
      yoga::nodeSetText(id);
      relayout();
      gtk_widget_queue_draw(area_);
      return;
    }
    auto &waiters = imgInFlight_[src];
    for (int wid : waiters)
      if (wid == id)
        return;
    if ((int)waiters.size() >= IMG_MAX_WAITERS)
      return; // overflow — el próximo bind reintenta
    waiters.push_back(id);
    if (waiters.size() > 1)
      return; // fetch ya en vuelo para este src
    if (!soup_)
      soup_ = soup_session_new();
    if (!imgCanc_)
      imgCanc_ = g_cancellable_new();
    SoupMessage *msg = soup_message_new("GET", src.c_str());
    if (!msg) {
      waiters.pop_back();
      imgDeliver(src, nullptr, 0);
      return;
    }
    auto *ctx = new SkiaImgFetch{src, msg};
    soup_session_send_and_read_async(soup_, msg, G_PRIORITY_DEFAULT, imgCanc_,
                                     skiaOnImgFetched, ctx);
    return;
  }

  // Local: CWD-relativo — paridad exacta con gtk_picture_set_filename
  // del carril views (en Android el mismo src es asset del bundle).
  GFile *f = g_file_new_for_path(src.c_str());
  GdkTexture *tex = gdk_texture_new_from_file(f, nullptr);
  g_object_unref(f);
  if (!tex) {
    warnOnce(unknownProps_, "image", src);
    return;
  }
  sk_sp<SkImage> img = texToImage(tex);
  int bytes = gdk_texture_get_width(tex) * gdk_texture_get_height(tex) * 4;
  g_object_unref(tex);
  if (!img) {
    warnOnce(unknownProps_, "image", "download falló: " + src);
    return;
  }
  imgBytes_[id] = bytes;
  imgLiveBytes_ += bytes;
  tree_.setImage(id, img);
  yoga::nodeSetText(id); // el natural de la imagen remide la hoja
  relayout();
  gtk_widget_queue_draw(area_);
}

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
      a11y_.add(id);
      yoga::nodeCreate(id, type);
      // Tipos del vocabulario fuera del set pintado en fase 0-1.
      static const std::unordered_set<std::string> known = {
          "view",       "column", "row",         "text",  "button",
          "image",      "scroll", "scroll-view", "shell", "screen",
          "text-input", "switch", "slider"};
      if (!known.count(type))
        warnOnce(unknownTypes_, "tipo", type);
    } else if (name == "update-text") {
      tree_.updateText(id, jsGetStr(ctx, op, "value"));
      a11y_.textChanged(id);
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
          if (ks == "as")
            a11y_.applyAs(id, jsStr(ctx, val));
          if (ks == "src") {
            auto ni = tree_.nodes.find(id);
            if (ni != tree_.nodes.end() && ni->second.type == "image")
              loadImage(id, jsStr(ctx, val));
          }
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
      a11y_.childUnlinked(childId); // reparent: REMOVED del padre previo
      tree_.insertChild(parentId, childId, index);
      a11y_.childLinked(childId);
      yoga::nodeInsert(parentId, childId, index);
    } else if (name == "remove-child") {
      int parentId = jsInt(ctx, op, "parentId");
      int childId = jsInt(ctx, op, "childId");
      a11y_.childUnlinked(childId); // REMOVED con el padre aún intacto
      tree_.removeChild(parentId, childId);
      yoga::nodeRemove(parentId, childId);
    } else if (name == "move-child") {
      int parentId = jsInt(ctx, op, "parentId");
      int childId = jsInt(ctx, op, "childId");
      int index = jsInt(ctx, op, "index");
      tree_.moveChild(parentId, childId, index);
      a11y_.childLinked(childId);
      yoga::nodeMove(parentId, childId, index);
    } else if (name == "delete-node") {
      imgDropWaiter(id);
      imgLiveBytes_ -= imgBytes_[id];
      imgBytes_.erase(id);
      imgSrc_.erase(id);
      a11y_.remove(id); // antes de deleteNode — el subárbol aún intacto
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
    } else if (name == "update-semantics") {
      // Fase 2: materializa en el árbol AT-SPI virtual — mismo
      // vocabulario que el carril views (ADR-0117).
      JSValue sem = jsGet(ctx, op, "semantics");
      JSPropertyEnum *tab = nullptr;
      uint32_t cnt = 0;
      if (JS_GetOwnPropertyNames(ctx, &tab, &cnt, sem,
                                 JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
        for (uint32_t k = 0; k < cnt; k++) {
          JSValue kv = JS_GetProperty(ctx, sem, tab[k].atom);
          JSValue kk = JS_AtomToValue(ctx, tab[k].atom);
          std::string key = jsStr(ctx, kk);
          bool isNull = JS_IsNull(kv) || JS_IsUndefined(kv);
          double num = 0;
          JS_ToFloat64(ctx, &num, kv);
          a11y_.apply(id, key, isNull, jsStr(ctx, kv), num, JS_ToBool(ctx, kv));
          JS_FreeValue(ctx, kv);
          JS_FreeValue(ctx, kk);
        }
        JS_FreePropertyEnum(ctx, tab, cnt);
      }
      JS_FreeValue(ctx, sem);
    } else {
      // nav-*/platform-view/list-*/layout — fases posteriores del
      // carril Skia; warn-once explícito.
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
