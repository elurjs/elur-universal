// Tests del ring CESM (ADR-0105): buffer de bytes SPSC, write parcial
// fail-on-full, wrap-around, access gating igual que slots.
#include "../core/Core.h"
#include "../core/Ring.h"
#include "test_util.h"
#include <cstring>
using namespace elur::cesm;

static bool allowAll(void *, std::string_view) { return true; }

static RegionOptions ringOpts() {
  RegionOptions o;
  o.mode = RegionMode::Ring;
  return o;
}

TEST(ring_create_and_capacity) {
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err = Error::None;
  RegionHandle h = core.createRegion("r", 16, ringOpts(), "mod", &err);
  CHECK(h != kInvalidHandle);
  CHECK(err == Error::None);
  auto r = core.attachRegion("r", "mod", &err);
  CHECK(r != nullptr);
  CHECK(ring::capacity(*r) == 16);
  CHECK(ring::size(*r) == 0);
  CHECK(ring::freeSpace(*r) == 16);
}

TEST(ring_write_read_fifo) {
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  core.createRegion("r", 8, ringOpts(), "mod", &err);
  auto r = core.attachRegion("r", "mod", &err);

  const uint8_t in[5] = {1, 2, 3, 4, 5};
  CHECK(ring::write(*r, in, 5) == 5);
  CHECK(ring::size(*r) == 5);

  uint8_t out[5] = {0};
  CHECK(ring::read(*r, out, 3) == 3);
  CHECK(out[0] == 1 && out[1] == 2 && out[2] == 3);
  CHECK(ring::size(*r) == 2);
}

TEST(ring_fail_on_full_never_drops) {
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  core.createRegion("r", 4, ringOpts(), "mod", &err);
  auto r = core.attachRegion("r", "mod", &err);

  const uint8_t in[6] = {9, 8, 7, 6, 5, 4};
  // Solo 4 bytes de capacidad — escribe 4 y devuelve 4 (parcial).
  CHECK(ring::write(*r, in, 6) == 4);
  CHECK(ring::freeSpace(*r) == 0);
  // Lleno: 0 bytes, nada descartado.
  CHECK(ring::write(*r, in, 1) == 0);
  CHECK(ring::size(*r) == 4);

  uint8_t out[4] = {0};
  CHECK(ring::read(*r, out, 4) == 4);
  CHECK(out[0] == 9 && out[3] == 6); // FIFO intacto, sin drop
}

TEST(ring_wraparound) {
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  core.createRegion("r", 8, ringOpts(), "mod", &err);
  auto r = core.attachRegion("r", "mod", &err);

  const uint8_t a[6] = {1, 2, 3, 4, 5, 6};
  uint8_t out[6] = {0};
  CHECK(ring::write(*r, a, 6) == 6);
  CHECK(ring::read(*r, out, 4) == 4); // tail avanza → hueco al final
  const uint8_t b[5] = {7, 8, 9, 10, 11};
  CHECK(ring::write(*r, b, 5) == 5); // wrap: 2 al final + 3 al inicio
  CHECK(ring::size(*r) == 7);

  uint8_t all[7] = {0};
  CHECK(ring::read(*r, all, 7) == 7);
  const uint8_t expect[7] = {5, 6, 7, 8, 9, 10, 11};
  CHECK(std::memcmp(all, expect, 7) == 0);
  CHECK(ring::size(*r) == 0);
}

TEST(ring_access_gating) {
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  RegionOptions ro = ringOpts();
  ro.access = Access::Read;
  core.createRegion("ro", 8, ro, "mod", &err);
  auto r = core.attachRegion("ro", "mod", &err);
  const uint8_t in[2] = {1, 2};
  CHECK(ring::write(*r, in, 2) == 0); // region read-only

  RegionOptions wo = ringOpts();
  wo.access = Access::Write;
  core.createRegion("wo", 8, wo, "mod", &err);
  auto r2 = core.attachRegion("wo", "mod", &err);
  uint8_t out[2] = {0};
  CHECK(ring::read(*r2, out, 2) == 0); // region write-only
}

TEST(ring_reset_discards_pending) {
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  core.createRegion("r", 8, ringOpts(), "mod", &err);
  auto r = core.attachRegion("r", "mod", &err);
  const uint8_t in[4] = {1, 2, 3, 4};
  CHECK(ring::write(*r, in, 4) == 4);
  ring::reset(*r);
  CHECK(ring::size(*r) == 0);
  CHECK(ring::freeSpace(*r) == 8);
}

TEST(ring_plain_region_has_no_ring_semantics) {
  Core core;
  core.setCapabilityGate(allowAll, nullptr);
  Error err;
  // Plain sigue creando igual — el modo ring es opt-in del decl.
  RegionHandle h = core.createRegion("p", 16, {}, "mod", &err);
  CHECK(h != kInvalidHandle);
  auto r = core.attachRegion("p", "mod", &err);
  CHECK(r->options().mode == RegionMode::Plain);
}
