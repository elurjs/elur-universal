// elurBridge.cpp — bridge JNI QuickJS-ng para Elur Universal (targets/android)
// Contrato JS ↔ nativo:
//   nativo → JS:  __elurCallHandler(name)           — evento discreto
//                 __elurCallHandlerWithString(n, v) — evento con payload
//                 __elurFlush()                     — pide flush pendiente
//   JS → nativo:  ElurBridge.flush(json)            — Display List JSON/frame
//                 ElurBridge.flushBinary(bytes)     — Display List binario ABI
//                 v1

#include "quickjs.h"
#include <android/log.h>
#include <cstring>
#include <ctime>
#include <jni.h>
#include <vector>

#include "dlEncoder.h"
#include "elurLayout.h"
#include "rand/elur_random.h"

// CESM (ADR-0055): core + adapter QuickJS desde framework/native/cesm.
// El gate es opt-in: el host habilita vía nativeCesmSetEnabled.
#include "cesm/adapters/quickjs/QuickJsAdapter.h"
#include "cesm/core/Core.h"
#include "cesm/core/Ring.h"
#include "cesm/core/Slots.h"
#include <atomic>
#include <memory>
#include <string>
#include <unordered_map>

// P1-ENC: encoder nativo del Display List (byte-exacto al encoder JS)
void elurEncodeFrameQjs(JSContext *ctx, int32_t frame, JSValueConst ops,
                        elur::DLBuf &out);
// P1-TREE: observa ops → árbol Yoga C++ y emite ops layout (ABI 17)
void elurYogaObserveAndLayoutQjs(JSContext *ctx, JSValueConst ops,
                                 elur::DLBuf &buf);

static double now_ms() {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec * 1000.0 + ts.tv_nsec / 1000000.0;
}

#define TAG "elur-bridge"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)
#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, TAG, __VA_ARGS__)

static JavaVM *g_jvm = nullptr;
static jobject g_renderer = nullptr;
static JSRuntime *g_rt = nullptr;
static JSContext *g_ctx = nullptr;
static bool g_pending_flush = false;
static int g_flush_count = 0;
static bool g_gc_enabled = false;
static int g_gc_runs = 0;

// CESM: core compartido del proceso. Env debe vivir tanto como el
// runtime (queda como runtime opaque — ver QuickJsAdapter.h).
static elur::cesm::Core g_cesm;
static elur::cesm::quickjs_adapter::Env g_cesm_env;
static std::atomic<bool> g_cesm_enabled{false};
// ADR-0087 §cesm — regiones workletSafe adjuntas para lectura desde el
// contexto UI (segundo QuickJS, misma .so): el shared_ptr vive aquí —
// el UI solo conserva el Region* raw y lo resuelve por nombre. El
// attach dura lo que la sesión UI (detach por nombre o al destroy).
static std::unordered_map<std::string, std::shared_ptr<elur::cesm::Region>>
    g_cesm_ui_attached;

static bool cesmGate(void *, std::string_view) { return g_cesm_enabled.load(); }

// JNI helper: get JNIEnv (attach if needed)
static JNIEnv *get_env(bool &attached) {
  JNIEnv *env;
  attached = false;
  if (g_jvm->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6) !=
      JNI_OK) {
    g_jvm->AttachCurrentThread(&env, nullptr);
    attached = true;
  }
  return env;
}

static void log_js_exception(JSContext *ctx, JSValueConst val,
                             const char *what) {
  JSValue exc = JS_GetException(ctx);
  const char *err = JS_ToCString(ctx, exc);
  LOGE("%s: %s", what, err ? err : "unknown");
  JS_FreeCString(ctx, err);
  // Diagnóstico: un `throw <no-Error>` (p.ej. null bajo OOM — QuickJS no
  // puede alocar el objeto Error) imprime el valor sin stack; un Error
  // real además vuelca su traza para localizar el sitio del fallo.
  if (JS_IsObject(exc)) {
    JSValue stack = JS_GetPropertyStr(ctx, exc, "stack");
    const char *s = JS_ToCString(ctx, stack);
    if (s)
      LOGE("%s stack: %s", what, s);
    JS_FreeCString(ctx, s);
    JS_FreeValue(ctx, stack);
  }
  JS_FreeValue(ctx, exc);
  JS_FreeValue(ctx, val);
}

// Escapa lo mínimo para meter un string arbitrario en un JSON
// {"m":"…"} — el detalle se trunca en el receptor (ElurMetrics 512).
static std::string json_escape_min(const char *s) {
  std::string out;
  if (!s)
    return out;
  for (const char *p = s; *p && out.size() < 500; ++p) {
    char c = *p;
    if (c == '"' || c == '\\')
      out += '\\', out += c;
    else if (c == '\n' || c == '\r' || c == '\t')
      out += ' ';
    else
      out += c;
  }
  return out;
}

// reportError al host — best-effort: nunca lanza ni aborta el tracker.
static void report_error_to_host(const char *kind, const std::string &detail) {
  if (!g_renderer || !g_jvm)
    return;
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "reportError",
                                   "(Ljava/lang/String;Ljava/lang/String;)V");
  if (mid) {
    jstring jk = env->NewStringUTF(kind);
    jstring jj = env->NewStringUTF(detail.c_str());
    env->CallVoidMethod(g_renderer, mid, jk, jj);
    env->DeleteLocalRef(jk);
    env->DeleteLocalRef(jj);
    if (env->ExceptionCheck())
      env->ExceptionClear();
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
}

// U13: promise rechazada sin handler (void main(), fire-and-forget). Sin
// tracker QuickJS la descarta muda — la sesión queda viva pero parada y
// el fallo es invisible. is_handled=1 es el re-disparo cuando un handler
// se adjunta tarde (then/await posterior) — no es un fallo.
static void promise_rejection_tracker(JSContext *ctx, JSValueConst promise,
                                      JSValueConst reason, bool is_handled,
                                      void *opaque) {
  if (is_handled)
    return;
  const char *err = JS_ToCString(ctx, reason);
  LOGE("unhandled rejection: %s", err ? err : "unknown");
  // ADR-0191: el mismo rechazo entra al canal estructurado del host.
  report_error_to_host("unhandled-rejection",
                       "{\"m\":\"" + json_escape_min(err) + "\"}");
  JS_FreeCString(ctx, err);
  if (JS_IsObject(reason)) {
    JSValue stack = JS_GetPropertyStr(ctx, reason, "stack");
    const char *s = JS_ToCString(ctx, stack);
    if (s)
      LOGE("unhandled rejection stack: %s", s);
    JS_FreeCString(ctx, s);
    JS_FreeValue(ctx, stack);
  }
}

// U11: retorno <0 = job lanzó excepción (p.ej. rechazo sin handler) —
// se reporta, no se traga.
static void drain_jobs() {
  JSContext *pctx;
  for (;;) {
    int ret = JS_ExecutePendingJob(g_rt, &pctx);
    if (ret < 0) {
      JSValue exc = JS_GetException(pctx);
      log_js_exception(pctx, exc, "pending job");
      JS_FreeValue(pctx, exc);
      break;
    }
    if (ret == 0)
      break;
  }
}

// console.{log,warn,error} → logcat. El runtime embebido expone solo lo
// que el host registra — console incompleta rompe librerías que llaman
// warn/error (p.ej. noRunner de animations/runner lanzaba TypeError en
// el eval del bundle y la app quedaba en blanco).
static JSValue js_console_log(JSContext *ctx, JSValueConst this_val, int argc,
                              JSValueConst *argv) {
  for (int i = 0; i < argc; i++) {
    const char *str = JS_ToCString(ctx, argv[i]);
    if (str) {
      LOGI("[js] %s", str);
      JS_FreeCString(ctx, str);
    }
  }
  return JS_UNDEFINED;
}

static JSValue js_console_warn(JSContext *ctx, JSValueConst this_val, int argc,
                               JSValueConst *argv) {
  for (int i = 0; i < argc; i++) {
    const char *str = JS_ToCString(ctx, argv[i]);
    if (str) {
      LOGW("[js] %s", str);
      JS_FreeCString(ctx, str);
    }
  }
  return JS_UNDEFINED;
}

static JSValue js_console_error(JSContext *ctx, JSValueConst this_val, int argc,
                                JSValueConst *argv) {
  for (int i = 0; i < argc; i++) {
    const char *str = JS_ToCString(ctx, argv[i]);
    if (str) {
      LOGE("[js] %s", str);
      JS_FreeCString(ctx, str);
    }
  }
  return JS_UNDEFINED;
}

// ADR-0198 — global `__elurRandom(len) → ArrayBuffer` (CSPRNG del SO).
static JSValue js_elur_random(JSContext *ctx, JSValueConst this_val, int argc,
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

// ElurBridge.flush(json) — JS → C++ → Kotlin applyDisplayList(String)
static JSValue js_elur_flush(JSContext *ctx, JSValueConst this_val, int argc,
                             JSValueConst *argv) {
  if (argc < 1 || !JS_IsString(argv[0])) {
    return JS_ThrowTypeError(ctx, "flush(jsonString) expected string");
  }
  const char *json = JS_ToCString(ctx, argv[0]);
  if (!json)
    return JS_EXCEPTION;

  bool attached;
  JNIEnv *env = get_env(attached);

  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid =
      env->GetMethodID(cls, "applyDisplayList", "(Ljava/lang/String;)V");
  if (mid) {
    jstring jstr = env->NewStringUTF(json);
    env->CallVoidMethod(g_renderer, mid, jstr);
    env->DeleteLocalRef(jstr);
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();

  JS_FreeCString(ctx, json);
  return JS_UNDEFINED;
}

// ElurBridge.flushBinary(ArrayBuffer) — JS → C++ → Kotlin
// applyDisplayListBinary(byte[])
static JSValue js_elur_flush_binary(JSContext *ctx, JSValueConst this_val,
                                    int argc, JSValueConst *argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "flushBinary(arrayBuffer) expected 1 arg");
  }
  size_t size;
  uint8_t *data = JS_GetArrayBuffer(ctx, &size, argv[0]);
  if (!data) {
    return JS_ThrowTypeError(ctx, "flushBinary expected ArrayBuffer");
  }

  bool attached;
  JNIEnv *env = get_env(attached);

  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "applyDisplayListBinary", "([B)V");
  if (mid) {
    jbyteArray jarr = env->NewByteArray(size);
    env->SetByteArrayRegion(jarr, 0, size, reinterpret_cast<jbyte *>(data));
    env->CallVoidMethod(g_renderer, mid, jarr);
    env->DeleteLocalRef(jarr);
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();

  return JS_UNDEFINED;
}

static void send_binary_to_kotlin(const uint8_t *data, size_t size) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "applyDisplayListBinary", "([B)V");
  if (mid) {
    jbyteArray jarr = env->NewByteArray(size);
    env->SetByteArrayRegion(jarr, 0, size,
                            reinterpret_cast<const jbyte *>(data));
    env->CallVoidMethod(g_renderer, mid, jarr);
    env->DeleteLocalRef(jarr);
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
}

// ElurBridge.flushOps(frame, ops) — P1-ENC: encode nativo + apply en un
// solo cruce (sin ArrayBuffer JS intermedio). Byte-exacto a format.ts.
static JSValue js_elur_flush_ops(JSContext *ctx, JSValueConst this_val,
                                 int argc, JSValueConst *argv) {
  if (argc < 2 || !JS_IsArray(argv[1])) {
    return JS_ThrowTypeError(ctx, "flushOps(frame, ops) expected (int, array)");
  }
  int32_t frame;
  JS_ToInt32(ctx, &frame, argv[0]);
  elur::DLBuf w;
  elurEncodeFrameQjs(ctx, frame, argv[1], w);
  elurYogaObserveAndLayoutQjs(ctx, argv[1], w);
  send_binary_to_kotlin(w.bytes.data(), w.bytes.size());
  // Las lecturas JS del walker (JS_ToCString/JS_GetProperty*) pueden
  // armar una excepción sin propagarla (p.ej. OOM al convertir): si se
  // deja armada, el próximo JS_Call falla con un error ajeno. Se drena
  // y se reporta — el frame ya se envió, el error es diagnóstico.
  {
    JSValue exc = JS_GetException(ctx);
    if (!JS_IsNull(exc) && !JS_IsUndefined(exc) && !JS_IsUninitialized(exc)) {
      const char *s = JS_ToCString(ctx, exc);
      LOGE("flushOps encode: excepción armada drenada: %s", s ? s : "unknown");
      JS_FreeCString(ctx, s);
    }
    JS_FreeValue(ctx, exc);
  }
  return JS_UNDEFINED;
}

// ElurBridge.encodeOps(frame, ops) → ArrayBuffer — hook de verificación
// (paridad byte-exacta contra el encoder JS, tests/device/enc-parity).
static JSValue js_elur_encode_ops(JSContext *ctx, JSValueConst this_val,
                                  int argc, JSValueConst *argv) {
  if (argc < 2 || !JS_IsArray(argv[1])) {
    return JS_ThrowTypeError(ctx,
                             "encodeOps(frame, ops) expected (int, array)");
  }
  int32_t frame;
  JS_ToInt32(ctx, &frame, argv[0]);
  elur::DLBuf w;
  elurEncodeFrameQjs(ctx, frame, argv[1], w);
  return JS_NewArrayBufferCopy(ctx, w.bytes.data(), w.bytes.size());
}

// ElurBridge.requestFrame() — ADR-0025: el worklet runner pide el
// próximo vsync; Kotlin postea un Choreographer one-shot que vuelve a
// JS vía __elurCallHandler("__elur_frame").
static JSValue js_elur_request_frame(JSContext *ctx, JSValueConst this_val,
                                     int argc, JSValueConst *argv) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "requestFrame", "()V");
  if (mid)
    env->CallVoidMethod(g_renderer, mid);
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return JS_UNDEFINED;
}

// ElurBridge.setTimer(id, ms) / clearTimer(id) / openUrl(url) —
// ADR-0134/0133: timers del host (Kotlin postea en el looper del
// JsThread y vuelve vía __elurCallHandlerWithString("__elur_timer", id))
// y apertura de URLs externas por el sistema.
static void call_renderer(const char *name, const char *sig, jint a, jint b,
                          bool two) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, name, sig);
  if (mid) {
    if (two)
      env->CallVoidMethod(g_renderer, mid, a, b);
    else
      env->CallVoidMethod(g_renderer, mid, a);
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
}

static JSValue js_elur_set_timer(JSContext *ctx, JSValueConst this_val,
                                 int argc, JSValueConst *argv) {
  int32_t id = 0, ms = 0;
  if (argc < 2 || JS_ToInt32(ctx, &id, argv[0]) ||
      JS_ToInt32(ctx, &ms, argv[1]))
    return JS_UNDEFINED;
  call_renderer("setTimer", "(II)V", id, ms, true);
  return JS_UNDEFINED;
}

static JSValue js_elur_clear_timer(JSContext *ctx, JSValueConst this_val,
                                   int argc, JSValueConst *argv) {
  int32_t id = 0;
  if (argc < 1 || JS_ToInt32(ctx, &id, argv[0]))
    return JS_UNDEFINED;
  call_renderer("clearTimer", "(I)V", id, 0, false);
  return JS_UNDEFINED;
}

// ElurBridge.colorScheme() → "light"|"dark" (ADR-0132) — lectura
// síncrona de Configuration.uiMode en el renderer.
static JSValue js_elur_color_scheme(JSContext *ctx, JSValueConst this_val,
                                    int argc, JSValueConst *argv) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "colorScheme", "()Ljava/lang/String;");
  JSValue out = JS_UNDEFINED;
  if (mid) {
    jstring s = (jstring)env->CallObjectMethod(g_renderer, mid);
    if (s) {
      const char *c = env->GetStringUTFChars(s, nullptr);
      out = JS_NewString(ctx, c ? c : "light");
      env->ReleaseStringUTFChars(s, c);
      env->DeleteLocalRef(s);
    }
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return out;
}

// ElurBridge.debugNow() → ms fijados por "-e now" (docs §3.16) o ≤0 —
// reloj determinista del runner de paridad; clock() lo consulta.
static JSValue js_elur_debug_now(JSContext *ctx, JSValueConst this_val,
                                 int argc, JSValueConst *argv) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "debugNow", "()D");
  JSValue out = JS_NewFloat64(ctx, -1);
  if (mid)
    out = JS_NewFloat64(ctx, env->CallDoubleMethod(g_renderer, mid));
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return out;
}

static JSValue js_elur_open_url(JSContext *ctx, JSValueConst this_val, int argc,
                                JSValueConst *argv) {
  if (argc < 1)
    return JS_UNDEFINED;
  const char *url = JS_ToCString(ctx, argv[0]);
  if (!url)
    return JS_UNDEFINED;
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "openUrl", "(Ljava/lang/String;)V");
  if (mid) {
    jstring jurl = env->NewStringUTF(url);
    env->CallVoidMethod(g_renderer, mid, jurl);
    env->DeleteLocalRef(jurl);
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  JS_FreeCString(ctx, url);
  return JS_UNDEFINED;
}

// ElurBridge.supportsNativeList() — ADR-0054: el host declara la cap
// "native-list" (ElurListView/RecyclerView posee ventana+recycle+bind).
// Lo decide Kotlin — sin el método en el renderer la cap es false.
static JSValue js_supports_native_list(JSContext *ctx, JSValueConst this_val,
                                       int argc, JSValueConst *argv) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "supportsNativeList", "()Z");
  jboolean ok = mid ? env->CallBooleanMethod(g_renderer, mid) : JNI_FALSE;
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return JS_NewBool(ctx, ok == JNI_TRUE);
}

// ElurBridge.supportsSkia() — ADR-0123: cap "skia" (libelur-skia.so
// cargada; canvas renderPolicy:"custom" pinta por raster Skia).
static JSValue js_supports_skia(JSContext *ctx, JSValueConst this_val, int argc,
                                JSValueConst *argv) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "supportsSkia", "()Z");
  jboolean ok = mid ? env->CallBooleanMethod(g_renderer, mid) : JNI_FALSE;
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return JS_NewBool(ctx, ok == JNI_TRUE);
}

// ElurBridge.supportsSkiaTree() — ADR-0194: cap "skia-tree"
// (libelur-skiatree.so cargada; surface "custom" pinta el árbol por
// Skia). Kotlin decide — sin el método la cap es false.
static JSValue js_supports_skia_tree(JSContext *ctx, JSValueConst this_val,
                                     int argc, JSValueConst *argv) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "supportsSkiaTree", "()Z");
  jboolean ok = mid ? env->CallBooleanMethod(g_renderer, mid) : JNI_FALSE;
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return JS_NewBool(ctx, ok == JNI_TRUE);
}

// ElurBridge.skiaBackend() — ADR-0194: descriptor del backend del
// carril Skia-árbol ("raster"|"gl"|"vulkan"; "" = sin lib). No es un
// gate — informa al RuntimeDescriptor.
static JSValue js_skia_backend(JSContext *ctx, JSValueConst this_val, int argc,
                               JSValueConst *argv) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "skiaBackend", "()Ljava/lang/String;");
  jstring s = mid ? (jstring)env->CallObjectMethod(g_renderer, mid) : nullptr;
  JSValue out = JS_UNDEFINED;
  if (s) {
    const char *utf = env->GetStringUTFChars(s, nullptr);
    out = JS_NewString(ctx, utf ? utf : "");
    if (utf)
      env->ReleaseStringUTFChars(s, utf);
    env->DeleteLocalRef(s);
  } else {
    out = JS_NewString(ctx, "");
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return out;
}

// ElurBridge.uiWorkletStart(specJson) — ADR-0087/R6.2: registra un spec
// serializable en el segundo contexto QuickJS del hilo UI (ElurUiWorklet).
// Resultados por __elur_uiwk: {id, status:"done|cancelled", finals}.
static JSValue js_elur_ui_worklet_start(JSContext *ctx, JSValueConst this_val,
                                        int argc, JSValueConst *argv) {
  if (argc < 1)
    return JS_UNDEFINED;
  const char *spec = JS_ToCString(ctx, argv[0]);
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid =
      env->GetMethodID(cls, "uiWorkletStart", "(Ljava/lang/String;)V");
  if (mid && spec) {
    jstring js = env->NewStringUTF(spec);
    env->CallVoidMethod(g_renderer, mid, js);
    env->DeleteLocalRef(js);
  }
  env->DeleteLocalRef(cls);
  if (spec)
    JS_FreeCString(ctx, spec);
  if (attached)
    g_jvm->DetachCurrentThread();
  return JS_UNDEFINED;
}

// ElurBridge.uiWorkletCancel(id) — cancela el driver UI del worklet.
static JSValue js_elur_ui_worklet_cancel(JSContext *ctx, JSValueConst this_val,
                                         int argc, JSValueConst *argv) {
  if (argc < 1)
    return JS_UNDEFINED;
  const char *id = JS_ToCString(ctx, argv[0]);
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid =
      env->GetMethodID(cls, "uiWorkletCancel", "(Ljava/lang/String;)V");
  if (mid && id) {
    jstring ji = env->NewStringUTF(id);
    env->CallVoidMethod(g_renderer, mid, ji);
    env->DeleteLocalRef(ji);
  }
  env->DeleteLocalRef(cls);
  if (id)
    JS_FreeCString(ctx, id);
  if (attached)
    g_jvm->DetachCurrentThread();
  return JS_UNDEFINED;
}

// ElurBridge.uiWorkletSyncSignal(name, v) — write de signal del contexto
// principal propagado al espejo UI (sincronización explícita, ADR-0087).
static JSValue js_elur_ui_worklet_sync(JSContext *ctx, JSValueConst this_val,
                                       int argc, JSValueConst *argv) {
  if (argc < 2)
    return JS_UNDEFINED;
  const char *name = JS_ToCString(ctx, argv[0]);
  double v = 0;
  JS_ToFloat64(ctx, &v, argv[1]);
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid =
      env->GetMethodID(cls, "uiWorkletSyncSignal", "(Ljava/lang/String;D)V");
  if (mid && name) {
    jstring jn = env->NewStringUTF(name);
    env->CallVoidMethod(g_renderer, mid, jn, v);
    env->DeleteLocalRef(jn);
  }
  env->DeleteLocalRef(cls);
  if (name)
    JS_FreeCString(ctx, name);
  if (attached)
    g_jvm->DetachCurrentThread();
  return JS_UNDEFINED;
}

// ElurBridge.uiWorkletReset() — teardown de sesión del contexto UI.
static JSValue js_elur_ui_worklet_reset(JSContext *ctx, JSValueConst this_val,
                                        int argc, JSValueConst *argv) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "uiWorkletReset", "()V");
  if (mid)
    env->CallVoidMethod(g_renderer, mid);
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return JS_UNDEFINED;
}

// ElurBridge.callCommand(callId, module, command, argsJson) — ADR-0043/0051:
// comando de módulo nativo; la respuesta vuelve async por
// __elur_module_result (ModuleRegistry → JsThread).
static JSValue js_elur_call_command(JSContext *ctx, JSValueConst this_val,
                                    int argc, JSValueConst *argv) {
  if (argc < 4) {
    return JS_ThrowTypeError(ctx,
                             "callCommand(callId, module, command, argsJson)");
  }
  int32_t call_id;
  JS_ToInt32(ctx, &call_id, argv[0]);
  const char *mod = JS_ToCString(ctx, argv[1]);
  const char *cmd = JS_ToCString(ctx, argv[2]);
  const char *args = JS_ToCString(ctx, argv[3]);
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(
      cls, "callCommand",
      "(ILjava/lang/String;Ljava/lang/String;Ljava/lang/String;)V");
  if (mid && mod && cmd && args) {
    jstring jm = env->NewStringUTF(mod);
    jstring jc = env->NewStringUTF(cmd);
    jstring ja = env->NewStringUTF(args);
    env->CallVoidMethod(g_renderer, mid, call_id, jm, jc, ja);
    env->DeleteLocalRef(jm);
    env->DeleteLocalRef(jc);
    env->DeleteLocalRef(ja);
  }
  env->DeleteLocalRef(cls);
  if (mod)
    JS_FreeCString(ctx, mod);
  if (cmd)
    JS_FreeCString(ctx, cmd);
  if (args)
    JS_FreeCString(ctx, args);
  if (attached)
    g_jvm->DetachCurrentThread();
  return JS_UNDEFINED;
}

// ElurBridge.cancelCommand(callId) — cancelación cooperativa.
static JSValue js_elur_cancel_command(JSContext *ctx, JSValueConst this_val,
                                      int argc, JSValueConst *argv) {
  if (argc < 1)
    return JS_UNDEFINED;
  int32_t call_id;
  JS_ToInt32(ctx, &call_id, argv[0]);
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "cancelCommand", "(I)V");
  if (mid)
    env->CallVoidMethod(g_renderer, mid, call_id);
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return JS_UNDEFINED;
}

// ElurBridge.reportError(kind, json) — ADR-0191: canal acotado de
// errores de producción → ring de ElurMetrics + logcat.
static JSValue js_elur_report_error(JSContext *ctx, JSValueConst this_val,
                                    int argc, JSValueConst *argv) {
  if (argc < 2 || !g_renderer || !g_jvm)
    return JS_UNDEFINED;
  const char *kind = JS_ToCString(ctx, argv[0]);
  const char *json = JS_ToCString(ctx, argv[1]);
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "reportError",
                                   "(Ljava/lang/String;Ljava/lang/String;)V");
  if (mid && kind && json) {
    jstring jk = env->NewStringUTF(kind);
    jstring jj = env->NewStringUTF(json);
    env->CallVoidMethod(g_renderer, mid, jk, jj);
    env->DeleteLocalRef(jk);
    env->DeleteLocalRef(jj);
    if (env->ExceptionCheck())
      env->ExceptionClear();
  }
  env->DeleteLocalRef(cls);
  if (kind)
    JS_FreeCString(ctx, kind);
  if (json)
    JS_FreeCString(ctx, json);
  if (attached)
    g_jvm->DetachCurrentThread();
  return JS_UNDEFINED;
}

// Teardown del runtime vivo. Llamado por nativeDestroy y defensivamente por
// nativeInit: dos MainActivity pueden coexistir (una segunda task deja la
// activity vieja viva sin onDestroy) y comparten estos globals del .so —
// un init sobre runtime vivo pisaría g_ctx/g_rt y reusaría los class-ids
// de g_cesm_env registrados en el runtime anterior (SIGSEGV observado en
// JS_NewObjectClass/JS_SetPropertyStr).
static void teardown_runtime(JNIEnv *env) {
  if (g_ctx) {
    drain_jobs();
    JS_FreeContext(g_ctx);
    g_ctx = nullptr;
    JS_RunGC(g_rt);
  }
  if (g_rt) {
    JS_FreeRuntime(g_rt);
    g_rt = nullptr;
  }
  // Los attach UI sueltan antes del clear del registry — el Region*
  // que conserva el contexto UI queda inválido con la sesión (el
  // prelude limpia su mapa en nativeReset, parte del mismo teardown).
  g_cesm_ui_attached.clear();
  g_cesm.clear();
  // Los class ids de CESM son por-runtime: sin reset, el próximo init
  // reutilizaría ids del runtime muerto (registerClasses haría early-return).
  g_cesm_env = elur::cesm::quickjs_adapter::Env{};
  elur::yogaReset();
  if (g_renderer) {
    env->DeleteGlobalRef(g_renderer);
    g_renderer = nullptr;
  }
}

// setup_runtime: teardown defensivo + runtime/contexto + host objects
// (console, ElurBridge.*, CESM). Compartido por nativeInit (source JS)
// y nativeInitBytecode (.qjsc — ADR-0157).
static bool setup_runtime(JNIEnv *env, jobject renderer) {
  if (g_ctx || g_rt || g_renderer) {
    LOGW("nativeInit con runtime vivo — teardown de la sesión anterior");
    teardown_runtime(env);
  }

  env->GetJavaVM(&g_jvm);
  g_renderer = env->NewGlobalRef(renderer);
  elur::yogaInit(g_jvm, g_renderer);

  g_rt = JS_NewRuntime();
  if (!g_rt) {
    LOGE("Failed to create JSRuntime");
    return false;
  }
  // Techo del heap JS: acotado para detectar fugas desbocadas, pero
  // suficiente para apps reales — 8 MiB (heredado del tracer-bullet)
  // se agotaba con ~1.5k items × fields signal (InternalError: out of
  // memory en _notify → commit abortado a mitad → modelo≠adapter).
  JS_SetMemoryLimit(g_rt, 64 * 1024 * 1024);
  JS_SetMaxStackSize(g_rt, 2 * 1024 * 1024);
  JS_SetHostPromiseRejectionTracker(g_rt, promise_rejection_tracker, nullptr);

  g_ctx = JS_NewContext(g_rt);
  if (!g_ctx) {
    LOGE("Failed to create JSContext");
    JS_FreeRuntime(g_rt);
    g_rt = nullptr;
    return false;
  }

  // Host objects: console.log + ElurBridge.{flush,flushBinary}
  JSValue global_obj = JS_GetGlobalObject(g_ctx);
  JSValue console_obj = JS_NewObject(g_ctx);
  JS_SetPropertyStr(g_ctx, console_obj, "log",
                    JS_NewCFunction(g_ctx, js_console_log, "log", 1));
  JS_SetPropertyStr(g_ctx, console_obj, "warn",
                    JS_NewCFunction(g_ctx, js_console_warn, "warn", 1));
  JS_SetPropertyStr(g_ctx, console_obj, "error",
                    JS_NewCFunction(g_ctx, js_console_error, "error", 1));
  JS_SetPropertyStr(g_ctx, global_obj, "console", console_obj);
  // ADR-0198: CSPRNG síncrono para WinterTC (crypto.getRandomValues).
  JS_SetPropertyStr(g_ctx, global_obj, "__elurRandom",
                    JS_NewCFunction(g_ctx, js_elur_random, "__elurRandom", 1));

  JSValue elurBridge = JS_NewObject(g_ctx);
  JS_SetPropertyStr(g_ctx, elurBridge, "flush",
                    JS_NewCFunction(g_ctx, js_elur_flush, "flush", 1));
  JS_SetPropertyStr(
      g_ctx, elurBridge, "flushBinary",
      JS_NewCFunction(g_ctx, js_elur_flush_binary, "flushBinary", 1));
  JS_SetPropertyStr(g_ctx, elurBridge, "flushOps",
                    JS_NewCFunction(g_ctx, js_elur_flush_ops, "flushOps", 2));
  JS_SetPropertyStr(g_ctx, elurBridge, "encodeOps",
                    JS_NewCFunction(g_ctx, js_elur_encode_ops, "encodeOps", 2));
  JS_SetPropertyStr(
      g_ctx, elurBridge, "requestFrame",
      JS_NewCFunction(g_ctx, js_elur_request_frame, "requestFrame", 0));
  JS_SetPropertyStr(g_ctx, elurBridge, "setTimer",
                    JS_NewCFunction(g_ctx, js_elur_set_timer, "setTimer", 2));
  JS_SetPropertyStr(
      g_ctx, elurBridge, "clearTimer",
      JS_NewCFunction(g_ctx, js_elur_clear_timer, "clearTimer", 1));
  JS_SetPropertyStr(g_ctx, elurBridge, "openUrl",
                    JS_NewCFunction(g_ctx, js_elur_open_url, "openUrl", 1));
  JS_SetPropertyStr(
      g_ctx, elurBridge, "colorScheme",
      JS_NewCFunction(g_ctx, js_elur_color_scheme, "colorScheme", 0));
  JS_SetPropertyStr(g_ctx, elurBridge, "debugNow",
                    JS_NewCFunction(g_ctx, js_elur_debug_now, "debugNow", 0));
  JS_SetPropertyStr(
      g_ctx, elurBridge, "callCommand",
      JS_NewCFunction(g_ctx, js_elur_call_command, "callCommand", 4));
  JS_SetPropertyStr(
      g_ctx, elurBridge, "cancelCommand",
      JS_NewCFunction(g_ctx, js_elur_cancel_command, "cancelCommand", 1));
  JS_SetPropertyStr(
      g_ctx, elurBridge, "reportError",
      JS_NewCFunction(g_ctx, js_elur_report_error, "reportError", 2));
  // ADR-0054: cap "native-list" declarada por el host (Kotlin decide).
  JS_SetPropertyStr(
      g_ctx, elurBridge, "supportsNativeList",
      JS_NewCFunction(g_ctx, js_supports_native_list, "supportsNativeList", 0));
  JS_SetPropertyStr(
      g_ctx, elurBridge, "supportsSkia",
      JS_NewCFunction(g_ctx, js_supports_skia, "supportsSkia", 0));
  // ADR-0194: cap "skia-tree" + descriptor de backend (Kotlin decide).
  JS_SetPropertyStr(
      g_ctx, elurBridge, "supportsSkiaTree",
      JS_NewCFunction(g_ctx, js_supports_skia_tree, "supportsSkiaTree", 0));
  JS_SetPropertyStr(g_ctx, elurBridge, "skiaBackend",
                    JS_NewCFunction(g_ctx, js_skia_backend, "skiaBackend", 0));
  // ADR-0087: cap "ui-worklet" — su presencia declara el segundo
  // contexto QuickJS en el hilo UI. Ausente (p.ej. Hermes) → el runner
  // JS cae al MainThreadRunner declarado.
  JS_SetPropertyStr(
      g_ctx, elurBridge, "uiWorkletStart",
      JS_NewCFunction(g_ctx, js_elur_ui_worklet_start, "uiWorkletStart", 1));
  JS_SetPropertyStr(
      g_ctx, elurBridge, "uiWorkletCancel",
      JS_NewCFunction(g_ctx, js_elur_ui_worklet_cancel, "uiWorkletCancel", 1));
  JS_SetPropertyStr(g_ctx, elurBridge, "uiWorkletSyncSignal",
                    JS_NewCFunction(g_ctx, js_elur_ui_worklet_sync,
                                    "uiWorkletSyncSignal", 2));
  JS_SetPropertyStr(
      g_ctx, elurBridge, "uiWorkletReset",
      JS_NewCFunction(g_ctx, js_elur_ui_worklet_reset, "uiWorkletReset", 0));
  // ADR-0044/0172: el host declara motor, plataforma y la versión de
  // superficie que implementa — el runtime JS no los infiere.
  JS_SetPropertyStr(g_ctx, elurBridge, "engine",
                    JS_NewString(g_ctx, "quickjs-ng"));
  JS_SetPropertyStr(g_ctx, elurBridge, "platform",
                    JS_NewString(g_ctx, "android"));
  // ADR-0187 — ejecutor `js` (JsThread) distinto del `ui` (main):
  // perfil D.
  JS_SetPropertyStr(g_ctx, elurBridge, "threadModel", JS_NewString(g_ctx, "D"));
  JS_SetPropertyStr(g_ctx, elurBridge, "bridgeAbi", JS_NewInt32(g_ctx, 1));
  JS_SetPropertyStr(g_ctx, global_obj, "ElurBridge", elurBridge);

  // CESM (ADR-0055): ElurSharedMemory.attach disponible; el gate deniega
  // hasta que el host habilite la capability (opt-in).
  g_cesm.setCapabilityGate(cesmGate, nullptr);
  elur::cesm::quickjs_adapter::installElurSharedMemory(g_ctx, g_cesm, "main",
                                                       &g_cesm_env);

  JS_FreeValue(g_ctx, global_obj);
  return true;
}

// init(renderer, signalsSource, appSource)
// El bundle app (elurApp.js) ya incluye reconciler + ui + host + app.
extern "C" JNIEXPORT jboolean JNICALL
Java_com_elur_universal_ElurBridge_nativeInit(JNIEnv *env, jobject thiz,
                                              jobject renderer,
                                              jstring signalsSource,
                                              jstring appSource) {
  LOGI("ElurBridge init");
  if (!setup_runtime(env, renderer)) {
    return JNI_FALSE;
  }

  // 1. signals (expone signal/effect/batch/computed/… en globalThis)
  // U11: el init devuelve ready/failed real — un eval fallido reporta
  // JNI_FALSE (el host ya no asume ready por ausencia de crash).
  bool ok = true;
  const char *sig_src = env->GetStringUTFChars(signalsSource, nullptr);
  double t0 = now_ms();
  JSValue r = JS_Eval(g_ctx, sig_src, strlen(sig_src), "elurSignals.js",
                      JS_EVAL_TYPE_GLOBAL);
  double sig_ms = now_ms() - t0;
  if (JS_IsException(r)) {
    ok = false;
    log_js_exception(g_ctx, r, "elurSignals eval");
  } else {
    LOGI("[perf] elurSignals eval: %.2f ms", sig_ms);
    JS_FreeValue(g_ctx, r);
  }
  env->ReleaseStringUTFChars(signalsSource, sig_src);

  // 2. app bundle (registra __elurCallHandler/__elurFlush + emite primer frame)
  const char *app_src = env->GetStringUTFChars(appSource, nullptr);
  t0 = now_ms();
  r = JS_Eval(g_ctx, app_src, strlen(app_src), "elurApp.js",
              JS_EVAL_TYPE_GLOBAL);
  double app_ms = now_ms() - t0;
  if (JS_IsException(r)) {
    ok = false;
    log_js_exception(g_ctx, r, "elurApp eval");
  } else {
    LOGI("[perf] elurApp eval: %.2f ms", app_ms);
    JS_FreeValue(g_ctx, r);
  }
  env->ReleaseStringUTFChars(appSource, app_src);

  drain_jobs();
  return ok ? JNI_TRUE : JNI_FALSE;
}

// eval_qjsc: blob .qjsc (qjsc -b -C, BC_VERSION del vendored — match
// exacto, ADR-0156/0157). QuickJS no sniffa magic como Hermes: bytecode
// entra por JS_ReadObject + JS_EvalFunction (este último consume
// fun_obj). Mismatch de BC o blob corrupto = SyntaxError en read — el
// blob lleva checksum interno, no hay ejecución parcial.
static bool eval_qjsc(const uint8_t *buf, size_t len, const char *label) {
  double t0 = now_ms();
  JSValue f = JS_ReadObject(g_ctx, buf, len, JS_READ_OBJ_BYTECODE);
  if (JS_IsException(f)) {
    log_js_exception(g_ctx, f, label);
    return false;
  }
  double read_ms = now_ms() - t0;
  JSValue r = JS_EvalFunction(g_ctx, f);
  if (JS_IsException(r)) {
    log_js_exception(g_ctx, r, label);
    return false;
  }
  JS_FreeValue(g_ctx, r);
  LOGI("[perf] %s qjsc: %.2f ms (read %.2f ms, %zu B)", label, now_ms() - t0,
       read_ms, len);
  return true;
}

// initBytecode(renderer, signalsBc, appBc) — camino .qjsc (ADR-0157).
// Simétrico a nativeInitBytecode del bridge Hermes: los assets bytecode
// se generan con qjsc del mismo árbol que el runtime vendoreado.
extern "C" JNIEXPORT jboolean JNICALL
Java_com_elur_universal_ElurBridge_nativeInitBytecode(JNIEnv *env, jobject thiz,
                                                      jobject renderer,
                                                      jbyteArray signalsBc,
                                                      jbyteArray appBc) {
  LOGI("ElurBridge init (qjsc)");
  if (!setup_runtime(env, renderer)) {
    return JNI_FALSE;
  }

  bool ok = true;
  jsize sig_len = env->GetArrayLength(signalsBc);
  jbyte *sig_buf = env->GetByteArrayElements(signalsBc, nullptr);
  if (!eval_qjsc(reinterpret_cast<const uint8_t *>(sig_buf),
                 static_cast<size_t>(sig_len), "elurSignals")) {
    ok = false;
  }
  env->ReleaseByteArrayElements(signalsBc, sig_buf, JNI_ABORT);

  jsize app_len = env->GetArrayLength(appBc);
  jbyte *app_buf = env->GetByteArrayElements(appBc, nullptr);
  if (!eval_qjsc(reinterpret_cast<const uint8_t *>(app_buf),
                 static_cast<size_t>(app_len), "elurApp")) {
    ok = false;
  }
  env->ReleaseByteArrayElements(appBc, app_buf, JNI_ABORT);

  drain_jobs();
  return ok ? JNI_TRUE : JNI_FALSE;
}

// Kotlin → JS
extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridge_nativeCallHandler(JNIEnv *env, jobject thiz,
                                                     jstring name) {
  if (!g_ctx)
    return;
  const char *handler_name = env->GetStringUTFChars(name, nullptr);

  JSValue global = JS_GetGlobalObject(g_ctx);
  JSValue call_fn = JS_GetPropertyStr(g_ctx, global, "__elurCallHandler");
  JSValue arg = JS_NewString(g_ctx, handler_name);
  JSValue ret = JS_Call(g_ctx, call_fn, JS_UNDEFINED, 1, &arg);
  if (JS_IsException(ret))
    log_js_exception(g_ctx, ret, "handler error");

  JS_FreeValue(g_ctx, ret);
  JS_FreeValue(g_ctx, arg);
  JS_FreeValue(g_ctx, call_fn);
  JS_FreeValue(g_ctx, global);
  drain_jobs();
  env->ReleaseStringUTFChars(name, handler_name);

  g_pending_flush = true;
  g_flush_count++;
  if (g_gc_enabled && g_flush_count % 60 == 0) {
    JS_RunGC(g_rt);
    g_gc_runs++;
  }
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridge_nativeCallHandlerWithString(JNIEnv *env,
                                                               jobject thiz,
                                                               jstring name,
                                                               jstring value) {
  if (!g_ctx)
    return;
  const char *handler_name = env->GetStringUTFChars(name, nullptr);
  const char *str_value = env->GetStringUTFChars(value, nullptr);

  JSValue global = JS_GetGlobalObject(g_ctx);
  JSValue call_fn =
      JS_GetPropertyStr(g_ctx, global, "__elurCallHandlerWithString");
  JSValue args[2] = {JS_NewString(g_ctx, handler_name),
                     JS_NewString(g_ctx, str_value)};
  JSValue ret = JS_Call(g_ctx, call_fn, JS_UNDEFINED, 2, args);
  if (JS_IsException(ret))
    log_js_exception(g_ctx, ret, "handler error");

  JS_FreeValue(g_ctx, ret);
  JS_FreeValue(g_ctx, args[0]);
  JS_FreeValue(g_ctx, args[1]);
  JS_FreeValue(g_ctx, call_fn);
  JS_FreeValue(g_ctx, global);
  drain_jobs();
  env->ReleaseStringUTFChars(name, handler_name);
  env->ReleaseStringUTFChars(value, str_value);

  g_pending_flush = true;
  g_flush_count++;
  if (g_gc_enabled && g_flush_count % 60 == 0) {
    JS_RunGC(g_rt);
    g_gc_runs++;
  }
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridge_nativeFlushPending(JNIEnv *env,
                                                      jobject thiz) {
  if (!g_ctx || !g_pending_flush)
    return;
  g_pending_flush = false;

  JSValue global = JS_GetGlobalObject(g_ctx);
  JSValue flush_fn = JS_GetPropertyStr(g_ctx, global, "__elurFlush");
  JSValue ret = JS_Call(g_ctx, flush_fn, JS_UNDEFINED, 0, nullptr);
  if (JS_IsException(ret))
    log_js_exception(g_ctx, ret, "flush error");

  JS_FreeValue(g_ctx, ret);
  JS_FreeValue(g_ctx, flush_fn);
  JS_FreeValue(g_ctx, global);
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridge_nativeFlush(JNIEnv *env, jobject thiz) {
  // Flush forzado (independiente de g_pending_flush)
  if (!g_ctx)
    return;
  JSValue global = JS_GetGlobalObject(g_ctx);
  JSValue flush_fn = JS_GetPropertyStr(g_ctx, global, "__elurFlush");
  JSValue ret = JS_Call(g_ctx, flush_fn, JS_UNDEFINED, 0, nullptr);
  if (JS_IsException(ret))
    log_js_exception(g_ctx, ret, "flush error");
  JS_FreeValue(g_ctx, ret);
  JS_FreeValue(g_ctx, flush_fn);
  JS_FreeValue(g_ctx, global);
}

// P1-TREE: Kotlin reporta el viewport (px reales + density). El árbol
// Yoga es nativo: si hay dirty, el layout se emite aquí mismo.
extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridge_nativeSetViewport(JNIEnv *env, jobject thiz,
                                                     jfloat w, jfloat h,
                                                     jfloat density,
                                                     jboolean rtl) {
  elur::yogaSetViewport(w, h, density, rtl == JNI_TRUE);
}

// Re-medida post-apply: Kotlin aplicó update-text/update-props — las
// hojas medidas vacías en el layout del batch se re-miden con contenido.
extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridge_nativeMarkLeavesDirty(JNIEnv *env,
                                                         jobject thiz,
                                                         jintArray ids,
                                                         jint reqSeq) {
  jsize n = env->GetArrayLength(ids);
  jint *elems = env->GetIntArrayElements(ids, nullptr);
  if (!elems)
    return;
  for (jsize i = 0; i < n; i++)
    elur::yogaMarkLeafDirty(elems[i]);
  env->ReleaseIntArrayElements(ids, elems, JNI_ABORT);
  elur::yogaFlushLayoutFrame(reqSeq);
}

// ADR-0112: g_nodes.size() — SOLO JsThread (data race si main lee).
extern "C" JNIEXPORT jint JNICALL
Java_com_elur_universal_ElurBridge_nativeYogaNodeCount(JNIEnv *, jobject) {
  return (jint)elur::yogaNodeCount();
}

// ADR-0112: heap JS real — JS_ComputeMemoryUsage del runtime QuickJS.
// SOLO JsThread. -1 si el runtime está muerto (sesión cerrada).
extern "C" JNIEXPORT jlong JNICALL
Java_com_elur_universal_ElurBridge_nativeJsHeapBytes(JNIEnv *, jobject) {
  if (!g_rt)
    return -1;
  JSMemoryUsage s;
  JS_ComputeMemoryUsage(g_rt, &s);
  return (jlong)s.memory_used_size;
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridge_nativeSetGcEnabled(JNIEnv *env, jobject thiz,
                                                      jboolean enabled) {
  g_gc_enabled = enabled;
  g_flush_count = 0;
  g_gc_runs = 0;
}

// CESM JNI (ADR-0055): el host Kotlin crea regiones; JS adjunta por nombre.
extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridge_nativeCesmSetEnabled(JNIEnv *, jobject,
                                                        jboolean enabled) {
  g_cesm_enabled.store(enabled);
}

extern "C" JNIEXPORT jlong JNICALL
Java_com_elur_universal_ElurBridge_nativeCesmCreateRegion(
    JNIEnv *env, jobject, jstring name, jlong byteLength,
    jboolean workletSafe) {
  const char *cname = env->GetStringUTFChars(name, nullptr);
  elur::cesm::RegionOptions opts;
  opts.access = elur::cesm::Access::ReadWrite;
  opts.workletSafe = workletSafe == JNI_TRUE;
  elur::cesm::Error err;
  jlong h =
      (jlong)g_cesm.createRegion(cname, (size_t)byteLength, opts, "host", &err);
  if (h == 0)
    LOGW("cesm createRegion '%s' → %s", cname, elur::cesm::errorName(err));
  env->ReleaseStringUTFChars(name, cname);
  return h;
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_elur_universal_ElurBridge_nativeCesmRelease(JNIEnv *, jobject,
                                                     jlong handle) {
  elur::cesm::Error err;
  return g_cesm.releaseRegion((elur::cesm::RegionHandle)handle, &err)
             ? JNI_TRUE
             : JNI_FALSE;
}

// ADR-0105 — ring de bytes SPSC: la misma región con mode=Ring.
extern "C" JNIEXPORT jlong JNICALL
Java_com_elur_universal_ElurBridge_nativeCesmCreateRing(JNIEnv *env, jobject,
                                                        jstring name,
                                                        jlong byteLength,
                                                        jboolean workletSafe) {
  const char *cname = env->GetStringUTFChars(name, nullptr);
  elur::cesm::RegionOptions opts;
  opts.mode = elur::cesm::RegionMode::Ring;
  opts.access = elur::cesm::Access::ReadWrite;
  opts.workletSafe = workletSafe == JNI_TRUE;
  elur::cesm::Error err;
  jlong h =
      (jlong)g_cesm.createRegion(cname, (size_t)byteLength, opts, "host", &err);
  if (h == 0)
    LOGW("cesm createRing '%s' → %s", cname, elur::cesm::errorName(err));
  env->ReleaseStringUTFChars(name, cname);
  return h;
}

// Host → ring: devuelve los bytes que entraron (0 = lleno).
extern "C" JNIEXPORT jlong JNICALL
Java_com_elur_universal_ElurBridge_nativeCesmRingWrite(JNIEnv *env, jobject,
                                                       jlong handle,
                                                       jbyteArray bytes) {
  auto region = g_cesm.get((elur::cesm::RegionHandle)handle);
  if (!region || region->options().mode != elur::cesm::RegionMode::Ring)
    return 0;
  jsize n = env->GetArrayLength(bytes);
  jbyte *p = env->GetByteArrayElements(bytes, nullptr);
  if (!p)
    return 0;
  size_t wrote =
      elur::cesm::ring::write(*region, (const uint8_t *)p, (size_t)n);
  env->ReleaseByteArrayElements(bytes, p, JNI_ABORT);
  return (jlong)wrote;
}

// Ring → host: lee hasta n bytes (null si la región no es ring).
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_elur_universal_ElurBridge_nativeCesmRingRead(JNIEnv *env, jobject,
                                                      jlong handle, jint n) {
  auto region = g_cesm.get((elur::cesm::RegionHandle)handle);
  if (!region || region->options().mode != elur::cesm::RegionMode::Ring)
    return nullptr;
  std::vector<uint8_t> buf((size_t)n);
  size_t got = elur::cesm::ring::read(*region, buf.data(), (size_t)n);
  jbyteArray out = env->NewByteArray((jsize)got);
  if (got)
    env->SetByteArrayRegion(out, 0, (jsize)got, (const jbyte *)buf.data());
  return out;
}

// ADR-0106 — variantes por nombre para el codec binario: el registry
// resuelve marcadores {$bin:region} sin bookkeeping de handles (attach
// efímero — el shared_ptr se suelta al salir).
extern "C" JNIEXPORT jlong JNICALL
Java_com_elur_universal_ElurBridge_nativeCesmRingWriteByName(JNIEnv *env,
                                                             jobject,
                                                             jstring name,
                                                             jbyteArray bytes) {
  const char *cname = env->GetStringUTFChars(name, nullptr);
  elur::cesm::Error err;
  auto region = g_cesm.attachRegion(cname, "host", &err);
  env->ReleaseStringUTFChars(name, cname);
  if (!region || region->options().mode != elur::cesm::RegionMode::Ring)
    return 0;
  jsize n = env->GetArrayLength(bytes);
  jbyte *p = env->GetByteArrayElements(bytes, nullptr);
  if (!p)
    return 0;
  size_t wrote =
      elur::cesm::ring::write(*region, (const uint8_t *)p, (size_t)n);
  env->ReleaseByteArrayElements(bytes, p, JNI_ABORT);
  return (jlong)wrote;
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_elur_universal_ElurBridge_nativeCesmRingReadByName(JNIEnv *env,
                                                            jobject,
                                                            jstring name,
                                                            jint n) {
  const char *cname = env->GetStringUTFChars(name, nullptr);
  elur::cesm::Error err;
  auto region = g_cesm.attachRegion(cname, "host", &err);
  env->ReleaseStringUTFChars(name, cname);
  if (!region || region->options().mode != elur::cesm::RegionMode::Ring)
    return nullptr;
  std::vector<uint8_t> buf((size_t)n);
  size_t got = elur::cesm::ring::read(*region, buf.data(), (size_t)n);
  jbyteArray out = env->NewByteArray((jsize)got);
  if (got)
    env->SetByteArrayRegion(out, 0, (jsize)got, (const jbyte *)buf.data());
  return out;
}

// Escritura host → slots (eventos continuos: scroll, viewport…). Una
// transacción seqlock por llamada — el lector ve el lote completo.
extern "C" JNIEXPORT jboolean JNICALL
Java_com_elur_universal_ElurBridge_nativeCesmWriteAll(JNIEnv *env, jobject,
                                                      jlong handle,
                                                      jdoubleArray vals) {
  auto region = g_cesm.get((elur::cesm::RegionHandle)handle);
  if (!region)
    return JNI_FALSE;
  jsize n = env->GetArrayLength(vals);
  jdouble *elems = env->GetDoubleArrayElements(vals, nullptr);
  if (!elems)
    return JNI_FALSE;
  bool ok = elur::cesm::slots::writeAll(*region, elems, (size_t)n);
  env->ReleaseDoubleArrayElements(vals, elems, JNI_ABORT);
  return ok ? JNI_TRUE : JNI_FALSE;
}

// ADR-0087 §cesm — attach para lectura desde el contexto UI: solo
// regiones workletSafe (el contrato de lectura cross-contexto exige
// que el productor escriba con seqlock). El Region* devuelto es
// estable: el objeto lo retiene este mapa + el registry del core
// hasta cesmDetachUi / frontera de sesión.
extern "C" JNIEXPORT jlong JNICALL
Java_com_elur_universal_ElurBridge_nativeCesmAttachUi(JNIEnv *env, jobject,
                                                      jstring name) {
  if (!g_cesm_enabled.load())
    return 0;
  const char *cname = env->GetStringUTFChars(name, nullptr);
  elur::cesm::Error err;
  auto region = g_cesm.attachRegion(cname, "uiwk", &err);
  if (!region || !region->workletSafe()) {
    env->ReleaseStringUTFChars(name, cname);
    return 0;
  }
  jlong addr = (jlong)region.get();
  g_cesm_ui_attached[cname] = std::move(region);
  env->ReleaseStringUTFChars(name, cname);
  return addr;
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridge_nativeCesmDetachUi(JNIEnv *env, jobject,
                                                      jstring name) {
  const char *cname = env->GetStringUTFChars(name, nullptr);
  g_cesm_ui_attached.erase(cname);
  env->ReleaseStringUTFChars(name, cname);
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridge_nativeDestroy(JNIEnv *env, jobject thiz) {
  LOGI("ElurBridge destroy");
  // U11: teardown ordenado — los jobs pendientes retienen JSValues y
  // los ciclos (signals/handlers autorreferenciados) solo mueren con
  // un GC explícito; JS_FreeRuntime aborta si queda gc_obj_list viva.
  // Frontera de sesión: ninguna región CESM sobrevive al destroy.
  teardown_runtime(env);
}
