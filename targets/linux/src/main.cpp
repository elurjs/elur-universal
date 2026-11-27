// main.cpp — host Elur para Linux (GTK4 + QuickJS-ng in-process).
//
// Uso:
//   elur-linux --dir generated [--app elurApp.js] [--signals elurSignals.js]
//              [--title T] [--width W] [--height H] [--now MS] [--trace]
//              [--rtl] [--deeplink scheme://app/path]
//
// Perfil de hilos (ADR-0187): por defecto S — el hilo GTK main ES el
// hilo JS y la serialización la da el main loop. Con
// -DELUR_THREAD_MODEL_D=ON el runtime corre en un hilo propio y GTK
// queda como ejecutor ui; toda entrada host→JS pasa por la cola de
// elur_host.cpp. El bridge declara platform="linux",
// engine="quickjs-ng" y el threadModel correspondiente.

#include "elur_applicator.h"
#include "elur_fonts.h"
#include "elur_host.h"
#include "elur_renderer.h"
#include "elur_shot.h"
#include "elur_skia_a11y.h"
#include "elur_skia_app.h"
#include <cstdio>
#include <gtk/gtk.h>

namespace {

elur::HostOptions g_opts;
GtkWidget *g_window = nullptr;
GtkWidget *g_rootFixed = nullptr;
bool g_booted = false;

// CSS base del host: neutraliza el cromo Adwaita por widget
// (ADR-0125) — padding/min a 0; el aspecto sale del estilo Elur.
const char *BASE_CSS = R"css(
.elur-node {
  padding: 0;
  margin: 0;
  min-width: 0;
  min-height: 0;
  /* El tema del escritorio puede ser oscuro (Mint-Y-Dark…) — su texto
     claro queda invisible sobre los fondos de la app. Elur posee su
     paleta: default oscuro como web/Android; el color de cada nodo lo
     gana el provider per-node (misma prioridad, se añade después). */
  color: #111;
}
button.elur-node {
  border: none;
  background: none;
  box-shadow: none;
  color: inherit;
}
.elur-node > label,
.elur-node > * > label { padding: 0; }
scrolledwindow.elur-node { border: none; }
/* entry/textview: el tema oscuro del escritorio pinta un fondo casi
   negro bajo el texto #111 — mismo reset que web (ADR-0125): el fondo
   y el borde los decide el estilo Elur del documento, no el cromo. */
entry.elur-node { border: none; box-shadow: none; background: none; }
textview.elur-node, textview.elur-node text {
  border: none; box-shadow: none; background: none;
}
checkbutton.elur-radio > check { border-radius: 9999px; }
)css";

// Resize del surface → viewport Yoga + relayout + onViewportResize.
void onSizeChanged(GtkWidget *w, gpointer) {
  if (!g_booted)
    return;
  // default-width/height: tamaño real de la ventana (lo actualiza GTK
  // tanto al set_default_size como al resize del usuario). El ancho
  // asignado del widget sigue en 0 hasta el primer layout — no usar.
  int width = 0, height = 0;
  gtk_window_get_default_size(GTK_WINDOW(w), &width, &height);
  if (width > 0 && height > 0) {
    elur::g_rend->setViewport(width, height);
    // ADR-0197: GTK usa píxeles lógicos — la señal JS recibe el mismo
    // sistema de unidades que el layout.
    char buf[96];
    snprintf(buf, sizeof buf, "{\"width\":%d,\"height\":%d}",
             width, height);
    elur::hostCallHandlerStr("__elur_viewport", buf);
  }
}

// Alt+Left → __elur_back (ADR-0159); Escape → __elur_back cuando hay
// overlay/interceptor activo (ADR-0200).
gboolean onKeyPressed(GtkEventControllerKey *, guint keyval, guint,
                      GdkModifierType state, gpointer) {
  if (keyval == GDK_KEY_Escape && elur::hostBackInterceptActive()) {
    elur::hostCallHandler("__elur_back");
    return TRUE;
  }
  if ((state & GDK_ALT_MASK) &&
      (keyval == GDK_KEY_Left || keyval == GDK_KEY_KP_Left)) {
    elur::hostCallHandler("__elur_back");
    return TRUE;
  }
  return FALSE;
}

gboolean onCloseRequest(GtkWindow *, gpointer) {
  elur::hostCallHandler("__elur_close");
  // El runtime decide si cierra (guardado); el host cierra la
  // ventana igualmente en fase 1 — declarado.
  return FALSE;
}

void emitReducedMotion() {
  GtkSettings *s = gtk_settings_get_default();
  gboolean animations = TRUE;
  if (s) g_object_get(s, "gtk-enable-animations", &animations, nullptr);
  elur::hostCallHandlerStr("__elur_reduced_motion", animations ? "0" : "1");
}

void onAnimationsChanged(GtkSettings *, GParamSpec *, gpointer) {
  if (g_booted) emitReducedMotion();
}

bool g_windowSuspended = false;

void onToplevelStateChanged(GdkToplevel *top, GParamSpec *, gpointer) {
  if (!g_booted) return;
  GdkToplevelState st = gdk_toplevel_get_state(top);
  bool hidden = (st & (GDK_TOPLEVEL_STATE_MINIMIZED |
                       GDK_TOPLEVEL_STATE_SUSPENDED)) != 0;
  if (hidden == g_windowSuspended) return;
  g_windowSuspended = hidden;
  elur::hostCallHandler(hidden ? "__elur_suspend" : "__elur_resume");
}

void onWindowRealize(GtkWidget *w, gpointer) {
  GdkSurface *surf = gtk_native_get_surface(GTK_NATIVE(w));
  if (surf && GDK_IS_TOPLEVEL(surf)) {
    g_signal_connect(surf, "notify::state",
                     G_CALLBACK(onToplevelStateChanged), nullptr);
  }
}

void bootJs() {
  if (g_booted)
    return;
  g_booted = true;
  // Re-fijar LC_NUMERIC=C tras gtk_init: QuickJS-ng usa strtod/snprintf de C
  // en JSON.parse/Number.toString; con LC_NUMERIC=es_* un float como 0.8 se
  // trunca o formatea con coma y rompe canonicalJson/Ed25519 en SDUI.
  setlocale(LC_NUMERIC, "C");
  elur::hostInit(g_window, g_rootFixed, g_opts);
  elur::hostFlushPending();
  // ADR-0197 — estado inicial de la preferencia de animaciones.
  emitReducedMotion();
}

void onActivate(GtkApplication *app, gpointer) {
  setlocale(LC_NUMERIC, "C");
  // CSS neutralizador a nivel display.
  GtkCssProvider *base = gtk_css_provider_new();
  gtk_css_provider_load_from_string(base, BASE_CSS);
  gtk_style_context_add_provider_for_display(
      gdk_display_get_default(), GTK_STYLE_PROVIDER(base),
      GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);

  g_window = gtk_application_window_new(app);
  gtk_window_set_title(GTK_WINDOW(g_window), g_opts.title.c_str());
  gtk_window_set_default_size(GTK_WINDOW(g_window), g_opts.width,
                              g_opts.height);

  // Superficie raíz por renderer: GtkFixed (views, default) o
  // GtkDrawingArea (skia opt-in). Si se pidió skia sin la cap
  // compilada, el warn+fallback lo emite hostInit y aquí cae a fixed.
  bool wantSkia = g_opts.renderer == "skia" && elur::skiaAvailable();
  // Superficie Skia: raster por GtkDrawingArea (default) o GPU por
  // GtkGLArea cuando el backend es "gl" (fase 4, opt-in — con fallback
  // a raster si el contexto GL no arranca). Sin ELUR_SKIA_GL compilado
  // la petición gl cae a raster con warn.
  bool wantGl = g_opts.skiaBackend == "gl";
#if !ELUR_SKIA_GL
  if (wantSkia && wantGl) {
    g_warning("[elur-linux] skia-backend=gl sin soporte GPU compilado "
              "(libskia raster) — cayendo a raster");
    wantGl = false;
  }
#endif
  g_rootFixed = !wantSkia ? gtk_fixed_new()
                : wantGl  ? elur_skia_glarea_new()
                          : elur_skia_area_new();
  if (wantSkia) {
    // ADR-0181 — platform views bajo el carril árbol: el árbol se
    // pinta en el área pero las vistas nativas declaran widgets GTK
    // reales (su AT, sus eventos y sus props son gratis); viven como
    // hijos overlay posicionados por halign/margins al rect Yoga del
    // nodo — el espacio vacío del overlay no es pickable y el gesto
    // cae al canvas.
    GtkWidget *overlay = gtk_overlay_new();
    gtk_overlay_set_child(GTK_OVERLAY(overlay), g_rootFixed);
    gtk_window_set_child(GTK_WINDOW(g_window), overlay);
  } else {
    gtk_window_set_child(GTK_WINDOW(g_window), g_rootFixed);
  }

  // Fuentes declarativas del bundle (ADR-0135): antes de medir/pintar
  // — fontconfig del proceso queda con las caras + alias de familia.
  elur::fonts::registerBundleFonts(g_opts.bundleDir);

  g_signal_connect(g_window, "notify::default-width", G_CALLBACK(onSizeChanged),
                   nullptr);
  g_signal_connect(g_window, "notify::default-height",
                   G_CALLBACK(onSizeChanged), nullptr);
  // ADR-0197 — visibilidad real (minimizado/suspendido por compositor, no
  // pérdida de foco de teclado: en desktop una ventana sin foco sigue visible)
  // y reducedMotion del SO.
  g_signal_connect(g_window, "realize", G_CALLBACK(onWindowRealize), nullptr);
  if (GtkSettings *settings = gtk_settings_get_default()) {
    g_signal_connect(settings, "notify::gtk-enable-animations",
                     G_CALLBACK(onAnimationsChanged), nullptr);
  }
  GtkEventController *keys = gtk_event_controller_key_new();
  g_signal_connect(keys, "key-pressed", G_CALLBACK(onKeyPressed), nullptr);
  gtk_widget_add_controller(g_window, keys);
  g_signal_connect(g_window, "close-request", G_CALLBACK(onCloseRequest),
                   nullptr);

  gtk_window_present(GTK_WINDOW(g_window));

  if (!g_opts.shot.empty())
    elur::scheduleShot(g_window, g_opts.shot, g_opts.shotMs);

  // Boot del JS tras presentar: medida y tick necesitan widget real.
  g_idle_add(
      [](gpointer) -> gboolean {
        bootJs();
        return G_SOURCE_REMOVE;
      },
      nullptr);
}

} // namespace

int main(int argc, char **argv) {
  // LC_NUMERIC=C como defensa temprana — gtk_init re-fija LC_ALL al
  // locale del usuario, por lo que el wire real usa funciones
  // locale-independientes (g_ascii_strtod/g_ascii_dtostr) y cssNum
  // coma→punto. Bajo es_*, strtod llega a tragar comas ajenas
  // ("700,\n" consume la ',') y printf emite "1,5" que corrompe CSS
  // y JSON de eventos. La representación i18n vive en JS.
  setlocale(LC_NUMERIC, "C");
  for (int i = 1; i < argc; i++) {
    std::string a = argv[i];
    auto next = [&](std::string &out) {
      if (i + 1 < argc)
        out = argv[++i];
    };
    if (a == "--dir")
      next(g_opts.bundleDir);
    else if (a == "--app")
      next(g_opts.app);
    else if (a == "--signals")
      next(g_opts.signals);
    else if (a == "--title")
      next(g_opts.title);
    else if (a == "--width")
      g_opts.width = atoi(argv[++i]);
    else if (a == "--height")
      g_opts.height = atoi(argv[++i]);
    else if (a == "--now")
      g_opts.debugNow = atof(argv[++i]);
    else if (a == "--trace")
      g_opts.trace = true;
    else if (a == "--rtl")
      g_opts.rtl = true;
    else if (a == "--deeplink")
      next(g_opts.deeplink);
    else if (a == "--renderer")
      next(g_opts.renderer);
    else if (a == "--skia-backend")
      next(g_opts.skiaBackend);
    else if (a == "--shot")
      next(g_opts.shot);
    else if (a == "--shot-delay")
      g_opts.shotMs = atoi(argv[++i]);
    else if (a == "--help" || a == "-h") {
      g_print("elur-linux — host Elur GTK4\n"
              "  --dir DIR        directorio de bundles (default generated)\n"
              "  --app FILE       bundle app (default elurApp.js)\n"
              "  --signals FILE   bundle signals (default elurSignals.js)\n"
              "  --title T        título de ventana\n"
              "  --width W --height H  tamaño inicial\n"
              "  --now MS         reloj determinista (debugNow)\n"
              "  --rtl            dirección ambiente RTL\n"
              "  --deeplink URL   deeplink inicial (scheme://app/path)\n"
              "  --renderer R     views (default) | skia (opt-in, requiere\n"
              "                   skia-libs compilado; env ELUR_RENDERER)\n"
              "  --shot FILE      PNG de la ventana tras el boot y sale\n"
              "  --shot-delay MS  espera antes del shot (default 900)\n"
              "  --trace          rects por id (ElurTrace)\n");
      return 0;
    }
  }
  // Env como default cuando no hay flag — misma semántica que
  // ELUR_FONT_SCALE/ELUR_DEBUG del host.
  if (g_opts.renderer == "views")
    if (const char *r = getenv("ELUR_RENDERER"))
      g_opts.renderer = r;
  if (const char *b = getenv("ELUR_SKIA_BACKEND"))
    g_opts.skiaBackend = b;

  GtkApplication *app =
      // NON_UNIQUE: instancias paralelas (paridad multi-carril, apps
      // distintas del mismo runtime) — la unicidad es responsabilidad
      // del .desktop del empaquetado, no del motor.
      gtk_application_new("com.elur.linux", G_APPLICATION_NON_UNIQUE);
  g_signal_connect(app, "activate", G_CALLBACK(onActivate), nullptr);
  // Flags propias ya consumidas arriba — argv vacío para que GOption
  // no rechace --dir/--app.
  int status = g_application_run(G_APPLICATION(app), 0, nullptr);
  elur::hostShutdown();
  g_object_unref(app);
  return status;
}
