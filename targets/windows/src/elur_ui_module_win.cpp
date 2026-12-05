// elur_ui_module_win.cpp — módulo builtin "ui" del host Windows
// (paridad elur_ui_module.cpp Linux, ADR-0200/0202):
// - setBackIntercept { active } → {} (Escape/Back de app, M1: flag
//   almacenado — el enrutado al __elur_back llega con el key handler
//   de ventana).
// - measureInWindow { id } → { x, y, width, height } lógicas.

#include "elur_host_win.h"
#include "elur_modules.h"
#include "elur_win_applicator.h"
#include "elur_layout_host.h"

#include <cstdio>
#include <string>

namespace {

bool g_backIntercept = false;

class ElurUiModule : public elur::modules::ElurModule {
public:
  std::string name() const override { return "ui"; }

  void onCommand(int, const std::string &command,
                 const std::string &argsJson,
                 elur::modules::Reply reply) override {
    if (command == "setBackIntercept") {
      elur::modules::Json args;
      if (elur::modules::jsonParse(argsJson, args)) {
        if (auto *a = args.get("active"))
          g_backIntercept = a->kind == elur::modules::Json::Bool && a->b;
      }
      reply(true, "{}");
      return;
    }
    if (command == "measureInWindow") {
      elur::modules::Json args;
      if (!elur::modules::jsonParse(argsJson, args)) {
        reply(false, "{\"code\":\"bad_args\"}");
        return;
      }
      int id = 0;
      if (auto *i = args.get("id"))
        id = (int)i->num;
      float x = 0, y = 0, w = 0, h = 0;
      if (!elur::yoga::rectOf(id, x, y, w, h)) {
        reply(false, "{\"code\":\"no_node\"}");
        return;
      }
      // Yoga da coords relativas al padre; la ventana = walk-up no
      // existe en M1 — se reporta el rect del árbol (padre=root para
      // los casos de uso actuales; TODO M2: acumular por ancestros).
      char buf[128];
      snprintf(buf, sizeof(buf),
               "{\"x\":%.1f,\"y\":%.1f,\"width\":%.1f,\"height\":%.1f}",
               x, y, w, h);
      reply(true, buf);
      return;
    }
    reply(false, "{\"code\":\"unknown_command\"}");
  }
};

} // namespace

bool elurWinBackInterceptActive() { return g_backIntercept; }

void elurRegisterUiModule() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurUiModule>());
}

// Registrar generado por `elur build` (ADR-0103): sin bindings de
// paquetes en M1 — stub vacío hasta que exista el codegen windows.
void elur::modules::registerGeneratedModules() {}
