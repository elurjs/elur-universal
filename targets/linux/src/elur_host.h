// elur_host.h — runtime QuickJS-ng embebido del host Linux.
//
// Port de elurBridge.cpp (Android) sin JNI: mismo modelo — JSRuntime
// en el hilo que lo crea (aquí el hilo GTK main — modelo single-thread
// del host, ADR-0158), ElurBridge como objeto global, entry points
// __elurCallHandler / __elurCallHandlerWithString / __elurFlush.
//
// Métodos del bridge implementados (fase 1):
//   flush(json), flushOps(ops), requestFrame(), setTimer(id,ms),
//   clearTimer(id), openUrl(url), colorScheme(), debugNow(),
//   callCommand(callId,mod,cmd,argsJson), cancelCommand(callId),
//   engine, platform.
// No declarados (cap ausente → el backend degrada): flushBinary,
// supportsNativeList, supportsSkia, uiWorklet* (segundo contexto).
#pragma once

#include <gtk/gtk.h>
#include <quickjs.h>
#include <string>

namespace elur {

struct HostOptions {
  std::string bundleDir = "generated";
  std::string signals = "elurSignals.js";
  std::string app = "elurApp.js";
  int width = 390;
  int height = 844;
  std::string title = "Elur";
  double debugNow = -1; // reloj determinista (--now), ≤0 = real
  bool trace = false;   // ElurTrace rects por id (--trace)
  bool rtl = false;     // dirección ambiente RTL (--rtl)
  std::string deeplink; // url inicial (--deeplink) → __elur_deeplink
  // "views" (default) | "skia" (opt-in ADR-0123; sin ELUR_HAS_SKIA
  // compilado el host cae a views con warn explícito).
  std::string renderer = "views";
  // Backend de superficie del carril Skia (fase 4): "raster" (default)
  // | "gl" (Ganesh sobre GtkGLArea, opt-in; si el contexto GL falla
  // cae a raster con warn).
  std::string skiaBackend = "raster";
  std::string shot; // --shot PATH: captura PNG tras el boot y sale
  int shotMs = 900; // --shot-delay
};

// Inicializa runtime + ElurBridge + evalúa signals/app.
// `rootFixed`/`window` deben existir (la app arranca con la ventana
// ya presentada — tick callbacks y medida necesitan widget real).
// Devuelve false si el eval falló (excepción logueada).
bool hostInit(GtkWidget *window, GtkWidget *rootFixed, const HostOptions &opts);
void hostShutdown();

// Entry points JS ← host (usan los globals __elur_* que el backend
// registra al evaluar el bundle).
void hostCallHandler(const char *name);
void hostCallHandlerStr(const char *name, const char *value);
void hostFlushPending();

// Drena la cola de jobs de quickjs (promises/microtasks) — se llama
// tras cada entrada a JS y desde un idle source por seguridad.
void hostDrainJobs();

JSContext *hostCtx();
void hostSetBackIntercept(bool active);
bool hostBackInterceptActive();

} // namespace elur
