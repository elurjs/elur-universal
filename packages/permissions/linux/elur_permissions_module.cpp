// elur_permissions_module.cpp — binding Linux del módulo "permissions"
// (@elurjs/permissions, ADR-0242).
// En escritorio Linux no existe un diálogo runtime bloqueante fuera de Flatpak;
// expone estado conservador por capacidad y permite abrir los ajustes de privacidad
// del entorno de escritorio (`gnome-control-center privacy` / `systemsettings`).

#include "targets/linux/src/elur_modules.h"
#include <glib.h>
#include <string>

namespace {

using namespace elur::modules;

std::string linuxPermissionStatus(const std::string &perm) {
  if (perm == "notifications" || perm == "photos" || perm == "camera" ||
      perm == "microphone" || perm == "location" || perm == "location_precise") {
    return "granted";
  }
  return "unavailable";
}

bool launchSettings() {
  const char *candidates[][3] = {
      {"gnome-control-center", "privacy", nullptr},
      {"systemsettings", nullptr, nullptr},
  };
  for (const auto &cmd : candidates) {
    gchar *bin = g_find_program_in_path(cmd[0]);
    if (!bin) continue;
    g_free(bin);
    gchar *argv[3] = {
        const_cast<gchar *>(cmd[0]),
        const_cast<gchar *>(cmd[1]),
        nullptr};
    if (g_spawn_async(nullptr, argv, nullptr, G_SPAWN_SEARCH_PATH,
                      nullptr, nullptr, nullptr, nullptr)) {
      return true;
    }
  }
  return false;
}

class ElurPermissionsModule : public ElurModule {
public:
  std::string name() const override { return "permissions"; }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 Reply reply) override {
    Json args;
    if (!jsonParse(argsJson.empty() ? "{}" : argsJson, args)) {
      reply(false, "{\"code\":\"internal\",\"message\":\"args JSON inválidos\"}");
      return;
    }
    const Json *p = args.get("permission");
    std::string perm = (p && p->kind == Json::Str) ? p->str : "";

    if (command == "check" || command == "request") {
      reply(true, "{\"status\":" + jsonQuote(linuxPermissionStatus(perm)) + "}");
      return;
    }
    if (command == "openSettings") {
      bool opened = launchSettings();
      reply(true, std::string("{\"opened\":") + (opened ? "true" : "false") + "}");
      return;
    }
    reply(false, "{\"code\":\"unsupported\",\"message\":\"comando permissions desconocido\"}");
  }
};

} // namespace

extern "C" void elurjs_permissions_register() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurPermissionsModule>());
}
