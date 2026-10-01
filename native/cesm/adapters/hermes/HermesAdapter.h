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
         {"mode", "get", "set", "readAll", "writeAll", "version", "dispose",
          "ringWrite", "ringRead", "ringAvailable", "ringFree", "ringCapacity"})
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
