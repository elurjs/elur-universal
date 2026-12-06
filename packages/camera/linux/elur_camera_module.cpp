// elur_camera_module.cpp — binding Linux del módulo opcional "camera"
// (@elurjs/camera). Captura un frame desde V4L2 (`/dev/video0`) usando
// `ffmpeg` o `fswebcam` cuando está disponible en PATH.

#include "targets/linux/src/elur_modules.h"
#include <glib.h>
#include <unistd.h>
#include <fstream>
#include <string>
#include <vector>

namespace {

using namespace elur::modules;

bool hasV4l2Device() {
  return access("/dev/video0", R_OK) == 0;
}

std::string findCaptureTool() {
  if (gchar *p = g_find_program_in_path("ffmpeg")) {
    g_free(p);
    return "ffmpeg";
  }
  if (gchar *p = g_find_program_in_path("fswebcam")) {
    g_free(p);
    return "fswebcam";
  }
  return "";
}

class ElurCameraModule : public ElurModule {
public:
  std::string name() const override { return "camera"; }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 Reply reply) override {
    Json args;
    if (!jsonParse(argsJson.empty() ? "{}" : argsJson, args)) {
      reply(false, "{\"code\":\"internal\",\"message\":\"args JSON inválidos\"}");
      return;
    }

    if (command == "isAvailable") {
      bool av = hasV4l2Device() && !findCaptureTool().empty();
      reply(true, std::string("{\"available\":") + (av ? "true" : "false") + "}");
      return;
    }

    if (command == "capturePhoto") {
      std::string tool = findCaptureTool();
      if (!hasV4l2Device() || tool.empty()) {
        reply(false, "{\"code\":\"unavailable\",\"message\":\"no hay dispositivo /dev/video0 o ffmpeg/fswebcam\"}");
        return;
      }
      const Json *inc = args.get("includeBase64");
      bool includeBase64 = !(inc && inc->kind == Json::Bool && !inc->b);

      gchar *tmpPath = g_strdup_printf("/tmp/elur-cam-%" G_GINT64_FORMAT ".jpg", g_get_monotonic_time());
      std::string outPath(tmpPath);
      g_free(tmpPath);

      std::vector<gchar *> argv;
      if (tool == "ffmpeg") {
        argv = {
            const_cast<gchar *>("ffmpeg"),
            const_cast<gchar *>("-y"),
            const_cast<gchar *>("-f"),
            const_cast<gchar *>("video4linux2"),
            const_cast<gchar *>("-i"),
            const_cast<gchar *>("/dev/video0"),
            const_cast<gchar *>("-frames:v"),
            const_cast<gchar *>("1"),
            const_cast<gchar *>(outPath.c_str()),
            nullptr,
        };
      } else {
        argv = {
            const_cast<gchar *>("fswebcam"),
            const_cast<gchar *>("--no-banner"),
            const_cast<gchar *>("-q"),
            const_cast<gchar *>(outPath.c_str()),
            nullptr,
        };
      }

      gint status = 0;
      bool ok = g_spawn_sync(
          nullptr, argv.data(), nullptr,
          static_cast<GSpawnFlags>(G_SPAWN_SEARCH_PATH | G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL),
          nullptr, nullptr, nullptr, nullptr, &status, nullptr);
      if (!ok || status != 0) {
        reply(true, "{\"canceled\":true}");
        return;
      }

      std::ifstream f(outPath, std::ios::binary | std::ios::ate);
      size_t size = 0;
      std::string b64;
      if (f) {
        auto end = f.tellg();
        if (end > 0) size = static_cast<size_t>(end);
        if (includeBase64 && size > 0 && size <= 10 * 1024 * 1024) {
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
      std::string res = "{\"canceled\":false,\"mimeType\":\"image/jpeg\",\"size\":" +
                        std::to_string(size) + ",\"uri\":" + jsonQuote("file://" + outPath);
      if (!b64.empty()) {
        res += ",\"base64\":" + jsonQuote(b64) +
               ",\"dataUri\":" + jsonQuote("data:image/jpeg;base64," + b64);
      }
      res += "}";
      reply(true, res);
      return;
    }

    if (command == "captureVideo") {
      reply(false, "{\"code\":\"unavailable\",\"message\":\"captureVideo no soportado aún en Linux V4L2\"}");
      return;
    }

    reply(false, "{\"code\":\"unsupported\",\"message\":\"comando camera desconocido\"}");
  }
};

} // namespace

extern "C" void elurjs_camera_register() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurCameraModule>());
}
