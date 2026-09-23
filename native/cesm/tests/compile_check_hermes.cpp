// Compile-check del adapter Hermes/JSI: instancia las firmas contra los
// headers vendorizados. No hay libhermes enlazable en x86 — el runtime
// se verifica en dispositivo (ADR-0055).
#include "../adapters/hermes/HermesAdapter.h"

using namespace elur::cesm;

namespace {

// Fuerza la instanciación sin ejecutar (la función nunca se llama).
[[maybe_unused]] void instantiate(facebook::jsi::Runtime& rt, Core& core) {
    hermes_adapter::installElurSharedMemory(rt, core, "test");
}

// HostObject es instanciable e inspeccionable sin runtime.
static_assert(std::is_base_of<facebook::jsi::HostObject,
                              hermes_adapter::RegionObject>::value,
              "RegionObject debe ser jsi::HostObject");
static_assert(std::is_base_of<facebook::jsi::HostObject,
                              hermes_adapter::SharedMemoryObject>::value,
              "SharedMemoryObject debe ser jsi::HostObject");

} // namespace
