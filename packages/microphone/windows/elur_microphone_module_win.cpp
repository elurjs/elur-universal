// elur_microphone_module_win.cpp — binding Windows del módulo opcional "microphone"
// (@elurjs/microphone) usando WinMM (`waveInGetNumDevs` + `mciSendStringW`).

#include "targets/windows/src/elur_modules.h"
#include <windows.h>
#include <mmsystem.h>
#include <fstream>
#include <string>

#pragma comment(lib, "Winmm.lib")

namespace {

using namespace elur::modules;

class ElurMicrophoneWinModule : public ElurModule {
public:
  std::string name() const override { return "microphone"; }

  void onCommand(int, const std::string &command, const std::string &,
                 Reply reply) override {
    if (command == "isAvailable") {
      bool av = waveInGetNumDevs() > 0;
      reply(true, std::string("{\"available\":") + (av ? "true" : "false") + "}");
      return;
    }
    if (command == "status") {
      DWORD elapsed = recording_ ? (GetTickCount() - startedTick_) : 0;
      reply(true, std::string("{\"recording\":") + (recording_ ? "true" : "false") +
                      ",\"durationMs\":" + std::to_string(elapsed) + ",\"amplitude\":0}");
      return;
    }
    if (command == "start") {
      if (waveInGetNumDevs() == 0) {
        reply(false, "{\"code\":\"unavailable\",\"message\":\"no hay dispositivo de entrada de audio\"}");
        return;
      }
      mciSendStringW(L"close elur_mic", nullptr, 0, nullptr);
      if (mciSendStringW(L"open new type waveaudio alias elur_mic", nullptr, 0, nullptr) != 0 ||
          mciSendStringW(L"record elur_mic", nullptr, 0, nullptr) != 0) {
        reply(false, "{\"code\":\"internal\",\"message\":\"error iniciando grabación WinMM\"}");
        return;
      }
      recording_ = true;
      startedTick_ = GetTickCount();
      reply(true, "{\"recording\":true}");
      return;
    }
    if (command == "stop") {
      if (!recording_) {
        reply(true, "{\"recording\":false,\"canceled\":true}");
        return;
      }
      DWORD elapsed = GetTickCount() - startedTick_;
      recording_ = false;
      wchar_t tmpDir[MAX_PATH] = {};
      GetTempPathW(MAX_PATH, tmpDir);
      std::wstring wpath = std::wstring(tmpDir) + L"elur-mic-" + std::to_wstring(GetTickCount()) + L".wav";
      std::wstring saveCmd = L"save elur_mic \"" + wpath + L"\"";
      mciSendStringW(L"stop elur_mic", nullptr, 0, nullptr);
      mciSendStringW(saveCmd.c_str(), nullptr, 0, nullptr);
      mciSendStringW(L"close elur_mic", nullptr, 0, nullptr);

      int needed = WideCharToMultiByte(CP_UTF8, 0, wpath.c_str(), -1, nullptr, 0, nullptr, nullptr);
      std::string utf8(needed > 0 ? needed - 1 : 0, '\0');
      if (needed > 1) WideCharToMultiByte(CP_UTF8, 0, wpath.c_str(), -1, utf8.data(), needed, nullptr, nullptr);

      std::ifstream f(utf8, std::ios::binary | std::ios::ate);
      size_t size = f ? static_cast<size_t>(f.tellg()) : 0;
      reply(true, "{\"recording\":false,\"canceled\":false,\"mimeType\":\"audio/wav\""
                  ",\"durationMs\":" + std::to_string(elapsed) +
                  ",\"size\":" + std::to_string(size) +
                  ",\"uri\":" + jsonQuote("file:///" + utf8) + "}");
      return;
    }
    if (command == "record") {
      reply(false, "{\"code\":\"unavailable\",\"message\":\"usa start + stop en Windows WinMM\"}");
      return;
    }
    reply(false, "{\"code\":\"unsupported\",\"message\":\"comando microphone desconocido\"}");
  }

private:
  bool recording_ = false;
  DWORD startedTick_ = 0;
};

} // namespace

extern "C" void elurjs_microphone_register() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurMicrophoneWinModule>());
}
