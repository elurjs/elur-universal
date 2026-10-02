// Tests de la proyección ampliada (ADR-0113): CAS, wait/notify,
// bytes crudos, strings y structs — todo bajo seqlock.
#include "../core/Bytes.h"
#include "../core/Ring.h"
#include "../core/Slots.h"
#include "test_util.h"
#include <atomic>
#include <thread>
using namespace elur::cesm;

TEST(cas_exchange_and_fail) {
  Region r("t", 16, {});
  CHECK(slots::write(r, 0, 10.0));
  CHECK(slots::cas(r, 0, 10.0, 42.0)); // match → intercambio
  double out;
  CHECK(slots::read(r, 0, out) && out == 42.0);
  CHECK(!slots::cas(r, 0, 10.0, 99.0)); // ya no vale 10 → falla
  CHECK(slots::read(r, 0, out) && out == 42.0);
  CHECK(!slots::cas(r, 7, 0.0, 1.0)); // fuera de rango
  RegionOptions ro{RegionMode::Plain, Access::Read, false};
  Region ro_r("ro", 16, ro);
  CHECK(!slots::cas(ro_r, 0, 0.0, 1.0)); // read-only
}

TEST(cas_version_only_on_exchange) {
  Region r("t", 8, {});
  CHECK(slots::write(r, 0, 1.0));
  uint64_t v0 = slots::version(r);
  CHECK(!slots::cas(r, 0, 9.0, 2.0)); // no match → no write
  CHECK(slots::version(r) == v0);     // versión intacta
  CHECK(slots::cas(r, 0, 1.0, 2.0));
  CHECK(slots::version(r) == v0 + 2); // un intercambio = +2
}

TEST(wait_version_wakes_on_write) {
  Region r("t", 8, {});
  const uint64_t v0 = slots::version(r);
  std::atomic<uint64_t> woken{0};
  std::thread waiter([&] { woken = slots::waitVersion(r, v0, 5000); });
  std::this_thread::sleep_for(std::chrono::milliseconds(20));
  CHECK(woken.load() == 0); // aún dormido
  slots::write(r, 0, 7.0);
  waiter.join();
  CHECK(woken.load() != 0 && woken.load() != v0);
}

TEST(wait_version_timeout) {
  Region r("t", 8, {});
  const uint64_t v0 = slots::version(r);
  const uint64_t got = slots::waitVersion(r, v0, 30);
  CHECK(got == v0); // timeout → versión igual
}

TEST(explicit_notify_wakes_waiters) {
  Region r("t", 8, {});
  const uint64_t v0 = slots::version(r);
  std::atomic<uint64_t> woken{0};
  std::thread waiter([&] { woken = slots::waitVersion(r, v0, 5000); });
  std::this_thread::sleep_for(std::chrono::milliseconds(20));
  slots::notify(r); // sin escritura
  waiter.join();
  CHECK(woken.load() == v0); // despierto, misma versión
}

TEST(ring_wait_data) {
  Region r("t", 64, {RegionMode::Ring, Access::ReadWrite, false});
  std::atomic<size_t> woken{999};
  std::thread waiter([&] { woken = ring::waitData(r, 5000); });
  std::this_thread::sleep_for(std::chrono::milliseconds(20));
  const uint8_t msg[3] = {1, 2, 3};
  ring::write(r, msg, 3);
  waiter.join();
  CHECK(woken.load() == 3);
  uint8_t drain[3];
  CHECK(ring::read(r, drain, 3) == 3); // vacía el ring
  CHECK(ring::waitData(r, 20) == 0);   // vacío → timeout
}

TEST(bytes_roundtrip) {
  Region r("t", 64, {});
  const uint8_t src[5] = {9, 8, 7, 6, 5};
  CHECK(bytes::write(r, 10, src, 5));
  uint8_t dst[5] = {};
  CHECK(bytes::read(r, 10, dst, 5));
  CHECK(std::memcmp(src, dst, 5) == 0);
  CHECK(!bytes::write(r, 62, src, 5)); // no cabe
  CHECK(!bytes::read(r, 62, dst, 5));
  CHECK(slots::version(r) == 2); // una transacción
}

TEST(string_roundtrip) {
  Region r("t", 128, {});
  CHECK(bytes::writeString(r, 0, "hola") == 4 + 4);
  std::string out;
  CHECK(bytes::readString(r, 0, out) == 8 && out == "hola");
  // u32 de largo corrupto → readString rechaza
  const uint8_t bad[4] = {0xFF, 0xFF, 0xFF, 0x7F};
  CHECK(bytes::write(r, 40, bad, 4));
  CHECK(bytes::readString(r, 40, out) == 0);
  CHECK(bytes::writeString(r, 126, "xx") == 0); // 4+2 no cabe en 128-126
}

TEST(struct_roundtrip) {
  Region r("t", 256, {});
  bytes::Field in[4] = {
      {bytes::FieldKind::F64, 3.25, {}},
      {bytes::FieldKind::I32, -7, {}},
      {bytes::FieldKind::U8, 200, {}},
      {bytes::FieldKind::STR, 0, "cfg-v1"},
  };
  const bytes::FieldKind layout[4] = {
      bytes::FieldKind::F64, bytes::FieldKind::I32, bytes::FieldKind::U8,
      bytes::FieldKind::STR};
  const size_t wrote = bytes::writeStruct(r, 8, in, 4);
  CHECK(wrote == 8 + 4 + 1 + 4 + 6); // 23 bytes
  std::vector<bytes::Field> out;
  CHECK(bytes::readStruct(r, 8, layout, 4, out));
  CHECK(out.size() == 4);
  CHECK(out[0].num == 3.25);
  CHECK(out[1].num == -7);
  CHECK(out[2].num == 200);
  CHECK(out[3].str == "cfg-v1");
  // Layout incompatible → false
  const bytes::FieldKind wrong[1] = {bytes::FieldKind::F64};
  CHECK(bytes::readStruct(r, 8, wrong, 1, out)); // f64 sí cabe
}

TEST(bytes_seqlock_consistency) {
  // Un writer publica structs [id, id+1]; el lector no debe ver
  // mezcla de dos publicaciones (lectura rasgada).
  Region r("t", 256, {});
  const bytes::FieldKind layout[2] = {bytes::FieldKind::F64,
                                      bytes::FieldKind::F64};
  std::atomic<bool> stop{false};
  std::atomic<long> torn{0};
  std::thread writer([&] {
    for (long i = 1; i <= 100000 && !stop.load(); ++i) {
      bytes::Field f[2] = {{bytes::FieldKind::F64, double(i), {}},
                           {bytes::FieldKind::F64, double(i) + 1, {}}};
      bytes::writeStruct(r, 0, f, 2);
    }
    stop.store(true);
  });
  std::thread reader([&] {
    std::vector<bytes::Field> out;
    while (!stop.load()) {
      if (bytes::readStruct(r, 0, layout, 2, out) &&
          out[1].num != out[0].num + 1) {
        torn.fetch_add(1);
        stop.store(true);
      }
    }
  });
  writer.join();
  reader.join();
  CHECK(torn.load() == 0);
}
