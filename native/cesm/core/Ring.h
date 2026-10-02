// CONTRATO CESM (ADR-0055/0096 → ADR-0105) — semántica ring sobre
// regiones `mode: "ring"`: buffer circular de BYTES SPSC
// (single-producer/single-consumer) para payloads binarios que no
// caben en slots f64 (audio, frames, blobs).
//
// Layout: la región entera es el buffer (capacity == byteLength);
// head/tail viven como contadores monotónicos en Region — acotar
// head/tail al rango [0, 2*cap) costaría CAS bajo contención; el
// offset real es `pos % capacity` y la saturación de u64 es
// inalcanzable en la práctica (~292 años a 1 GB/s).
//
// Semántica (fijada — ADR-0096):
//   - FIFO de bytes; escrituras parciales permitidas: write devuelve
//     cuántos bytes entraron (0 = lleno — backpressure al productor,
//     NUNCA se descartan bytes ni se sobreescribe sin leer).
//   - read devuelve hasta n bytes (0 = vacío).
//   - Un consumidor a la vez: reads concurrentes no están soportados
//     (cada lectura consume — no hay peek repetible cross-consumer).
//   - Access gating igual que slots: write exige Write|ReadWrite;
//     read exige Read|ReadWrite.
#pragma once

#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <mutex>

#include "Region.h"

namespace elur::cesm::ring {

inline size_t capacity(const Region &r) { return r.byteLength(); }
inline size_t size(const Region &r) {
  return static_cast<size_t>(r.ringHead().load(std::memory_order_acquire) -
                             r.ringTail().load(std::memory_order_acquire));
}
inline size_t freeSpace(const Region &r) { return capacity(r) - size(r); }

/** Escribe hasta `len` bytes; devuelve los que entraron. */
inline size_t write(Region &r, const uint8_t *src, size_t len) {
  if (r.access() == Access::Read)
    return 0;
  size_t n;
  {
    std::lock_guard<std::mutex> lock(r.writeMutex());
    const size_t cap = capacity(r);
    const uint64_t head = r.ringHead().load(std::memory_order_relaxed);
    const size_t free_ = cap - size(r);
    n = len < free_ ? len : free_;
    const size_t off = static_cast<size_t>(head % cap);
    const size_t first = (cap - off) < n ? (cap - off) : n;
    std::memcpy(r.data() + off, src, first);
    if (n > first)
      std::memcpy(r.data(), src + first, n - first);
    // Publicación release: los bytes preceden al avance de head.
    r.ringHead().store(head + n, std::memory_order_release);
  }
  r.cv().notify_all();
  return n;
}

/** Lee hasta `n` bytes; devuelve los leídos (los bytes salen del ring). */
inline size_t read(Region &r, uint8_t *dst, size_t n) {
  if (r.access() == Access::Write)
    return 0;
  const size_t cap = capacity(r);
  const uint64_t tail = r.ringTail().load(std::memory_order_relaxed);
  // Acquire sobre head: vemos solo bytes cuya escritura ya se publicó.
  const uint64_t head = r.ringHead().load(std::memory_order_acquire);
  const size_t avail = static_cast<size_t>(head - tail);
  const size_t k = n < avail ? n : avail;
  const size_t off = static_cast<size_t>(tail % cap);
  const size_t first = (cap - off) < k ? (cap - off) : k;
  std::memcpy(dst, r.data() + off, first);
  if (k > first)
    std::memcpy(dst + first, r.data(), k - first);
  r.ringTail().store(tail + k, std::memory_order_release);
  return k;
}

/** ADR-0113 — duerme hasta que haya bytes legibles o venza `timeoutMs`.
 *  Devuelve `size()` al despertar (0 = timeout). El productor notifica
 *  en cada write; el consumidor evita polling. */
inline size_t waitData(Region &r, uint32_t timeoutMs) {
  std::unique_lock<std::mutex> lk(r.cvMutex());
  r.cv().wait_for(lk, std::chrono::milliseconds(timeoutMs),
                  [&] { return size(r) > 0; });
  return size(r);
}

/** Vacía el ring (consume todo lo pendiente). */
inline void reset(Region &r) {
  r.ringTail().store(r.ringHead().load(std::memory_order_acquire),
                     std::memory_order_release);
}

} // namespace elur::cesm::ring
