// elur_host_win.h — runtime QuickJS-ng embebido del host Windows
// (ADR-0220). Mismo modelo que elur_host.h Linux: JSRuntime en el
// hilo que lo crea (el hilo UI/DispatcherQueue de WinUI — perfil S,
// ADR-0187), ElurBridge como objeto global, entry points
// __elurCallHandler / __elurCallHandlerWithString.
//
// Métodos del bridge (fase 1): flush(json), flushOps(frame,ops),
// requestFrame(), setTimer(id,ms), clearTimer(id), openUrl(url),
// colorScheme(), debugNow(), callCommand(...), cancelCommand(id),
// reportError(kind,json), engine, platform, bridgeAbi, threadModel.
// No declarados (cap ausente → degrada el backend): flushBinary,
// supportsNativeList, supportsSkia*, uiWorklet*.
#pragma once

// Normalización UIA (ADR-0220): commdlg.h/winuser.h definen
// FindText→FindTextW y GetClassName→GetClassNameW tras windows.h, y
// winbase.h define GetCurrentTime()→GetTickCount() (function-like —
// corrompe Media.Animation.h). Los headers generados deben procesarse
// siempre con las macros OFF — si cada TU las ve en otro estado, la
// ortografía decl/uso diverge (C2039 FindText/FindTextW).
#include <windows.h>
#undef FindText
#undef GetClassName
#undef GetCurrentTime
#include <winrt/Microsoft.UI.Xaml.Automation.Provider.h>
#include <winrt/Microsoft.UI.Xaml.Automation.Peers.h>
#include <winrt/Microsoft.UI.Xaml.Media.Animation.h>

#include <quickjs.h>
#include <string>
#include <functional>
#include <winrt/Microsoft.UI.Xaml.h>

namespace winrt::Microsoft::UI::Xaml::Controls {
struct Canvas;
}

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
  std::string shot;     // --shot out.bmp: captura el visual tree tras
                        // el primer frame y sale (verificación headless)
  uint64_t hwnd = 0;    // HWND de la ventana (PrintWindow para --shot)
};

// Inicializa runtime + ElurBridge + evalúa signals/app. `root`
// (Canvas) debe existir — la ventana ya está activada.
bool hostInit(winrt::Microsoft::UI::Xaml::Controls::Canvas const &root,
              const HostOptions &opts);
void hostShutdown();

// Entry points JS ← host.
void hostCallHandler(const char *name);
void hostCallHandlerStr(const char *name, const char *value);

// Drena la cola de jobs de quickjs tras cada entrada a JS.
void hostDrainJobs();

// Encola fn en el hilo UI (DispatcherQueue) — el único hilo que toca
// runtime y árbol XAML. Lo usan los módulos con I/O en worker (http).
void hostPostUi(std::function<void()> fn);

JSContext *hostCtx();

} // namespace elur
