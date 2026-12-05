// dlEncoderQjs.cpp — walker QuickJS del Display List binario (ABI v2)
// Equivalente byte-exacto a encodeDisplayList() de src/transport/format.ts.
// JSON de style/props via JSON.stringify del propio contexto.

#include "dlEncoder.h"
#include "elurLayout.h"
#include "quickjs.h"
#include <string>

namespace elur {

static std::string propStr(JSContext *ctx, JSValueConst o, const char *name) {
  JSValue v = JS_GetPropertyStr(ctx, o, name);
  const char *s = JS_ToCString(ctx, v);
  std::string out = s ? s : "";
  JS_FreeCString(ctx, s);
  JS_FreeValue(ctx, v);
  return out;
}

static int32_t propI32(JSContext *ctx, JSValueConst o, const char *name) {
  JSValue v = JS_GetPropertyStr(ctx, o, name);
  int32_t n = 0;
  JS_ToInt32(ctx, &n, v);
  JS_FreeValue(ctx, v);
  return n;
}

static bool propBool(JSContext *ctx, JSValueConst o, const char *name) {
  JSValue v = JS_GetPropertyStr(ctx, o, name);
  int b = JS_ToBool(ctx, v);
  JS_FreeValue(ctx, v);
  return b != 0;
}

static std::string jsonStringify(JSContext *ctx, JSValueConst v) {
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue json = JS_GetPropertyStr(ctx, global, "JSON");
  JSValue stringify = JS_GetPropertyStr(ctx, json, "stringify");
  JSValue r = JS_Call(ctx, stringify, json, 1, &v);
  // stringify puede lanzar (circular, BigInt, OOM): la excepción queda
  // armada en el runtime aunque devolvamos "" — consumirla aquí o
  // contamina el siguiente JS_Call con un error ajeno y tardío.
  if (JS_IsException(r)) {
    JSValue exc = JS_GetException(ctx);
    JS_FreeValue(ctx, exc);
  }
  const char *s = JS_IsString(r) ? JS_ToCString(ctx, r) : nullptr;
  std::string out = s ? s : "";
  JS_FreeCString(ctx, s);
  JS_FreeValue(ctx, r);
  JS_FreeValue(ctx, stringify);
  JS_FreeValue(ctx, json);
  JS_FreeValue(ctx, global);
  return out;
}

// ABI v5 (ADR-0050): style como entradas tipadas — i32 count +
// [str16 key · u8 tag · f64|str16|∅]. El objeto Style solo admite
// number|string|null — no hay JSON embebido en el camino caliente.
static void encodeStyleQjs(JSContext *ctx, JSValueConst style, DLBuf &w) {
  JSPropertyEnum *ptab = nullptr;
  uint32_t plen = 0;
  if (!JS_IsObject(style) ||
      JS_GetOwnPropertyNames(ctx, &ptab, &plen, style,
                             JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    w.i32(0);
    return;
  }
  w.i32(static_cast<int32_t>(plen));
  for (uint32_t i = 0; i < plen; i++) {
    JSAtom atom = ptab[i].atom;
    JSValue kval = JS_AtomToValue(ctx, atom);
    const char *kstr = JS_ToCString(ctx, kval);
    w.str16(kstr ? kstr : "");
    JS_FreeCString(ctx, kstr);
    JS_FreeValue(ctx, kval);
    JSValue v = JS_GetProperty(ctx, style, atom);
    if (JS_IsNumber(v)) {
      double d = 0;
      JS_ToFloat64(ctx, &d, v);
      w.u8(0);
      w.f64(d);
    } else if (JS_IsString(v)) {
      const char *s = JS_ToCString(ctx, v);
      w.u8(1);
      w.str16(s ? s : "");
      JS_FreeCString(ctx, s);
    } else {
      w.u8(2); // null/undefined/otro → retirada de la clave
    }
    JS_FreeValue(ctx, v);
  }
  JS_FreePropertyEnum(ctx, ptab, plen);
}

// ADR-0108 — entries de update-semantics: idéntico a encodeStyleQjs +
// tag 3 = bool(u8) — el vocabulario a11y es mayormente flags.
static void encodeSemanticsQjs(JSContext *ctx, JSValueConst sem, DLBuf &w) {
  JSPropertyEnum *ptab = nullptr;
  uint32_t plen = 0;
  if (!JS_IsObject(sem) ||
      JS_GetOwnPropertyNames(ctx, &ptab, &plen, sem,
                             JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    w.i32(0);
    return;
  }
  w.i32(static_cast<int32_t>(plen));
  for (uint32_t i = 0; i < plen; i++) {
    JSAtom atom = ptab[i].atom;
    JSValue kval = JS_AtomToValue(ctx, atom);
    const char *kstr = JS_ToCString(ctx, kval);
    w.str16(kstr ? kstr : "");
    JS_FreeCString(ctx, kstr);
    JS_FreeValue(ctx, kval);
    JSValue v = JS_GetProperty(ctx, sem, atom);
    if (JS_IsBool(v)) {
      w.u8(3);
      w.u8(JS_ToBool(ctx, v) ? 1 : 0);
    } else if (JS_IsNumber(v)) {
      double d = 0;
      JS_ToFloat64(ctx, &d, v);
      w.u8(0);
      w.f64(d);
    } else if (JS_IsString(v)) {
      const char *s = JS_ToCString(ctx, v);
      w.u8(1);
      w.str16(s ? s : "");
      JS_FreeCString(ctx, s);
    } else {
      w.u8(2); // null/undefined/otro → retirada de la clave
    }
    JS_FreeValue(ctx, v);
  }
  JS_FreePropertyEnum(ctx, ptab, plen);
}

static uint8_t transitionCode(JSContext *ctx, JSValueConst op) {
  JSValue t = JS_GetPropertyStr(ctx, op, "transition");
  uint8_t code = 0;
  if (JS_IsObject(t)) {
    std::string kind = propStr(ctx, t, "kind");
    if (kind == "none")
      code = 1;
    else if (kind == "custom")
      code = 2;
  }
  JS_FreeValue(ctx, t);
  return code;
}

// ADR-0032: estado post-commit autoritativo de las ops nav-*
// (u16 depth · u8 navV · u8 n · str16 stack[n]).
static void navStateQjs(JSContext *ctx, JSValueConst op, DLBuf &w) {
  w.u16(static_cast<uint32_t>(propI32(ctx, op, "depth")));
  w.u8(static_cast<uint8_t>(propI32(ctx, op, "v")));
  JSValue stack = JS_GetPropertyStr(ctx, op, "stack");
  int64_t n = 0;
  if (JS_IsArray(stack)) {
    JSValue lv = JS_GetPropertyStr(ctx, stack, "length");
    JS_ToInt64(ctx, &n, lv);
    JS_FreeValue(ctx, lv);
  }
  // >0xff no cabe en el prefijo u8: fail-fast — truncar escribiría más
  // str16 de los que el decoder lee (espejo del guard de format.ts).
  if (n > 0xff) {
    JS_FreeValue(ctx, stack);
    throw std::overflow_error("navState stack overflow");
  }
  w.u8(static_cast<uint8_t>(n));
  for (int64_t i = 0; i < n; i++) {
    JSValue e = JS_GetPropertyUint32(ctx, stack, static_cast<uint32_t>(i));
    const char *s = JS_ToCString(ctx, e);
    w.str16(s ? s : "");
    JS_FreeCString(ctx, s);
    JS_FreeValue(ctx, e);
  }
  JS_FreeValue(ctx, stack);
}

static void encodeOpQjs(JSContext *ctx, JSValueConst op, DLBuf &w);
static void encodeOpsQjs(JSContext *ctx, JSValueConst ops, DLBuf &w);

// ADR-0119 — adaptador Obj del vocabulario wire generado (dlOps.inc):
// la tabla canónica wireSchema define op→campos; este adaptador es lo
// único engine-specific (cómo leer props de un JSValue).
class ObjQjs {
  JSContext *ctx;
  JSValueConst v;

public:
  ObjQjs(JSContext *c, JSValueConst o) : ctx(c), v(o) {}
  bool isStr(const char *n) const {
    JSValue p = JS_GetPropertyStr(ctx, v, n);
    bool r = JS_IsString(p);
    JS_FreeValue(ctx, p);
    return r;
  }
  bool isObj(const char *n) const {
    JSValue p = JS_GetPropertyStr(ctx, v, n);
    bool r = JS_IsObject(p);
    JS_FreeValue(ctx, p);
    return r;
  }
  bool isArr(const char *n) const {
    JSValue p = JS_GetPropertyStr(ctx, v, n);
    bool r = JS_IsArray(p);
    JS_FreeValue(ctx, p);
    return r;
  }
  int32_t i32(const char *n) const { return propI32(ctx, v, n); }
  double num(const char *n) const {
    JSValue p = JS_GetPropertyStr(ctx, v, n);
    double d = 0;
    JS_ToFloat64(ctx, &d, p);
    JS_FreeValue(ctx, p);
    return d;
  }
  bool b(const char *n) const { return propBool(ctx, v, n); }
  std::string s(const char *n) const { return propStr(ctx, v, n); }
  std::string json(const char *n) const {
    JSValue p = JS_GetPropertyStr(ctx, v, n);
    std::string r = jsonStringify(ctx, p);
    JS_FreeValue(ctx, p);
    return r;
  }
  void entries(const char *n, bool sem, DLBuf &w) const {
    JSValue p = JS_GetPropertyStr(ctx, v, n);
    if (sem)
      encodeSemanticsQjs(ctx, p, w);
    else
      encodeStyleQjs(ctx, p, w);
    JS_FreeValue(ctx, p);
  }
  void navState(DLBuf &w) const { navStateQjs(ctx, v, w); }
  // ABI v11 (ADR-0165): u8 kind; custom(2) → str32 JSON del spec
  // resuelto (name + duration? + def?).
  void transition(DLBuf &w) const {
    uint8_t code = elur::transitionCode(ctx, v);
    w.u8(code);
    if (code == 2) {
      JSValue t = JS_GetPropertyStr(ctx, v, "transition");
      w.str32(jsonStringify(ctx, t));
      JS_FreeValue(ctx, t);
    }
  }
};

static void encodeOpsQjs(JSContext *ctx, JSValueConst ops, DLBuf &w) {
  JSValue lv = JS_GetPropertyStr(ctx, ops, "length");
  int64_t n = 0;
  JS_ToInt64(ctx, &n, lv);
  JS_FreeValue(ctx, lv);
  for (int64_t i = 0; i < n; i++) {
    JSValue v = JS_GetPropertyUint32(ctx, ops, static_cast<uint32_t>(i));
    if (JS_IsObject(v))
      encodeOpQjs(ctx, v, w);
    JS_FreeValue(ctx, v);
  }
}

static void encodeOpQjs(JSContext *ctx, JSValueConst op, DLBuf &w) {
  const std::string kind = propStr(ctx, op, "op");
  // batch-update: contenedor JS-side — se expande a hojas, no viaja.
  if (kind == "batch-update") {
    JSValue inner = JS_GetPropertyStr(ctx, op, "ops");
    if (JS_IsArray(inner))
      encodeOpsQjs(ctx, inner, w);
    JS_FreeValue(ctx, inner);
    return;
  }
  // ADR-0119: emit por op derivado del esquema canónico (dlOps.inc).
  ObjQjs o(ctx, op);
#include "dlOps.inc"
}

// Cuenta ops reales tras expandir batch-update recursivamente (header
// opCount) — espejo de countExpandedOps en src/transport/format.ts: el
// contenedor no viaja al wire, solo sus hojas; un batch anidado cuenta
// sus propias hojas, no 1 (U15).
static int32_t countOpsQjs(JSContext *ctx, JSValueConst ops) {
  JSValue lv = JS_GetPropertyStr(ctx, ops, "length");
  int64_t size = 0;
  JS_ToInt64(ctx, &size, lv);
  JS_FreeValue(ctx, lv);
  int32_t n = 0;
  for (int64_t i = 0; i < size; i++) {
    JSValue v = JS_GetPropertyUint32(ctx, ops, static_cast<uint32_t>(i));
    if (JS_IsObject(v) && propStr(ctx, v, "op") == "batch-update") {
      JSValue inner = JS_GetPropertyStr(ctx, v, "ops");
      if (JS_IsArray(inner))
        n += countOpsQjs(ctx, inner);
      JS_FreeValue(ctx, inner);
    } else if (JS_IsObject(v)) {
      n++;
    }
    JS_FreeValue(ctx, v);
  }
  return n;
}

// P1-TREE: el árbol Yoga observa el stream de ops (estructura + style).
static void yogaObserveOpQjs(JSContext *ctx, JSValueConst op) {
  const std::string kind = propStr(ctx, op, "op");
  if (kind == "create-node") {
    yogaCreateNode(propI32(ctx, op, "id"), propStr(ctx, op, "type"));
  } else if (kind == "create-platform-view") {
    yogaCreateNode(propI32(ctx, op, "id"), "platform-view");
  } else if (kind == "insert-child") {
    yogaInsertChild(propI32(ctx, op, "parentId"), propI32(ctx, op, "childId"),
                    propI32(ctx, op, "index"));
  } else if (kind == "remove-child") {
    yogaRemoveChild(propI32(ctx, op, "parentId"), propI32(ctx, op, "childId"));
  } else if (kind == "move-child") {
    yogaMoveChild(propI32(ctx, op, "parentId"), propI32(ctx, op, "childId"),
                  propI32(ctx, op, "index"));
  } else if (kind == "delete-node") {
    yogaDeleteNode(propI32(ctx, op, "id"));
  } else if (kind == "update-style") {
    int id = propI32(ctx, op, "id");
    JSValue style = JS_GetPropertyStr(ctx, op, "style");
    if (JS_IsObject(style)) {
      JSPropertyEnum *props = nullptr;
      uint32_t plen = 0;
      if (JS_GetOwnPropertyNames(ctx, &props, &plen, style,
                                 JS_GPN_STRING_MASK) == 0) {
        for (uint32_t i = 0; i < plen; i++) {
          JSValue key = JS_AtomToValue(ctx, props[i].atom);
          const char *ks = JS_ToCString(ctx, key);
          JSValue val = JS_GetProperty(ctx, style, props[i].atom);
          if (JS_IsNumber(val)) {
            double d = 0;
            JS_ToFloat64(ctx, &d, val);
            yogaSetStyle(id, ks ? ks : "", d, "", true);
          } else if (JS_IsString(val)) {
            const char *vs = JS_ToCString(ctx, val);
            yogaSetStyle(id, ks ? ks : "", 0, vs ? vs : "", false);
            JS_FreeCString(ctx, vs);
          } else if (JS_IsNull(val) || JS_IsUndefined(val)) {
            // ADR-0122: null/undefined = valor ausente — viaja como str
            // vacío: `layout` lo toma como off, el resto no-op.
            yogaSetStyle(id, ks ? ks : "", 0, "", false);
          }
          JS_FreeValue(ctx, val);
          JS_FreeCString(ctx, ks);
          JS_FreeValue(ctx, key);
        }
        JS_FreePropertyEnum(ctx, props, plen);
      }
    }
    JS_FreeValue(ctx, style);
  } else if (kind == "batch-update") {
    JSValue inner = JS_GetPropertyStr(ctx, op, "ops");
    if (JS_IsArray(inner)) {
      JSValue lv = JS_GetPropertyStr(ctx, inner, "length");
      int64_t n = 0;
      JS_ToInt64(ctx, &n, lv);
      JS_FreeValue(ctx, lv);
      for (int64_t i = 0; i < n; i++) {
        JSValue v = JS_GetPropertyUint32(ctx, inner, static_cast<uint32_t>(i));
        if (JS_IsObject(v))
          yogaObserveOpQjs(ctx, v);
        JS_FreeValue(ctx, v);
      }
    }
    JS_FreeValue(ctx, inner);
  }
}

} // namespace elur

// API pública del encoder quickjs — usada por elurBridge.cpp.
void elurEncodeFrameQjs(JSContext *ctx, int32_t frame, JSValueConst ops,
                        elur::DLBuf &w) {
  w.header(frame, elur::countOpsQjs(ctx, ops));
  elur::encodeOpsQjs(ctx, ops, w);
}

// Observa ops → árbol Yoga C++ y, si dirty + viewport, emite ops layout
// al final del frame (P1-TREE).
void elurYogaObserveAndLayoutQjs(JSContext *ctx, JSValueConst ops,
                                 elur::DLBuf &buf) {
  JSValue lv = JS_GetPropertyStr(ctx, ops, "length");
  int64_t n = 0;
  JS_ToInt64(ctx, &n, lv);
  JS_FreeValue(ctx, lv);
  for (int64_t i = 0; i < n; i++) {
    JSValue v = JS_GetPropertyUint32(ctx, ops, static_cast<uint32_t>(i));
    if (JS_IsObject(v))
      elur::yogaObserveOpQjs(ctx, v);
    JS_FreeValue(ctx, v);
  }
  buf.addOpCount(elur::yogaLayoutIfDirty(buf));
}
