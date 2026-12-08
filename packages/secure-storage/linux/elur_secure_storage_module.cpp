// elur_secure_storage_module.cpp — binding Linux del módulo "secure_storage"
// (@elurjs/secure-storage, ADR-0242).
// Usa el Secret Service del escritorio (GNOME Keyring / KWallet) vía `secret-tool`
// con atributos saneados y degradación fail-closed (`unavailable`) si no está disponible.

#include "elur_modules.h"
#include <errno.h>
#include <glib.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#include <string>
#include <vector>

namespace {

using namespace elur::modules;

bool isSafeAttr(const std::string &s) {
  if (s.empty() || s.front() == '-') return false;
  for (unsigned char c : s) {
    if (c < 0x20 || c == 0x7f) return false;
  }
  return true;
}

bool hasSecretTool() {
  static int cached = -1;
  if (cached == -1) {
    gchar *p = g_find_program_in_path("secret-tool");
    cached = (p != nullptr) ? 1 : 0;
    g_free(p);
  }
  return cached == 1;
}

bool secretToolLookup(const std::string &app, const std::string &ns,
                      const std::string &key, std::string &out) {
  if (!isSafeAttr(app) || !isSafeAttr(ns) || !isSafeAttr(key)) return false;
  gchar *argv[] = {
      const_cast<gchar *>("secret-tool"), const_cast<gchar *>("lookup"),
      const_cast<gchar *>("--"),
      const_cast<gchar *>("elur-app"), const_cast<gchar *>(app.c_str()),
      const_cast<gchar *>("elur-ns"), const_cast<gchar *>(ns.c_str()),
      const_cast<gchar *>("elur-key"), const_cast<gchar *>(key.c_str()),
      nullptr};
  gchar *stdoutBuf = nullptr;
  gint status = 0;
  if (!g_spawn_sync(nullptr, argv, nullptr,
                    static_cast<GSpawnFlags>(G_SPAWN_SEARCH_PATH | G_SPAWN_STDERR_TO_DEV_NULL),
                    nullptr, nullptr, &stdoutBuf, nullptr, &status, nullptr)) {
    return false;
  }
  bool ok = (status == 0 && stdoutBuf != nullptr);
  if (ok) out = stdoutBuf;
  g_free(stdoutBuf);
  return ok;
}

bool secretToolStore(const std::string &app, const std::string &ns,
                     const std::string &key, const std::string &value) {
  if (!isSafeAttr(app) || !isSafeAttr(ns) || !isSafeAttr(key)) return false;
  std::string label = "Elur " + app + " (" + ns + "/" + key + ")";
  gchar *argv[] = {
      const_cast<gchar *>("secret-tool"), const_cast<gchar *>("store"),
      const_cast<gchar *>("--label"), const_cast<gchar *>(label.c_str()),
      const_cast<gchar *>("--"),
      const_cast<gchar *>("elur-app"), const_cast<gchar *>(app.c_str()),
      const_cast<gchar *>("elur-ns"), const_cast<gchar *>(ns.c_str()),
      const_cast<gchar *>("elur-key"), const_cast<gchar *>(key.c_str()),
      nullptr};
  gint stdinFd = -1;
  GPid pid = 0;
  if (!g_spawn_async_with_pipes(
          nullptr, argv, nullptr,
          static_cast<GSpawnFlags>(G_SPAWN_SEARCH_PATH | G_SPAWN_DO_NOT_REAP_CHILD |
                                   G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL),
          nullptr, nullptr, &pid, &stdinFd, nullptr, nullptr, nullptr)) {
    return false;
  }
  bool writeOk = true;
  if (stdinFd >= 0) {
    size_t written = 0;
    while (written < value.size()) {
      ssize_t n = write(stdinFd, value.data() + written, value.size() - written);
      if (n < 0) {
        if (errno == EINTR) continue;
        writeOk = false;
        break;
      }
      written += static_cast<size_t>(n);
    }
    close(stdinFd);
  }
  int st = 0;
  waitpid(pid, &st, 0);
  g_spawn_close_pid(pid);
  return writeOk && WIFEXITED(st) && WEXITSTATUS(st) == 0;
}

bool secretToolClear(const std::string &app, const std::string &ns,
                     const std::string &key) {
  if (!isSafeAttr(app) || !isSafeAttr(ns)) return false;
  if (!key.empty() && !isSafeAttr(key)) return false;
  std::vector<gchar *> argv = {
      const_cast<gchar *>("secret-tool"), const_cast<gchar *>("clear"),
      const_cast<gchar *>("--"),
      const_cast<gchar *>("elur-app"), const_cast<gchar *>(app.c_str()),
      const_cast<gchar *>("elur-ns"), const_cast<gchar *>(ns.c_str())};
  if (!key.empty()) {
    argv.push_back(const_cast<gchar *>("elur-key"));
    argv.push_back(const_cast<gchar *>(key.c_str()));
  }
  argv.push_back(nullptr);
  gint status = 0;
  return g_spawn_sync(nullptr, argv.data(), nullptr,
                      static_cast<GSpawnFlags>(G_SPAWN_SEARCH_PATH |
                                               G_SPAWN_STDOUT_TO_DEV_NULL |
                                               G_SPAWN_STDERR_TO_DEV_NULL),
                      nullptr, nullptr, nullptr, nullptr, &status, nullptr) &&
         status == 0;
}

class ElurSecureStorageModule : public ElurModule {
public:
  std::string name() const override { return "secure_storage"; }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 Reply reply) override {
    Json args;
    if (!jsonParse(argsJson.empty() ? "{}" : argsJson, args)) {
      reply(false, "{\"code\":\"internal\",\"message\":\"args JSON inválidos\"}");
      return;
    }
    auto strOf = [&](const char *k, const std::string &def = "") -> std::string {
      const Json *v = args.get(k);
      return (v && v->kind == Json::Str) ? v->str : def;
    };
    std::string app = registry().appId();
    std::string ns = strOf("namespace", "default");
    if (ns.empty()) ns = "default";

    if (command == "info") {
      bool st = hasSecretTool();
      reply(true, std::string("{\"backend\":") +
                      jsonQuote(st ? "linux-libsecret" : "unavailable") +
                      ",\"hardwareBacked\":false}");
      return;
    }
    std::string key = strOf("key");
    if (command == "get") {
      std::string val;
      if (hasSecretTool() && secretToolLookup(app, ns, key, val)) {
        reply(true, "{\"value\":" + jsonQuote(val) + "}");
      } else {
        reply(true, "{\"value\":null}");
      }
      return;
    }
    if (command == "set") {
      std::string val = strOf("value");
      bool ok = hasSecretTool() && secretToolStore(app, ns, key, val);
      if (!ok) {
        reply(false, "{\"code\":\"unavailable\",\"message\":\"libsecret no disponible\"}");
        return;
      }
      reply(true, "{\"ok\":true}");
      return;
    }
    if (command == "del") {
      if (hasSecretTool()) secretToolClear(app, ns, key);
      reply(true, "{\"ok\":true}");
      return;
    }
    if (command == "has") {
      std::string val;
      bool exists = hasSecretTool() && secretToolLookup(app, ns, key, val);
      reply(true, std::string("{\"exists\":") + (exists ? "true" : "false") + "}");
      return;
    }
    if (command == "clear") {
      if (hasSecretTool()) secretToolClear(app, ns, "");
      reply(true, "{\"ok\":true}");
      return;
    }
    reply(false, "{\"code\":\"unsupported\",\"message\":\"comando secure_storage desconocido\"}");
  }
};

} // namespace

void elurjs_secure_storage_register() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurSecureStorageModule>());
}
