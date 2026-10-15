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

#include "cesm/core/Region.h"
#include "cesm/core/Slots.h"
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
static jmethodID g_apply_prop_on = nullptr;
// itemView siendo bindeada — vigente solo durante nativeBindRow (todo
// en el hilo UI; los writes del proxy `row` del prelude caen aquí).
static jobject g_bind_row = nullptr;

// ADR-0087 §cesm — nombre → Region* de las regiones workletSafe
// adjuntas vía nativeCesmBind. El puntero es estable: el shared_ptr
// que lo mantiene vivo reside en el bridge del motor (otro mapa,
// posiblemente otra .so bajo Hermes) hasta cesmDetachUi. La lectura
// usa slots:: (header-only, seqlock) — sin shared_ptr cross-.so.
static std::unordered_map<std::string, const elur::cesm::Region *> g_cesm_ui;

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

// ADR-0185 §cuotas — el contexto UI evalúa `src` firmado del wire:
// presupuesto de interrupciones por llamada (bucle infinito → excepción,
// no congela UI), techo de heap y de pila del runtime. La unidad es el
// POLL del intérprete: quickjs-ng llama al handler cada
// JS_INTERRUPT_COUNTER_INIT (10000) saltos hacia atrás — un bucle
// `while(1)` consume un poll cada ~10k iteraciones. El contador lo
// rearma __uiwkBudgetReset antes de cada llamada a fn de worklet —
// cuota por worklet, no por frame: un worklet colgado muere él solo
// vía excepción, no envenena el frame. Valor desarmado = UINT64_MAX:
// el handler cuenta hacia atrás y nunca llega a 0 en código del host
// (prelude eval, dispatch, glue) — solo el armado por worklet cuenta.
static volatile uint64_t g_ops_budget = UINT64_MAX;
// ~50M saltos para eval/glue de llamada JNI — compilar 8KB de src está
// en miles, una IIFE maliciosa con bucle muere en ~0.3-0.5s.
#define UIWK_POLLS_PER_CALL 5000u
// ~3M saltos por fn de worklet de usuario — un worklet legítimo es
// O(vistas); 200 polls ≈ ~20-50ms cortan un bucle infinito en tick.
#define UIWK_POLLS_PER_FN 200u

static int wk_interrupt_handler(JSContext *, void *) {
  return --g_ops_budget == 0 ? 1 : 0;
}

static JSValue js_uiwk_budget_reset(JSContext *, JSValueConst, int,
                                    JSValueConst *) {
  g_ops_budget = UIWK_POLLS_PER_FN;
  return JS_UNDEFINED;
}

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

// __uiwkCesmRead(name, i) — slot f64 con seqlock; 0 si la región no
// está adjunta (attach denegado → lectura neutra, no excepción: el
// worklet corre igual que con una signal en su valor inicial).
static JSValue js_uiwk_cesm_read(JSContext *ctx, JSValueConst, int argc,
                                 JSValueConst *argv) {
  if (argc < 2)
    return JS_NewFloat64(ctx, 0);
  const char *name = JS_ToCString(ctx, argv[0]);
  int32_t i = 0;
  JS_ToInt32(ctx, &i, argv[1]);
  double v = 0;
  if (name) {
    auto it = g_cesm_ui.find(name);
    if (it != g_cesm_ui.end() && it->second)
      elur::cesm::slots::read(*it->second, (size_t)i, v);
  }
  JS_FreeCString(ctx, name);
  return JS_NewFloat64(ctx, v);
}

// __uiwkCesmReadAll(name) → Array de todos los slots en una sola
// transacción seqlock (buffers: paths, morphs, datos por fila).
static JSValue js_uiwk_cesm_read_all(JSContext *ctx, JSValueConst, int argc,
                                     JSValueConst *argv) {
  JSValue arr = JS_NewArray(ctx);
  if (argc < 1)
    return arr;
  const char *name = JS_ToCString(ctx, argv[0]);
  if (name) {
    auto it = g_cesm_ui.find(name);
    if (it != g_cesm_ui.end() && it->second) {
      const elur::cesm::Region *r = it->second;
      size_t n = elur::cesm::slots::slotCount(*r);
      std::vector<double> buf(n);
      elur::cesm::slots::readAll(*r, buf.data(), n);
      for (size_t i = 0; i < n; i++)
        JS_SetPropertyUint32(ctx, arr, (uint32_t)i, JS_NewFloat64(ctx, buf[i]));
    }
  }
  JS_FreeCString(ctx, name);
  return arr;
}

// __uiwkCesmVersion(name) → contador seqlock (el worklet detecta
// cambio sin re-leer el buffer entero).
static JSValue js_uiwk_cesm_version(JSContext *ctx, JSValueConst, int argc,
                                    JSValueConst *argv) {
  if (argc < 1)
    return JS_NewFloat64(ctx, 0);
  const char *name = JS_ToCString(ctx, argv[0]);
  double v = 0;
  if (name) {
    auto it = g_cesm_ui.find(name);
    if (it != g_cesm_ui.end() && it->second)
      v = (double)elur::cesm::slots::version(*it->second);
  }
  JS_FreeCString(ctx, name);
  return JS_NewFloat64(ctx, v);
}

// __uiwkRowSet(key, v) — write del proxy `row` de un kind:"bind" sobre
// el itemView en curso (g_bind_row durante __uiwkBindEval).
static JSValue js_uiwk_row_set(JSContext *ctx, JSValueConst, int argc,
                               JSValueConst *argv) {
  if (argc < 2 || !g_bind_row || !g_apply_prop_on)
    return JS_UNDEFINED;
  const char *key = JS_ToCString(ctx, argv[0]);
  double v = 0;
  JS_ToFloat64(ctx, &v, argv[1]);
  if (key) {
    JNIEnv *e = env();
    jstring k = e->NewStringUTF(key);
    e->CallStaticVoidMethod(g_kls, g_apply_prop_on, g_bind_row, k, (jdouble)v);
    e->DeleteLocalRef(k);
  }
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
// ADR-0087 §cesm — proxy de una región workletSafe con el shape del
// facade SharedRegion (subset lectura): get(i) seqlock por slot,
// readAll() en una transacción, version() = contador seqlock.
// Región no adjunta → 0 / [] (misma regla que signal sin seed).
var __uiwkCesmProxy = function(name) {
  return {
    get: function(i) { return __uiwkCesmRead(name, i); },
    readAll: function() { return __uiwkCesmReadAll(name); },
    version: function() { return __uiwkCesmVersion(name); }
  };
};
var __uiwkFinals = function(e) {
  var f = {};
  for (var i = 0; i < e.caps.length; i++) f[e.caps[i].name] = __uiwkGet(e.caps[i].name);
  return { id: e.id, finals: f };
};
// signal externa → nº de worklets conducidos por ella (scroll, drag,
// bind). El feed nativo solo agenda frame si hay subs — una signal sin
// worklet es un map-set barato, no un wake del loop.
var __uiwkExtSubs = {};
var __uiwkExtSub = function(e) {
  for (var i = 0; i < e.exts.length; i++)
    __uiwkExtSubs[e.exts[i]] = (__uiwkExtSubs[e.exts[i]] || 0) + 1;
};
var __uiwkExtUnsub = function(e) {
  for (var i = 0; i < e.exts.length; i++) {
    var n = (__uiwkExtSubs[e.exts[i]] || 1) - 1;
    if (n <= 0) delete __uiwkExtSubs[e.exts[i]];
    else __uiwkExtSubs[e.exts[i]] = n;
  }
};
var __uiwkRemove = function(idx) {
  var id = __uiwkOrder[idx];
  var e = __uiwkActive[id];
  if (e) {
    if (e.exts) __uiwkExtUnsub(e);
    delete __uiwkActive[id];
  }
  __uiwkOrder.splice(idx, 1);
  return e;
};

// Drivers de tramo compartidos (ADR-0089): los usan las entradas
// top-level (animate/spring), los steps de kind:"seq" y el settle
// post-release de kind:"drag". Devuelven true cuando el tramo agotó
// su trabajo; una excepción del fn la maneja el caller como cancel.
var __uiwkStepTiming = function(st, now, regions) {
  if (st.t0 < 0) st.t0 = now;
  var el = now - st.t0 - st.delay;
  if (el < 0) return false;
  var raw = Math.min(1, el / st.duration);
  var flip = st.direction === "reverse" ||
    ((st.direction === "alternate" || st.direction === "alternate-reverse") && st.iter % 2 === 1);
  var p = st.direction === "alternate-reverse" ? 1 - raw : raw;
  __uiwkBudgetReset();
  st.fn(st.ease(flip ? 1 - p : p), regions);
  if (!(raw < 1)) {
    if (st.iterations === -1 || st.iter + 1 < st.iterations) {
      st.iter++;
      st.t0 = now;
    } else {
      return true;
    }
  }
  return false;
};
var __uiwkStepSpring = function(st, now) {
  // Seeding perezoso: x/v arrancan del valor real al primer tick del
  // tramo — en seq el spring parte donde lo dejó el tramo anterior y
  // en settle post-release parte del translate al soltar.
  if (st.lastT < 0) { st.lastT = now; st.x = __uiwkGet(st.name); st.v = st.v0 || 0; return false; }
  var dtms = now - st.lastT;
  st.lastT = now;
  if (dtms <= 0) return false;
  var dt = Math.min(dtms / 1000, 0.064);
  var f = -st.k * (st.x - st.to) - st.c * st.v;
  st.v += (f / st.m) * dt;
  st.x += st.v * dt;
  var settled = Math.abs(st.x - st.to) < st.eps && Math.abs(st.v) < st.eps;
  __uiwkSet(st.name, settled ? st.to : st.x);
  return settled;
};
var __uiwkCompileFn = function(src, locals) {
  return eval("(function(){" + (locals.length ? "var " + locals.join(",") + ";" : "") +
              "return (" + src + ");})()");
};

this.__uiwkRegister = function(specJson) {
  var s;
  try { s = JSON.parse(specJson); } catch (e) { return JSON.stringify({ok:false}); }
  var locals = [];
  var caps = [];
  for (var local in s.capture) {
    locals.push(local + "=__uiwkProxy(" + JSON.stringify(s.capture[local]) + ")");
    caps.push({ local: local, name: s.capture[local] });
  }
  // Aliases CESM → proxies en un bag que viaja como ÚLTIMO arg del fn
  // (mismo shape que el contexto principal, donde es una proyección
  // SharedRegion real — el src corre idéntico en ambos runners).
  var regions = null;
  for (var alias in (s.cesm || {})) {
    (regions = regions || {})[alias] = __uiwkCesmProxy(s.cesm[alias]);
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
      id: s.id, kind: "spring", caps: caps, name: nm,
      v0: sp.velocity || 0,
      to: sp.to === undefined ? 0 : sp.to,
      k: sp.stiffness === undefined ? 170 : sp.stiffness,
      c: sp.damping === undefined ? 20 : sp.damping,
      m: sp.mass === undefined ? 1 : sp.mass,
      eps: sp.epsilon === undefined ? 0.01 : sp.epsilon,
      lastT: -1, x: 0, v: 0
    };
    __uiwkOrder.push(s.id);
    return JSON.stringify({ok:true});
  }
  // kind:"seq" (ADR-0089 §sequence) — composición serial en contexto:
  // cada tramo animate compila su src con SU capture (los locales son
  // por worklet — el mismo local puede apuntar a signals distintas en
  // tramos distintos); cada tramo spring referencia la signal por su
  // nombre global. Al agotar la lista `iterations` reinicia al paso 0.
  if (s.kind === "seq" && s.steps && s.steps.length > 0) {
    var steps = [];
    var bad = false;
    for (i = 0; i < s.steps.length; i++) {
      var sst = s.steps[i];
      if (sst.kind === "spring") {
        var sp2 = sst.spring || {};
        steps.push({
          kind: "spring", name: sst.name,
          v0: sp2.velocity || 0,
          to: sp2.to === undefined ? 0 : sp2.to,
          k: sp2.stiffness === undefined ? 170 : sp2.stiffness,
          c: sp2.damping === undefined ? 20 : sp2.damping,
          m: sp2.mass === undefined ? 1 : sp2.mass,
          eps: sp2.epsilon === undefined ? 0.01 : sp2.epsilon,
          lastT: -1, x: 0, v: 0
        });
      } else {
        var slocals = [];
        for (var lname in (sst.capture || {}))
          slocals.push(lname + "=__uiwkProxy(" + JSON.stringify(sst.capture[lname]) + ")");
        var fn2;
        try { fn2 = __uiwkCompileFn(sst.src, slocals); } catch (e2) { bad = true; break; }
        if (typeof fn2 !== "function") { bad = true; break; }
        var tm2 = sst.timing || {};
        steps.push({
          kind: "animate", fn: fn2, t0: -1, iter: 0,
          duration: tm2.duration === undefined ? 300 : tm2.duration,
          delay: tm2.delay || 0,
          iterations: tm2.iterations === undefined ? 1 : tm2.iterations,
          direction: tm2.direction || "normal",
          ease: __uiwkEASE[tm2.easing || "ease-out"] || __uiwkEASE["ease-out"]
        });
      }
    }
    if (bad) return JSON.stringify({ok:false});
    __uiwkActive[s.id] = {
      id: s.id, kind: "seq", caps: caps, regions: regions,
      steps: steps, cur: 0, iter: 0,
      iterations: s.iterations === undefined ? 1 : s.iterations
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
    var se = {
      id: s.id, kind: "scroll", fn: fn, caps: caps, regions: regions,
      scroll: s.scroll, exts: [s.scroll], dirty: true
    };
    __uiwkActive[s.id] = se;
    __uiwkOrder.push(s.id);
    __uiwkExtSub(se);
    return JSON.stringify({ok:true});
  }
  // kind:"drag" — driver por gesto: el OnTouchListener nativo del view
  // `s.drag` alimenta "__drag_<id>_dx|_dy|_p|_vx|_vy" (delta lógico
  // desde el down, fase 1=down/2=move/0=up y velocidad en lógicas/s al
  // soltar). La fn recibe (dx, dy, phase, vx, vy). `release` (ADR-0089
  // §gestures) arma el settle: un spring in-context sobre la signal
  // `drive` hacia el valor que el worklet dejó en `target` al evaluar
  // la fase 0 — `commit` ≠0 → done (finals al modelo), 0 → rearma.
  if (s.kind === "drag" && s.drag !== undefined) {
    var dn = "__drag_" + s.drag;
    var de = {
      id: s.id, kind: "drag", fn: fn, caps: caps, regions: regions,
      dx: dn + "_dx", dy: dn + "_dy", dp: dn + "_p",
      vx: dn + "_vx", vy: dn + "_vy",
      exts: [dn + "_dx", dn + "_dy", dn + "_p", dn + "_vx", dn + "_vy"],
      dirty: false, settle: null, relCommit: false
    };
    var rl = s.release;
    if (rl) {
      var rsp = rl.spring || {};
      var relDrive = s.capture[rl.drive];
      var relTarget = s.capture[rl.target];
      if (relDrive && relTarget) {
        de.rel = {
          target: relTarget,
          commit: rl.commit ? s.capture[rl.commit] : null,
          spring: {
            name: relDrive, v0: 0, to: 0, lastT: -1, x: 0, v: 0,
            k: rsp.stiffness === undefined ? 170 : rsp.stiffness,
            c: rsp.damping === undefined ? 20 : rsp.damping,
            m: rsp.mass === undefined ? 1 : rsp.mass,
            eps: rsp.epsilon === undefined ? 0.01 : rsp.epsilon
          }
        };
      }
    }
    __uiwkActive[s.id] = de;
    __uiwkOrder.push(s.id);
    __uiwkExtSub(de);
    return JSON.stringify({ok:true});
  }
  // kind:"bind" — evaluado síncrono desde el onBindViewHolder nativo
  // (__uiwkBindEval), NO por tick: la fila nace ya transformada. `list`
  // es el nodeId de la lista; la fn recibe (position, row) — `row` es
  // el proxy que aplica props compositor al itemView siendo bindeado.
  if (s.kind === "bind" && s.list !== undefined) {
    __uiwkActive[s.id] = { id: s.id, kind: "bind", fn: fn, caps: caps,
                           regions: regions, list: s.list };
    __uiwkOrder.push(s.id);
    return JSON.stringify({ok:true});
  }
  var tm = s.timing || {};
  __uiwkActive[s.id] = {
    id: s.id, fn: fn, caps: caps, regions: regions,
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
    // kind:"bind" no es frame-driven: se evalúa síncrono por
    // __uiwkBindEval. Sin este guard caería al path de animate — con
    // t0 undefined produce raw=NaN y la removemos como finished en el
    // primer frame (muerte silenciosa del row-worklet).
    if (e.kind === "bind") continue;
    // Drivers conducidos por signals externas (scroll/drag): re-evalúan
    // solo cuando alguna cambió (dirty). Una excepción lo retira como
    // cancelled — igual que los animate (el contexto es compartido; un
    // worklet no congela a los demás).
    if (e.kind === "scroll") {
      if (!e.dirty) continue;
      e.dirty = false;
      __uiwkBudgetReset();
      try { e.fn(__uiwkGet(e.scroll) || 0, e.regions); }
      catch (es) { can.push(__uiwkFinals(__uiwkRemove(i))); }
      continue;
    }
    if (e.kind === "drag") {
      if (e.dirty) {
        e.dirty = false;
        var dp = __uiwkGet(e.dp) || 0;
        try {
          __uiwkBudgetReset();
          e.fn(__uiwkGet(e.dx) || 0, __uiwkGet(e.dy) || 0, dp,
               __uiwkGet(e.vx) || 0, __uiwkGet(e.vy) || 0, e.regions);
        }
        catch (es) { can.push(__uiwkFinals(__uiwkRemove(i))); continue; }
        // ADR-0089 §gestures — release-settle: al soltar, un spec con
        // `release` arma un spring sobre `drive` hacia el destino que
        // el worklet escribió en `target`. Un gesto nuevo (dirty con
        // p≠0) interrumpe el settle y devuelve el control al feed.
        if (dp === 0 && e.rel) {
          e.rel.spring.to = __uiwkGet(e.rel.target);
          e.rel.spring.lastT = -1;
          e.settle = e.rel.spring;
          e.relCommit = e.rel.commit ? __uiwkGet(e.rel.commit) !== 0 : false;
        } else {
          e.settle = null;
        }
      } else if (e.settle) {
        var sdone;
        try { sdone = __uiwkStepSpring(e.settle, now); }
        catch (es2) { can.push(__uiwkFinals(__uiwkRemove(i))); continue; }
        if (sdone) {
          var com = e.relCommit;
          e.settle = null;
          // commit → done: los finals llevan la decisión al modelo
          // (onDismiss). Snap-back → el worklet rearma para el próximo
          // gesto, sin emitir done.
          if (com) fin.push(__uiwkFinals(__uiwkRemove(i)));
        }
      }
      continue;
    }
    // Física del resorte — espejo de runner.ts spring(): dt del frame
    // real con clamp 64ms, semi-implicit Euler, reposo clava `to`.
    if (e.kind === "spring") {
      var ssp;
      try { ssp = __uiwkStepSpring(e, now); }
      catch (es3) { can.push(__uiwkFinals(__uiwkRemove(i))); continue; }
      if (ssp) fin.push(__uiwkFinals(__uiwkRemove(i)));
      continue;
    }
    // kind:"seq" — tramo vigente hasta que termina; reset del estado del
    // tramo al avanzar para que una iteración lo re-corra limpio.
    if (e.kind === "seq") {
      var st = e.steps[e.cur];
      var stDone;
      try {
        stDone = st.kind === "spring" ? __uiwkStepSpring(st, now)
                                      : __uiwkStepTiming(st, now, e.regions);
      }
      catch (es4) { can.push(__uiwkFinals(__uiwkRemove(i))); continue; }
      if (stDone) {
        st.t0 = -1; st.iter = 0; st.lastT = -1;
        e.cur++;
        if (e.cur >= e.steps.length) {
          e.cur = 0;
          e.iter++;
          if (e.iterations !== -1 && e.iter >= e.iterations) {
            fin.push(__uiwkFinals(__uiwkRemove(i)));
          }
        }
      }
      continue;
    }
    try {
      if (__uiwkStepTiming(e, now, e.regions)) fin.push(__uiwkFinals(__uiwkRemove(i)));
    }
    catch (err) { can.push(__uiwkFinals(__uiwkRemove(i))); }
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
  __uiwkExtSubs = {};
  __uiwkBindsClear();
  return JSON.stringify(ids);
};
// "Hay trabajo" ≠ "hay entradas": los worklets conducidos por signals
// externas idle no cuentan — sin este gating el Choreographer
// repostearía por siempre (dreno de batería sin scroll/drag). El feed
// nativo despierta el loop vía __uiwkSetExternal al marcar dirty.
this.__uiwkHasActive = function() {
  for (var i = 0; i < __uiwkOrder.length; i++) {
    var e = __uiwkActive[__uiwkOrder[i]];
    if (!e) continue;
    if (e.kind === "bind") continue;   // síncrono por bind — no frame-driven
    // settle post-release (ADR-0089): el drag no depende ya del feed —
    // el spring corre por frame hasta asentar.
    if (!e.exts || e.dirty || e.settle) return true;
  }
  return false;
};
// Eval síncrono de row-worklets desde onBindViewHolder: fn(pos, row).
// Errores retiran la entrada como cancelled — un row-worklet roto no
// rompe el bind de las filas siguientes.
this.__uiwkBindEval = function(listId, pos) {
  var can = [];
  for (var i = __uiwkOrder.length - 1; i >= 0; i--) {
    var e = __uiwkActive[__uiwkOrder[i]];
    if (e && e.kind === "bind" && e.list === listId) {
      __uiwkBudgetReset();
      try { e.fn(pos, __uiwkRow, e.regions); }
      catch (err) { can.push(__uiwkFinals(__uiwkRemove(i))); }
    }
  }
  return JSON.stringify({ finished: [], cancelled: can });
};
// Proxy de la fila siendo bindeada: escribir una clave compositor
// aplica directo al itemView nativo (vía __uiwkRowSet → g_bindRow).
var __uiwkRow = {};
var __uiwkRowKeys = ["opacity","translateX","translateY","scaleX","scaleY","rotate"];
for (var __ri = 0; __ri < __uiwkRowKeys.length; __ri++) {
  (function(k) {
    Object.defineProperty(__uiwkRow, k, {
      set: function(v) { __uiwkRowSet(k, v); }
    });
  })(__uiwkRowKeys[__ri]);
}
// Sync externo (main→UI por watch, o el feed nativo scroll/drag). Marca
// dirty a los worklets suscritos a esa signal y devuelve si hay dirty
// pendiente — Kotlin postea el frame solo cuando es true.
this.__uiwkSetExternal = function(name, v) {
  __uiwkSetSeed(name, v);
  var dirty = false;
  if (__uiwkExtSubs[name]) {
    for (var i = 0; i < __uiwkOrder.length; i++) {
      var e = __uiwkActive[__uiwkOrder[i]];
      if (e && e.exts && e.exts.indexOf(name) >= 0) {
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
  JS_SetMemoryLimit(g_rt, 8 * 1024 * 1024);
  JS_SetMaxStackSize(g_rt, 256 * 1024);
  JS_SetInterruptHandler(g_rt, wk_interrupt_handler, nullptr);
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
  JS_SetPropertyStr(g_ctx, global, "__uiwkRowSet",
                    JS_NewCFunction(g_ctx, js_uiwk_row_set, "__uiwkRowSet", 2));
  JS_SetPropertyStr(
      g_ctx, global, "__uiwkCesmRead",
      JS_NewCFunction(g_ctx, js_uiwk_cesm_read, "__uiwkCesmRead", 2));
  JS_SetPropertyStr(
      g_ctx, global, "__uiwkCesmReadAll",
      JS_NewCFunction(g_ctx, js_uiwk_cesm_read_all, "__uiwkCesmReadAll", 1));
  JS_SetPropertyStr(
      g_ctx, global, "__uiwkCesmVersion",
      JS_NewCFunction(g_ctx, js_uiwk_cesm_version, "__uiwkCesmVersion", 1));
  JS_SetPropertyStr(
      g_ctx, global, "__uiwkBudgetReset",
      JS_NewCFunction(g_ctx, js_uiwk_budget_reset, "__uiwkBudgetReset", 0));
  JS_FreeValue(g_ctx, global);

  jclass local = e->FindClass("com/elur/universal/ElurUiWorklet");
  g_kls = (jclass)e->NewGlobalRef(local);
  e->DeleteLocalRef(local);
  g_apply_prop =
      e->GetStaticMethodID(g_kls, "applyProp", "(ILjava/lang/String;D)V");
  g_apply_prop_on = e->GetStaticMethodID(
      g_kls, "applyPropOn", "(Landroid/view/View;Ljava/lang/String;D)V");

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
  g_ops_budget = UIWK_POLLS_PER_CALL; // cuota CPU por llamada (ADR-0185)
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
  // Los Region* mueren con la sesión UI — Kotlin libera las
  // retenciones del bridge (cesmDetachUi) en el mismo reset.
  g_cesm_ui.clear();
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

// nativeBindRow — onBindViewHolder nativo: los kind:"bind" de la lista
// se evalúan síncrono con g_bind_row apuntando al itemView (los writes
// del proxy `row` aplican antes del primer dibujo de la fila).
// nativeCesmBind — el resolver Kotlin ya verificó workletSafe y el
// bridge retiene la región; aquí solo se mapea nombre → Region*.
// addr=0 (attach denegado) deja el nombre sin entrada: las lecturas
// del worklet devuelven 0, misma regla que una signal sin seed.
extern "C" JNIEXPORT void JNICALL
Java_com_elur_universal_ElurUiWorklet_nativeCesmBind(JNIEnv *e, jclass,
                                                     jstring jname,
                                                     jlong addr) {
  const char *name = e->GetStringUTFChars(jname, nullptr);
  if (addr)
    g_cesm_ui[name] = reinterpret_cast<const elur::cesm::Region *>(addr);
  else
    g_cesm_ui.erase(name);
  e->ReleaseStringUTFChars(jname, name);
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_elur_universal_ElurUiWorklet_nativeBindRow(JNIEnv *e, jclass,
                                                    jint listId,
                                                    jobject rowView,
                                                    jdouble pos) {
  if (!g_ctx)
    return e->NewStringUTF("{\"finished\":[],\"cancelled\":[]}");
  g_bind_row = rowView;
  JSValueConst argv[2] = {JS_NewFloat64(g_ctx, listId),
                          JS_NewFloat64(g_ctx, pos)};
  jstring out = call_json(e, "__uiwkBindEval", 2, argv,
                          "{\"finished\":[],\"cancelled\":[]}");
  JS_FreeValue(g_ctx, argv[0]);
  JS_FreeValue(g_ctx, argv[1]);
  g_bind_row = nullptr;
  return out;
}
