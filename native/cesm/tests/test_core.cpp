// Tests del core CESM: create/attach/release, handles, capability gate,
// ciclo de vida con proyecciones, flags de acceso (ADR-0055).
#include "../core/Core.h"
#include "test_util.h"
using namespace elur::cesm;

static bool allowAll(void *, std::string_view) { return true; }
static bool allowOnlyAnim(void *, std::string_view r) { return r == "anim"; }

TEST(core_create_attach_release) {
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err = Error::None;
  RegionHandle h = core.createRegion("anim", 64, {}, "ui", &err);
  CHECK(h != kInvalidHandle);
  CHECK(err == Error::None);

  auto r = core.attachRegion("anim", "worklet", &err);
  CHECK(r != nullptr);
  CHECK(r->name() == "anim");
  CHECK(r->byteLength() == 64);

  CHECK(core.releaseRegion(h, &err));
  CHECK(err == Error::None);
  // Ya no attachable tras release.
  auto gone = core.attachRegion("anim", "worklet", &err);
  CHECK(gone == nullptr);
  CHECK(err == Error::NotFound);
  // La proyección viva sigue siendo válida (§6.4.7).
  CHECK(r->byteLength() == 64);
}

TEST(core_capability_gate) {
  Core core; // sin gate → todo denegado (opt-in, default cerrado)
  Error err;
  CHECK(core.createRegion("a", 8, {}, "ui", &err) == kInvalidHandle);
  CHECK(err == Error::Denied);

  core.setCapabilityGate(allowOnlyAnim, nullptr);
  core.createRegion("a", 8, {}, "anim", &err);
  CHECK(err == Error::None);
  CHECK(core.attachRegion("a", "otro", &err) == nullptr);
  CHECK(err == Error::Denied);
  CHECK(core.attachRegion("a", "anim", &err) != nullptr);
}

TEST(core_duplicate_and_invalid) {
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  core.createRegion("dup", 8, {}, "ui", &err);
  CHECK(core.createRegion("dup", 8, {}, "ui", &err) == kInvalidHandle);
  CHECK(err == Error::AlreadyExists);
  CHECK(core.createRegion("zero", 0, {}, "ui", &err) == kInvalidHandle);
  CHECK(err == Error::InvalidArgument);
  RegionOptions ring{RegionMode::Ring, Access::ReadWrite, false};
  CHECK(core.createRegion("ring", 64, ring, "ui", &err) == kInvalidHandle);
  CHECK(err == Error::InvalidArgument); // ring declarado, sin implementar
  CHECK(core.get(999) == nullptr);
  CHECK(!core.releaseRegion(999, &err));
  CHECK(err == Error::NotFound);
}

TEST(core_projection_outlives_release) {
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  RegionHandle h = core.createRegion("sig", 16, {}, "ui", &err);
  {
    auto proj = core.attachRegion("sig", "wk", &err);
    CHECK(core.releaseRegion(h, &err));
    CHECK(proj->byteLength() == 16); // proyección retiene la región
  } // proj se destruye aquí: región liberada sin leaks
  CHECK(core.regionNames().empty());
}

TEST(core_clear_session_boundary) {
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  core.createRegion("s1", 8, {}, "ui", &err);
  core.createRegion("s2", 16, {}, "ui", &err);
  auto alive = core.attachRegion("s1", "wk", &err); // proyección viva
  core.clear();                                     // fin de sesión
  CHECK(core.regionNames().empty());
  CHECK(core.attachRegion("s1", "wk", &err) == nullptr);
  CHECK(err == Error::NotFound);
  CHECK(alive->byteLength() == 8); // proyección sigue válida
  // Nueva sesión puede recrear el mismo nombre.
  CHECK(core.createRegion("s1", 8, {}, "ui", &err) != kInvalidHandle);
}

TEST(core_engine_registry) {
  Core core;
  struct FakeAdapter : EngineAdapter {
    std::string_view engineId() const override { return "fake"; }
  } fake;
  core.registerEngine("fake", &fake);
  auto engines = core.engines();
  CHECK(engines.size() == 1 && engines[0] == "fake");
}
