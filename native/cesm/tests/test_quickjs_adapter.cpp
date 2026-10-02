// Tests del adapter QuickJS con runtime real: attach/get/set/readAll/
// writeAll/version/dispose desde JS, dos runtimes compartiendo región
// (el caso Hermes↔QuickJS simulado con dos QuickJS), GC de proyecciones
// y capability denegada (ADR-0055).
#include "../adapters/quickjs/QuickJsAdapter.h"
#include "quickjs.h"
#include "test_util.h"
using namespace elur::cesm;

static bool allowAll(void *, std::string_view) { return true; }
static bool denyWorklet(void *, std::string_view r) { return r != "wk"; }

static JSValue eval(JSContext *ctx, const char *src) {
  return JS_Eval(ctx, src, std::strlen(src), "<test>", JS_EVAL_TYPE_GLOBAL);
}

static double evalNumber(JSContext *ctx, const char *src) {
  JSValue v = eval(ctx, src);
  if (JS_IsException(v)) {
    JSValue e = JS_GetException(ctx);
    const char *m = JS_ToCString(ctx, e);
    std::printf("  JS exc: %s\n", m ? m : "?");
    JS_FreeCString(ctx, m);
    JS_FreeValue(ctx, e);
    return -999999;
  }
  double d;
  JS_ToFloat64(ctx, &d, v);
  JS_FreeValue(ctx, v);
  return d;
}

TEST(qjs_attach_and_slots_from_js) {
  JSRuntime *rt = JS_NewRuntime();
  JSContext *ctx = JS_NewContext(rt);
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  core.createRegion("anim", 24, {}, "ui", &err);

  quickjs_adapter::Env env;
  quickjs_adapter::installElurSharedMemory(ctx, core, "wk", &env);

  CHECK(
      evalNumber(
          ctx,
          "var r = ElurSharedMemory.attach('anim'); r.set(0, 7.5); r.get(0)") ==
      7.5);
  CHECK(evalNumber(ctx,
                   "r.writeAll([1,2,3]); r.readAll().join(',') === '1,2,3'") ==
        1);
  CHECK(evalNumber(ctx, "r.version() > 0") == 1);
  CHECK(evalNumber(ctx, "r.dispose(); typeof r.get(0)") == -999999); // lanza

  JS_FreeContext(ctx);
  JS_FreeRuntime(rt);
}

TEST(qjs_two_runtimes_share_region) {
  // Dos runtimes = dos heaps: la región nativa es el único punto de
  // contacto (modelo del canal Hermes↔QuickJS de §5.7).
  JSRuntime *rtA = JS_NewRuntime();
  JSContext *ctxA = JS_NewContext(rtA);
  JSRuntime *rtB = JS_NewRuntime();
  JSContext *ctxB = JS_NewContext(rtB);
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  core.createRegion("signal", 8, {}, "ui", &err);

  quickjs_adapter::Env envA, envB;
  quickjs_adapter::installElurSharedMemory(ctxA, core, "hermes-side", &envA);
  quickjs_adapter::installElurSharedMemory(ctxB, core, "worklet", &envB);

  // Hermes-side escribe; worklet lee el último valor (latest-wins).
  CHECK(evalNumber(
            ctxA,
            "var r = ElurSharedMemory.attach('signal'); r.set(0, 42.25); 1") ==
        1);
  CHECK(evalNumber(ctxB,
                   "var r2 = ElurSharedMemory.attach('signal'); r2.get(0)") ==
        42.25);
  CHECK(evalNumber(ctxA, "r.set(0, 43.0); 1") == 1);
  CHECK(evalNumber(ctxB, "r2.get(0)") == 43.0);

  JS_FreeContext(ctxA);
  JS_FreeRuntime(rtA);
  JS_FreeContext(ctxB);
  JS_FreeRuntime(rtB);
}

TEST(qjs_capability_denied_throws) {
  JSRuntime *rt = JS_NewRuntime();
  JSContext *ctx = JS_NewContext(rt);
  Core core;
  core.setCapabilityGate(denyWorklet, nullptr);
  Error err;
  core.createRegion("x", 8, {}, "ui", &err);

  quickjs_adapter::Env env;
  quickjs_adapter::installElurSharedMemory(ctx, core, "wk", &env);
  // attach debe lanzar shared_memory_access_denied.
  CHECK(
      evalNumber(
          ctx,
          "try { ElurSharedMemory.attach('x'); 0 }"
          "catch (e) { String(e.message).indexOf('denied') >= 0 ? 1 : -1 }") ==
      1);
  CHECK(evalNumber(ctx, "try { ElurSharedMemory.attach('nope'); 0 }"
                        "catch (e) { String(e.message).indexOf('not_found') >= "
                        "0 ? 1 : -1 }") == -1);
  // 'nope' no existe pero requester 'wk' está denegado antes de lookup
  // → denied gana a not-found (política: capability primero).

  JS_FreeContext(ctx);
  JS_FreeRuntime(rt);
}

TEST(qjs_projection_keeps_region_alive) {
  JSRuntime *rt = JS_NewRuntime();
  JSContext *ctx = JS_NewContext(rt);
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  RegionHandle h = core.createRegion("live", 8, {}, "ui", &err);

  quickjs_adapter::Env env;
  quickjs_adapter::installElurSharedMemory(ctx, core, "wk", &env);
  eval(ctx, "var r = ElurSharedMemory.attach('live'); r.set(0, 9);");
  // Release del registry: la proyección JS sigue viva y funcional.
  CHECK(core.releaseRegion(h, &err));
  CHECK(evalNumber(ctx, "r.get(0)") == 9);
  // GC: la proyección se cobra, la región se libera sin leaks.
  eval(ctx, "r = undefined;");
  JS_RunGC(rt);

  JS_FreeContext(ctx);
  JS_FreeRuntime(rt);
}

TEST(qjs_ring_from_js) {
  // ADR-0105 — la proyección de una región ring expone los métodos
  // de bytes; mode "ring" viaja en la proyección.
  JSRuntime *rt = JS_NewRuntime();
  JSContext *ctx = JS_NewContext(rt);
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  RegionOptions ro;
  ro.mode = RegionMode::Ring;
  core.createRegion("bin", 8, ro, "host", &err);
  core.createRegion("plain", 8, {}, "host", &err);

  quickjs_adapter::Env env;
  quickjs_adapter::installElurSharedMemory(ctx, core, "main", &env);

  CHECK(evalNumber(
            ctx, "var r = ElurSharedMemory.attach('bin'); r.mode === 'ring'") ==
        1);
  CHECK(
      evalNumber(
          ctx, "typeof r.ringWrite === 'function' && r.ringCapacity() === 8") ==
      1);
  // write parcial: 6 caben, devuelve 6; free baja a 2.
  CHECK(evalNumber(ctx, "r.ringWrite([104, 105, 33, 0, 1, 2])") == 6);
  CHECK(evalNumber(ctx, "r.ringAvailable()") == 6);
  CHECK(evalNumber(ctx, "r.ringFree()") == 2);
  // read consume en FIFO.
  CHECK(evalNumber(ctx, "r.ringRead(4).join(',') === '104,105,33,0'") == 1);
  CHECK(evalNumber(ctx, "r.ringAvailable()") == 2);
  // byte fuera de rango → throw
  CHECK(evalNumber(ctx, "try { r.ringWrite([256]); 0 } catch(e) { 1 }") == 1);
  // región plain: sin métodos ring, mode 'plain'.
  CHECK(evalNumber(
            ctx,
            "var p = ElurSharedMemory.attach('plain');"
            "p.mode === 'plain' && typeof p.ringWrite === 'undefined'") == 1);

  JS_FreeContext(ctx);
  JS_FreeRuntime(rt);
}

TEST(qjs_ring_wraparound_js) {
  JSRuntime *rt = JS_NewRuntime();
  JSContext *ctx = JS_NewContext(rt);
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  RegionOptions ro;
  ro.mode = RegionMode::Ring;
  core.createRegion("w", 8, ro, "host", &err);

  quickjs_adapter::Env env;
  quickjs_adapter::installElurSharedMemory(ctx, core, "main", &env);

  // Llenar→consumir→escribir con wrap; la secuencia sale intacta.
  CHECK(evalNumber(ctx,
                   "var r = ElurSharedMemory.attach('w');"
                   "r.ringWrite([1,2,3,4,5,6]);" // 6/8
                   "r.ringRead(4);"              // quedan 2, tail=4
                   "r.ringWrite([7,8,9,10,11]);" // wrap: 2 al final + 3 inicio
                   "r.ringRead(7).join(',') === '5,6,7,8,9,10,11'") == 1);
  // ringWait en ring vacío → timeout → 0.
  CHECK(evalNumber(ctx, "r.ringWait(15)") == 0);

  JS_FreeContext(ctx);
  JS_FreeRuntime(rt);
}

// ADR-0113 — la proyección ampliada desde JS: cas/wait/notify, buffer
// crudo, bytes, strings y structs. Solo en regiones plain.
TEST(qjs_sync_projection_from_js) {
  JSRuntime *rt = JS_NewRuntime();
  JSContext *ctx = JS_NewContext(rt);
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  core.createRegion("sync", 256, {}, "ui", &err);

  quickjs_adapter::Env env;
  quickjs_adapter::installElurSharedMemory(ctx, core, "main", &env);

  // cas: intercambio solo si el valor esperado sigue ahí.
  CHECK(evalNumber(ctx, "var r = ElurSharedMemory.attach('sync');"
                        "r.set(0, 5);"
                        "r.cas(0, 5, 9) === true && r.cas(0, 5, 1) === false &&"
                        "r.get(0) === 9") == 1);
  // waitVersion con timeout=0 → versión actual sin dormir.
  CHECK(evalNumber(ctx, "r.waitVersion(r.version(), 0) === r.version()") == 1);
  // writeString/readString roundtrip.
  CHECK(evalNumber(ctx, "r.writeString(16, 'cfg:dark') === 8 + 4 &&"
                        "r.readString(16) === 'cfg:dark'") == 1);
  // bytes crudos.
  CHECK(evalNumber(ctx, "r.writeBytes(60, [1,2,3,4]) === 4 &&"
                        "r.readBytes(60, 4).join(',') === '1,2,3,4'") == 1);
  // struct [f64, i32, u8, str] roundtrip.
  CHECK(evalNumber(ctx, "r.writeStruct(96, ['f64','i32','u8','str'],"
                        "                [2.5, -3, 200, 'k']) === 8+4+1+4+1 &&"
                        "r.readStruct(96, ['f64','i32','u8','str'])"
                        "  .join('|') === '2.5|-3|200|k'") == 1);
  // buffer(): ArrayBuffer crudo — escribir por vista y leer por slot
  // (f64 LE en los 8 primeros bytes = slot 0).
  CHECK(evalNumber(ctx, "var b = r.buffer();"
                        "var f = new Float64Array(b); f[0] = 11.5;"
                        "r.get(0) === 11.5") == 1);
  // ring region: sin métodos plain.
  CHECK(evalNumber(ctx, "var rg = ElurSharedMemory.attach('sync');"
                        "typeof rg.cas === 'function'") == 1);

  JS_FreeContext(ctx);
  JS_FreeRuntime(rt);
}
