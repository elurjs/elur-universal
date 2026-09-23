// CONTRATO CESM (doc maestro §6.4, ADR-0055) — tipos compartidos.
// Engine-agnostic: este header no incluye headers de motor ni de
// plataforma. Plataforma-agnostic: no incluye JNI ni APIs de SO.
#pragma once

#include <cstddef>
#include <cstdint>

namespace elur::cesm {

/** Handle opaco de región. 0 = inválido. JS nunca recibe punteros. */
using RegionHandle = uint64_t;
constexpr RegionHandle kInvalidHandle = 0;

/** Modo de región. Ring está declarado pero sin implementar (ADR-0055). */
enum class RegionMode : uint8_t {
    Plain = 0,
    Ring = 1,
};

/** Acceso esperado declarado por el módulo (§6.4.11). */
enum class Access : uint8_t {
    Read = 0,
    Write = 1,
    ReadWrite = 2,
};

struct RegionOptions {
    RegionMode mode = RegionMode::Plain;
    Access access = Access::ReadWrite;
    /** Solo regiones worklet-safe pueden proyectarse en mini-contextos
     *  del hilo UI (§6.4.14). */
    bool workletSafe = false;
};

enum class Error : uint8_t {
    None = 0,
    NotFound,           // nombre/handle inexistente
    Denied,             // capability elur.shared-memory ausente o acceso insuficiente
    AlreadyExists,      // createRegion con nombre existente
    StillReferenced,    // release con owner-refs vivas (las proyecciones no bloquean)
    InvalidArgument,    // byteLength 0, ring sin implementar, etc.
    Unsupported,        // CESM no disponible en este host/motor
};

inline const char* errorName(Error e) {
    switch (e) {
        case Error::None: return "none";
        case Error::NotFound: return "shared_memory_not_found";
        case Error::Denied: return "shared_memory_access_denied";
        case Error::AlreadyExists: return "shared_memory_already_exists";
        case Error::StillReferenced: return "shared_memory_still_referenced";
        case Error::InvalidArgument: return "shared_memory_invalid_argument";
        case Error::Unsupported: return "shared_memory_unavailable";
    }
    return "shared_memory_unknown";
}

} // namespace elur::cesm
