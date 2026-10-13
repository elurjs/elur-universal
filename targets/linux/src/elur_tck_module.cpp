// elur_tck_module.cpp — impl host del módulo de contrato "elur.tck"
// (spec §18, ADR-0095; port de ElurTckModule.kt). Se registra solo
// cuando el appId empieza por "elurTck" — igual que MainActivity, el
// módulo de prueba no existe en apps reales.
//
//   echo        — request/response
//   slow        — reply aparcada; nunca responde solo (el TCK cancela)
//   fail        — vocabulario canónico de errores
//   emitTick    — evento discrete
//   emitFrame   — evento continuous (el registry gatea la suscripción)
//   probe/*     — handle con estado nativo + handle_invalid
//   tck-perm    — permission.request estándar atendido por el registry
//   tck:probe   — platform-view declarada por ElurPlatformViewSource
//               (ADR-0181): GtkButton que emite "probeTap" al click

#include "elur_modules.h"

#include <glib.h>
#include <gtk/gtk.h>

#include <unordered_map>
#include <unordered_set>

namespace {

class ElurTckModule : public elur::modules::ElurModule,
                      public elur::modules::ElurEventSource,
                      public elur::modules::ElurPlatformViewSource {
public:
  std::string name() const override { return "elur.tck"; }

  const std::unordered_map<std::string, std::string> &
  permissions() const override {
    static const std::unordered_map<std::string, std::string> perms = {
        {"tck-perm", "org.freedesktop.impl.portal.Notification"},
    };
    return perms;
  }

  void attachEmit(elur::modules::Emit emit) override {
    emit_ = std::move(emit);
  }

  // ADR-0181 — vista de contrato "probe": GtkButton cuyo "clicked"
  // emite probeTap por el canal del nodo (un GtkGestureClick ajeno
  // quedaría denegado: el botón reclama la secuencia). El bind vive
  // lo que viva la señal — destroy-notify al desconectar/finalizar.
  const std::unordered_map<std::string, elur::modules::PvFactory> &
  platformViews() const override {
    static const std::unordered_map<std::string, elur::modules::PvFactory> pvs =
        {
            {"probe",
             [](int nodeId, elur::modules::PvEmit emit) -> GtkWidget * {
               GtkWidget *b = gtk_button_new_with_label("tck-pv-probe");
               struct Bind {
                 int id;
                 elur::modules::PvEmit emit;
               };
               auto *bind = new Bind{nodeId, std::move(emit)};
               g_signal_connect_data(
                   b, "clicked", G_CALLBACK(+[](GtkWidget *, gpointer p) {
                     auto *bn = static_cast<Bind *>(p);
                     bn->emit(bn->id, "probeTap", "{}");
                   }),
                   bind,
                   [](gpointer p, GClosure *) {
                     delete static_cast<Bind *>(p);
                   },
                   G_CONNECT_DEFAULT);
               return b;
             }},
        };
    return pvs;
  }

  void onCommand(int callId, const std::string &command,
                 const std::string &argsJson,
                 elur::modules::Reply reply) override {
    elur::modules::Json args;
    elur::modules::jsonParse(argsJson, args);
    const elur::modules::Json *v;

    if (command == "echo") {
      // std::string, no c_str(): el payload puede llevar NUL embebido.
      std::string msg = (v = args.get("msg")) ? v->str : std::string();
      reply(true, "{\"pong\":" + elur::modules::jsonQuote(msg) + "}");
      return;
    }
    if (command == "slow") {
      pendings_[callId] = std::move(reply);
      return;
    }
    if (command == "fail") {
      std::string code = (v = args.get("code")) ? v->str : "";
      if (code.empty())
        code = "internal";
      reply(false, "{\"code\":" + elur::modules::jsonQuote(code) +
                       ",\"message\":\"tck fail\"}");
      return;
    }
    if (command == "emitTick") {
      if (emit_)
        emit_("tick", "{\"v\":" + num(args) + "}");
      reply(true, "{}");
      return;
    }
    if (command == "emitFrame") {
      if (emit_)
        emit_("frame", "{\"v\":" + num(args) + "}");
      reply(true, "{}");
      return;
    }
    if (command == "probe/create") {
      std::string id = "h" + std::to_string(++probeSeq_);
      probes_.insert(id);
      reply(true, "{\"handleId\":" + elur::modules::jsonQuote(id) +
                      ",\"n\":" + std::to_string(probeN_) + "}");
      return;
    }
    if (command == "probe/bump") {
      std::string hid = (v = args.get("handleId")) ? v->str : "";
      if (probes_.find(hid) == probes_.end()) {
        reply(false, "{\"code\":\"unavailable\",\"message\":"
                     "\"handle_invalid\"}");
      } else {
        reply(true, "{\"n\":" + std::to_string(++probeN_) + "}");
      }
      return;
    }
    if (command == "release") {
      std::string hid = (v = args.get("handleId")) ? v->str : "";
      probes_.erase(hid);
      reply(true, "{}");
      return;
    }
    reply(false, "{\"code\":\"unknown_command\",\"message\":" +
                     elur::modules::jsonQuote(command) + "}");
  }

  void onCancel(int callId) override {
    auto it = pendings_.find(callId);
    if (it != pendings_.end()) {
      it->second(false, "{\"code\":\"cancelled\",\"message\":"
                        "\"tck cancel\"}");
      pendings_.erase(it);
    }
  }

  void onSessionEnd() override {
    probes_.clear();
    probeN_ = 0;
    for (auto &kv : pendings_)
      kv.second(false, "{\"code\":\"session_reset\",\"message\":"
                       "\"fin de epoch\"}");
    pendings_.clear();
  }

private:
  std::string num(const elur::modules::Json &args) {
    const elur::modules::Json *v = args.get("v");
    if (!v || v->kind != elur::modules::Json::Num)
      return "0";
    // g_ascii_dtostr — locale-independiente (ADR-0160: std::to_string
    // emite coma decimal bajo es_ES y rompe el wire JSON).
    char b[32];
    g_ascii_dtostr(b, sizeof(b), v->num);
    std::string s = b;
    while (s.size() > 1 && s.back() == '0')
      s.pop_back();
    if (!s.empty() && s.back() == '.')
      s.pop_back();
    return s;
  }

  elur::modules::Emit emit_;
  std::unordered_map<int, elur::modules::Reply> pendings_;
  std::unordered_set<std::string> probes_;
  int probeSeq_ = 0;
  int probeN_ = 0;
};

} // namespace

void elurRegisterTckModule() {
  elur::modules::registry().registerModule(std::make_unique<ElurTckModule>());
}
