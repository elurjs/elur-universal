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
#include <condition_variable>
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

  /** Cursores del ring (ADR-0105): solo significativos cuando
   *  options_.mode == RegionMode::Ring. head = bytes escritos
   *  acumulados; tail = bytes leídos. Monotónicos u64. */
  std::atomic<uint64_t> &ringHead() { return ringHead_; }
  std::atomic<uint64_t> &ringTail() { return ringTail_; }
  const std::atomic<uint64_t> &ringHead() const { return ringHead_; }
  const std::atomic<uint64_t> &ringTail() const { return ringTail_; }

  /** Serializa escritores concurrentes (lectores son lock-free). */
  std::mutex &writeMutex() { return writeMutex_; }

  /** Wait/notify (ADR-0113): los escritores llaman cv_.notify_all()
   *  tras publicar (slots/ring); los waiters duermen en cvMutex_+cv_
   *  con prediccado sobre seq/head — nunca spin. notify() explícito
   *  despierta sin cambiar datos (la versión no se contamina). */
  std::mutex &cvMutex() { return cvMutex_; }
  std::condition_variable &cv() { return cv_; }

  Region(const Region &) = delete;
  Region &operator=(const Region &) = delete;

private:
  std::string name_;
  RegionOptions options_;
  std::vector<uint8_t> data_;
  std::atomic<uint64_t> seq_;
  std::atomic<uint64_t> ringHead_{0};
  std::atomic<uint64_t> ringTail_{0};
  std::mutex writeMutex_;
  std::mutex cvMutex_;
  std::condition_variable cv_;
};

} // namespace elur::cesm
