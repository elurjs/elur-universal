// elurBridgeHermes.cpp — bridge JNI Hermes (V1) para Elur Universal
// (targets/android) Mismo contrato JS ↔ nativo que elurBridge.cpp (QuickJS):
//   nativo → JS:  __elurCallHandler(name)           — evento discreto
//                 __elurCallHandlerWithString(n, v) — evento con payload
//                 __elurFlush()                     — pide flush pendiente
//   JS → nativo:  ElurBridge.flush(json)            — Display List JSON/frame
//                 ElurBridge.flushBinary(bytes)     — Display List binario ABI
//                 v2
//
// Runtime: libhermesvm.so (hermes-android 260318099.0.2, HBC 99 — ADR-0016)
// + libjsi.so propio (jsi.cpp de hermes 260318099.0.0-stable).
// init() evalúa source JS; initBytecode() evalúa .hbc (HBC 99).

#include <android/log.h>
#include <cstring>
#include <ctime>
#include <hermes/hermes.h>
#include <jni.h>
#include <jsi/instrumentation.h>
#include <jsi/jsi.h>
#include <memory>
#include <vector>

using namespace facebook;

#include "dlEncoder.h"
#include "elurLayout.h"
#include "rand/elur_random.h"

// CESM (ADR-0055): core + adapter Hermes/JSI desde framework/native/cesm.
#include "cesm/adapters/hermes/HermesAdapter.h"
#include "cesm/core/Core.h"
#include "cesm/core/Ring.h"
#include "cesm/core/Slots.h"
#include <atomic>
#include <string>
#include <unordered_map>

// P1-ENC: encoder nativo del Display List (byte-exacto al encoder JS)
void elurEncodeFrameJsi(jsi::Runtime &rt, int32_t frame, const jsi::Array &ops,
                        elur::DLBuf &out);
// P1-TREE: observa ops → árbol Yoga C++ y emite ops layout (ABI 17)
void elurYogaObserveAndLayoutJsi(jsi::Runtime &rt, const jsi::Array &ops,
                                 elur::DLBuf &buf);

static double now_ms() {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec * 1000.0 + ts.tv_nsec / 1000000.0;
}

#define TAG "elur-bridge-hermes"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)
#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, TAG, __VA_ARGS__)

static JavaVM *g_jvm = nullptr;
static jobject g_renderer = nullptr;
static std::unique_ptr<facebook::hermes::HermesRuntime> g_runtime;
static bool g_pending_flush = false;
static int g_flush_count = 0;
static bool g_gc_enabled = false;
static int g_gc_runs = 0;
// Job queue para setImmediate: el polyfill interno de Promise de Hermes lo
// usa como scheduler. Se drena al final de cada entrada JNI (≈ drain_jobs).
static std::vector<jsi::Value> g_pending_jobs;

// CESM: core compartido del proceso; el gate es opt-in (host decide).
static elur::cesm::Core g_cesm;
static std::atomic<bool> g_cesm_enabled{false};
// ADR-0087 §cesm — regiones workletSafe adjuntas para lectura desde el
// contexto UI de worklets (QuickJS en libelur-bridge.so — otra .so:
// por eso aquí solo se retiene el shared_ptr y el UI opera el Region*
// raw con slots::, que es header-only). Vida del attach = sesión UI.
static std::unordered_map<std::string, std::shared_ptr<elur::cesm::Region>>
    g_cesm_ui_attached;

static bool cesmGate(void *, std::string_view) { return g_cesm_enabled.load(); }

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

// console.{log,warn,error} → logcat. Misma razón que el bridge QuickJS:
// console incompleta rompe libs que llaman warn/error en eval.
static jsi::Value js_console_log(jsi::Runtime &rt, const jsi::Value &thisVal,
                                 const jsi::Value *args, size_t count) {
  for (size_t i = 0; i < count; i++) {
    std::string str = args[i].toString(rt).utf8(rt);
    LOGI("[js] %s", str.c_str());
  }
  return jsi::Value::undefined();
}

static jsi::Value js_console_warn(jsi::Runtime &rt, const jsi::Value &thisVal,
                                  const jsi::Value *args, size_t count) {
  for (size_t i = 0; i < count; i++) {
    std::string str = args[i].toString(rt).utf8(rt);
    LOGW("[js] %s", str.c_str());
  }
  return jsi::Value::undefined();
}

static jsi::Value js_console_error(jsi::Runtime &rt, const jsi::Value &thisVal,
                                   const jsi::Value *args, size_t count) {
  for (size_t i = 0; i < count; i++) {
    std::string str = args[i].toString(rt).utf8(rt);
    LOGE("[js] %s", str.c_str());
  }
  return jsi::Value::undefined();
}

// ElurBridge.flush(json) — JS → C++ → Kotlin applyDisplayList(String)
static jsi::Value js_elur_flush(jsi::Runtime &rt, const jsi::Value &thisVal,
                                const jsi::Value *args, size_t count) {
  if (count < 1 || !args[0].isString()) {
    throw jsi::JSError(rt, "flush(jsonString) expected string");
  }
  std::string json = args[0].asString(rt).utf8(rt);

  bool attached;
  JNIEnv *env = get_env(attached);

  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid =
      env->GetMethodID(cls, "applyDisplayList", "(Ljava/lang/String;)V");
  if (mid) {
    jstring jstr = env->NewStringUTF(json.c_str());
    env->CallVoidMethod(g_renderer, mid, jstr);
    env->DeleteLocalRef(jstr);
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();

  return jsi::Value::undefined();
}

// ElurBridge.flushBinary(ArrayBuffer) — JS → C++ → Kotlin
// applyDisplayListBinary(byte[])
static jsi::Value js_elur_flush_binary(jsi::Runtime &rt,
                                       const jsi::Value &thisVal,
                                       const jsi::Value *args, size_t count) {
  if (count < 1) {
    throw jsi::JSError(rt, "flushBinary(arrayBuffer) expected 1 arg");
  }
  jsi::ArrayBuffer buf = args[0].asObject(rt).getArrayBuffer(rt);
  size_t size = buf.size(rt);
  uint8_t *data = buf.data(rt);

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

  return jsi::Value::undefined();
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
static jsi::Value js_elur_flush_ops(jsi::Runtime &rt, const jsi::Value &thisVal,
                                    const jsi::Value *args, size_t count) {
  if (count < 2 || !args[0].isNumber() || !args[1].isObject() ||
      !args[1].asObject(rt).isArray(rt)) {
    throw jsi::JSError(rt, "flushOps(frame, ops) expected (number, array)");
  }
  elur::DLBuf w;
  elurEncodeFrameJsi(rt, static_cast<int32_t>(args[0].asNumber()),
                     args[1].asObject(rt).asArray(rt), w);
  elurYogaObserveAndLayoutJsi(rt, args[1].asObject(rt).asArray(rt), w);
  send_binary_to_kotlin(w.bytes.data(), w.bytes.size());
  return jsi::Value::undefined();
}

// ElurBridge.encodeOps(frame, ops) → ArrayBuffer — hook de verificación
// (paridad byte-exacta contra el encoder JS, tests/device/enc-parity).
static jsi::Value js_elur_encode_ops(jsi::Runtime &rt,
                                     const jsi::Value &thisVal,
                                     const jsi::Value *args, size_t count) {
  if (count < 2 || !args[0].isNumber() || !args[1].isObject() ||
      !args[1].asObject(rt).isArray(rt)) {
    throw jsi::JSError(rt, "encodeOps(frame, ops) expected (number, array)");
  }
  elur::DLBuf w;
  elurEncodeFrameJsi(rt, static_cast<int32_t>(args[0].asNumber()),
                     args[1].asObject(rt).asArray(rt), w);

  auto ctor = rt.global().getPropertyAsFunction(rt, "ArrayBuffer");
  auto bufVal = ctor.callAsConstructor(rt, static_cast<double>(w.bytes.size()));
  auto buf = bufVal.asObject(rt).getArrayBuffer(rt);
  std::memcpy(buf.data(rt), w.bytes.data(), w.bytes.size());
  return bufVal;
}

// ADR-0198 — global `__elurRandom(len) → ArrayBuffer` (CSPRNG del SO).
static jsi::Value js_elur_random(jsi::Runtime &rt, const jsi::Value &,
                                 const jsi::Value *args, size_t count) {
  if (count < 1 || !args[0].isNumber()) {
    throw jsi::JSError(rt, "__elurRandom(len) requiere un entero");
  }
  const double raw = args[0].asNumber();
  if (!(raw >= 0 && raw <= 65536)) {
    throw jsi::JSError(rt, "__elurRandom: len fuera de 0..65536");
  }
  const size_t len = static_cast<size_t>(raw);
  std::vector<uint8_t> bytes(len);
  if (!elur::randomFill(bytes.data(), bytes.size())) {
    throw jsi::JSError(rt, "__elurRandom: sin entropía del SO");
  }
  auto ctor = rt.global().getPropertyAsFunction(rt, "ArrayBuffer");
  auto bufVal = ctor.callAsConstructor(rt, static_cast<double>(len));
  auto buf = bufVal.asObject(rt).getArrayBuffer(rt);
  if (len > 0) std::memcpy(buf.data(rt), bytes.data(), len);
  return bufVal;
}

// ElurBridge.requestFrame() — ADR-0025: el worklet runner pide el
// próximo vsync; Kotlin postea un Choreographer one-shot que vuelve a
// JS vía __elurCallHandler("__elur_frame").
static jsi::Value js_elur_request_frame(jsi::Runtime &rt,
                                        const jsi::Value &thisVal,
                                        const jsi::Value *args, size_t count) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "requestFrame", "()V");
  if (mid)
    env->CallVoidMethod(g_renderer, mid);
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return jsi::Value::undefined();
}

// ElurBridge.setTimer/clearTimer/openUrl — ADR-0134/0133 (ver elurBridge.cpp).
static void call_renderer_ints(const char *name, const char *sig, jint a,
                               jint b, bool two) {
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

static jsi::Value js_elur_set_timer(jsi::Runtime &rt, const jsi::Value &thisVal,
                                    const jsi::Value *args, size_t count) {
  if (count < 2 || !args[0].isNumber() || !args[1].isNumber())
    return jsi::Value::undefined();
  call_renderer_ints("setTimer", "(II)V", (jint)args[0].asNumber(),
                     (jint)args[1].asNumber(), true);
  return jsi::Value::undefined();
}

static jsi::Value js_elur_clear_timer(jsi::Runtime &rt,
                                      const jsi::Value &thisVal,
                                      const jsi::Value *args, size_t count) {
  if (count < 1 || !args[0].isNumber())
    return jsi::Value::undefined();
  call_renderer_ints("clearTimer", "(I)V", (jint)args[0].asNumber(), 0, false);
  return jsi::Value::undefined();
}

static jsi::Value js_elur_open_url(jsi::Runtime &rt, const jsi::Value &thisVal,
                                   const jsi::Value *args, size_t count) {
  if (count < 1 || !args[0].isString())
    return jsi::Value::undefined();
  std::string url = args[0].asString(rt).utf8(rt);
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "openUrl", "(Ljava/lang/String;)V");
  if (mid) {
    jstring jurl = env->NewStringUTF(url.c_str());
    env->CallVoidMethod(g_renderer, mid, jurl);
    env->DeleteLocalRef(jurl);
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return jsi::Value::undefined();
}

// ElurBridge.colorScheme() → "light"|"dark" (ADR-0132).
static jsi::Value js_elur_color_scheme(jsi::Runtime &rt,
                                       const jsi::Value &thisVal,
                                       const jsi::Value *args, size_t count) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "colorScheme", "()Ljava/lang/String;");
  jsi::Value out = jsi::Value::undefined();
  if (mid) {
    jstring s = (jstring)env->CallObjectMethod(g_renderer, mid);
    if (s) {
      const char *c = env->GetStringUTFChars(s, nullptr);
      out = jsi::String::createFromAscii(rt, c ? c : "light");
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
static jsi::Value js_elur_debug_now(jsi::Runtime &rt, const jsi::Value &thisVal,
                                    const jsi::Value *args, size_t count) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "debugNow", "()D");
  double v = -1;
  if (mid)
    v = env->CallDoubleMethod(g_renderer, mid);
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return jsi::Value(v);
}

// ElurBridge.supportsNativeList() — ADR-0054: cap "native-list" (ElurListView/
// RecyclerView a nivel item). Lo decide Kotlin — sin el método, false.
static jsi::Value js_supports_native_list(jsi::Runtime &rt,
                                          const jsi::Value &thisVal,
                                          const jsi::Value *args,
                                          size_t count) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "supportsNativeList", "()Z");
  jboolean ok = mid ? env->CallBooleanMethod(g_renderer, mid) : JNI_FALSE;
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return jsi::Value(ok == JNI_TRUE);
}

// ElurBridge.supportsSkia() — ADR-0123: cap "skia" (libelur-skia.so
// cargada; canvas renderPolicy:"custom" pinta por raster Skia).
static jsi::Value js_supports_skia(jsi::Runtime &rt, const jsi::Value &thisVal,
                                   const jsi::Value *args, size_t count) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "supportsSkia", "()Z");
  jboolean ok = mid ? env->CallBooleanMethod(g_renderer, mid) : JNI_FALSE;
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return jsi::Value(ok == JNI_TRUE);
}

// ElurBridge.supportsSkiaTree() — ADR-0194: cap "skia-tree"
// (libelur-skiatree.so cargada; surface "custom" pinta el árbol por
// Skia). Kotlin decide — sin el método la cap es false.
static jsi::Value js_supports_skia_tree(jsi::Runtime &rt,
                                        const jsi::Value &thisVal,
                                        const jsi::Value *args, size_t count) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "supportsSkiaTree", "()Z");
  jboolean ok = mid ? env->CallBooleanMethod(g_renderer, mid) : JNI_FALSE;
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return jsi::Value(ok == JNI_TRUE);
}

// ElurBridge.skiaBackend() — ADR-0194: descriptor del backend del
// carril Skia-árbol ("raster"|"gl"|"vulkan"; "" = sin lib).
static jsi::Value js_skia_backend(jsi::Runtime &rt, const jsi::Value &thisVal,
                                  const jsi::Value *args, size_t count) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "skiaBackend", "()Ljava/lang/String;");
  jstring s = mid ? (jstring)env->CallObjectMethod(g_renderer, mid) : nullptr;
  std::string out;
  if (s) {
    const char *utf = env->GetStringUTFChars(s, nullptr);
    if (utf) {
      out = utf;
      env->ReleaseStringUTFChars(s, utf);
    }
    env->DeleteLocalRef(s);
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return jsi::Value(jsi::String::createFromUtf8(rt, out));
}

// ElurBridge.uiWorkletStart(specJson) — ADR-0087/0088: mismo contrato que
// el bridge QuickJS. El contexto UI es QuickJS siempre (ElurUiWorklet) —
// este método solo reenvía el specJson al renderer; nada del payload
// toca el runtime Hermes. Con __src en el bundle la fuente llega aunque
// fn.toString() no exista en este motor.
static jsi::Value js_elur_ui_worklet_start(jsi::Runtime &rt,
                                           const jsi::Value &thisVal,
                                           const jsi::Value *args,
                                           size_t count) {
  if (count < 1 || !args[0].isString())
    return jsi::Value::undefined();
  std::string spec = args[0].asString(rt).utf8(rt);
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid =
      env->GetMethodID(cls, "uiWorkletStart", "(Ljava/lang/String;)V");
  if (mid) {
    jstring js = env->NewStringUTF(spec.c_str());
    env->CallVoidMethod(g_renderer, mid, js);
    env->DeleteLocalRef(js);
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return jsi::Value::undefined();
}

// ElurBridge.uiWorkletCancel(id) — cancela el driver UI del worklet.
static jsi::Value js_elur_ui_worklet_cancel(jsi::Runtime &rt,
                                            const jsi::Value &thisVal,
                                            const jsi::Value *args,
                                            size_t count) {
  if (count < 1 || !args[0].isString())
    return jsi::Value::undefined();
  std::string id = args[0].asString(rt).utf8(rt);
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid =
      env->GetMethodID(cls, "uiWorkletCancel", "(Ljava/lang/String;)V");
  if (mid) {
    jstring ji = env->NewStringUTF(id.c_str());
    env->CallVoidMethod(g_renderer, mid, ji);
    env->DeleteLocalRef(ji);
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return jsi::Value::undefined();
}

// ElurBridge.uiWorkletSyncSignal(name, v) — write de signal del contexto
// principal propagado al espejo UI.
static jsi::Value js_elur_ui_worklet_sync(jsi::Runtime &rt,
                                          const jsi::Value &thisVal,
                                          const jsi::Value *args,
                                          size_t count) {
  if (count < 2 || !args[0].isString() || !args[1].isNumber())
    return jsi::Value::undefined();
  std::string name = args[0].asString(rt).utf8(rt);
  double v = args[1].asNumber();
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid =
      env->GetMethodID(cls, "uiWorkletSyncSignal", "(Ljava/lang/String;D)V");
  if (mid) {
    jstring jn = env->NewStringUTF(name.c_str());
    env->CallVoidMethod(g_renderer, mid, jn, v);
    env->DeleteLocalRef(jn);
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return jsi::Value::undefined();
}

// ElurBridge.uiWorkletReset() — teardown de sesión del contexto UI.
static jsi::Value js_elur_ui_worklet_reset(jsi::Runtime &rt,
                                           const jsi::Value &thisVal,
                                           const jsi::Value *args,
                                           size_t count) {
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "uiWorkletReset", "()V");
  if (mid)
    env->CallVoidMethod(g_renderer, mid);
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return jsi::Value::undefined();
}

// ElurBridge.callCommand(callId, module, command, argsJson) — ADR-0043/0051:
// mismo contrato que el bridge QuickJS — respuesta async por
// __elur_module_result.
static jsi::Value js_elur_call_command(jsi::Runtime &rt,
                                       const jsi::Value &thisVal,
                                       const jsi::Value *args, size_t count) {
  if (count < 4)
    return jsi::Value::undefined();
  int32_t call_id = static_cast<int32_t>(args[0].asNumber());
  std::string mod = args[1].asString(rt).utf8(rt);
  std::string cmd = args[2].asString(rt).utf8(rt);
  std::string jargs = args[3].asString(rt).utf8(rt);
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(
      cls, "callCommand",
      "(ILjava/lang/String;Ljava/lang/String;Ljava/lang/String;)V");
  if (mid) {
    jstring jm = env->NewStringUTF(mod.c_str());
    jstring jc = env->NewStringUTF(cmd.c_str());
    jstring ja = env->NewStringUTF(jargs.c_str());
    env->CallVoidMethod(g_renderer, mid, call_id, jm, jc, ja);
    env->DeleteLocalRef(jm);
    env->DeleteLocalRef(jc);
    env->DeleteLocalRef(ja);
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return jsi::Value::undefined();
}

// ElurBridge.cancelCommand(callId) — cancelación cooperativa.
static jsi::Value js_elur_cancel_command(jsi::Runtime &rt,
                                         const jsi::Value &thisVal,
                                         const jsi::Value *args, size_t count) {
  if (count < 1)
    return jsi::Value::undefined();
  int32_t call_id = static_cast<int32_t>(args[0].asNumber());
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "cancelCommand", "(I)V");
  if (mid)
    env->CallVoidMethod(g_renderer, mid, call_id);
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return jsi::Value::undefined();
}

// ElurBridge.reportError(kind, json) — ADR-0191: canal acotado de
// errores de producción → ring de ElurMetrics + logcat.
static jsi::Value js_elur_report_error(jsi::Runtime &rt,
                                       const jsi::Value &thisVal,
                                       const jsi::Value *args, size_t count) {
  if (count < 2 || !g_renderer || !g_jvm)
    return jsi::Value::undefined();
  std::string kind = args[0].asString(rt).utf8(rt);
  std::string json = args[1].asString(rt).utf8(rt);
  bool attached;
  JNIEnv *env = get_env(attached);
  jclass cls = env->GetObjectClass(g_renderer);
  jmethodID mid = env->GetMethodID(cls, "reportError",
                                   "(Ljava/lang/String;Ljava/lang/String;)V");
  if (mid) {
    jstring jk = env->NewStringUTF(kind.c_str());
    jstring jj = env->NewStringUTF(json.c_str());
    env->CallVoidMethod(g_renderer, mid, jk, jj);
    env->DeleteLocalRef(jk);
    env->DeleteLocalRef(jj);
    if (env->ExceptionCheck())
      env->ExceptionClear();
  }
  env->DeleteLocalRef(cls);
  if (attached)
    g_jvm->DetachCurrentThread();
  return jsi::Value::undefined();
}

// setImmediate(fn) — encola; se ejecuta en drain_jobs() tras la entrada JNI
static jsi::Value js_set_immediate(jsi::Runtime &rt, const jsi::Value &thisVal,
                                   const jsi::Value *args, size_t count) {
  if (count < 1 || !args[0].isObject() ||
      !args[0].asObject(rt).isFunction(rt)) {
    throw jsi::JSError(rt, "setImmediate expected a function");
  }
  g_pending_jobs.emplace_back(rt, args[0]);
  return jsi::Value::undefined();
}

static void drain_jobs() {
  if (!g_runtime)
    return;
  auto &rt = *g_runtime;
  while (!g_pending_jobs.empty()) {
    auto jobs = std::move(g_pending_jobs);
    g_pending_jobs.clear();
    for (auto &job : jobs) {
      try {
        job.asObject(rt).asFunction(rt).call(rt);
      } catch (const jsi::JSError &e) {
        LOGE("Job error: %s", e.getMessage().c_str());
      } catch (const std::exception &e) {
        LOGE("Job error: %s", e.what());
      }
    }
  }
}

static bool evalSource(jsi::Runtime &rt, const char *source, size_t length,
                       const char *filename, const char *label) {
  double t0 = now_ms();
  try {
    auto buf = std::make_unique<jsi::StringBuffer>(std::string(source, length));
    rt.evaluateJavaScript(std::move(buf), filename);
    LOGI("[perf] %s eval: %.2f ms (%zu bytes)", label, now_ms() - t0, length);
    return true;
  } catch (const jsi::JSError &e) {
    LOGE("%s evaluation error: %s", label, e.getMessage().c_str());
    return false;
  } catch (const std::exception &e) {
    LOGE("%s error: %s", label, e.what());
    return false;
  }
}

// evalBytecode: Hermes detecta HBC por el magic 0xC61FBC03 al inicio del
// buffer — mismo camino que source, sin parseo. Versión debe matchear el
// runtime (HBC 99, ADR-0016) o aborta en BCProvider.
static bool evalBytecode(jsi::Runtime &rt, const uint8_t *data, size_t length,
                         const char *filename, const char *label) {
  double t0 = now_ms();
  try {
    auto buf = std::make_unique<jsi::StringBuffer>(
        std::string(reinterpret_cast<const char *>(data), length));
    rt.evaluateJavaScript(std::move(buf), filename);
    LOGI("[perf] %s hbc-eval: %.2f ms (%zu bytes)", label, now_ms() - t0,
         length);
    return true;
  } catch (const jsi::JSError &e) {
    LOGE("%s bytecode error: %s", label, e.getMessage().c_str());
    return false;
  } catch (const std::exception &e) {
    LOGE("%s bytecode error: %s", label, e.what());
    return false;
  }
}

static void register_host_objects(jsi::Runtime &rt) {
  auto console = jsi::Object(rt);
  console.setProperty(
      rt, "log",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "log"), 1, js_console_log));
  console.setProperty(
      rt, "warn",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "warn"), 1, js_console_warn));
  console.setProperty(
      rt, "error",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "error"), 1, js_console_error));
  rt.global().setProperty(rt, "console", console);
  // ADR-0198: CSPRNG síncrono para WinterTC (crypto.getRandomValues).
  rt.global().setProperty(
      rt, "__elurRandom",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "__elurRandom"), 1,
          js_elur_random));

  auto elurBridge = jsi::Object(rt);
  elurBridge.setProperty(
      rt, "flush",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "flush"), 1, js_elur_flush));
  elurBridge.setProperty(rt, "flushBinary",
                         jsi::Function::createFromHostFunction(
                             rt, jsi::PropNameID::forAscii(rt, "flushBinary"),
                             1, js_elur_flush_binary));
  elurBridge.setProperty(
      rt, "flushOps",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "flushOps"), 2, js_elur_flush_ops));
  elurBridge.setProperty(rt, "encodeOps",
                         jsi::Function::createFromHostFunction(
                             rt, jsi::PropNameID::forAscii(rt, "encodeOps"), 2,
                             js_elur_encode_ops));
  elurBridge.setProperty(rt, "requestFrame",
                         jsi::Function::createFromHostFunction(
                             rt, jsi::PropNameID::forAscii(rt, "requestFrame"),
                             0, js_elur_request_frame));
  elurBridge.setProperty(
      rt, "setTimer",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "setTimer"), 2, js_elur_set_timer));
  elurBridge.setProperty(rt, "clearTimer",
                         jsi::Function::createFromHostFunction(
                             rt, jsi::PropNameID::forAscii(rt, "clearTimer"), 1,
                             js_elur_clear_timer));
  elurBridge.setProperty(
      rt, "openUrl",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "openUrl"), 1, js_elur_open_url));
  elurBridge.setProperty(rt, "colorScheme",
                         jsi::Function::createFromHostFunction(
                             rt, jsi::PropNameID::forAscii(rt, "colorScheme"),
                             0, js_elur_color_scheme));
  elurBridge.setProperty(
      rt, "debugNow",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "debugNow"), 0, js_elur_debug_now));
  elurBridge.setProperty(rt, "callCommand",
                         jsi::Function::createFromHostFunction(
                             rt, jsi::PropNameID::forAscii(rt, "callCommand"),
                             4, js_elur_call_command));
  elurBridge.setProperty(rt, "cancelCommand",
                         jsi::Function::createFromHostFunction(
                             rt, jsi::PropNameID::forAscii(rt, "cancelCommand"),
                             1, js_elur_cancel_command));
  // ADR-0191: canal de errores de producción (ring host + logcat).
  elurBridge.setProperty(rt, "reportError",
                         jsi::Function::createFromHostFunction(
                             rt, jsi::PropNameID::forAscii(rt, "reportError"),
                             2, js_elur_report_error));
  // ADR-0054: cap "native-list" declarada por el host (Kotlin decide).
  elurBridge.setProperty(
      rt, "supportsNativeList",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "supportsNativeList"), 0,
          js_supports_native_list));
  // ADR-0123: cap "skia" (libelur-skia.so presente).
  elurBridge.setProperty(rt, "supportsSkia",
                         jsi::Function::createFromHostFunction(
                             rt, jsi::PropNameID::forAscii(rt, "supportsSkia"),
                             0, js_supports_skia));
  // ADR-0194: cap "skia-tree" + descriptor de backend (Kotlin decide).
  elurBridge.setProperty(rt, "supportsSkiaTree",
                         jsi::Function::createFromHostFunction(
                             rt,
                             jsi::PropNameID::forAscii(rt, "supportsSkiaTree"),
                             0, js_supports_skia_tree));
  elurBridge.setProperty(rt, "skiaBackend",
                         jsi::Function::createFromHostFunction(
                             rt, jsi::PropNameID::forAscii(rt, "skiaBackend"),
                             0, js_skia_backend));
  // ADR-0087: cap "ui-worklet" — los métodos declarados bastan para que el
  // backend instale el UiThreadRunner (detección por presencia). El contexto
  // UI es QuickJS y los resultados vuelven por __elur_uiwk (callHandlerWith-
  // String) — path ya compartido entre engines.
  elurBridge.setProperty(rt, "uiWorkletStart",
                         jsi::Function::createFromHostFunction(
                             rt,
                             jsi::PropNameID::forAscii(rt, "uiWorkletStart"), 1,
                             js_elur_ui_worklet_start));
  elurBridge.setProperty(rt, "uiWorkletCancel",
                         jsi::Function::createFromHostFunction(
                             rt,
                             jsi::PropNameID::forAscii(rt, "uiWorkletCancel"),
                             1, js_elur_ui_worklet_cancel));
  elurBridge.setProperty(
      rt, "uiWorkletSyncSignal",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "uiWorkletSyncSignal"), 2,
          js_elur_ui_worklet_sync));
  elurBridge.setProperty(rt, "uiWorkletReset",
                         jsi::Function::createFromHostFunction(
                             rt,
                             jsi::PropNameID::forAscii(rt, "uiWorkletReset"), 0,
                             js_elur_ui_worklet_reset));
  // ADR-0044/0172: el host declara motor, plataforma y la versión de
  // superficie que implementa — el runtime JS no los infiere.
  elurBridge.setProperty(rt, "engine",
                         jsi::String::createFromAscii(rt, "hermes"));
  elurBridge.setProperty(rt, "platform",
                         jsi::String::createFromAscii(rt, "android"));
  // ADR-0187 — ejecutor `js` (JsThread) distinto del `ui` (main):
  // perfil D.
  elurBridge.setProperty(rt, "threadModel",
                         jsi::String::createFromAscii(rt, "D"));
  elurBridge.setProperty(rt, "bridgeAbi", 1);
  rt.global().setProperty(rt, "ElurBridge", elurBridge);
  rt.global().setProperty(rt, "setImmediate",
                          jsi::Function::createFromHostFunction(
                              rt, jsi::PropNameID::forAscii(rt, "setImmediate"),
                              1, js_set_immediate));

  // CESM (ADR-0055): ElurSharedMemory.attach disponible; gate opt-in.
  g_cesm.setCapabilityGate(cesmGate, nullptr);
  elur::cesm::hermes_adapter::installElurSharedMemory(rt, g_cesm, "main");
}

// Teardown del runtime vivo — compartido por nativeDestroy y el init
// defensivo: dos MainActivity pueden coexistir (segunda task) y comparten
// estos globals del .so; init sobre un runtime vivo pisaría g_runtime.
static void teardown_runtime(JNIEnv *env) {
  g_runtime.reset();
  // Attach UI fuera antes que el registry — el Region* del contexto
  // UI queda inválido con la sesión (nativeReset lo despeja).
  g_cesm_ui_attached.clear();
  g_cesm.clear(); // frontera de sesión
  elur::yogaReset();
  if (g_renderer) {
    env->DeleteGlobalRef(g_renderer);
    g_renderer = nullptr;
  }
}

static bool init_runtime(JNIEnv *env, jobject renderer) {
  if (g_runtime || g_renderer) {
    LOGW("init_runtime con runtime vivo — teardown de la sesión anterior");
    teardown_runtime(env);
  }
  env->GetJavaVM(&g_jvm);
  g_renderer = env->NewGlobalRef(renderer);
  elur::yogaInit(g_jvm, g_renderer);

  // CONTRATO (eval de source): Hermes trata let/const como var salvo que el
  // runtime lleve ES6BlockScoping (upstream: issues facebook/hermes#575,
  // #707, #1550). Sin él, un closure sobre variable de loop captura el valor
  // final (for-of/for-in/for(let) no crean binding por iteración) — los
  // bundles dev custom se evalúan como source y necesitan la semántica real.
  // Los .hbc traen su propio compileFlags (HBC.cpp) y no se ven afectados.
  auto config = ::hermes::vm::RuntimeConfig().rebuild();
  config.withES6BlockScoping(true);
  g_runtime = facebook::hermes::makeHermesRuntime(config.build());
  if (!g_runtime) {
    LOGE("Failed to create HermesRuntime");
    return false;
  }
  register_host_objects(*g_runtime);
  // ADR-0191 — tracker de rechazos sin handler (paridad con el tracker
  // nativo de QuickJS): onUnhandled reporta por ElurBridge.reportError.
  // El setTimeout interno del tracker resuelve tardío — el backend lo
  // instala al cargar signals, antes de cualquier rechazo de la app.
  static const char *kRejectionTracker =
      "try{HermesInternal.enablePromiseRejectionTracker({allRejections:true,"
      "onUnhandled:function(id,e){try{ElurBridge.reportError("
      "'unhandled-rejection',JSON.stringify({i:id,"
      "m:String((e&&e.stack)||e).slice(0,500)}))}catch(_){}},"
      "onHandled:function(){}})}catch(_){}";
  try {
    g_runtime->evaluateJavaScript(
        std::make_shared<jsi::StringBuffer>(kRejectionTracker),
        "rejection-tracker.js");
  } catch (const std::exception &e) {
    LOGW("rejection tracker no instalado: %s", e.what());
  }
  return true;
}

// init(renderer, signalsSource, appSource)
// El bundle app (elurApp.js) ya incluye reconciler + ui + host + app.
// U11: devuelve ready/failed real — un eval fallido = JNI_FALSE.
extern "C" JNIEXPORT jboolean JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeInit(JNIEnv *env, jobject thiz,
                                                    jobject renderer,
                                                    jstring signalsSource,
                                                    jstring appSource) {
  LOGI("ElurBridgeHermes init (source)");
  if (!init_runtime(env, renderer))
    return JNI_FALSE;
  auto &rt = *g_runtime;
  bool ok = true;

  const char *sig_src = env->GetStringUTFChars(signalsSource, nullptr);
  ok = evalSource(rt, sig_src, strlen(sig_src), "elurSignals.js",
                  "elurSignals") &&
       ok;
  env->ReleaseStringUTFChars(signalsSource, sig_src);

  const char *app_src = env->GetStringUTFChars(appSource, nullptr);
  double t0 = now_ms();
  ok = evalSource(rt, app_src, strlen(app_src), "elurApp.js", "elurApp") && ok;
  LOGI("[perf] total app init: %.2f ms", now_ms() - t0);
  env->ReleaseStringUTFChars(appSource, app_src);
  drain_jobs();
  return ok ? JNI_TRUE : JNI_FALSE;
}

// initBytecode(renderer, signalsBc, appBc) — camino .hbc (HBC 99, ADR-0016)
extern "C" JNIEXPORT jboolean JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeInitBytecode(
    JNIEnv *env, jobject thiz, jobject renderer, jbyteArray signalsBc,
    jbyteArray appBc) {
  LOGI("ElurBridgeHermes init (hbc)");
  if (!init_runtime(env, renderer))
    return JNI_FALSE;
  auto &rt = *g_runtime;
  bool ok = true;

  jbyte *sig_data = env->GetByteArrayElements(signalsBc, nullptr);
  jsize sig_len = env->GetArrayLength(signalsBc);
  ok = evalBytecode(rt, reinterpret_cast<uint8_t *>(sig_data), sig_len,
                    "elurSignals.hbc", "elurSignals") &&
       ok;
  env->ReleaseByteArrayElements(signalsBc, sig_data, JNI_ABORT);

  jbyte *app_data = env->GetByteArrayElements(appBc, nullptr);
  jsize app_len = env->GetArrayLength(appBc);
  double t0 = now_ms();
  ok = evalBytecode(rt, reinterpret_cast<uint8_t *>(app_data), app_len,
                    "elurApp.hbc", "elurApp") &&
       ok;
  LOGI("[perf] total app init: %.2f ms", now_ms() - t0);
  env->ReleaseByteArrayElements(appBc, app_data, JNI_ABORT);
  drain_jobs();
  return ok ? JNI_TRUE : JNI_FALSE;
}

// jstring → jsi::String vía UTF-16 nativo: GetStringUTFChars devuelve
// Modified UTF-8 y createFromAscii interpreta cada byte como un char —
// cualquier no-ASCII (é, €, emoji) llegaba corrupto a JS (é → "Ã©").
static jsi::String jstr_to_jsi(jsi::Runtime &rt, JNIEnv *env, jstring s) {
  const jchar *chars = env->GetStringChars(s, nullptr);
  jsize len = env->GetStringLength(s);
  jsi::String out = jsi::String::createFromUtf16(
      rt, reinterpret_cast<const char16_t *>(chars), len);
  env->ReleaseStringChars(s, chars);
  return out;
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeCallHandler(JNIEnv *env,
                                                           jobject thiz,
                                                           jstring name) {
  if (!g_runtime)
    return;
  auto &rt = *g_runtime;
  try {
    auto call_fn = rt.global().getProperty(rt, "__elurCallHandler");
    if (call_fn.isObject() && call_fn.asObject(rt).isFunction(rt)) {
      call_fn.asObject(rt).asFunction(rt).call(rt,
                                               {jstr_to_jsi(rt, env, name)});
    }
  } catch (const jsi::JSError &e) {
    LOGE("Handler error: %s", e.getMessage().c_str());
  } catch (const std::exception &e) {
    LOGE("Handler error: %s", e.what());
  }

  drain_jobs();
  g_pending_flush = true;
  g_flush_count++;
  if (g_gc_enabled && g_flush_count % 60 == 0) {
    try {
      auto hermesInternal = rt.global().getProperty(rt, "HermesInternal");
      if (hermesInternal.isObject()) {
        auto gcFn =
            hermesInternal.asObject(rt).getProperty(rt, "collectGarbage");
        if (gcFn.isObject() && gcFn.asObject(rt).isFunction(rt)) {
          gcFn.asObject(rt).asFunction(rt).call(rt);
          g_gc_runs++;
        }
      }
    } catch (...) {
    }
  }
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeCallHandlerWithString(
    JNIEnv *env, jobject thiz, jstring name, jstring value) {
  if (!g_runtime)
    return;
  auto &rt = *g_runtime;
  try {
    auto call_fn = rt.global().getProperty(rt, "__elurCallHandlerWithString");
    if (call_fn.isObject() && call_fn.asObject(rt).isFunction(rt)) {
      call_fn.asObject(rt).asFunction(rt).call(
          rt, {jstr_to_jsi(rt, env, name), jstr_to_jsi(rt, env, value)});
    }
  } catch (const jsi::JSError &e) {
    LOGE("Handler error: %s", e.getMessage().c_str());
  } catch (const std::exception &e) {
    LOGE("Handler error: %s", e.what());
  }

  drain_jobs();
  g_pending_flush = true;
  g_flush_count++;
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeFlushPending(JNIEnv *env,
                                                            jobject thiz) {
  if (!g_runtime || !g_pending_flush)
    return;
  g_pending_flush = false;

  auto &rt = *g_runtime;
  try {
    auto flush_fn = rt.global().getProperty(rt, "__elurFlush");
    if (flush_fn.isObject() && flush_fn.asObject(rt).isFunction(rt)) {
      flush_fn.asObject(rt).asFunction(rt).call(rt);
    }
  } catch (const jsi::JSError &e) {
    LOGE("Flush error: %s", e.getMessage().c_str());
  } catch (const std::exception &e) {
    LOGE("Flush error: %s", e.what());
  }
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeFlush(JNIEnv *env,
                                                     jobject thiz) {
  if (!g_runtime)
    return;
  auto &rt = *g_runtime;
  try {
    auto flush_fn = rt.global().getProperty(rt, "__elurFlush");
    if (flush_fn.isObject() && flush_fn.asObject(rt).isFunction(rt)) {
      flush_fn.asObject(rt).asFunction(rt).call(rt);
    }
  } catch (const jsi::JSError &e) {
    LOGE("Flush error: %s", e.getMessage().c_str());
  } catch (const std::exception &e) {
    LOGE("Flush error: %s", e.what());
  }
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeSetGcEnabled(JNIEnv *env,
                                                            jobject thiz,
                                                            jboolean enabled) {
  g_gc_enabled = enabled;
  g_flush_count = 0;
  g_gc_runs = 0;
}

// P1-TREE: Kotlin reporta el viewport (px + density); layout se emite
// desde el módulo nativo cuando el árbol está dirty.
extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeSetViewport(JNIEnv *env,
                                                           jobject thiz,
                                                           jfloat w, jfloat h,
                                                           jfloat density,
                                                           jboolean rtl) {
  elur::yogaSetViewport(w, h, density, rtl == JNI_TRUE);
}

// Re-medida post-apply — ver ElurBridge_nativeMarkLeavesDirty.
extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeMarkLeavesDirty(JNIEnv *env,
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
Java_com_elur_universal_ElurBridgeHermes_nativeYogaNodeCount(JNIEnv *,
                                                             jobject) {
  return (jint)elur::yogaNodeCount();
}

// ADR-0112: heap JS real — instrumentation().getHeapInfo() del runtime
// Hermes ("hermes_allocatedBytes"). SOLO JsThread. -1 sin runtime.
extern "C" JNIEXPORT jlong JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeJsHeapBytes(JNIEnv *, jobject) {
  if (!g_runtime)
    return -1;
  auto info = g_runtime->instrumentation().getHeapInfo(false);
  auto it = info.find("hermes_allocatedBytes");
  if (it != info.end())
    return (jlong)it->second;
  it = info.find("hermes_heapSize");
  return it != info.end() ? (jlong)it->second : -1;
}

// CESM JNI (ADR-0055): el host Kotlin crea regiones; JS adjunta por nombre.
extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeCesmSetEnabled(
    JNIEnv *, jobject, jboolean enabled) {
  g_cesm_enabled.store(enabled);
}

extern "C" JNIEXPORT jlong JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeCesmCreateRegion(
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
Java_com_elur_universal_ElurBridgeHermes_nativeCesmRelease(JNIEnv *, jobject,
                                                           jlong handle) {
  elur::cesm::Error err;
  return g_cesm.releaseRegion((elur::cesm::RegionHandle)handle, &err)
             ? JNI_TRUE
             : JNI_FALSE;
}

// ADR-0105 — ring de bytes SPSC.
extern "C" JNIEXPORT jlong JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeCesmCreateRing(
    JNIEnv *env, jobject, jstring name, jlong byteLength,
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

extern "C" JNIEXPORT jlong JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeCesmRingWrite(JNIEnv *env,
                                                             jobject,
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

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeCesmRingRead(JNIEnv *env,
                                                            jobject,
                                                            jlong handle,
                                                            jint n) {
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

// ADR-0106 — variantes por nombre para el codec binario (attach
// efímero, espejo del puente QuickJS).
extern "C" JNIEXPORT jlong JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeCesmRingWriteByName(
    JNIEnv *env, jobject, jstring name, jbyteArray bytes) {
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
Java_com_elur_universal_ElurBridgeHermes_nativeCesmRingReadByName(JNIEnv *env,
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
Java_com_elur_universal_ElurBridgeHermes_nativeCesmWriteAll(JNIEnv *env,
                                                            jobject,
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
// regiones workletSafe. El Region* es estable: lo retiene este mapa +
// el registry del core hasta cesmDetachUi / frontera de sesión.
extern "C" JNIEXPORT jlong JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeCesmAttachUi(JNIEnv *env,
                                                            jobject,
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
Java_com_elur_universal_ElurBridgeHermes_nativeCesmDetachUi(JNIEnv *env,
                                                            jobject,
                                                            jstring name) {
  const char *cname = env->GetStringUTFChars(name, nullptr);
  g_cesm_ui_attached.erase(cname);
  env->ReleaseStringUTFChars(name, cname);
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurBridgeHermes_nativeDestroy(JNIEnv *env,
                                                       jobject thiz) {
  LOGI("ElurBridgeHermes destroy");
  teardown_runtime(env);
}
