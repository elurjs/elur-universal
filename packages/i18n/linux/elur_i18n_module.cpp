// elur_i18n_module.cpp — binding Linux del módulo "i18n" (ADR-0074).
// Port de ElurI18nModule.kt: comando "info" → {locales, tzOffsetMinutes}.
//   locales: g_get_language_names() (LANGUAGE→LC_*→LANG) normalizadas
//     a BCP 47 (es_ES.UTF-8 → es-ES) — orden de preferencia del SO.
//   tzOffsetMinutes: offset local en minutos con DST incluido
//     (tm_gmtoff — mismo dato que TimeZone.getOffset(now)/60000).

#include "targets/linux/src/elur_modules.h"
#include <glib.h>
#include <ctime>
#include <string>

namespace {

class ElurI18nModule : public elur::modules::ElurModule {
public:
  std::string name() const override { return "i18n"; }

  void onCommand(int callId, const std::string &command,
                 const std::string &, elur::modules::Reply reply) override {
    (void)callId;
    if (command != "info") {
      reply(false, "{\"code\":\"unknown_command\",\"message\":\"i18n." +
                       command + " no declarado\"}");
      return;
    }
    reply(true, infoJson());
  }

private:
  std::string infoJson() {
    const gchar *const *langs = g_get_language_names();
    std::string locales = "[";
    bool first = true;
    for (auto p = langs; *p; p++) {
      std::string tag = *p;
      // "es_ES.UTF-8"@variant → BCP 47 "es-ES-variant" (POSIX → tag)
      auto dot = tag.find('.');
      if (dot != std::string::npos)
        tag.resize(dot);
      auto at = tag.find('@');
      std::string variant;
      if (at != std::string::npos) {
        variant = "-" + tag.substr(at + 1);
        tag.resize(at);
      }
      for (auto &c : tag)
        if (c == '_')
          c = '-';
      tag += variant;
      if (tag == "C" || tag.empty())
        continue;
      if (!first)
        locales += ",";
      locales += "\"" + tag + "\"";
      first = false;
    }
    if (first)
      locales = "[\"en-US\"";
    locales += "]";

    std::time_t t = std::time(nullptr);
    std::tm lt{};
    localtime_r(&t, &lt);
    long offMin = lt.tm_gmtoff / 60;

    char buf[64];
    snprintf(buf, sizeof(buf), "\"tzOffsetMinutes\":%ld", offMin);
    return "{\"locales\":" + locales + "," + buf + "}";
  }
};

} // namespace

void elurjs_i18n_register() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurI18nModule>());
}
