// CONTRATO CESM (§6.4.5/§6.4.10, ADR-0055) — Core engine-agnostic.
// Administra regiones, handles, refcount y el gate de capability.
// Reglas duras: opt-in (nada existe sin create/attach), capability
// `elur.shared-memory` verificada por el host en cada operación,
// handles opacos, el core no incluye headers de motor.
#pragma once

#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "EngineAdapter.h"
#include "Region.h"
#include "Types.h"

namespace elur::cesm {

class Core {
public:
  /** Gate de capability inyectado por el host: decide si `requester`
   *  (id de módulo/worklet) puede usar `elur.shared-memory`. Sin gate
   *  instalado, toda operación devuelve Denied — CESM es opt-in y el
   *  default seguro es cerrado. */
  using CapabilityFn = bool (*)(void *ctx, std::string_view requester);

  void setCapabilityGate(CapabilityFn fn, void *ctx) {
    capFn_ = fn;
    capCtx_ = ctx;
  }

  /** Registro de adapters por motor (§6.4.5). El core no usa el
   *  adapter para proyectar — eso lo hace el caller; el registro
   *  existe para introspección y para que attach pueda comprobar
   *  que el motor actual está registrado si el host lo exige. */
  void registerEngine(std::string engineId, EngineAdapter *adapter) {
    std::lock_guard<std::mutex> lock(mu_);
    engines_.push_back({std::move(engineId), adapter});
  }

  std::vector<std::string> engines() const {
    std::lock_guard<std::mutex> lock(mu_);
    std::vector<std::string> out;
    for (const auto &e : engines_)
      out.push_back(e.id);
    return out;
  }

  /** Crea una región. Devuelve handle opaco o 0 con `err` poblado. */
  RegionHandle createRegion(const std::string &name, size_t byteLength,
                            RegionOptions opts, std::string_view requester,
                            Error *err) {
    std::lock_guard<std::mutex> lock(mu_);
    if (!checkCapability(requester))
      return fail(err, Error::Denied);
    if (byteLength == 0 || opts.mode == RegionMode::Ring) {
      // Ring declarado en §6.4.11 pero sin implementar (ADR-0055).
      return fail(err, Error::InvalidArgument);
    }
    if (byName_.count(name))
      return fail(err, Error::AlreadyExists);
    auto region = std::make_shared<Region>(name, byteLength, opts);
    RegionHandle h = nextHandle_++;
    byHandle_[h] = region;
    byName_[name] = region;
    return ok(err, h);
  }

  /** Adjunta a una región por nombre. Las proyecciones JS nacen de
   *  este shared_ptr — la región sobrevive a release() mientras haya
   *  proyecciones vivas (§6.4.7). */
  std::shared_ptr<Region> attachRegion(const std::string &name,
                                       std::string_view requester, Error *err) {
    std::lock_guard<std::mutex> lock(mu_);
    if (!checkCapability(requester)) {
      if (err)
        *err = Error::Denied;
      return nullptr;
    }
    auto it = byName_.find(name);
    if (it == byName_.end()) {
      if (err)
        *err = Error::NotFound;
      return nullptr;
    }
    if (err)
      *err = Error::None;
    return it->second;
  }

  std::shared_ptr<Region> get(RegionHandle h) const {
    std::lock_guard<std::mutex> lock(mu_);
    auto it = byHandle_.find(h);
    return it == byHandle_.end() ? nullptr : it->second;
  }

  /** Retira la región del registry: deja de ser attachable. La memoria
   *  sigue viva mientras haya shared_ptr (owners + proyecciones). */
  bool releaseRegion(RegionHandle h, Error *err) {
    std::lock_guard<std::mutex> lock(mu_);
    auto it = byHandle_.find(h);
    if (it == byHandle_.end())
      return fail(err, Error::NotFound);
    byName_.erase(it->second->name());
    byHandle_.erase(it);
    return ok(err, true);
  }

  /** Frontera de sesión: retira todas las regiones del registry.
   *  Proyecciones vivas en otros runtimes conservan su shared_ptr —
   *  sus datos siguen válidos pero nada nuevo puede attachar. */
  void clear() {
    std::lock_guard<std::mutex> lock(mu_);
    byHandle_.clear();
    byName_.clear();
  }

  /** Regiones registradas (diagnóstico/tests). */
  std::vector<std::string> regionNames() const {
    std::lock_guard<std::mutex> lock(mu_);
    std::vector<std::string> out;
    for (const auto &kv : byName_)
      out.push_back(kv.first);
    return out;
  }

private:
  bool checkCapability(std::string_view requester) const {
    return capFn_ && capFn_(capCtx_, requester);
  }
  RegionHandle fail(Error *err, Error e) {
    if (err)
      *err = e;
    return kInvalidHandle;
  }
  template <typename T> T ok(Error *err, T v) {
    if (err)
      *err = Error::None;
    return v;
  }

  struct EngineEntry {
    std::string id;
    EngineAdapter *adapter;
  };

  mutable std::mutex mu_;
  CapabilityFn capFn_ = nullptr;
  void *capCtx_ = nullptr;
  RegionHandle nextHandle_ = 1;
  std::unordered_map<RegionHandle, std::shared_ptr<Region>> byHandle_;
  std::unordered_map<std::string, std::shared_ptr<Region>> byName_;
  std::vector<EngineEntry> engines_;
};

} // namespace elur::cesm
