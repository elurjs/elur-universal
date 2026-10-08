// elur_kv_module.cpp — binding Linux del módulo "kv" (@elurjs/kv,
// ADR-0079 §7.4). Port de ElurKvModule.kt: hostObject "store" con
// handles opacos h-N, métodos get/set/del/keys, evento `changed`
// {handleId,key,value|null} gated por suscripción, release-all por
// epoch (onSessionEnd).
//
// Backend: fichero JSON plano en
// $XDG_DATA_HOME/elur/<appId>/kv.json (SharedPreferences ≈ INI plano;
// JSON porque las claves de la app son arbitrarias). Escritura
// atómica por tmp+rename — persiste a disco, sobrevive process-death.

#include "targets/linux/src/elur_modules.h"
#include <glib.h>
#include <string>
#include <unordered_map>

namespace {

using namespace elur::modules;

std::string storePath() {
  return std::string(g_get_user_data_dir()) + "/elur/" + registry().appId() +
         "/kv.json";
}

class KvFile {
public:
  std::unordered_map<std::string, std::string> load() {
    std::unordered_map<std::string, std::string> m;
    gchar *buf = nullptr;
    gsize len = 0;
    if (!g_file_get_contents(storePath().c_str(), &buf, &len, nullptr))
      return m;
    Json j;
    if (jsonParse(std::string(buf, len), j) && j.kind == Json::Obj)
      for (auto &kv : j.obj)
        if (kv.second.kind == Json::Str)
          m[kv.first] = kv.second.str;
    g_free(buf);
    return m;
  }

  void save(const std::unordered_map<std::string, std::string> &m) {
    std::string path = storePath();
    g_mkdir_with_parents(
        (std::string(g_get_user_data_dir()) + "/elur/" + registry().appId())
            .c_str(),
        0700);
    std::string out = "{";
    bool first = true;
    for (auto &kv : m) {
      if (!first)
        out += ",";
      out += jsonQuote(kv.first) + ":" + jsonQuote(kv.second);
      first = false;
    }
    out += "}";
    std::string tmp = path + ".tmp";
    if (g_file_set_contents(tmp.c_str(), out.c_str(), (gssize)out.size(),
                            nullptr))
      rename(tmp.c_str(), path.c_str());
  }
};

class ElurKvModule : public ElurModule, public ElurEventSource {
public:
  std::string name() const override { return "kv"; }
  void attachEmit(Emit emit) override { emit_ = std::move(emit); }
  void onSessionEnd() override { handles_.clear(); }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 Reply reply) override {
    Json args;
    if (!jsonParse(argsJson.empty() ? "{}" : argsJson, args)) {
      reply(false, "{\"code\":\"internal\",\"message\":\"args JSON "
                   "inválidos\"}");
      return;
    }
    auto strOf = [&](const char *k) -> std::string {
      const Json *v = args.get(k);
      return v ? v->str : "";
    };

    if (command == "store/create") {
      std::string id = "h-" + std::to_string(++seq_);
      handles_.insert(id);
      reply(true, "{\"handleId\":" + jsonQuote(id) +
                      ",\"backend\":\"gkeyfile-json\"}");
      return;
    }
    if (command == "release") {
      handles_.erase(strOf("handleId"));
      reply(true, "{}");
      return;
    }
    std::string hid = strOf("handleId");
    if (handles_.find(hid) == handles_.end()) {
      reply(false, "{\"code\":\"unavailable\",\"message\":\"handle_"
                   "invalid\"}");
      return;
    }
    std::string key = strOf("key");
    if (command == "store/get") {
      auto m = kv_.load();
      auto it = m.find(key);
      reply(true, it == m.end() ? "{\"value\":null}"
                                : "{\"value\":" + jsonQuote(it->second) + "}");
      return;
    }
    if (command == "store/set") {
      auto m = kv_.load();
      m[key] = strOf("value");
      kv_.save(m);
      emitChanged(hid, key, "\"" + jsonEscape(strOf("value")) + "\"");
      reply(true, "{}");
      return;
    }
    if (command == "store/del") {
      auto m = kv_.load();
      m.erase(key);
      kv_.save(m);
      emitChanged(hid, key, "null");
      reply(true, "{}");
      return;
    }
    if (command == "store/keys") {
      auto m = kv_.load();
      std::string ks = "[";
      bool first = true;
      for (auto &kv : m) {
        if (!first)
          ks += ",";
        ks += jsonQuote(kv.first);
        first = false;
      }
      reply(true, "{\"keys\":" + ks + "]}");
      return;
    }
    reply(false, "{\"code\":\"unknown_command\",\"message\":" +
                     jsonQuote("comando desconocido: " + command) + "}");
  }

private:
  void emitChanged(const std::string &hid, const std::string &key,
                   const std::string &valueJson) {
    if (emit_)
      emit_("changed", "{\"handleId\":" + jsonQuote(hid) + ",\"key\":" +
                           jsonQuote(key) + ",\"value\":" + valueJson + "}");
  }

  KvFile kv_;
  Emit emit_;
  std::unordered_set<std::string> handles_;
  int seq_ = 0;
};

} // namespace

void elurjs_kv_register() {
  elur::modules::registry().registerModule(std::make_unique<ElurKvModule>());
}
