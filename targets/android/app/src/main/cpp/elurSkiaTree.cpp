// elurSkiaTree.cpp — glue Android del render-tree compartido
// (native/skia-tree, propuesta skia-renderer-arbol fase 4). La lib es
// opt-in (surface:"custom" → carril Skia); sin ella el host cae a
// Platform Views con warn — misma regla que libelur-skia (ADR-0123).
//
// Superficie: ANativeWindow raster (lock→SkSurface::Raster→unlockAndPost).
// El path GPU (EGL+Ganesh) es fase posterior sobre este mismo glue —
// la policy de backend se decide aquí, no en Kotlin.
//
// Unidades: todo el árbol trabaja en unidades lógicas (dp) — el rect
// Yoga del stream, el hit-test y la medida comparten el espacio; el
// canvas se escala por density en nativeRender. Kotlin convierte
// MotionEvent px→dp antes de cruzar.
//
// Medida: el espejo Yoga del bridge (elur-bridge.so) invoca
// measureNode/baselineNode del objeto renderer — Kotlin los reenvía a
// nativeMeasure/nativeBaseline sobre este árbol (misma semántica que
// el hook del espejo en Linux).

#include <android/log.h>
#include <android/native_window.h>
#include <android/native_window_jni.h>
#include <jni.h>
#include <string.h>

#include "include/core/SkFontScanner.h"
#include "include/core/SkSurface.h"
#include "include/ports/SkFontMgr_android.h"
#include "include/ports/SkFontMgr_directory.h"
#include "include/ports/SkFontScanner_FreeType.h"
#include <skia-tree/elur_skia_tree.h>

#define LOGI(...)                                                              \
  __android_log_print(ANDROID_LOG_INFO, "ElurSkiaTree", __VA_ARGS__)
#define LOGW(...)                                                              \
  __android_log_print(ANDROID_LOG_WARN, "ElurSkiaTree", __VA_ARGS__)

namespace {

elur::skia::SkiaTree g_tree;
ANativeWindow *g_win = nullptr;
int g_winW = 0, g_winH = 0;
float g_density = 1.0f;
bool g_dirty = true;

sk_sp<SkFontMgr> makeFontMgr() {
  // Fonts del sistema: resolución por familia + fallback de scripts.
  // La variante NDK (API 29+) queda detrás de SkFontMgr_New_Android —
  // minSdk 24 → la lectura de fonts.xml es la compatible aquí. El
  // scanner no admite nullptr (fScanner se dereferencia al escanear
  // las familias) — FreeType es el único enlazado en este build.
  if (auto mgr = SkFontMgr_New_Android(nullptr, SkFontScanner_Make_FreeType()))
    return mgr;
  if (auto mgr = SkFontMgr_New_Custom_Directory("/system/fonts/"))
    return mgr;
  LOGW("fontmgr: sin fuentes de sistema — texto degradado");
  return SkFontMgr::RefEmpty();
}

} // namespace

extern "C" {

JNIEXPORT void JNICALL Java_com_elur_universal_ElurSkiaTreeRenderer_nativeInit(
    JNIEnv *, jclass, jfloat density) {
  g_density = density > 0 ? density : 1.0f;
  g_tree.setFontMgr(makeFontMgr());
  g_dirty = true;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeSetSurface(JNIEnv *env,
                                                              jclass,
                                                              jobject surface,
                                                              jint w, jint h) {
  if (g_win)
    ANativeWindow_release(g_win);
  g_win = surface ? ANativeWindow_fromSurface(env, surface) : nullptr;
  g_winW = w;
  g_winH = h;
  g_dirty = true;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeReleaseSurface(JNIEnv *,
                                                                  jclass) {
  if (g_win) {
    ANativeWindow_release(g_win);
    g_win = nullptr;
  }
  g_winW = g_winH = 0;
}

// ── ops del DL (ya decodificadas en Kotlin — mismo vocabulario) ────

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeCreateNode(JNIEnv *env,
                                                              jclass, jint id,
                                                              jstring type) {
  const char *t = env->GetStringUTFChars(type, nullptr);
  g_tree.createNode(id, t ? t : "");
  if (t)
    env->ReleaseStringUTFChars(type, t);
  g_dirty = true;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeUpdateText(JNIEnv *env,
                                                              jclass, jint id,
                                                              jstring value) {
  const char *v = env->GetStringUTFChars(value, nullptr);
  g_tree.updateText(id, v ? v : "");
  if (v)
    env->ReleaseStringUTFChars(value, v);
  g_dirty = true;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeUpdateStyle(
    JNIEnv *env, jclass, jint id, jobjectArray keys, jbooleanArray isNum,
    jdoubleArray nums, jobjectArray strs) {
  jsize n = env->GetArrayLength(keys);
  jboolean *numFlags = env->GetBooleanArrayElements(isNum, nullptr);
  jdouble *numVals = env->GetDoubleArrayElements(nums, nullptr);
  for (jsize i = 0; i < n; i++) {
    auto key = (jstring)env->GetObjectArrayElement(keys, i);
    auto str = (jstring)env->GetObjectArrayElement(strs, i);
    const char *k = key ? env->GetStringUTFChars(key, nullptr) : nullptr;
    const char *s = str ? env->GetStringUTFChars(str, nullptr) : nullptr;
    g_tree.setStyle(id, k ? k : "", numFlags[i] ? true : false, numVals[i],
                    s ? s : "");
    if (k)
      env->ReleaseStringUTFChars(key, k);
    if (s)
      env->ReleaseStringUTFChars(str, s);
    if (key)
      env->DeleteLocalRef(key);
    if (str)
      env->DeleteLocalRef(str);
  }
  env->ReleaseDoubleArrayElements(nums, numVals, JNI_ABORT);
  env->ReleaseBooleanArrayElements(isNum, numFlags, JNI_ABORT);
  g_dirty = true;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeSetProp(JNIEnv *env, jclass,
                                                           jint id, jstring key,
                                                           jstring flat) {
  const char *k = env->GetStringUTFChars(key, nullptr);
  const char *v = flat ? env->GetStringUTFChars(flat, nullptr) : nullptr;
  g_tree.setProp(id, k ? k : "", v ? v : "");
  if (k)
    env->ReleaseStringUTFChars(key, k);
  if (v)
    env->ReleaseStringUTFChars(flat, v);
  g_dirty = true;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeInsertChild(JNIEnv *, jclass,
                                                               jint parent,
                                                               jint child,
                                                               jint index) {
  g_tree.insertChild(parent, child, index);
  g_dirty = true;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeRemoveChild(JNIEnv *, jclass,
                                                               jint parent,
                                                               jint child) {
  g_tree.removeChild(parent, child);
  g_dirty = true;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeMoveChild(JNIEnv *, jclass,
                                                             jint parent,
                                                             jint child,
                                                             jint index) {
  g_tree.moveChild(parent, child, index);
  g_dirty = true;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeDeleteNode(JNIEnv *, jclass,
                                                              jint id) {
  g_tree.deleteNode(id);
  g_dirty = true;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeAttachEvent(
    JNIEnv *env, jclass, jint id, jstring event, jstring handler,
    jboolean continuous, jstring payload) {
  const char *e = env->GetStringUTFChars(event, nullptr);
  const char *h = env->GetStringUTFChars(handler, nullptr);
  const char *p = payload ? env->GetStringUTFChars(payload, nullptr) : nullptr;
  g_tree.attachEvent(id, e ? e : "", h ? h : "", continuous, p ? p : "");
  if (e)
    env->ReleaseStringUTFChars(event, e);
  if (h)
    env->ReleaseStringUTFChars(handler, h);
  if (p)
    env->ReleaseStringUTFChars(payload, p);
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeDetachEvent(JNIEnv *env,
                                                               jclass, jint id,
                                                               jstring event) {
  const char *e = env->GetStringUTFChars(event, nullptr);
  g_tree.detachEvent(id, e ? e : "");
  if (e)
    env->ReleaseStringUTFChars(event, e);
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeResetNode(JNIEnv *, jclass,
                                                             jint id) {
  g_tree.resetNode(id);
  g_dirty = true;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeLayout(JNIEnv *, jclass,
                                                          jint id, jfloat x,
                                                          jfloat y, jfloat w,
                                                          jfloat h) {
  g_tree.setRect(id, x, y, w, h);
  g_dirty = true;
}

// ── medida (vtable del espejo Yoga — misma semántica Linux) ────────
// Contrato del carril views: el espejo llama measureNode con w/h en PX
// (multiplicadas por g_density del lado C++ del bridge) y desempaqueta
// (px<<32 | px) dividiendo por density. El árbol trabaja en dp — se
// convierte en la frontera.
JNIEXPORT jlong JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeMeasure(
    JNIEnv *, jclass, jint id, jfloat wPx, jint wMode, jfloat hPx, jint hMode) {
  float ow = 0, oh = 0;
  g_tree.measure(id, wPx / g_density, wMode, hPx / g_density, hMode, ow, oh);
  int32_t wi = (int32_t)lroundf(ow * g_density);
  int32_t hi = (int32_t)lroundf(oh * g_density);
  return ((jlong)(uint32_t)wi << 32) | (uint32_t)hi;
}

JNIEXPORT jfloat JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeBaseline(JNIEnv *, jclass,
                                                            jint id, jfloat wPx,
                                                            jfloat hPx) {
  return g_tree.baseline(id, wPx / g_density, hPx / g_density) * g_density;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeSetFontScale(JNIEnv *,
                                                                jclass,
                                                                jfloat s) {
  g_tree.setFontScale(s);
  g_dirty = true;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeSetRtl(JNIEnv *, jclass,
                                                          jboolean rtl) {
  g_tree.setRtl(rtl);
  g_dirty = true;
}

// ── input (coordenadas en unidades lógicas — Kotlin divide por density) ─

JNIEXPORT jint JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeHitTest(JNIEnv *env, jclass,
                                                           jfloat x, jfloat y,
                                                           jstring event) {
  const char *e = env->GetStringUTFChars(event, nullptr);
  int r = g_tree.hitTest(x, y, e ? e : "");
  if (e)
    env->ReleaseStringUTFChars(event, e);
  return r;
}

JNIEXPORT jint JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeNodeAt(JNIEnv *, jclass,
                                                          jfloat x, jfloat y) {
  return g_tree.nodeAt(x, y);
}

JNIEXPORT jint JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeScrollableAt(JNIEnv *,
                                                                jclass,
                                                                jfloat x,
                                                                jfloat y) {
  return g_tree.scrollableAt(x, y);
}

JNIEXPORT jboolean JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeScrollBy(JNIEnv *, jclass,
                                                            jint id, jfloat dx,
                                                            jfloat dy) {
  bool moved = g_tree.scrollBy(id, dx, dy);
  if (moved)
    g_dirty = true;
  return moved;
}

JNIEXPORT jfloat JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeMaxScrollY(JNIEnv *, jclass,
                                                              jint id) {
  return g_tree.maxScrollY(id);
}

JNIEXPORT jfloat JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeScrollY(JNIEnv *, jclass,
                                                           jint id) {
  auto it = g_tree.nodes.find(id);
  return it != g_tree.nodes.end() ? it->second.scrollY : 0.f;
}

JNIEXPORT jfloat JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeNodeH(JNIEnv *, jclass,
                                                         jint id) {
  auto it = g_tree.nodes.find(id);
  return it != g_tree.nodes.end() ? it->second.rh : 0.f;
}

JNIEXPORT jfloat JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeLocalX(JNIEnv *, jclass,
                                                          jint id,
                                                          jfloat absX) {
  float lx = 0, ly = 0;
  g_tree.pointInNode(id, absX, 0.f, lx, ly);
  return lx;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeSetFocused(JNIEnv *, jclass,
                                                              jint id) {
  g_tree.focusedId = id;
  g_dirty = true;
}

JNIEXPORT jboolean JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeSwitchToggle(JNIEnv *,
                                                                jclass,
                                                                jint id) {
  bool v = g_tree.switchToggle(id);
  g_dirty = true;
  return v;
}

JNIEXPORT jfloat JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeSliderSetAt(JNIEnv *, jclass,
                                                               jint id,
                                                               jfloat localX) {
  float v = g_tree.sliderSetAt(id, localX);
  g_dirty = true;
  return v;
}

// Datos del nodo para el envelope de eventos (handler + payload +
// tipo — el glue arma el envelope, el árbol guarda lo mínimo).
JNIEXPORT jstring JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeEventInfo(JNIEnv *env,
                                                             jclass, jint id,
                                                             jstring event) {
  const char *e = env->GetStringUTFChars(event, nullptr);
  std::string out;
  auto it = g_tree.nodes.find(id);
  if (it != g_tree.nodes.end()) {
    auto b = it->second.events.find(e ? e : "");
    if (b != it->second.events.end()) {
      // handler\tpayload — el tabulador no existe en los valores.
      out = b->second.handler + "\t" + b->second.payload;
    }
  }
  if (e)
    env->ReleaseStringUTFChars(event, e);
  return env->NewStringUTF(out.c_str());
}

JNIEXPORT jstring JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeNodeType(JNIEnv *env, jclass,
                                                            jint id) {
  auto it = g_tree.nodes.find(id);
  return env->NewStringUTF(it != g_tree.nodes.end() ? it->second.type.c_str()
                                                    : "");
}

// ── render ────────────────────────────────────────────────────────

JNIEXPORT jboolean JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeRender(JNIEnv *, jclass) {
  if (!g_win || g_winW <= 0 || g_winH <= 0)
    return JNI_FALSE;
  if (!g_dirty)
    return JNI_FALSE;

  ANativeWindow_Buffer buf;
  if (ANativeWindow_lock(g_win, &buf, nullptr) != 0) {
    LOGW("render: ANativeWindow_lock falló");
    return JNI_FALSE;
  }
  // ARGB_8888/RGBA_8888 según el format del buffer — stride en
  // PÍXELES (contrato ANativeWindow_Buffer), rowBytes = stride*bpp.
  SkImageInfo info;
  int bpp;
  if (buf.format == WINDOW_FORMAT_RGB_565) {
    info = SkImageInfo::Make(buf.width, buf.height, kRGB_565_SkColorType,
                             kOpaque_SkAlphaType);
    bpp = 2;
  } else {
    info = SkImageInfo::MakeN32Premul(buf.width, buf.height);
    bpp = 4;
  }
  auto surface =
      SkSurfaces::WrapPixels(info, buf.bits, (size_t)buf.stride * bpp);
  if (surface) {
    SkCanvas &canvas = *surface->getCanvas();
    canvas.save();
    canvas.scale(g_density, g_density);
    canvas.clear(SK_ColorWHITE);
    g_tree.paint(canvas);
    canvas.restore();
  }
  ANativeWindow_unlockAndPost(g_win);
  g_dirty = false;
  return JNI_TRUE;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeInvalidate(JNIEnv *,
                                                              jclass) {
  g_dirty = true;
}

JNIEXPORT void JNICALL
Java_com_elur_universal_ElurSkiaTreeRenderer_nativeShutdown(JNIEnv *, jclass) {
  g_tree = elur::skia::SkiaTree();
  if (g_win) {
    ANativeWindow_release(g_win);
    g_win = nullptr;
  }
}

} // extern "C"
