// CONTRATO CESM (ADR-0055) — semántica latest-value sobre regiones plain.
// Una región plain se interpreta como N slots de 8 bytes (f64/i64) con
// seqlock: escritura = seq++ (impar) → slots → seq++ (par); lectura =
// seq (acquire) → copiar → releer seq, retry si difiere o es impar.
// Latest-wins por construcción: el lector siempre ve el último lote
// completo — es el canal de signals para worklets (§6.4.14).
#pragma once

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <mutex>

#include "Region.h"

namespace elur::cesm::slots {

constexpr size_t kSlotSize = 8;

inline size_t slotCount(const Region &r) { return r.byteLength() / kSlotSize; }

inline bool validIndex(const Region &r, size_t i) { return i < slotCount(r); }

/** Escritura single-slot. Requiere acceso Write|ReadWrite. */
inline bool write(Region &r, size_t i, double v) {
  if (r.access() == Access::Read || !validIndex(r, i))
    return false;
  {
    std::lock_guard<std::mutex> lock(r.writeMutex());
    r.seq().fetch_add(1, std::memory_order_release);
    uint64_t bits;
    std::memcpy(&bits, &v, 8);
    std::memcpy(r.data() + i * kSlotSize, &bits, kSlotSize);
    r.seq().fetch_add(1, std::memory_order_release);
  }
  r.cv().notify_all();
  return true;
}

/** Escritura en lote: una sola transacción seqlock para n slots —
 *  el lector ve el lote completo o el anterior, nunca mezcla.
 *  La usa tanto JS (adapters) como el host nativo (JNI writeAll):
 *  el host también es "motor" en este contrato (§6.4.5). */
inline bool writeAll(Region &r, const double *vals, size_t n) {
  if (r.access() == Access::Read || n > slotCount(r))
    return false;
  {
    std::lock_guard<std::mutex> lock(r.writeMutex());
    r.seq().fetch_add(1, std::memory_order_release);
    std::memcpy(r.data(), vals, n * kSlotSize);
    r.seq().fetch_add(1, std::memory_order_release);
  }
  r.cv().notify_all();
  return true;
}

/**
 * ADR-0113 — CAS sobre slot f64: escribe `v` solo si el slot sigue
 * valiendo `expected` (comparación por bits — NaN distingue payloads).
 * Devuelve si el intercambio ocurrió. La versión solo avanza cuando
 * el intercambio sucede: un CAS fallido no es una escritura.
 */
inline bool cas(Region &r, size_t i, double expected, double v) {
  if (r.access() == Access::Read || !validIndex(r, i))
    return false;
  uint64_t expBits, curBits;
  std::memcpy(&expBits, &expected, 8);
  {
    std::lock_guard<std::mutex> lock(r.writeMutex());
    std::memcpy(&curBits, r.data() + i * kSlotSize, kSlotSize);
    if (curBits != expBits)
      return false;
    r.seq().fetch_add(1, std::memory_order_release);
    uint64_t bits;
    std::memcpy(&bits, &v, 8);
    std::memcpy(r.data() + i * kSlotSize, &bits, kSlotSize);
    r.seq().fetch_add(1, std::memory_order_release);
  }
  r.cv().notify_all();
  return true;
}

/**
 * ADR-0113 — duerme hasta que la versión difiera de `expected` o venza
 * `timeoutMs` (0 = no esperar — equivale a leer `version`). Devuelve
 * la versión actual (== expected = timeout). Wakeups espurios son
 * posibles (notify explícito) — el llamador reevalúa el predicado.
 */
inline uint64_t waitVersion(Region &r, uint64_t expected, uint32_t timeoutMs) {
  std::unique_lock<std::mutex> lk(r.cvMutex());
  r.cv().wait_for(lk, std::chrono::milliseconds(timeoutMs), [&] {
    return r.seq().load(std::memory_order_acquire) != expected;
  });
  return r.seq().load(std::memory_order_acquire);
}

/** ADR-0113 — despierta a los waiters sin escribir datos. */
inline void notify(Region &r) { r.cv().notify_all(); }

/** Lectura single-slot con seqlock (retry si la escritura está en curso). */
inline bool read(const Region &r, size_t i, double &out) {
  if (!validIndex(r, i))
    return false;
  uint64_t s1, s2, bits;
  do {
    s1 = r.seq().load(std::memory_order_acquire);
    std::memcpy(&bits, r.data() + i * kSlotSize, kSlotSize);
    s2 = r.seq().load(std::memory_order_acquire);
  } while (s1 != s2 || (s1 & 1));
  std::memcpy(&out, &bits, 8);
  return true;
}

/** Lectura en lote: snapshot consistente de n slots en una transacción. */
inline bool readAll(const Region &r, double *out, size_t n) {
  if (n > slotCount(r))
    return false;
  uint64_t s1, s2;
  do {
    s1 = r.seq().load(std::memory_order_acquire);
    std::memcpy(out, r.data(), n * kSlotSize);
    s2 = r.seq().load(std::memory_order_acquire);
  } while (s1 != s2 || (s1 & 1));
  return true;
}

inline uint64_t version(const Region &r) {
  return r.seq().load(std::memory_order_acquire);
}

} // namespace elur::cesm::slots
