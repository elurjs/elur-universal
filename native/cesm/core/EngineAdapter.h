// CONTRATO CESM (§6.4.5, ADR-0055) — Engine Adapter.
// El core no conoce motores: cada motor se registra con su adapter,
// que es quien incluye los headers del motor (quickjs.h / jsi) y
// proyecta regiones a objetos JS seguros. El core solo almacena la
// referencia para introspección y notificación de disposal.
#pragma once

#include <string_view>

namespace elur::cesm {

class EngineAdapter {
public:
    virtual ~EngineAdapter() = default;

    /** Id estable del motor: "quickjs-ng", "hermes". */
    virtual std::string_view engineId() const = 0;
};

} // namespace elur::cesm
