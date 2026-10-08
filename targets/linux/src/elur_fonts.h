// elur_fonts.h — registro de fuentes declarativas del bundle en el
// host Linux (ADR-0135, port del carril Android/web):
//   <bundleDir>/fonts/fonts.json (mismo manifiesto que assets de
//   Android) + archivos TTF/OTF junto a él.
//
// La familia declarada (p.ej. "Mareas Serif") NO es la familia real
// del archivo ("DejaVu Serif") — el host registra cada cara en
// fontconfig del proceso (la familia real pasa a existir) y expone
// resolveFamily() con el mapa declarada→real. La traducción ocurre
// en el aplicador al emitir `font-family` CSS — fontconfig ignora
// reglas <match>/<alias> inyectadas en runtime
// (FcConfigParseAndLoadFromMemory parsea pero no sustituye), así que
// el alias vive en el host, no en la config.
#pragma once

#include <string>

namespace elur::fonts {

// Registra las fuentes del bundle en fontconfig del proceso. Llamar
// tras gtk_init (FcConfigGetCurrent listo) y antes de crear widgets.
void registerBundleFonts(const std::string &bundleDir);

// Familia real para una familia declarada — identidad si no hay alias.
const std::string &resolveFamily(const std::string &declared);

// Stack CSS ("A", B, serif): traduce solo la primera familia si es
// declarada → real citada; el resto queda de fallback intacto.
std::string resolveStack(const std::string &stack);

} // namespace elur::fonts
