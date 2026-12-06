// elur_microphone_module.cpp — binding Linux del módulo opcional "microphone"
// (@elurjs/microphone). Graba audio WAV real usando `arecord` o `pw-record`
// de forma asíncrona (sin bloquear la UI GTK4).

#include "elur_modules.h"
#include <glib.h>
#include <signal.h>
#include <sys/wait.h>
#include <fstream>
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

std::string findAudioRecorder() {
  if (gchar *p = g_find_program_in_path("arecord")) {
    g_free(p);
    return "arecord";
  }
  if (gchar *p = g_find_program_in_path("pw-record")) {
    g_free(p);
    return "pw-record";
  }
  return "";
}

std::string readRecordedJson(const std::string &path, gint64 durationMs,
                             bool includeBase64, size_t maxBytes) {
  std::ifstream f(path, std::ios::binary | std::ios::ate);
  size_t size = 0;
  std::string b64;
  if (f) {
    auto end = f.tellg();
    if (end > 0) size = static_cast<size_t>(end);
    if (includeBase64 && size > 0 && size <= maxBytes) {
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
  if (size == 0) return "{\"recording\":false,\"canceled\":true}";
  std::string out = "{\"recording\":false,\"canceled\":false,\"mimeType\":\"audio/wav\""
                    ",\"durationMs\":" + std::to_string(durationMs) +
                    ",\"size\":" + std::to_string(size) +
                    ",\"uri\":" + jsonQuote("file://" + path);
  if (!b64.empty()) out += ",\"base64\":" + jsonQuote(b64);
  out += "}";
  return out;
}

class ElurMicrophoneModule : public ElurModule {
public:
  std::string name() const override { return "microphone"; }

  ~ElurMicrophoneModule() override {
    if (childPid_ > 0) {
      kill(childPid_, SIGTERM);
      waitpid(childPid_, nullptr, 0);
      g_spawn_close_pid(childPid_);
      childPid_ = 0;
    }
  }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 Reply reply) override {
    Json args;
    if (!jsonParse(argsJson.empty() ? "{}" : argsJson, args)) {
      reply(false, "{\"code\":\"internal\",\"message\":\"args JSON inválidos\"}");
      return;
    }

    if (command == "isAvailable") {
      bool av = !findAudioRecorder().empty();
      reply(true, std::string("{\"available\":") + (av ? "true" : "false") + "}");
      return;
    }

    if (command == "status") {
      bool rec = childPid_ > 0;
      gint64 dur = rec ? (g_get_monotonic_time() - startedUs_) / 1000 : 0;
      reply(true, std::string("{\"recording\":") + (rec ? "true" : "false") +
                      ",\"durationMs\":" + std::to_string(dur) + ",\"amplitude\":0}");
      return;
    }

    if (command == "start") {
      std::string tool = findAudioRecorder();
      if (tool.empty()) {
        reply(false, "{\"code\":\"unavailable\",\"message\":\"arecord/pw-record no encontrado\"}");
        return;
      }
      if (childPid_ > 0) {
        reply(true, "{\"recording\":true,\"uri\":" + jsonQuote("file://" + outPath_) + "}");
        return;
      }
      gchar *tmpPath = g_strdup_printf("/tmp/elur-mic-%" G_GINT64_FORMAT ".wav", g_get_monotonic_time());
      outPath_ = tmpPath;
      g_free(tmpPath);

      std::vector<gchar *> argv;
      if (tool == "arecord") {
        argv = {
            const_cast<gchar *>("arecord"),
            const_cast<gchar *>("-q"),
            const_cast<gchar *>("-f"),
            const_cast<gchar *>("cd"),
            const_cast<gchar *>("-t"),
            const_cast<gchar *>("wav"),
            const_cast<gchar *>(outPath_.c_str()),
            nullptr,
        };
      } else {
        argv = {
            const_cast<gchar *>("pw-record"),
            const_cast<gchar *>(outPath_.c_str()),
            nullptr,
        };
      }
      GPid pid = 0;
      if (!g_spawn_async(nullptr, argv.data(), nullptr,
                         static_cast<GSpawnFlags>(G_SPAWN_SEARCH_PATH | G_SPAWN_DO_NOT_REAP_CHILD |
                                                  G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL),
                         nullptr, nullptr, &pid, nullptr)) {
        reply(false, "{\"code\":\"internal\",\"message\":\"no se pudo iniciar grabación\"}");
        return;
      }
      childPid_ = pid;
      startedUs_ = g_get_monotonic_time();
      reply(true, "{\"recording\":true,\"startedAt\":" +
                      std::to_string(g_get_real_time() / 1000) +
                      ",\"uri\":" + jsonQuote("file://" + outPath_) + "}");
      return;
    }

    if (command == "stop") {
      if (childPid_ <= 0) {
        reply(true, "{\"recording\":false,\"canceled\":true}");
        return;
      }
      const Json *inc = args.get("includeBase64");
      bool includeBase64 = !(inc && inc->kind == Json::Bool && !inc->b);
      const Json *mb = args.get("maxBytes");
      size_t maxBytes = (mb && mb->kind == Json::Num && mb->num > 0)
                            ? static_cast<size_t>(mb->num)
                            : (10 * 1024 * 1024);
      kill(childPid_, SIGINT);
      waitpid(childPid_, nullptr, 0);
      g_spawn_close_pid(childPid_);
      childPid_ = 0;
      gint64 dur = (g_get_monotonic_time() - startedUs_) / 1000;
      reply(true, readRecordedJson(outPath_, dur, includeBase64, maxBytes));
      return;
    }

    if (command == "record") {
      std::string tool = findAudioRecorder();
      if (tool.empty()) {
        reply(false, "{\"code\":\"unavailable\",\"message\":\"arecord/pw-record no encontrado\"}");
        return;
      }
      const Json *d = args.get("durationMs");
      int sec = (d && d->kind == Json::Num && d->num >= 1000)
                    ? static_cast<int>((d->num + 500) / 1000)
                    : 3;
      if (sec < 1) sec = 1;
      if (sec > 120) sec = 120;
      const Json *inc = args.get("includeBase64");
      bool includeBase64 = !(inc && inc->kind == Json::Bool && !inc->b);
      const Json *mb = args.get("maxBytes");
      size_t maxBytes = (mb && mb->kind == Json::Num && mb->num > 0)
                            ? static_cast<size_t>(mb->num)
                            : (10 * 1024 * 1024);

      std::thread([sec, includeBase64, maxBytes, reply = std::move(reply)]() mutable {
        gchar *tmpPath = g_strdup_printf("/tmp/elur-mic-%" G_GINT64_FORMAT ".wav", g_get_monotonic_time());
        std::string path(tmpPath);
        g_free(tmpPath);
        std::string secStr = std::to_string(sec);
        gint64 t0 = g_get_monotonic_time();
        std::vector<gchar *> argv = {
            const_cast<gchar *>("arecord"),
            const_cast<gchar *>("-q"),
            const_cast<gchar *>("-f"),
            const_cast<gchar *>("cd"),
            const_cast<gchar *>("-t"),
            const_cast<gchar *>("wav"),
            const_cast<gchar *>("-d"),
            const_cast<gchar *>(secStr.c_str()),
            const_cast<gchar *>(path.c_str()),
            nullptr,
        };
        gint status = 0;
        if (!g_spawn_sync(nullptr, argv.data(), nullptr,
                          static_cast<GSpawnFlags>(G_SPAWN_SEARCH_PATH | G_SPAWN_STDOUT_TO_DEV_NULL |
                                                   G_SPAWN_STDERR_TO_DEV_NULL),
                          nullptr, nullptr, nullptr, nullptr, &status, nullptr) ||
            status != 0) {
          postReply(std::move(reply), true, "{\"canceled\":true}");
          return;
        }
        gint64 elapsed = (g_get_monotonic_time() - t0) / 1000;
        postReply(std::move(reply), true, readRecordedJson(path, elapsed, includeBase64, maxBytes));
      }).detach();
      return;
    }

    reply(false, "{\"code\":\"unsupported\",\"message\":\"comando microphone desconocido\"}");
  }

private:
  GPid childPid_ = 0;
  gint64 startedUs_ = 0;
  std::string outPath_;
};

} // namespace

void elurjs_microphone_register() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurMicrophoneModule>());
}
