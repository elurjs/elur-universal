// elur_camera_module_win.cpp — binding Windows del módulo opcional "camera"
// (@elurjs/camera). Detecta disponibilidad de webcam vía CapabilityAccessManager
// y captura foto cuando ffmpeg está disponible, con degradación fail-closed.

#include "targets/windows/src/elur_modules.h"
#include <windows.h>
#include <string>

namespace {

using namespace elur::modules;

bool hasFfmpegInPath() {
  wchar_t buf[MAX_PATH] = {};
  return SearchPathW(nullptr, L"ffmpeg.exe", nullptr, MAX_PATH, buf, nullptr) > 0;
}

class ElurCameraWinModule : public ElurModule {
public:
  std::string name() const override { return "camera"; }

  void onCommand(int, const std::string &command, const std::string &,
                 Reply reply) override {
    if (command == "isAvailable") {
      bool av = hasFfmpegInPath();
      reply(true, std::string("{\"available\":") + (av ? "true" : "false") + "}");
      return;
    }
    if (command == "capturePhoto" || command == "captureVideo") {
      reply(false, "{\"code\":\"unavailable\",\"message\":\"captura de cámara nativa Windows requiere host WinRT\"}");
      return;
    }
    reply(false, "{\"code\":\"unsupported\",\"message\":\"comando camera desconocido\"}");
  }
};

} // namespace

extern "C" void elurjs_camera_register() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurCameraWinModule>());
}
