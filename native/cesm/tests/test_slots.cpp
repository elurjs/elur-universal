// Tests de semántica latest-value (seqlock): roundtrip, batch,
// consistencia bajo estrés multihilo y latest-wins (ADR-0055).
#include "test_util.h"
#include "../core/Slots.h"
#include <atomic>
#include <thread>
using namespace elur::cesm;

TEST(slots_roundtrip) {
    Region r("t", 24, {});  // 3 slots
    CHECK(slots::slotCount(r) == 3);
    double out = 0;
    CHECK(slots::write(r, 0, 3.5));
    CHECK(slots::read(r, 0, out));
    CHECK(out == 3.5);
    CHECK(slots::version(r) == 2);  // seq = 2 por escritura
}

TEST(slots_bounds_and_access) {
    Region r("t", 16, {});
    double out;
    CHECK(!slots::write(r, 2, 1.0));        // fuera de rango
    CHECK(!slots::read(r, 9, out));
    RegionOptions ro{RegionMode::Plain, Access::Read, false};
    Region readonly("ro", 16, ro);
    CHECK(!slots::write(readonly, 0, 1.0)); // acceso denegado
    CHECK(slots::read(readonly, 0, out));   // leer sí (valor 0)
}

TEST(slots_batch_consistency) {
    Region r("t", 24, {});
    double vals[3] = {1, 2, 3};
    CHECK(slots::writeAll(r, vals, 3));
    double out[3] = {0, 0, 0};
    CHECK(slots::readAll(r, out, 3));
    CHECK(out[0] == 1 && out[1] == 2 && out[2] == 3);
    CHECK(!slots::writeAll(r, vals, 4));    // más grande que la región
}

// Estrés seqlock: un escritor publica lotes (i, i+1, i+2); el lector
// jamás debe ver una mezcla de dos lotes (lectura rasgada).
TEST(slots_seqlock_stress) {
    Region r("t", 24, {});
    std::atomic<bool> stop{false};
    std::atomic<long> torn{0};

    std::thread writer([&] {
        for (long i = 1; i <= 200000 && !stop.load(); ++i) {
            double v[3] = {double(i), double(i) + 1, double(i) + 2};
            slots::writeAll(r, v, 3);
        }
        stop.store(true);
    });
    std::thread reader([&] {
        while (!stop.load()) {
            double v[3];
            slots::readAll(r, v, 3);
            long base = static_cast<long>(v[0]);
            if (!(v[1] == base + 1 && v[2] == base + 2)) {
                torn.fetch_add(1);
                stop.store(true);  // falla → corta el writer
            }
        }
    });
    writer.join();
    reader.join();
    CHECK(torn.load() == 0);
}

// Latest-wins: el último writeAll completo es lo que lee cualquier lector.
TEST(slots_latest_wins) {
    Region r("t", 8, {});
    for (int i = 1; i <= 100; ++i) {
        double v = double(i);
        slots::write(r, 0, v);
    }
    double out;
    slots::read(r, 0, out);
    CHECK(out == 100);
    CHECK(slots::version(r) == 200);
}
