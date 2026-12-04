// elur_host.cpp — ver header. ElurBridge global + entry points
// __elur_*. Frame source: gtk_widget_add_tick_callback one-shot por
// requestFrame (vsync del monitor). Timers: g_timeout_add one-shot
// → __elur_timer con el id (el runtime JS rearma intervalos).

#include "elur_host.h"
#include "elur_applicator.h"
#include "elur_modules.h"
#include "elur_skia_app.h"
#include <atomic>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <functional>
#include <mutex>
#include <queue>
#include <thread>
#include <unordered_map>
#include <vector>
#include "rand/elur_random.h"

// Módulo builtin del host (paridad con MainActivity): state
// (ADR-0075) — definido en elur_state_module.cpp.
void elurRegisterStateModule();
void elurRegisterHttpModule();
void elurRegisterRealtimeModule();
void elurRegisterUiModule();
void elurRegisterTckModule();
// ADR-0182 — módulo "crypto": verificación ed25519 SDUI sobre OpenSSL
// EVP. Sin ELUR_HAVE_CRYPTO (libcrypto ausente al build) es no-op.
void elurRegisterCryptoModule();

// ADR-0187 — perfil de hilos: S (js = ui = hilo GTK) por defecto;
// D (hilo JS propio + cola de tareas) bajo -DELUR_THREAD_MODEL_D=ON.
#ifndef ELUR_THREAD_MODEL_D
#define ELUR_THREAD_MODEL_D 0
#endif

namespace elur {

// Renderer activo: views por defecto; skia si la opción y la cap lo
// permiten (hostInit decide). Antes de hostInit apunta al de views.
HostRenderer *g_rend = &g_app;

namespace {

JSRuntime *g_rt = nullptr;
JSContext *g_ctx = nullptr;
GtkWidget *g_window = nullptr;
GtkWidget *g_rootFixed = nullptr;
HostOptions g_opts;
bool g_frameArmed = false;
std::atomic<bool> g_backIntercept{false};
std::unordered_map<int, guint> g_timers;

#if ELUR_THREAD_MODEL_D
// Ejecutor `js` (perfil D): hilo propio con cola de closures. Toda
// entrada host→JS (eventos, timers, frame, commit_ack, replies de
// módulo) se encola aquí — el runtime lo toca un solo hilo
// (invariante 1). El hilo `ui` (GTK) posee los widgets y un segundo
// contexto QuickJS parse-only: las ops cruzan como JSON string (el
// carril flushOps no se instala — JSValue no cruza hilos).
std::mutex g_jsMu;
std::condition_variable g_jsCv;
std::queue<std::function<void()>> g_jsQ;
std::thread g_jsThread;
std::thread::id g_jsTid;
std::atomic<bool> g_jsQuit{false};
std::atomic<bool> g_jsReady{false};

bool onJsThread() { return std::this_thread::get_id() == g_jsTid; }

// Contexto parse-only del hilo ui: recibe el JSON de ops y lo entrega
// a applyFrame (que solo lee por el ctx pasado). Nunca evalúa JS.
JSRuntime *g_prt = nullptr;
JSContext *g_pctx = nullptr;

void jsPost(std::function<void()> fn) {
  {
    std::lock_guard<std::mutex> lk(g_jsMu);
    g_jsQ.push(std::move(fn));
  }
  g_jsCv.notify_one();
}

void jsLoop() {
  for (;;) {
    std::function<void()> fn;
    {
      std::unique_lock<std::mutex> lk(g_jsMu);
      g_jsCv.wait(lk, [] { return g_jsQuit.load() || !g_jsQ.empty(); });
      if (g_jsQuit.load() && g_jsQ.empty())
        return;
      fn = std::move(g_jsQ.front());
      g_jsQ.pop();
    }
    fn();
  }
}
#endif

// ── anti-reentrancia (invariante 4, perfil S): un callback host→JS
// mientras un applyFrame corre se encola — nunca se anida un JS_Call
// sobre la pila del apply. En perfil D la cola del hilo js ya es la
// barrera (los posts no anidan).
int g_inApply = 0;
struct PendingCall {
  std::string name;
  bool hasValue;
  std::string value;
};
std::vector<PendingCall> g_pendingCalls;
bool g_drainScheduled = false;

void callHandler0(const char *name);
void callHandlerStr(const char *name, const char *value);

gboolean drainPendingCalls(gpointer) {
  g_drainScheduled = false;
  std::vector<PendingCall> batch;
  batch.swap(g_pendingCalls);
  for (auto &p : batch) {
    if (p.hasValue)
      callHandlerStr(p.name.c_str(), p.value.c_str());
    else
      callHandler0(p.name.c_str());
  }
  return G_SOURCE_REMOVE;
}

void deferCall0(const char *name) {
  g_pendingCalls.push_back({name, false, {}});
  if (!g_drainScheduled) {
    g_drainScheduled = true;
    g_idle_add(drainPendingCalls, nullptr);
  }
}

void deferCallStr(const char *name, const char *value) {
  g_pendingCalls.push_back({name, true, value ? value : ""});
  if (!g_drainScheduled) {
    g_drainScheduled = true;
    g_idle_add(drainPendingCalls, nullptr);
  }
}

// ── helpers JS ─────────────────────────────────────────────────────

void logJsException(JSContext *ctx, const char *label) {
  JSValue exc = JS_GetException(ctx);
  const char *s = JS_ToCString(ctx, exc);
  g_warning("[elur] %s: %s", label, s ? s : "unknown");
  if (s)
    JS_FreeCString(ctx, s);
  JS_FreeValue(ctx, exc);
}

void drainJobs() {
  JSContext *pctx = nullptr;
  while (JS_IsJobPending(g_rt)) {
    int r = JS_ExecutePendingJob(g_rt, &pctx);
    if (r < 0) {
      logJsException(pctx ? pctx : g_ctx, "pending job");
      break;
    }
  }
}

JSValue globalFn(const char *name) {
  JSValue global = JS_GetGlobalObject(g_ctx);
  JSValue fn = JS_GetPropertyStr(g_ctx, global, name);
  JS_FreeValue(g_ctx, global);
  return fn;
}

// ADR-0188 §cuota — un aborto por interrupt llega al JS_Call como
// excepción uncatchable: el tick del runner murió a mitad de la
// iteración y su animación in-flight quedó marcada. Este hook es la
// entrada que expulsa la animación y re-arma el frame. Contrato de la
// cap workletQuota: el host la invoca tras todo aborto uncatchable.
void elurInterruptRecovery() {
  JSValue rec = globalFn("__elurInterruptRecovery");
  if (JS_IsFunction(g_ctx, rec)) {
    JSValue r = JS_Call(g_ctx, rec, JS_UNDEFINED, 0, nullptr);
    if (JS_IsException(r))
      logJsException(g_ctx, "recovery error");
    JS_FreeValue(g_ctx, r);
  }
  JS_FreeValue(g_ctx, rec);
}

void callHandler0(const char *name) {
#if ELUR_THREAD_MODEL_D
  if (!onJsThread()) {
    if (!g_jsReady.load())
      return; // js aún no evalúa
    jsPost([n = std::string(name)] { callHandler0(n.c_str()); });
    return;
  }
#endif
  if (!ELUR_THREAD_MODEL_D && g_inApply > 0) {
    deferCall0(name);
    return;
  }
  // Pre-jsBoot (S) o js no listo (D en hilo js): el runtime aún no
  // existe — los eventos tempranos se re-emiten tras el mount.
  if (!g_ctx)
    return;
  JSValue fn = globalFn("__elurCallHandler");
  if (JS_IsFunction(g_ctx, fn)) {
    JSValue arg = JS_NewString(g_ctx, name);
    JSValue ret = JS_Call(g_ctx, fn, JS_UNDEFINED, 1, &arg);
    if (JS_IsException(ret)) {
      JSValue exc = JS_GetException(g_ctx);
      const bool uncatch = JS_IsUncatchableError(exc);
      JS_Throw(g_ctx, exc);
      logJsException(g_ctx, "handler error");
      if (uncatch)
        elurInterruptRecovery();
    }
    JS_FreeValue(g_ctx, ret);
    JS_FreeValue(g_ctx, arg);
  }
  JS_FreeValue(g_ctx, fn);
  drainJobs();
}

void callHandlerStr(const char *name, const char *value) {
#if ELUR_THREAD_MODEL_D
  if (!onJsThread()) {
    if (!g_jsReady.load())
      return;
    jsPost([n = std::string(name), v = std::string(value ? value : "")] {
      callHandlerStr(n.c_str(), v.c_str());
    });
    return;
  }
#endif
  if (!ELUR_THREAD_MODEL_D && g_inApply > 0) {
    deferCallStr(name, value);
    return;
  }
  if (!g_ctx)
    return;
  JSValue fn = globalFn("__elurCallHandlerWithString");
  if (JS_IsFunction(g_ctx, fn)) {
    if (getenv("ELUR_DEBUG"))
      g_warning("[dispatch] %s <- %.120s", name, value ? value : "");
    JSValue args[2] = {JS_NewString(g_ctx, name),
                       JS_NewString(g_ctx, value ? value : "")};
    JSValue ret = JS_Call(g_ctx, fn, JS_UNDEFINED, 2, args);
    if (JS_IsException(ret)) {
      JSValue exc = JS_GetException(g_ctx);
      const bool uncatch = JS_IsUncatchableError(exc);
      JS_Throw(g_ctx, exc);
      logJsException(g_ctx, "handler error");
      if (uncatch)
        elurInterruptRecovery();
    }
    JS_FreeValue(g_ctx, ret);
    JS_FreeValue(g_ctx, args[0]);
    JS_FreeValue(g_ctx, args[1]);
  } else if (getenv("ELUR_DEBUG")) {
    g_warning("[dispatch] %s sin __elurCallHandlerWithString", name);
  }
  JS_FreeValue(g_ctx, fn);
  drainJobs();
}

// ── ElurBridge (JS → host) ─────────────────────────────────────────

#if ELUR_THREAD_MODEL_D
// Perfil D — boundary de marshal real: las ops cruzan al hilo ui como
// JSON string (flushOps no se instala → el backend usa este carril).
// El hilo ui parsea en su propio contexto QuickJS (g_pctx — JSValue
// no cruza hilos) y aplica; el ack vuelve por la cola de js.
// La llamada retorna ya — invariante 3: js→ui nunca bloquea.
void applyJsonOnUi(std::string json) {
  g_idle_add(
      [](gpointer data) -> gboolean {
        std::string *p = static_cast<std::string *>(data);
        JSValue v = JS_ParseJSON(g_pctx, p->data(), p->size(), "<flush>");
        delete p;
        if (JS_IsException(v)) {
          logJsException(g_pctx, "flush json parse");
          return G_SOURCE_REMOVE;
        }
        g_inApply++;
        g_rend->applyFrame(g_pctx, v);
        g_inApply--;
        JS_FreeValue(g_pctx, v);
        return G_SOURCE_REMOVE;
      },
      new std::string(std::move(json)));
}

JSValue jsFlush(JSContext *ctx, JSValueConst, int argc, JSValueConst *argv) {
  if (argc < 1)
    return JS_UNDEFINED;
  const char *json = JS_ToCString(ctx, argv[0]);
  if (!json)
    return JS_UNDEFINED;
  applyJsonOnUi(json);
  JS_FreeCString(ctx, json);
  return JS_UNDEFINED;
}
#else
// flushOps(frame, ops) — carril preferido: el array llega como JSValue
// vivo del MISMO contexto, cero serialización (en Android exigía
// JNI+codec). Se envuelve como {frame, ops} para applyFrame — el
// `frame` es el commitId que vuelve en __elur_commit_ack.
JSValue jsFlushOps(JSContext *ctx, JSValueConst, int argc, JSValueConst *argv) {
  if (argc < 2 || !JS_IsArray(argv[1]))
    return JS_UNDEFINED;
  JSValue wrap = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, wrap, "frame", JS_DupValue(ctx, argv[0]));
  JS_SetPropertyStr(ctx, wrap, "ops", JS_DupValue(ctx, argv[1]));
  g_inApply++;
  g_rend->applyFrame(ctx, wrap);
  g_inApply--;
  JS_FreeValue(ctx, wrap);
  return JS_UNDEFINED;
}

// flush(json) — Display List JSON por frame (el backend elige este
// carril al no existir flushOps/flushBinary).
JSValue jsFlush(JSContext *ctx, JSValueConst, int argc, JSValueConst *argv) {
  if (argc < 1)
    return JS_UNDEFINED;
  const char *json = JS_ToCString(ctx, argv[0]);
  if (!json)
    return JS_UNDEFINED;
  JSValue v = JS_ParseJSON(ctx, json, strlen(json), "<flush>");
  JS_FreeCString(ctx, json);
  if (JS_IsException(v)) {
    logJsException(ctx, "flush json parse");
    return JS_UNDEFINED;
  }
  g_inApply++;
  g_rend->applyFrame(ctx, v);
  g_inApply--;
  JS_FreeValue(ctx, v);
  return JS_UNDEFINED;
}
#endif

// requestFrame() — un tick del monitor por petición → __elur_frame.
// g_frameArmed es estado del hilo ui: en perfil D el armado se postea.
gboolean onTick(GtkWidget *, GdkFrameClock *, gpointer) {
  g_frameArmed = false;
  callHandler0("__elur_frame");
  return G_SOURCE_REMOVE;
}

JSValue jsRequestFrame(JSContext *, JSValueConst, int, JSValueConst *) {
#if ELUR_THREAD_MODEL_D
  g_idle_add(
      [](gpointer) -> gboolean {
        if (!g_frameArmed && g_window) {
          g_frameArmed = true;
          gtk_widget_add_tick_callback(g_window, onTick, nullptr, nullptr);
        }
        return G_SOURCE_REMOVE;
      },
      nullptr);
#else
  if (!g_frameArmed && g_window) {
    g_frameArmed = true;
    gtk_widget_add_tick_callback(g_window, onTick, nullptr, nullptr);
  }
#endif
  return JS_UNDEFINED;
}

// setTimer(id,ms)/clearTimer(id) — one-shot (el runtime rearma).
// En perfil D g_timers vive en el hilo ui: armado/desarmado por
// g_main_context_invoke (orden de posteo conservado).
gboolean onTimer(gpointer data) {
  int id = GPOINTER_TO_INT(data);
  g_timers.erase(id);
  char buf[32];
  snprintf(buf, sizeof(buf), "%d", id);
  callHandlerStr("__elur_timer", buf);
  return G_SOURCE_REMOVE;
}

#if ELUR_THREAD_MODEL_D
struct TimerOp {
  int32_t id;
  int32_t ms;
};
gboolean armTimerOnUi(gpointer data) {
  TimerOp *op = static_cast<TimerOp *>(data);
  auto it = g_timers.find(op->id);
  if (it != g_timers.end())
    g_source_remove(it->second);
  g_timers[op->id] = g_timeout_add(op->ms < 0 ? 0 : (guint)op->ms, onTimer,
                                   GINT_TO_POINTER(op->id));
  delete op;
  return G_SOURCE_REMOVE;
}
gboolean disarmTimerOnUi(gpointer data) {
  int32_t id = GPOINTER_TO_INT(data);
  auto it = g_timers.find(id);
  if (it != g_timers.end()) {
    g_source_remove(it->second);
    g_timers.erase(it);
  }
  return G_SOURCE_REMOVE;
}
#endif

JSValue jsSetTimer(JSContext *ctx, JSValueConst, int argc, JSValueConst *argv) {
  int32_t id = 0, ms = 0;
  if (argc < 2 || JS_ToInt32(ctx, &id, argv[0]) ||
      JS_ToInt32(ctx, &ms, argv[1]))
    return JS_UNDEFINED;
#if ELUR_THREAD_MODEL_D
  g_main_context_invoke(nullptr, armTimerOnUi, new TimerOp{id, ms});
#else
  auto it = g_timers.find(id);
  if (it != g_timers.end())
    g_source_remove(it->second);
  g_timers[id] =
      g_timeout_add(ms < 0 ? 0 : (guint)ms, onTimer, GINT_TO_POINTER(id));
#endif
  return JS_UNDEFINED;
}

JSValue jsClearTimer(JSContext *ctx, JSValueConst, int argc,
                     JSValueConst *argv) {
  int32_t id = 0;
  if (argc < 1 || JS_ToInt32(ctx, &id, argv[0]))
    return JS_UNDEFINED;
#if ELUR_THREAD_MODEL_D
  g_main_context_invoke(nullptr, disarmTimerOnUi, GINT_TO_POINTER(id));
#else
  auto it = g_timers.find(id);
  if (it != g_timers.end()) {
    g_source_remove(it->second);
    g_timers.erase(it);
  }
#endif
  return JS_UNDEFINED;
}

// openUrl(url) — integración SO (GtkUriLauncher GTK4, async).
void onUriLaunched(GObject *launcher, GAsyncResult *res, gpointer) {
  GError *err = nullptr;
  if (!gtk_uri_launcher_launch_finish(GTK_URI_LAUNCHER(launcher), res, &err)) {
    g_warning("[elur] openUrl falló: %s", err ? err->message : "?");
    if (err)
      g_error_free(err);
  }
  g_object_unref(launcher);
}

JSValue jsOpenUrl(JSContext *ctx, JSValueConst, int argc, JSValueConst *argv) {
  if (argc < 1)
    return JS_UNDEFINED;
  const char *url = JS_ToCString(ctx, argv[0]);
  if (!url)
    return JS_UNDEFINED;
#if ELUR_THREAD_MODEL_D
  g_idle_add(
      [](gpointer data) -> gboolean {
        std::string *u = static_cast<std::string *>(data);
        GtkUriLauncher *l = gtk_uri_launcher_new(u->c_str());
        gtk_uri_launcher_launch(l, GTK_WINDOW(g_window), nullptr, onUriLaunched,
                                nullptr);
        delete u;
        return G_SOURCE_REMOVE;
      },
      new std::string(url));
  JS_FreeCString(ctx, url);
#else
  GtkUriLauncher *l = gtk_uri_launcher_new(url);
  gtk_uri_launcher_launch(l, GTK_WINDOW(g_window), nullptr, onUriLaunched,
                          nullptr);
  JS_FreeCString(ctx, url);
#endif
  return JS_UNDEFINED;
}

// colorScheme() → "light"|"dark" — preferencia del desktop vía
// GtkSettings (gtk-application-prefer-dark-theme no existe en GTK4;
// la vía es libadwaita/portal — fase 1: env override + light).
JSValue jsColorScheme(JSContext *ctx, JSValueConst, int, JSValueConst *) {
  const char *env = g_getenv("ELUR_SCHEME");
  return JS_NewString(ctx,
                      (env && strcmp(env, "dark") == 0) ? "dark" : "light");
}

// debugNow() → ms fijados por --now (reloj determinista) o ≤0.
JSValue jsDebugNow(JSContext *ctx, JSValueConst, int, JSValueConst *) {
  return JS_NewFloat64(ctx, g_opts.debugNow);
}

#if ELUR_HAS_SKIA
// ADR-0194 — cap "skia-tree": el render-tree compartido está
// compilado (ELUR_HAS_SKIA). El carril activo lo decide --renderer;
// la cap solo declara que la superficie "custom" existe.
JSValue jsSupportsSkiaTree(JSContext *ctx, JSValueConst, int, JSValueConst *) {
  return JS_NewBool(ctx, 1);
}

// ADR-0194 — descriptor del backend del carril ("raster"|"gl" según
// --skia-backend / ELUR_SKIA_BACKEND). Informativo, no gate.
JSValue jsSkiaBackend(JSContext *ctx, JSValueConst, int, JSValueConst *) {
  return JS_NewString(ctx, g_opts.skiaBackend.c_str());
}
#endif

// callCommand(callId, module, command, argsJson) — ADR-0076 §11:
// dispatch al registry; la respuesta vuelve por
// __elur_module_result (async, nunca bloquea).
JSValue jsCallCommand(JSContext *ctx, JSValueConst, int argc,
                      JSValueConst *argv) {
  if (argc < 4)
    return JS_UNDEFINED;
  int32_t callId = 0;
  if (JS_ToInt32(ctx, &callId, argv[0]))
    return JS_UNDEFINED;
  const char *mod = JS_ToCString(ctx, argv[1]);
  const char *cmd = JS_ToCString(ctx, argv[2]);
  const char *args = JS_ToCString(ctx, argv[3]);
  if (mod && cmd)
    modules::registry().dispatch(callId, mod, cmd, args ? args : "{}");
  if (mod)
    JS_FreeCString(ctx, mod);
  if (cmd)
    JS_FreeCString(ctx, cmd);
  if (args)
    JS_FreeCString(ctx, args);
  return JS_UNDEFINED;
}

JSValue jsCancelCommand(JSContext *ctx, JSValueConst, int argc,
                        JSValueConst *argv) {
  int32_t callId = 0;
  if (argc >= 1 && JS_ToInt32(ctx, &callId, argv[0]) == 0)
    modules::registry().cancel(callId);
  return JS_UNDEFINED;
}

// ADR-0188 §cuotas — presupuesto CPU por llamada a fn de worklet en el
// runtime principal (mismo patrón que el contexto UI de Android):
// quickjs-ng llama al interrupt handler cada JS_INTERRUPT_COUNTER_INIT
// (~10k saltos hacia atrás); el runner arma antes de wk.fn y desarma en
// finally (ElurBridge.workletArm/workletDisarm, cap "workletQuota").
// UINT64_MAX = desarmado — el handler nunca llega a 0 en código del
// host; agotado (0) sigue cortando hasta el disarm del finally.
static std::atomic<uint64_t> g_wkBudget{UINT64_MAX};

// ~3M saltos por llamada a fn — un worklet legítimo es O(vistas);
// 200 polls ≈ ~20-50ms y cortan un bucle infinito sin congelar el tick.
#define ELUR_WK_POLLS_PER_FN 200u
// Heap/pila del runtime principal — paridad con el bridge Android
// (elurBridge.cpp): 64MB / 2MB. El contexto parse-only del ui (perfil
// D) recibe el mismo techo: su input es el JSON de ops propio, pero una
// frame patológica no debe poder agotar la heap del host.
#define ELUR_RT_HEAP_LIMIT (64u * 1024 * 1024)
#define ELUR_RT_STACK_LIMIT (2u * 1024 * 1024)

int elurInterruptHandler(JSContext *, void *) {
  uint64_t b = g_wkBudget.load(std::memory_order_relaxed);
  if (b == UINT64_MAX)
    return 0; // desarmado — código del host nunca corta
  if (b == 0) {
    // La excepción del interrupt es uncatchable (JS_SetUncatchableError):
    // ni catch ni finally corren — el src del wire no puede interceptarla
    // y el disarm del runner tampoco, así que ocurre aquí o todo el JS
    // posterior moriría en el primer poll. El JS_Call aborta sí o sí.
    g_wkBudget.store(UINT64_MAX, std::memory_order_relaxed);
    return 1;
  }
  g_wkBudget.store(b - 1, std::memory_order_relaxed);
  return 0;
}

JSValue jsWorkletArm(JSContext *ctx, JSValueConst, int argc,
                     JSValueConst *argv) {
  uint64_t polls = ELUR_WK_POLLS_PER_FN;
  if (argc > 0) {
    int64_t v = 0;
    if (JS_ToInt64(ctx, &v, argv[0]) == 0 && v > 0)
      polls = (uint64_t)v;
  }
  g_wkBudget.store(polls, std::memory_order_relaxed);
  return JS_UNDEFINED;
}

JSValue jsWorkletDisarm(JSContext *, JSValueConst, int, JSValueConst *) {
  g_wkBudget.store(UINT64_MAX, std::memory_order_relaxed);
  return JS_UNDEFINED;
}

// console.* — quickjs no define console; el bundle lo usa
// ([elur] runtime: … y logs de app).
JSValue jsConsole(JSContext *ctx, JSValueConst, int argc, JSValueConst *argv) {
  for (int i = 0; i < argc; i++) {
    const char *s = JS_ToCString(ctx, argv[i]);
    if (s) {
      g_print("%s%s", i ? " " : "", s);
      JS_FreeCString(ctx, s);
    }
  }
  g_print("\n");
  // stdout a un pipe queda block-buffered (4KB) — sin flush los
  // consumidores (harness TCK, `elur dev`) no ven `runtime:` ni logs
  // hasta que el buffer se llena o el proceso sale.
  fflush(stdout);
  return JS_UNDEFINED;
}

// ADR-0191 — ElurBridge.reportError(kind, json): canal de errores de
// producción JS→host. En desktop el sink es stderr etiquetado (el
// journal/la terminal lo capturan); mismo vocabulario cerrado que el
// ring de ElurMetrics en Android.
JSValue jsReportError(JSContext *ctx, JSValueConst, int argc,
                      JSValueConst *argv) {
  if (argc < 2)
    return JS_UNDEFINED;
  const char *kind = JS_ToCString(ctx, argv[0]);
  const char *json = JS_ToCString(ctx, argv[1]);
  g_printerr("[elur-error] %s %s\n", kind ? kind : "unknown",
             json ? json : "{}");
  if (kind)
    JS_FreeCString(ctx, kind);
  if (json)
    JS_FreeCString(ctx, json);
  return JS_UNDEFINED;
}

// ADR-0191 — rechazo sin handler (paridad con el tracker de Android):
// is_handled=1 es re-disparo tardío, no fallo. Reporta por el canal
// estructurado además del log.
void elurPromiseRejection(JSContext *ctx, JSValueConst, JSValueConst reason,
                          bool is_handled, void *) {
  if (is_handled)
    return;
  const char *err = JS_ToCString(ctx, reason);
  g_printerr("[elur] unhandled rejection: %s\n", err ? err : "unknown");
  if (err) {
    // JSON mínimo escapado — el detalle completo va al stderr de arriba.
    std::string esc;
    for (const char *p = err; *p && esc.size() < 480; p++) {
      char c = *p;
      if (c == '"' || c == '\\')
        esc += '\\';
      esc += (c == '\n' || c == '\r' || c == '\t') ? ' ' : c;
    }
    g_printerr("[elur-error] unhandled-rejection {\"m\":\"%s\"}\n",
               esc.c_str());
    JS_FreeCString(ctx, err);
  }
}

// ADR-0198 — global `__elurRandom(len) → ArrayBuffer` (CSPRNG del SO).
JSValue jsRandomBytes(JSContext *ctx, JSValueConst, int argc,
                      JSValueConst *argv) {
  int32_t len = 0;
  if (argc < 1 || JS_ToInt32(ctx, &len, argv[0]) < 0)
    return JS_ThrowTypeError(ctx, "__elurRandom(len) requiere un entero");
  if (len < 0 || len > 65536)
    return JS_ThrowRangeError(ctx, "__elurRandom: len fuera de 0..65536");
  std::vector<uint8_t> buf(static_cast<size_t>(len));
  if (!elur::randomFill(buf.data(), buf.size()))
    return JS_ThrowInternalError(ctx, "__elurRandom: sin entropía del SO");
  return JS_NewArrayBufferCopy(ctx, buf.data(), buf.size());
}

void installGlobals() {
  JSValue global = JS_GetGlobalObject(g_ctx);

  JSValue console = JS_NewObject(g_ctx);
  for (const char *m : {"log", "info", "warn", "error", "debug"})
    JS_SetPropertyStr(g_ctx, console, m,
                      JS_NewCFunction(g_ctx, jsConsole, m, 1));
  JS_SetPropertyStr(g_ctx, global, "console", console);
  // ADR-0198: CSPRNG síncrono para WinterTC (crypto.getRandomValues).
  JS_SetPropertyStr(g_ctx, global, "__elurRandom",
                    JS_NewCFunction(g_ctx, jsRandomBytes, "__elurRandom", 1));

  JSValue bridge = JS_NewObject(g_ctx);
  JS_SetPropertyStr(g_ctx, bridge, "flush",
                    JS_NewCFunction(g_ctx, jsFlush, "flush", 1));
#if !ELUR_THREAD_MODEL_D
  // ADR-0187 — flushOps pasa JSValue vivo: solo existe en perfil S
  // (mismo hilo). En D las ops cruzan serializadas por `flush`.
  JS_SetPropertyStr(g_ctx, bridge, "flushOps",
                    JS_NewCFunction(g_ctx, jsFlushOps, "flushOps", 2));
#endif
  JS_SetPropertyStr(g_ctx, bridge, "requestFrame",
                    JS_NewCFunction(g_ctx, jsRequestFrame, "requestFrame", 0));
  JS_SetPropertyStr(g_ctx, bridge, "setTimer",
                    JS_NewCFunction(g_ctx, jsSetTimer, "setTimer", 2));
  JS_SetPropertyStr(g_ctx, bridge, "clearTimer",
                    JS_NewCFunction(g_ctx, jsClearTimer, "clearTimer", 1));
  JS_SetPropertyStr(g_ctx, bridge, "openUrl",
                    JS_NewCFunction(g_ctx, jsOpenUrl, "openUrl", 1));
  JS_SetPropertyStr(g_ctx, bridge, "colorScheme",
                    JS_NewCFunction(g_ctx, jsColorScheme, "colorScheme", 0));
  JS_SetPropertyStr(g_ctx, bridge, "debugNow",
                    JS_NewCFunction(g_ctx, jsDebugNow, "debugNow", 0));
  JS_SetPropertyStr(g_ctx, bridge, "callCommand",
                    JS_NewCFunction(g_ctx, jsCallCommand, "callCommand", 4));
  JS_SetPropertyStr(
      g_ctx, bridge, "cancelCommand",
      JS_NewCFunction(g_ctx, jsCancelCommand, "cancelCommand", 1));
  // ADR-0188 — cap "workletQuota": armado/desarmado de la cuota CPU
  // por llamada a fn de worklet (interrupt handler sobre g_rt).
  JS_SetPropertyStr(g_ctx, bridge, "workletArm",
                    JS_NewCFunction(g_ctx, jsWorkletArm, "workletArm", 1));
  JS_SetPropertyStr(
      g_ctx, bridge, "workletDisarm",
      JS_NewCFunction(g_ctx, jsWorkletDisarm, "workletDisarm", 0));
  // ADR-0191 — cap "reportError": errores de producción JS→stderr
  // etiquetado ([elur-error] kind json).
  JS_SetPropertyStr(g_ctx, bridge, "reportError",
                    JS_NewCFunction(g_ctx, jsReportError, "reportError", 2));
#if ELUR_HAS_SKIA
  // ADR-0194 — cap "skia-tree" + descriptor de backend: solo se
  // declaran cuando el árbol Skia está compilado (mismo patrón de
  // cap-por-presencia que el resto de supports*).
  JS_SetPropertyStr(
      g_ctx, bridge, "supportsSkiaTree",
      JS_NewCFunction(g_ctx, jsSupportsSkiaTree, "supportsSkiaTree", 0));
  JS_SetPropertyStr(g_ctx, bridge, "skiaBackend",
                    JS_NewCFunction(g_ctx, jsSkiaBackend, "skiaBackend", 0));
#endif
  // ADR-0044/0158/0172: el host declara motor, plataforma y la versión
  // de superficie que implementa — el runtime no los infiere.
  JS_SetPropertyStr(g_ctx, bridge, "engine", JS_NewString(g_ctx, "quickjs-ng"));
  JS_SetPropertyStr(g_ctx, bridge, "platform", JS_NewString(g_ctx, "linux"));
  // ADR-0187 — topología de hilos: perfil S (js = ui = hilo GTK) por
  // defecto; perfil D (hilo JS propio) bajo ELUR_THREAD_MODEL_D.
  JS_SetPropertyStr(g_ctx, bridge, "threadModel",
                    JS_NewString(g_ctx, ELUR_THREAD_MODEL_D ? "D" : "S"));
  JS_SetPropertyStr(g_ctx, bridge, "bridgeAbi", JS_NewInt32(g_ctx, 1));
  JS_SetPropertyStr(g_ctx, global, "ElurBridge", bridge);

  JS_FreeValue(g_ctx, global);
}

// ── eval de bundles ────────────────────────────────────────────────

bool evalFile(const std::string &path, const char *label) {
  gchar *buf = nullptr;
  gsize len = 0;
  if (!g_file_get_contents(path.c_str(), &buf, &len, nullptr)) {
    g_warning("[elur] no se pudo leer %s", path.c_str());
    return false;
  }
  bool ok = true;
  if (g_str_has_suffix(path.c_str(), ".qjsc")) {
    // BC vendored — match exacto (ADR-0156/0157): JS_ReadObject +
    // EvalFunction; mismatch de BC = SyntaxError en read.
    JSValue f =
        JS_ReadObject(g_ctx, (const uint8_t *)buf, len, JS_READ_OBJ_BYTECODE);
    if (JS_IsException(f)) {
      logJsException(g_ctx, label);
      ok = false;
    } else {
      JSValue r = JS_EvalFunction(g_ctx, f);
      if (JS_IsException(r)) {
        logJsException(g_ctx, label);
        ok = false;
      } else {
        JS_FreeValue(g_ctx, r);
      }
    }
  } else {
    JSValue r = JS_Eval(g_ctx, buf, len, label, JS_EVAL_TYPE_GLOBAL);
    if (JS_IsException(r)) {
      logJsException(g_ctx, label);
      ok = false;
    } else {
      JS_FreeValue(g_ctx, r);
    }
  }
  g_free(buf);
  return ok;
}

} // namespace

// Lado js del boot: runtime + globals + evals + deeplink. En perfil S
// corre inline en hostInit; en D se postea al hilo js (toca g_ctx).
void jsBoot() {
  g_rt = JS_NewRuntime();
  // ADR-0188 — límites del runtime principal + cuota CPU por worklet.
  JS_SetMemoryLimit(g_rt, ELUR_RT_HEAP_LIMIT);
  JS_SetMaxStackSize(g_rt, ELUR_RT_STACK_LIMIT);
  JS_SetInterruptHandler(g_rt, elurInterruptHandler, nullptr);
  JS_SetHostPromiseRejectionTracker(g_rt, elurPromiseRejection, nullptr);
  g_ctx = JS_NewContext(g_rt);
  installGlobals();
#if ELUR_THREAD_MODEL_D
  g_jsReady = true;
#endif

  bool ok = true;
  std::string sig = g_opts.bundleDir + "/" + g_opts.signals;
  std::string app = g_opts.bundleDir + "/" + g_opts.app;
  if (!evalFile(sig, g_opts.signals.c_str()))
    ok = false;
  if (!evalFile(app, g_opts.app.c_str()))
    ok = false;
  drainJobs();
  (void)ok;

#if ELUR_THREAD_MODEL_D
  // Re-emitir viewport/densidad tras el mount — vuelve al hilo ui
  // (lee el tamaño real de la ventana) que re-despacha los handlers
  // recién registrados por la cola de js.
  g_idle_add(
      [](gpointer) -> gboolean {
        int vw = 0, vh = 0;
        gtk_window_get_default_size(GTK_WINDOW(g_window), &vw, &vh);
        int rw = vw > 0 ? vw : g_opts.width;
        int rh = vh > 0 ? vh : g_opts.height;
        g_rend->setViewport(rw, rh);
        char buf[96];
        snprintf(buf, sizeof buf, "{\"width\":%d,\"height\":%d,\"fontScale\":1}",
                 rw, rh);
        hostCallHandlerStr("__elur_viewport", buf);
        return G_SOURCE_REMOVE;
      },
      nullptr);
#endif

  // Deeplink inicial (--deeplink, ADR-0022): path+query, el host se
  // ignora (mismo corte que dispatchDeepLink de Android). Tras el
  // eval handlers["__elur_deeplink"] ya existe — el restoreGate JS
  // ordena el push frente al restore.
  if (!g_opts.deeplink.empty()) {
    std::string url = g_opts.deeplink;
    auto p = url.find("://");
    std::string path = "/";
    if (p != std::string::npos) {
      auto slash = url.find('/', p + 3);
      if (slash != std::string::npos)
        path = url.substr(slash);
    } else if (!url.empty() && url.front() == '/')
      path = url;
    callHandlerStr("__elur_deeplink", path.c_str());
    drainJobs();
  }
}

bool hostInit(GtkWidget *window, GtkWidget *rootFixed,
              const HostOptions &opts) {
  g_opts = opts;
  g_window = window;
  g_rootFixed = rootFixed;

#if ELUR_THREAD_MODEL_D
  // Contexto parse-only del hilo ui: recibe el JSON de ops del js.
  // Sin interrupt handler (nunca corre código del wire — solo
  // JS_ParseJSON de ops propias), pero heap/pila acotados igual.
  g_prt = JS_NewRuntime();
  JS_SetMemoryLimit(g_prt, ELUR_RT_HEAP_LIMIT);
  JS_SetMaxStackSize(g_prt, ELUR_RT_STACK_LIMIT);
  g_pctx = JS_NewContext(g_prt);
#endif

  // Carril Skia opt-in (ADR-0123): solo si la build lo compiló — sin
  // la lib hay warn explícito y el default views sigue siendo el path.
  if (opts.renderer == "skia") {
    if (HostRenderer *sk = skiaHostRenderer()) {
      g_rend = sk;
    } else {
      g_warning("[elur-linux] renderer=skia solicitado sin soporte "
                "compilado (targets/linux/skia-libs) — cayendo a views");
    }
  }

  HostCallbacks cbs;
  cbs.callHandler = [](const char *n) { callHandler0(n); };
  cbs.callHandlerStr = [](const char *n, const char *v) {
    callHandlerStr(n, v);
  };
  g_rend->init(rootFixed, opts, cbs);
  // Registry de módulos (ADR-0076): postFn hacia __elur_module_*
  // + registrar generado (bindings.linux del grafo).
  modules::initRegistry(
      [](const char *n, const char *v) { callHandlerStr(n, v); });
  {
    std::string id = opts.app;
    auto slash = id.rfind('/');
    if (slash != std::string::npos)
      id = id.substr(slash + 1);
    auto dot = id.rfind('.');
    if (dot != std::string::npos)
      id = id.substr(0, dot);
    if (!id.empty()) {
      modules::registry().setAppId(id);
      // ADR-0095: el módulo de contrato solo existe para assets TCK —
      // mismo gate que MainActivity (no forma parte del host real).
      if (id.rfind("elurTck", 0) == 0)
        elurRegisterTckModule();
    }
  }
  elurRegisterStateModule();
  elurRegisterHttpModule();
  elurRegisterRealtimeModule();
  elurRegisterUiModule();
  elurRegisterCryptoModule();
  g_rend->setTrace(opts.trace);
  if (opts.rtl)
    g_rend->setRtl(true);
  g_rend->setViewport(opts.width, opts.height);

#if ELUR_THREAD_MODEL_D
  g_jsThread = std::thread(jsLoop);
  // get_id() del objeto thread desde el padre — happens-before por el
  // propio spawn, sin ventana donde onJsThread() lea un id vacío.
  g_jsTid = g_jsThread.get_id();
  jsPost([] { jsBoot(); });
#else
  jsBoot();

  // Re-emitir viewport/densidad tras el mount — los handlers
  // (onViewportResize/onDensity) se registran al evaluar el bundle;
  // la emisión del init quedó antes de que existieran.
  int vw = 0, vh = 0;
  gtk_window_get_default_size(GTK_WINDOW(g_window), &vw, &vh);
  int rw = vw > 0 ? vw : opts.width;
  int rh = vh > 0 ? vh : opts.height;
  g_rend->setViewport(rw, rh);
  {
    char buf[96];
    snprintf(buf, sizeof buf, "{\"width\":%d,\"height\":%d,\"fontScale\":1}",
             rw, rh);
    callHandlerStr("__elur_viewport", buf);
    drainJobs();
  }

  // Idle pump de jobs (promises resueltas fuera de entry points
  // síncronos — p.ej. async mount chains).
  g_idle_add(
      [](gpointer) -> gboolean {
        drainJobs();
        return G_SOURCE_REMOVE;
      },
      nullptr);
#endif
  return true;
}

void hostShutdown() {
  g_backIntercept.store(false);
  for (auto &kv : g_timers)
    g_source_remove(kv.second);
  g_timers.clear();
  g_rend->shutdown();
#if ELUR_THREAD_MODEL_D
  // El runtime muere en su hilo dueño (invariante 1): tarea final que
  // libera ctx/rt; luego quit+join y el contexto parse-only del ui.
  if (g_jsThread.joinable()) {
    std::mutex mu;
    std::condition_variable cv;
    bool done = false;
    jsPost([&] {
      if (g_ctx)
        JS_FreeContext(g_ctx);
      if (g_rt)
        JS_FreeRuntime(g_rt);
      g_ctx = nullptr;
      g_rt = nullptr;
      {
        std::lock_guard<std::mutex> lk(mu);
        done = true;
      }
      cv.notify_one();
    });
    {
      std::unique_lock<std::mutex> lk(mu);
      cv.wait(lk, [&] { return done; });
    }
    g_jsQuit = true;
    g_jsCv.notify_one();
    g_jsThread.join();
  }
  if (g_pctx)
    JS_FreeContext(g_pctx);
  if (g_prt)
    JS_FreeRuntime(g_prt);
  g_pctx = nullptr;
  g_prt = nullptr;
#else
  if (g_ctx)
    JS_FreeContext(g_ctx);
  if (g_rt)
    JS_FreeRuntime(g_rt);
  g_ctx = nullptr;
  g_rt = nullptr;
#endif
}

void hostCallHandler(const char *name) { callHandler0(name); }
void hostCallHandlerStr(const char *name, const char *value) {
  callHandlerStr(name, value);
}
void hostFlushPending() {
#if ELUR_THREAD_MODEL_D
  jsPost([] {
    JSValue fn = globalFn("__elurFlush");
    if (JS_IsFunction(g_ctx, fn)) {
      JSValue ret = JS_Call(g_ctx, fn, JS_UNDEFINED, 0, nullptr);
      if (JS_IsException(ret))
        logJsException(g_ctx, "flush error");
      JS_FreeValue(g_ctx, ret);
    }
    JS_FreeValue(g_ctx, fn);
    drainJobs();
  });
#else
  JSValue fn = globalFn("__elurFlush");
  if (JS_IsFunction(g_ctx, fn)) {
    JSValue ret = JS_Call(g_ctx, fn, JS_UNDEFINED, 0, nullptr);
    if (JS_IsException(ret))
      logJsException(g_ctx, "flush error");
    JS_FreeValue(g_ctx, ret);
  }
  JS_FreeValue(g_ctx, fn);
  drainJobs();
#endif
}
void hostDrainJobs() {
#if ELUR_THREAD_MODEL_D
  jsPost([] { drainJobs(); });
#else
  drainJobs();
#endif
}
JSContext *hostCtx() { return g_ctx; }

void hostSetBackIntercept(bool active) { g_backIntercept.store(active); }
bool hostBackInterceptActive() { return g_backIntercept.load(); }

} // namespace elur
