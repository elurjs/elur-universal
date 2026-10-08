// elur_fonts.cpp — ver header. fonts.json del bundle:
//   {"fonts": {"<familia declarada>": [{file, weight?, style?}]}}
// Por cara: FcConfigAppFontAddFile registra el archivo (su familia
// real queda disponible); fontconfig elige la cara correcta dentro
// de la familia por weight/style de la propia fuente. El alias
// declarada→real se sirve vía resolveFamily() — ver header.

#include "elur_fonts.h"
#include "elur_modules.h"
#include <fontconfig/fontconfig.h>
#include <glib.h>
#include <unordered_map>

namespace {

std::unordered_map<std::string, std::string> g_aliases;

// Familia real de un archivo de fuente (name table vía FreeType).
std::string realFamily(const std::string &path) {
  int count = 0;
  FcPattern *pat = FcFreeTypeQuery(
      reinterpret_cast<const FcChar8 *>(path.c_str()), 0, nullptr, &count);
  std::string fam;
  if (pat) {
    FcChar8 *f = nullptr;
    if (FcPatternGetString(pat, FC_FAMILY, 0, &f) == FcResultMatch && f)
      fam = reinterpret_cast<const char *>(f);
    FcPatternDestroy(pat);
  }
  return fam;
}

} // namespace

void elur::fonts::registerBundleFonts(const std::string &bundleDir) {
  std::string dir = bundleDir + "/fonts";
  std::string manifestPath = dir + "/fonts.json";
  gchar *buf = nullptr;
  gsize len = 0;
  if (!g_file_get_contents(manifestPath.c_str(), &buf, &len, nullptr))
    return; // app sin fuentes declarativas — fuentes del sistema

  elur::modules::Json doc;
  if (!elur::modules::jsonParse(buf, doc)) {
    g_warning("[elur-fonts] fonts.json inválido — se ignora (%.80s)", buf);
    g_free(buf);
    return;
  }
  g_free(buf);
  const elur::modules::Json *fonts = doc.get("fonts");
  if (!fonts || fonts->kind != elur::modules::Json::Obj)
    return;

  FcConfig *cfg = FcConfigGetCurrent();
  int registered = 0;
  for (auto &[declared, faces] : fonts->obj) {
    if (faces.kind != elur::modules::Json::Arr)
      continue;
    for (auto &face : faces.arr) {
      const elur::modules::Json *f = face.get("file");
      if (!f || f->str.empty())
        continue;
      std::string path = dir + "/" + f->str;
      if (!g_file_test(path.c_str(), G_FILE_TEST_EXISTS)) {
        g_warning("[elur-fonts] %s no existe — omitida", path.c_str());
        continue;
      }
      if (!FcConfigAppFontAddFile(
              cfg, reinterpret_cast<const FcChar8 *>(path.c_str()))) {
        g_warning("[elur-fonts] fontconfig rechazó %s", path.c_str());
        continue;
      }
      registered++;
      std::string real = realFamily(path);
      if (!real.empty() && real != declared)
        g_aliases[declared] = real;
    }
  }
  if (registered)
    g_message("[elur-fonts] %d cara(s) registradas (%zu alias)", registered,
              g_aliases.size());
}

const std::string &elur::fonts::resolveFamily(const std::string &declared) {
  auto it = g_aliases.find(declared);
  return it != g_aliases.end() ? it->second : declared;
}

std::string elur::fonts::resolveStack(const std::string &stack) {
  auto comma = stack.find(',');
  std::string first =
      comma == std::string::npos ? stack : stack.substr(0, comma);
  // trim + descomilla la primera familia del stack
  auto b = first.find_first_not_of(" \t");
  auto e = first.find_last_not_of(" \t");
  if (b == std::string::npos)
    return stack;
  first = first.substr(b, e - b + 1);
  if (first.size() > 1 && first.front() == '"' && first.back() == '"')
    first = first.substr(1, first.size() - 2);
  const std::string &real = resolveFamily(first);
  if (real == first)
    return stack; // no declarada → stack intacto (genéricas/sistema)
  return "\"" + real + "\"" +
         (comma == std::string::npos ? "" : stack.substr(comma));
}
