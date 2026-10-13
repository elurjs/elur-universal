// elur_state_module.cpp — módulo builtin "state" (U21/ADR-0075, port
// de ElurStateModule.kt). Retiene el último snapshot NavState que JS
// empuja ("save", fire-and-forget) y lo devuelve por "getRestore".
// La serialización es íntegramente JS — el host almacena el payload
// sin inspeccionarlo.
//
// En Android el medio es savedInstanceState; en escritorio no hay
// equivalente — el host persiste a disco write-through:
// $XDG_STATE_HOME/elur/<appId>/navstate.json (fallback
// ~/.local/state/elur/...). Escritura atómica tmp+rename. El seed se
// lee perezoso en el primer getRestore y queda fijo el resto de la
// sesión (misma semántica que restoreJson en Android).

#include "elur_modules.h"

#include <glib.h>
#include <glib/gstdio.h>

#include <string>

namespace {

std::string statePath() {
  const char *stateDir = g_get_user_state_dir(); // nunca null
  return std::string(stateDir) + "/elur/" + elur::modules::registry().appId() +
         "/navstate.json";
}

// Escritura atómica: tmp + rename — un crash a mitad de write no
// deja un snapshot truncado que el siguiente boot intente leer.
void writeSnapshot(const std::string &json) {
  const std::string path = statePath();
  const std::string dir = path.substr(0, path.rfind('/'));
  g_mkdir_with_parents(dir.c_str(), 0700);
  const std::string tmp = path + ".tmp";
  if (!g_file_set_contents(tmp.c_str(), json.c_str(), (gssize)json.size(),
                           nullptr)) {
    return;
  }
  g_rename(tmp.c_str(), path.c_str());
}

std::string readSnapshot() {
  gchar *contents = nullptr;
  gsize len = 0;
  if (!g_file_get_contents(statePath().c_str(), &contents, &len, nullptr) ||
      contents == nullptr || len == 0) {
    g_free(contents);
    return "";
  }
  std::string s(contents, len);
  g_free(contents);
  return s;
}

class ElurStateModule : public elur::modules::ElurModule {
public:
  std::string name() const override { return "state"; }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 elur::modules::Reply reply) override {
    if (command == "save") {
      // §4.2.2: reply único por callId — aunque JS lo invoque
      // fire-and-forget, una invocación sin respuesta deja el slot
      // pending ocupado hasta reset (fuga de callIds).
      writeSnapshot(argsJson);
      reply(true, "{}");
      return;
    }
    if (command == "getRestore") {
      if (!seedLoaded_) {
        seedLoaded_ = true;
        seed_ = readSnapshot();
        // Snapshot truncado/corrupto → cold boot (el reader JS valida
        // la ventana de versiones, pero un payload no-JSON rompería
        // el reply entero — el host solo chequea la forma externa).
        if (!seed_.empty() && seed_.front() != '{')
          seed_.clear();
      }
      reply(true, seed_.empty() ? "{\"snapshot\":null}"
                                : "{\"snapshot\":" + seed_ + "}");
      return;
    }
    reply(false,
          "{\"code\":\"unknown_command\",\"message\":" +
              elur::modules::jsonQuote("comando desconocido: " + command) +
              "}");
  }

private:
  bool seedLoaded_ = false;
  std::string seed_;
};

} // namespace

void elurRegisterStateModule() {
  elur::modules::registry().registerModule(std::make_unique<ElurStateModule>());
}
