// elur_skia_app.h — carril Skia opt-in del host Linux (fase 0 de
// docs/propuestas/skia-renderer-arbol.md). La implementación solo se
// compila con ELUR_HAS_SKIA (targets/linux/skia-libs/libskia.a,
// gitignored) — sin la lib el símbolo devuelve nullptr y el host cae
// a Platform Views con warn explícito.
#pragma once

#include "elur_renderer.h"

namespace elur {

// &aplicador skia si la build lo trae, nullptr si no.
HostRenderer *skiaHostRenderer();

// true si el binario se compiló con soporte Skia.
bool skiaAvailable();

} // namespace elur
