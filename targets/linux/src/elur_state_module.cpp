// elur_state_module.cpp — módulo builtin "state" (U21/ADR-0075, port
// de ElurStateModule.kt). Retiene el último snapshot NavState que JS
// empuja ("save", fire-and-forget) y lo devuelve por "getRestore".
// La serialización es íntegramente JS — el host almacena el payload
// sin inspeccionarlo.
//
// Fase 1 Linux: memoria de proceso — getRestore devuelve null en boot
// fresco (no hay savedInstanceState equivalente). Persistir a disco
// para restore tras quit→relaunch es decisión de producto pendiente
// (el escritorio no distingue "muerte de proceso" de "salir").

#include "elur_modules.h"

namespace {

class ElurStateModule : public elur::modules::ElurModule {
public:
  std::string name() const override { return "state"; }

  void onCommand(int, const std::string &command,
                 const std::string &argsJson,
                 elur::modules::Reply reply) override {
    if (command == "save") {
      // §4.2.2: reply único por callId — aunque JS lo invoque
      // fire-and-forget, una invocación sin respuesta deja el slot
      // pending ocupado hasta reset (fuga de callIds).
      lastSnapshot_ = argsJson;
      reply(true, "{}");
      return;
    }
    if (command == "getRestore") {
      // Boot fresco: null (seed vendría de disco en el restore real).
      reply(true, "{\"snapshot\":null}");
      return;
    }
    reply(false, "{\"code\":\"unknown_command\",\"message\":" +
                     elur::modules::jsonQuote("comando desconocido: " +
                                              command) +
                     "}");
  }

private:
  std::string lastSnapshot_;
};

} // namespace

void elurRegisterStateModule() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurStateModule>());
}
