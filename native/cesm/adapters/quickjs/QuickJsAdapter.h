// CONTRATO CESM (§6.4.5/§6.4.6, ADR-0055) — adapter QuickJS-ng.
// Proyección JS (idéntica en todos los motores, §6.4.6):
//   ElurSharedMemory.attach(name) -> region | lanza Denied/NotFound
//   region.get(i) / region.set(i, v)      — slot f64 con seqlock
//   region.readAll() / region.writeAll(a) — lote en una transacción
//   region.version()                      — contador seqlock
//   region.dispose()                      — suelta la proyección
// La región sobrevive al release del registry mientras exista una
// proyección viva: el objeto JS retiene un shared_ptr liberado por el
// finalizer de clase (GC) o por dispose() explícito.
#pragma once

#include "../../core/Core.h"
#include "../../core/Ring.h"
#include "../../core/Slots.h"
#include "quickjs.h"
#include <unordered_map>

namespace elur::cesm::quickjs_adapter {

namespace {

// Class ids son por-runtime en quickjs-ng. Viven en Env (uno por
// runtime, propiedad del caller) y el finalizer los alcanza vía
// JS_GetRuntimeOpaque — un mapa global por puntero de runtime fallaría
// cuando el SO reutiliza la dirección de un runtime ya liberado.
struct ClassIds {
  JSClassID module = 0;
  JSClassID region = 0;
};

struct Env {
  Core *core;
  std::string requester;
  ClassIds ids;
};

inline Env *envOf(JSRuntime *rt) {
  return static_cast<Env *>(JS_GetRuntimeOpaque(rt));
}
inline Env *envOf(JSContext *ctx) { return envOf(JS_GetRuntime(ctx)); }

// Opaque de una región proyectada: puntero a shared_ptr — el finalizer
// lo destruye, soltando la referencia de proyección.
using RegionRef = std::shared_ptr<Region>;

void regionFinalizer(JSRuntime *rt, JSValue val) {
  auto *ref =
      static_cast<RegionRef *>(JS_GetOpaque(val, envOf(rt)->ids.region));
  delete ref;
}

void registerClasses(JSContext *ctx, Env *env) {
  if (env->ids.module != 0)
    return;
  JSRuntime *rt = JS_GetRuntime(ctx);
  JS_NewClassID(rt, &env->ids.module);
  JS_NewClassID(rt, &env->ids.region);
  JSClassDef moduleDef{"ElurSharedMemory", nullptr, nullptr, nullptr, nullptr};
  JS_NewClass(rt, env->ids.module, &moduleDef);
  JSClassDef regionDef{"CesmRegion", regionFinalizer, nullptr, nullptr,
                       nullptr};
  JS_NewClass(rt, env->ids.region, &regionDef);
}

RegionRef *thisRegion(JSContext *ctx, JSValueConst self) {
  return static_cast<RegionRef *>(
      JS_GetOpaque2(ctx, self, envOf(ctx)->ids.region));
}

JSValue regionGet(JSContext *ctx, JSValueConst self, int argc,
                  JSValueConst *argv) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  int64_t i;
  if (argc < 1 || JS_ToInt64(ctx, &i, argv[0]))
    return JS_EXCEPTION;
  double out;
  if (!slots::read(**ref, static_cast<size_t>(i), out))
    return JS_ThrowRangeError(ctx, "slot out of bounds");
  return JS_NewFloat64(ctx, out);
}

JSValue regionSet(JSContext *ctx, JSValueConst self, int argc,
                  JSValueConst *argv) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  int64_t i;
  double v;
  if (argc < 2 || JS_ToInt64(ctx, &i, argv[0]) ||
      JS_ToFloat64(ctx, &v, argv[1]))
    return JS_EXCEPTION;
  if (!slots::write(**ref, static_cast<size_t>(i), v))
    return JS_ThrowRangeError(ctx, "slot out of bounds or read-only region");
  return JS_UNDEFINED;
}

JSValue regionReadAll(JSContext *ctx, JSValueConst self, int, JSValueConst *) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  size_t n = slots::slotCount(**ref);
  JSValue arr = JS_NewArray(ctx);
  std::vector<double> buf(n);
  slots::readAll(**ref, buf.data(), n);
  for (size_t i = 0; i < n; ++i)
    JS_SetPropertyUint32(ctx, arr, i, JS_NewFloat64(ctx, buf[i]));
  return arr;
}

JSValue regionWriteAll(JSContext *ctx, JSValueConst self, int argc,
                       JSValueConst *argv) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  if (argc < 1 || !JS_IsArray(argv[0]))
    return JS_ThrowTypeError(ctx, "writeAll expects an array");
  int64_t len = 0;
  JSValue lenVal = JS_GetPropertyStr(ctx, argv[0], "length");
  JS_ToInt64(ctx, &len, lenVal);
  JS_FreeValue(ctx, lenVal);
  size_t n = slots::slotCount(**ref);
  if (static_cast<size_t>(len) > n)
    return JS_ThrowRangeError(ctx, "array larger than region slot count");
  std::vector<double> buf(static_cast<size_t>(len));
  for (int64_t i = 0; i < len; ++i) {
    JSValue v = JS_GetPropertyUint32(ctx, argv[0], static_cast<uint32_t>(i));
    if (JS_ToFloat64(ctx, &buf[static_cast<size_t>(i)], v)) {
      JS_FreeValue(ctx, v);
      return JS_EXCEPTION;
    }
    JS_FreeValue(ctx, v);
  }
  if (!slots::writeAll(**ref, buf.data(), buf.size()))
    return JS_ThrowInternalError(ctx, "region is read-only");
  return JS_UNDEFINED;
}

JSValue regionVersion(JSContext *ctx, JSValueConst self, int, JSValueConst *) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  return JS_NewFloat64(ctx, static_cast<double>(slots::version(**ref)));
}

JSValue regionDispose(JSContext *ctx, JSValueConst self, int, JSValueConst *) {
  auto *ref = thisRegion(ctx, self);
  if (!ref)
    return JS_ThrowInternalError(ctx, "not a region");
  ref->reset();
  return JS_UNDEFINED;
}

// ── Ring (ADR-0105): buffer de bytes SPSC, write parcial/fail-on-full.
// La fuente es un array JS de ints 0-255 (misma convención que
// readAll/writeAll — TypedArray no es parte de la proyección
// cross-engine).

JSValue ringWrite(JSContext *ctx, JSValueConst self, int argc,
                  JSValueConst *argv) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  if (argc < 1 || !JS_IsArray(argv[0]))
    return JS_ThrowTypeError(ctx, "ringWrite expects an array of bytes");
  int64_t len = 0;
  JSValue lenVal = JS_GetPropertyStr(ctx, argv[0], "length");
  JS_ToInt64(ctx, &len, lenVal);
  JS_FreeValue(ctx, lenVal);
  std::vector<uint8_t> buf(static_cast<size_t>(len));
  for (int64_t i = 0; i < len; ++i) {
    JSValue v = JS_GetPropertyUint32(ctx, argv[0], static_cast<uint32_t>(i));
    int32_t b;
    if (JS_ToInt32(ctx, &b, v) || b < 0 || b > 255) {
      JS_FreeValue(ctx, v);
      return JS_ThrowRangeError(ctx, "byte out of range 0-255");
    }
    buf[static_cast<size_t>(i)] = static_cast<uint8_t>(b);
    JS_FreeValue(ctx, v);
  }
  size_t n = ring::write(**ref, buf.data(), buf.size());
  return JS_NewFloat64(ctx, static_cast<double>(n));
}

JSValue ringRead(JSContext *ctx, JSValueConst self, int argc,
                 JSValueConst *argv) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  int64_t n = 0;
  if (argc < 1 || JS_ToInt64(ctx, &n, argv[0]) || n < 0)
    return JS_ThrowTypeError(ctx, "ringRead expects a byte count");
  std::vector<uint8_t> buf(static_cast<size_t>(n));
  size_t got = ring::read(**ref, buf.data(), buf.size());
  JSValue arr = JS_NewArray(ctx);
  for (size_t i = 0; i < got; ++i)
    JS_SetPropertyUint32(ctx, arr, i,
                         JS_NewInt32(ctx, static_cast<int32_t>(buf[i])));
  return arr;
}

JSValue ringStat(JSContext *ctx, JSValueConst self, int, JSValueConst *,
                 int which) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  double v = which == 0   ? static_cast<double>(ring::size(**ref))
             : which == 1 ? static_cast<double>(ring::freeSpace(**ref))
                          : static_cast<double>(ring::capacity(**ref));
  return JS_NewFloat64(ctx, v);
}

JSValue ringAvailable(JSContext *ctx, JSValueConst s, int a, JSValueConst *v) {
  return ringStat(ctx, s, a, v, 0);
}
JSValue ringFree(JSContext *ctx, JSValueConst s, int a, JSValueConst *v) {
  return ringStat(ctx, s, a, v, 1);
}
JSValue ringCapacity(JSContext *ctx, JSValueConst s, int a, JSValueConst *v) {
  return ringStat(ctx, s, a, v, 2);
}

JSValue attach(JSContext *ctx, JSValueConst self, int argc,
               JSValueConst *argv) {
  auto *env =
      static_cast<Env *>(JS_GetOpaque2(ctx, self, envOf(ctx)->ids.module));
  if (!env)
    return JS_EXCEPTION;
  if (argc < 1 || !JS_IsString(argv[0]))
    return JS_ThrowTypeError(ctx, "attach expects a region name");

  const char *cname = JS_ToCString(ctx, argv[0]);
  if (!cname)
    return JS_EXCEPTION;
  Error err = Error::None;
  auto region = env->core->attachRegion(cname, env->requester, &err);
  JS_FreeCString(ctx, cname);
  if (!region)
    return JS_ThrowInternalError(ctx, "%s", errorName(err));

  JSValue obj = JS_NewObjectClass(ctx, envOf(ctx)->ids.region);
  JS_SetOpaque(obj, new RegionRef(region));
  const bool isRing = region->options().mode == RegionMode::Ring;
  JS_SetPropertyStr(ctx, obj, "mode",
                    JS_NewString(ctx, isRing ? "ring" : "plain"));
  JS_SetPropertyStr(ctx, obj, "get", JS_NewCFunction(ctx, regionGet, "get", 1));
  JS_SetPropertyStr(ctx, obj, "set", JS_NewCFunction(ctx, regionSet, "set", 2));
  JS_SetPropertyStr(ctx, obj, "readAll",
                    JS_NewCFunction(ctx, regionReadAll, "readAll", 0));
  JS_SetPropertyStr(ctx, obj, "writeAll",
                    JS_NewCFunction(ctx, regionWriteAll, "writeAll", 1));
  JS_SetPropertyStr(ctx, obj, "version",
                    JS_NewCFunction(ctx, regionVersion, "version", 0));
  JS_SetPropertyStr(ctx, obj, "dispose",
                    JS_NewCFunction(ctx, regionDispose, "dispose", 0));
  if (isRing) {
    JS_SetPropertyStr(ctx, obj, "ringWrite",
                      JS_NewCFunction(ctx, ringWrite, "ringWrite", 1));
    JS_SetPropertyStr(ctx, obj, "ringRead",
                      JS_NewCFunction(ctx, ringRead, "ringRead", 1));
    JS_SetPropertyStr(ctx, obj, "ringAvailable",
                      JS_NewCFunction(ctx, ringAvailable, "ringAvailable", 0));
    JS_SetPropertyStr(ctx, obj, "ringFree",
                      JS_NewCFunction(ctx, ringFree, "ringFree", 0));
    JS_SetPropertyStr(ctx, obj, "ringCapacity",
                      JS_NewCFunction(ctx, ringCapacity, "ringCapacity", 0));
  }
  return obj;
}

} // namespace

/** Instala globalThis.ElurSharedMemory en un contexto QuickJS.
 *  `env` debe sobrevivir al runtime: queda como runtime opaque y el
 *  finalizer de regiones lo alcanza desde el GC. Si el embedder ya usa
 *  el runtime opaque para otra cosa, debe alojar Env dentro de él y
 *  llamar a esta función con ese puntero antes de cualquier attach. */
inline void installElurSharedMemory(JSContext *ctx, Core &core,
                                    std::string requester, Env *env) {
  env->core = &core;
  env->requester = std::move(requester);
  registerClasses(ctx, env);
  JS_SetRuntimeOpaque(JS_GetRuntime(ctx), env);
  JSValue mod = JS_NewObjectClass(ctx, env->ids.module);
  JS_SetOpaque(mod, env);
  JS_SetPropertyStr(ctx, mod, "attach",
                    JS_NewCFunction(ctx, attach, "attach", 1));
  JSValue global = JS_GetGlobalObject(ctx);
  JS_SetPropertyStr(ctx, global, "ElurSharedMemory", mod);
  JS_FreeValue(ctx, global);
}

} // namespace elur::cesm::quickjs_adapter
