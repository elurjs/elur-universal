// elurUiWorklet.cpp — segundo contexto QuickJS-ng en el hilo de UI
// (R6.2 / ADR-0087). Todo el estado de este archivo es thread-confined:
// solo se toca desde el hilo de UI vía los posts de ElurUiWorklet.kt —
// no hay locks porque jamás cruza al JsThread (el bridge principal lo
// tiene vedado).
//
// División:
//   C++   — runtime/context + natives __uiwkGet/__uiwkSet/__uiwkBind +
//           applyProp JNI (write compositor directo al View)
//   JS    — prelude embebido: parsea specs, re-evalúa wk.src con
//           proxies de signal, easing/timing idénticos a runner.ts,
//           tick loop, finals/cancel
//
// Signals: mapa plano nombre→valor (compartido entre worklets, igual
// que en el contexto principal donde la Signal es única). El write de
// un worklet propaga a los Views enlazados por `binds` sin pasar por
// Yoga ni por el bridge del JsThread.

#include "quickjs.h"
#include <android/log.h>
#include <cstring>
#include <jni.h>
#include <pthread.h>
#include <string>
#include <unordered_map>
#include <vector>

#define TAG "elur-uiwk"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)
#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, TAG, __VA_ARGS__)

static JavaVM *g_jvm = nullptr;
static JSRuntime *g_rt = nullptr;
static JSContext *g_ctx = nullptr;
static pthread_t g_ui_thread;
static jclass g_kls = nullptr;
static jmethodID g_apply_prop = nullptr;

// name → valor actual de signal (espejo UI del contexto principal)
static std::unordered_map<std::string, double> g_values;
// name → [(viewId, propKey)] — solo props compositor (whitelist JS)
static std::unordered_map<std::string,
                          std::vector<std::pair<int32_t, std::string>>>
    g_binds;

static JNIEnv *env() {
  JNIEnv *e = nullptr;
  g_jvm->GetEnv(reinterpret_cast<void **>(&e), JNI_VERSION_1_6);
  return e;
}

// ── Natives expuestos al prelude ────────────────────────────────────

static JSValue js_uiwk_get(JSContext *ctx, JSValueConst, int argc,
                           JSValueConst *argv) {
  if (argc < 1)
    return JS_NewFloat64(ctx, 0);
  const char *name = JS_ToCString(ctx, argv[0]);
  double v = 0;
  if (name) {
    auto it = g_values.find(name);
    if (it != g_values.end())
      v = it->second;
  }
  JS_FreeCString(ctx, name);
  return JS_NewFloat64(ctx, v);
}

// Telemetría R6.2: una línea cada 120 writes del worklet — con el hilo
// JS bloqueado, estas líneas demuestran en logcat que el contexto UI
// siguió produciendo (los timestamps se intercalan con el busy-wait).
static int g_set_count = 0;

static JSValue js_uiwk_set(JSContext *ctx, JSValueConst, int argc,
                           JSValueConst *argv) {
  if (argc < 2)
    return JS_UNDEFINED;
  const char *name = JS_ToCString(ctx, argv[0]);
  double v = 0;
  JS_ToFloat64(ctx, &v, argv[1]);
  if (!name)
    return JS_UNDEFINED;
  if (++g_set_count % 120 == 1) {
    LOGI("worklet write #%d %s=%.2f", g_set_count, name, v);
  }
  g_values[name] = v;
  auto it = g_binds.find(name);
  if (it != g_binds.end() && g_apply_prop) {
    JNIEnv *e = env();
    for (auto &b : it->second) {
      jstring k = e->NewStringUTF(b.second.c_str());
      e->CallStaticVoidMethod(g_kls, g_apply_prop, (jint)b.first, k,
                              (jdouble)v);
      e->DeleteLocalRef(k);
    }
  }
  JS_FreeCString(ctx, name);
  return JS_UNDEFINED;
}

static JSValue js_uiwk_bind(JSContext *ctx, JSValueConst, int argc,
                            JSValueConst *argv) {
  if (argc < 3)
    return JS_UNDEFINED;
  const char *name = JS_ToCString(ctx, argv[0]);
  int32_t viewId = 0;
  JS_ToInt32(ctx, &viewId, argv[1]);
  const char *key = JS_ToCString(ctx, argv[2]);
  if (name && key)
    g_binds[name].push_back({viewId, key});
  JS_FreeCString(ctx, name);
  JS_FreeCString(ctx, key);
  return JS_UNDEFINED;
}

// ── Prelude: eval, timing, easing — espejo de runner.ts ─────────────

// Timing/easing: espejo exacto de MainThreadRunner (runner.ts) — misma
// tabla de easing, iterations -1 = infinito, direction por nombre,
// delay reaplicado por iteración. La paridad visual exige que el mismo
// spec produzca el mismo eased-t en ambos runners.
static const char *PRELUDE = R"JS(
"use strict";
var __uiwkActive = {};
var __uiwkOrder = [];
var __uiwkEASE = {
  linear: function(t) { return t; },
  ease: function(t) { return t * t * (3 - 2 * t); },
  "ease-in": function(t) { return t * t; },
  "ease-out": function(t) { return 1 - (1 - t) * (1 - t); },
  "ease-in-out": function(t) {
    return t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
  }
};
var __uiwkProxy = function(name) {
  var o = {};
  Object.defineProperty(o, "value", {
    enumerable: true,
    get: function() { return __uiwkGet(name); },
    set: function(v) { __uiwkSet(name, v); }
  });
  return o;
};
var __uiwkFinals = function(e) {
  var f = {};
  for (var i = 0; i < e.caps.length; i++) f[e.caps[i].name] = __uiwkGet(e.caps[i].name);
  return { id: e.id, finals: f };
};
var __uiwkRemove = function(idx) {
  var id = __uiwkOrder[idx];
  var e = __uiwkActive[id];
  if (e) {
    if (e.kind === "scroll" && e.scroll) {
      var n = (__uiwkScrollSubs[e.scroll] || 1) - 1;
      if (n <= 0) delete __uiwkScrollSubs[e.scroll];
      else __uiwkScrollSubs[e.scroll] = n;
    }
    delete __uiwkActive[id];
  }
  __uiwkOrder.splice(idx, 1);
  return e;
};
// signal de scroll → nº de worklets kind:"scroll" suscritos. El feed
// nativo solo agenda frame si hay subs (scroll sin worklet = no-op).
var __uiwkScrollSubs = {};

this.__uiwkRegister = function(specJson) {
  var s;
  try { s = JSON.parse(specJson); } catch (e) { return JSON.stringify({ok:false}); }
  var locals = [];
  var caps = [];
  for (var local in s.capture) {
    locals.push(local + "=__uiwkProxy(" + JSON.stringify(s.capture[local]) + ")");
    caps.push({ local: local, name: s.capture[local] });
  }
  var i, j, nm, bs;
  for (i = 0; i < caps.length; i++) {
    nm = caps[i].name;
    if (s.values && s.values[nm] !== undefined) __uiwkSetSeed(nm, s.values[nm]);
    bs = s.binds ? s.binds[nm] : null;
    if (bs) for (j = 0; j < bs.length; j++) __uiwkBind(nm, bs[j][0], bs[j][1]);
  }
  // kind:"spring" — driver paramétrico sin src: la física la ejecuta
  // __uiwkTick (semi-implicit Euler idéntico a runner.ts). caps[0] es
  // la signal única del resorte.
  if (s.kind === "spring" && caps.length > 0) {
    var sp = s.spring || {};
    nm = caps[0].name;
    __uiwkActive[s.id] = {
      id: s.id, kind: "spring", caps: caps,
      x: (s.values && s.values[nm] !== undefined) ? s.values[nm] : 0,
      v: sp.velocity || 0,
      to: sp.to === undefined ? 0 : sp.to,
      k: sp.stiffness === undefined ? 170 : sp.stiffness,
      c: sp.damping === undefined ? 20 : sp.damping,
      m: sp.mass === undefined ? 1 : sp.mass,
      eps: sp.epsilon === undefined ? 0.01 : sp.epsilon,
      lastT: -1
    };
    __uiwkOrder.push(s.id);
    return JSON.stringify({ok:true});
  }
  var decl = "(function(){" + (locals.length ? "var " + locals.join(",") + ";" : "") +
             "return (" + s.src + ");})()";
  var fn;
  try { fn = eval(decl); } catch (e2) { return JSON.stringify({ok:false}); }
  if (typeof fn !== "function") return JSON.stringify({ok:false});
  // kind:"scroll" — driver continuo: el RecyclerView alimenta la signal
  // `s.scroll` ("__scroll_<listId>") directo desde onScrolled sin pasar
  // por el JsThread. El fn se re-evalúa con el offset en el tick donde
  // el signal cambió (dirty); nunca reporta done — vive hasta que el
  // nodo lista muere (cancel/reset).
  if (s.kind === "scroll" && s.scroll) {
    __uiwkActive[s.id] = {
      id: s.id, kind: "scroll", fn: fn, caps: caps,
      scroll: s.scroll, dirty: true
    };
    __uiwkOrder.push(s.id);
    __uiwkScrollSubs[s.scroll] = (__uiwkScrollSubs[s.scroll] || 0) + 1;
    return JSON.stringify({ok:true});
  }
  var tm = s.timing || {};
  __uiwkActive[s.id] = {
    id: s.id, fn: fn, caps: caps,
    t0: -1, iter: 0,
    duration: tm.duration === undefined ? 300 : tm.duration,
    delay: tm.delay || 0,
    iterations: tm.iterations === undefined ? 1 : tm.iterations,
    direction: tm.direction || "normal",
    ease: __uiwkEASE[tm.easing || "ease-out"] || __uiwkEASE["ease-out"]
  };
  __uiwkOrder.push(s.id);
  return JSON.stringify({ok:true});
};

this.__uiwkTick = function(now) {
  var fin = [], can = [];
  for (var i = __uiwkOrder.length - 1; i >= 0; i--) {
    var id = __uiwkOrder[i];
    var e = __uiwkActive[id];
    if (!e) { __uiwkOrder.splice(i, 1); continue; }
    // Scroll-driven: re-evalúa solo cuando el offset cambió. Una
    // excepción lo retira como cancelled — igual que los animate
    // (el contexto es compartido; un worklet no congela a los demás).
    if (e.kind === "scroll") {
      if (!e.dirty) continue;
      e.dirty = false;
      try { e.fn(__uiwkGet(e.scroll) || 0); }
      catch (es) { can.push(__uiwkFinals(__uiwkRemove(i))); }
      continue;
    }
    // Física del resorte — espejo de runner.ts spring(): dt del frame
    // real con clamp 64ms, semi-implicit Euler, reposo clava `to`.
    if (e.kind === "spring") {
      if (e.lastT < 0) { e.lastT = now; continue; }
      var dtms = now - e.lastT;
      e.lastT = now;
      if (dtms <= 0) continue;
      var dt = Math.min(dtms / 1000, 0.064);
      var f = -e.k * (e.x - e.to) - e.c * e.v;
      e.v += (f / e.m) * dt;
      e.x += e.v * dt;
      var settled = Math.abs(e.x - e.to) < e.eps && Math.abs(e.v) < e.eps;
      __uiwkSet(e.caps[0].name, settled ? e.to : e.x);
      if (settled) fin.push(__uiwkFinals(__uiwkRemove(i)));
      continue;
    }
    if (e.t0 < 0) e.t0 = now;
    var el = now - e.t0 - e.delay;
    if (el < 0) continue;
    var raw = Math.min(1, el / e.duration);
    var flip = e.direction === "reverse" ||
      ((e.direction === "alternate" || e.direction === "alternate-reverse") && e.iter % 2 === 1);
    var p = e.direction === "alternate-reverse" ? 1 - raw : raw;
    try { e.fn(e.ease(flip ? 1 - p : p)); }
    catch (err) { can.push(__uiwkFinals(__uiwkRemove(i))); continue; }
    if (!(raw < 1)) {
      if (e.iterations === -1 || e.iter + 1 < e.iterations) {
        e.iter++;
        e.t0 = now;
      } else {
        fin.push(__uiwkFinals(__uiwkRemove(i)));
      }
    }
  }
  return JSON.stringify({ finished: fin, cancelled: can });
};

this.__uiwkCancel = function(id) {
  var idx = __uiwkOrder.indexOf(id);
  if (idx < 0) return "{}";
  var e = __uiwkRemove(idx);
  // Los finals del punto de corte viajan al modelo — la vista quedó
  // donde el último write la dejó y el signal debe reflejarlo.
  return JSON.stringify(__uiwkFinals(e));
};
this.__uiwkReset = function() {
  var ids = [];
  for (var i = 0; i < __uiwkOrder.length; i++) ids.push(__uiwkOrder[i]);
  __uiwkActive = {};
  __uiwkOrder = [];
  __uiwkScrollSubs = {};
  __uiwkBindsClear();
  return JSON.stringify(ids);
};
// "Hay trabajo" ≠ "hay entradas": los scroll-worklets idle no cuentan —
// sin este gating el Choreographer repostearía por siempre (dreno de
// batería sin scroll). El feed nativo despierta el loop vía
// __uiwkSetExternal cuando marca un scroll dirty.
this.__uiwkHasActive = function() {
  for (var i = 0; i < __uiwkOrder.length; i++) {
    var e = __uiwkActive[__uiwkOrder[i]];
    if (!e) continue;
    if (e.kind !== "scroll" || e.dirty) return true;
  }
  return false;
};
// Sync externo (main→UI por watch, o el feed nativo de scroll). Marca
// dirty a los scroll-worklets suscritos y devuelve si hay dirty
// pendiente — Kotlin postea el frame solo cuando es true.
this.__uiwkSetExternal = function(name, v) {
  __uiwkSetSeed(name, v);
  var dirty = false;
  if (__uiwkScrollSubs[name]) {
    for (var i = 0; i < __uiwkOrder.length; i++) {
      var e = __uiwkActive[__uiwkOrder[i]];
      if (e && e.kind === "scroll" && e.scroll === name) {
        e.dirty = true; dirty = true;
      }
    }
  }
  return dirty;
};
)JS";

// __uiwkSetSeed — set sin propaga a views (sync desde el contexto
// principal: el bridge ya aplicó el valor por su camino normal).
static JSValue js_uiwk_set_seed(JSContext *ctx, JSValueConst, int argc,
                                JSValueConst *argv) {
  if (argc < 2)
    return JS_UNDEFINED;
  const char *name = JS_ToCString(ctx, argv[0]);
  double v = 0;
  JS_ToFloat64(ctx, &v, argv[1]);
  if (name)
    g_values[name] = v;
  JS_FreeCString(ctx, name);
  return JS_UNDEFINED;
}

static JSValue js_uiwk_binds_clear(JSContext *ctx, JSValueConst, int,
                                   JSValueConst *) {
  g_binds.clear();
  return JS_UNDEFINED;
}

static void ensure_ctx(JNIEnv *e) {
  if (g_ctx)
    return;
  g_ui_thread = pthread_self();
  g_rt = JS_NewRuntime();
  g_ctx = JS_NewContext(g_rt);
  JS_SetContextOpaque(g_ctx, nullptr);
  JSValue global = JS_GetGlobalObject(g_ctx);
  JS_SetPropertyStr(g_ctx, global, "__uiwkGet",
                    JS_NewCFunction(g_ctx, js_uiwk_get, "__uiwkGet", 1));
  JS_SetPropertyStr(g_ctx, global, "__uiwkSet",
                    JS_NewCFunction(g_ctx, js_uiwk_set, "__uiwkSet", 2));
  JS_SetPropertyStr(
      g_ctx, global, "__uiwkSetSeed",
      JS_NewCFunction(g_ctx, js_uiwk_set_seed, "__uiwkSetSeed", 2));
  JS_SetPropertyStr(g_ctx, global, "__uiwkBind",
                    JS_NewCFunction(g_ctx, js_uiwk_bind, "__uiwkBind", 3));
  JS_SetPropertyStr(
      g_ctx, global, "__uiwkBindsClear",
      JS_NewCFunction(g_ctx, js_uiwk_binds_clear, "__uiwkBindsClear", 0));
  JS_FreeValue(g_ctx, global);

  jclass local = e->FindClass("com/elur/universal/ElurUiWorklet");
  g_kls = (jclass)e->NewGlobalRef(local);
  e->DeleteLocalRef(local);
  g_apply_prop =
      e->GetStaticMethodID(g_kls, "applyProp", "(ILjava/lang/String;D)V");

  JSValue r =
      JS_Eval(g_ctx, PRELUDE, strlen(PRELUDE), "<uiwk>", JS_EVAL_TYPE_GLOBAL);
  if (JS_IsException(r)) {
    JSValue exc = JS_GetException(g_ctx);
    const char *err = JS_ToCString(g_ctx, exc);
    LOGE("prelude: %s", err ? err : "?");
    JS_FreeCString(g_ctx, err);
    JS_FreeValue(g_ctx, exc);
  }
  JS_FreeValue(g_ctx, r);
}

static bool on_ui_thread() {
  return pthread_equal(pthread_self(), g_ui_thread);
}

static JSValue call_prelude(const char *fn, int argc, JSValueConst *argv) {
  JSValue global = JS_GetGlobalObject(g_ctx);
  JSValue f = JS_GetPropertyStr(g_ctx, global, fn);
  JSValue r = JS_IsFunction(g_ctx, f) ? JS_Call(g_ctx, f, global, argc, argv)
                                      : JS_EXCEPTION;
  JS_FreeValue(g_ctx, f);
  JS_FreeValue(g_ctx, global);
  if (JS_IsException(r)) {
    JSValue exc = JS_GetException(g_ctx);
    const char *err = JS_ToCString(g_ctx, exc);
    LOGE("%s: %s", fn, err ? err : "?");
    JS_FreeCString(g_ctx, err);
    JS_FreeValue(g_ctx, exc);
  }
  return r;
}

static jstring call_json(JNIEnv *e, const char *fn, int argc,
                         JSValueConst *argv, const char *fallback) {
  JSValue r = call_prelude(fn, argc, argv);
  const char *s = JS_ToCString(g_ctx, r);
  jstring out = e->NewStringUTF(s ? s : fallback);
  JS_FreeCString(g_ctx, s);
  JS_FreeValue(g_ctx, r);
  return out;
}

// ── JNI — siempre llamados desde el hilo de UI (posts Kotlin) ───────

extern "C" JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM *vm, void *) {
  g_jvm = vm;
  return JNI_VERSION_1_6;
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_elur_universal_ElurUiWorklet_nativeRegister(JNIEnv *e, jclass,
                                                     jstring specJson) {
  ensure_ctx(e);
  if (!on_ui_thread())
    LOGW("register fuera del hilo UI");
  const char *s = e->GetStringUTFChars(specJson, nullptr);
  JSValueConst arg = JS_NewString(g_ctx, s);
  e->ReleaseStringUTFChars(specJson, s);
  jstring out = call_json(e, "__uiwkRegister", 1, &arg, "{\"ok\":false}");
  JS_FreeValue(g_ctx, arg);
  return out;
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_elur_universal_ElurUiWorklet_nativeCancel(JNIEnv *e, jclass,
                                                   jstring jid) {
  if (!g_ctx)
    return e->NewStringUTF("{}");
  const char *s = e->GetStringUTFChars(jid, nullptr);
  JSValueConst arg = JS_NewString(g_ctx, s);
  e->ReleaseStringUTFChars(jid, s);
  jstring out = call_json(e, "__uiwkCancel", 1, &arg, "{}");
  JS_FreeValue(g_ctx, arg);
  return out;
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_elur_universal_ElurUiWorklet_nativeSetSignal(JNIEnv *e, jclass,
                                                      jstring jname,
                                                      jdouble v) {
  if (!g_ctx)
    return JNI_FALSE;
  const char *s = e->GetStringUTFChars(jname, nullptr);
  JSValueConst argv[2] = {JS_NewString(g_ctx, s), JS_NewFloat64(g_ctx, v)};
  e->ReleaseStringUTFChars(jname, s);
  JSValue r = call_prelude("__uiwkSetExternal", 2, argv);
  int dirty = JS_ToBool(g_ctx, r);
  JS_FreeValue(g_ctx, r);
  JS_FreeValue(g_ctx, argv[0]);
  JS_FreeValue(g_ctx, argv[1]);
  return dirty ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurUiWorklet_nativeReset(JNIEnv *e, jclass) {
  if (!g_ctx)
    return;
  JSValue r = call_prelude("__uiwkReset", 0, nullptr);
  const char *ids = JS_ToCString(g_ctx, r);
  LOGI("reset: %s", ids ? ids : "[]");
  JS_FreeCString(g_ctx, ids);
  JS_FreeValue(g_ctx, r);
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_elur_universal_ElurUiWorklet_nativeTick(JNIEnv *e, jclass,
                                                 jdouble nowMs) {
  if (!g_ctx)
    return e->NewStringUTF("{\"finished\":[],\"cancelled\":[]}");
  JSValueConst arg = JS_NewFloat64(g_ctx, nowMs);
  jstring out =
      call_json(e, "__uiwkTick", 1, &arg, "{\"finished\":[],\"cancelled\":[]}");
  JS_FreeValue(g_ctx, arg);
  return out;
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_elur_universal_ElurUiWorklet_nativeHasActive(JNIEnv *, jclass) {
  if (!g_ctx)
    return JNI_FALSE;
  JSValue r = call_prelude("__uiwkHasActive", 0, nullptr);
  int v = JS_ToBool(g_ctx, r);
  JS_FreeValue(g_ctx, r);
  return v ? JNI_TRUE : JNI_FALSE;
}
