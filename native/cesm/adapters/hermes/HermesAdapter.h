// CONTRATO CESM (§6.4.5/§6.4.6, ADR-0055) — adapter Hermes (JSI).
// Misma proyección JS que QuickJS: ElurSharedMemory.attach(name) →
// region { get/set/readAll/writeAll/version/dispose }. La proyección
// es un jsi::HostObject que retiene shared_ptr<Region>: el GC de
// Hermes destruye el HostObject y suelta la referencia — la región
// nunca se libera con una proyección viva (§6.4.7).
// Platform-agnostic: JSI existe en Android e iOS por igual.
#pragma once

#include <memory>
#include <string>
#include <vector>

#include "../../core/Bytes.h"
#include "../../core/Core.h"
#include "../../core/Ring.h"
#include "../../core/Slots.h"
#include "jsi/jsi.h"

namespace elur::cesm::hermes_adapter {

namespace jsi = facebook::jsi;

class RegionObject : public jsi::HostObject {
public:
  explicit RegionObject(std::shared_ptr<Region> region)
      : region_(std::move(region)) {}

  jsi::Value get(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    const std::string m = name.utf8(rt);
    if (m == "get") {
      return jsi::Function::createFromHostFunction(
          rt, name, 1,
          [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
                 size_t n) {
            if (!region_)
              throw jsi::JSError(rt, "region disposed");
            if (n < 1 || !args[0].isNumber())
              throw jsi::JSError(rt, "get expects a slot index");
            double out;
            if (!slots::read(*region_, static_cast<size_t>(args[0].asNumber()),
                             out))
              throw jsi::JSError(rt, "slot out of bounds");
            return jsi::Value(out);
          });
    }
    if (m == "set") {
      return jsi::Function::createFromHostFunction(
          rt, name, 2,
          [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
                 size_t n) {
            if (!region_)
              throw jsi::JSError(rt, "region disposed");
            if (n < 2 || !args[0].isNumber() || !args[1].isNumber())
              throw jsi::JSError(rt, "set expects (index, value)");
            if (!slots::write(*region_, static_cast<size_t>(args[0].asNumber()),
                              args[1].asNumber()))
              throw jsi::JSError(rt, "slot out of bounds or read-only");
            return jsi::Value::undefined();
          });
    }
    if (m == "readAll") {
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *,
                 size_t) {
            if (!region_)
              throw jsi::JSError(rt, "region disposed");
            const size_t n = slots::slotCount(*region_);
            std::vector<double> buf(n);
            slots::readAll(*region_, buf.data(), n);
            jsi::Array arr = jsi::Array(rt, n);
            for (size_t i = 0; i < n; ++i)
              arr.setValueAtIndex(rt, i, buf[i]);
            return jsi::Value(rt, arr);
          });
    }
    if (m == "writeAll") {
      return jsi::Function::createFromHostFunction(
          rt, name, 1,
          [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
                 size_t n) {
            if (!region_)
              throw jsi::JSError(rt, "region disposed");
            if (n < 1 || !args[0].isObject() ||
                !args[0].asObject(rt).isArray(rt))
              throw jsi::JSError(rt, "writeAll expects an array");
            jsi::Array a = args[0].asObject(rt).asArray(rt);
            const size_t len = a.length(rt);
            if (len > slots::slotCount(*region_))
              throw jsi::JSError(rt, "array larger than region slots");
            std::vector<double> buf(len);
            for (size_t i = 0; i < len; ++i)
              buf[i] = a.getValueAtIndex(rt, i).asNumber();
            if (!slots::writeAll(*region_, buf.data(), len))
              throw jsi::JSError(rt, "region is read-only");
            return jsi::Value::undefined();
          });
    }
    if (m == "version") {
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *,
                 size_t) {
            if (!region_)
              throw jsi::JSError(rt, "region disposed");
            return jsi::Value(static_cast<double>(slots::version(*region_)));
          });
    }
    // ── ADR-0113: CAS, wait/notify, bytes, strings, structs ─────────
    // (mismo gate que QuickJS: métodos plain solo en mode:"plain" —
    // sobre un ring son semántica de slots sobre un stream de bytes).
    const bool isRing = region_ && region_->options().mode == RegionMode::Ring;
    if (!isRing && m == "cas") {
      return jsi::Function::createFromHostFunction(
          rt, name, 3,
          [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
                 size_t n) {
            if (!region_)
              throw jsi::JSError(rt, "region disposed");
            if (n < 3 || !args[0].isNumber() || !args[1].isNumber() ||
                !args[2].isNumber())
              throw jsi::JSError(rt, "cas expects (index, expected, value)");
            return jsi::Value(
                slots::cas(*region_, static_cast<size_t>(args[0].asNumber()),
                           args[1].asNumber(), args[2].asNumber()));
          });
    }
    if (!isRing && m == "waitVersion") {
      return jsi::Function::createFromHostFunction(
          rt, name, 2,
          [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
                 size_t n) {
            if (!region_)
              throw jsi::JSError(rt, "region disposed");
            if (n < 2 || !args[0].isNumber() || !args[1].isNumber())
              throw jsi::JSError(rt, "waitVersion expects (version, ms)");
            const uint64_t cur = slots::waitVersion(
                *region_, static_cast<uint64_t>(args[0].asNumber()),
                static_cast<uint32_t>(args[1].asNumber()));
            return jsi::Value(static_cast<double>(cur));
          });
    }
    if (!isRing && m == "notify") {
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *,
                 size_t) {
            if (!region_)
              throw jsi::JSError(rt, "region disposed");
            slots::notify(*region_);
            return jsi::Value::undefined();
          });
    }
    if (!isRing && m == "buffer") {
      // ArrayBuffer zero-copy sobre data(): sin seqlock — el llamador
      // reevalúa version() para detectar escrituras concurrentes.
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *,
                 size_t) {
            if (!region_)
              throw jsi::JSError(rt, "region disposed");
            struct SharedBuf : jsi::MutableBuffer {
              std::shared_ptr<Region> ref;
              size_t size() const override { return ref->byteLength(); }
              uint8_t *data() override { return ref->data(); }
            };
            auto buf = std::make_unique<SharedBuf>();
            buf->ref = region_;
            return jsi::Value(rt, jsi::ArrayBuffer(rt, std::move(buf)));
          });
    }
    if (!isRing && (m == "writeBytes" || m == "readBytes" || m == "writeString" ||
        m == "readString" || m == "writeStruct" || m == "readStruct")) {
      return jsi::Function::createFromHostFunction(
          rt, name, 3,
          [this, m](jsi::Runtime &rt, const jsi::Value &,
                    const jsi::Value *args, size_t n) -> jsi::Value {
            if (!region_)
              throw jsi::JSError(rt, "region disposed");
            const bool isWrite = m[0] == 'w';
            const size_t off = n < 1 || !args[0].isNumber()
                                   ? SIZE_MAX
                                   : static_cast<size_t>(args[0].asNumber());
            if (off == SIZE_MAX)
              throw jsi::JSError(rt, (m + " expects an offset").c_str());
            if (m == "writeBytes") {
              if (n < 2 || !args[1].isObject() ||
                  !args[1].asObject(rt).isArray(rt))
                throw jsi::JSError(rt, "writeBytes expects (offset, bytes)");
              jsi::Array a = args[1].asObject(rt).asArray(rt);
              std::vector<uint8_t> buf(a.length(rt));
              for (size_t i = 0; i < buf.size(); ++i) {
                const double b = a.getValueAtIndex(rt, i).asNumber();
                if (b < 0 || b > 255)
                  throw jsi::JSError(rt, "byte out of range 0-255");
                buf[i] = static_cast<uint8_t>(b);
              }
              if (!bytes::write(*region_, off, buf.data(), buf.size()))
                throw jsi::JSError(rt, "range out of bounds or read-only");
              return jsi::Value(static_cast<double>(buf.size()));
            }
            if (m == "readBytes") {
              if (n < 2 || !args[1].isNumber())
                throw jsi::JSError(rt, "readBytes expects (offset, n)");
              std::vector<uint8_t> buf(static_cast<size_t>(args[1].asNumber()));
              if (!bytes::read(*region_, off, buf.data(), buf.size()))
                throw jsi::JSError(rt, "range out of bounds or write-only");
              jsi::Array arr = jsi::Array(rt, buf.size());
              for (size_t i = 0; i < buf.size(); ++i)
                arr.setValueAtIndex(rt, i, static_cast<double>(buf[i]));
              return jsi::Value(rt, arr);
            }
            if (m == "writeString") {
              if (n < 2 || !args[1].isString())
                throw jsi::JSError(rt, "writeString expects (offset, str)");
              return jsi::Value(static_cast<double>(bytes::writeString(
                  *region_, off, args[1].asString(rt).utf8(rt))));
            }
            if (m == "readString") {
              std::string s;
              if (!bytes::readString(*region_, off, s))
                return jsi::Value::null();
              return jsi::Value(
                  rt, jsi::String::createFromUtf8(rt, reinterpret_cast<const uint8_t *>(s.data()), s.size()));
            }
            // Structs: layout = array de kind-strings; values paralelo.
            if (n < 2 || !args[1].isObject() ||
                !args[1].asObject(rt).isArray(rt))
              throw jsi::JSError(rt, (m + " expects layout array").c_str());
            jsi::Array lay = args[1].asObject(rt).asArray(rt);
            std::vector<bytes::FieldKind> kinds;
            for (size_t i = 0; i < lay.length(rt); ++i) {
              bytes::FieldKind k;
              if (!bytes::fieldKindFromName(
                      lay.getValueAtIndex(rt, i).asString(rt).utf8(rt).c_str(),
                      k))
                throw jsi::JSError(rt, "unknown field kind");
              kinds.push_back(k);
            }
            if (m == "writeStruct") {
              if (n < 3 || !args[2].isObject() ||
                  !args[2].asObject(rt).isArray(rt))
                throw jsi::JSError(rt,
                                   "writeStruct expects (off, layout, vals)");
              jsi::Array vals = args[2].asObject(rt).asArray(rt);
              std::vector<bytes::Field> fields(kinds.size());
              for (size_t i = 0; i < kinds.size(); ++i) {
                fields[i].kind = kinds[i];
                jsi::Value v = vals.getValueAtIndex(rt, i);
                if (kinds[i] == bytes::FieldKind::STR) {
                  if (!v.isString())
                    throw jsi::JSError(rt, "str field expects a string");
                  fields[i].str = v.asString(rt).utf8(rt);
                } else {
                  if (!v.isNumber())
                    throw jsi::JSError(rt, "numeric field expects a number");
                  fields[i].num = v.asNumber();
                }
              }
              return jsi::Value(static_cast<double>(bytes::writeStruct(
                  *region_, off, fields.data(), fields.size())));
            }
            std::vector<bytes::Field> out;
            if (!bytes::readStruct(*region_, off, kinds.data(), kinds.size(),
                                   out))
              return jsi::Value::null();
            jsi::Array arr = jsi::Array(rt, out.size());
            for (size_t i = 0; i < out.size(); ++i) {
              if (out[i].kind == bytes::FieldKind::STR)
                arr.setValueAtIndex(
                    rt, i,
                    jsi::String::createFromUtf8(rt, reinterpret_cast<const uint8_t *>(out[i].str.data()),
                                                out[i].str.size()));
              else
                arr.setValueAtIndex(rt, i, out[i].num);
            }
            return jsi::Value(rt, arr);
          });
    }
    if (isRing && m == "ringWait") {
      return jsi::Function::createFromHostFunction(
          rt, name, 1,
          [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
                 size_t n) {
            if (!region_)
              throw jsi::JSError(rt, "region disposed");
            if (n < 1 || !args[0].isNumber())
              throw jsi::JSError(rt, "ringWait expects timeoutMs");
            return jsi::Value(static_cast<double>(ring::waitData(
                *region_, static_cast<uint32_t>(args[0].asNumber()))));
          });
    }
    if (m == "dispose") {
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [this](jsi::Runtime &, const jsi::Value &, const jsi::Value *,
                 size_t) {
            region_.reset();
            return jsi::Value::undefined();
          });
    }
    // ── Ring (ADR-0105): solo en regiones mode:"ring" — mismo contrato
    // que el adapter QuickJS (arrays de ints 0-255 por los dos lados).
    if (m == "ringWrite") {
      return jsi::Function::createFromHostFunction(
          rt, name, 1,
          [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
                 size_t n) {
            if (!region_)
              throw jsi::JSError(rt, "region disposed");
            if (n < 1 || !args[0].isObject() ||
                !args[0].asObject(rt).isArray(rt))
              throw jsi::JSError(rt, "ringWrite expects an array of bytes");
            jsi::Array a = args[0].asObject(rt).asArray(rt);
            const size_t len = a.length(rt);
            std::vector<uint8_t> buf(len);
            for (size_t i = 0; i < len; ++i) {
              const double b = a.getValueAtIndex(rt, i).asNumber();
              if (b < 0 || b > 255)
                throw jsi::JSError(rt, "byte out of range 0-255");
              buf[i] = static_cast<uint8_t>(b);
            }
            return jsi::Value(
                static_cast<double>(ring::write(*region_, buf.data(), len)));
          });
    }
    if (m == "ringRead") {
      return jsi::Function::createFromHostFunction(
          rt, name, 1,
          [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
                 size_t n) {
            if (!region_)
              throw jsi::JSError(rt, "region disposed");
            if (n < 1 || !args[0].isNumber())
              throw jsi::JSError(rt, "ringRead expects a byte count");
            const size_t want = static_cast<size_t>(args[0].asNumber());
            std::vector<uint8_t> buf(want);
            const size_t got = ring::read(*region_, buf.data(), want);
            jsi::Array arr = jsi::Array(rt, got);
            for (size_t i = 0; i < got; ++i)
              arr.setValueAtIndex(rt, i, static_cast<double>(buf[i]));
            return jsi::Value(rt, arr);
          });
    }
    if (m == "ringAvailable" || m == "ringFree" || m == "ringCapacity") {
      const int which = m == "ringAvailable" ? 0 : m == "ringFree" ? 1 : 2;
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [this, which](jsi::Runtime &rt, const jsi::Value &,
                        const jsi::Value *, size_t) {
            if (!region_)
              throw jsi::JSError(rt, "region disposed");
            const double v =
                which == 0   ? static_cast<double>(ring::size(*region_))
                : which == 1 ? static_cast<double>(ring::freeSpace(*region_))
                             : static_cast<double>(ring::capacity(*region_));
            return jsi::Value(v);
          });
    }
    if (m == "mode") {
      return jsi::String::createFromAscii(
          rt, region_ && region_->options().mode == RegionMode::Ring ? "ring"
                                                                     : "plain");
    }
    return jsi::Value::undefined();
  }

  std::vector<jsi::PropNameID> getPropertyNames(jsi::Runtime &rt) override {
    std::vector<jsi::PropNameID> out;
    for (const char *m :
         {"mode",       "get",           "set",         "readAll",
          "writeAll",   "version",       "dispose",     "ringWrite",
          "ringRead",   "ringAvailable", "ringFree",    "ringCapacity",
          "ringWait",   "cas",           "waitVersion", "notify",
          "buffer",     "writeBytes",    "readBytes",   "writeString",
          "readString", "writeStruct",   "readStruct"})
      out.push_back(jsi::PropNameID::forAscii(rt, m));
    return out;
  }

private:
  std::shared_ptr<Region> region_;
};

class SharedMemoryObject : public jsi::HostObject {
public:
  SharedMemoryObject(Core &core, std::string requester)
      : core_(core), requester_(std::move(requester)) {}

  jsi::Value get(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    if (name.utf8(rt) != "attach")
      return jsi::Value::undefined();
    return jsi::Function::createFromHostFunction(
        rt, name, 1,
        [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args,
               size_t n) {
          if (n < 1 || !args[0].isString())
            throw jsi::JSError(rt, "attach expects a region name");
          Error err = Error::None;
          auto region = core_.attachRegion(args[0].asString(rt).utf8(rt),
                                           requester_, &err);
          if (!region)
            throw jsi::JSError(rt, errorName(err));
          return jsi::Object::createFromHostObject(
              rt, std::make_shared<RegionObject>(region));
        });
  }

  std::vector<jsi::PropNameID> getPropertyNames(jsi::Runtime &rt) override {
    std::vector<jsi::PropNameID> out;
    out.push_back(jsi::PropNameID::forAscii(rt, "attach"));
    return out;
  }

private:
  Core &core_;
  std::string requester_;
};

/** Instala globalThis.ElurSharedMemory en un runtime Hermes (o cualquier
 *  runtime JSI). El HostObject retiene la región hasta GC/dispose. */
inline void installElurSharedMemory(jsi::Runtime &rt, Core &core,
                                    std::string requester) {
  rt.global().setProperty(rt, "ElurSharedMemory",
                          jsi::Object::createFromHostObject(
                              rt, std::make_shared<SharedMemoryObject>(
                                      core, std::move(requester))));
}

} // namespace elur::cesm::hermes_adapter
