// elur_files_module.cpp — binding Linux del módulo opcional "files"
// (@elurjs/files, ADR-0242). Abre el selector nativo (`zenity --file-selection`)
// en hilo worker para no bloquear GTK4 y devuelve los archivos en el hilo principal.

#include "elur_modules.h"
#include <glib.h>
#include <fstream>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

namespace {

using namespace elur::modules;

struct ReplyPayload {
  Reply reply;
  bool ok;
  std::string body;
};

gboolean dispatchReplyOnMain(gpointer data) {
  auto *p = static_cast<ReplyPayload *>(data);
  if (p->reply) p->reply(p->ok, p->body);
  delete p;
  return G_SOURCE_REMOVE;
}

void postReply(Reply reply, bool ok, std::string body) {
  auto *p = new ReplyPayload{std::move(reply), ok, std::move(body)};
  g_idle_add(dispatchReplyOnMain, p);
}

std::string basenameOf(const std::string &path) {
  auto pos = path.find_last_of('/');
  return pos == std::string::npos ? path : path.substr(pos + 1);
}

std::string guessMime(const std::string &name) {
  auto dot = name.find_last_of('.');
  if (dot == std::string::npos) return "application/octet-stream";
  std::string ext = name.substr(dot + 1);
  if (ext == "png" || ext == "PNG") return "image/png";
  if (ext == "jpg" || ext == "jpeg" || ext == "JPG") return "image/jpeg";
  if (ext == "webp") return "image/webp";
  if (ext == "pdf" || ext == "PDF") return "application/pdf";
  if (ext == "json") return "application/json";
  if (ext == "txt") return "text/plain";
  return "application/octet-stream";
}

class ElurFilesModule : public ElurModule {
public:
  std::string name() const override { return "files"; }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 Reply reply) override {
    if (command != "pick") {
      reply(false, "{\"code\":\"unsupported\",\"message\":\"comando files desconocido\"}");
      return;
    }
    Json args;
    if (!jsonParse(argsJson.empty() ? "{}" : argsJson, args)) {
      reply(false, "{\"code\":\"internal\",\"message\":\"args JSON inválidos\"}");
      return;
    }
    const Json *m = args.get("multiple");
    bool multiple = (m && m->kind == Json::Bool && m->b);
    const Json *inc = args.get("includeBase64");
    bool includeBase64 = !(inc && inc->kind == Json::Bool && !inc->b);
    const Json *mb = args.get("maxBytes");
    size_t maxBytes = (mb && mb->kind == Json::Num && mb->num > 0)
                          ? static_cast<size_t>(mb->num)
                          : (10 * 1024 * 1024);

    gchar *zenity = g_find_program_in_path("zenity");
    if (!zenity) {
      reply(true, "{\"canceled\":true,\"files\":[]}");
      return;
    }
    g_free(zenity);

    std::thread([multiple, includeBase64, maxBytes, reply = std::move(reply)]() mutable {
      std::vector<gchar *> argv = {
          const_cast<gchar *>("zenity"),
          const_cast<gchar *>("--file-selection"),
          const_cast<gchar *>("--title=Seleccionar archivo"),
          const_cast<gchar *>("--separator=\n"),
      };
      if (multiple) argv.push_back(const_cast<gchar *>("--multiple"));
      argv.push_back(nullptr);

      gchar *stdoutBuf = nullptr;
      gint status = 0;
      if (!g_spawn_sync(nullptr, argv.data(), nullptr,
                        static_cast<GSpawnFlags>(G_SPAWN_SEARCH_PATH | G_SPAWN_STDERR_TO_DEV_NULL),
                        nullptr, nullptr, &stdoutBuf, nullptr, &status, nullptr) ||
          status != 0 || !stdoutBuf) {
        g_free(stdoutBuf);
        postReply(std::move(reply), true, "{\"canceled\":true,\"files\":[]}");
        return;
      }

      std::istringstream iss(stdoutBuf);
      g_free(stdoutBuf);
      std::string line;
      std::string json = "{\"canceled\":false,\"files\":[";
      size_t count = 0;
      while (std::getline(iss, line)) {
        if (line.empty()) continue;
        std::ifstream f(line, std::ios::binary | std::ios::ate);
        size_t size = 0;
        std::string b64;
        if (f) {
          auto end = f.tellg();
          if (end > 0) size = static_cast<size_t>(end);
          if (includeBase64 && size <= maxBytes && size > 0) {
            std::vector<unsigned char> buf(size);
            f.seekg(0, std::ios::beg);
            if (f.read(reinterpret_cast<char *>(buf.data()), static_cast<std::streamsize>(size))) {
              gchar *enc = g_base64_encode(buf.data(), buf.size());
              if (enc) {
                b64 = enc;
                g_free(enc);
              }
            }
          }
        }
        if (count++ > 0) json += ",";
        std::string fname = basenameOf(line);
        json += "{\"name\":" + jsonQuote(fname) +
                ",\"mimeType\":" + jsonQuote(guessMime(fname)) +
                ",\"size\":" + std::to_string(size) +
                ",\"uri\":" + jsonQuote("file://" + line);
        if (!b64.empty()) json += ",\"base64\":" + jsonQuote(b64);
        json += "}";
      }
      json += "]}";
      if (count == 0) {
        postReply(std::move(reply), true, "{\"canceled\":true,\"files\":[]}");
        return;
      }
      postReply(std::move(reply), true, std::move(json));
    }).detach();
  }
};

} // namespace

void elurjs_files_register() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurFilesModule>());
}
