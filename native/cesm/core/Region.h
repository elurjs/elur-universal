// CONTRATO CESM (§6.4.3/§6.4.7, ADR-0055) — Shared Region.
// Bloque de memoria nativa compartido entre motores/contextos.
// Engine-agnostic y platform-agnostic: sin headers de motor ni de SO.
//
// Ciclo de vida: createRegion/attachRegion devuelven shared_ptr;
// el registry del Core retiene una referencia "owner" adicional.
// Una región NUNCA se libera con una proyección JS viva: la proyección
// del adapter retiene su propio shared_ptr y la memoria se destruye
// cuando desaparecen registry + owners + proyecciones.
#pragma once

#include <atomic>
#include <mutex>
#include <string>
#include <vector>

#include "Types.h"

namespace elur::cesm {

class Region {
public:
  Region(std::string name, size_t byteLength, RegionOptions opts)
      : name_(std::move(name)), options_(opts), data_(byteLength, 0), seq_(0) {}

  const std::string &name() const { return name_; }
  size_t byteLength() const { return data_.size(); }
  RegionOptions options() const { return options_; }
  bool workletSafe() const { return options_.workletSafe; }
  Access access() const { return options_.access; }

  /** Datos crudos de la región. La consistencia entre hilos es
   *  dominio del consumidor vía Slots (seqlock) o sync helpers. */
  uint8_t *data() { return data_.data(); }
  const uint8_t *data() const { return data_.data(); }

  /** Contador seqlock: impar = escritura en curso; par = snapshot
   *  consistente. Solo Slots lo toca. El overload const expone solo
   *  load (los lectores nunca mutan). */
  std::atomic<uint64_t> &seq() { return seq_; }
  const std::atomic<uint64_t> &seq() const { return seq_; }

  /** Serializa escritores concurrentes (lectores son lock-free). */
  std::mutex &writeMutex() { return writeMutex_; }

  Region(const Region &) = delete;
  Region &operator=(const Region &) = delete;

private:
  std::string name_;
  RegionOptions options_;
  std::vector<uint8_t> data_;
  std::atomic<uint64_t> seq_;
  std::mutex writeMutex_;
};

} // namespace elur::cesm
