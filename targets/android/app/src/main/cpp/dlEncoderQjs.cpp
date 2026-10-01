// dlEncoderQjs.cpp — walker QuickJS del Display List binario (ABI v2)
// Equivalente byte-exacto a encodeDisplayList() de src/transport/format.ts.
// JSON de style/props via JSON.stringify del propio contexto.

#include "dlEncoder.h"
#include "elurYoga.h"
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

  if (kind == "create-node") {
    w.u8(static_cast<uint8_t>(DLOp::CreateNode));
    w.i32(propI32(ctx, op, "id"));
    w.str16(propStr(ctx, op, "type"));
  } else if (kind == "update-text") {
    w.u8(static_cast<uint8_t>(DLOp::UpdateText));
    w.i32(propI32(ctx, op, "id"));
    w.str32(propStr(ctx, op, "value"));
  } else if (kind == "update-style") {
    w.u8(static_cast<uint8_t>(DLOp::UpdateStyle));
    w.i32(propI32(ctx, op, "id"));
    JSValue s = JS_GetPropertyStr(ctx, op, "style");
    encodeStyleQjs(ctx, s, w);
    JS_FreeValue(ctx, s);
  } else if (kind == "update-props") {
    w.u8(static_cast<uint8_t>(DLOp::UpdateProps));
    w.i32(propI32(ctx, op, "id"));
    JSValue p = JS_GetPropertyStr(ctx, op, "changedProps");
    w.str32(jsonStringify(ctx, p));
    JS_FreeValue(ctx, p);
  } else if (kind == "update-semantics") {
    w.u8(static_cast<uint8_t>(DLOp::UpdateSemantics));
    w.i32(propI32(ctx, op, "id"));
    JSValue s = JS_GetPropertyStr(ctx, op, "semantics");
    encodeSemanticsQjs(ctx, s, w);
    JS_FreeValue(ctx, s);
  } else if (kind == "insert-child") {
    w.u8(static_cast<uint8_t>(DLOp::InsertChild));
    w.i32(propI32(ctx, op, "parentId"));
    w.i32(propI32(ctx, op, "childId"));
    w.i32(propI32(ctx, op, "index"));
  } else if (kind == "remove-child") {
    w.u8(static_cast<uint8_t>(DLOp::RemoveChild));
    w.i32(propI32(ctx, op, "parentId"));
    w.i32(propI32(ctx, op, "childId"));
  } else if (kind == "move-child") {
    w.u8(static_cast<uint8_t>(DLOp::MoveChild));
    w.i32(propI32(ctx, op, "parentId"));
    w.i32(propI32(ctx, op, "childId"));
    w.i32(propI32(ctx, op, "index"));
  } else if (kind == "delete-node") {
    w.u8(static_cast<uint8_t>(DLOp::DeleteNode));
    w.i32(propI32(ctx, op, "id"));
  } else if (kind == "attach-event") {
    w.u8(static_cast<uint8_t>(DLOp::AttachEvent));
    w.i32(propI32(ctx, op, "id"));
    w.str16(propStr(ctx, op, "event"));
    w.str16(propStr(ctx, op, "handler"));
    // ADR-0034 (ABI v4): clase de entrega — 1=continuous (coalescible).
    w.u8(propStr(ctx, op, "class") == "continuous" ? 1 : 0);
    // ABI v6 (ADR-0054): contexto de entrega opcional (JSON objeto) —
    // filas template de lista llevan {"key"} del item bindeado.
    JSValue p = JS_GetPropertyStr(ctx, op, "payload");
    if (JS_IsString(p)) {
      w.u8(1);
      w.str32(propStr(ctx, op, "payload"));
    } else {
      w.u8(0);
    }
    JS_FreeValue(ctx, p);
  } else if (kind == "detach-event") {
    w.u8(static_cast<uint8_t>(DLOp::DetachEvent));
    w.i32(propI32(ctx, op, "id"));
    w.str16(propStr(ctx, op, "event"));
  } else if (kind == "nav-push") {
    w.u8(static_cast<uint8_t>(DLOp::NavPush));
    w.str16(propStr(ctx, op, "shellId"));
    w.str16(propStr(ctx, op, "entryId"));
    w.u8(transitionCode(ctx, op));
    navStateQjs(ctx, op, w);
  } else if (kind == "nav-pop") {
    w.u8(static_cast<uint8_t>(DLOp::NavPop));
    w.str16(propStr(ctx, op, "shellId"));
    w.str16(propStr(ctx, op, "entryId"));
    w.u8(transitionCode(ctx, op));
    navStateQjs(ctx, op, w);
  } else if (kind == "nav-replace") {
    w.u8(static_cast<uint8_t>(DLOp::NavReplace));
    w.str16(propStr(ctx, op, "shellId"));
    w.str16(propStr(ctx, op, "fromId"));
    w.str16(propStr(ctx, op, "toId"));
    w.u8(transitionCode(ctx, op));
    navStateQjs(ctx, op, w);
  } else if (kind == "create-platform-view") {
    w.u8(static_cast<uint8_t>(DLOp::CreatePlatformView));
    w.i32(propI32(ctx, op, "id"));
    w.str16(propStr(ctx, op, "module"));
    w.str16(propStr(ctx, op, "view"));
    JSValue p = JS_GetPropertyStr(ctx, op, "props");
    w.str32(JS_IsObject(p) ? jsonStringify(ctx, p) : "");
    JS_FreeValue(ctx, p);
  } else if (kind == "update-platform-view-props") {
    w.u8(static_cast<uint8_t>(DLOp::UpdatePlatformViewProps));
    w.i32(propI32(ctx, op, "id"));
    JSValue p = JS_GetPropertyStr(ctx, op, "changedProps");
    w.str32(jsonStringify(ctx, p));
    JS_FreeValue(ctx, p);
  } else if (kind == "set-platform-view-visible") {
    w.u8(static_cast<uint8_t>(DLOp::SetPlatformViewVisible));
    w.i32(propI32(ctx, op, "id"));
    w.u8(propBool(ctx, op, "visible") ? 1 : 0);
  } else if (kind == "layout") {
    w.u8(static_cast<uint8_t>(DLOp::Layout));
    w.i32(propI32(ctx, op, "id"));
    for (const char *f : {"x", "y", "w", "h"}) {
      JSValue v = JS_GetPropertyStr(ctx, op, f);
      double d = 0;
      JS_ToFloat64(ctx, &d, v);
      w.f32(static_cast<float>(d));
      JS_FreeValue(ctx, v);
    }
  } else if (kind == "set-list-template") {
    // ADR-0054: i32 id · f64 rowHeight · str32 template JSON.
    w.u8(static_cast<uint8_t>(DLOp::SetListTemplate));
    w.i32(propI32(ctx, op, "id"));
    JSValue rh = JS_GetPropertyStr(ctx, op, "rowHeight");
    double rd = 0;
    JS_ToFloat64(ctx, &rd, rh);
    w.f64(rd);
    JS_FreeValue(ctx, rh);
    JSValue t = JS_GetPropertyStr(ctx, op, "template");
    w.str32(jsonStringify(ctx, t));
    JS_FreeValue(ctx, t);
  } else if (kind == "set-list-items") {
    w.u8(static_cast<uint8_t>(DLOp::SetListItems));
    w.i32(propI32(ctx, op, "id"));
    JSValue it = JS_GetPropertyStr(ctx, op, "items");
    w.str32(jsonStringify(ctx, it));
    JS_FreeValue(ctx, it);
  } else if (kind == "list-splice") {
    w.u8(static_cast<uint8_t>(DLOp::ListSplice));
    w.i32(propI32(ctx, op, "id"));
    w.i32(propI32(ctx, op, "index"));
    w.i32(propI32(ctx, op, "removeCount"));
    JSValue it = JS_GetPropertyStr(ctx, op, "items");
    w.str32(JS_IsArray(it) ? jsonStringify(ctx, it) : "");
    JS_FreeValue(ctx, it);
  } else if (kind == "list-update") {
    // ADR-0060: patch por key — str32 fieldsJson + str32 removedJson.
    w.u8(static_cast<uint8_t>(DLOp::ListUpdate));
    w.i32(propI32(ctx, op, "id"));
    w.str16(propStr(ctx, op, "key"));
    JSValue f = JS_GetPropertyStr(ctx, op, "fields");
    w.str32(jsonStringify(ctx, f));
    JS_FreeValue(ctx, f);
    JSValue rm = JS_GetPropertyStr(ctx, op, "removed");
    w.str32(JS_IsArray(rm) ? jsonStringify(ctx, rm) : "[]");
    JS_FreeValue(ctx, rm);
  } else if (kind == "list-move") {
    w.u8(static_cast<uint8_t>(DLOp::ListMove));
    w.i32(propI32(ctx, op, "id"));
    w.i32(propI32(ctx, op, "from"));
    w.i32(propI32(ctx, op, "to"));
  } else if (kind == "reset-node") {
    // ADR-0057: i32 id — reset de estado efímero al rebind.
    w.u8(static_cast<uint8_t>(DLOp::ResetNode));
    w.i32(propI32(ctx, op, "id"));
  } else if (kind == "batch-update") {
    JSValue inner = JS_GetPropertyStr(ctx, op, "ops");
    if (JS_IsArray(inner))
      encodeOpsQjs(ctx, inner, w);
    JS_FreeValue(ctx, inner);
  }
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
