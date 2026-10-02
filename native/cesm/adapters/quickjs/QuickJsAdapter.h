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

#include "../../core/Bytes.h"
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

// ── ADR-0113: CAS, wait/notify, bytes crudos, strings, structs ──────

JSValue regionCas(JSContext *ctx, JSValueConst self, int argc,
                  JSValueConst *argv) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  int64_t i;
  double exp, v;
  if (argc < 3 || JS_ToInt64(ctx, &i, argv[0]) ||
      JS_ToFloat64(ctx, &exp, argv[1]) || JS_ToFloat64(ctx, &v, argv[2]))
    return JS_EXCEPTION;
  return JS_NewBool(ctx, slots::cas(**ref, static_cast<size_t>(i), exp, v));
}

JSValue regionWaitVersion(JSContext *ctx, JSValueConst self, int argc,
                          JSValueConst *argv) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  int64_t v, ms;
  if (argc < 2 || JS_ToInt64(ctx, &v, argv[0]) ||
      JS_ToInt64(ctx, &ms, argv[1]) || ms < 0)
    return JS_ThrowTypeError(ctx, "waitVersion expects (version, timeoutMs)");
  uint64_t cur = slots::waitVersion(**ref, static_cast<uint64_t>(v),
                                    static_cast<uint32_t>(ms));
  return JS_NewFloat64(ctx, static_cast<double>(cur));
}

JSValue regionNotify(JSContext *ctx, JSValueConst self, int, JSValueConst *) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  slots::notify(**ref);
  return JS_UNDEFINED;
}

// ArrayBuffer crudo zero-copy: el buffer apunta a region->data() y
// retiene el shared_ptr — el runtime lo suelta llamando a la función
// con size=0 al liberar el ArrayBuffer (finalizer). SIN seqlock: el
// acceso byte a byte no es atómico — el llamador usa version() como
// guarda. Resize rechazado (memoria no gestionada por el motor).
void *bufferRealloc(JSRuntime *, void *opaque, void *, size_t size) {
  if (size == 0)
    delete static_cast<RegionRef *>(opaque);
  return nullptr;
}

JSValue regionBuffer(JSContext *ctx, JSValueConst self, int, JSValueConst *) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  return JS_NewArrayBuffer(ctx, (*ref)->data(), (*ref)->byteLength(), 0,
                           bufferRealloc, new RegionRef(*ref), false);
}

JSValue regionWriteBytes(JSContext *ctx, JSValueConst self, int argc,
                         JSValueConst *argv) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  int64_t off;
  if (argc < 2 || JS_ToInt64(ctx, &off, argv[0]) || off < 0 ||
      !JS_IsArray(argv[1]))
    return JS_ThrowTypeError(ctx, "writeBytes expects (offset, byteArray)");
  int64_t len = 0;
  JSValue lenVal = JS_GetPropertyStr(ctx, argv[1], "length");
  JS_ToInt64(ctx, &len, lenVal);
  JS_FreeValue(ctx, lenVal);
  std::vector<uint8_t> buf(static_cast<size_t>(len));
  for (int64_t i = 0; i < len; ++i) {
    JSValue v = JS_GetPropertyUint32(ctx, argv[1], static_cast<uint32_t>(i));
    int32_t b;
    if (JS_ToInt32(ctx, &b, v) || b < 0 || b > 255) {
      JS_FreeValue(ctx, v);
      return JS_ThrowRangeError(ctx, "byte out of range 0-255");
    }
    buf[static_cast<size_t>(i)] = static_cast<uint8_t>(b);
    JS_FreeValue(ctx, v);
  }
  if (!bytes::write(**ref, static_cast<size_t>(off), buf.data(), buf.size()))
    return JS_ThrowRangeError(ctx, "range out of bounds or read-only");
  return JS_NewFloat64(ctx, static_cast<double>(len));
}

JSValue regionReadBytes(JSContext *ctx, JSValueConst self, int argc,
                        JSValueConst *argv) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  int64_t off, n;
  if (argc < 2 || JS_ToInt64(ctx, &off, argv[0]) || off < 0 ||
      JS_ToInt64(ctx, &n, argv[1]) || n < 0)
    return JS_ThrowTypeError(ctx, "readBytes expects (offset, n)");
  std::vector<uint8_t> buf(static_cast<size_t>(n));
  if (!bytes::read(**ref, static_cast<size_t>(off), buf.data(), buf.size()))
    return JS_ThrowRangeError(ctx, "range out of bounds or write-only");
  JSValue arr = JS_NewArray(ctx);
  for (size_t i = 0; i < buf.size(); ++i)
    JS_SetPropertyUint32(ctx, arr, i, JS_NewInt32(ctx, buf[i]));
  return arr;
}

JSValue regionWriteString(JSContext *ctx, JSValueConst self, int argc,
                          JSValueConst *argv) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  int64_t off;
  if (argc < 2 || JS_ToInt64(ctx, &off, argv[0]) || off < 0 ||
      !JS_IsString(argv[1]))
    return JS_ThrowTypeError(ctx, "writeString expects (offset, string)");
  const char *s = JS_ToCString(ctx, argv[1]);
  if (!s)
    return JS_EXCEPTION;
  size_t n = bytes::writeString(**ref, static_cast<size_t>(off), s);
  JS_FreeCString(ctx, s);
  return JS_NewFloat64(ctx, static_cast<double>(n));
}

JSValue regionReadString(JSContext *ctx, JSValueConst self, int argc,
                         JSValueConst *argv) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  int64_t off;
  if (argc < 1 || JS_ToInt64(ctx, &off, argv[0]) || off < 0)
    return JS_ThrowTypeError(ctx, "readString expects an offset");
  std::string s;
  if (!bytes::readString(**ref, static_cast<size_t>(off), s))
    return JS_NULL;
  return JS_NewStringLen(ctx, s.data(), s.size());
}

// Structs: layout = array de kind-strings ["f64","i32","u8","str"];
// values = array paralelo (number|string). Empaque LE secuencial
// desde offset, una transacción seqlock.
bool jsLayout(JSContext *ctx, JSValueConst arr,
              std::vector<bytes::FieldKind> &out) {
  if (!JS_IsArray(arr))
    return false;
  int64_t len = 0;
  JSValue lenVal = JS_GetPropertyStr(ctx, arr, "length");
  JS_ToInt64(ctx, &len, lenVal);
  JS_FreeValue(ctx, lenVal);
  out.clear();
  out.reserve(static_cast<size_t>(len));
  for (int64_t i = 0; i < len; ++i) {
    JSValue v = JS_GetPropertyUint32(ctx, arr, static_cast<uint32_t>(i));
    const char *name = JS_ToCString(ctx, v);
    JS_FreeValue(ctx, v);
    bytes::FieldKind k;
    bool ok = name && bytes::fieldKindFromName(name, k);
    if (name)
      JS_FreeCString(ctx, name);
    if (!ok)
      return false;
    out.push_back(k);
  }
  return true;
}

JSValue regionWriteStruct(JSContext *ctx, JSValueConst self, int argc,
                          JSValueConst *argv) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  int64_t off;
  if (argc < 3 || JS_ToInt64(ctx, &off, argv[0]) || off < 0)
    return JS_ThrowTypeError(ctx,
                             "writeStruct expects (offset, layout, values)");
  std::vector<bytes::FieldKind> kinds;
  if (!jsLayout(ctx, argv[1], kinds) || !JS_IsArray(argv[2]))
    return JS_ThrowTypeError(ctx, "layout must be an array of kind names");
  std::vector<bytes::Field> fields(kinds.size());
  for (size_t i = 0; i < kinds.size(); ++i) {
    fields[i].kind = kinds[i];
    JSValue v = JS_GetPropertyUint32(ctx, argv[2], static_cast<uint32_t>(i));
    if (kinds[i] == bytes::FieldKind::STR) {
      const char *s = JS_ToCString(ctx, v);
      if (s)
        fields[i].str = s;
      if (s)
        JS_FreeCString(ctx, s);
      else {
        JS_FreeValue(ctx, v);
        return JS_ThrowTypeError(ctx, "str field expects a string");
      }
    } else if (JS_ToFloat64(ctx, &fields[i].num, v)) {
      JS_FreeValue(ctx, v);
      return JS_ThrowTypeError(ctx, "numeric field expects a number");
    }
    JS_FreeValue(ctx, v);
  }
  size_t n = bytes::writeStruct(**ref, static_cast<size_t>(off), fields.data(),
                                fields.size());
  return JS_NewFloat64(ctx, static_cast<double>(n));
}

JSValue regionReadStruct(JSContext *ctx, JSValueConst self, int argc,
                         JSValueConst *argv) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  int64_t off;
  if (argc < 2 || JS_ToInt64(ctx, &off, argv[0]) || off < 0)
    return JS_ThrowTypeError(ctx, "readStruct expects (offset, layout)");
  std::vector<bytes::FieldKind> kinds;
  if (!jsLayout(ctx, argv[1], kinds))
    return JS_ThrowTypeError(ctx, "layout must be an array of kind names");
  std::vector<bytes::Field> out;
  if (!bytes::readStruct(**ref, static_cast<size_t>(off), kinds.data(),
                         kinds.size(), out))
    return JS_NULL;
  JSValue arr = JS_NewArray(ctx);
  for (size_t i = 0; i < out.size(); ++i) {
    JSValue v = out[i].kind == bytes::FieldKind::STR
                    ? JS_NewStringLen(ctx, out[i].str.data(), out[i].str.size())
                    : JS_NewFloat64(ctx, out[i].num);
    JS_SetPropertyUint32(ctx, arr, i, v);
  }
  return arr;
}

JSValue ringWait(JSContext *ctx, JSValueConst self, int argc,
                 JSValueConst *argv) {
  auto *ref = thisRegion(ctx, self);
  if (!ref || !*ref)
    return JS_ThrowInternalError(ctx, "region disposed");
  int64_t ms;
  if (argc < 1 || JS_ToInt64(ctx, &ms, argv[0]) || ms < 0)
    return JS_ThrowTypeError(ctx, "ringWait expects timeoutMs");
  return JS_NewFloat64(ctx, static_cast<double>(ring::waitData(
                                **ref, static_cast<uint32_t>(ms))));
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
    JS_SetPropertyStr(ctx, obj, "ringWait",
                      JS_NewCFunction(ctx, ringWait, "ringWait", 1));
  } else {
    // ADR-0113 — proyección ampliada plain (CAS/wait/notify/bytes/
    // string/struct). En ring no aplican: la versión seq no avanza
    // con ring writes (es stream, no latest-value) y cas/get/set son
    // semántica de slots.
    JS_SetPropertyStr(ctx, obj, "cas",
                      JS_NewCFunction(ctx, regionCas, "cas", 3));
    JS_SetPropertyStr(
        ctx, obj, "waitVersion",
        JS_NewCFunction(ctx, regionWaitVersion, "waitVersion", 2));
    JS_SetPropertyStr(ctx, obj, "notify",
                      JS_NewCFunction(ctx, regionNotify, "notify", 0));
    JS_SetPropertyStr(ctx, obj, "buffer",
                      JS_NewCFunction(ctx, regionBuffer, "buffer", 0));
    JS_SetPropertyStr(ctx, obj, "writeBytes",
                      JS_NewCFunction(ctx, regionWriteBytes, "writeBytes", 2));
    JS_SetPropertyStr(ctx, obj, "readBytes",
                      JS_NewCFunction(ctx, regionReadBytes, "readBytes", 2));
    JS_SetPropertyStr(
        ctx, obj, "writeString",
        JS_NewCFunction(ctx, regionWriteString, "writeString", 2));
    JS_SetPropertyStr(ctx, obj, "readString",
                      JS_NewCFunction(ctx, regionReadString, "readString", 1));
    JS_SetPropertyStr(
        ctx, obj, "writeStruct",
        JS_NewCFunction(ctx, regionWriteStruct, "writeStruct", 3));
    JS_SetPropertyStr(ctx, obj, "readStruct",
                      JS_NewCFunction(ctx, regionReadStruct, "readStruct", 2));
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
