// dlEncoderJsi.cpp — walker jsi del Display List binario (ABI v2)
// Equivalente byte-exacto a encodeDisplayList() de src/transport/format.ts.
// JSON de style/props via la propia JSON.stringify del runtime — no puede
// divergir del path JS.

#include "dlEncoder.h"
#include "elurLayout.h"
#include <hermes/hermes.h>
#include <jsi/jsi.h>
#include <string>

using namespace facebook;

namespace elur {

static inline std::string propStr(jsi::Runtime &rt, const jsi::Object &o,
                                  const char *name) {
  auto v = o.getProperty(rt, name);
  return v.isString() ? v.asString(rt).utf8(rt) : std::string();
}

static inline int32_t propI32(jsi::Runtime &rt, const jsi::Object &o,
                              const char *name) {
  auto v = o.getProperty(rt, name);
  return v.isNumber() ? static_cast<int32_t>(v.asNumber()) : 0;
}

static inline bool propBool(jsi::Runtime &rt, const jsi::Object &o,
                            const char *name) {
  auto v = o.getProperty(rt, name);
  return v.isBool() ? v.getBool() : false;
}

// JSON.stringify(v) via el propio runtime — bytes idénticos al encoder JS.
static std::string jsonStringify(jsi::Runtime &rt, const jsi::Value &v) {
  auto json = rt.global().getPropertyAsObject(rt, "JSON");
  auto stringify = json.getPropertyAsFunction(rt, "stringify");
  auto r = stringify.call(rt, v);
  return r.isString() ? r.asString(rt).utf8(rt) : std::string();
}

// TransitionSpec.kind → u8 (system=0, none=1, custom=2)
static uint8_t transitionCode(jsi::Runtime &rt, const jsi::Object &op) {
  auto t = op.getProperty(rt, "transition");
  if (!t.isObject())
    return 0;
  auto kind = propStr(rt, t.asObject(rt), "kind");
  if (kind == "none")
    return 1;
  if (kind == "custom")
    return 2;
  return 0;
}

// ADR-0032: estado post-commit autoritativo de las ops nav-*
// (u16 depth · u8 navV · u8 n · str16 stack[n]).
static void navStateJsi(jsi::Runtime &rt, const jsi::Object &op, DLBuf &w) {
  w.u16(static_cast<uint32_t>(propI32(rt, op, "depth")));
  w.u8(static_cast<uint8_t>(propI32(rt, op, "v")));
  auto stack = op.getProperty(rt, "stack");
  size_t n = 0;
  jsi::Array arr(rt, 0);
  bool has = stack.isObject() && stack.asObject(rt).isArray(rt);
  if (has) {
    arr = stack.asObject(rt).asArray(rt);
    n = arr.size(rt);
  }
  // >0xff no cabe en el prefijo u8: fail-fast (espejo de format.ts).
  if (n > 0xff) {
    throw std::overflow_error("navState stack overflow");
  }
  w.u8(static_cast<uint8_t>(n));
  for (size_t i = 0; i < n; i++) {
    auto e = arr.getValueAtIndex(rt, i);
    w.str16(e.isString() ? e.asString(rt).utf8(rt) : std::string());
  }
}

// ABI v5 (ADR-0050): style como entradas tipadas — i32 count +
// [str16 key · u8 tag · f64|str16|∅]. Mismo layout que el encoder JS
// y el QJS — la paridad byte-exacta la verifica enc-parity on-device.
static void encodeStyleJsi(jsi::Runtime &rt, const jsi::Value &styleV,
                           DLBuf &w) {
  if (!styleV.isObject()) {
    w.i32(0);
    return;
  }
  auto obj = styleV.asObject(rt);
  auto names = obj.getPropertyNames(rt);
  size_t n = names.size(rt);
  w.i32(static_cast<int32_t>(n));
  for (size_t i = 0; i < n; i++) {
    auto kv = names.getValueAtIndex(rt, i);
    if (!kv.isString())
      continue;
    auto kstr = kv.asString(rt).utf8(rt);
    w.str16(kstr);
    auto v = obj.getProperty(rt, kstr.c_str());
    if (v.isNumber()) {
      w.u8(0);
      w.f64(v.asNumber());
    } else if (v.isString()) {
      w.u8(1);
      w.str16(v.asString(rt).utf8(rt));
    } else {
      w.u8(2); // null/undefined/otro → retirada de la clave
    }
  }
}

// ADR-0108 — entries de update-semantics: idéntico a encodeStyleJsi +
// tag 3 = bool(u8) — el vocabulario a11y es mayormente flags.
static void encodeSemanticsJsi(jsi::Runtime &rt, const jsi::Value &semV,
                               DLBuf &w) {
  if (!semV.isObject()) {
    w.i32(0);
    return;
  }
  auto obj = semV.asObject(rt);
  auto names = obj.getPropertyNames(rt);
  size_t n = names.size(rt);
  w.i32(static_cast<int32_t>(n));
  for (size_t i = 0; i < n; i++) {
    auto kv = names.getValueAtIndex(rt, i);
    if (!kv.isString())
      continue;
    auto kstr = kv.asString(rt).utf8(rt);
    w.str16(kstr);
    auto v = obj.getProperty(rt, kstr.c_str());
    if (v.isBool()) {
      w.u8(3);
      w.u8(v.getBool() ? 1 : 0);
    } else if (v.isNumber()) {
      w.u8(0);
      w.f64(v.asNumber());
    } else if (v.isString()) {
      w.u8(1);
      w.str16(v.asString(rt).utf8(rt));
    } else {
      w.u8(2); // null/undefined/otro → retirada de la clave
    }
  }
}

// Expande batch-update (igual que el encoder JS: op contenedora no viaja).
static void encodeOpJsi(jsi::Runtime &rt, const jsi::Object &op, DLBuf &w);

// ADR-0119 — adaptador Obj del vocabulario wire generado (dlOps.inc):
// la tabla canónica wireSchema define op→campos; este adaptador es lo
// único engine-specific (cómo leer props de un jsi::Object).
class ObjJsi {
  jsi::Runtime &rt;
  const jsi::Object &o;

public:
  ObjJsi(jsi::Runtime &r, const jsi::Object &ob) : rt(r), o(ob) {}
  bool isStr(const char *n) const { return o.getProperty(rt, n).isString(); }
  bool isObj(const char *n) const { return o.getProperty(rt, n).isObject(); }
  bool isArr(const char *n) const {
    auto p = o.getProperty(rt, n);
    return p.isObject() && p.asObject(rt).isArray(rt);
  }
  int32_t i32(const char *n) const { return propI32(rt, o, n); }
  double num(const char *n) const {
    auto p = o.getProperty(rt, n);
    return p.isNumber() ? p.asNumber() : 0.0;
  }
  bool b(const char *n) const { return propBool(rt, o, n); }
  std::string s(const char *n) const { return propStr(rt, o, n); }
  std::string json(const char *n) const {
    return jsonStringify(rt, o.getProperty(rt, n));
  }
  void entries(const char *n, bool sem, DLBuf &w) const {
    auto p = o.getProperty(rt, n);
    if (sem)
      encodeSemanticsJsi(rt, p, w);
    else
      encodeStyleJsi(rt, p, w);
  }
  void navState(DLBuf &w) const { navStateJsi(rt, o, w); }
  // ABI v11 (ADR-0165): u8 kind; custom(2) → str32 JSON del spec
  // resuelto (name + duration? + def?).
  void transition(DLBuf &w) const {
    uint8_t code = elur::transitionCode(rt, o);
    w.u8(code);
    if (code == 2) {
      auto t = o.getProperty(rt, "transition");
      w.str32(jsonStringify(rt, t));
    }
  }
};

static void encodeOpsJsi(jsi::Runtime &rt, const jsi::Array &ops, DLBuf &w) {
  size_t n = ops.size(rt);
  for (size_t i = 0; i < n; i++) {
    auto v = ops.getValueAtIndex(rt, i);
    if (v.isObject())
      encodeOpJsi(rt, v.asObject(rt), w);
  }
}

static void encodeOpJsi(jsi::Runtime &rt, const jsi::Object &op, DLBuf &w) {
  const std::string kind = propStr(rt, op, "op");
  // batch-update: contenedor JS-side — se expande a hojas, no viaja.
  if (kind == "batch-update") {
    auto inner = op.getProperty(rt, "ops");
    if (inner.isObject() && inner.asObject(rt).isArray(rt)) {
      encodeOpsJsi(rt, inner.asObject(rt).asArray(rt), w);
    }
    return;
  }
  // ADR-0119: emit por op derivado del esquema canónico (dlOps.inc).
  ObjJsi o(rt, op);
#include "dlOps.inc"
}

// Cuenta ops reales tras expandir batch-update recursivamente (header
// opCount) — espejo de countExpandedOps en src/transport/format.ts: el
// contenedor no viaja al wire, solo sus hojas; un batch anidado cuenta
// sus propias hojas, no 1 (U15).
static int32_t countOpsJsi(jsi::Runtime &rt, const jsi::Array &ops) {
  int32_t n = 0;
  size_t size = ops.size(rt);
  for (size_t i = 0; i < size; i++) {
    auto v = ops.getValueAtIndex(rt, i);
    if (!v.isObject())
      continue;
    auto o = v.asObject(rt);
    if (propStr(rt, o, "op") == "batch-update") {
      auto inner = o.getProperty(rt, "ops");
      if (inner.isObject() && inner.asObject(rt).isArray(rt))
        n += countOpsJsi(rt, inner.asObject(rt).asArray(rt));
    } else {
      n++;
    }
  }
  return n;
}

// P1-TREE: el árbol Yoga observa el stream de ops (estructura + style).
static void yogaObserveOpJsi(jsi::Runtime &rt, const jsi::Object &op) {
  const std::string kind = propStr(rt, op, "op");
  if (kind == "create-node") {
    yogaCreateNode(propI32(rt, op, "id"), propStr(rt, op, "type"));
  } else if (kind == "create-platform-view") {
    yogaCreateNode(propI32(rt, op, "id"), "platform-view");
  } else if (kind == "insert-child") {
    yogaInsertChild(propI32(rt, op, "parentId"), propI32(rt, op, "childId"),
                    propI32(rt, op, "index"));
  } else if (kind == "remove-child") {
    yogaRemoveChild(propI32(rt, op, "parentId"), propI32(rt, op, "childId"));
  } else if (kind == "move-child") {
    yogaMoveChild(propI32(rt, op, "parentId"), propI32(rt, op, "childId"),
                  propI32(rt, op, "index"));
  } else if (kind == "delete-node") {
    yogaDeleteNode(propI32(rt, op, "id"));
  } else if (kind == "update-style") {
    int id = propI32(rt, op, "id");
    auto s = op.getProperty(rt, "style");
    if (!s.isObject())
      return;
    auto so = s.asObject(rt);
    auto names = so.getPropertyNames(rt);
    size_t n = names.size(rt);
    for (size_t i = 0; i < n; i++) {
      auto kv = names.getValueAtIndex(rt, i);
      if (!kv.isString())
        continue;
      std::string key = kv.asString(rt).utf8(rt);
      auto val = so.getProperty(rt, key.c_str());
      if (val.isNumber()) {
        yogaSetStyle(id, key, val.asNumber(), "", true);
      } else if (val.isString()) {
        yogaSetStyle(id, key, 0, val.asString(rt).utf8(rt), false);
      } else if (val.isNull() || val.isUndefined()) {
        // ADR-0122: null/undefined = valor ausente — str vacío: `layout`
        // lo toma como off, el resto no-op.
        yogaSetStyle(id, key, 0, "", false);
      }
    }
  } else if (kind == "batch-update") {
    auto inner = op.getProperty(rt, "ops");
    if (inner.isObject() && inner.asObject(rt).isArray(rt)) {
      auto arr = inner.asObject(rt).asArray(rt);
      size_t n = arr.size(rt);
      for (size_t i = 0; i < n; i++) {
        auto v = arr.getValueAtIndex(rt, i);
        if (v.isObject())
          yogaObserveOpJsi(rt, v.asObject(rt));
      }
    }
  }
}

} // namespace elur

// API pública del encoder jsi — usada por elurBridgeHermes.
void elurEncodeFrameJsi(jsi::Runtime &rt, int32_t frame, const jsi::Array &ops,
                        elur::DLBuf &w) {
  w.header(frame, elur::countOpsJsi(rt, ops));
  elur::encodeOpsJsi(rt, ops, w);
}

// Observa ops → árbol Yoga C++ y, si dirty + viewport, emite ops layout
// al final del frame (P1-TREE).
void elurYogaObserveAndLayoutJsi(jsi::Runtime &rt, const jsi::Array &ops,
                                 elur::DLBuf &buf) {
  size_t n = ops.size(rt);
  for (size_t i = 0; i < n; i++) {
    auto v = ops.getValueAtIndex(rt, i);
    if (v.isObject())
      elur::yogaObserveOpJsi(rt, v.asObject(rt));
  }
  buf.addOpCount(elur::yogaLayoutIfDirty(buf));
}
