// elur_applicator.cpp — ver header.
//
// Pendiente declarado (warn-once por op/clave, nunca silencio):
// delegado `layout`, flushBinary, uiWorklet.

#include "elur_applicator.h"
#include "elur_clip.h"
#include "elur_fonts.h"
#include "elur_js.h"
#include "elur_layout_host.h"
#include <algorithm>
#include <cctype>
#include <cinttypes>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>

namespace elur {

Applicator g_app;

namespace {

gint64 nowMs() { return hostNowMs(); }

std::string nodeClass(int id) { return "elur-n" + std::to_string(id); }

// Swipe-back (ADR-0013 §6) — definidos junto al resto de la maquinaria
// nav-*; el gesto se engancha en createNode (tipo shell).
void swipeDragBegin(GtkGestureDrag *, gdouble, gdouble, gpointer);
void swipeDragUpdate(GtkGestureDrag *, gdouble, gdouble, gpointer);
void swipeDragEnd(GtkGestureDrag *, gdouble, gdouble, gpointer);
void swipeDragCancel(GtkGesture *, GdkEventSequence *, gpointer);

// JSON-escape mínimo para strings dentro de `data` del envelope —
// UTF-8 pasa tal cual; solo comillas, backslash y control <0x20.
std::string jsonEscape(const std::string &s) {
  std::string d;
  d.reserve(s.size() + 8);
  for (unsigned char c : s) {
    if (c == '"' || c == '\\') {
      d += '\\';
      d += (char)c;
    } else if (c == '\n')
      d += "\\n";
    else if (c == '\t')
      d += "\\t";
    else if (c == '\r')
      d += "\\r";
    else if (c < 0x20) {
      char b[8];
      snprintf(b, 8, "\\u%04x", c);
      d += b;
    } else
      d += (char)c;
  }
  return d;
}

} // namespace

static void onInsertText(GtkEditable *, gchar *, gint, gint *, gpointer);
static void onCanvasDraw(GtkDrawingArea *, cairo_t *, int, int, gpointer);

GtkWidget *Applicator::makeWidget(const std::string &type, AppNode &n) {
  GtkWidget *w;
  if (type == "text") {
    w = gtk_label_new("");
    gtk_label_set_wrap(GTK_LABEL(w), TRUE);
    gtk_label_set_wrap_mode(GTK_LABEL(w), PANGO_WRAP_WORD_CHAR);
    gtk_label_set_xalign(GTK_LABEL(w), 0.f);
    gtk_label_set_yalign(GTK_LABEL(w), 0.f);
  } else if (type == "button") {
    w = gtk_button_new();
  } else if (type == "scroll-view" || type == "scroll") {
    w = gtk_scrolled_window_new();
    // Scrollbars = cromo del host (ADR-0159) — policy automatic.
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(w), GTK_POLICY_AUTOMATIC,
                                   GTK_POLICY_AUTOMATIC);
    GtkWidget *inner = gtk_fixed_new();
    gtk_widget_add_css_class(inner, "elur-node");
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(w), inner);
    n.inner = inner;
  } else if (type == "text-input") {
    w = gtk_entry_new();
    // maxlength UTF-16: enforce en onInsertText (siempre conectado —
    // early-return si maxLenU16==0).
    g_signal_connect(w, "insert-text", G_CALLBACK(onInsertText),
                     GINT_TO_POINTER(n.id));
  } else if (type == "image") {
    w = gtk_picture_new();
    gtk_picture_set_content_fit(GTK_PICTURE(w), GTK_CONTENT_FIT_COVER);
  } else if (type == "canvas") {
    w = gtk_drawing_area_new();
    gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(w), onCanvasDraw,
                                   GINT_TO_POINTER(n.id), nullptr);
  } else if (type == "switch") {
    w = gtk_switch_new();
  } else if (type == "slider") {
    w = gtk_scale_new_with_range(GTK_ORIENTATION_HORIZONTAL, 0, 100, 1);
  } else if (type == "shell") {
    // shell = viewport de pantallas: ElurClip reporta la caja Yoga al
    // padre en vez de la unión de hijos — durante una nav-* la entrante
    // queda a ±W dentro y un GtkFixed inflaría la ventana entera
    // (natural = unión de hijos → grow). Los hijos viven en su fixed
    // interno (n.inner); el overflow:hidden recorta el off-canvas.
    w = elur_clip_new();
    gtk_widget_set_overflow(w, GTK_OVERFLOW_HIDDEN);
    GtkWidget *inner = gtk_fixed_new();
    gtk_widget_add_css_class(inner, "elur-node");
    elur_clip_set_child(ELUR_CLIP(w), inner);
    n.inner = inner;
    // Swipe-back por edge-drag (ADR-0013 §6): fase CAPTURE para ganar
    // al scroll hijo en los primeros 24px; fuera de zona el gesto cede
    // el sequence (DENIED en drag-begin) y el hijo lo reclama.
    GtkGesture *swipe = gtk_gesture_drag_new();
    gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(swipe), 0);
    gtk_event_controller_set_propagation_phase(GTK_EVENT_CONTROLLER(swipe),
                                               GTK_PHASE_CAPTURE);
    g_signal_connect(swipe, "drag-begin", G_CALLBACK(swipeDragBegin), inner);
    g_signal_connect(swipe, "drag-update", G_CALLBACK(swipeDragUpdate), inner);
    g_signal_connect(swipe, "drag-end", G_CALLBACK(swipeDragEnd), inner);
    g_signal_connect(swipe, "cancel", G_CALLBACK(swipeDragCancel), inner);
    gtk_widget_add_controller(inner, GTK_EVENT_CONTROLLER(swipe));
  } else {
    w = gtk_fixed_new();
    // view/row/column/list — contenedores estructurales (list sin cap
    // nativa emite hijos por path JS).
    if (type != "view" && type != "row" && type != "column" && type != "list")
      warnOnce(unknownTypes_, "type", type);
  }
  // Cromo de tema neutralizado por widget (ADR-0125 — la lección del
  // Material button): la clase .elur-node pone padding/min a 0; el
  // aspecto sale del estilo Elur, no del tema Adwaita.
  gtk_widget_add_css_class(w, "elur-node");
  gtk_widget_add_css_class(w, nodeClass(n.id).c_str());
  return w;
}

// ── Canvas draw-list (ADR-0020) sobre Cairo (GtkDrawingArea) ───────
static bool parseCairoColor(const std::string &raw, double &r, double &g,
                            double &b, double &a) {
  std::string s = raw;
  while (!s.empty() && std::isspace((unsigned char)s.front())) s.erase(s.begin());
  while (!s.empty() && std::isspace((unsigned char)s.back())) s.pop_back();
  if (s.empty()) return false;
  a = 1.0;
  if (s[0] == '#') {
    std::string h = s.substr(1);
    auto hex2 = [](const std::string &str, size_t off) -> int {
      return std::stoi(str.substr(off, 2), nullptr, 16);
    };
    try {
      if (h.size() == 3) {
        r = std::stoi(std::string(2, h[0]), nullptr, 16) / 255.0;
        g = std::stoi(std::string(2, h[1]), nullptr, 16) / 255.0;
        b = std::stoi(std::string(2, h[2]), nullptr, 16) / 255.0;
        return true;
      }
      if (h.size() == 6) {
        r = hex2(h, 0) / 255.0;
        g = hex2(h, 2) / 255.0;
        b = hex2(h, 4) / 255.0;
        return true;
      }
      if (h.size() == 8) {
        r = hex2(h, 0) / 255.0;
        g = hex2(h, 2) / 255.0;
        b = hex2(h, 4) / 255.0;
        a = hex2(h, 6) / 255.0;
        return true;
      }
    } catch (...) {
      return false;
    }
    return false;
  }
  if (s.rfind("rgba(", 0) == 0 || s.rfind("rgb(", 0) == 0) {
    size_t lp = s.find('(');
    size_t rp = s.rfind(')');
    if (lp == std::string::npos || rp == std::string::npos || rp <= lp) return false;
    std::string inner = s.substr(lp + 1, rp - lp - 1);
    double vals[4] = {0, 0, 0, 1};
    int idx = 0;
    size_t start = 0;
    while (idx < 4 && start < inner.size()) {
      size_t comma = inner.find(',', start);
      std::string tok = inner.substr(start, comma == std::string::npos ? std::string::npos : comma - start);
      try { vals[idx++] = std::stod(tok); } catch (...) { return false; }
      if (comma == std::string::npos) break;
      start = comma + 1;
    }
    if (idx < 3) return false;
    r = std::clamp(vals[0] / 255.0, 0.0, 1.0);
    g = std::clamp(vals[1] / 255.0, 0.0, 1.0);
    b = std::clamp(vals[2] / 255.0, 0.0, 1.0);
    a = idx >= 4 ? std::clamp(vals[3], 0.0, 1.0) : 1.0;
    return true;
  }
  if (s == "white") { r = g = b = 1.0; return true; }
  if (s == "black") { r = g = b = 0.0; return true; }
  if (s == "transparent") { r = g = b = a = 0.0; return true; }
  return false;
}

static void addSvgArcToCairo(cairo_t *cr, double x1, double y1, double rx,
                             double ry, double phiDeg, int largeArc, int sweep,
                             double x2, double y2) {
  rx = std::fabs(rx);
  ry = std::fabs(ry);
  if (rx < 1e-6 || ry < 1e-6 || (std::fabs(x1 - x2) < 1e-6 && std::fabs(y1 - y2) < 1e-6)) {
    cairo_line_to(cr, x2, y2);
    return;
  }
  const double pi = 3.14159265358979323846;
  double phi = phiDeg * pi / 180.0;
  double cp = std::cos(phi), sp = std::sin(phi);
  double dx2 = (x1 - x2) / 2.0, dy2 = (y1 - y2) / 2.0;
  double x1p = cp * dx2 + sp * dy2;
  double y1p = -sp * dx2 + cp * dy2;
  double lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1.0) {
    double sl = std::sqrt(lambda);
    rx *= sl;
    ry *= sl;
  }
  double num = std::max(0.0, rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p);
  double den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  double coef = (den > 1e-12 ? std::sqrt(num / den) : 0.0) * (largeArc == sweep ? -1.0 : 1.0);
  double cxp = coef * (rx * y1p / ry);
  double cyp = coef * (-ry * x1p / rx);
  double cx = cp * cxp - sp * cyp + (x1 + x2) / 2.0;
  double cy = sp * cxp + cp * cyp + (y1 + y2) / 2.0;
  auto angle = [](double ux, double uy, double vx, double vy) -> double {
    double dot = ux * vx + uy * vy;
    double len = std::sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy));
    double c = len > 1e-12 ? std::clamp(dot / len, -1.0, 1.0) : 1.0;
    double a = std::acos(c);
    return (ux * vy - uy * vx < 0.0) ? -a : a;
  };
  double ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry;
  double vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry;
  double th1 = angle(1.0, 0.0, ux, uy);
  double dth = angle(ux, uy, vx, vy);
  if (!sweep && dth > 0) dth -= 2.0 * pi;
  if (sweep && dth < 0) dth += 2.0 * pi;
  int segs = std::max(1, (int)std::ceil(std::fabs(dth) / (pi / 4.0)));
  double delta = dth / segs;
  for (int i = 0; i < segs; i++) {
    double t1 = th1 + i * delta;
    double t2 = t1 + delta;
    double alpha = (4.0 / 3.0) * std::tan(delta / 4.0);
    double cos1 = std::cos(t1), sin1 = std::sin(t1);
    double cos2 = std::cos(t2), sin2 = std::sin(t2);
    auto mapPt = [&](double px, double py, double &ox, double &oy) {
      ox = cx + cp * (rx * px) - sp * (ry * py);
      oy = cy + sp * (rx * px) + cp * (ry * py);
    };
    double c1x, c1y, c2x, c2y, ex, ey;
    mapPt(cos1 - alpha * sin1, sin1 + alpha * cos1, c1x, c1y);
    mapPt(cos2 + alpha * sin2, sin2 - alpha * cos2, c2x, c2y);
    mapPt(cos2, sin2, ex, ey);
    cairo_curve_to(cr, c1x, c1y, c2x, c2y, ex, ey);
  }
}

static void traceSvgPathCairo(cairo_t *cr, const std::string &d) {
  size_t i = 0, n = d.size();
  auto skip = [&]() {
    while (i < n && (std::isspace((unsigned char)d[i]) || d[i] == ',')) i++;
  };
  auto readNum = [&](double &out) -> bool {
    skip();
    if (i >= n) return false;
    const char *start = d.c_str() + i;
    char *end = nullptr;
    out = std::strtod(start, &end);
    if (end == start) return false;
    i = (size_t)(end - d.c_str());
    return true;
  };
  auto readFlag = [&](int &out) -> bool {
    skip();
    if (i >= n || (d[i] != '0' && d[i] != '1')) return false;
    out = d[i++] - '0';
    return true;
  };
  char cmd = 0;
  double cx = 0, cy = 0, sx = 0, sy = 0, prevC2x = 0, prevC2y = 0;
  char prevCmd = 0;
  while (i < n) {
    skip();
    if (i >= n) break;
    if (std::isalpha((unsigned char)d[i])) {
      cmd = d[i++];
    } else if (!cmd) {
      break;
    }
    bool rel = std::islower((unsigned char)cmd);
    char u = (char)std::toupper((unsigned char)cmd);
    if (u == 'M') {
      double x, y;
      if (!readNum(x) || !readNum(y)) break;
      if (rel) { x += cx; y += cy; }
      cairo_move_to(cr, x, y);
      cx = sx = x; cy = sy = y;
      cmd = rel ? 'l' : 'L';
    } else if (u == 'L') {
      double x, y;
      if (!readNum(x) || !readNum(y)) break;
      if (rel) { x += cx; y += cy; }
      cairo_line_to(cr, x, y);
      cx = x; cy = y;
    } else if (u == 'H') {
      double x;
      if (!readNum(x)) break;
      if (rel) x += cx;
      cairo_line_to(cr, x, cy);
      cx = x;
    } else if (u == 'V') {
      double y;
      if (!readNum(y)) break;
      if (rel) y += cy;
      cairo_line_to(cr, cx, y);
      cy = y;
    } else if (u == 'C') {
      double x1, y1, x2, y2, x, y;
      if (!readNum(x1) || !readNum(y1) || !readNum(x2) || !readNum(y2) || !readNum(x) || !readNum(y)) break;
      if (rel) { x1 += cx; y1 += cy; x2 += cx; y2 += cy; x += cx; y += cy; }
      cairo_curve_to(cr, x1, y1, x2, y2, x, y);
      prevC2x = x2; prevC2y = y2; cx = x; cy = y;
    } else if (u == 'S') {
      double x2, y2, x, y;
      if (!readNum(x2) || !readNum(y2) || !readNum(x) || !readNum(y)) break;
      double x1 = (prevCmd == 'C' || prevCmd == 'S') ? (2 * cx - prevC2x) : cx;
      double y1 = (prevCmd == 'C' || prevCmd == 'S') ? (2 * cy - prevC2y) : cy;
      if (rel) { x2 += cx; y2 += cy; x += cx; y += cy; }
      cairo_curve_to(cr, x1, y1, x2, y2, x, y);
      prevC2x = x2; prevC2y = y2; cx = x; cy = y;
    } else if (u == 'Q') {
      double qx, qy, x, y;
      if (!readNum(qx) || !readNum(qy) || !readNum(x) || !readNum(y)) break;
      if (rel) { qx += cx; qy += cy; x += cx; y += cy; }
      double c1x = cx + (2.0 / 3.0) * (qx - cx), c1y = cy + (2.0 / 3.0) * (qy - cy);
      double c2x = x + (2.0 / 3.0) * (qx - x), c2y = y + (2.0 / 3.0) * (qy - y);
      cairo_curve_to(cr, c1x, c1y, c2x, c2y, x, y);
      prevC2x = c2x; prevC2y = c2y; cx = x; cy = y;
    } else if (u == 'A') {
      double rx, ry, rot, x, y;
      int la, sw;
      if (!readNum(rx) || !readNum(ry) || !readNum(rot) || !readFlag(la) || !readFlag(sw) || !readNum(x) || !readNum(y)) break;
      if (rel) { x += cx; y += cy; }
      addSvgArcToCairo(cr, cx, cy, rx, ry, rot, la, sw, x, y);
      cx = x; cy = y;
    } else if (u == 'Z') {
      cairo_close_path(cr);
      cx = sx; cy = sy;
      cmd = 0;
    } else {
      break;
    }
    prevCmd = u;
  }
}

static void onCanvasDraw(GtkDrawingArea *, cairo_t *cr, int width, int height,
                         gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end()) return;
  const modules::Json &cmds = it->second.canvasDraw;
  if (cmds.kind != modules::Json::Arr) return;
  auto num = [](const modules::Json *j, double def) -> double {
    return (j && j->kind == modules::Json::Num) ? j->num : def;
  };
  auto str = [](const modules::Json *j) -> std::string {
    return (j && j->kind == modules::Json::Str) ? j->str : "";
  };
  for (const auto &c : cmds.arr) {
    if (c.kind != modules::Json::Obj) continue;
    std::string op = str(c.get("op"));
    if (op == "save") {
      cairo_save(cr);
    } else if (op == "restore") {
      cairo_restore(cr);
    } else if (op == "translate") {
      cairo_translate(cr, num(c.get("x"), 0), num(c.get("y"), 0));
    } else if (op == "rotate") {
      cairo_rotate(cr, num(c.get("deg"), 0) * 3.14159265358979323846 / 180.0);
    } else if (op == "scale") {
      double sx = num(c.get("x"), 1.0);
      double sy = c.get("y") ? num(c.get("y"), sx) : sx;
      cairo_scale(cr, sx, sy);
    } else if (op == "clear") {
      double r, g, b, a;
      if (parseCairoColor(str(c.get("color")), r, g, b, a)) {
        cairo_save(cr);
        cairo_set_source_rgba(cr, r, g, b, a);
        cairo_rectangle(cr, 0, 0, width, height);
        cairo_fill(cr);
        cairo_restore(cr);
      }
    } else if (op == "circle" || op == "arc") {
      double x = num(c.get("x"), 0), y = num(c.get("y"), 0), rad = num(c.get("r"), 0);
      double a0 = op == "arc" ? num(c.get("startAngle"), 0) : 0.0;
      double a1 = op == "arc" ? num(c.get("endAngle"), 2 * 3.14159265358979323846) : 2 * 3.14159265358979323846;
      cairo_new_sub_path(cr);
      cairo_arc(cr, x, y, rad, a0, a1);
      double r, g, b, a;
      if (parseCairoColor(str(c.get("fill")), r, g, b, a)) {
        cairo_set_source_rgba(cr, r, g, b, a);
        if (c.get("stroke")) cairo_fill_preserve(cr); else cairo_fill(cr);
      }
      if (parseCairoColor(str(c.get("stroke")), r, g, b, a)) {
        cairo_set_source_rgba(cr, r, g, b, a);
        cairo_set_line_width(cr, num(c.get("lineWidth"), 1.0));
        cairo_set_line_cap(cr, CAIRO_LINE_CAP_ROUND);
        cairo_stroke(cr);
      }
    } else if (op == "line") {
      double r, g, b, a;
      if (parseCairoColor(str(c.get("stroke")), r, g, b, a)) {
        cairo_move_to(cr, num(c.get("x1"), 0), num(c.get("y1"), 0));
        cairo_line_to(cr, num(c.get("x2"), 0), num(c.get("y2"), 0));
        cairo_set_source_rgba(cr, r, g, b, a);
        cairo_set_line_width(cr, num(c.get("lineWidth"), 1.0));
        cairo_set_line_cap(cr, CAIRO_LINE_CAP_ROUND);
        cairo_stroke(cr);
      }
    } else if (op == "path" || op == "svgPath") {
      std::string d = str(c.get("d"));
      if (d.empty()) continue;
      cairo_new_path(cr);
      traceSvgPathCairo(cr, d);
      double r, g, b, a;
      if (parseCairoColor(str(c.get("fill")), r, g, b, a)) {
        cairo_set_source_rgba(cr, r, g, b, a);
        if (c.get("stroke")) cairo_fill_preserve(cr); else cairo_fill(cr);
      }
      if (parseCairoColor(str(c.get("stroke")), r, g, b, a)) {
        cairo_set_source_rgba(cr, r, g, b, a);
        cairo_set_line_width(cr, num(c.get("lineWidth"), 1.0));
        cairo_set_line_cap(cr, CAIRO_LINE_CAP_ROUND);
        cairo_set_line_join(cr, CAIRO_LINE_JOIN_ROUND);
        cairo_stroke(cr);
      }
    }
  }
}

void Applicator::createNode(int id, const std::string &type) {
  AppNode n;
  n.id = id;
  n.type = type;
  n.bornCycle = applyCycle_;
  n.w = makeWidget(type, n);
  // ref_sink: el nodo posee el widget mientras viva en nodes_ — unparent
  // (remove-child / teardown de pantalla) no lo destruye, igual que el
  // map de Views del renderer Android. Se libera en delete-node.
  g_object_ref_sink(n.w);
  g_object_set_data(G_OBJECT(n.w), "elur-id", GINT_TO_POINTER(id));
  nodes_[id] = n;
  yoga::nodeCreate(id, type);
}

// ADR-0181 — platform views (paridad Android createPlatformView):
// resuelve la factory "module:view" del registro del proceso; el
// widget resultante vive en nodes_ como un nodo más (mismo ciclo de
// vida: ref_sink, delete-node lo destruye). Sin factory → warn y el
// nodo no se crea: el insert-child posterior no encuentra hijo —
// mismo efecto observable que en Android (createPlatformView retorna
// sin registrar la vista).
std::unordered_map<std::string, Applicator::PvFactory> &
Applicator::pvFactories() {
  static std::unordered_map<std::string, PvFactory> m;
  return m;
}

void Applicator::registerPlatformView(const std::string &module,
                                      const std::string &view,
                                      PvFactory factory) {
  pvFactories()[module + ":" + view] = std::move(factory);
}

void Applicator::pvEmit(int id, const std::string &event,
                        const std::string &dataJson) {
  if (getenv("ELUR_DEBUG"))
    g_warning("[pvEmit] id=%d event=%s", id, event.c_str());
  auto it = nodes_.find(id);
  if (it == nodes_.end())
    return;
  AppNode &n = it->second;
  auto eb = n.events.find(event);
  if (eb == n.events.end())
    return; // sin suscriptor attachado → descarte (gate pvHandlers)
  emitEvent(n, event.c_str(), "user", dataJson, eb->second);
}

Applicator::PvFactory Applicator::resolvePlatformView(const std::string &module,
                                                      const std::string &view) {
  PvFactory f = modules::registry().platformViewFactory(module, view);
  if (!f) {
    auto it = pvFactories().find(module + ":" + view);
    if (it != pvFactories().end())
      f = it->second;
  }
  return f;
}

void Applicator::createPlatformView(int id, const std::string &module,
                                    const std::string &view, JSContext *ctx,
                                    JSValueConst props) {
  // Contract-first (ADR-0080 §13): la factory declarada por el módulo
  // registrado gana; el registry ad-hoc queda como escape hatch.
  PvFactory f = resolvePlatformView(module, view);
  if (!f) {
    warnOnce(unknownOps_, "platform-view", module + ":" + view);
    return;
  }
  PvEmit emit = [](int nid, const char *ev, const char *d) {
    g_app.pvEmit(nid, ev, d ? d : "{}");
  };
  GtkWidget *w = f(id, emit);
  if (!w) {
    warnOnce(unknownOps_, "platform-view-null", module + ":" + view);
    return;
  }
  AppNode n;
  n.id = id;
  n.type = "platform-view";
  n.bornCycle = applyCycle_;
  n.w = w;
  g_object_ref_sink(n.w);
  g_object_set_data(G_OBJECT(n.w), "elur-id", GINT_TO_POINTER(id));
  nodes_[id] = n;
  yoga::nodeCreate(id, "platform-view");
  if (!JS_IsUndefined(props) && !JS_IsNull(props)) {
    JSPropertyEnum *tab = nullptr;
    uint32_t cnt = 0;
    if (JS_GetOwnPropertyNames(ctx, &tab, &cnt, props,
                               JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
      for (uint32_t k = 0; k < cnt; k++) {
        JSValue key = JS_AtomToValue(ctx, tab[k].atom);
        JSValue val = JS_GetProperty(ctx, props, tab[k].atom);
        applyProp(id, jsStr(ctx, key), val, ctx);
        JS_FreeValue(ctx, val);
        JS_FreeValue(ctx, key);
      }
      JS_FreePropertyEnum(ctx, tab, cnt);
    }
  }
}

GtkWidget *Applicator::surfaceOf(int parentId) {
  if (parentId == 0)
    return rootFixed_;
  auto it = nodes_.find(parentId);
  if (it == nodes_.end())
    return rootFixed_;
  AppNode &p = it->second;
  if (p.inner)
    return p.inner;
  return p.w;
}

// Path JS de `list` (host sin cap native-list): el widget nace GtkFixed
// — hijos absolutos sin viewport propio. Al llegar un prop o bind de eje
// (horizontal, inverted, paging, refreshing, scrollTop/Left, scroll,
// refresh, endReached), la lista pasa a scroller real: swap perezoso a
// GtkScrolledWindow + fixed interno conservando hijos, posición y orden
// z — mismo patrón que el swap de variant de switch.
static void ensureListScroller(int id) {
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end())
    return;
  AppNode &n = it->second;
  if (n.type != "list" || n.inner != nullptr ||
      GTK_IS_SCROLLED_WINDOW(n.w))
    return;
  GtkWidget *old = n.w;
  GtkWidget *sw = gtk_scrolled_window_new();
  gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(sw),
                                 GTK_POLICY_AUTOMATIC, GTK_POLICY_AUTOMATIC);
  GtkWidget *inner = gtk_fixed_new();
  gtk_widget_add_css_class(inner, "elur-node");
  gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(sw), inner);
  gtk_widget_add_css_class(sw, "elur-node");
  gtk_widget_add_css_class(sw, nodeClass(id).c_str());
  g_object_ref_sink(sw);
  g_object_set_data(G_OBJECT(sw), "elur-id", GINT_TO_POINTER(id));
  for (int cid : n.listChildren) {
    auto ci = g_app.nodes_.find(cid);
    if (ci == g_app.nodes_.end())
      continue;
    GtkWidget *cw = ci->second.w;
    if (cw && gtk_widget_get_parent(cw) == old) {
      g_object_ref(cw);
      gtk_fixed_remove(GTK_FIXED(old), cw);
      gtk_fixed_put(GTK_FIXED(inner), cw, ci->second.layX, ci->second.layY);
      g_object_unref(cw);
    }
  }
  GtkWidget *par = gtk_widget_get_parent(old);
  if (par && GTK_IS_FIXED(par)) {
    gtk_widget_insert_after(sw, par, old);
    gtk_fixed_move(GTK_FIXED(par), sw, n.layX, n.layY);
    gtk_widget_unparent(old);
  } else if (par) {
    gtk_widget_unparent(old);
  }
  n.w = sw;
  n.inner = inner;
  g_object_unref(old);
}

// ── Eventos (callbacks C de GTK → emitEvent → __elurCallHandler*) ──

static void firePress(int id) {
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end())
    return;
  auto eb = it->second.events.find("press");
  if (eb == it->second.events.end()) {
    if (getenv("ELUR_DEBUG"))
      g_warning("[press] id=%d sin binding", id);
    return;
  }
  // ADR-0179: el click que cierra un longPress/pan no es press.
  if (it->second.suppressPress) {
    it->second.suppressPress = false;
    return;
  }
  if (getenv("ELUR_DEBUG"))
    g_warning("[press] id=%d -> handler %s", id, eb->second.handler.c_str());
  g_app.emitEvent(it->second, "press", "user", "{}", eb->second);
}

static void onPressReleased(GtkGestureClick *, int, double, double,
                            gpointer userData) {
  firePress(GPOINTER_TO_INT(userData));
}

static void onButtonClicked(GtkButton *, gpointer userData) {
  firePress(GPOINTER_TO_INT(userData));
}

// ADR-0190 — AT-SPI DoAction → GtkActionMuxer → activate del GAction.
// Despacho paridad Android: evento `action` con {action:<id declarado>};
// sin handler `action` cae al `press` del nodo.
static void onA11yAction(GSimpleAction *act, GVariant *, gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end())
    return;
  AppNode &n = it->second;
  std::string gname = g_action_get_name(G_ACTION(act));
  auto m = n.a11yActionMap.find(gname);
  const std::string &decl = m != n.a11yActionMap.end() ? m->second : gname;
  std::string data = "{\"action\":\"" + jsonEscape(decl) + "\"}";
  auto eb = n.events.find("action");
  if (eb != n.events.end())
    g_app.emitEvent(n, "action", "user", data, eb->second);
  else if (auto pb = n.events.find("press"); pb != n.events.end())
    g_app.emitEvent(n, "press", "user", "{}", pb->second);
}

static void onEntryChanged(GtkEditable *e, gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end() || it->second.suppressSignal)
    return;
  auto eb = it->second.events.find("input");
  if (eb == it->second.events.end())
    return;
  std::string d =
      "{\"text\":\"" + jsonEscape(gtk_editable_get_text(e)) +
      "\",\"composing\":" + (it->second.imComposing ? "true" : "false") + "}";
  g_app.emitEvent(it->second, "input", "user", d, eb->second);
}

// Offset en caracteres (GtkEditable) → unidades UTF-16 del contrato
// (paridad web/Android: selectionStart/End cuentan code units).
static long charToU16(const char *utf8, long charOff) {
  const char *end = g_utf8_offset_to_pointer(utf8, charOff);
  long n = 0;
  for (const char *p = utf8; p && *p && p < end; p = g_utf8_next_char(p))
    n += g_utf8_get_char(p) > 0xFFFF ? 2 : 1;
  return n;
}

// Inverso: unidades UTF-16 del contrato → offset en caracteres (clamp
// al final; un índice en mitad de un par surrogate cae tras el par).
static int u16ToChar(const char *utf8, long u16) {
  int chars = 0;
  long n = 0;
  for (const char *p = utf8; p && *p && n < u16; p = g_utf8_next_char(p)) {
    n += g_utf8_get_char(p) > 0xFFFF ? 2 : 1;
    chars++;
  }
  return chars;
}

// maxlength en unidades UTF-16 (paridad web/Android — GTK cuenta
// code points; fuera del BMP difieren). Enforce en insert-text: si
// excede, se frena la inserción por defecto y se inserta truncado.
static void onInsertText(GtkEditable *editable, gchar *text,
                         gint length, gint *pos, gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end() || it->second.insertBlock)
    return;
  AppNode &n = it->second;
  if (n.maxLenU16 <= 0)
    return;
  const char *cur = gtk_editable_get_text(editable);
  int selS = 0, selE = 0;
  gtk_editable_get_selection_bounds(editable, &selS, &selE);
  long curLen = charToU16(cur, g_utf8_strlen(cur, -1));
  const char *ps = g_utf8_offset_to_pointer(cur, selS);
  const char *pe = g_utf8_offset_to_pointer(cur, selE);
  long selLen = charToU16(ps, g_utf8_strlen(ps, pe - ps));
  long insLen = charToU16(text, g_utf8_strlen(text, length));
  long room = n.maxLenU16 - (curLen - selLen);
  if (insLen <= room)
    return;
  if (room <= 0) {
    g_signal_stop_emission_by_name(editable, "insert-text");
    return;
  }
  // Trunca el texto insertado a `room` unidades UTF-16.
  int chars = u16ToChar(text, room);
  char *trunc = g_utf8_substring(text, 0, chars);
  n.insertBlock = true;
  g_signal_stop_emission_by_name(editable, "insert-text");
  gint p = *pos;
  gtk_editable_insert_text(editable, trunc, -1, &p);
  gtk_editable_set_position(editable, p);
  n.insertBlock = false;
  g_free(trunc);
}

// ADR-0216 — texto duales GtkEntry/GtkTextView (multiline). Los
// offsets de GtkTextIter son caracteres, mismas unidades que
// GtkEditable — charToU16/u16ToChar aplican igual.
static std::string nodeText(const AppNode &n) {
  if (n.multiline && n.buf) {
    GtkTextIter a, b;
    gtk_text_buffer_get_bounds(n.buf, &a, &b);
    gchar *t = gtk_text_buffer_get_text(n.buf, &a, &b, FALSE);
    std::string s = t ? t : "";
    g_free(t);
    return s;
  }
  return GTK_IS_EDITABLE(n.w) ? gtk_editable_get_text(GTK_EDITABLE(n.w))
                              : "";
}

static void nodeSetText(AppNode &n, const std::string &s) {
  n.suppressSignal = true;
  if (n.multiline && n.buf) {
    gtk_text_buffer_set_text(n.buf, s.c_str(), -1);
    GtkTextIter e;
    gtk_text_buffer_get_end_iter(n.buf, &e);
    gtk_text_buffer_place_cursor(n.buf, &e);
  } else if (GTK_IS_EDITABLE(n.w)) {
    gtk_editable_set_text(GTK_EDITABLE(n.w), s.c_str());
    gtk_editable_set_position(GTK_EDITABLE(n.w), -1);
  }
  n.suppressSignal = false;
}

static void nodeSelBounds(AppNode &n, int *s, int *e) {
  if (n.multiline && n.buf) {
    GtkTextIter a, b;
    if (gtk_text_buffer_get_selection_bounds(n.buf, &a, &b)) {
      *s = gtk_text_iter_get_offset(&a);
      *e = gtk_text_iter_get_offset(&b);
    } else {
      GtkTextIter c;
      gtk_text_buffer_get_iter_at_mark(
          n.buf, &c, gtk_text_buffer_get_insert(n.buf));
      *s = *e = gtk_text_iter_get_offset(&c);
    }
    return;
  }
  gtk_editable_get_selection_bounds(GTK_EDITABLE(n.w), s, e);
}

static void nodeSelectRegion(AppNode &n, int s, int e) {
  if (n.multiline && n.buf) {
    GtkTextIter a, b;
    gtk_text_buffer_get_iter_at_offset(n.buf, &a, s);
    gtk_text_buffer_get_iter_at_offset(n.buf, &b, e);
    n.suppressSignal = true;
    gtk_text_buffer_select_range(n.buf, &a, &b);
    n.suppressSignal = false;
    return;
  }
  gtk_editable_select_region(GTK_EDITABLE(n.w), s, e);
}

static void onBufChanged(GtkTextBuffer *, gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end() || it->second.suppressSignal)
    return;
  auto eb = it->second.events.find("input");
  if (eb == it->second.events.end())
    return;
  std::string d = "{\"text\":\"" + jsonEscape(nodeText(it->second)) +
                  "\",\"composing\":" +
                  (it->second.imComposing ? "true" : "false") + "}";
  g_app.emitEvent(it->second, "input", "user", d, eb->second);
}

static void onBufSelChanged(GtkTextBuffer *, const GtkTextIter *,
                            GtkTextMark *, gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end() || it->second.suppressSignal)
    return;
  auto eb = it->second.events.find("select");
  if (eb == it->second.events.end())
    return;
  std::string txt = nodeText(it->second);
  int s = 0, e = 0;
  nodeSelBounds(it->second, &s, &e);
  char b[64];
  snprintf(b, sizeof(b), "{\"start\":%ld,\"end\":%ld}",
           charToU16(txt.c_str(), s), charToU16(txt.c_str(), e));
  g_app.emitEvent(it->second, "select", "user", b, eb->second);
}

static void onBufInsertText(GtkTextBuffer *buf, GtkTextIter *loc,
                            gchar *text, gint len, gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end() || it->second.insertBlock)
    return;
  AppNode &n = it->second;
  if (n.maxLenU16 <= 0)
    return;
  std::string cur = nodeText(n);
  int selS = 0, selE = 0;
  nodeSelBounds(n, &selS, &selE);
  long curLen = charToU16(cur.c_str(), g_utf8_strlen(cur.c_str(), -1));
  const char *ps = g_utf8_offset_to_pointer(cur.c_str(), selS);
  const char *pe = g_utf8_offset_to_pointer(cur.c_str(), selE);
  long selLen = charToU16(ps, g_utf8_strlen(ps, pe - ps));
  long insLen = charToU16(text, g_utf8_strlen(text, len));
  long room = n.maxLenU16 - (curLen - selLen);
  if (insLen <= room)
    return;
  g_signal_stop_emission_by_name(buf, "insert-text");
  if (room <= 0)
    return;
  int chars = u16ToChar(text, room);
  char *trunc = g_utf8_substring(text, 0, chars);
  n.insertBlock = true;
  gtk_text_buffer_insert(buf, loc, trunc, -1);
  n.insertBlock = false;
  g_free(trunc);
}

static void onSelChanged(GObject *, GParamSpec *, gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end() || it->second.suppressSignal)
    return;
  auto eb = it->second.events.find("select");
  if (eb == it->second.events.end() || !GTK_IS_EDITABLE(it->second.w))
    return;
  const char *txt = gtk_editable_get_text(GTK_EDITABLE(it->second.w));
  int s = 0, e = 0;
  gtk_editable_get_selection_bounds(GTK_EDITABLE(it->second.w), &s, &e);
  char buf[64];
  snprintf(buf, sizeof(buf), "{\"start\":%ld,\"end\":%ld}", charToU16(txt, s),
           charToU16(txt, e));
  g_app.emitEvent(it->second, "select", "user", buf, eb->second);
}

// ── IME (ADR-0109) — GtkIMContext propio en paralelo al interno del
// entry: la tecla NUNCA se traga (el IM interno conserva preedit visual
// y commit); el nuestro solo observa para reportar phases y guiar el
// deferral de escrituras programáticas.

static void emitComp(AppNode &n, const char *phase, const std::string &text) {
  auto eb = n.events.find("composition");
  if (eb == n.events.end())
    return;
  std::string d = "{\"phase\":\"";
  d += phase;
  d += "\",\"text\":\"" + jsonEscape(text) + "\"}";
  g_app.emitEvent(n, "composition", "user", d, eb->second);
}

// Aplica la escritura diferida (última gana). El cursor va al final —
// paridad con el setText programático estándar.
static void imDrainNow(AppNode &n) {
  if (!n.imHasPending || n.type != "text-input")
    return;
  n.imHasPending = false;
  nodeSetText(n, n.imPending);
  n.text = n.imPending;
  yoga::nodeSetText(n.id);
}

// El drain corre en idle: el commit del IM interno del entry puede
// llegar antes o después del nuestro dentro del mismo dispatch de
// tecla, y el pendiente debe quedar por encima de ambos.
static gboolean imDrainPendingIdle(gpointer ud) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(ud));
  if (it != g_app.nodes_.end())
    imDrainNow(it->second);
  return G_SOURCE_REMOVE;
}

// End diferido del cancel-path: GtkIMContextSimple emite
// preedit-end ANTES del commit dentro del mismo filter_keypress — si
// el commit llega, su handler gana y emite "end" con el texto real.
// Si no llega (cancel), el idle emite "end" con el texto del buffer
// (paridad Android: post-commit) y drena el pendiente.
static gboolean imEndIdle(gpointer ud) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(ud));
  if (it == g_app.nodes_.end() || !it->second.imEndArmed)
    return G_SOURCE_REMOVE;
  AppNode &n = it->second;
  n.imEndArmed = false;
  std::string t = nodeText(n);
  emitComp(n, "end", t.c_str());
  imDrainNow(n);
  return G_SOURCE_REMOVE;
}

static void onImPreeditEnd(GtkIMContext *, gpointer ud) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(ud));
  if (it == g_app.nodes_.end() || !it->second.imComposing)
    return;
  it->second.imComposing = false;
  it->second.imEndArmed = true;
  g_idle_add(imEndIdle, GINT_TO_POINTER(it->second.id));
}

static void onImCommit(GtkIMContext *, const char *str, gpointer ud) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(ud));
  if (it == g_app.nodes_.end())
    return;
  AppNode &n = it->second;
  if (!n.imComposing && !n.imEndArmed)
    return;
  n.imComposing = false;
  n.imEndArmed = false;
  emitComp(n, "end", str ? str : "");
  if (n.imHasPending)
    g_idle_add(imDrainPendingIdle, GINT_TO_POINTER(n.id));
}

static void onImPreeditStart(GtkIMContext *, gpointer ud) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(ud));
  if (it == g_app.nodes_.end())
    return;
  AppNode &n = it->second;
  // Una nueva composición puede llegar con un end aún armado (teclas
  // rápidas — los eventos corren antes que el idle): emitir el end
  // pendiente primero preserva el orden start…end → start…end.
  if (n.imEndArmed) {
    n.imEndArmed = false;
    std::string t = nodeText(n);
    emitComp(n, "end", t.c_str());
    imDrainNow(n);
  }
  n.imComposing = true;
  emitComp(n, "start", "");
}

static void onImPreeditChanged(GtkIMContext *im, gpointer ud) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(ud));
  if (it == g_app.nodes_.end())
    return;
  char *pre = nullptr;
  gtk_im_context_get_preedit_string(im, &pre, nullptr, nullptr);
  emitComp(it->second, "update", pre ? pre : "");
  // input con composing=true: el buffer del entry no contiene el preedit
  // (es overlay del IM interno), así que el texto reportado es el buffer
  // con el preedit insertado en la posición del cursor — paridad con
  // web/Android donde el span en composición sí vive en el valor.
  auto eb = it->second.events.find("input");
  if (eb != it->second.events.end() &&
      (GTK_IS_EDITABLE(it->second.w) || it->second.multiline)) {
    AppNode &n = it->second;
    std::string buf = nodeText(n);
    int pos = 0;
    if (n.multiline && n.buf) {
      GtkTextIter c;
      gtk_text_buffer_get_iter_at_mark(
          n.buf, &c, gtk_text_buffer_get_insert(n.buf));
      pos = gtk_text_iter_get_offset(&c);
    } else {
      pos = gtk_editable_get_position(GTK_EDITABLE(n.w));
    }
    const char *mid = g_utf8_offset_to_pointer(buf.c_str(), pos);
    std::string t(buf.c_str(), mid - buf.c_str());
    t += pre ? pre : "";
    t += mid;
    std::string d = "{\"text\":\"" + jsonEscape(t) + "\",\"composing\":true}";
    g_app.emitEvent(n, "input", "user", d, eb->second);
  }
  g_free(pre);
}

static gboolean onImKeyPressed(GtkEventControllerKey *kc, guint, guint,
                               GdkModifierType, gpointer ud) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(ud));
  if (it == g_app.nodes_.end() || !it->second.im)
    return FALSE;
  GdkEvent *ev =
      gtk_event_controller_get_current_event(GTK_EVENT_CONTROLLER(kc));
  if (ev)
    gtk_im_context_filter_keypress(it->second.im, ev);
  return FALSE; // nunca tragar: el IM interno del entry hace el trabajo
}

// Posición del popup de candidatas (IBus): esquina inferior del entry —
// aproximación declarada (el offset exacto del cursor exige medir el
// texto hasta el caret).
static void imSetCursorLocation(AppNode &n) {
  int h = gtk_widget_get_height(n.w);
  GdkRectangle r{0, h > 0 ? h : 1, 1, 1};
  gtk_im_context_set_cursor_location(n.im, &r);
}

static void onImFocusEnter(GtkEventControllerFocus *, gpointer ud) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(ud));
  if (it != g_app.nodes_.end() && it->second.im) {
    gtk_im_context_focus_in(it->second.im);
    imSetCursorLocation(it->second);
  }
}

static void onImFocusLeave(GtkEventControllerFocus *, gpointer ud) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(ud));
  if (it != g_app.nodes_.end() && it->second.im) {
    gtk_im_context_focus_out(it->second.im);
    gtk_im_context_reset(it->second.im);
    if (it->second.imComposing) {
      it->second.imComposing = false;
      it->second.imEndArmed = true;
      g_idle_add(imEndIdle, GINT_TO_POINTER(it->second.id));
    }
  }
}

static void onSwitchActive(GObject *sw, GParamSpec *, gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end() || it->second.suppressSignal)
    return;
  auto eb = it->second.events.find("change");
  if (eb == it->second.events.end())
    return;
  bool checked = GTK_IS_CHECK_BUTTON(sw)
                     ? gtk_check_button_get_active(GTK_CHECK_BUTTON(sw))
                     : gtk_switch_get_active(GTK_SWITCH(sw));
  std::string d =
      std::string("{\"checked\":") + (checked ? "true" : "false") + "}";
  g_app.emitEvent(it->second, "change", "user", d, eb->second);
}

static void onScaleChanged(GtkRange *r, gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end() || it->second.suppressSignal)
    return;
  auto eb = it->second.events.find("input");
  if (eb == it->second.events.end())
    return;
  double v = gtk_range_get_value(r);
  GtkAdjustment *adj = gtk_range_get_adjustment(r);
  double step = adj ? gtk_adjustment_get_step_increment(adj) : 0.0;
  if (step > 0.0 && step != 1.0) {
    double lo = gtk_adjustment_get_lower(adj);
    double hi = gtk_adjustment_get_upper(adj);
    double snapped = lo + std::round((v - lo) / step) * step;
    if (snapped < lo) snapped = lo;
    if (snapped > hi) snapped = hi;
    if (std::fabs(snapped - v) > 1e-6) {
      it->second.suppressSignal = true;
      gtk_range_set_value(r, snapped);
      it->second.suppressSignal = false;
      v = snapped;
    }
  }
  char b1[24], b2[24];
  char buf[160];
  snprintf(
      buf, sizeof(buf), "{\"progress\":%s,\"text\":\"%s\",\"composing\":false}",
      g_ascii_dtostr(b1, sizeof(b1), v), g_ascii_dtostr(b2, sizeof(b2), v));
  g_app.emitEvent(it->second, "input", "user", buf, eb->second);
}

static gboolean onPagingSettle(gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end())
    return G_SOURCE_REMOVE;
  AppNode &n = it->second;
  n.pagingTimer = 0;
  if (!n.paging || !GTK_IS_SCROLLED_WINDOW(n.w))
    return G_SOURCE_REMOVE;
  GtkAdjustment *adj = n.horizontal
                           ? gtk_scrolled_window_get_hadjustment(
                                 GTK_SCROLLED_WINDOW(n.w))
                           : gtk_scrolled_window_get_vadjustment(
                                 GTK_SCROLLED_WINDOW(n.w));
  double page = gtk_adjustment_get_page_size(adj);
  double upper = gtk_adjustment_get_upper(adj);
  if (page > 1.0 && upper > page) {
    double cur = gtk_adjustment_get_value(adj);
    double target =
        std::min(upper - page, std::max(0.0, std::round(cur / page) * page));
    if (std::abs(target - cur) > 0.5)
      gtk_adjustment_set_value(adj, target);
  }
  return G_SOURCE_REMOVE;
}

static void emitScrollMetrics(int id, AppNode &n) {
  if (!GTK_IS_SCROLLED_WINDOW(n.w))
    return;
  auto eb = n.events.find("scroll");
  if (eb == n.events.end())
    return;
  GtkAdjustment *vadj =
      gtk_scrolled_window_get_vadjustment(GTK_SCROLLED_WINDOW(n.w));
  GtkAdjustment *hadj =
      gtk_scrolled_window_get_hadjustment(GTK_SCROLLED_WINDOW(n.w));
  char by[24], bx[24], bvh[24], bvw[24], bch[24], bcw[24];
  char buf[256];
  snprintf(buf, sizeof(buf),
           "{\"y\":%s,\"x\":%s,\"vh\":%s,\"vw\":%s,\"ch\":%s,\"cw\":%s,\"node\":%d}",
           g_ascii_dtostr(by, sizeof(by),
                          vadj ? gtk_adjustment_get_value(vadj) : 0.0),
           g_ascii_dtostr(bx, sizeof(bx),
                          hadj ? gtk_adjustment_get_value(hadj) : 0.0),
           g_ascii_dtostr(bvh, sizeof(bvh),
                          vadj ? gtk_adjustment_get_page_size(vadj) : 0.0),
           g_ascii_dtostr(bvw, sizeof(bvw),
                          hadj ? gtk_adjustment_get_page_size(hadj) : 0.0),
           g_ascii_dtostr(bch, sizeof(bch),
                          vadj ? gtk_adjustment_get_upper(vadj) : 0.0),
           g_ascii_dtostr(bcw, sizeof(bcw),
                          hadj ? gtk_adjustment_get_upper(hadj) : 0.0),
           id);
  g_app.emitEvent(n, "scroll", "user", buf, eb->second);
}

static void onScrollChanged(GtkAdjustment *, gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end() || it->second.suppressSignal)
    return;
  AppNode &n = it->second;
  if (n.paging) {
    if (n.pagingTimer)
      g_source_remove(n.pagingTimer);
    n.pagingTimer = g_timeout_add(120, onPagingSettle, GINT_TO_POINTER(id));
  }
  emitScrollMetrics(id, n);
}

// ADR-0150 — sticky: tras cada value-changed del adjustment ancestro,
// re-posiciona el nodo en su GtkFixed padre con el shift pinchado.
static void applySticky(AppNode &n) {
  if (!n.sticky || !n.stickyScroll || !n.w)
    return;
  GtkWidget *inner = gtk_scrolled_window_get_child(
      GTK_SCROLLED_WINDOW(n.stickyScroll));
  if (!inner)
    return;
  graphene_point_t pt, zero = {0.f, 0.f};
  if (!gtk_widget_compute_point(n.w, inner, &zero, &pt))
    return;
  float dy = pt.y;
  if (!n.stickyBaseValid) {
    n.stickyBaseY = dy - n.stickyShift;
    n.stickyBaseValid = true;
  }
  GtkAdjustment *vadj =
      gtk_scrolled_window_get_vadjustment(GTK_SCROLLED_WINDOW(n.stickyScroll));
  float off = (float)gtk_adjustment_get_value(vadj);
  float shift = off - (n.stickyBaseY - n.stickyTop);
  // Clamp al containing block (padre inmediato, igual que android):
  // el nodo no puede salir por abajo de su padre.
  GtkWidget *par = gtk_widget_get_parent(n.w);
  if (par) {
    int ph = gtk_widget_get_height(par);
    if (ph > 0 && shift > ph - n.stickyBaseY - n.layH)
      shift = ph - n.stickyBaseY - n.layH;
  }
  if (shift < 0 || shift != shift)
    shift = 0;
  if (shift == n.stickyShift || !par)
    return;
  n.stickyShift = shift;
  gtk_fixed_move(GTK_FIXED(par), n.w, n.layX, n.layY + shift);
}

static void onStickyScroll(GtkAdjustment *, gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end())
    return;
  applySticky(it->second);
}

static void onScrollBoundsChanged(GObject *, GParamSpec *, gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end() || it->second.suppressSignal)
    return;
  AppNode &n = it->second;
  if (n.inverted && GTK_IS_SCROLLED_WINDOW(n.w)) {
    GtkAdjustment *adj = n.horizontal
                             ? gtk_scrolled_window_get_hadjustment(
                                   GTK_SCROLLED_WINDOW(n.w))
                             : gtk_scrolled_window_get_vadjustment(
                                   GTK_SCROLLED_WINDOW(n.w));
    double maxVal =
        std::max(0.0, gtk_adjustment_get_upper(adj) -
                          gtk_adjustment_get_page_size(adj));
    if (gtk_adjustment_get_value(adj) == 0.0 && maxVal > 0.0) {
      n.suppressSignal = true;
      gtk_adjustment_set_value(adj, maxVal);
      n.suppressSignal = false;
    }
  }
  emitScrollMetrics(id, n);
}

static void onEdgeOvershot(GtkScrolledWindow *, GtkPositionType pos,
                           gpointer userData) {
  if (pos != GTK_POS_TOP)
    return;
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end())
    return;
  auto eb = it->second.events.find("refresh");
  if (eb == it->second.events.end())
    return;
  g_app.emitEvent(it->second, "refresh", "user", "{}", eb->second);
}

static void fireFocus(int id, const char *ev) {
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end())
    return;
  auto eb = it->second.events.find(ev);
  if (eb == it->second.events.end())
    return;
  g_app.emitEvent(it->second, ev, "user", "{}", eb->second);
}

static void onFocusIn(GtkEventControllerFocus *, gpointer userData) {
  fireFocus(GPOINTER_TO_INT(userData), "focus");
}
static void onFocusOut(GtkEventControllerFocus *, gpointer userData) {
  fireFocus(GPOINTER_TO_INT(userData), "blur");
}

// {"x":…,"y":…} con punto decimal en cualquier locale (ADR-0176).
static std::string xyJson(double x, double y) {
  char b1[24], b2[24];
  return std::string("{\"x\":") + g_ascii_dtostr(b1, sizeof(b1), x) +
         ",\"y\":" + g_ascii_dtostr(b2, sizeof(b2), y) + "}";
}

// ADR-0159 — pointer {phase,x,y} vía GtkEventControllerMotion;
// contextmenu {x,y} vía click secundario; key {key,mods} vía
// EventControllerKey; `hover` = solo fase enter.
static void emitPointer(int id, const char *phase, double x, double y) {
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end())
    return;
  auto eb = it->second.events.find("pointer");
  if (eb == it->second.events.end())
    return;
  char b1[24], b2[24];
  char buf[160];
  snprintf(buf, sizeof(buf), "{\"phase\":\"%s\",\"x\":%s,\"y\":%s}", phase,
           g_ascii_dtostr(b1, sizeof(b1), x),
           g_ascii_dtostr(b2, sizeof(b2), y));
  g_app.emitEvent(it->second, "pointer", "user", buf, eb->second);
}

static void onPointerEnter(GtkEventControllerMotion *, gdouble x, gdouble y,
                           gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  emitPointer(id, "enter", x, y);
  // `hover` (vocabulario previo) = solo la fase enter.
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end())
    return;
  auto eb = it->second.events.find("hover");
  if (eb != it->second.events.end())
    g_app.emitEvent(it->second, "hover", "user", "{}", eb->second);
}
static void onPointerMotion(GtkEventControllerMotion *, gdouble x, gdouble y,
                            gpointer userData) {
  emitPointer(GPOINTER_TO_INT(userData), "move", x, y);
}
static void onPointerLeave(GtkEventControllerMotion *, gpointer userData) {
  emitPointer(GPOINTER_TO_INT(userData), "leave", 0, 0);
}

static void onSecondaryPressed(GtkGestureClick *, gint, gdouble x, gdouble y,
                               gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end())
    return;
  auto eb = it->second.events.find("contextMenu");
  if (eb == it->second.events.end())
    eb = it->second.events.find("contextmenu");
  if (eb == it->second.events.end())
    return;
  // El envelope lleva el nombre del vocabulario (`contextMenu`) aunque
  // el attach use el alias en minúsculas de ADR-0159.
  g_app.emitEvent(it->second, "contextMenu", "user", xyJson(x, y), eb->second);
}

// ADR-0159/0179 — keyval GDK → vocabulario DOM `KeyboardEvent.key`
// ("Return" → "Enter", "Left" → "ArrowLeft", "BackSpace" →
// "Backspace"). Imprimibles: el carácter del keyval (shift ya aplicado
// por GDK; ctrl no lo altera). "" = sin nombre DOM (no se emite).
std::string elurDomKeyName(guint kv) {
  switch (kv) {
  case GDK_KEY_Return:
  case GDK_KEY_KP_Enter:
  case GDK_KEY_ISO_Enter:
    return "Enter";
  case GDK_KEY_Escape:
    return "Escape";
  case GDK_KEY_BackSpace:
    return "Backspace";
  case GDK_KEY_Delete:
  case GDK_KEY_KP_Delete:
    return "Delete";
  case GDK_KEY_Tab:
  case GDK_KEY_KP_Tab:
  case GDK_KEY_ISO_Left_Tab:
    return "Tab";
  case GDK_KEY_space:
  case GDK_KEY_KP_Space:
    return " ";
  case GDK_KEY_Left:
  case GDK_KEY_KP_Left:
    return "ArrowLeft";
  case GDK_KEY_Right:
  case GDK_KEY_KP_Right:
    return "ArrowRight";
  case GDK_KEY_Up:
  case GDK_KEY_KP_Up:
    return "ArrowUp";
  case GDK_KEY_Down:
  case GDK_KEY_KP_Down:
    return "ArrowDown";
  case GDK_KEY_Home:
  case GDK_KEY_KP_Home:
    return "Home";
  case GDK_KEY_End:
  case GDK_KEY_KP_End:
    return "End";
  case GDK_KEY_Page_Up:
  case GDK_KEY_KP_Page_Up:
    return "PageUp";
  case GDK_KEY_Page_Down:
  case GDK_KEY_KP_Page_Down:
    return "PageDown";
  case GDK_KEY_Insert:
  case GDK_KEY_KP_Insert:
    return "Insert";
  case GDK_KEY_Caps_Lock:
    return "CapsLock";
  case GDK_KEY_Shift_L:
  case GDK_KEY_Shift_R:
    return "Shift";
  case GDK_KEY_Control_L:
  case GDK_KEY_Control_R:
    return "Control";
  case GDK_KEY_Alt_L:
  case GDK_KEY_Alt_R:
    return "Alt";
  case GDK_KEY_ISO_Level3_Shift:
    return "AltGraph";
  case GDK_KEY_Super_L:
  case GDK_KEY_Super_R:
  case GDK_KEY_Meta_L:
  case GDK_KEY_Meta_R:
    return "Meta";
  default:
    break;
  }
  if (kv >= GDK_KEY_F1 && kv <= GDK_KEY_F24)
    return "F" + std::to_string(kv - GDK_KEY_F1 + 1);
  gunichar u = gdk_keyval_to_unicode(kv);
  if (u < 0x20 || u == 0x7f)
    return "";
  char buf[8];
  int len = g_unichar_to_utf8(u, buf);
  return std::string(buf, len);
}

// Espejo de src/ir/shortcut.ts (ADR-0179): forma canónica
// `ctrl+alt+shift+meta+tecla`. El host no parsea combos de autor —
// construye esta forma desde la tecla y compara strings.
static std::string keyToken(const std::string &k) {
  if (k == " ")
    return "space";
  if (k == "+")
    return "plus";
  char *low = g_utf8_strdown(k.c_str(), -1);
  std::string s(low);
  g_free(low);
  return s;
}

std::string elurComboOf(const std::string &key, GdkModifierType st) {
  std::string c;
  if (st & GDK_CONTROL_MASK)
    c += "ctrl+";
  if (st & GDK_ALT_MASK)
    c += "alt+";
  if (st & GDK_SHIFT_MASK)
    c += "shift+";
  if (st & (GDK_SUPER_MASK | GDK_META_MASK))
    c += "meta+";
  return c + keyToken(key);
}

bool elurFiresWhileEditing(const std::string &combo) {
  if (combo.rfind("ctrl+", 0) == 0 || combo.rfind("alt+", 0) == 0 ||
      combo.find("meta+") != std::string::npos)
    return true;
  std::string key = combo.substr(
      combo.rfind('+') == std::string::npos ? 0 : combo.rfind('+') + 1);
  if (key == "escape")
    return true;
  if (key.size() >= 2 && key[0] == 'f') {
    int n = atoi(key.c_str() + 1);
    return n >= 1 && n <= 24 && std::to_string(n) == key.substr(1);
  }
  return false;
}

static gboolean onKeyPressedCb(GtkEventControllerKey *, guint keyval, guint,
                               GdkModifierType state, gpointer userData) {
  int id = GPOINTER_TO_INT(userData);
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end())
    return FALSE;
  auto eb = it->second.events.find("key");
  if (eb == it->second.events.end())
    return FALSE;
  std::string name = elurDomKeyName(keyval);
  if (name.empty())
    return FALSE;
  std::string d = "{\"key\":\"" + jsonEscape(name) + "\"";
  if (state & GDK_CONTROL_MASK)
    d += ",\"ctrl\":true";
  if (state & GDK_ALT_MASK)
    d += ",\"alt\":true";
  if (state & GDK_SHIFT_MASK)
    d += ",\"shift\":true";
  if (state & (GDK_SUPER_MASK | GDK_META_MASK))
    d += ",\"meta\":true";
  d += "}";
  g_app.emitEvent(it->second, "key", "user", d, eb->second);
  return TRUE;
}

// ── ADR-0179: longPress · pan · submit · shortcut ──────────────────

static void onPressBegin(GtkGestureClick *, int, double, double,
                         gpointer userData) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(userData));
  if (it != g_app.nodes_.end())
    it->second.suppressPress = false;
}

static void onLongPressed(GtkGestureLongPress *g, gdouble x, gdouble y,
                          gpointer userData) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(userData));
  if (it == g_app.nodes_.end())
    return;
  auto eb = it->second.events.find("longPress");
  if (eb == it->second.events.end())
    return;
  // Reclamar niega el click del mismo gesto (incluido el de GtkButton).
  it->second.suppressPress = true;
  gtk_gesture_set_state(GTK_GESTURE(g), GTK_EVENT_SEQUENCE_CLAIMED);
  g_app.emitEvent(it->second, "longPress", "user", xyJson(x, y), eb->second);
}

static void emitPan(AppNode &n, const char *phase, double ox, double oy) {
  auto eb = n.events.find("pan");
  if (eb == n.events.end())
    return;
  char b[4][24];
  std::string d = std::string("{\"phase\":\"") + phase +
                  "\",\"x\":" + g_ascii_dtostr(b[0], 24, n.panX0 + ox) +
                  ",\"y\":" + g_ascii_dtostr(b[1], 24, n.panY0 + oy) +
                  ",\"dx\":" + g_ascii_dtostr(b[2], 24, ox) +
                  ",\"dy\":" + g_ascii_dtostr(b[3], 24, oy) + "}";
  g_app.emitEvent(n, "pan", "user", d, eb->second);
}

static double panSlop() {
  int t = 8;
  g_object_get(gtk_settings_get_default(), "gtk-dnd-drag-threshold", &t,
               nullptr);
  return t;
}

// pinch (events.ts): {scale,focalX,focalY,phase} — GtkGestureZoom da
// el factor desde el inicio del gesto; el foco es el centro entre
// los dos contactos en coords del widget (px lógicos ya — GTK no
// aplica densidad como android).
static void emitPinch(AppNode &n, const char *phase, double scale,
                      double fx, double fy) {
  auto eb = n.events.find("pinch");
  if (eb == n.events.end())
    return;
  char b[3][24];
  std::string d = std::string("{\"phase\":\"") + phase +
                  "\",\"scale\":" + g_ascii_dtostr(b[0], 24, scale) +
                  ",\"focalX\":" + g_ascii_dtostr(b[1], 24, fx) +
                  ",\"focalY\":" + g_ascii_dtostr(b[2], 24, fy) + "}";
  g_app.emitEvent(n, "pinch", "user", d, eb->second);
}

static void onPinchScale(GtkGestureZoom *g, gdouble scale,
                         gpointer userData) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(userData));
  if (it == g_app.nodes_.end())
    return;
  AppNode &n = it->second;
  if (n.events.find("pinch") == n.events.end())
    return;
  double fx = 0, fy = 0;
  gtk_gesture_get_point(GTK_GESTURE(g), nullptr, &fx, &fy);
  if (!n.pinchStarted) {
    n.pinchStarted = true;
    n.suppressPress = true;
    emitPinch(n, "start", scale, fx, fy);
  } else {
    emitPinch(n, "move", scale, fx, fy);
  }
}

static void onPinchEnd(GtkGesture *g, GdkEventSequence *, gpointer userData) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(userData));
  if (it == g_app.nodes_.end() || !it->second.pinchStarted)
    return;
  it->second.pinchStarted = false;
  double fx = 0, fy = 0;
  gtk_gesture_get_point(g, nullptr, &fx, &fy);
  double scale = gtk_gesture_zoom_get_scale_delta(GTK_GESTURE_ZOOM(g));
  emitPinch(it->second, "end", scale, fx, fy);
}

static void onPanBegin(GtkGestureDrag *, gdouble x, gdouble y,
                       gpointer userData) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(userData));
  if (it == g_app.nodes_.end())
    return;
  it->second.panStarted = false;
  it->second.panX0 = x;
  it->second.panY0 = y;
}

static void onPanUpdate(GtkGestureDrag *g, gdouble ox, gdouble oy,
                        gpointer userData) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(userData));
  if (it == g_app.nodes_.end())
    return;
  AppNode &n = it->second;
  if (n.events.find("pan") == n.events.end())
    return; // detach: el controller queda pero ya no reclama
  if (!n.panStarted) {
    if (std::hypot(ox, oy) <= panSlop())
      return;
    // Un pan iniciado no es press ni longPress: reclamar los niega.
    n.panStarted = true;
    n.suppressPress = true;
    gtk_gesture_set_state(GTK_GESTURE(g), GTK_EVENT_SEQUENCE_CLAIMED);
    emitPan(n, "start", ox, oy);
  } else {
    emitPan(n, "move", ox, oy);
  }
}

static void onPanEnd(GtkGestureDrag *, gdouble ox, gdouble oy,
                     gpointer userData) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(userData));
  if (it == g_app.nodes_.end() || !it->second.panStarted)
    return;
  it->second.panStarted = false;
  emitPan(it->second, "end", ox, oy);
}

// GTK emite cancel y después end: cancel cierra el pan (end lo ignora).
static void onPanCancel(GtkGesture *g, GdkEventSequence *, gpointer userData) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(userData));
  if (it == g_app.nodes_.end() || !it->second.panStarted)
    return;
  double ox = 0, oy = 0;
  gtk_gesture_drag_get_offset(GTK_GESTURE_DRAG(g), &ox, &oy);
  it->second.panStarted = false;
  emitPan(it->second, "cancel", ox, oy);
}

// Enter en el entry (GtkEntry::activate) — durante preedit el Enter
// confirma la composición y GTK no activa.
static void onEntryActivate(GtkEntry *e, gpointer userData) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(userData));
  if (it == g_app.nodes_.end() || it->second.imComposing)
    return;
  auto eb = it->second.events.find("submit");
  if (eb == it->second.events.end())
    return;
  std::string d = "{\"text\":\"" +
                  jsonEscape(gtk_editable_get_text(GTK_EDITABLE(e))) + "\"}";
  g_app.emitEvent(it->second, "submit", "user", d, eb->second);
}

static gboolean onHotkeyPressed(GtkEventControllerKey *, guint keyval,
                                guint keycode, GdkModifierType state,
                                gpointer) {
  return g_app.onHotkey(keyval, keycode, state) ? TRUE : FALSE;
}

static void onHotkeyReleased(GtkEventControllerKey *, guint, guint keycode,
                             GdkModifierType, gpointer) {
  g_app.keysDown_.erase(keycode);
}

bool Applicator::onHotkey(guint keyval, guint keycode, GdkModifierType state) {
  if (!keysDown_.insert(keycode).second || hotkeys_.empty())
    return false; // autorepeat o sin atajos
  std::string name = elurDomKeyName(keyval);
  if (name.empty())
    return false;
  std::string combo = elurComboOf(name, state);
  GtkRoot *root = rootFixed_ ? gtk_widget_get_root(rootFixed_) : nullptr;
  GtkWidget *focus = root ? gtk_root_get_focus(root) : nullptr;
  bool editing = focus && (GTK_IS_TEXT(focus) || GTK_IS_TEXT_VIEW(focus));
  if (editing && !elurFiresWhileEditing(combo))
    return false;
  for (auto h = hotkeys_.rbegin(); h != hotkeys_.rend(); ++h) {
    if (h->combo != combo)
      continue;
    auto it = nodes_.find(h->id);
    if (it == nodes_.end() || !gtk_widget_get_mapped(it->second.w))
      continue;
    auto eb = it->second.events.find("shortcut");
    if (eb == it->second.events.end())
      continue;
    emitEvent(it->second, "shortcut", "user", "{}", eb->second);
    return true;
  }
  return false;
}

void Applicator::ensureHotkeyController() {
  if (hotkeyCtl_ || !rootFixed_)
    return;
  GtkRoot *root = gtk_widget_get_root(rootFixed_);
  GtkWidget *target = root ? GTK_WIDGET(root) : rootFixed_;
  GtkEventController *kc = gtk_event_controller_key_new();
  gtk_event_controller_set_propagation_phase(kc, GTK_PHASE_CAPTURE);
  g_signal_connect(kc, "key-pressed", G_CALLBACK(onHotkeyPressed), nullptr);
  g_signal_connect(kc, "key-released", G_CALLBACK(onHotkeyReleased), nullptr);
  gtk_widget_add_controller(target, kc);
  hotkeyCtl_ = true;
}

void Applicator::emitEvent(AppNode &n, const char *event, const char *origin,
                           const std::string &dataJson, const EventBind &bind) {
  (void)n;
  emitHostEvent(cb_, bind, event, origin, dataJson);
}

void Applicator::attachEvent(int id, const std::string &event,
                             const std::string &handler, bool continuous,
                             const std::string &payload) {
  auto it = nodes_.find(id);
  if (it == nodes_.end())
    return;
  AppNode &n = it->second;
  n.events[event] = EventBind{handler, continuous, payload};
  if (getenv("ELUR_DEBUG"))
    g_warning("[attach] id=%d type=%s event=%s handler=%s", id, n.type.c_str(),
              event.c_str(), handler.c_str());

  // ADR-0204 — replay del resultado ya materializado: local/data
  // decodifican síncrono dentro del batch y el attach-event llega
  // después. Sin esto el primer `load`/`error` se perdía. La llamada
  // se difiere durante apply (deferCallStr del host), igual que un
  // evento de GTK.
  if (n.type == "image") {
    if (event == "load" && n.imgLoaded) {
      char buf[96];
      snprintf(buf, sizeof(buf), "{\"width\":%d,\"height\":%d%s}", n.imgW,
               n.imgH, n.imgLoadedFallback ? ",\"fallback\":true" : "");
      imgEmit(n, "load", buf);
    } else if (event == "error" && n.imgFailed) {
      imgEmit(n, "error",
              std::string("{\"message\":\"image load failed\"") +
                  (n.imgFailedFallback ? ",\"fallback\":true" : "") + "}");
    }
  }

  if (event == "press") {
    gtk_widget_set_cursor_from_name(n.w, "pointer");
    if (n.type == "button") {
      // "clicked" cubre click + Enter + activación AT-SPI.
      g_signal_connect(n.w, "clicked", G_CALLBACK(onButtonClicked),
                       GINT_TO_POINTER(id));
    } else {
      GtkGesture *g = gtk_gesture_click_new();
      g_signal_connect(g, "released", G_CALLBACK(onPressReleased),
                       GINT_TO_POINTER(id));
      gtk_widget_add_controller(n.w, GTK_EVENT_CONTROLLER(g));
    }
  } else if (event == "input") {
    if (n.type == "text-input") {
      if (n.multiline && n.buf)
        g_signal_connect(n.buf, "changed", G_CALLBACK(onBufChanged),
                         GINT_TO_POINTER(id));
      else
        g_signal_connect(n.w, "changed", G_CALLBACK(onEntryChanged),
                         GINT_TO_POINTER(id));
    } else if (n.type == "slider")
      g_signal_connect(n.w, "value-changed", G_CALLBACK(onScaleChanged),
                       GINT_TO_POINTER(id));
  } else if (event == "change") {
    if (n.type == "switch")
      g_signal_connect(n.w, "notify::active", G_CALLBACK(onSwitchActive),
                       GINT_TO_POINTER(id));
  } else if (event == "scroll") {
    if (n.type == "list")
      ensureListScroller(id);
    if ((n.type == "scroll-view" || n.type == "scroll" ||
         GTK_IS_SCROLLED_WINDOW(n.w)) && !n.scrollWired) {
      n.scrollWired = true;
      GtkAdjustment *vadj =
          gtk_scrolled_window_get_vadjustment(GTK_SCROLLED_WINDOW(n.w));
      GtkAdjustment *hadj =
          gtk_scrolled_window_get_hadjustment(GTK_SCROLLED_WINDOW(n.w));
      if (vadj) {
        g_signal_connect(vadj, "value-changed", G_CALLBACK(onScrollChanged),
                         GINT_TO_POINTER(id));
        g_signal_connect(vadj, "notify::page-size",
                         G_CALLBACK(onScrollBoundsChanged), GINT_TO_POINTER(id));
        g_signal_connect(vadj, "notify::upper",
                         G_CALLBACK(onScrollBoundsChanged), GINT_TO_POINTER(id));
      }
      if (hadj) {
        g_signal_connect(hadj, "value-changed", G_CALLBACK(onScrollChanged),
                         GINT_TO_POINTER(id));
        g_signal_connect(hadj, "notify::page-size",
                         G_CALLBACK(onScrollBoundsChanged), GINT_TO_POINTER(id));
        g_signal_connect(hadj, "notify::upper",
                         G_CALLBACK(onScrollBoundsChanged), GINT_TO_POINTER(id));
      }
    }
    if (n.type == "scroll-view" || n.type == "scroll")
      emitScrollMetrics(id, n);
  } else if (event == "refresh") {
    // Lista path-JS con bind refresh → scroller propio (el walk
    // ascendente encontraría el scroll-view padre y el overshoot
    // dispararía el handler equivocado).
    if (n.type == "list")
      ensureListScroller(id);
    GtkWidget *target = n.w;
    while (target && !GTK_IS_SCROLLED_WINDOW(target))
      target = gtk_widget_get_parent(target);
    if (target && GTK_IS_SCROLLED_WINDOW(target) && !n.refreshWired) {
      n.refreshWired = true;
      g_signal_connect(target, "edge-overshot", G_CALLBACK(onEdgeOvershot),
                       GINT_TO_POINTER(id));
    }
  } else if (event == "endReached") {
    // Sintetizado por el reconciler desde `scroll` — la lista path-JS
    // necesita scroller propio para emitir métricas de su viewport.
    if (n.type == "list")
      ensureListScroller(id);
  } else if (event == "focus" || event == "blur") {
    // El foco cae en el widget focusable — en multiline es el
    // TextView interno, no el scrolled window.
    GtkWidget *target =
        (n.multiline && n.tv) ? GTK_WIDGET(n.tv) : n.w;
    GtkEventController *fc = gtk_event_controller_focus_new();
    g_signal_connect(fc, "enter", G_CALLBACK(onFocusIn), GINT_TO_POINTER(id));
    g_signal_connect(fc, "leave", G_CALLBACK(onFocusOut), GINT_TO_POINTER(id));
    gtk_widget_add_controller(target, fc);
  } else if (event == "pointer" || event == "hover") {
    // Un solo controller por nodo: ambos comparten enter; el attach de
    // `hover` solo usa la fase enter (emitPointer la filtra).
    if (!n.motionCtl) {
      GtkEventController *mc = gtk_event_controller_motion_new();
      g_signal_connect(mc, "enter", G_CALLBACK(onPointerEnter),
                       GINT_TO_POINTER(id));
      g_signal_connect(mc, "motion", G_CALLBACK(onPointerMotion),
                       GINT_TO_POINTER(id));
      g_signal_connect(mc, "leave", G_CALLBACK(onPointerLeave),
                       GINT_TO_POINTER(id));
      gtk_widget_add_controller(n.w, mc);
      n.motionCtl = true;
    }
  } else if (event == "contextmenu" || event == "contextMenu") {
    if (!n.ctxMenuGesture) {
      GtkGesture *g = gtk_gesture_click_new();
      gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(g),
                                    GDK_BUTTON_SECONDARY);
      g_signal_connect(g, "pressed", G_CALLBACK(onSecondaryPressed),
                       GINT_TO_POINTER(id));
      gtk_widget_add_controller(n.w, GTK_EVENT_CONTROLLER(g));
      n.ctxMenuGesture = true;
    }
  } else if (event == "key") {
    // El evento llega con el foco — el nodo lo reclama. Paridad web
    // (tabindex): un clic sobre el nodo enfocable le da el foco; el
    // gesto no reclama, el press del nodo sigue llegando.
    GtkWidget *kt = (n.multiline && n.tv) ? GTK_WIDGET(n.tv) : n.w;
    gtk_widget_set_focusable(kt, TRUE);
    GtkGesture *fg = gtk_gesture_click_new();
    g_signal_connect_swapped(fg, "pressed", G_CALLBACK(gtk_widget_grab_focus),
                             kt);
    gtk_widget_add_controller(kt, GTK_EVENT_CONTROLLER(fg));
    GtkEventController *kc = gtk_event_controller_key_new();
    g_signal_connect(kc, "key-pressed", G_CALLBACK(onKeyPressedCb),
                     GINT_TO_POINTER(id));
    gtk_widget_add_controller(kt, kc);
  } else if (event == "composition") {
    // ADR-0109: el IMContext interno del entry no es observable — se
    // alimenta un GtkIMMulticontext propio en paralelo (capture-phase
    // key controller que nunca traga): fases reales + deferral de
    // escrituras programáticas mientras hay composición.
    if (n.type == "text-input" && !n.im) {
      n.im = gtk_im_multicontext_new();
      gtk_im_context_set_client_widget(n.im, n.w);
      g_signal_connect(n.im, "preedit-start", G_CALLBACK(onImPreeditStart),
                       GINT_TO_POINTER(id));
      g_signal_connect(n.im, "preedit-changed", G_CALLBACK(onImPreeditChanged),
                       GINT_TO_POINTER(id));
      g_signal_connect(n.im, "preedit-end", G_CALLBACK(onImPreeditEnd),
                       GINT_TO_POINTER(id));
      g_signal_connect(n.im, "commit", G_CALLBACK(onImCommit),
                       GINT_TO_POINTER(id));
      GtkEventController *kc = gtk_event_controller_key_new();
      gtk_event_controller_set_propagation_phase(kc, GTK_PHASE_CAPTURE);
      g_signal_connect(kc, "key-pressed", G_CALLBACK(onImKeyPressed),
                       GINT_TO_POINTER(id));
      gtk_widget_add_controller(n.w, kc);
      GtkEventController *fc = gtk_event_controller_focus_new();
      g_signal_connect(fc, "enter", G_CALLBACK(onImFocusEnter),
                       GINT_TO_POINTER(id));
      g_signal_connect(fc, "leave", G_CALLBACK(onImFocusLeave),
                       GINT_TO_POINTER(id));
      gtk_widget_add_controller(n.w, fc);
      imSetCursorLocation(n);
    }
  } else if (event == "select") {
    // ADR-0021: el payload {start,end} sale en unidades UTF-16
    // (charToU16). Entry: notify por propiedad; TextView: mark-set.
    if (n.type == "text-input") {
      if (n.multiline && n.buf) {
        g_signal_connect(n.buf, "mark-set", G_CALLBACK(onBufSelChanged),
                         GINT_TO_POINTER(id));
      } else {
        g_signal_connect(n.w, "notify::cursor-position",
                         G_CALLBACK(onSelChanged), GINT_TO_POINTER(id));
        g_signal_connect(n.w, "notify::selection-bound",
                         G_CALLBACK(onSelChanged), GINT_TO_POINTER(id));
      }
    }
  } else if (event == "pinch") {
    if (!n.pinchGesture) {
      GtkGesture *g = gtk_gesture_zoom_new();
      g_signal_connect(g, "scale-changed", G_CALLBACK(onPinchScale),
                       GINT_TO_POINTER(id));
      g_signal_connect(g, "end", G_CALLBACK(onPinchEnd),
                       GINT_TO_POINTER(id));
      g_signal_connect(g, "cancel", G_CALLBACK(onPinchEnd),
                       GINT_TO_POINTER(id));
      gtk_widget_add_controller(n.w, GTK_EVENT_CONTROLLER(g));
      n.pinchGesture = true;
    }
  } else if (event == "longPress" || event == "pan") {
    // ADR-0179. Gesto de captura sin reclamo: rearma suppressPress al
    // empezar cada pulsación (el click de GtkButton no se observa).
    if (!n.pressReset) {
      GtkGesture *r = gtk_gesture_click_new();
      gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(r), 0);
      gtk_event_controller_set_propagation_phase(GTK_EVENT_CONTROLLER(r),
                                                 GTK_PHASE_CAPTURE);
      g_signal_connect(r, "pressed", G_CALLBACK(onPressBegin),
                       GINT_TO_POINTER(id));
      gtk_widget_add_controller(n.w, GTK_EVENT_CONTROLLER(r));
      n.pressReset = true;
    }
    if (event == "longPress" && !n.longPressGesture) {
      // Umbral del SO: gtk-long-press-time × delay-factor.
      GtkGesture *g = gtk_gesture_long_press_new();
      g_signal_connect(g, "pressed", G_CALLBACK(onLongPressed),
                       GINT_TO_POINTER(id));
      gtk_widget_add_controller(n.w, GTK_EVENT_CONTROLLER(g));
      n.longPressGesture = true;
    } else if (event == "pan" && !n.panGesture) {
      GtkGesture *g = gtk_gesture_drag_new();
      gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(g), GDK_BUTTON_PRIMARY);
      g_signal_connect(g, "drag-begin", G_CALLBACK(onPanBegin),
                       GINT_TO_POINTER(id));
      g_signal_connect(g, "drag-update", G_CALLBACK(onPanUpdate),
                       GINT_TO_POINTER(id));
      g_signal_connect(g, "drag-end", G_CALLBACK(onPanEnd),
                       GINT_TO_POINTER(id));
      g_signal_connect(g, "cancel", G_CALLBACK(onPanCancel),
                       GINT_TO_POINTER(id));
      gtk_widget_add_controller(n.w, GTK_EVENT_CONTROLLER(g));
      n.panGesture = true;
    }
  } else if (event == "submit") {
    if (n.type == "text-input" && !n.submitSignal) {
      g_signal_connect(n.w, "activate", G_CALLBACK(onEntryActivate),
                       GINT_TO_POINTER(id));
      n.submitSignal = true;
    }
  } else if (event == "shortcut") {
    // El reconciler deja el combo canónico en el payload (ADR-0179).
    modules::Json p;
    const modules::Json *c =
        modules::jsonParse(payload, p) ? p.get("combo") : nullptr;
    std::string combo = c ? c->asStr() : "";
    if (combo.empty())
      return;
    dropHotkeys(id);
    hotkeys_.push_back({id, combo});
    ensureHotkeyController();
  } else if (event == "action") {
    // ADR-0190 — el bind queda en n.events; la invocación llega por
    // AT-SPI DoAction → muxer del widget → activate → onA11yAction.
    // No hay controller GTK que instalar.
  } else if (n.type == "platform-view") {
    // ADR-0181 — el evento pertenece al vocabulario del módulo: el
    // bind ya quedó en n.events y pvEmit lo enruta cuando la factory
    // emite. No hay controller GTK que instalar.
  } else {
    warnOnce(unknownProps_, "event-pendiente", event);
  }
}

void Applicator::detachEvent(int id, const std::string &event) {
  auto it = nodes_.find(id);
  if (it == nodes_.end())
    return;
  it->second.events.erase(event);
  // Los controllers conectados quedan — cada callback hace
  // events.find() y retorna si el bind ya no existe (mismo efecto
  // que desconectar, sin guardar handler ids). Los atajos viven en un
  // registro de ventana: se retiran explícitamente.
  if (event == "shortcut")
    dropHotkeys(id);
}

void Applicator::dropHotkeys(int id) {
  hotkeys_.erase(std::remove_if(hotkeys_.begin(), hotkeys_.end(),
                                [id](const Hotkey &h) { return h.id == id; }),
                 hotkeys_.end());
}

// ADR-0190 — `semantics.actions`/`expanded` materializan GActions por
// instancia: gtk_widget_insert_action_group mete el grupo en el muxer
// del widget y la vtable genérica de gtkatspiaction lo exporta como
// org.a11y.atspi.Action (mismo mecanismo por el que GtkEntry expone
// "clipboard.cut"). Grupo "elur" → el AT ve "elur.<id>".

void Applicator::ensureA11yGroup(AppNode &n) {
  if (n.a11yGroup)
    return;
  n.a11yGroup = g_simple_action_group_new();
  // GTK exige nombre de grupo (name != NULL) — "elur" es el prefijo
  // que el AT anuncia como "elur.<id>" (sin nombre: assert GTK y el
  // grupo nunca entra al muxer — bug observado en TCK-ACTIONS).
  gtk_widget_insert_action_group(n.w, "elur", G_ACTION_GROUP(n.a11yGroup));
}

// Nombre GAction válido (alnum + '.-'; no vacío, no empieza por '.').
// El id declarado se conserva en a11yActionMap para el payload.
static std::string gActionName(const std::string &id) {
  std::string out;
  for (char c : id) {
    if (g_ascii_isalnum(c) || c == '.' || c == '-')
      out += c;
    else
      out += '-';
  }
  while (!out.empty() && out.front() == '.')
    out.erase(out.begin());
  if (out.empty() || !g_action_name_is_valid(out.c_str()))
    out = "act-" + std::to_string(std::hash<std::string>{}(id) & 0xffff);
  return out;
}

void Applicator::addA11yAction(AppNode &n, const std::string &declId,
                               const std::string &gname) {
  ensureA11yGroup(n);
  // Último escritor gana (un CSV puede nombrar "expand" sobre el
  // derivado de `expanded` y viceversa).
  if (n.a11yActionMap.count(gname))
    g_action_map_remove_action(G_ACTION_MAP(n.a11yGroup), gname.c_str());
  n.a11yActionMap[gname] = declId;
  GSimpleAction *a = g_simple_action_new(gname.c_str(), nullptr);
  g_signal_connect(a, "activate", G_CALLBACK(onA11yAction),
                   GINT_TO_POINTER(n.id));
  g_action_map_add_action(G_ACTION_MAP(n.a11yGroup), G_ACTION(a));
  g_object_unref(a);
}

void Applicator::applyA11yActions(AppNode &n, const std::string &csv) {
  // Reemplazo total (paridad Android: el CSV nuevo sustituye al set).
  // La acción derivada de `expanded` se preserva — no es del CSV.
  if (n.a11yGroup) {
    for (const auto &kv : n.a11yActionMap)
      if (kv.first != n.a11yExpanded)
        g_action_map_remove_action(G_ACTION_MAP(n.a11yGroup), kv.first.c_str());
  }
  n.a11yActionMap.clear();
  if (!n.a11yExpanded.empty())
    n.a11yActionMap[n.a11yExpanded] = n.a11yExpanded;
  for (size_t p = 0; !csv.empty();) {
    size_t comma = csv.find(',', p);
    std::string ent =
        csv.substr(p, comma == std::string::npos ? comma : comma - p);
    p = comma == std::string::npos ? csv.size() : comma + 1;
    std::string id = ent.substr(0, ent.find('|'));
    if (!id.empty())
      addA11yAction(n, id, gActionName(id));
    if (comma == std::string::npos)
      break;
  }
}

// ── Spans (ADR-0147) — rangos inline sobre nodos `text` ────────────
// Espejo de applySpans/ClickableSpan de Android: el host guarda los
// rangos parseados (n.spans) y re-materializa el PangoAttrList en cada
// update-text/prop — el texto puede venir de un binding más corto que
// los rangos declarados (clamp igual que spanTree). La medida hereda
// los attrs vía pango_layout_get_attributes del layout real.

// Offset UTF-16 → byte UTF-8. Los spans llegan en unidades UTF-16
// (semántica JS del contrato); PangoAttrList indexa bytes.
static long utf16ToByte(const char *utf8, long u16off) {
  long u16 = 0;
  const char *p = utf8;
  while (*p && u16 < u16off) {
    gunichar c = g_utf8_get_char(p);
    u16 += (c > 0xFFFF) ? 2 : 1;
    p = g_utf8_next_char(p);
  }
  return p - utf8;
}

static void spanColor(PangoAttrList *al, long bs, long be,
                      const modules::Json &v, bool bg) {
  if (v.kind != modules::Json::Str)
    return;
  GdkRGBA rgba;
  if (!gdk_rgba_parse(&rgba, v.str.c_str()))
    return;
  guint16 r = (guint16)(rgba.red * 65535 + 0.5);
  guint16 g = (guint16)(rgba.green * 65535 + 0.5);
  guint16 b = (guint16)(rgba.blue * 65535 + 0.5);
  PangoAttribute *a = bg ? pango_attr_background_new(r, g, b)
                         : pango_attr_foreground_new(r, g, b);
  a->start_index = bs;
  a->end_index = be;
  pango_attr_list_insert(al, a);
  if (rgba.alpha < 1.0) {
    a = bg ? pango_attr_background_alpha_new((guint16)(rgba.alpha * 65535))
           : pango_attr_foreground_alpha_new((guint16)(rgba.alpha * 65535));
    a->start_index = bs;
    a->end_index = be;
    pango_attr_list_insert(al, a);
  }
}

// px con unidad opcional ("12", "12px", número) → -1 si no parsea.
static double spanPx(const modules::Json &v) {
  if (v.kind == modules::Json::Num)
    return v.num;
  if (v.kind == modules::Json::Str) {
    std::string s = v.str;
    if (s.size() > 2 && s.compare(s.size() - 2, 2, "px") == 0)
      s.resize(s.size() - 2);
    char *end = nullptr;
    double d = strtod(s.c_str(), &end);
    if (end && *end == 0)
      return d;
  }
  return -1;
}

static void spanStyleAttrs(PangoAttrList *al, long bs, long be,
                           const modules::Json &style) {
  auto put = [&al, bs, be](PangoAttribute *a) {
    if (!a)
      return;
    a->start_index = bs;
    a->end_index = be;
    pango_attr_list_insert(al, a);
  };
  if (const modules::Json *c = style.get("color"))
    spanColor(al, bs, be, *c, false);
  if (const modules::Json *c = style.get("backgroundColor"))
    spanColor(al, bs, be, *c, true);
  if (const modules::Json *fs = style.get("fontSize")) {
    double px = spanPx(*fs);
    if (px > 0)
      put(pango_attr_size_new_absolute(
          (int)(px * g_app.fontScale_ * PANGO_SCALE)));
  }
  if (const modules::Json *fw = style.get("fontWeight")) {
    int w = 0;
    if (fw->kind == modules::Json::Num)
      w = (int)fw->num;
    else if (fw->kind == modules::Json::Str)
      w = fw->str == "bold" ? 700 : fw->str == "normal" ? 400 : 0;
    if (w > 0)
      put(pango_attr_weight_new((PangoWeight)(w < 100    ? 100
                                              : w > 1000 ? 1000
                                                         : w)));
  }
  if (const modules::Json *ff = style.get("fontFamily")) {
    if (ff->kind == modules::Json::Str && !ff->str.empty())
      put(pango_attr_family_new(ff->str.c_str()));
  }
  if (const modules::Json *fi = style.get("fontStyle")) {
    if (fi->kind == modules::Json::Str)
      put(pango_attr_style_new(fi->str == "italic"    ? PANGO_STYLE_ITALIC
                               : fi->str == "oblique" ? PANGO_STYLE_OBLIQUE
                                                      : PANGO_STYLE_NORMAL));
  }
  if (const modules::Json *td = style.get("textDecoration")) {
    if (td->kind == modules::Json::Str) {
      if (td->str == "underline")
        put(pango_attr_underline_new(PANGO_UNDERLINE_SINGLE));
      else if (td->str == "line-through")
        put(pango_attr_strikethrough_new(TRUE));
    }
  }
  if (const modules::Json *ls = style.get("letterSpacing")) {
    double px = spanPx(*ls);
    if (px > 0)
      put(pango_attr_letter_spacing_new(
          (int)(px * g_app.fontScale_ * PANGO_SCALE)));
  }
}

// Hit-test del click/motion sobre un link span: coords de widget →
// índice de byte del layout del label → ¿dentro de un spanLink?
static AppNode::SpanLink *spanLinkAt(AppNode &n, double x, double y) {
  if (n.spanLinks.empty() || !GTK_IS_LABEL(n.w))
    return nullptr;
  GtkLabel *lbl = GTK_LABEL(n.w);
  PangoLayout *pl = gtk_label_get_layout(lbl);
  if (!pl)
    return nullptr;
  int lx = 0, ly = 0;
  gtk_label_get_layout_offsets(lbl, &lx, &ly);
  int index = 0, trailing = 0;
  if (!pango_layout_xy_to_index(pl, (int)((x - lx) * PANGO_SCALE),
                                (int)((y - ly) * PANGO_SCALE), &index,
                                &trailing))
    return nullptr;
  index += trailing;
  for (auto &L : n.spanLinks) {
    if (index >= L.bstart && index < L.bend)
      return &L;
  }
  return nullptr;
}

static void onSpanClick(GtkGestureClick *g, int, double x, double y,
                        gpointer ud) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(ud));
  if (it == g_app.nodes_.end())
    return;
  if (getenv("ELUR_DEBUG"))
    g_warning("[span-click] id=%d x=%.0f y=%.0f links=%d", it->second.id, x, y,
              (int)it->second.spanLinks.size());
  AppNode::SpanLink *L = spanLinkAt(it->second, x, y);
  if (!L)
    return;
  // ADR-0133/0147: navegación por handler interno — el split
  // interna(router)/externa(openUrl) vive en JS igual que Android.
  g_app.callHandlerStr("__elur_span_href", L->url.c_str());
  gtk_gesture_set_state(GTK_GESTURE(g), GTK_EVENT_SEQUENCE_CLAIMED);
}

static void onSpanMotion(GtkEventControllerMotion *, double x, double y,
                         gpointer ud) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(ud));
  if (it == g_app.nodes_.end())
    return;
  bool over = spanLinkAt(it->second, x, y) != nullptr;
  gtk_widget_set_cursor_from_name(it->second.w, over ? "pointer" : "default");
}

static void onSpanMotionLeave(GtkEventControllerMotion *, gpointer ud) {
  auto it = g_app.nodes_.find(GPOINTER_TO_INT(ud));
  if (it != g_app.nodes_.end())
    gtk_widget_set_cursor_from_name(it->second.w, "default");
}

// Re-materializa attrs + links sobre el texto RENDERIZADO actual.
// Llamar tras gtk_label_set_text y tras cambiar n.spans.
static void materializeSpans(AppNode &n) {
  if (!GTK_IS_LABEL(n.w))
    return;
  n.spanLinks.clear();
  if (n.spans.kind != modules::Json::Arr || n.spans.arr.empty()) {
    gtk_label_set_attributes(GTK_LABEL(n.w), nullptr);
    return;
  }
  const char *txt = gtk_label_get_text(GTK_LABEL(n.w));
  long u16len = 0;
  {
    // largo del texto en unidades UTF-16 para clampear rangos
    gunichar2 *u = g_utf8_to_utf16(txt, -1, nullptr, &u16len, nullptr);
    g_free(u);
  }
  PangoAttrList *al = pango_attr_list_new();
  for (const modules::Json &s : n.spans.arr) {
    const modules::Json *js = s.get("start"), *je = s.get("end");
    if (s.kind != modules::Json::Obj || !js || !je ||
        js->kind != modules::Json::Num || je->kind != modules::Json::Num)
      continue;
    long st = (long)js->num, en = (long)je->num;
    st = st < 0 ? 0 : st > u16len ? u16len : st;
    en = en < st ? st : en > u16len ? u16len : en;
    if (en <= st)
      continue;
    long bs = utf16ToByte(txt, st);
    long be = utf16ToByte(txt, en);
    if (const modules::Json *sty = s.get("style"))
      if (sty->kind == modules::Json::Obj)
        spanStyleAttrs(al, bs, be, *sty);
    if (const modules::Json *h = s.get("href"))
      if (h->kind == modules::Json::Str && !h->str.empty())
        n.spanLinks.push_back({(int)bs, (int)be, h->str});
  }
  gtk_label_set_attributes(GTK_LABEL(n.w), al);
  pango_attr_list_unref(al);
  if (!n.spanLinks.empty() && !n.spanGesture) {
    n.spanGesture = true;
    GtkGesture *g = gtk_gesture_click_new();
    gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(g), 0);
    g_signal_connect(g, "released", G_CALLBACK(onSpanClick),
                     GINT_TO_POINTER(n.id));
    gtk_widget_add_controller(n.w, GTK_EVENT_CONTROLLER(g));
  }
  if (!n.spanLinks.empty() && !n.spanMotion) {
    n.spanMotion = true;
    GtkEventController *m = gtk_event_controller_motion_new();
    g_signal_connect(m, "motion", G_CALLBACK(onSpanMotion),
                     GINT_TO_POINTER(n.id));
    g_signal_connect(m, "leave", G_CALLBACK(onSpanMotionLeave),
                     GINT_TO_POINTER(n.id));
    gtk_widget_add_controller(n.w, m);
  }
}

// ── Texto / props ──────────────────────────────────────────────────

void Applicator::updateText(AppNode &n, const std::string &value) {
  n.text = value;
  if (n.absorbedBy) {
    if (GTK_IS_LABEL(n.w)) {
      gtk_label_set_text(GTK_LABEL(n.w), value.c_str());
      // El label absorbido por un button conserva sus spans (paridad
      // con el <span> interior de web y el TextView de Android).
      if (n.spans.kind == modules::Json::Arr && !n.spans.arr.empty())
        materializeSpans(n);
    }
  } else if (n.type == "text") {
    gtk_label_set_text(GTK_LABEL(n.w), value.c_str());
    // ADR-0147: con spans activos el texto nuevo exige re-materializar
    // (clamp de rangos al largo vigente — paridad renderSpans web).
    if (n.spans.kind == modules::Json::Arr && !n.spans.arr.empty())
      materializeSpans(n);
  } else if (n.type == "button") {
    gtk_button_set_label(GTK_BUTTON(n.w), value.c_str());
  } else if (n.type == "text-input") {
    if (n.imComposing) {
      // ADR-0109: pisar el value durante composición destruye el
      // preedit — difiere al end (última gana).
      n.imPending = value;
      n.imHasPending = true;
    } else {
      n.suppressSignal = true;
      gtk_editable_set_text(GTK_EDITABLE(n.w), value.c_str());
      n.suppressSignal = false;
    }
  }
  // Región viva semántica (ADR-0108 `live`): el cambio de texto se
  // anuncia — polite→MEDIUM espera silencio, assertive→HIGH corta.
  // No en el frame de montaje: paridad ARIA (solo mutaciones tras la
  // presencia de la región anuncian) y además GTK descarta el announce
  // si el contexto AT del widget aún no está realizado.
  if (n.liveLevel && n.type == "text" && n.bornCycle != applyCycle_)
    gtk_accessible_announce(GTK_ACCESSIBLE(n.w), value.c_str(),
                            n.liveLevel == 2
                                ? GTK_ACCESSIBLE_ANNOUNCEMENT_PRIORITY_HIGH
                                : GTK_ACCESSIBLE_ANNOUNCEMENT_PRIORITY_MEDIUM);
  yoga::nodeSetText(n.id);
}

// JSValue → modules::Json (vía JS_JSONStringify + mini-parser) — las
// props serializables (spans, stateStyle) se guardan como estructura
// C++ propia, sin retener JSValues fuera del flush.
static void jsToJson(JSContext *ctx, JSValueConst v, modules::Json &out) {
  out = modules::Json();
  if (JS_IsNull(v) || JS_IsUndefined(v))
    return;
  JSValue js = JS_JSONStringify(ctx, v, JS_UNDEFINED, JS_UNDEFINED);
  if (JS_IsException(js))
    return;
  const char *s = JS_ToCString(ctx, js);
  if (s) {
    modules::Json parsed;
    if (modules::jsonParse(s, parsed))
      out = std::move(parsed);
    JS_FreeCString(ctx, s);
  }
  JS_FreeValue(ctx, js);
}

void Applicator::applyProp(int id, const std::string &key, JSValueConst v,
                           JSContext *ctx) {
  auto it = nodes_.find(id);
  if (it == nodes_.end())
    return;
  AppNode &n = it->second;

  if (key == "value" && n.type == "text-input") {
    if (n.imComposing) {
      n.imPending = jsStr(ctx, v);
      n.imHasPending = true;
    } else {
      nodeSetText(n, jsStr(ctx, v));
    }
    yoga::nodeSetText(id);
  } else if (key == "placeholder" && n.type == "text-input") {
    if (n.multiline)
      warnOnce(unknownProps_, "prop-pendiente", "placeholder-multiline");
    else
      gtk_entry_set_placeholder_text(GTK_ENTRY(n.w), jsStr(ctx, v).c_str());
  } else if (key == "checked" && n.type == "switch") {
    n.suppressSignal = true;
    const std::string cs = jsStr(ctx, v);
    const bool mixed = cs == "mixed";
    const bool b = !mixed && JS_ToBool(ctx, v);
    if (GTK_IS_CHECK_BUTTON(n.w)) {
      gtk_check_button_set_inconsistent(GTK_CHECK_BUTTON(n.w), mixed);
      gtk_check_button_set_active(GTK_CHECK_BUTTON(n.w), b);
    } else {
      gtk_switch_set_active(GTK_SWITCH(n.w), b);
    }
    n.suppressSignal = false;
  } else if (key == "variant" && n.type == "switch") {
    const std::string var = jsStr(ctx, v);
    n.switchVariant = (var == "checkbox" || var == "radio") ? var : "switch";
    const bool wantCheck = n.switchVariant != "switch";
    const bool isCheck = GTK_IS_CHECK_BUTTON(n.w);
    if (wantCheck != isCheck) {
      bool curActive = isCheck
                           ? gtk_check_button_get_active(GTK_CHECK_BUTTON(n.w))
                           : gtk_switch_get_active(GTK_SWITCH(n.w));
      bool curSens = gtk_widget_get_sensitive(n.w);
      bool curVis = gtk_widget_get_visible(n.w);
      GtkWidget *nw = wantCheck ? gtk_check_button_new() : gtk_switch_new();
      gtk_widget_add_css_class(nw, "elur-node");
      gtk_widget_add_css_class(nw, nodeClass(id).c_str());
      g_object_ref_sink(nw);
      g_object_set_data(G_OBJECT(nw), "elur-id", GINT_TO_POINTER(id));
      gtk_widget_set_sensitive(nw, curSens);
      gtk_widget_set_visible(nw, curVis);
      if (wantCheck)
        gtk_check_button_set_active(GTK_CHECK_BUTTON(nw), curActive);
      else
        gtk_switch_set_active(GTK_SWITCH(nw), curActive);
      GtkWidget *par = gtk_widget_get_parent(n.w);
      if (par && GTK_IS_FIXED(par)) {
        gtk_fixed_remove(GTK_FIXED(par), n.w);
        gtk_fixed_put(GTK_FIXED(par), nw, n.layX, n.layY);
      }
      if (n.events.find("change") != n.events.end()) {
        g_signal_connect(nw, "notify::active", G_CALLBACK(onSwitchActive),
                         GINT_TO_POINTER(id));
      }
      g_object_unref(n.w);
      n.w = nw;
      yoga::nodeSetText(id);
    }
    if (GTK_IS_CHECK_BUTTON(n.w)) {
      if (n.switchVariant == "radio")
        gtk_widget_add_css_class(n.w, "elur-radio");
      else
        gtk_widget_remove_css_class(n.w, "elur-radio");
    }
    if (!n.a11yHidden && n.roleDecl < 0) {
      GtkAccessibleRole r = n.switchVariant == "radio"
                                ? GTK_ACCESSIBLE_ROLE_RADIO
                            : n.switchVariant == "checkbox"
                                ? GTK_ACCESSIBLE_ROLE_CHECKBOX
                                : GTK_ACCESSIBLE_ROLE_SWITCH;
      g_object_set(n.w, "accessible-role", r, nullptr);
    }
  } else if ((key == "progress" || key == "value") && n.type == "slider") {
    double d = 0;
    JS_ToFloat64(ctx, &d, v);
    n.suppressSignal = true;
    gtk_range_set_value(GTK_RANGE(n.w), d);
    n.suppressSignal = false;
  } else if (key == "src" && n.type == "image") {
    // ADR-0071 — pipeline de imagen (remoto/data/local): identidad
    // src+bucket, waiters dedup, cache LRU, presión live (imageLoad).
    // ADR-0204 — un src nuevo re-arma el fallback.
    n.imgUsingFallback = false;
    n.imgFailed = false;
    n.imgLoaded = false;
    imageLoad(n, jsStr(ctx, v));
    yoga::nodeSetText(id);
  } else if (key == "fallbackSrc" && n.type == "image") {
    // ADR-0204 — si el primario ya falló, un fallbackSrc que llega
    // después del error reintenta; si no, queda armado para el fallo.
    n.imgFallback = (JS_IsNull(v) || JS_IsUndefined(v)) ? "" : jsStr(ctx, v);
    if (n.imgFailed && !n.imgSrc.empty()) {
      n.imgFailed = false;
      n.imgUsingFallback = false;
      imageLoad(n, n.imgSrc);
    }
  } else if (key == "scrollTop" &&
             (n.type == "scroll-view" || n.type == "scroll" ||
              n.type == "list")) {
    if (n.type == "list")
      ensureListScroller(id);
    if (!GTK_IS_SCROLLED_WINDOW(n.w))
      return;
    double d = 0;
    JS_ToFloat64(ctx, &d, v);
    n.suppressSignal = true;
    gtk_adjustment_set_value(
        gtk_scrolled_window_get_vadjustment(GTK_SCROLLED_WINDOW(n.w)), d);
    n.suppressSignal = false;
  } else if (key == "scrollLeft" &&
             (n.type == "scroll-view" || n.type == "scroll" ||
              n.type == "list")) {
    if (n.type == "list")
      ensureListScroller(id);
    if (!GTK_IS_SCROLLED_WINDOW(n.w))
      return;
    double d = 0;
    JS_ToFloat64(ctx, &d, v);
    n.suppressSignal = true;
    gtk_adjustment_set_value(
        gtk_scrolled_window_get_hadjustment(GTK_SCROLLED_WINDOW(n.w)), d);
    n.suppressSignal = false;
  } else if (key == "horizontal" &&
             (n.type == "scroll-view" || n.type == "scroll" ||
              n.type == "list")) {
    if (n.type == "list")
      ensureListScroller(id);
    n.horizontal = JS_ToBool(ctx, v);
    if (GTK_IS_SCROLLED_WINDOW(n.w)) {
      gtk_scrolled_window_set_policy(
          GTK_SCROLLED_WINDOW(n.w), GTK_POLICY_AUTOMATIC,
          n.horizontal ? GTK_POLICY_NEVER : GTK_POLICY_AUTOMATIC);
    }
    if (n.columns <= 1) {
      std::string dir = n.horizontal ? (n.inverted ? "row-reverse" : "row")
                                     : (n.inverted ? "column-reverse" : "column");
      yoga::nodeSetStyle(id, "flexDirection", false, 0, dir);
    }
  } else if (key == "inverted" &&
             (n.type == "scroll-view" || n.type == "scroll" ||
              n.type == "list")) {
    if (n.type == "list")
      ensureListScroller(id);
    n.inverted = JS_ToBool(ctx, v);
    if (n.columns <= 1) {
      std::string dir = n.horizontal ? (n.inverted ? "row-reverse" : "row")
                                     : (n.inverted ? "column-reverse" : "column");
      yoga::nodeSetStyle(id, "flexDirection", false, 0, dir);
    }
  } else if (key == "paging" &&
             (n.type == "scroll-view" || n.type == "scroll" ||
              n.type == "list")) {
    if (n.type == "list")
      ensureListScroller(id);
    n.paging = JS_ToBool(ctx, v);
  } else if (key == "columns" && n.type == "list") {
    int32_t cols = 1;
    JS_ToInt32(ctx, &cols, v);
    n.columns = std::max(1, cols);
    if (n.columns > 1) {
      yoga::nodeSetStyle(id, "flexDirection", false, 0, "row");
      yoga::nodeSetStyle(id, "flexWrap", false, 0, "wrap");
      char wb[32], pct[32];
      snprintf(pct, sizeof(pct), "%s%%",
               g_ascii_dtostr(wb, sizeof(wb), 100.0 / (double)n.columns));
      for (int cid : n.listChildren) {
        auto ci = nodes_.find(cid);
        // flexBasis+shrink, no width: el margin del template descuenta
        // dentro de la celda (semántica 1fr de grid; con width N*33%
        // +margins desbordaba y wrappaba a columnas de menos).
        if (ci != nodes_.end() && !ci->second.hasExplicitWidth)
          yoga::nodeSetStyle(cid, "flexBasis", false, 0, pct);
      }
    } else {
      std::string dir = n.horizontal ? (n.inverted ? "row-reverse" : "row")
                                     : (n.inverted ? "column-reverse" : "column");
      yoga::nodeSetStyle(id, "flexDirection", false, 0, dir);
      yoga::nodeSetStyle(id, "flexWrap", false, 0, "nowrap");
      for (int cid : n.listChildren) {
        auto ci = nodes_.find(cid);
        if (ci != nodes_.end() && !ci->second.hasExplicitWidth) {
          ci->second.colBasis = -1;
          yoga::nodeSetStyle(cid, "flexBasis", false, 0, "auto");
        }
      }
    }
  } else if (key == "refreshing") {
    if (n.type == "list")
      ensureListScroller(id);
    n.refreshing = JS_ToBool(ctx, v);
    if (n.refreshing)
      gtk_widget_add_css_class(n.w, "elur-refreshing");
    else
      gtk_widget_remove_css_class(n.w, "elur-refreshing");
  } else if (key == "endReachedThreshold") {
    // Consumido por el reconciler (auto-wire sobre `scroll`).
  } else if (key == "min" && n.type == "slider") {
    double d = 0;
    JS_ToFloat64(ctx, &d, v);
    GtkAdjustment *a = gtk_range_get_adjustment(GTK_RANGE(n.w));
    gtk_range_set_range(GTK_RANGE(n.w), d, gtk_adjustment_get_upper(a));
  } else if (key == "max" && n.type == "slider") {
    double d = 0;
    JS_ToFloat64(ctx, &d, v);
    GtkAdjustment *a = gtk_range_get_adjustment(GTK_RANGE(n.w));
    gtk_range_set_range(GTK_RANGE(n.w), gtk_adjustment_get_lower(a), d);
  } else if (key == "step" && n.type == "slider") {
    double d = 1;
    JS_ToFloat64(ctx, &d, v);
    if (d > 0.0) {
      GtkAdjustment *a = gtk_range_get_adjustment(GTK_RANGE(n.w));
      gtk_adjustment_set_step_increment(a, d);
      gtk_range_set_increments(GTK_RANGE(n.w), d, d * 5.0);
    }
  } else if (key == "editable" && n.type == "text-input") {
    if (n.multiline && n.tv)
      gtk_text_view_set_editable(n.tv, JS_ToBool(ctx, v));
    else
      gtk_editable_set_editable(GTK_EDITABLE(n.w), JS_ToBool(ctx, v));
  } else if (key == "enabled" || key == "disabled") {
    gtk_widget_set_sensitive(n.w, key == "enabled" ? JS_ToBool(ctx, v)
                                                   : !JS_ToBool(ctx, v));
  } else if ((key == "keyboard" || key == "keyboardType") &&
             n.type == "text-input") {
    // ADR-0021: intención → input purpose (paridad InputType Android).
    // La prop del vocabulario es `keyboard`; `keyboardType` era el
    // nombre interno con el que este aplicador nació (nunca llegaba).
    std::string s = jsStr(ctx, v);
    GtkInputPurpose p = GTK_INPUT_PURPOSE_FREE_FORM;
    if (s == "number" || s == "numeric")
      p = GTK_INPUT_PURPOSE_DIGITS;
    else if (s == "decimal")
      p = GTK_INPUT_PURPOSE_NUMBER;
    else if (s == "email")
      p = GTK_INPUT_PURPOSE_EMAIL;
    else if (s == "phone" || s == "tel")
      p = GTK_INPUT_PURPOSE_PHONE;
    else if (s == "url")
      p = GTK_INPUT_PURPOSE_URL;
    else if (s == "password")
      p = GTK_INPUT_PURPOSE_PASSWORD;
    if (n.multiline && n.tv) {
      gtk_text_view_set_input_purpose(n.tv, p);
    } else {
      gtk_entry_set_input_purpose(GTK_ENTRY(n.w), p);
      // El purpose es solo un hint al IM: el enmascarado lo da
      // visibility (Android: TYPE_TEXT_VARIATION_PASSWORD enmascara).
      gtk_entry_set_visibility(GTK_ENTRY(n.w), s != "password");
    }
  } else if (key == "maxlength" && n.type == "text-input") {
    // Unidades UTF-16 (paridad web/Android): el enforce vive en
    // onInsertText — gtk_entry_set_max_length cuenta code points y
    // difiere fuera del BMP.
    int32_t m = 0;
    JS_ToInt32(ctx, &m, v);
    n.maxLenU16 = m > 0 ? m : 0;
  } else if (key == "multiline" && n.type == "text-input") {
    // ADR-0216 — GtkEntry no hace multilínea: swap a
    // GtkScrolledWindow+GtkTextView preservando estado, y re-enlaza
    // los eventos ya attachados (los controllers quedaron en el
    // widget viejo).
    bool on = JS_ToBool(ctx, v);
    if (!on || n.multiline)
      return;
    std::string cur = nodeText(n);
    bool editable = !GTK_IS_EDITABLE(n.w) ||
                    gtk_editable_get_editable(GTK_EDITABLE(n.w));
    GtkWidget *par = gtk_widget_get_parent(n.w);
    GtkWidget *sw = gtk_scrolled_window_new();
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(sw),
                                   GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_scrolled_window_set_propagate_natural_height(
        GTK_SCROLLED_WINDOW(sw), TRUE);
    gtk_widget_add_css_class(sw, "elur-node");
    gtk_widget_add_css_class(sw, nodeClass(n.id).c_str());
    GtkWidget *t = gtk_text_view_new();
    gtk_widget_add_css_class(t, "elur-node");
    gtk_text_view_set_wrap_mode(GTK_TEXT_VIEW(t), GTK_WRAP_WORD_CHAR);
    gtk_text_view_set_editable(GTK_TEXT_VIEW(t), editable);
    gtk_text_view_set_accepts_tab(GTK_TEXT_VIEW(t), FALSE);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(sw), t);
    n.multiline = true;
    n.tv = GTK_TEXT_VIEW(t);
    n.buf = gtk_text_view_get_buffer(GTK_TEXT_VIEW(t));
    g_signal_connect(n.buf, "insert-text", G_CALLBACK(onBufInsertText),
                     GINT_TO_POINTER(n.id));
    if (par && GTK_IS_FIXED(par)) {
      gtk_fixed_remove(GTK_FIXED(par), n.w);
      gtk_fixed_put(GTK_FIXED(par), sw, n.layX, n.layY);
    }
    n.w = sw;
    nodeSetText(n, cur);
    if (n.layH > 0)
      gtk_widget_set_size_request(sw, -1, (int)n.layH);
    // Re-enlaza handlers ya attachados al widget viejo — copia antes
    // de iterar: attachEvent inserta en el mismo mapa.
    std::vector<std::string> evs;
    evs.reserve(n.events.size());
    for (auto &kv : n.events)
      evs.push_back(kv.first);
    for (auto &ev : evs) {
      auto &b = n.events[ev];
      attachEvent(n.id, ev, b.handler, b.continuous, b.payload);
    }
  } else if (key == "rows" && n.type == "text-input") {
    // ADR-0216 — alto en líneas de texto (paridad android minLines):
    // fontSizePx × factor de línea del estilo (1.35 ≈ metrics default).
    int32_t rows = 0;
    JS_ToInt32(ctx, &rows, v);
    if (rows > 0 && n.multiline && n.w) {
      float lh = n.fontSizePx > 0 ? n.fontSizePx * 1.35f : 19.f;
      gtk_widget_set_size_request(n.w, -1, (int)(rows * lh));
    }
  } else if (key == "sticky") {
    // ADR-0150 — pin al borde top del scroll ancestro (paridad
    // android/windows): number = offset px, true = 0.
    bool on = JS_ToBool(ctx, v);
    float th = 0;
    if (on && JS_IsNumber(v)) {
      double d = 0;
      JS_ToFloat64(ctx, &d, v);
      th = (float)d;
    }
    n.sticky = on;
    n.stickyTop = th;
    n.stickyBaseValid = false;
    if (!on) {
      if (n.stickyShift != 0 && gtk_widget_get_parent(n.w)) {
        n.stickyShift = 0;
        gtk_fixed_move(GTK_FIXED(gtk_widget_get_parent(n.w)), n.w, n.layX,
                       n.layY);
      }
      n.stickyScroll = nullptr;
    } else if (!n.stickyHooked) {
      // Ancestro scroll por el árbol de widgets (los nodos no guardan
      // parentId — mismo criterio que windows).
      GtkWidget *p = gtk_widget_get_parent(n.w);
      while (p && !GTK_IS_SCROLLED_WINDOW(p))
        p = gtk_widget_get_parent(p);
      if (!p) {
        warnOnce(unknownProps_, "prop-pendiente", "sticky-fuera-de-scroll");
        n.sticky = false;
      } else {
        n.stickyScroll = p;
        n.stickyHooked = true;
        g_signal_connect(
            gtk_scrolled_window_get_vadjustment(GTK_SCROLLED_WINDOW(p)),
            "value-changed", G_CALLBACK(onStickyScroll), GINT_TO_POINTER(n.id));
        applySticky(n);
      }
    }
  } else if (key == "selection" && n.type == "text-input") {
    // ADR-0021 write-only: {start,end} en unidades UTF-16 → caracteres.
    if (JS_IsObject(v)) {
      JSValue s = JS_GetPropertyStr(ctx, v, "start");
      JSValue e = JS_GetPropertyStr(ctx, v, "end");
      int32_t a = 0, b = 0;
      JS_ToInt32(ctx, &a, s);
      if (JS_IsUndefined(e))
        b = a;
      else
        JS_ToInt32(ctx, &b, e);
      JS_FreeValue(ctx, s);
      JS_FreeValue(ctx, e);
      std::string txt = nodeText(n);
      nodeSelectRegion(n, u16ToChar(txt.c_str(), a),
                       u16ToChar(txt.c_str(), b));
    }
  } else if (key == "maxLines" && n.type == "text") {
    int32_t lines = 0;
    JS_ToInt32(ctx, &lines, v);
    gtk_label_set_lines(GTK_LABEL(n.w), lines > 0 ? lines : 0);
    // GtkLabel solo recorta `lines` si hay ellipsize; sin textOverflow
    // explícito usamos END (el equivalente a clip+ellipsis del SO).
    if (lines > 0 &&
        gtk_label_get_ellipsize(GTK_LABEL(n.w)) == PANGO_ELLIPSIZE_NONE) {
      gtk_label_set_ellipsize(GTK_LABEL(n.w), PANGO_ELLIPSIZE_END);
    }
    yoga::nodeSetText(id);
  } else if (key == "textOverflow" && n.type == "text") {
    const std::string s = jsStr(ctx, v);
    gtk_label_set_ellipsize(
        GTK_LABEL(n.w),
        s == "ellipsis"   ? PANGO_ELLIPSIZE_END
        : s == "middle"   ? PANGO_ELLIPSIZE_MIDDLE
        : s == "start"    ? PANGO_ELLIPSIZE_START
                          : PANGO_ELLIPSIZE_NONE);
    yoga::nodeSetText(id);
  } else if (key == "selectable" && n.type == "text") {
    gtk_label_set_selectable(GTK_LABEL(n.w), JS_ToBool(ctx, v));
  } else if (key == "readOnly" && n.type == "text-input") {
    gtk_editable_set_editable(GTK_EDITABLE(n.w), !JS_ToBool(ctx, v));
  } else if (key == "autoCapitalize" && n.type == "text-input") {
    const std::string s = jsStr(ctx, v);
    GtkInputHints hints = gtk_entry_get_input_hints(GTK_ENTRY(n.w));
    const GtkInputHints caps = static_cast<GtkInputHints>(
        GTK_INPUT_HINT_UPPERCASE_SENTENCES |
        GTK_INPUT_HINT_UPPERCASE_WORDS |
        GTK_INPUT_HINT_UPPERCASE_CHARS);
    hints = static_cast<GtkInputHints>(hints & ~caps);
    if (s == "sentences")
      hints = static_cast<GtkInputHints>(
          hints | GTK_INPUT_HINT_UPPERCASE_SENTENCES);
    else if (s == "words")
      hints = static_cast<GtkInputHints>(
          hints | GTK_INPUT_HINT_UPPERCASE_WORDS);
    else if (s == "characters")
      hints = static_cast<GtkInputHints>(
          hints | GTK_INPUT_HINT_UPPERCASE_CHARS);
    gtk_entry_set_input_hints(GTK_ENTRY(n.w), hints);
  } else if (key == "spellcheck" && n.type == "text-input") {
    GtkInputHints hints = gtk_entry_get_input_hints(GTK_ENTRY(n.w));
    hints = JS_ToBool(ctx, v)
                ? static_cast<GtkInputHints>(
                      hints | GTK_INPUT_HINT_SPELLCHECK)
                : static_cast<GtkInputHints>(
                      hints & ~GTK_INPUT_HINT_SPELLCHECK);
    gtk_entry_set_input_hints(GTK_ENTRY(n.w), hints);
  } else if (key == "autocomplete" || key == "enterkey" ||
             key == "renderPolicy" || key == "layoutParams") {
    // Aceptadas sin portador en el SO (ADR-0178, nivel `approx`):
    // autocomplete — GTK4 no tiene framework de autofill; enterkey —
    // sin teclado virtual con tecla de acción (Enter = submit);
    // renderPolicy — una sola superficie de render (como web);
    // layoutParams — sin delegados de layout registrados (como web).
  } else if (key == "href") {
    // ADR-0133 — el reconciler ya convirtió href→press+as:"a"; el
    // host aporta cursor pointer vía el attach de press.
    gtk_widget_set_cursor_from_name(n.w, "pointer");
  } else if (key == "dir") {
    // Paridad Android (ElurRenderer "dir"): dirección de layout y de
    // texto — gtk_widget_set_direction afecta al orden de hijos en
    // contenedores y al bidi del texto (vocabulario: "ltr"/"rtl").
    std::string s = jsStr(ctx, v);
    const bool rtl = s == "rtl";
    gtk_widget_set_direction(n.w, rtl ? GTK_TEXT_DIR_RTL : GTK_TEXT_DIR_LTR);
    // CSS dir ≈ text-align:start en hojas de texto: el ink se alinea
    // al borde start del rect. Con wrap=TRUE el PangoLayout ocupa todo
    // el ancho y xalign no tiene espacio libre — la alineación intra-
    // layout la manda justify. Un textAlign explícito gana (n.alignSet).
    if (n.type == "text" && !n.alignSet)
      gtk_label_set_justify(GTK_LABEL(n.w),
                            rtl ? GTK_JUSTIFY_RIGHT : GTK_JUSTIFY_LEFT);
  } else if (key == "as") {
    // Paridad Android: solo h1–h6 materializan rol (heading para AT —
    // el resto de etiquetas se ignora igual que setAccessibilityHeading).
    // GTK4 permite accessible-role por instancia + ROLE_DESCRIPTION con
    // la etiqueta original.
    std::string s = jsStr(ctx, v);
    if (s.size() == 2 && s[0] == 'h' && s[1] >= '1' && s[1] <= '6') {
      g_object_set(n.w, "accessible-role", GTK_ACCESSIBLE_ROLE_HEADING,
                   nullptr);
      GtkAccessible *acc = GTK_ACCESSIBLE(n.w);
      gtk_accessible_update_property(
          acc, GTK_ACCESSIBLE_PROPERTY_ROLE_DESCRIPTION, s.c_str(), -1);
    }
  } else if (key == "shell" || key == "activeTab") {
    // Barra de tabs del shell = cromo móvil (BottomNavigationView) sin
    // equivalente en el host desktop — ADR-0177, nivel `no`.
    warnOnce(unknownProps_, "prop-pendiente", key + "@" + n.type);
  } else if (key == "spans" && n.type == "text") {
    // ADR-0147 — rangos inline ya validados por el reconciler
    // (validateTextSpans: todo-o-nada). Se serializan a Json propio
    // para materializar PangoAttrList + links fuera del flush.
    modules::Json parsed;
    jsToJson(ctx, v, parsed);
    n.spans =
        parsed.kind == modules::Json::Arr ? std::move(parsed) : modules::Json();
    materializeSpans(n);
  } else if (key == "draw" && n.type == "canvas") {
    modules::Json parsed;
    jsToJson(ctx, v, parsed);
    n.canvasDraw =
        parsed.kind == modules::Json::Arr ? std::move(parsed) : modules::Json();
    gtk_widget_queue_draw(n.w);
  } else if (key == "stateStyle") {
    // ADR-0131 — variantes por estado → reglas `.elur-n<ID>:<pseudo>`
    // en el CssProvider del nodo (applyVisualCss). El cambio de estado
    // lo resuelve GTK en GPU/render — no cruza el puente JS.
    modules::Json parsed;
    jsToJson(ctx, v, parsed);
    n.stateStyle =
        parsed.kind == modules::Json::Obj ? std::move(parsed) : modules::Json();
    applyVisualCss(n);
  } else if (key == "animate") {
    // ADR-0023 — spec declarativa → tick propio (curvas por prop sobre
    // keyframes; opacity + transform). Último spec gana.
    modules::Json parsed;
    jsToJson(ctx, v, parsed);
    n.animSpec =
        parsed.kind == modules::Json::Obj ? std::move(parsed) : modules::Json();
    playNodeAnim(n, false);
  } else if (key == "animate-exit") {
    // ADR-0023 v2 — spec guardada; corre al delete-node con el widget
    // retenido como overlay (remove-child difiere el detach).
    modules::Json parsed;
    jsToJson(ctx, v, parsed);
    n.exitSpec =
        parsed.kind == modules::Json::Obj ? std::move(parsed) : modules::Json();
  } else {
    warnOnce(unknownProps_, "prop", key + "@" + n.type);
  }
}

// ── Semántica → AT-SPI (ADR-0108/0117/0152) ────────────────────────
// El vocabulario viaja por `update-semantics`; aquí cada clave
// materializa en el GtkAccessible del widget (el AT context lo exporta
// al bus a11y de la sesión — Orca/AT-SPI lo lee). null retira la clave
// (reset_state/property — mismo tag que update-style).
//
// `role` por instancia = propiedad `accessible-role` del widget +
// ROLE_DESCRIPTION con el nombre ARIA original (paridad con el
// roleDescription de Android). checked soporta tristate nativo
// (GTK_ACCESSIBLE_TRISTATE_MIXED — exacto, donde Android aproxima).

bool elurAriaRole(const std::string &s, GtkAccessibleRole &out) {
  struct R {
    const char *aria;
    GtkAccessibleRole role;
  };
  static const R MAP[] = {
      {"button", GTK_ACCESSIBLE_ROLE_BUTTON},
      {"link", GTK_ACCESSIBLE_ROLE_LINK},
      {"img", GTK_ACCESSIBLE_ROLE_IMG},
      {"image", GTK_ACCESSIBLE_ROLE_IMG},
      {"checkbox", GTK_ACCESSIBLE_ROLE_CHECKBOX},
      {"radio", GTK_ACCESSIBLE_ROLE_RADIO},
      {"switch", GTK_ACCESSIBLE_ROLE_SWITCH},
      {"slider", GTK_ACCESSIBLE_ROLE_SLIDER},
      {"progressbar", GTK_ACCESSIBLE_ROLE_PROGRESS_BAR},
      {"tab", GTK_ACCESSIBLE_ROLE_TAB},
      {"tablist", GTK_ACCESSIBLE_ROLE_TAB_LIST},
      {"tabpanel", GTK_ACCESSIBLE_ROLE_TAB_PANEL},
      {"list", GTK_ACCESSIBLE_ROLE_LIST},
      {"listitem", GTK_ACCESSIBLE_ROLE_LIST_ITEM},
      {"menu", GTK_ACCESSIBLE_ROLE_MENU},
      {"menubar", GTK_ACCESSIBLE_ROLE_MENU_BAR},
      {"menuitem", GTK_ACCESSIBLE_ROLE_MENU_ITEM},
      {"menuitemcheckbox", GTK_ACCESSIBLE_ROLE_MENU_ITEM_CHECKBOX},
      {"menuitemradio", GTK_ACCESSIBLE_ROLE_MENU_ITEM_RADIO},
      {"textbox", GTK_ACCESSIBLE_ROLE_TEXT_BOX},
      {"searchbox", GTK_ACCESSIBLE_ROLE_SEARCH_BOX},
      {"alert", GTK_ACCESSIBLE_ROLE_ALERT},
      {"alertdialog", GTK_ACCESSIBLE_ROLE_ALERT_DIALOG},
      {"dialog", GTK_ACCESSIBLE_ROLE_DIALOG},
      {"document", GTK_ACCESSIBLE_ROLE_DOCUMENT},
      {"group", GTK_ACCESSIBLE_ROLE_GROUP},
      {"grid", GTK_ACCESSIBLE_ROLE_GRID},
      {"gridcell", GTK_ACCESSIBLE_ROLE_GRID_CELL},
      {"row", GTK_ACCESSIBLE_ROLE_ROW},
      {"combobox", GTK_ACCESSIBLE_ROLE_COMBO_BOX},
      {"none", GTK_ACCESSIBLE_ROLE_NONE},
      {"presentation", GTK_ACCESSIBLE_ROLE_PRESENTATION},
  };
  for (const R &r : MAP)
    if (s == r.aria) {
      out = r.role;
      return true;
    }
  return false;
}

void Applicator::applySemantics(int id, JSContext *ctx, JSValueConst op) {
  auto it = nodes_.find(id);
  if (it == nodes_.end())
    return;
  AppNode &n = it->second;
  GtkAccessible *acc = GTK_ACCESSIBLE(n.w);
  JSValue sem = jsGet(ctx, op, "semantics");
  JSPropertyEnum *tab = nullptr;
  uint32_t cnt = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &cnt, sem,
                             JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
    for (uint32_t i = 0; i < cnt; i++) {
      JSValue kv = JS_GetProperty(ctx, sem, tab[i].atom);
      JSValue kk = JS_AtomToValue(ctx, tab[i].atom);
      std::string key = jsStr(ctx, kk);
      bool isNull = JS_IsNull(kv) || JS_IsUndefined(kv);
      std::string s = jsStr(ctx, kv);
      double num = 0;
      JS_ToFloat64(ctx, &num, kv);
      bool b = JS_ToBool(ctx, kv);

      if (key == "label") {
        if (isNull)
          gtk_accessible_reset_property(acc, GTK_ACCESSIBLE_PROPERTY_LABEL);
        else
          gtk_accessible_update_property(acc, GTK_ACCESSIBLE_PROPERTY_LABEL,
                                         s.c_str(), -1);
      } else if (key == "accessible") {
        // false → fuera del árbol AT: accessible-role NONE/PRESENTATION
        // (STATE_HIDDEN es solo un flag informativo — el bridge sigue
        // publicando el nodo). Se restaura el rol natural al salir.
        if (isNull || b) {
          if (n.a11yHidden) {
            int r = n.roleDecl >= 0    ? n.roleDecl
                    : n.savedRole >= 0 ? n.savedRole
                                       : GTK_ACCESSIBLE_ROLE_WIDGET;
            g_object_set(n.w, "accessible-role", r, nullptr);
            n.a11yHidden = false;
          }
        } else if (!n.a11yHidden) {
          n.savedRole = gtk_accessible_get_accessible_role(acc);
          g_object_set(n.w, "accessible-role", GTK_ACCESSIBLE_ROLE_NONE,
                       nullptr);
          n.a11yHidden = true;
        }
      } else if (key == "role") {
        if (isNull) {
          n.roleDecl = -1;
          if (!n.a11yHidden)
            g_object_set(n.w, "accessible-role", GTK_ACCESSIBLE_ROLE_WIDGET,
                         nullptr);
          gtk_accessible_reset_property(
              acc, GTK_ACCESSIBLE_PROPERTY_ROLE_DESCRIPTION);
        } else {
          GtkAccessibleRole r;
          if (elurAriaRole(s, r)) {
            n.roleDecl = r;
            if (!n.a11yHidden)
              g_object_set(n.w, "accessible-role", r, nullptr);
          }
          // Paridad Android (roleDescription): el nombre ARIA siempre
          // se conserva — lo lee el AT para roles sin equivalente.
          gtk_accessible_update_property(
              acc, GTK_ACCESSIBLE_PROPERTY_ROLE_DESCRIPTION, s.c_str(), -1);
        }
      } else if (key == "live") {
        n.liveLevel = isNull ? 0 : s == "assertive" ? 2 : s == "polite" ? 1 : 0;
      } else if (key == "checked") {
        // ADR-0117: materializa widget Y a11y — mixed = tristate real.
        if (n.type == "switch" && !isNull) {
          n.suppressSignal = true;
          if (GTK_IS_CHECK_BUTTON(n.w)) {
            gtk_check_button_set_inconsistent(GTK_CHECK_BUTTON(n.w),
                                              s == "mixed");
            gtk_check_button_set_active(GTK_CHECK_BUTTON(n.w),
                                        s != "mixed" && b);
          } else {
            gtk_switch_set_active(GTK_SWITCH(n.w), s != "mixed" && b);
          }
          n.suppressSignal = false;
        }
        if (isNull)
          gtk_accessible_reset_state(acc, GTK_ACCESSIBLE_STATE_CHECKED);
        else
          gtk_accessible_update_state(acc, GTK_ACCESSIBLE_STATE_CHECKED,
                                      s == "mixed"
                                          ? GTK_ACCESSIBLE_TRISTATE_MIXED
                                      : b ? GTK_ACCESSIBLE_TRISTATE_TRUE
                                          : GTK_ACCESSIBLE_TRISTATE_FALSE,
                                      -1);
      } else if (key == "selected") {
        if (isNull)
          gtk_accessible_reset_state(acc, GTK_ACCESSIBLE_STATE_SELECTED);
        else
          gtk_accessible_update_state(acc, GTK_ACCESSIBLE_STATE_SELECTED,
                                      b ? TRUE : FALSE, -1);
      } else if (key == "disabled") {
        // Materializa interacción (Android: isEnabled) + estado a11y.
        if (!isNull)
          gtk_widget_set_sensitive(n.w, !b);
        if (isNull)
          gtk_accessible_reset_state(acc, GTK_ACCESSIBLE_STATE_DISABLED);
        else
          gtk_accessible_update_state(acc, GTK_ACCESSIBLE_STATE_DISABLED,
                                      b ? TRUE : FALSE, -1);
      } else if (key == "hint") {
        if (isNull)
          gtk_accessible_reset_property(acc,
                                        GTK_ACCESSIBLE_PROPERTY_DESCRIPTION);
        else
          gtk_accessible_update_property(
              acc, GTK_ACCESSIBLE_PROPERTY_DESCRIPTION, s.c_str(), -1);
      } else if (key == "focused") {
        if (!isNull && b) {
          gtk_widget_grab_focus(n.w);
        } else if (!isNull && !b) {
          GtkRoot *root = gtk_widget_get_root(n.w);
          if (root && gtk_root_get_focus(root) == n.w)
            gtk_root_set_focus(root, nullptr);
        }
      } else if (key == "focusable") {
        // null retira → default del widget (form controls sí, resto no).
        bool def = n.type == "text-input" || n.type == "button" ||
                   n.type == "switch" || n.type == "slider";
        gtk_widget_set_focusable(n.w, isNull ? def : b);
      } else if (key == "expanded") {
        if (isNull)
          gtk_accessible_reset_state(acc, GTK_ACCESSIBLE_STATE_EXPANDED);
        else
          gtk_accessible_update_state(acc, GTK_ACCESSIBLE_STATE_EXPANDED,
                                      b ? TRUE : FALSE, -1);
        // ADR-0190: el estado deriva la acción invocable (paridad
        // Android: m.expanded → ACTION_EXPAND/COLLAPSE).
        const char *want = isNull ? "" : (b ? "collapse" : "expand");
        if (n.a11yExpanded != want) {
          if (n.a11yGroup && !n.a11yExpanded.empty()) {
            g_action_map_remove_action(G_ACTION_MAP(n.a11yGroup),
                                       n.a11yExpanded.c_str());
            n.a11yActionMap.erase(n.a11yExpanded);
          }
          n.a11yExpanded = want;
          if (*want)
            addA11yAction(n, want, want);
        }
      } else if (key == "invalid") {
        GtkAccessibleInvalidState inv =
            isNull            ? GTK_ACCESSIBLE_INVALID_FALSE
            : s == "grammar"  ? GTK_ACCESSIBLE_INVALID_GRAMMAR
            : s == "spelling" ? GTK_ACCESSIBLE_INVALID_SPELLING
            : b               ? GTK_ACCESSIBLE_INVALID_TRUE
                              : GTK_ACCESSIBLE_INVALID_FALSE;
        gtk_accessible_update_state(acc, GTK_ACCESSIBLE_STATE_INVALID, inv, -1);
      } else if (key == "required") {
        if (isNull)
          gtk_accessible_reset_property(acc, GTK_ACCESSIBLE_PROPERTY_REQUIRED);
        else
          gtk_accessible_update_property(acc, GTK_ACCESSIBLE_PROPERTY_REQUIRED,
                                         b ? TRUE : FALSE, -1);
      } else if (key == "valueMin" || key == "valueMax" || key == "valueNow") {
        GtkAccessibleProperty p =
            key == "valueMin"   ? GTK_ACCESSIBLE_PROPERTY_VALUE_MIN
            : key == "valueMax" ? GTK_ACCESSIBLE_PROPERTY_VALUE_MAX
                                : GTK_ACCESSIBLE_PROPERTY_VALUE_NOW;
        if (isNull)
          gtk_accessible_reset_property(acc, p);
        else
          gtk_accessible_update_property(acc, p, num, -1);
      } else if (key == "valueText") {
        if (isNull)
          gtk_accessible_reset_property(acc,
                                        GTK_ACCESSIBLE_PROPERTY_VALUE_TEXT);
        else
          gtk_accessible_update_property(
              acc, GTK_ACCESSIBLE_PROPERTY_VALUE_TEXT, s.c_str(), -1);
      } else if (key == "actions") {
        // ADR-0190: acciones por instancia vía GtkActionMuxer →
        // org.a11y.atspi.Action. La etiqueta (id|Label) no tiene canal
        // AT-SPI — el AT anuncia el id (approx).
        applyA11yActions(n, isNull ? "" : s);
      } else {
        warnOnce(unknownProps_, "semantics", key);
      }
      JS_FreeValue(ctx, kv);
      JS_FreeValue(ctx, kk);
    }
    JS_FreePropertyEnum(ctx, tab, cnt);
  }
  JS_FreeValue(ctx, sem);
}

// ── Estilo visual → GTK CSS ────────────────────────────────────────

// Números a CSS con punto decimal — en locale es_* snprintf emite
// "1,5" que el parser CSS de GTK descarta (la propiedad entera muere:
// p.ej. `border: 1,5px solid …` → sin borde). Mismo fix que el trace.
static char *cssNum(double v, char *b) {
  snprintf(b, 24, "%.4g", v);
  for (char *p = b; *p; p++)
    if (*p == ',')
      *p = '.';
  return b;
}

// TRANSFORM_STYLE_KEYS — update-style llega por clave pero CSS
// transform es una propiedad única (ADR-0038); las partes se guardan
// en n.visual y se recomponen en applyVisualCss.
static bool isTransformKey(const std::string &k) {
  return k == "translateX" || k == "translateY" || k == "scaleX" ||
         k == "scaleY" || k == "rotate";
}

void Applicator::applyStyle(int id, const std::string &key, bool isNum,
                            double num, const std::string &str) {
  auto it = nodes_.find(id);
  if (it == nodes_.end())
    return;
  AppNode &n = it->second;
  if (key == "width")
    n.hasExplicitWidth = isNum || !str.empty();

  // Rama Yoga (geometría) — nodeSetStyle decide si afecta layout.
  yoga::nodeSetStyle(id, key, isNum, num, str);

  // Padding en el widget (port de applyLeafPadding Android): solo hojas
  // — en contenedores el padding es puro Yoga (la ViewGroup es inerte).
  // Precedencia: physical > logical (Start/End por rtl) > axis > all.
  if (key.rfind("padding", 0) == 0) {
    if (isNum)
      n.padVals[key] = (float)num;
    else
      n.padVals.erase(key);
    auto pv = [&](const char *k) -> float {
      auto i = n.padVals.find(k);
      return i == n.padVals.end() ? NAN : i->second;
    };
    auto orf = [](float a, float b) { return a == a ? a : b; };
    float all = orf(pv("padding"), 0);
    float inl = orf(pv("paddingInline"), all);
    float blk = orf(pv("paddingBlock"), all);
    float start = orf(pv("paddingInlineStart"), inl);
    float end = orf(pv("paddingInlineEnd"), inl);
    n.padL = orf(pv("paddingLeft"), rtl_ ? end : start);
    n.padR = orf(pv("paddingRight"), rtl_ ? start : end);
    n.padT = orf(pv("paddingTop"), orf(pv("paddingBlockStart"), blk));
    n.padB = orf(pv("paddingBottom"), orf(pv("paddingBlockEnd"), blk));
    if (n.type == "text" || (n.type == "button" && !n.inner) ||
        n.type == "text-input" || n.type == "switch" ||
        n.type == "slider" || n.type == "image") {
      char t0[24], t1[24], t2[24], t3[24];
      char b[96];
      snprintf(b, sizeof(b), "%spx %spx %spx %spx", cssNum(n.padT, t0),
               cssNum(n.padR, t1), cssNum(n.padB, t2), cssNum(n.padL, t3));
      n.visual["__pad"] = b;
      applyVisualCss(n);
    }
    return;
  }

  static const char *VISUAL[] = {
      "backgroundColor",       "backgroundGradient",    "color",
      "borderRadius",          "borderTopLeftRadius",   "borderTopRightRadius",
      "borderBottomRightRadius", "borderBottomLeftRadius",
      "borderColor",           "borderStyle",           "fontSize",
      "fontWeight",            "fontFamily",            "fontStyle",
      "letterSpacing",         "textDecoration",        "accentColor",
      "fontVariant",
  };
  bool isVisual = false;
  for (const char *k : VISUAL)
    if (key == k)
      isVisual = true;
  if (key.rfind("border", 0) == 0 && key.size() > 6 &&
      (key.compare(key.size() - 5, 5, "Color") == 0 ||
       key.compare(key.size() - 5, 5, "Width") == 0 ||
       key.compare(key.size() - 5, 5, "Style") == 0))
    isVisual = true;
  // ADR-0038: transform llega por clave pero CSS transform es una
  // propiedad única — las partes viven en n.transform (dobles crudos:
  // pasarlas por n.visual las stringificaría y strtod bajo es_ES las
  // truncaría) y se recomponen en applyVisualCss.
  if (isTransformKey(key)) {
    if (isNum)
      n.transform[key] = num;
    else
      n.transform.erase(key);
    applyVisualCss(n);
    return;
  }

  if (isVisual) {
    if (isNum) {
      char b[40];
      n.visual[key] = cssNum(num, b);
      // fontSize también alimenta la medida (lineCount×lh×fs,
      // ADR-0140) — la rama else-if no se alcanza: fontSize está en
      // VISUAL para el CSS font-size.
      if (key == "fontSize")
        n.fontSizePx = (float)num;
    } else if (!str.empty()) {
      n.visual[key] = str;
    } else {
      n.visual.erase(key);
    }
    applyVisualCss(n);
  } else if (key == "opacity") {
    gtk_widget_set_opacity(n.w, num);
  } else if (key == "display") {
    gtk_widget_set_visible(n.w, str != "none");
  } else if (key == "textAlign" && n.type == "text") {
    float xa = 0.f;
    GtkJustification j = GTK_JUSTIFY_LEFT;
    if (str == "center") {
      xa = .5f;
      j = GTK_JUSTIFY_CENTER;
    } else if (str == "right" || str == "end") {
      xa = 1.f;
      j = GTK_JUSTIFY_RIGHT;
    }
    gtk_label_set_xalign(GTK_LABEL(n.w), xa);
    gtk_label_set_justify(GTK_LABEL(n.w), j);
    n.alignSet = true;
  } else if (key == "lineHeight" && isNum) {
    n.lineHeight = (float)num;
  } else if (key == "fontSize" && isNum) {
    n.fontSizePx = (float)num;
  } else if (key == "overflow") {
    if (str == "hidden" || str == "scroll" || str == "auto") {
      // scroll/auto sin scroll-view: el clip es la aproximación más
      // cercana (contenido no dibuja fuera; scrollbars pendientes).
      if (str != "hidden")
        warnOnce(unknownProps_, "style-aprox", "overflow:" + str);
      setOverflowClip(n);
      // borderRadius pudo llegar antes: re-emitir para que la regla
      // del clip recién creado exista desde este frame.
      applyVisualCss(n);
    }
  } else if (key == "cursor") {
    gtk_widget_set_cursor_from_name(
        n.w, (str.empty() || str == "default") ? nullptr : str.c_str());
  } else if (key == "objectFit" && n.type == "image") {
    GtkContentFit fit = GTK_CONTENT_FIT_COVER;
    if (str == "contain")
      fit = GTK_CONTENT_FIT_CONTAIN;
    else if (str == "fill")
      fit = GTK_CONTENT_FIT_FILL;
#if GTK_CHECK_VERSION(4, 8, 0)
    else if (str == "scale-down" || str == "none")
      fit = GTK_CONTENT_FIT_SCALE_DOWN;
#else
    else if (str == "scale-down" || str == "none")
      fit = GTK_CONTENT_FIT_CONTAIN;
#endif
    gtk_picture_set_content_fit(GTK_PICTURE(n.w), fit);
  }
}

// overflow:hidden/scroll/auto → ElurClip dentro de w: GtkFixed nunca
// clipea (hijos reciben su medida natural y dibujan fuera); el clip
// reporta la caja Yoga como medida → el fixed padre le asigna la caja
// exacta y GTK la clipea vía GtkWidget:overflow=hidden. Los hijos van
// al fixed interno (n.inner → surfaceOf los enruta solo).
void Applicator::setOverflowClip(AppNode &n) {
  if (n.clip || !GTK_IS_FIXED(n.w))
    return;
  GtkWidget *clip = elur_clip_new();
  gtk_widget_add_css_class(clip, "elur-node");
  gtk_widget_set_overflow(clip, GTK_OVERFLOW_HIDDEN);
  // GTK4 clipea overflow:hidden a la border box *computada* — con
  // border-radius CSS el recorte sale redondeado (verificado). La
  // regla `#elur-clip-<id>` la emite applyVisualCss.
  gtk_widget_set_name(clip, ("elur-clip-" + std::to_string(n.id)).c_str());
  GtkWidget *inner = gtk_fixed_new();
  gtk_widget_add_css_class(inner, "elur-node");
  elur_clip_set_child(ELUR_CLIP(clip), inner);
  if (n.layW > 0)
    elur_clip_set_box(ELUR_CLIP(clip), n.layW, n.layH);
  gtk_fixed_put(GTK_FIXED(n.w), clip, 0, 0);
  // Hijo previo: re-emparentar al fixed interno conservando su
  // coordenada Yoga (relativa al padre — igual bajo inner).
  for (auto &kv : nodes_) {
    AppNode &ch = kv.second;
    if (ch.w && gtk_widget_get_parent(ch.w) == n.w) {
      gtk_widget_unparent(ch.w);
      gtk_fixed_put(GTK_FIXED(inner), ch.w, ch.layX, ch.layY);
    }
  }
  n.clip = clip;
  n.inner = inner;
}

// ── Transiciones nav-* ──────────────────────────────────────────
// Port de applyNavTransition (web, ADR-0013 Phase 1.5) sin WAAPI:
// gtk_widget_add_tick_callback mueve la entrante (y la saliente
// re-insertada como overlay) frame a frame. El orden de hijos en
// GtkFixed ES el z-order — push: saliente debajo; pop: encima.

namespace {

// cubic-bezier(x1,y1,x2,y2) resuelta exacta: x(t) crece monótono con
// p1x,p2x∈[0,1] → bisección converge siempre; evalúa y(t). Misma
// curva que WAAPI navegador (sin aproximar a cúbicas canónicas).
static double bezierY(double x1, double y1, double x2, double y2, double x) {
  auto bz = [](double u, double p1, double p2) {
    double w = 1 - u;
    return 3 * w * w * u * p1 + 3 * w * u * u * p2 + u * u * u;
  };
  double lo = 0, hi = 1, u = x;
  for (int i = 0; i < 20; i++) {
    double e = bz(u, x1, x2) - x;
    if (e < 1e-7 && e > -1e-7)
      break;
    if (e < 0)
      lo = u;
    else
      hi = u;
    u = (lo + hi) / 2;
  }
  return bz(u, y1, y2);
}

// Definida en el bloque ADR-0023 más abajo — navTick la usa para el
// easing del descriptor (nombres + cubic-bezier literal + spring).
static double animEase(const std::string &e, double k);

struct NavAnim {
  GtkWidget *surface;
  GtkWidget *incoming;
  GtkWidget *outgoing; // nullable
  double inFromX = 0, inToX = 0, outFromX = 0, outToX = 0, baseY = 0;
  // ADR-0165 (descriptor `def`): endpoints por capa — NaN = no anima
  // esa prop. Legacy los deja NAN y solo conduce x (o fade→opacity).
  double inY0 = NAN, inY1 = NAN, outY0 = NAN, outY1 = NAN;
  double inOp0 = NAN, inOp1 = NAN, outOp0 = NAN, outOp1 = NAN;
  double inSc0 = NAN, inSc1 = NAN, outSc0 = NAN, outSc1 = NAN;
  std::string easing; // vacío → cubic-bezier(.32,.72,0,1) del system
  gint64 startUs = 0;
  int durMs = 250;
  bool fade = false;
};

static double navLerp(double a, double b, double e) { return a + (b - a) * e; }

// Scale del descriptor sobre un widget nav: el nodo suele seguir en
// nodes_ (push: la previa solo se detacha; pop: la saliente puede ya
// estar borrada → skip). animTf + repaint reusa la composición
// transform del nodo (ADR-0038/0023) sin provider ad hoc.
static void navScaleTick(GtkWidget *w, double s) {
  int id = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(w), "elur-id"));
  auto it = g_app.nodes_.find(id);
  if (it == g_app.nodes_.end())
    return;
  it->second.animTf["scaleX"] = s;
  it->second.animTf["scaleY"] = s;
  g_app.repaint(it->second);
}

gboolean navTick(GtkWidget *, GdkFrameClock *clock, gpointer d) {
  NavAnim *a = static_cast<NavAnim *>(d);
  gint64 now = gdk_frame_clock_get_frame_time(clock);
  if (a->startUs == 0)
    a->startUs = now;
  double k = (now - a->startUs) / (a->durMs * 1000.0);
  if (k >= 1)
    k = 1;
  // cubic-bezier(.32,.72,0,1) del web — resuelta exacta (bezierY);
  // el descriptor puede traer su easing propio (animEase).
  double e =
      a->easing.empty() ? bezierY(.32, .72, 0, 1, k) : animEase(a->easing, k);
  double inY = std::isnan(a->inY0) ? a->baseY : navLerp(a->inY0, a->inY1, e);
  if (a->fade) {
    gtk_widget_set_opacity(a->incoming, e);
  } else {
    gtk_fixed_move(GTK_FIXED(a->surface), a->incoming,
                   navLerp(a->inFromX, a->inToX, e), inY);
    if (!std::isnan(a->inOp0))
      gtk_widget_set_opacity(
          a->incoming,
          navLerp(a->inOp0, std::isnan(a->inOp1) ? 1 : a->inOp1, e));
    if (!std::isnan(a->inSc0))
      navScaleTick(a->incoming,
                   navLerp(a->inSc0, std::isnan(a->inSc1) ? 1 : a->inSc1, e));
    if (a->outgoing) {
      double outY =
          std::isnan(a->outY0) ? a->baseY : navLerp(a->outY0, a->outY1, e);
      gtk_fixed_move(GTK_FIXED(a->surface), a->outgoing,
                     navLerp(a->outFromX, a->outToX, e), outY);
      if (!std::isnan(a->outOp0))
        gtk_widget_set_opacity(
            a->outgoing,
            navLerp(a->outOp0, std::isnan(a->outOp1) ? 1 : a->outOp1, e));
      if (!std::isnan(a->outSc0))
        navScaleTick(
            a->outgoing,
            navLerp(a->outSc0, std::isnan(a->outSc1) ? 1 : a->outSc1, e));
    }
  }
  if (k < 1)
    return G_SOURCE_CONTINUE;
  if (a->fade)
    gtk_widget_set_opacity(a->incoming, 1);
  else
    gtk_fixed_move(GTK_FIXED(a->surface), a->incoming, a->inToX,
                   std::isnan(a->inY1) ? a->baseY : a->inY1);
  return G_SOURCE_REMOVE;
}

void navAnimFree(gpointer d) {
  NavAnim *a = static_cast<NavAnim *>(d);
  g_app.navAnimating_.erase(a->incoming);
  g_app.navAnimating_.erase(a->outgoing);
  // Restaura lo que el descriptor animó: opacity a 1 y scale fuera de
  // animTf (si el nodo sigue vivo — el saliente de pop puede no estar).
  for (GtkWidget *w : {a->incoming, a->outgoing}) {
    if (!w)
      continue;
    if (!std::isnan(a->inOp0) || !std::isnan(a->outOp0))
      gtk_widget_set_opacity(w, 1);
    int id = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(w), "elur-id"));
    auto it = g_app.nodes_.find(id);
    if (it != g_app.nodes_.end()) {
      it->second.animTf.erase("scaleX");
      it->second.animTf.erase("scaleY");
      g_app.repaint(it->second);
    }
  }
  if (a->outgoing) {
    if (gtk_widget_get_parent(a->outgoing))
      gtk_widget_unparent(a->outgoing);
    g_object_unref(a->outgoing);
  }
  delete a;
}

// ── Swipe-back interactivo (ADR-0013 §6, paridad web/Android) ──────
// GtkGestureDrag en CAPTURE sobre el inner del shell: en drag-begin,
// x>EDGE cede el sequence (DENIED → lo toma el scroll hijo); en zona,
// __elur_swipe_begin monta el popPreview — síncrono aquí
// (callHandler → flushOps → applyFrame). El update mueve ambas capas
// por gtk_fixed_move sin round-trip JS; al soltar, settle ease-out
// 180ms → __elur_swipe_commit/_cancel. Umbrales web/Android: t≥33%
// del ancho o flick ≥0.3px/ms. El veto canPop se detecta síncrono:
// si la top sigue montada tras el commit, se revierte animado.

constexpr double SWIPE_EDGE_PX = 24;
constexpr double SWIPE_COMMIT_T = 0.33;
constexpr double SWIPE_FLICK_PX_S = 300;

struct SwipeDrag {
  GtkWidget *inner = nullptr, *top = nullptr, *prev = nullptr;
  double topX = 0, topY = 0, prevX = 0, prevY = 0;
  double dx = 0, winDx = 0;
  gint64 winUs = 0;
  bool active = false;
};
SwipeDrag g_swipe;

enum class SwipeEnd { Commit, Cancel, Revert };
struct SwipeSettle {
  GtkWidget *inner, *top, *prev;
  double topFrom, topTo, topY, prevFrom, prevTo, prevY;
  SwipeEnd end;
  gint64 t0;
  guint durMs;
};

gboolean swipeSettleTick(GtkWidget *, GdkFrameClock *clock, gpointer d);
void swipeSettleFree(gpointer d);

void swipeSettleStart(GtkWidget *inner, GtkWidget *top, GtkWidget *prev,
                      double topTo, double prevTo, SwipeEnd end, guint durMs) {
  auto *s = new SwipeSettle;
  s->inner = inner;
  s->top = top ? GTK_WIDGET(g_object_ref(top)) : nullptr;
  s->prev = prev ? GTK_WIDGET(g_object_ref(prev)) : nullptr;
  s->topFrom = g_swipe.topX + g_swipe.dx;
  s->topTo = topTo;
  s->topY = g_swipe.topY;
  double W = gtk_widget_get_width(inner);
  if (W < 1)
    W = 1;
  s->prevFrom = g_swipe.prevX - 0.3 * W * (1 - MIN(g_swipe.dx / W, 1));
  s->prevTo = prevTo;
  s->prevY = g_swipe.prevY;
  s->end = end;
  s->durMs = durMs;
  s->t0 = 0;
  gtk_widget_add_tick_callback(inner, swipeSettleTick, s, swipeSettleFree);
}

void swipeDragEndInternal(bool cancelled) {
  if (!g_swipe.active)
    return;
  GtkWidget *inner = g_swipe.inner;
  GtkWidget *top = g_swipe.top;
  GtkWidget *prev = g_swipe.prev;
  g_swipe.active = false;
  if (!inner || !top)
    return;
  double W = gtk_widget_get_width(inner);
  if (W < 1)
    W = 1;
  double d = CLAMP(g_swipe.dx, 0, W);
  // Flick: velocidad sobre una ventana reciente (~80ms) — el recognizer
  // GTK no expone velocidad (Android la da gratis).
  gint64 now = g_get_monotonic_time();
  double vx = 0;
  if (now > g_swipe.winUs && g_swipe.winUs > 0)
    vx = (d - g_swipe.winDx) * 1e6 / (now - g_swipe.winUs);
  bool commit = !cancelled && prev != nullptr &&
                (d / W >= SWIPE_COMMIT_T || vx >= SWIPE_FLICK_PX_S);
  swipeSettleStart(inner, top, prev, commit ? g_swipe.topX + W : g_swipe.topX,
                   commit ? g_swipe.prevX : g_swipe.prevX - 0.3 * W,
                   commit ? SwipeEnd::Commit : SwipeEnd::Cancel, 180);
  if (top)
    g_object_unref(top);
  if (prev)
    g_object_unref(prev);
}

gboolean swipeSettleTick(GtkWidget *, GdkFrameClock *clock, gpointer d) {
  auto *s = static_cast<SwipeSettle *>(d);
  if (s->t0 == 0)
    s->t0 = gdk_frame_clock_get_frame_time(clock);
  double k =
      (gdk_frame_clock_get_frame_time(clock) - s->t0) / (s->durMs * 1000.0);
  bool done = k >= 1;
  double e = done ? 1 : animEase("ease-out", CLAMP(k, 0, 1));
  if (s->top && gtk_widget_get_parent(s->top))
    gtk_fixed_move(GTK_FIXED(s->inner), s->top,
                   s->topFrom + (s->topTo - s->topFrom) * e, s->topY);
  if (s->prev && gtk_widget_get_parent(s->prev))
    gtk_fixed_move(GTK_FIXED(s->inner), s->prev,
                   s->prevFrom + (s->prevTo - s->prevFrom) * e, s->prevY);
  if (!done)
    return G_SOURCE_CONTINUE;
  g_app.navAnimating_.erase(s->top);
  g_app.navAnimating_.erase(s->prev);
  if (s->end == SwipeEnd::Commit) {
    g_app.callHandlerStr("__elur_swipe_commit", "");
    // Veto canPop: back() resolvió false y cancelPopPreview ya retiró
    // la previa por ops — la top vuelve a 0 animada (160ms, Android).
    if (s->top && gtk_widget_get_parent(s->top) == s->inner) {
      g_swipe.dx = s->topTo - g_swipe.topX;
      g_swipe.topY = s->topY;
      g_swipe.prevX = g_swipe.prevY = 0;
      g_swipe.winUs = 0;
      g_app.navAnimating_.insert(s->top);
      swipeSettleStart(s->inner, s->top, nullptr, g_swipe.topX, 0,
                       SwipeEnd::Revert, 160);
    }
  } else if (s->end == SwipeEnd::Cancel) {
    g_app.callHandlerStr("__elur_swipe_cancel", "");
  }
  return G_SOURCE_REMOVE;
}

void swipeSettleFree(gpointer d) {
  auto *s = static_cast<SwipeSettle *>(d);
  if (s->top)
    g_object_unref(s->top);
  if (s->prev)
    g_object_unref(s->prev);
  delete s;
}

// Geometría base de una pantalla: su caja Yoga (layX/layY) si el nodo
// sigue en el mapa; la posición real del fixed si no.
void swipeBase(GtkWidget *w, double &x, double &y) {
  int id = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(w), "elur-id"));
  auto it = g_app.nodes_.find(id);
  if (it != g_app.nodes_.end()) {
    x = it->second.layX;
    y = it->second.layY;
    return;
  }
  x = y = 0;
  GtkWidget *par = gtk_widget_get_parent(w);
  if (par && GTK_IS_FIXED(par))
    gtk_fixed_get_child_position(GTK_FIXED(par), w, &x, &y);
}

void swipeDragBegin(GtkGestureDrag *g, gdouble x, gdouble, gpointer inner_) {
  GtkWidget *inner = GTK_WIDGET(inner_);
  if (g_swipe.active || x > SWIPE_EDGE_PX) {
    // Fuera de zona: ceder el sequence — un scroll hijo lo reclama.
    gtk_gesture_set_state(GTK_GESTURE(g), GTK_EVENT_SEQUENCE_DENIED);
    return;
  }
  GtkWidget *top = gtk_widget_get_last_child(inner);
  if (!top) {
    gtk_gesture_set_state(GTK_GESTURE(g), GTK_EVENT_SEQUENCE_DENIED);
    return;
  }
  GtkWidget *firstBefore = gtk_widget_get_first_child(inner);
  g_swipe = SwipeDrag{};
  g_swipe.inner = inner;
  g_swipe.top = top;
  g_swipe.active = true;
  swipeBase(top, g_swipe.topX, g_swipe.topY);
  g_app.callHandlerStr("__elur_swipe_begin", "");
  // popPreview inserta la previa con index=0 (debajo de todo — los
  // attached son solo pantallas): la nueva primera hija es la previa.
  // Si no cambió no había stack para pop (preview null en JS).
  GtkWidget *after = gtk_widget_get_first_child(inner);
  if (after && after != firstBefore && after != top) {
    g_swipe.prev = after;
    g_object_ref(after);
    swipeBase(after, g_swipe.prevX, g_swipe.prevY);
    double W = gtk_widget_get_width(inner);
    if (W < 1)
      W = 1;
    gtk_fixed_move(GTK_FIXED(inner), after, g_swipe.prevX - 0.3 * W,
                   g_swipe.prevY);
    g_app.navAnimating_.insert(after);
  }
  g_object_ref(top);
  g_app.navAnimating_.insert(top);
  g_swipe.winUs = g_get_monotonic_time();
  g_swipe.winDx = 0;
}

void swipeDragUpdate(GtkGestureDrag *, gdouble ox, gdouble, gpointer) {
  if (!g_swipe.active || !g_swipe.inner)
    return;
  double W = gtk_widget_get_width(g_swipe.inner);
  if (W < 1)
    W = 1;
  g_swipe.dx = MAX(0, ox);
  // Ventana reciente para el flick de drag-end.
  gint64 now = g_get_monotonic_time();
  if (now - g_swipe.winUs > 80000) {
    g_swipe.winDx = g_swipe.dx;
    g_swipe.winUs = now;
  }
  double t = MIN(g_swipe.dx / W, 1);
  if (g_swipe.top)
    gtk_fixed_move(GTK_FIXED(g_swipe.inner), g_swipe.top,
                   g_swipe.topX + g_swipe.dx, g_swipe.topY);
  if (g_swipe.prev)
    gtk_fixed_move(GTK_FIXED(g_swipe.inner), g_swipe.prev,
                   g_swipe.prevX - 0.3 * W * (1 - t), g_swipe.prevY);
}

void swipeDragEnd(GtkGestureDrag *, gdouble, gdouble, gpointer) {
  swipeDragEndInternal(false);
}

void swipeDragCancel(GtkGesture *, GdkEventSequence *, gpointer) {
  swipeDragEndInternal(true);
}

// ── animate / animate-exit (ADR-0023) ──────────────────────────────
// GTK4 no expone WAAPI ni ViewPropertyAnimator: el mismo mecanismo de
// tick del nav anima aquí opacity (gtk_widget_set_opacity) y las
// partes de transform via n.animTf → applyVisualCss. Curvas por prop
// interpoladas por tramos entre keyframes (offset explícito o reparto
// uniforme) — más fiel a WAAPI que el first→last de Android.

struct NodeAnim {
  int nodeId = 0;
  GtkWidget *w = nullptr;
  bool exit = false;
  // prop normalizada → puntos (offset 0..1, valor) ordenados
  std::unordered_map<std::string, std::vector<std::pair<double, double>>>
      curves;
  gint64 startUs = 0;
  double delayMs = 0, durMs = 300;
  long iterations = 1; // -1 = infinito (JSON no lleva Infinity)
  std::string easing = "ease", direction = "normal", fill = "none";
};

// Nombre de keyframe → clave de transform interna / "opacity".
static const char *animPropKey(const std::string &k) {
  if (k == "opacity")
    return "opacity";
  if (k == "translationX" || k == "translateX")
    return "translateX";
  if (k == "translationY" || k == "translateY")
    return "translateY";
  if (k == "scaleX")
    return "scaleX";
  if (k == "scaleY")
    return "scaleY";
  if (k == "rotation" || k == "rotate")
    return "rotate";
  return nullptr;
}

// Número | "Npx" | "Ndeg" → doble. g_ascii_strtod: locale-independiente
// (strtod bajo es_ES truncaría "1.4"→1 — mismo pozo que cssNum).
static bool animVal(const modules::Json &v, double &out) {
  if (v.kind == modules::Json::Num) {
    out = v.num;
    return true;
  }
  if (v.kind == modules::Json::Str) {
    std::string s = v.str;
    while (!s.empty() &&
           (s.back() == 'x' || s.back() == 'p' || s.back() == 'g' ||
            s.back() == 'e' || s.back() == 'd'))
      s.pop_back();
    if (s.empty())
      return false;
    char *end = nullptr;
    out = g_ascii_strtod(s.c_str(), &end);
    return end != s.c_str();
  }
  return false;
}

// ADR-0175: nombres → cubic-bezier exacta de CSS Easing L1 (misma
// tabla que src/animations/easing.ts y navInterpolator de Android).
static double animEase(const std::string &e, double k) {
  if (e == "linear")
    return k;
  if (e == "ease-in")
    return bezierY(.42, 0, 1, 1, k);
  if (e == "ease-in-out")
    return bezierY(.42, 0, .58, 1, k);
  // ADR-0165 "spring" = cubic-bezier(.34,1.56,.64,1) — la MISMA curva
  // de overshoot que emite el backend web para que converjan.
  if (e == "spring")
    return bezierY(.34, 1.56, .64, 1, k);
  // cubic-bezier(a,b,c,d) literal — resuelta exacta (g_ascii_strtod:
  // locale-independiente, mismo pozo es_ES que el resto del parseo).
  if (e.rfind("cubic-bezier(", 0) == 0) {
    double p[4] = {0, 0, 0, 0};
    int i = 0;
    const char *s = e.c_str() + 13;
    char *end = nullptr;
    while (i < 4 && (p[i] = g_ascii_strtod(s, &end), end != s)) {
      s = end;
      if (*s == ',' || *s == ' ')
        s++;
      i++;
    }
    if (i == 4)
      return bezierY(p[0], p[1], p[2], p[3], k);
  }
  // ease = cubic-bezier(.25,.1,.25,1) exacta.
  if (e == "ease")
    return bezierY(.25, .1, .25, 1, k);
  // ease-out y desconocidos → cubic-bezier(0,0,.58,1) — default del
  // runner (src/animations/easing.ts).
  return bezierY(0, 0, .58, 1, k);
}

static double animSample(const std::vector<std::pair<double, double>> &pts,
                         double p) {
  if (pts.empty())
    return 0;
  if (p <= pts.front().first)
    return pts.front().second;
  if (p >= pts.back().first)
    return pts.back().second;
  for (size_t i = 1; i < pts.size(); i++)
    if (p <= pts[i].first) {
      double span = pts[i].first - pts[i - 1].first;
      double t = span > 0 ? (p - pts[i - 1].first) / span : 1;
      return pts[i - 1].second + (pts[i].second - pts[i - 1].second) * t;
    }
  return pts.back().second;
}

// Busca el nodo vivo o zombie — el widget de un zombie sigue pintando
// su exit-anim fuera de nodes_.
static AppNode *animNode(int id, bool exit) {
  if (exit) {
    auto i = g_app.exiting_.find(id);
    return i == g_app.exiting_.end() ? nullptr : &i->second;
  }
  auto i = g_app.nodes_.find(id);
  return i == g_app.nodes_.end() ? nullptr : &i->second;
}

static void animApplyFrame(NodeAnim *a, AppNode &n, double e) {
  for (auto &kv : a->curves) {
    double v = animSample(kv.second, e);
    if (kv.first == "opacity")
      gtk_widget_set_opacity(n.w, v);
    else
      n.animTf[kv.first] = v;
  }
  g_app.repaint(n);
}

gboolean nodeAnimTick(GtkWidget *, GdkFrameClock *clock, gpointer d) {
  NodeAnim *a = static_cast<NodeAnim *>(d);
  AppNode *n = animNode(a->nodeId, a->exit);
  if (!n)
    return G_SOURCE_REMOVE;
  gint64 now = gdk_frame_clock_get_frame_time(clock);
  if (a->startUs == 0)
    a->startUs = now;
  double t = (now - a->startUs) / 1000.0 - a->delayMs;
  if (t < 0)
    return G_SOURCE_CONTINUE; // delay: fill:none → base (nada que pintar)
  double dur = a->durMs > 0 ? a->durMs : 1;
  double iter = t / dur;
  bool last = a->iterations >= 0 && iter >= a->iterations;
  long it = a->iterations > 0 ? (last ? a->iterations - 1 : (long)iter) : 0;
  double p = last ? 1.0 : iter - (long)iter;
  bool rev = a->direction == "reverse" ||
             (a->direction == "alternate" && (it & 1)) ||
             (a->direction == "alternate-reverse" && !(it & 1));
  if (rev)
    p = 1 - p;
  animApplyFrame(a, *n, animEase(a->easing, p));
  return last ? G_SOURCE_REMOVE : G_SOURCE_CONTINUE;
}

void nodeAnimFree(gpointer d) {
  NodeAnim *a = static_cast<NodeAnim *>(d);
  if (a->exit) {
    auto it = g_app.exiting_.find(a->nodeId);
    if (it != g_app.exiting_.end()) {
      AppNode n = std::move(it->second);
      g_app.exiting_.erase(it);
      g_app.destroyAppNode(n);
    }
  } else {
    auto it = g_app.nodes_.find(a->nodeId);
    if (it != g_app.nodes_.end()) {
      AppNode &n = it->second;
      n.animTickId = 0;
      if (a->fill != "forwards" && a->fill != "both") {
        // WAAPI fill:none → el elemento vuelve a su estilo base.
        n.animTf.clear();
        gtk_widget_set_opacity(n.w, n.baseOpacity);
        g_app.repaint(n);
      }
    }
  }
  delete a;
}

} // namespace

void Applicator::destroyAppNode(AppNode &n) {
  // El nodo ya salió del mapa antes de llamar aquí — el free del tick
  // (exit: destruye el zombie) no lo encuentra y solo suelta su NodeAnim.
  if (n.pagingTimer) {
    g_source_remove(n.pagingTimer);
    n.pagingTimer = 0;
  }
  if (n.animTickId) {
    gtk_widget_remove_tick_callback(n.w, n.animTickId);
    n.animTickId = 0;
  }
  // ADR-0071: sale de waiters en vuelo y descuenta su presión live.
  imgDropWaiter(n.id);
  imgLiveBytes_ -= n.imgBytes;
  n.imgBytes = 0;
  if (n.css)
    g_object_unref(n.css);
  if (n.meas)
    g_object_unref(n.meas);
  if (n.im)
    g_object_unref(n.im);
  if (n.a11yGroup) {
    gtk_widget_insert_action_group(n.w, nullptr, nullptr);
    g_object_unref(n.a11yGroup);
    n.a11yGroup = nullptr;
  }
  GtkWidget *par = gtk_widget_get_parent(n.w);
  if (par && GTK_IS_FIXED(par))
    gtk_fixed_remove(GTK_FIXED(par), n.w);
  else if (par && GTK_IS_BUTTON(par))
    gtk_button_set_child(GTK_BUTTON(par), nullptr);
  else if (par)
    gtk_widget_unparent(n.w);
  g_object_unref(n.w);
}

void Applicator::playNodeAnim(AppNode &n, bool isExit) {
  const modules::Json &spec = isExit ? n.exitSpec : n.animSpec;
  if (n.animTickId) {
    // Replay: el último spec gana (web cancela la Animation previa).
    // El free corre síncrono y restaura la base según el viejo fill.
    gtk_widget_remove_tick_callback(n.w, n.animTickId);
    n.animTickId = 0;
  }
  const modules::Json *kfs =
      spec.kind == modules::Json::Obj ? spec.get("keyframes") : nullptr;
  if (!kfs || kfs->kind != modules::Json::Arr || kfs->arr.empty())
    return;
  NodeAnim *a = new NodeAnim;
  size_t nk = kfs->arr.size();
  for (size_t i = 0; i < nk; i++) {
    const modules::Json &kf = kfs->arr[i];
    if (kf.kind != modules::Json::Obj)
      continue;
    double off = nk > 1 ? (double)i / (double)(nk - 1) : 0;
    if (const modules::Json *o = kf.get("offset");
        o && o->kind == modules::Json::Num)
      off = o->num;
    for (const auto &kv : kf.obj) {
      const char *pk = animPropKey(kv.first);
      double val;
      if (pk && animVal(kv.second, val))
        a->curves[pk].push_back({off, val});
    }
  }
  bool any = false;
  for (auto &kv : a->curves) {
    std::sort(kv.second.begin(), kv.second.end());
    if (!kv.second.empty())
      any = true;
  }
  if (!any) {
    delete a;
    return;
  }
  a->nodeId = n.id;
  a->w = n.w;
  a->exit = isExit;
  auto num = [&](const char *k, double def) {
    const modules::Json *v = spec.get(k);
    return v && v->kind == modules::Json::Num ? v->num : def;
  };
  auto str = [&](const char *k, const char *def) {
    const modules::Json *v = spec.get(k);
    return v && v->kind == modules::Json::Str ? v->str : std::string(def);
  };
  a->durMs = num("duration", 300);
  a->delayMs = num("delay", 0);
  a->iterations = (long)num("iterations", 1);
  a->easing = str("easing", "ease");
  a->direction = str("direction", "normal");
  // Exit fuerza forwards (ADR-0023): el widget desaparece en el frame
  // final — el free lo destruye, el fill es invisible de todos modos.
  a->fill = isExit ? "forwards" : str("fill", "none");
  if (!isExit)
    n.baseOpacity = gtk_widget_get_opacity(n.w);
  // Frame inicial inmediato (Android aplica el primer keyframe al
  // recibir el spec — evita un frame del estado final antes del tick).
  double p0 = (a->direction == "reverse" || a->direction == "alternate-reverse")
                  ? 1.0
                  : 0.0;
  animApplyFrame(a, n, animEase(a->easing, p0));
  n.animTickId =
      gtk_widget_add_tick_callback(n.w, nodeAnimTick, a, nodeAnimFree);
}

void Applicator::sweepExitPending() {
  std::vector<int> dead;
  for (auto &kv : nodes_)
    if (kv.second.exitPending)
      dead.push_back(kv.first);
  for (int id : dead) {
    auto it = nodes_.find(id);
    AppNode n = std::move(it->second);
    nodes_.erase(it);
    destroyAppNode(n);
  }
}

void Applicator::clearDetached() {
  if (detached_.w) {
    if (gtk_widget_get_parent(detached_.w))
      gtk_widget_unparent(detached_.w);
    g_object_unref(detached_.w);
    detached_.w = nullptr;
  }
}

// ADR-0165 — parseo del descriptor declarativo. Valores: num→px;
// "N%"→fracción del span (x→ancho del shell, y→alto); scale/opacity
// num directo. NAN = prop ausente (no anima).
static double navVal(const modules::Json *v, double span) {
  if (!v)
    return NAN;
  if (v->kind == modules::Json::Num)
    return v->num;
  if (v->kind == modules::Json::Str) {
    const std::string &s = v->str;
    if (!s.empty() && s.back() == '%')
      return g_ascii_strtod(s.substr(0, s.size() - 1).c_str(), nullptr) /
             100.0 * span;
    return g_ascii_strtod(s.c_str(), nullptr);
  }
  return NAN;
}

struct NavSide {
  double x0 = NAN, x1 = NAN, y0 = NAN, y1 = NAN;
  double op0 = NAN, op1 = NAN, sc0 = NAN, sc1 = NAN;
};

static NavSide navSideParse(const modules::Json *side, double W, double H) {
  NavSide s;
  if (!side || side->kind != modules::Json::Obj)
    return s;
  const modules::Json *f = side->get("from"), *t = side->get("to");
  if (f && f->kind == modules::Json::Obj) {
    s.x0 = navVal(f->get("x"), W);
    s.y0 = navVal(f->get("y"), H);
    s.sc0 = navVal(f->get("scale"), 1);
    s.op0 = navVal(f->get("opacity"), 1);
  }
  if (t && t->kind == modules::Json::Obj) {
    s.x1 = navVal(t->get("x"), W);
    s.y1 = navVal(t->get("y"), H);
    s.sc1 = navVal(t->get("scale"), 1);
    s.op1 = navVal(t->get("opacity"), 1);
  }
  return s;
}

void Applicator::navTransition(const std::string &op, JSContext *ctx,
                               JSValueConst jop) {
  std::string kind = "system";
  int dur = 250;
  bool specHasDur = false;
  modules::Json def;
  JSValue t = jsGet(ctx, jop, "transition");
  if (!JS_IsUndefined(t) && !JS_IsNull(t)) {
    std::string k = jsGetStr(ctx, t, "kind");
    if (!k.empty())
      kind = k;
    // El hint por-navegación gana al def.duration (ADR-0165) — hay que
    // distinguir "ausente" del default.
    JSValue dv = jsGet(ctx, t, "duration");
    if (JS_IsNumber(dv)) {
      JS_ToInt32(ctx, &dur, dv);
      specHasDur = true;
    }
    JS_FreeValue(ctx, dv);
    if (kind == "custom") {
      // ADR-0165: el screen-host adjunta `def` (descriptor declarativo
      // del registry JS). Solo por flush JSON — el carril binario no lo
      // lleva (declarado: cae a system hasta el bump de DL_ABI).
      JSValue dj = jsGet(ctx, t, "def");
      jsToJson(ctx, dj, def);
      JS_FreeValue(ctx, dj);
    }
  }
  JS_FreeValue(ctx, t);
  if (kind == "none") {
    clearDetached();
    return;
  }
  bool hasDef = kind == "custom" && def.kind == modules::Json::Obj;
  if (kind == "custom" && !hasDef)
    warnOnce(unknownOps_, "transition", "custom->system");

  int shellId = -1;
  for (auto &kv : nodes_)
    if (kv.second.type == "shell") {
      shellId = kv.first;
      break;
    }
  GtkWidget *surface = shellId >= 0 ? surfaceOf(shellId) : nullptr;
  if (!surface || !GTK_IS_FIXED(surface)) {
    clearDetached();
    return;
  }
  GtkWidget *incoming = gtk_widget_get_last_child(surface);
  if (!incoming || incoming == detached_.w) {
    clearDetached();
    return;
  }
  auto inIt = nodes_.find(
      GPOINTER_TO_INT(g_object_get_data(G_OBJECT(incoming), "elur-id")));
  double baseY = inIt != nodes_.end() ? inIt->second.layY : 0;
  double finalX = inIt != nodes_.end() ? inIt->second.layX : 0;
  double W = nodes_[shellId].layW > 0 ? nodes_[shellId].layW
                                      : gtk_widget_get_width(surface);
  if (W <= 0)
    W = vpW_ > 0 ? vpW_ : 390;

  NavAnim *a = new NavAnim;
  a->surface = surface;
  a->incoming = incoming;
  a->outgoing = nullptr;
  a->baseY = baseY;
  a->inToX = finalX;
  a->durMs = dur > 0 ? dur : 250;

  if (op == "nav-replace") {
    a->fade = true;
    a->durMs = 180;
    gtk_widget_set_opacity(incoming, 0);
  } else if (op == "nav-push") {
    // La entrante encima deslizando +W→0; la saliente debajo 0→-30%.
    a->inFromX = finalX + W;
    if (detached_.w) {
      gtk_widget_insert_before(detached_.w, surface, incoming);
      gtk_widget_set_size_request(detached_.w, (int)detached_.width,
                                  (int)detached_.height);
      gtk_fixed_move(GTK_FIXED(surface), detached_.w, detached_.x, detached_.y);
      a->outgoing = detached_.w;
      detached_.w = nullptr;
      a->outFromX = 0;
      a->outToX = -0.30 * W;
    }
  } else { // nav-pop: entrante debajo -30%→0; saliente encima 0→+W.
    a->inFromX = finalX - 0.30 * W;
    if (detached_.w) {
      gtk_fixed_put(GTK_FIXED(surface), detached_.w, detached_.x, detached_.y);
      gtk_widget_set_size_request(detached_.w, (int)detached_.width,
                                  (int)detached_.height);
      a->outgoing = detached_.w;
      detached_.w = nullptr;
      a->outFromX = 0;
      a->outToX = W;
    }
  }
  // ADR-0165 — el descriptor pisa la coreografía system donde declara
  // (capa ausente del def → queda la baseline system; prop ausente en
  // un keyframe → no anima: los % son del ancho del shell en x y del
  // alto en y).
  if (hasDef) {
    double H = nodes_[shellId].layH > 0 ? nodes_[shellId].layH
                                        : gtk_widget_get_height(surface);
    if (H <= 0)
      H = vpH_ > 0 ? vpH_ : 844;
    const modules::Json *dd = def.get("duration");
    if (!specHasDur && dd && dd->kind == modules::Json::Num)
      a->durMs = (int)dd->num;
    const modules::Json *ez = def.get("easing");
    if (ez && ez->kind == modules::Json::Str)
      a->easing = ez->str;
    const modules::Json *inDef = def.get("incoming");
    if (inDef && inDef->kind == modules::Json::Obj)
      // Capa declarada = especifica todo el movimiento entrante: una
      // prop ausente no anima (queda en su sitio) — misma regla que
      // navKf en web; sin esto un fade-only heredaría el slide system.
      a->inFromX = a->inToX = finalX;
    NavSide in = navSideParse(inDef, W, H);
    if (!std::isnan(in.x0))
      a->inFromX = in.x0;
    if (!std::isnan(in.x1))
      a->inToX = in.x1;
    a->inY0 = in.y0;
    a->inY1 = std::isnan(in.y1) ? in.y0 : in.y1;
    a->inOp0 = in.op0;
    a->inOp1 = in.op1;
    a->inSc0 = in.sc0;
    a->inSc1 = std::isnan(in.sc1) ? in.sc0 : in.sc1;
    if (a->outgoing) {
      const modules::Json *outDef = def.get("outgoing");
      if (outDef && outDef->kind == modules::Json::Obj)
        // Misma regla en la saliente: capa declarada con x ausente →
        // queda quieta (overlay en su posición), no el drift system.
        a->outFromX = a->outToX = 0;
      NavSide out = navSideParse(outDef, W, H);
      if (!std::isnan(out.x0))
        a->outFromX = out.x0;
      if (!std::isnan(out.x1))
        a->outToX = out.x1;
      a->outY0 = out.y0;
      a->outY1 = std::isnan(out.y1) ? out.y0 : out.y1;
      a->outOp0 = out.op0;
      a->outOp1 = out.op1;
      a->outSc0 = out.sc0;
      a->outSc1 = std::isnan(out.sc1) ? out.sc0 : out.sc1;
    }
    // replace con def: el fade system cede al camino unificado (si el
    // def no declara opacity entrante, la inicial se restaura a 1).
    if (a->fade) {
      a->fade = false;
      gtk_widget_set_opacity(incoming, std::isnan(a->inOp0) ? 1 : a->inOp0);
    }
  }
  if (!a->fade) {
    gtk_fixed_move(GTK_FIXED(surface), incoming, a->inFromX,
                   std::isnan(a->inY0) ? baseY : a->inY0);
    if (!std::isnan(a->inOp0))
      gtk_widget_set_opacity(incoming, a->inOp0);
    if (!std::isnan(a->inSc0))
      navScaleTick(incoming, a->inSc0);
  }
  navAnimating_.insert(incoming);
  if (a->outgoing)
    navAnimating_.insert(a->outgoing);
  gtk_widget_add_tick_callback(incoming, navTick, a, navAnimFree);
  clearDetached();
}

// ── stateStyle (ADR-0131) → reglas `.elur-n<ID>:<pseudo>` ──────────
// Web materializa una hoja gestionada con :active/:hover/:focus-visible/
// aria-selected/aria-disabled + !important. GTK CSS ya tiene los
// pseudo-estados nativos y .clase:pseudo gana a .clase por
// especificidad — no hace falta !important. Orden de emisión = orden
// del contrato (selected<hovered<focused<pressed<disabled): a igual
// especificidad gana la última regla.

static const std::pair<const char *, const char *> STATE_SEL[] = {
    {"selected", ":selected"},     {"hovered", ":hover"},
    {"focused", ":focus-visible"}, {"pressed", ":active"},
    {"disabled", ":disabled"},
};

static std::string kebab(const std::string &k) {
  std::string o;
  for (char c : k) {
    if (c >= 'A' && c <= 'Z') {
      o += '-';
      o += (char)(c + 32);
    } else
      o += c;
  }
  return o;
}

// Sin unidad: como UNITLESS de stateStyleDecls salvo letterSpacing —
// web lo emite unitless y el navegador lo descarta (length requerido);
// Android sí lo aplica → GTK recibe px (paridad con quien aplica).
static bool stateUnitless(const std::string &k) {
  return k == "opacity" || k == "fontWeight" || k == "scaleX" ||
         k == "scaleY" || k == "rotate";
}

static std::string stateCssVal(const std::string &k, const modules::Json &v) {
  if (v.kind == modules::Json::Num) {
    char b[32];
    cssNum(v.num, b); // punto decimal forzado — es_ES daría "0,75"
    std::string s = b;
    return stateUnitless(k) ? s : s + "px";
  }
  if (v.kind == modules::Json::Str)
    return v.str;
  return {};
}

// Estilo de estado → declaraciones CSS. Transform se compone como
// composeTransformCss (translateX/Y px, scale(x,y), rotate deg) —
// GTK CSS acepta la misma sintaxis de funciones.
static std::string composeTransform(bool hasTx, double tx, bool hasTy,
                                    double ty, bool hasS, double sx, double sy,
                                    bool hasRot, double rot) {
  std::string tf;
  char b[32];
  if (hasTx)
    tf += " translateX(" + std::string(cssNum(tx, b)) + "px)";
  if (hasTy)
    tf += " translateY(" + std::string(cssNum(ty, b)) + "px)";
  if (hasS) {
    cssNum(sx, b);
    std::string s = b;
    tf += " scale(" + s + "," + cssNum(sy, b) + ")";
  }
  if (hasRot)
    tf += " rotate(" + std::string(cssNum(rot, b)) + "deg)";
  return tf.empty() ? tf : tf.substr(1);
}

static std::string stateDecls(const modules::Json &style) {
  std::string out;
  double tx = 0, ty = 0, sx = 1, sy = 1, rot = 0;
  bool hasTx = false, hasTy = false, hasS = false, hasRot = false;
  for (const auto &kv : style.obj) {
    const std::string &k = kv.first;
    const modules::Json &v = kv.second;
    if (k == "translateX") {
      tx = v.kind == modules::Json::Num ? v.num : spanPx(v);
      hasTx = true;
      continue;
    }
    if (k == "translateY") {
      ty = v.kind == modules::Json::Num ? v.num : spanPx(v);
      hasTy = true;
      continue;
    }
    if (k == "scaleX") {
      if (v.kind == modules::Json::Num)
        sx = v.num, hasS = true;
      continue;
    }
    if (k == "scaleY") {
      if (v.kind == modules::Json::Num)
        sy = v.num, hasS = true;
      continue;
    }
    if (k == "rotate") {
      rot = v.kind == modules::Json::Num ? v.num : 0;
      hasRot = true;
      continue;
    }
    std::string val = stateCssVal(k, v);
    if (val.empty())
      continue;
    if (k == "cursor")
      continue;
    // El contrato solo admite STATE_STYLE_KEYS — decls visuales
    // directas (kebab-case coincide salvo backgroundGradient→background-image).
    out += (k == "backgroundGradient" ? std::string("background-image")
                                      : kebab(k)) +
           ":" + val + ";";
  }
  std::string tf =
      composeTransform(hasTx, tx, hasTy, ty, hasS, sx, sy, hasRot, rot);
  if (!tf.empty())
    out += "transform:" + tf + ";";
  return out;
}

// Reglas de estado del nodo — `.clase:pseudo{decls}` por estado
// presente, en orden de prioridad creciente (a igual especificidad
// gana la última — como la hoja gestionada web).
static std::string stateRulesCss(AppNode &n) {
  if (n.stateStyle.kind != modules::Json::Obj)
    return {};
  std::string out;
  std::string cls = "." + nodeClass(n.id);
  for (auto &st : STATE_SEL) {
    const modules::Json *style = n.stateStyle.get(st.first);
    if (!style || style->kind != modules::Json::Obj)
      continue;
    std::string decls = stateDecls(*style);
    if (decls.empty())
      continue;
    out += cls + st.second + "{" + decls + "}";
  }
  return out;
}

void Applicator::applyVisualCss(AppNode &n) {
  std::string sel = "." + nodeClass(n.id) + " { ";
  bool any = false;
  auto find = [&](const char *k) -> std::string {
    auto i = n.visual.find(k);
    return i == n.visual.end() ? std::string() : i->second;
  };
  auto put = [&](const char *prop, const std::string &val) {
    sel += prop;
    sel += ": ";
    sel += val;
    sel += "; ";
    any = true;
  };
  if (std::string v = find("backgroundColor"); !v.empty())
    put("background-color", v);
  if (std::string v = find("backgroundGradient"); !v.empty())
    put("background-image", v);
  if (std::string v = find("color"); !v.empty())
    put("color", v);
  if (std::string v = find("borderRadius"); !v.empty())
    put("border-radius", v + "px");
  if (std::string v = find("borderTopLeftRadius"); !v.empty())
    put("border-top-left-radius", v + "px");
  if (std::string v = find("borderTopRightRadius"); !v.empty())
    put("border-top-right-radius", v + "px");
  if (std::string v = find("borderBottomRightRadius"); !v.empty())
    put("border-bottom-right-radius", v + "px");
  if (std::string v = find("borderBottomLeftRadius"); !v.empty())
    put("border-bottom-left-radius", v + "px");
  // Borde por edge: borderWidth es base de los 4 lados y
  // border<Edge>Width lo sobrescribe por lado. Los logical props del
  // vocabulario (borderInlineStart/EndWidth) se resuelven con direction
  // — Yoga ya recibió el edge resuelto para layout; aquí va el stroke.
  std::string bw = find("borderWidth");
  std::string bwT = find("borderTopWidth"), bwR = find("borderRightWidth"),
              bwB = find("borderBottomWidth"), bwL = find("borderLeftWidth"),
              bwS = find("borderInlineStartWidth"),
              bwE = find("borderInlineEndWidth");
  if (rtl_) std::swap(bwS, bwE);
  if (!bwS.empty()) bwL = bwS;
  if (!bwE.empty()) bwR = bwE;
  if (!bw.empty() || !bwT.empty() || !bwR.empty() || !bwB.empty() || !bwL.empty()) {
    if (bw.empty()) bw = "0";
    if (bwT.empty()) bwT = bw;
    if (bwR.empty()) bwR = bw;
    if (bwB.empty()) bwB = bw;
    if (bwL.empty()) bwL = bw;
    std::string bs = find("borderStyle");
    std::string bc = find("borderColor");
    put("border-style", bs.empty() ? "solid" : bs);
    put("border-color", bc.empty() ? "black" : bc);
    if (bwT == bwR && bwR == bwB && bwB == bwL)
      put("border-width", bwT + "px");
    else
      put("border-width", bwT + "px " + bwR + "px " + bwB + "px " + bwL + "px");
  }
  if (n.fontSizePx > 0) {
    char b[24];
    put("font-size", std::string(cssNum(n.fontSizePx * fontScale_, b)) + "px");
  } else if (std::string v = find("fontSize"); !v.empty())
    put("font-size", v + "px");
  if (std::string v = find("fontWeight"); !v.empty())
    put("font-weight", v == "bold" ? "700" : v == "normal" ? "400" : v);
  if (std::string v = find("fontFamily"); !v.empty())
    // fontFamily llega como stack CSS ("Mareas Serif", Palatino, serif).
    // Solo se traduce la primera familia declarada→real (ADR-0135:
    // fontconfig ignora alias inyectados en runtime — la traducción
    // vive en el host); el resto del stack sigue como fallback.
    put("font-family", elur::fonts::resolveStack(v));
  if (std::string v = find("fontStyle"); !v.empty())
    put("font-style", v);
  if (std::string v = find("letterSpacing"); !v.empty())
    put("letter-spacing", v + "px");
  // ADR-0244: fontVariant "tabular-nums"|"normal" mapea 1:1 al
  // numeric-spacing de CSS Fonts 3 — GTK4 lo traduce a la feature
  // OpenType `tnum` del PangoLayout, así que render y medida del
  // label usan los mismos avances tabulares (sin divergencia px).
  if (std::string v = find("fontVariant"); !v.empty())
    put("font-variant-numeric", v);
  if (std::string v = find("__pad"); !v.empty())
    put("padding", v);
  if (std::string v = find("textDecoration"); !v.empty()) {
    if (v.find("underline") != std::string::npos)
      put("text-decoration", "underline");
    else if (v.find("line-through") != std::string::npos)
      put("text-decoration", "line-through");
    else
      put("text-decoration", "none");
  }
  // ADR-0038: las partes translateX/Y, scaleX/Y, rotate viven en
  // n.transform (dobles crudos) → transform compuesto (misma regla
  // que web, CSS nativo).
  {
    auto num = [&](const char *k, bool &has) -> double {
      // ADR-0023: la parte animada pisa la estática mientras el tick
      // corre (como WAAPI/ViewPropertyAnimator sobre el estilo base).
      auto a = n.animTf.find(k);
      if (a != n.animTf.end()) {
        has = true;
        return a->second;
      }
      auto i = n.transform.find(k);
      has = i != n.transform.end();
      return has ? i->second : 0;
    };
    bool htx, hty, hsx, hsy, hr;
    double tx = num("translateX", htx), ty = num("translateY", hty);
    double sx = num("scaleX", hsx), sy = num("scaleY", hsy);
    double rot = num("rotate", hr);
    std::string tf = composeTransform(htx, tx, hty, ty, hsx || hsy,
                                      hsx ? sx : 1, hsy ? sy : 1, hr, rot);
    if (!tf.empty())
      put("transform", tf);
  }
  sel += "}";
  if (!any)
    sel.clear();
  // ADR-0225: accentColor tiñe el control interactivo nativo — el
  // acento vive en nodos internos del widget (highlight del scale,
  // check del checkbutton), no en la caja del widget mismo.
  if (std::string acc = find("accentColor"); !acc.empty()) {
    const std::string cls = "." + nodeClass(n.id);
    if (n.type == "slider") {
      // El trough vacío se normaliza a gris claro — web/Android lo
      // pintan así por defecto; el tema oscuro del escritorio lo
      // volvía negro (ADR-0225).
      sel += cls + " trough { background-color: #E0E0E0; }";
      sel += cls + " trough highlight { background-color: " + acc +
             "; border-color: " + acc + "; }";
      sel += cls + " trough slider { background-color: " + acc + "; }";
    } else if (n.type == "switch") {
      if (n.switchVariant == "checkbox") {
        sel += cls + " check:checked { background-color: " + acc +
               "; border-color: " + acc + "; color: #FFFFFF; }";
        // El unchecked también lleva el borde teñido — paridad con el
        // buttonTint de Android, que colorea ambos estados. Sin esto el
        // borde sale del tema del escritorio y puede quedar invisible
        // sobre el fondo de la app.
        sel += cls + " check { border-color: " + acc + "; }";
      } else
        sel += cls + ":checked trough { background-color: " + acc + "; }";
    }
  }
  // Text-input multiline (ADR-0216): el widget visible es el par
  // GtkScrolledWindow+GtkTextView — la clase del nodo cuelga del
  // scrolled y las reglas base no alcanzan al textview interior, cuyo
  // color/fondo los fija el tema del escritorio con más especificidad
  // que la herencia. Con estilo explícito en el nodo (el lowering A2UI
  // siempre lo envía) se propagan color/caret al texto y el fondo del
  // textview se vuelve transparente para que mande el del nodo.
  if (n.multiline) {
    const std::string cls = "." + nodeClass(n.id);
    std::string fg = find("color");
    std::string bg = find("backgroundColor");
    if (!fg.empty() || !bg.empty()) {
      sel += cls + " textview, " + cls + " textview text { ";
      if (!fg.empty())
        sel += "color: " + fg + "; caret-color: " + fg + "; ";
      if (!bg.empty())
        sel += "background-color: transparent; ";
      sel += "}";
    }
  }
  // ADR-0131: reglas `.clase:pseudo` tras la base — mayor
  // especificidad, el cambio de estado no cruza el puente JS.
  sel += stateRulesCss(n);
  // border-radius también en el clip overflow:hidden — GTK lo clipea
  // a la border box redondeada; sin la regla el recorte es rectangular.
  if (n.clip) {
    std::string clipDecls;
    if (std::string br = find("borderRadius"); !br.empty())
      clipDecls += "border-radius: " + br + "px; ";
    if (std::string v = find("borderTopLeftRadius"); !v.empty())
      clipDecls += "border-top-left-radius: " + v + "px; ";
    if (std::string v = find("borderTopRightRadius"); !v.empty())
      clipDecls += "border-top-right-radius: " + v + "px; ";
    if (std::string v = find("borderBottomRightRadius"); !v.empty())
      clipDecls += "border-bottom-right-radius: " + v + "px; ";
    if (std::string v = find("borderBottomLeftRadius"); !v.empty())
      clipDecls += "border-bottom-left-radius: " + v + "px; ";
    if (!clipDecls.empty())
      sel += "#elur-clip-" + std::to_string(n.id) + " { " + clipDecls + "}";
  }
  if (sel.empty())
    return;

  if (!n.css) {
    n.css = gtk_css_provider_new();
    gtk_style_context_add_provider_for_display(
        gtk_widget_get_display(n.w), GTK_STYLE_PROVIDER(n.css),
        GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
  }
  if (getenv("ELUR_DEBUG_CSS"))
    g_warning("[css] id=%d %s", n.id, sel.c_str());
  gtk_css_provider_load_from_string(n.css, sel.c_str());
}

// ── Layout ─────────────────────────────────────────────────────────

void Applicator::relayout() {
  yoga::RectSink sink = [this](int id, float x, float y, float w, float h) {
        auto it = nodes_.find(id);
        if (it == nodes_.end())
          return;
        AppNode &n = it->second;
        n.layX = x;
        n.layY = y;
        n.layW = w;
        n.layH = h;
        if (n.clip)
          elur_clip_set_box(ELUR_CLIP(n.clip), w, h);
        if (ELUR_IS_CLIP(n.w))
          elur_clip_set_box(ELUR_CLIP(n.w), w, h);
        if (n.absorbedBy)
          return;
        GtkWidget *parent = gtk_widget_get_parent(n.w);
        if (!parent || !GTK_IS_FIXED(parent))
          return;
        if (getenv("ELUR_DEBUG"))
          g_warning("[layout] id=%d type=%s -> %.0f,%.0f %.0fx%.0f", id,
                    n.type.c_str(), x, y, w, h);
        // Durante una nav-* el tick posee la posición: un relayout del
        // mismo batch re-emitiría la caja Yoga final y cancelaría el
        // slide (flash + salto). El tamaño sí puede re-aplicarse.
        if (!navAnimating_.count(n.w))
          gtk_fixed_move(GTK_FIXED(parent), n.w, x, y);
        gtk_widget_set_size_request(n.w, w > 0 ? (int)(w + 0.5f) : -1,
                                    h > 0 ? (int)(h + 0.5f) : -1);
      };
  int n = yoga::layoutIfDirty(sink);
  // Grid `columns` (path JS): Yoga hace wrap con basis+margin pero el
  // shrink solo ve basis — el margin del template nunca entra en la
  // celda. El basis se fija absoluto una vez conocido el ancho real:
  // celda = layW/cols menos el margin horizontal de la fila.
  bool colsChanged = false;
  for (auto &kv : nodes_) {
    AppNode &nd = kv.second;
    if (nd.type != "list" || nd.columns <= 1 || nd.layW <= 0)
      continue;
    for (int cid : nd.listChildren) {
      auto ci = nodes_.find(cid);
      if (ci == nodes_.end() || ci->second.hasExplicitWidth)
        continue;
      float m = yoga::nodeStyleMargin(cid, ELUR_EDGE_LEFT) +
                yoga::nodeStyleMargin(cid, ELUR_EDGE_RIGHT);
      float want = std::max(1.f, nd.layW / (float)nd.columns - m);
      if (std::abs(ci->second.colBasis - want) > 0.5f) {
        ci->second.colBasis = want;
        yoga::nodeSetStyle(cid, "flexBasis", true, want, "");
        colsChanged = true;
      }
    }
  }
  if (colsChanged)
    n += yoga::layoutIfDirty(sink);
  if (trace && n > 0)
    yoga::dumpRects(stderr);
}

void Applicator::setViewport(int w, int h) {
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

void Applicator::setRtl(bool rtl) {
  rtl_ = rtl;
  yoga::setViewport((float)vpW_, (float)vpH_, rtl);
}

void Applicator::warnOnce(std::unordered_map<std::string, int> &m,
                          const char *kind, const std::string &what) {
  int &c = m[what];
  c++;
  if (c == 1)
    g_warning("[elur-linux] %s sin soporte aún: %s", kind, what.c_str());
}

// ── Ops ────────────────────────────────────────────────────────────

void Applicator::applyFrame(JSContext *ctx, JSValueConst v) {
  applyCycle_++;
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
      g_warning("[op] %s id=%d p=%d c=%d i=%d", name.c_str(), id,
                jsInt(ctx, op, "parentId"), jsInt(ctx, op, "childId"),
                jsInt(ctx, op, "index"));

    if (name == "create-node") {
      createNode(id, jsGetStr(ctx, op, "type"));
    } else if (name == "update-text") {
      auto it = nodes_.find(id);
      if (it != nodes_.end())
        updateText(it->second, jsGetStr(ctx, op, "value"));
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
          if (JS_IsNumber(val)) {
            double d = 0;
            JS_ToFloat64(ctx, &d, val);
            if (getenv("ELUR_DEBUG"))
              g_warning("[style] id=%d %s=%g", id, ks.c_str(), d);
            applyStyle(id, ks, true, d, "");
          } else {
            std::string vs = jsStr(ctx, val);
            if (getenv("ELUR_DEBUG"))
              g_warning("[style] id=%d %s=%s", id, ks.c_str(), vs.c_str());
            applyStyle(id, ks, false, 0, vs);
          }
          JS_FreeValue(ctx, val);
          JS_FreeValue(ctx, key);
        }
        JS_FreePropertyEnum(ctx, tab, n);
      }
      JS_FreeValue(ctx, st);
    } else if (name == "update-props" || name == "update-platform-view-props") {
      // Mismo camino que Android (updateProps → applyPropsOnView): las
      // props de una platform-view pasan por el aplicador genérico.
      JSValue pr = jsGet(ctx, op, "changedProps");
      JSPropertyEnum *tab = nullptr;
      uint32_t n = 0;
      if (JS_GetOwnPropertyNames(ctx, &tab, &n, pr,
                                 JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
        for (uint32_t k = 0; k < n; k++) {
          JSValue key = JS_AtomToValue(ctx, tab[k].atom);
          JSValue val = JS_GetProperty(ctx, pr, tab[k].atom);
          applyProp(id, jsStr(ctx, key), val, ctx);
          JS_FreeValue(ctx, val);
          JS_FreeValue(ctx, key);
        }
        JS_FreePropertyEnum(ctx, tab, n);
      }
      JS_FreeValue(ctx, pr);
    } else if (name == "update-semantics") {
      applySemantics(id, ctx, op);
    } else if (name == "insert-child") {
      int parentId = jsInt(ctx, op, "parentId");
      int childId = jsInt(ctx, op, "childId");
      int index = jsInt(ctx, op, "index");
      auto ci = nodes_.find(childId);
      if (ci != nodes_.end()) {
        AppNode &child = ci->second;
        AppNode *parent = nullptr;
        auto pi = nodes_.find(parentId);
        if (pi != nodes_.end())
          parent = &pi->second;
        // Absorción en button: hijo text único va como label directo;
        // hijos compuestos (row/column, ADR-0226) montan sobre un
        // GtkFixed interno posicionado por Yoga (paridad Windows).
        if (parent && parent->type == "button" && child.type == "text" &&
            !parent->inner) {
          gtk_button_set_child(GTK_BUTTON(parent->w), child.w);
          child.absorbedBy = parentId;
          // El label nace con xalign/yalign=0 (texto fluye arriba-
          // izquierda en su rect); dentro de un botón el contrato es
          // contenido centrado (Android centra la etiqueta). Un
          // textAlign explícito llega después y gana (alignSet).
          if (GTK_IS_LABEL(child.w) && !child.alignSet)
            gtk_label_set_xalign(GTK_LABEL(child.w), 0.5f);
          if (GTK_IS_LABEL(child.w))
            gtk_label_set_yalign(GTK_LABEL(child.w), 0.5f);
        } else {
          if (parent && parent->type == "button" && !parent->inner) {
            parent->inner = gtk_fixed_new();
            gtk_widget_add_css_class(parent->inner, "elur-node");
            gtk_button_set_child(GTK_BUTTON(parent->w), parent->inner);
            if (parent->visual.erase("__pad") > 0)
              applyVisualCss(*parent);
          }
          GtkWidget *surf = surfaceOf(parentId);
          if (GTK_IS_FIXED(surf)) {
            // GtkFixed no tiene z-index: el orden de
            // inserción ES el orden de pintado (último
            // encima) — document order del display tree.
            // `index` < childCount → insert_before (el
            // popPreview del swipe-back monta la previa
            // BAJO la top; sin esto caería encima).
            GtkWidget *nth = gtk_widget_get_first_child(surf);
            for (int i = 0; nth && i < index; i++)
              nth = gtk_widget_get_next_sibling(nth);
            if (nth)
              gtk_widget_insert_before(child.w, surf, nth);
            else
              gtk_fixed_put(GTK_FIXED(surf), child.w, 0, 0);
          } else {
            warnOnce(unknownProps_, "insert",
                     (parent ? parent->type : "?") + "<-" + child.type);
          }
        }
      }
      yoga::nodeInsert(parentId, childId, index);
      auto lpi = nodes_.find(parentId);
      if (lpi != nodes_.end() && lpi->second.type == "list") {
        auto &vec = lpi->second.listChildren;
        if (std::find(vec.begin(), vec.end(), childId) == vec.end())
          vec.push_back(childId);
        if (lpi->second.columns > 1 && ci != nodes_.end() &&
            !ci->second.hasExplicitWidth) {
          char wb[24], pct[32];
          snprintf(pct, sizeof(pct), "%s%%",
                   g_ascii_dtostr(wb, sizeof(wb),
                                  100.0 / (double)lpi->second.columns));
          yoga::nodeSetStyle(childId, "flexBasis", false, 0, pct);
        }
      }
    } else if (name == "remove-child") {
      int parentId = jsInt(ctx, op, "parentId");
      int childId = jsInt(ctx, op, "childId");
      auto lpi = nodes_.find(parentId);
      if (lpi != nodes_.end() && lpi->second.type == "list") {
        auto &vec = lpi->second.listChildren;
        vec.erase(std::remove(vec.begin(), vec.end(), childId), vec.end());
      }
      auto ci = nodes_.find(childId);
      if (ci != nodes_.end()) {
        AppNode &child = ci->second;
        GtkWidget *par = gtk_widget_get_parent(child.w);
        auto pi = nodes_.find(parentId);
        bool isShell = pi != nodes_.end() && pi->second.type == "shell";
        bool exitHold = !isShell && child.exitSpec.kind == modules::Json::Obj &&
                        !child.exitSpec.obj.empty();
        if (exitHold) {
          // ADR-0023 v2: detach diferido — el widget queda parenteado
          // en su última posición (los hermanos refluyen sin él; es el
          // overlay de Android) hasta que delete-node dispare la anim.
          child.exitPending = true;
        } else if (par && GTK_IS_FIXED(par))
          gtk_fixed_remove(GTK_FIXED(par), child.w);
        else if (par && GTK_IS_BUTTON(par))
          gtk_button_set_child(GTK_BUTTON(par), nullptr);
        // Hijo detachado de un shell: la nav-* del mismo batch lo
        // re-inserta como overlay parallax (ADR-0013). Ref propia —
        // su delete-node puede llegar antes de la op nav.
        if (isShell) {
          clearDetached();
          detached_.w = child.w;
          g_object_ref(detached_.w);
          detached_.x = child.layX;
          detached_.y = child.layY;
          detached_.width = child.layW;
          detached_.height = child.layH;
        }
      }
      yoga::nodeRemove(parentId, childId);
    } else if (name == "move-child") {
      // La posición la reemite el próximo layout; z-order fino
      // entre hermanos queda aproximado (fase 1).
      yoga::nodeMove(jsInt(ctx, op, "parentId"), jsInt(ctx, op, "childId"),
                     jsInt(ctx, op, "index"));
    } else if (name == "delete-node") {
      dropHotkeys(id);
      auto it = nodes_.find(id);
      if (it != nodes_.end()) {
        AppNode n = std::move(it->second);
        nodes_.erase(it);
        if (n.exitSpec.kind == modules::Json::Obj && !n.exitSpec.obj.empty()) {
          // ADR-0023 v2: el píxel sobrevive al nodo — widget retenido
          // (o aún parenteado si remove-child lo difirió) hasta el
          // último frame; nodeAnimFree lo destruye al terminar.
          n.exitPending = false;
          exiting_[id] = std::move(n);
          playNodeAnim(exiting_[id], true);
        } else {
          destroyAppNode(n);
        }
      }
      yoga::nodeDelete(id);
    } else if (name == "attach-event") {
      attachEvent(id, jsGetStr(ctx, op, "event"), jsGetStr(ctx, op, "handler"),
                  jsGetStr(ctx, op, "class") == "continuous",
                  jsGetStr(ctx, op, "payload"));
    } else if (name == "detach-event") {
      detachEvent(id, jsGetStr(ctx, op, "event"));
    } else if (name == "nav-push" || name == "nav-pop" ||
               name == "nav-replace") {
      navTransition(name, ctx, op);
    } else if (name == "create-platform-view") {
      JSValue props = jsGet(ctx, op, "props");
      createPlatformView(id, jsGetStr(ctx, op, "module"),
                         jsGetStr(ctx, op, "view"), ctx, props);
      JS_FreeValue(ctx, props);
    } else if (name == "set-platform-view-visible") {
      auto it = nodes_.find(id);
      if (it != nodes_.end()) {
        JSValue vis = jsGet(ctx, op, "visible");
        gtk_widget_set_visible(it->second.w, JS_ToBool(ctx, vis));
        JS_FreeValue(ctx, vis);
      }
    } else if (name == "reset-node") {
      auto it = nodes_.find(id);
      if (it != nodes_.end() &&
          (it->second.type == "scroll-view" || it->second.type == "scroll")) {
        it->second.suppressSignal = true;
        gtk_adjustment_set_value(gtk_scrolled_window_get_vadjustment(
                                     GTK_SCROLLED_WINDOW(it->second.w)),
                                 0);
        it->second.suppressSignal = false;
      }
    } else {
      // set-list-*/list-*/layout/batch-update — caps ausentes
      // (native-list/Skia) → no deberían llegar; warn-once igualmente.
      warnOnce(unknownOps_, "op", name);
    }
    JS_FreeValue(ctx, op);
  }
  JS_FreeValue(ctx, ops);

  relayout();
  // ADR-0023 v2: exit-pending cuyo delete-node no llegó en el batch =
  // detach real (pool/diff) — se ejecuta ya, sin animación.
  sweepExitPending();
  // commit_ack — backpressure send→ack del backend embebido.
  int frame = jsInt(ctx, v, "frame");
  char fbuf[32];
  snprintf(fbuf, sizeof(fbuf), "%d", frame);
  cb_.callHandlerStr("__elur_commit_ack", fbuf);
}

// Medida de texto por Pango — port de StaticLayout (ElurRenderer.kt):
// layout propio con font/attrs resueltos del widget real, wrap a
// availW; desiredW = ancho de la línea más larga ya envuelta;
// height-for-width. lineHeight unitless (ADR-0140): lineCount × lh ×
// fontSize.
static void measureTextLayout(AppNode &n, PangoLayout *real, const char *txt,
                              int maxLines, float w, int wMode, float h,
                              int hMode, float &ow, float &oh) {
  if (!n.meas)
    n.meas = pango_layout_new(pango_layout_get_context(real));
  PangoLayout *pl = n.meas;
  pango_layout_set_text(pl, txt, -1);
  pango_layout_set_font_description(pl,
                                    pango_layout_get_font_description(real));
  pango_layout_set_attributes(pl, pango_layout_get_attributes(real));
  pango_layout_set_ellipsize(pl, pango_layout_get_ellipsize(real));
  pango_layout_set_wrap(pl, PANGO_WRAP_WORD_CHAR);
  int avail = (wMode == 0) ? -1 : (int)std::ceil(w) * PANGO_SCALE;
  pango_layout_set_width(pl, avail);
  // Pango: altura negativa = máximo de líneas (mismo contrato que
  // GtkLabel.lines; el measure debe respetarlo, no solo el pintado).
  pango_layout_set_height(pl, maxLines > 0 ? -maxLines : -1);
  // pango_layout_get_size + ceil (no get_pixel_size que redondea hacia abajo
  // subpíxeles como 35.4 -> 35 y provoca wrap espurio en la pasada EXACTLY=35).
  int pangoW = 0, pangoH = 0;
  pango_layout_get_size(pl, &pangoW, &pangoH);
  int pw = (pangoW + PANGO_SCALE - 1) / PANGO_SCALE;
  int ph = (pangoH + PANGO_SCALE - 1) / PANGO_SCALE;
  ow = (wMode == 1) ? w : (float)pw;
  if (wMode == 2 && ow > w)
    ow = w;
  float fh = (float)ph;
  if (n.lineHeight > 0 && n.fontSizePx > 0) {
    int lines = pango_layout_get_line_count(pl);
    fh = lines * n.lineHeight * n.fontSizePx * g_app.fontScale_;
  }
  oh = (hMode == 1) ? h : (hMode == 2 && fh > h) ? h : fh;
  // Padding host-side (Yoga lo salta en hojas con measureFunc): la
  // hoja mide contenido + padding, igual que el padW/padH de Android.
  ow += n.padL + n.padR;
  oh += n.padT + n.padB;
}

static void measureLabel(AppNode &n, GtkLabel *lbl, float w, int wMode, float h,
                         int hMode, float &ow, float &oh) {
  if (n.type == "text" && gtk_label_get_text(lbl)[0] == '\0') {
    // Texto vacío: CSS no genera line-box → 0x0 (ADR-0154).
    ow = oh = 0;
    return;
  }
  // Fuerza resolución de CSS (font-family, font-weight, letter-spacing) sobre
  // el GtkLabel y obtiene el ancho natural exacto que GTK4 necesita para
  // pintar sin ellipsizar (pango_layout_get_attributes no incluye CSS
  // letter-spacing, lo que causaba "+1 h..." espurio en píldoras con maxLines=1).
  int minNat = 0, natW = 0;
  gtk_widget_measure(GTK_WIDGET(lbl), GTK_ORIENTATION_HORIZONTAL, -1, &minNat,
                     &natW, nullptr, nullptr);
  PangoLayout *real = gtk_label_get_layout(lbl);
  if (!real) {
    ow = oh = 0;
    return;
  }
  measureTextLayout(n, real, gtk_label_get_text(lbl),
                    gtk_label_get_lines(lbl), w, wMode, h, hMode, ow, oh);
  if (wMode == 0) {
    float cssNatural = (float)natW + n.padL + n.padR;
    if (cssNatural > ow)
      ow = cssNatural;
  }
}

// text-input: misma medida de contenido que EditText (layout off-UI +
// padding declarado) — no la caja natural de GtkEntry. Vacío conserva
// caja de una línea (a diferencia de `text` → 0x0): el hint/cursor
// tienen altura real. create_pango_layout da el contexto del widget
// con la fuente ya resuelta por CSS (fontScale incluido); GTK4 no
// expone gtk_entry_get_layout (era GTK3).
static void measureEntry(AppNode &n, GtkEntry *e, float w, int wMode, float h,
                         int hMode, float &ow, float &oh) {
  const char *txt = gtk_editable_get_text(GTK_EDITABLE(e));
  PangoLayout *pl =
      gtk_widget_create_pango_layout(GTK_WIDGET(e), txt[0] ? txt : " ");
  if (!pl) {
    ow = oh = 0;
    return;
  }
  pango_layout_set_wrap(pl, PANGO_WRAP_WORD_CHAR);
  pango_layout_set_width(pl, (wMode == 0) ? -1 : (int)std::ceil(w) * PANGO_SCALE);
  int pangoW = 0, pangoH = 0;
  pango_layout_get_size(pl, &pangoW, &pangoH);
  int pw = (pangoW + PANGO_SCALE - 1) / PANGO_SCALE;
  int ph = (pangoH + PANGO_SCALE - 1) / PANGO_SCALE;
  g_object_unref(pl);
  ow = (wMode == 1) ? w : (float)pw;
  if (wMode == 2 && ow > w)
    ow = w;
  float fh = (float)ph;
  if (n.lineHeight > 0 && n.fontSizePx > 0)
    fh = n.lineHeight * n.fontSizePx * g_app.fontScale_;
  oh = (hMode == 1) ? h : (hMode == 2 && fh > h) ? h : fh;
  ow += n.padL + n.padR;
  oh += n.padT + n.padB;
}

// Baseline de hojas (alignItems:baseline): labels → baseline del
// primer renglón Pango (port del baseline de TextView Android); el
// resto → borde inferior.
static float baselineOf(AppNode &n, float w, float h) {
  GtkLabel *lbl = n.type == "text" ? GTK_LABEL(n.w)
                  : n.type == "button"
                      ? GTK_LABEL(gtk_button_get_child(GTK_BUTTON(n.w)))
                      : nullptr;
  if (!lbl)
    return h;
  float ow = 0, oh = 0;
  measureLabel(n, lbl, w, 0, h, 0, ow, oh);
  if (!n.meas)
    return oh;
  int b = pango_layout_get_baseline(n.meas);
  float bl = b >= 0 ? b / (float)PANGO_SCALE : oh;
  return bl + n.padT;
}

// ELUR_FONT_SCALE: override dev/paridad — gana sobre el setting del
// escritorio. Devuelve ≤0 si no hay override válido.
double elurEnvFontScale() {
  const char *e = getenv("ELUR_FONT_SCALE");
  if (!e || !*e)
    return -1;
  char *end = nullptr;
  double v = g_ascii_strtod(e, &end);
  return end != e && v > 0 ? v : -1;
}

// fontScale (§1.4 — espejo del contrato sp de Android): el fontSize
// declarado se multiplica por el factor vigente en cada resolución.
// Sin override la fuente es text-scaling-factor de GNOME, con watch =
// equivalente a onConfigurationChanged + ElurFontScale.reapplyAll.
void Applicator::initFontScale() {
  double s = elurEnvFontScale();
  if (s <= 0) {
    GSettingsSchemaSource *src = g_settings_schema_source_get_default();
    GSettingsSchema *sc = src ? g_settings_schema_source_lookup(
                                    src, "org.gnome.desktop.interface", TRUE)
                              : nullptr;
    if (sc) {
      fontScaleSettings_ = g_settings_new("org.gnome.desktop.interface");
      g_settings_schema_unref(sc);
      s = g_settings_get_double(fontScaleSettings_, "text-scaling-factor");
      g_signal_connect(fontScaleSettings_, "changed::text-scaling-factor",
                       G_CALLBACK(+[](GSettings *gs, const char *, gpointer) {
                         double v =
                             g_settings_get_double(gs, "text-scaling-factor");
                         if (v > 0)
                           g_app.applyFontScale(v);
                       }),
                       nullptr);
    }
  }
  fontScale_ = s > 0 ? s : 1.0;
}

// Re-aplica un factor nuevo: re-emite el CSS de los nodos con fontSize
// declarado, re-mide todas las hojas y relayout — el camino de
// ElurFontScale.reapplyAll + markAllMeasuredDirty de Android.
void Applicator::applyFontScale(double s) {
  if (s <= 0 || s == fontScale_)
    return;
  fontScale_ = s;
  for (auto &kv : nodes_)
    if (kv.second.fontSizePx > 0)
      applyVisualCss(kv.second);
  yoga::markAllLeavesDirty();
  relayout();
}

// ── ImageService (ADR-0071) — port del pipeline Android ────────────
// Identidad de request = (src, bucket destino): dos nodos en el mismo
// bucket comparten fetch+cache; entre buckets no. Waiters dedup por
// nodo (rebind actualiza, no acumula), cache LRU por bytes, presión
// live: si las vistas ya retienen más que el presupuesto, entregar
// sin cachear. El fetch remoto es libsoup async → el finish corre en
// el main context (single-thread ADR-0158 intacto); decode =
// gdk_texture_new_from_bytes (PNG/JPEG/WebP vía loaders de GTK4).

static constexpr int IMG_MAX_BYTES = 16 * 1024 * 1024;
static constexpr long IMG_MAX_CACHE = 16L * 1024 * 1024;
static constexpr long IMG_MAX_LIVE = 64L * 1024 * 1024;
static constexpr int IMG_MAX_WAITERS = 64;
static constexpr int IMG_MAX_SIDE = 1024;

// Bucket de destino (port de ElurImageService.destBucket): cuantiza el
// lado mayor a potencias de dos 64..1024 — la identidad del cache.
static int imgBucket(int px) {
  if (px <= 0)
    return IMG_MAX_SIDE;
  int b = 64;
  while (b < px && b < IMG_MAX_SIDE)
    b *= 2;
  return b < IMG_MAX_SIDE ? b : IMG_MAX_SIDE;
}

static std::string imgKey(const std::string &src, int bucket) {
  return std::to_string(bucket) + "|" + src;
}

// Aplica la textura al nodo con contabilidad live (los bytes que la
// vista retiene descuentan el presupuesto de cache — ADR-0071).
void Applicator::imgApplyTex(AppNode &n, GdkTexture *tex, int bytes) {
  imgLiveBytes_ -= n.imgBytes;
  n.imgBytes = tex ? bytes : 0;
  imgLiveBytes_ += n.imgBytes;
  gtk_picture_set_paintable(GTK_PICTURE(n.w),
                            tex ? GDK_PAINTABLE(tex) : nullptr);
}

void Applicator::imgEmit(AppNode &n, const char *event,
                         const std::string &data) {
  auto eb = n.events.find(event);
  if (eb == n.events.end())
    return;
  emitEvent(n, event, "program", data, eb->second);
}

// ADR-0204 — punto único de liquidación de una carga: éxito (load),
// fallback (un reintento) o fallo definitivo (error). El fallback corre
// antes de emitir error; load/error se despachan al canal attachado.
void Applicator::imgSettle(AppNode &n, GdkTexture *tex, int bytes) {
  if (tex) {
    imgApplyTex(n, tex, bytes);
    n.imgFailed = false;
    n.imgLoaded = true;
    n.imgW = gdk_texture_get_width(tex);
    n.imgH = gdk_texture_get_height(tex);
    const bool usedFallback = n.imgUsingFallback;
    n.imgLoadedFallback = usedFallback;
    n.imgUsingFallback = false;
    char buf[96];
    snprintf(buf, sizeof(buf), "{\"width\":%d,\"height\":%d%s}", n.imgW,
             n.imgH, usedFallback ? ",\"fallback\":true" : "");
    imgEmit(n, "load", buf);
    return;
  }
  if (!n.imgFallback.empty() && !n.imgUsingFallback &&
      n.imgFallback != n.imgSrc) {
    n.imgUsingFallback = true;
    imageLoad(n, n.imgFallback);
    return;
  }
  n.imgFailed = true;
  n.imgLoaded = false;
  const bool wasFallback = n.imgUsingFallback;
  n.imgFailedFallback = wasFallback;
  n.imgUsingFallback = false;
  imgApplyTex(n, nullptr, 0);
  std::string data = "{\"message\":\"image load failed\"";
  if (wasFallback)
    data += ",\"fallback\":true";
  data += "}";
  imgEmit(n, "error", data);
}

// Saca al nodo de todas las listas de waiters (rebind a otro src y
// delete-node). La entrada in-flight se conserva aunque quede vacía:
// el fetch en curso sigue — borrarla permitiría un fetch duplicado.
void Applicator::imgDropWaiter(int nodeId) {
  for (auto &kv : imgInFlight_)
    kv.second.erase(std::remove(kv.second.begin(), kv.second.end(), nodeId),
                    kv.second.end());
}

void Applicator::imgDeliver(const std::string &key, GdkTexture *tex,
                            int bytes) {
  auto it = imgInFlight_.find(key);
  std::vector<int> waiters;
  if (it != imgInFlight_.end()) {
    waiters = std::move(it->second);
    imgInFlight_.erase(it);
  }
  // Cache: solo si hay margen de presión live (la entrega no depende
  // del cache — si las vistas retienen demasiado, se entrega sin más).
  if (tex && imgLiveBytes_ <= IMG_MAX_LIVE) {
    auto old = imgCache_.find(key);
    if (old != imgCache_.end()) {
      imgCacheBytes_ -= old->second.bytes;
      imgLru_.erase(old->second.lru);
      g_object_unref(old->second.tex);
      imgCache_.erase(old);
    }
    ImgEnt e;
    e.tex = (GdkTexture *)g_object_ref(tex);
    e.bytes = bytes;
    imgLru_.push_front(key);
    e.lru = imgLru_.begin();
    imgCache_[key] = e;
    imgCacheBytes_ += bytes;
    while (imgCacheBytes_ > IMG_MAX_CACHE && !imgLru_.empty()) {
      const std::string &k = imgLru_.back();
      auto eit = imgCache_.find(k);
      if (eit != imgCache_.end()) {
        imgCacheBytes_ -= eit->second.bytes;
        g_object_unref(eit->second.tex);
        imgCache_.erase(eit);
      }
      imgLru_.pop_back();
    }
  }
  std::string src = key.substr(key.find('|') + 1);
  for (int id : waiters) {
    auto ni = nodes_.find(id);
    if (ni != nodes_.end() && ni->second.imgSrc == src)
      imgSettle(ni->second, tex, bytes);
  }
}

struct ImgFetchCtx {
  std::string key;
  SoupMessage *msg;
};

static void onImgFetched(GObject *, GAsyncResult *res, gpointer d) {
  ImgFetchCtx *c = static_cast<ImgFetchCtx *>(d);
  GError *err = nullptr;
  GBytes *body = soup_session_send_and_read_finish(g_app.soup_, res, &err);
  GdkTexture *tex = nullptr;
  int bytes = 0;
  if (!err && body && g_bytes_get_size(body) <= (gsize)IMG_MAX_BYTES &&
      soup_message_get_status(c->msg) == SOUP_STATUS_OK) {
    tex = gdk_texture_new_from_bytes(body, nullptr);
    if (tex)
      bytes = gdk_texture_get_width(tex) * gdk_texture_get_height(tex) * 4;
    else if (getenv("ELUR_DEBUG"))
      g_warning("[image] decode falló");
  } else if (getenv("ELUR_DEBUG"))
    g_warning("[image] fetch falló: %s (status %u)", err ? err->message : "?",
              soup_message_get_status(c->msg));
  g_app.imgDeliver(c->key, tex, bytes);
  if (tex)
    g_object_unref(tex);
  if (body)
    g_bytes_unref(body);
  if (err)
    g_error_free(err);
  g_object_unref(c->msg);
  delete c;
}

void Applicator::imageLoad(AppNode &n, const std::string &src) {
  if (n.imgSrc != src) {
    // Rebind: supersede — sale de waiters previos y descuenta lo que
    // la vista retenía del src anterior.
    imgDropWaiter(n.id);
    imgLiveBytes_ -= n.imgBytes;
    n.imgBytes = 0;
    gtk_picture_set_paintable(GTK_PICTURE(n.w), nullptr);
  }
  n.imgSrc = src;

  if (src.rfind("data:", 0) == 0) {
    // Estimación previa a materializar (3 bytes por 4 chars base64) —
    // un data: enorme se rechaza sin decodificar un byte (ADR-0071).
    size_t comma = src.find(',');
    long est = comma == std::string::npos
                   ? 0
                   : (long)((src.size() - comma - 1) * 3 / 4);
    if (est > 0 && est <= IMG_MAX_BYTES) {
      gsize outLen = 0;
      guchar *raw = g_base64_decode(src.c_str() + comma + 1, &outLen);
      if (raw && outLen <= (gsize)IMG_MAX_BYTES) {
        GBytes *gb = g_bytes_new_take(raw, outLen);
        GdkTexture *t = gdk_texture_new_from_bytes(gb, nullptr);
        g_bytes_unref(gb);
        if (t) {
          imgSettle(n, t,
                    gdk_texture_get_width(t) * gdk_texture_get_height(t) * 4);
          g_object_unref(t);
          return;
        }
        g_warning("[image] data: decode falló");
      } else {
        g_free(raw);
      }
    } else if (est > IMG_MAX_BYTES && getenv("ELUR_DEBUG"))
      g_warning("[image] data: over %dB", IMG_MAX_BYTES);
    imgSettle(n, nullptr, 0);
    return;
  }

  // Local (asset empaquetado o ruta de disco): decode síncrono con
  // reporte real de error. `GtkPicture.set_filename` no expone el fallo,
  // así que no puede alimentar `error`/`fallbackSrc`.
  if (src.rfind("http", 0) != 0) {
    GError *err = nullptr;
    GdkTexture *t = gdk_texture_new_from_filename(src.c_str(), &err);
    if (t) {
      imgSettle(n, t,
                gdk_texture_get_width(t) * gdk_texture_get_height(t) * 4);
      g_object_unref(t);
    } else {
      if (getenv("ELUR_DEBUG"))
        g_warning("[image] local decode falló: %s (%s)", src.c_str(),
                  err ? err->message : "?");
      if (err)
        g_error_free(err);
      imgSettle(n, nullptr, 0);
    }
    return;
  }

  int bucket = imgBucket((int)std::max(n.layW, n.layH));
  std::string key = imgKey(src, bucket);
  auto ci = imgCache_.find(key);
  if (ci != imgCache_.end()) {
    imgLru_.splice(imgLru_.begin(), imgLru_, ci->second.lru);
    imgSettle(n, ci->second.tex, ci->second.bytes);
    return;
  }
  auto &waiters = imgInFlight_[key];
  // Dedup por nodo: rebind mismo src re-apunta (id ya está — update).
  for (int wid : waiters)
    if (wid == n.id)
      return;
  if ((int)waiters.size() >= IMG_MAX_WAITERS)
    return; // overflow: el tag queda; el próximo bind reintenta
  waiters.push_back(n.id);
  if (waiters.size() > 1)
    return; // ya había request en vuelo para esta key

  if (!soup_)
    soup_ = soup_session_new();
  if (!imgCanc_)
    imgCanc_ = g_cancellable_new();
  SoupMessage *msg = soup_message_new("GET", src.c_str());
  if (!msg) {
    waiters.pop_back();
    imgDeliver(key, nullptr, 0);
    return;
  }
  auto *ctx = new ImgFetchCtx{key, msg};
  soup_session_send_and_read_async(soup_, msg, G_PRIORITY_DEFAULT, imgCanc_,
                                   onImgFetched, ctx);
}

void Applicator::init(GtkWidget *rootFixed, const HostOptions &,
                      HostCallbacks cb) {
  rootFixed_ = rootFixed;
  cb_ = std::move(cb);
  initFontScale();
  yoga::init();
  yoga::setMeasureHook([](int id, float w, int wMode, float h, int hMode,
                          float &ow, float &oh) {
    auto it = g_app.nodes_.find(id);
    if (it == g_app.nodes_.end()) {
      ow = oh = 0;
      return;
    }
    AppNode &n = it->second;
    GtkWidget *wgt = n.w;
    GtkLabel *lbl = n.type == "text" ? GTK_LABEL(wgt)
                    : n.type == "button"
                        ? GTK_LABEL(gtk_button_get_child(GTK_BUTTON(wgt)))
                        : nullptr;
    if (getenv("ELUR_DEBUG"))
      g_warning("[measure-in] id=%d type=%s w=%.0f wMode=%d h=%.0f hMode=%d",
                id, n.type.c_str(), w, wMode, h, hMode);
    if (lbl) {
      measureLabel(n, lbl, w, wMode, h, hMode, ow, oh);
    } else if (n.type == "text-input" && !n.multiline) {
      measureEntry(n, GTK_ENTRY(wgt), w, wMode, h, hMode, ow, oh);
    } else {
      int min = 0, nat = 0;
      if (wMode == 1) {
        ow = w;
      } else {
        gtk_widget_measure(wgt, GTK_ORIENTATION_HORIZONTAL, -1, &min, &nat,
                           nullptr, nullptr);
        ow = (wMode == 2 && nat > w) ? w : (float)nat;
      }
      if (hMode == 1) {
        oh = h;
      } else {
        gtk_widget_measure(wgt, GTK_ORIENTATION_VERTICAL, (int)(ow + 0.5f),
                           &min, &nat, nullptr, nullptr);
        oh = (hMode == 2 && nat > h) ? h : (float)nat;
      }
      // Switch antes de realize: gtk_widget_measure devuelve el
      // mínimo del tema (32×16) y el control queda aplastado — los
      // hosts fijan un intrínseco convencional (SwitchCompat ~52×32,
      // GtkSwitch realized ~46×24). El piso lo declara el control;
      // checkbox/radio miden su propio intrínseco (son ~18-20px).
      if (n.type == "switch" && n.switchVariant != "checkbox" &&
          n.switchVariant != "radio") {
        if (ow < 46) ow = 46;
        if (oh < 24) oh = 24;
      }
    }
    if (getenv("ELUR_DEBUG"))
      g_warning("[measure-out] id=%d -> %.0fx%.0f", id, ow, oh);
  });
  yoga::setBaselineHook([](int id, float w, float h) -> float {
    auto it = g_app.nodes_.find(id);
    if (it == g_app.nodes_.end())
      return h;
    return baselineOf(it->second, w, h);
  });
}

bool Applicator::measureInWindow(int id, double &x, double &y, double &w,
                                 double &h) {
  x = y = w = h = 0;
  auto it = nodes_.find(id);
  if (it == nodes_.end())
    return false;
  if (it->second.absorbedBy != 0) {
    auto pit = nodes_.find(it->second.absorbedBy);
    if (pit != nodes_.end())
      it = pit;
  }
  const AppNode &n = it->second;
  if (!n.w || !rootFixed_)
    return false;
  graphene_rect_t bounds;
  if (gtk_widget_compute_bounds(n.w, rootFixed_, &bounds) &&
      (bounds.size.width > 0.f || bounds.size.height > 0.f)) {
    x = bounds.origin.x;
    y = bounds.origin.y;
    w = bounds.size.width;
    h = bounds.size.height;
    return true;
  }
  if (n.layW < 0 && n.layH < 0)
    return false;
  double accX = n.layX;
  double accY = n.layY;
  GtkWidget *cur = gtk_widget_get_parent(n.w);
  while (cur && cur != rootFixed_) {
    if (GTK_IS_SCROLLED_WINDOW(cur)) {
      GtkAdjustment *ha =
          gtk_scrolled_window_get_hadjustment(GTK_SCROLLED_WINDOW(cur));
      GtkAdjustment *va =
          gtk_scrolled_window_get_vadjustment(GTK_SCROLLED_WINDOW(cur));
      if (ha)
        accX -= gtk_adjustment_get_value(ha);
      if (va)
        accY -= gtk_adjustment_get_value(va);
    }
    int pid = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(cur), "elur-id"));
    if (pid > 0) {
      auto p = nodes_.find(pid);
      if (p != nodes_.end()) {
        accX += p->second.layX;
        accY += p->second.layY;
      }
    }
    cur = gtk_widget_get_parent(cur);
  }
  x = accX;
  y = accY;
  w = n.layW > 0 ? n.layW : 0;
  h = n.layH > 0 ? n.layH : 0;
  return true;
}

void Applicator::shutdown() {
  clearDetached();
  if (imgCanc_)
    g_cancellable_cancel(imgCanc_);
  if (imgCanc_)
    g_object_unref(imgCanc_);
  imgCanc_ = nullptr;
  for (auto &kv : imgCache_)
    g_object_unref(kv.second.tex);
  imgCache_.clear();
  imgLru_.clear();
  imgInFlight_.clear();
  if (soup_)
    g_object_unref(soup_);
  soup_ = nullptr;
  if (fontScaleSettings_)
    g_object_unref(fontScaleSettings_);
  // Move-erase: el free del tick no reencuentra el nodo y solo suelta
  // su NodeAnim — sin reentrancia sobre el mapa en iteración.
  while (!exiting_.empty()) {
    auto it = exiting_.begin();
    AppNode n = std::move(it->second);
    exiting_.erase(it);
    destroyAppNode(n);
  }
  while (!nodes_.empty()) {
    auto it = nodes_.begin();
    AppNode n = std::move(it->second);
    nodes_.erase(it);
    destroyAppNode(n);
  }
  yoga::shutdown();
  rootFixed_ = nullptr;
}

} // namespace elur
