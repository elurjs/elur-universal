// elur_ui_module.cpp — módulo builtin "ui" (ADR-0200 / ADR-0202):
// - measureInWindow { id } → { x, y, width, height } en coordenadas lógicas
// - setBackIntercept { active } → {} (habilita Escape para overlays/guards)

#include "elur_host.h"
#include "elur_modules.h"
#include "elur_renderer.h"

#include <glib.h>

#include <cstdio>
#include <memory>
#include <string>

namespace {

struct MeasureReq {
  int id = 0;
  elur::modules::Reply reply;
};

void respondMeasure(int id, const elur::modules::Reply &reply) {
  double x = 0, y = 0, w = 0, h = 0;
  if (elur::g_rend)
    elur::g_rend->measureInWindow(id, x, y, w, h);
  char bx[32], by[32], bw[32], bh[32];
  g_ascii_dtostr(bx, sizeof bx, x);
  g_ascii_dtostr(by, sizeof by, y);
  g_ascii_dtostr(bw, sizeof bw, w);
  g_ascii_dtostr(bh, sizeof bh, h);
  char json[192];
  snprintf(json, sizeof json,
           "{\"x\":%s,\"y\":%s,\"width\":%s,\"height\":%s}", bx, by, bw, bh);
  reply(true, json);
}

class ElurUiModule : public elur::modules::ElurModule {
public:
  std::string name() const override { return "ui"; }

  void onSessionEnd() override { elur::hostSetBackIntercept(false); }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 elur::modules::Reply reply) override {
    elur::modules::Json args;
    elur::modules::jsonParse(argsJson, args);
    if (command == "setBackIntercept") {
      const auto *a = args.get("active");
      bool active = a && a->kind == elur::modules::Json::Bool && a->b;
      elur::hostSetBackIntercept(active);
      reply(true, "{}");
      return;
    }
    if (command == "measureInWindow") {
      const auto *idVal = args.get("id");
      int id = (idVal && idVal->kind == elur::modules::Json::Num)
                   ? static_cast<int>(idVal->num)
                   : 0;
#if ELUR_THREAD_MODEL_D
      auto *req = new MeasureReq{id, std::move(reply)};
      g_idle_add(
          [](gpointer data) -> gboolean {
            std::unique_ptr<MeasureReq> r(static_cast<MeasureReq *>(data));
            respondMeasure(r->id, r->reply);
            return G_SOURCE_REMOVE;
          },
          req);
#else
      respondMeasure(id, reply);
#endif
      return;
    }
    reply(false,
          "{\"code\":\"unknown_command\",\"message\":" +
              elur::modules::jsonQuote("comando desconocido: " + command) +
              "}");
  }
};

} // namespace

void elurRegisterUiModule() {
  elur::modules::registry().registerModule(std::make_unique<ElurUiModule>());
}
