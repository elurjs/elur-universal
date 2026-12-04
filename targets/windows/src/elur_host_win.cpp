// elur_host_win.cpp — ver header. Port de elur_host.cpp (Linux) al
// hilo UI de WinUI: tick callback → CompositionTarget::Rendering;
// g_timeout → DispatcherQueueTimer; uri launcher → ShellExecuteW;
// GtkSettings → UISettings(UIColorType::Background); glib entropy →
// BCryptGenRandom. Anti-reentrancia (invariante 4, ADR-0187 §S): un
// callback host→JS durante applyFrame se encola y drena por
// DispatcherQueue, nunca anida JS_Call sobre la pila del apply.

#include "elur_host_win.h"

#include "elur_js.h"
#include "elur_modules.h"
#include "elur_win_applicator.h"

#include <windows.h>
#include <bcrypt.h>
#include <cstdio>
#include <fstream>
#include <mutex>
#include <queue>
#include <shellapi.h>
#include <unordered_map>
#include <winrt/Microsoft.UI.Dispatching.h>
#include <winrt/Microsoft.UI.Xaml.Media.Imaging.h>
#include <winrt/Microsoft.UI.Xaml.Media.h>
#include <winrt/Windows.Graphics.Imaging.h>
#include <winrt/Windows.Storage.Streams.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.UI.ViewManagement.h>
#include <winrt/Windows.UI.h>

#pragma comment(lib, "bcrypt.lib")

// Registradores de módulos builtin — símbolos globales (no en
// namespace elur), igual que en el host Linux.
void elurRegisterStateModule();
void elurRegisterHttpModule();
void elurRegisterRealtimeModule();
void elurRegisterCryptoModule();
void elurRegisterUiModule();
void dlog(const char *fmt, ...);

namespace mud = winrt::Microsoft::UI::Dispatching;
namespace wf = winrt::Windows::Foundation;
namespace wuv = winrt::Windows::UI::ViewManagement;

namespace elur {
namespace {

JSRuntime *g_rt = nullptr;
JSContext *g_ctx = nullptr;
HostOptions g_opts;
mud::DispatcherQueue g_dq{nullptr};
bool g_frameArmed = false;
winrt::event_token g_frameTok{};
std::unordered_map<int, mud::DispatcherQueueTimer> g_timers;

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

void drainPendingCalls() {
  g_drainScheduled = false;
  std::vector<PendingCall> batch;
  batch.swap(g_pendingCalls);
  for (auto &p : batch) {
    if (p.hasValue)
      callHandlerStr(p.name.c_str(), p.value.c_str());
    else
      callHandler0(p.name.c_str());
  }
}

void scheduleDrain() {
  if (g_drainScheduled)
    return;
  g_drainScheduled = true;
  g_dq.TryEnqueue([] { drainPendingCalls(); });
}

void deferCall0(const char *name) {
  g_pendingCalls.push_back({name, false, {}});
  scheduleDrain();
}

void deferCallStr(const char *name, const char *value) {
  g_pendingCalls.push_back({name, true, value ? value : ""});
  scheduleDrain();
}

void logJsException(JSContext *ctx, const char *label) {
  JSValue exc = JS_GetException(ctx);
  const char *s = JS_ToCString(ctx, exc);
  fprintf(stderr, "[elur] %s: %s\n", label, s ? s : "unknown");
  dlog("[elur] %s: %s\n", label, s ? s : "unknown");
  if (s)
    JS_FreeCString(ctx, s);
  JS_FreeValue(ctx, exc);
}

void drainJobs() {
  JSContext *pctx = nullptr;
  while (JS_IsJobPending(g_rt)) {
    int r = JS_ExecutePendingJob(g_rt, &pctx);
    if (r < 0) {
      logJsException(pctx ? pctx : g_ctx, "job");
      break;
    }
  }
}

void callHandler0(const char *name) {
  if (!g_ctx)
    return;
  if (g_inApply > 0) {
    deferCall0(name);
    return;
  }
  JSValue global = JS_GetGlobalObject(g_ctx);
  JSValue fn = JS_GetPropertyStr(g_ctx, global, "__elurCallHandler");
  if (JS_IsFunction(g_ctx, fn)) {
    JSValue arg = JS_NewString(g_ctx, name);
    JSValue r = JS_Call(g_ctx, fn, global, 1, &arg);
    if (JS_IsException(r))
      logJsException(g_ctx, name);
    JS_FreeValue(g_ctx, r);
    JS_FreeValue(g_ctx, arg);
    drainJobs();
  }
  JS_FreeValue(g_ctx, fn);
  JS_FreeValue(g_ctx, global);
}

void callHandlerStr(const char *name, const char *value) {
  if (!g_ctx)
    return;
  if (g_inApply > 0) {
    deferCallStr(name, value);
    return;
  }
  JSValue global = JS_GetGlobalObject(g_ctx);
  JSValue fn =
      JS_GetPropertyStr(g_ctx, global, "__elurCallHandlerWithString");
  if (JS_IsFunction(g_ctx, fn)) {
    JSValue args[2] = {JS_NewString(g_ctx, name),
                       JS_NewString(g_ctx, value ? value : "")};
    JSValue r = JS_Call(g_ctx, fn, global, 2, args);
    if (JS_IsException(r))
      logJsException(g_ctx, name);
    JS_FreeValue(g_ctx, r);
    JS_FreeValue(g_ctx, args[0]);
    JS_FreeValue(g_ctx, args[1]);
    drainJobs();
  }
  JS_FreeValue(g_ctx, fn);
  JS_FreeValue(g_ctx, global);
}

// ── Bridge JS → host ───────────────────────────────────────────────

JSValue jsFlush(JSContext *ctx, JSValueConst, int argc,
                JSValueConst *argv) {
  if (argc < 1)
    return JS_UNDEFINED;
  const char *json = JS_ToCString(ctx, argv[0]);
  if (!json)
    return JS_UNDEFINED;
  g_inApply++;
  JSValue v = JS_ParseJSON(ctx, json, strlen(json), "<flush>");
  g_winapp.applyFrame(ctx, v);
  JS_FreeValue(ctx, v);
  g_inApply--;
  JS_FreeCString(ctx, json);
  return JS_UNDEFINED;
}

JSValue jsFlushOps(JSContext *ctx, JSValueConst, int argc,
                   JSValueConst *argv) {
  if (argc < 2)
    return JS_UNDEFINED;
  g_inApply++;
  JSValue wrap = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, wrap, "frame", JS_DupValue(ctx, argv[0]));
  JS_SetPropertyStr(ctx, wrap, "ops", JS_DupValue(ctx, argv[1]));
  g_winapp.applyFrame(ctx, wrap);
  JS_FreeValue(ctx, wrap);
  g_inApply--;
  return JS_UNDEFINED;
}

void onRenderingFrame(winrt::Windows::Foundation::IInspectable const &,
                      winrt::Windows::Foundation::IInspectable const &) {
  g_frameArmed = false;
  mux::Media::CompositionTarget::Rendering(g_frameTok);
  callHandler0("__elur_frame");
}

JSValue jsRequestFrame(JSContext *ctx, JSValueConst, int,
                       JSValueConst *) {
  if (!g_frameArmed) {
    g_frameArmed = true;
    g_frameTok =
        mux::Media::CompositionTarget::Rendering(onRenderingFrame);
  }
  return JS_UNDEFINED;
}

JSValue jsSetTimer(JSContext *ctx, JSValueConst, int argc,
                   JSValueConst *argv) {
  int32_t id = 0;
  int64_t ms = 0;
  if (argc < 2 || JS_ToInt32(ctx, &id, argv[0]) ||
      JS_ToInt64(ctx, &ms, argv[1]) < 0)
    return JS_ThrowTypeError(ctx, "setTimer(id, ms) requiere números");
  auto t = g_dq.CreateTimer();
  t.Interval(winrt::Windows::Foundation::TimeSpan{
      std::max<int64_t>(1, ms) * 10000}); // 100ns units
  t.IsRepeating(false);
  int tid = id;
  t.Tick([tid](auto const &, auto const &) {
    auto it = g_timers.find(tid);
    if (it != g_timers.end())
      g_timers.erase(it);
    callHandlerStr("__elur_timer", std::to_string(tid).c_str());
  });
  auto old = g_timers.find(id);
  if (old != g_timers.end())
    old->second.Stop();
  g_timers.insert_or_assign(id, t);
  t.Start();
  return JS_UNDEFINED;
}

JSValue jsClearTimer(JSContext *ctx, JSValueConst, int argc,
                     JSValueConst *argv) {
  int32_t id = 0;
  if (argc < 1 || JS_ToInt32(ctx, &id, argv[0]))
    return JS_ThrowTypeError(ctx, "clearTimer(id) requiere un entero");
  auto it = g_timers.find(id);
  if (it != g_timers.end()) {
    it->second.Stop();
    g_timers.erase(it);
  }
  return JS_UNDEFINED;
}

JSValue jsOpenUrl(JSContext *ctx, JSValueConst, int argc,
                  JSValueConst *argv) {
  if (argc < 1)
    return JS_UNDEFINED;
  const char *url = JS_ToCString(ctx, argv[0]);
  if (url) {
    int wlen = MultiByteToWideChar(CP_UTF8, 0, url, -1, nullptr, 0);
    std::wstring w((size_t)wlen, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, url, -1, w.data(), wlen);
    ShellExecuteW(nullptr, L"open", w.c_str(), nullptr, nullptr,
                  SW_SHOWNORMAL);
    JS_FreeCString(ctx, url);
  }
  return JS_UNDEFINED;
}

JSValue jsColorScheme(JSContext *ctx, JSValueConst, int,
                      JSValueConst *) {
  // UISettings: UIColorType::Background del tema de apps — negro en
  // dark, blanco en light (documentado, no infiere del theme actual).
  try {
    wuv::UISettings s;
    auto c = s.GetColorValue(wuv::UIColorType::Background);
    return JS_NewString(ctx,
                        (c.R + c.G + c.B) < 384 ? "dark" : "light");
  } catch (...) {
    return JS_NewString(ctx, "light");
  }
}

JSValue jsDebugNow(JSContext *ctx, JSValueConst, int, JSValueConst *) {
  return JS_NewFloat64(ctx, g_opts.debugNow);
}

JSValue jsCallCommand(JSContext *ctx, JSValueConst, int argc,
                      JSValueConst *argv) {
  int32_t callId = 0;
  if (argc < 4 || JS_ToInt32(ctx, &callId, argv[0]))
    return JS_ThrowTypeError(ctx, "callCommand(callId,mod,cmd,args)");
  std::string mod = jsStr(ctx, argv[1]);
  std::string cmd = jsStr(ctx, argv[2]);
  std::string args = jsStr(ctx, argv[3]);
  modules::registry().dispatch(callId, mod, cmd, args);
  return JS_UNDEFINED;
}

JSValue jsCancelCommand(JSContext *ctx, JSValueConst, int argc,
                        JSValueConst *argv) {
  int32_t callId = 0;
  if (argc >= 1 && JS_ToInt32(ctx, &callId, argv[0]) == 0)
    modules::registry().cancel(callId);
  return JS_UNDEFINED;
}

JSValue jsReportError(JSContext *ctx, JSValueConst, int argc,
                      JSValueConst *argv) {
  std::string kind = argc > 0 ? jsStr(ctx, argv[0]) : "?";
  std::string json = argc > 1 ? jsStr(ctx, argv[1]) : "{}";
  fprintf(stderr, "[elur-error] %s %s\n", kind.c_str(), json.c_str());
  return JS_UNDEFINED;
}

JSValue jsConsole(JSContext *ctx, JSValueConst thisv, int argc,
                  JSValueConst *argv) {
  const char *magic = JS_ToCString(ctx, thisv); // unused
  (void)magic;
  std::string line;
  for (int i = 0; i < argc; i++) {
    const char *s = JS_ToCString(ctx, argv[i]);
    if (!line.empty())
      line += ' ';
    line += s ? s : "";
    if (s)
      JS_FreeCString(ctx, s);
  }
  fprintf(stderr, "[js] %s\n", line.c_str());
  return JS_UNDEFINED;
}

JSValue jsRandomBytes(JSContext *ctx, JSValueConst, int argc,
                      JSValueConst *argv) {
  int32_t len = 0;
  if (argc < 1 || JS_ToInt32(ctx, &len, argv[0]) < 0)
    return JS_ThrowTypeError(ctx, "__elurRandom(len) requiere entero");
  if (len < 0 || len > 65536)
    return JS_ThrowRangeError(ctx, "__elurRandom: len fuera de 0..65536");
  std::vector<uint8_t> buf((size_t)len);
  if (len > 0 && BCryptGenRandom(nullptr, buf.data(), (ULONG)len,
                                 BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0)
    return JS_ThrowInternalError(ctx, "__elurRandom: sin entropía");
  return JS_NewArrayBufferCopy(ctx, buf.data(), buf.size());
}

void installGlobals() {
  JSValue global = JS_GetGlobalObject(g_ctx);

  JSValue console = JS_NewObject(g_ctx);
  for (const char *m : {"log", "info", "warn", "error", "debug"})
    JS_SetPropertyStr(g_ctx, console, m,
                      JS_NewCFunction(g_ctx, jsConsole, m, 1));
  JS_SetPropertyStr(g_ctx, global, "console", console);
  JS_SetPropertyStr(g_ctx, global, "__elurRandom",
                    JS_NewCFunction(g_ctx, jsRandomBytes, "__elurRandom", 1));

  JSValue bridge = JS_NewObject(g_ctx);
  JS_SetPropertyStr(g_ctx, bridge, "flush",
                    JS_NewCFunction(g_ctx, jsFlush, "flush", 1));
  JS_SetPropertyStr(g_ctx, bridge, "flushOps",
                    JS_NewCFunction(g_ctx, jsFlushOps, "flushOps", 2));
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
  JS_SetPropertyStr(g_ctx, bridge, "reportError",
                    JS_NewCFunction(g_ctx, jsReportError, "reportError", 2));
  // Declarados por contrato (ADR-0044/0158/0172/0187) — el runtime
  // nunca los infiere.
  JS_SetPropertyStr(g_ctx, bridge, "engine", JS_NewString(g_ctx, "quickjs-ng"));
  JS_SetPropertyStr(g_ctx, bridge, "platform", JS_NewString(g_ctx, "windows"));
  JS_SetPropertyStr(g_ctx, bridge, "threadModel", JS_NewString(g_ctx, "S"));
  JS_SetPropertyStr(g_ctx, bridge, "bridgeAbi", JS_NewInt32(g_ctx, 1));
  JS_SetPropertyStr(g_ctx, global, "ElurBridge", bridge);

  JS_FreeValue(g_ctx, global);
}

bool evalFile(const std::string &path, const char *label) {
  std::ifstream f(path, std::ios::binary);
  if (!f) {
    fprintf(stderr, "[elur] no se pudo leer %s\n", path.c_str());
    dlog("[elur] no se pudo leer %s\n", path.c_str());
    return false;
  }
  std::string buf((std::istreambuf_iterator<char>(f)),
                  std::istreambuf_iterator<char>());
  bool ok = true;
  if (path.size() >= 5 && path.substr(path.size() - 5) == ".qjsc") {
    JSValue fn = JS_ReadObject(g_ctx, (const uint8_t *)buf.data(),
                               buf.size(), JS_READ_OBJ_BYTECODE);
    if (JS_IsException(fn)) {
      logJsException(g_ctx, label);
      return false;
    }
    JSValue r = JS_EvalFunction(g_ctx, fn);
    if (JS_IsException(r)) {
      logJsException(g_ctx, label);
      ok = false;
    }
    JS_FreeValue(g_ctx, r);
  } else {
    JSValue r = JS_Eval(g_ctx, buf.data(), buf.size(), path.c_str(),
                        JS_EVAL_TYPE_GLOBAL);
    if (JS_IsException(r)) {
      logJsException(g_ctx, label);
      ok = false;
    }
    JS_FreeValue(g_ctx, r);
  }
  drainJobs();
  return ok;
}

} // namespace

void hostPostUi(std::function<void()> fn) {
  g_dq.TryEnqueue([f = std::move(fn)] { f(); });
}

JSContext *hostCtx() { return g_ctx; }
void hostCallHandler(const char *name) { callHandler0(name); }
void hostCallHandlerStr(const char *name, const char *value) {
  callHandlerStr(name, value);
}
void hostDrainJobs() { drainJobs(); }

void scheduleShot(HWND hwnd, const std::string &path);

bool hostInit(const muxc::Canvas &root, const HostOptions &opts) {
  g_opts = opts;
  dlog("[elur] dq...\n");
  g_dq = mud::DispatcherQueue::GetForCurrentThread();
  dlog("[elur] dq ok\n");

  g_rt = JS_NewRuntime();
  if (!g_rt)
    return false;
  g_ctx = JS_NewContext(g_rt);
  if (!g_ctx) {
    JS_FreeRuntime(g_rt);
    g_rt = nullptr;
    return false;
  }
  dlog("[elur] qjs ok\n");

  installGlobals();
  dlog("[elur] globals ok\n");
  modules::initRegistry([](const char *name, const char *payload) {
    callHandlerStr(name, payload);
  });
  std::string appId = opts.app;
  auto slash = appId.find_last_of("/\\");
  if (slash != std::string::npos)
    appId = appId.substr(slash + 1);
  auto dot = appId.find_last_of('.');
  if (dot != std::string::npos)
    appId = appId.substr(0, dot);
  modules::registry().setAppId(appId);
  elurRegisterStateModule();
  elurRegisterHttpModule();
  elurRegisterRealtimeModule();
  elurRegisterCryptoModule();
  elurRegisterUiModule();
  modules::registerGeneratedModules();
  dlog("[elur] modules ok\n");

  HostCallbacks cb;
  cb.callHandler = [](const char *n) { callHandler0(n); };
  cb.callHandlerStr = [](const char *n, const char *v) {
    callHandlerStr(n, v);
  };
  g_winapp.init(root, opts, cb);
  dlog("[elur] applicator init ok\n");
  g_winapp.setViewport(opts.width, opts.height);
  if (opts.rtl)
    g_winapp.setRtl(true);
  g_winapp.trace = opts.trace;

  std::string dir = opts.bundleDir;
  if (!dir.empty() && dir.back() != '/' && dir.back() != '\\')
    dir += '/';
  // Preferir bytecode qjsc vendored si el bundle lo trae (match
  // BC exacto — igual que el host Linux).
  std::string sigQjsc = dir + "elurSignals.qjsc";
  std::string appQjsc = dir + opts.app;
  auto dotPos = appQjsc.find_last_of('.');
  if (dotPos != std::string::npos)
    appQjsc = appQjsc.substr(0, dotPos) + ".qjsc";
  auto exists = [](const std::string &p) {
    std::ifstream t(p, std::ios::binary);
    return t.good();
  };
  const std::string sig =
      exists(sigQjsc) ? sigQjsc : dir + "elurSignals.js";
  const std::string app =
      exists(appQjsc) ? appQjsc : dir + opts.app;

  bool ok = evalFile(sig, "signals");
  dlog("[elur] eval signals %d\n", (int)ok);
  if (ok)
    ok = evalFile(app, "app");
  dlog("[elur] eval app %d\n", (int)ok);

  JSValue global = JS_GetGlobalObject(g_ctx);
  JSValue fn = JS_GetPropertyStr(g_ctx, global, "__elurFlush");
  if (JS_IsFunction(g_ctx, fn)) {
    JSValue r = JS_Call(g_ctx, fn, global, 0, nullptr);
    if (JS_IsException(r))
      logJsException(g_ctx, "__elurFlush");
    JS_FreeValue(g_ctx, r);
    drainJobs();
  }
  JS_FreeValue(g_ctx, fn);
  JS_FreeValue(g_ctx, global);

  char vp[64];
  snprintf(vp, sizeof(vp), "{\"width\":%d,\"height\":%d}", opts.width,
           opts.height);
  callHandlerStr("__elur_viewport", vp);
  dlog("[elur] viewport sent\n");
  JSValue scheme = jsColorScheme(g_ctx, JS_UNDEFINED, 0, nullptr);
  const char *sc = JS_ToCString(g_ctx, scheme);
  callHandlerStr("__elur_scheme", sc ? sc : "light");
  if (sc)
    JS_FreeCString(g_ctx, sc);
  JS_FreeValue(g_ctx, scheme);
  if (!opts.deeplink.empty())
    callHandlerStr("__elur_deeplink", opts.deeplink.c_str());
  drainJobs();
  if (!opts.shot.empty())
    scheduleShot((HWND)opts.hwnd, opts.shot);
  return ok;
}

// --shot: renderiza el visual tree a PNG y cierra. Verificación
// headless equivalente al screencap del host Android.
// Los Completed de IAsyncXxx corren en threadpool: todo acceso a
// objetos Xaml (rtb, PixelWidth) rebota por g_dq al hilo UI.
void quitApp(int code) {
  g_dq.TryEnqueue([code] { PostQuitMessage(code); });
}

static mud::DispatcherQueueTimer g_shotTimer{nullptr};

void scheduleShot(HWND hwnd, const std::string &path) {
  // Captura síncrona vía PrintWindow (PW_RENDERFULLCONTENT cubre el
  // contenido DComposition de WinUI 3). RenderTargetBitmap no aplica:
  // en unpackaged devuelve un IBuffer vacío (Length=Capacity=0).
  auto timer = mud::DispatcherQueue::GetForCurrentThread().CreateTimer();
  g_shotTimer = timer;
  timer.Interval(std::chrono::milliseconds(800));
  timer.IsRepeating(false);
  std::wstring wpath(path.begin(), path.end());
  timer.Tick([hwnd, wpath](auto const &, auto const &) {
    RECT rc{};
    if (!hwnd || !GetClientRect(hwnd, &rc)) {
      dlog("[elur] shot: hwnd inválido\n");
      quitApp(1);
      return;
    }
    int w = rc.right - rc.left, h = rc.bottom - rc.top;
    dlog("[elur] shot client %dx%d\n", w, h);
    HDC hdcWin = GetDC(hwnd);
    HDC hdcMem = CreateCompatibleDC(hdcWin);
    HBITMAP hbmp = CreateCompatibleBitmap(hdcWin, w, h);
    HGDIOBJ old = SelectObject(hdcMem, hbmp);
    BOOL ok = PrintWindow(hwnd, hdcMem, PW_RENDERFULLCONTENT);
    SelectObject(hdcMem, old);
    if (!ok) {
      dlog("[elur] shot: PrintWindow falló err=%lu\n", GetLastError());
      DeleteObject(hbmp);
      DeleteDC(hdcMem);
      ReleaseDC(hwnd, hdcWin);
      quitApp(1);
      return;
    }
    BITMAPINFO bmi{};
    bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth = w;
    bmi.bmiHeader.biHeight = -h; // top-down
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;
    std::vector<uint8_t> px((size_t)w * h * 4);
    int rows = GetDIBits(hdcMem, hbmp, 0, (UINT)h, px.data(), &bmi,
                         DIB_RGB_COLORS);
    DeleteObject(hbmp);
    DeleteDC(hdcMem);
    ReleaseDC(hwnd, hdcWin);
    if (rows != h) {
      dlog("[elur] shot: GetDIBits rows=%d\n", rows);
      quitApp(1);
      return;
    }
    BITMAPFILEHEADER fh{};
    fh.bfType = 0x4D42;
    fh.bfOffBits = sizeof(fh) + sizeof(BITMAPINFOHEADER);
    fh.bfSize = fh.bfOffBits + (DWORD)px.size();
    BITMAPINFOHEADER ih = bmi.bmiHeader;
    ih.biSizeImage = (DWORD)px.size();
    if (FILE *f = _wfopen(wpath.c_str(), L"wb")) {
      fwrite(&fh, sizeof fh, 1, f);
      fwrite(&ih, sizeof ih, 1, f);
      fwrite(px.data(), 1, px.size(), f);
      fclose(f);
      dlog("[elur] shot saved (%zu bytes)\n", px.size());
      quitApp(0);
    } else {
      dlog("[elur] shot: no pudo abrir %ls\n", wpath.c_str());
      quitApp(1);
    }
  });
  timer.Start();
}

void hostShutdown() {
  g_timers.clear();
  if (g_frameArmed)
    mux::Media::CompositionTarget::Rendering(g_frameTok);
  g_winapp.shutdown();
  if (g_ctx) {
    JS_FreeContext(g_ctx);
    g_ctx = nullptr;
  }
  if (g_rt) {
    JS_FreeRuntime(g_rt);
    g_rt = nullptr;
  }
}

} // namespace elur
