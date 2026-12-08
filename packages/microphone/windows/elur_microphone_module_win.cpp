// elur_microphone_module_win.cpp — binding Windows del módulo opcional "microphone"
// (@elurjs/microphone) usando WinMM (`waveInGetNumDevs` + `mciSendStringW`).

#include "elur_modules.h"
#include <windows.h>
#include <mmsystem.h>
#include <wincrypt.h>
#include <fstream>
#include <string>
#include <vector>

#pragma comment(lib, "Winmm.lib")
#pragma comment(lib, "Crypt32.lib")

namespace {

using namespace elur::modules;

std::string toBase64Win(const std::vector<unsigned char> &bytes) {
  if (bytes.empty()) return "";
  DWORD outLen = 0;
  if (!CryptBinaryToStringA(bytes.data(), static_cast<DWORD>(bytes.size()),
                            CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF, nullptr, &outLen)) {
    return "";
  }
  std::string out(outLen, '\0');
  if (!CryptBinaryToStringA(bytes.data(), static_cast<DWORD>(bytes.size()),
                            CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF, out.data(), &outLen)) {
    return "";
  }
  while (!out.empty() && out.back() == '\0') out.pop_back();
  return out;
}

class ElurMicrophoneWinModule : public ElurModule {
public:
  ~ElurMicrophoneWinModule() override {
    if (recording_) {
      mciSendStringW(L"stop elur_mic", nullptr, 0, nullptr);
      mciSendStringW(L"close elur_mic", nullptr, 0, nullptr);
      recording_ = false;
    }
  }
  std::string name() const override { return "microphone"; }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 Reply reply) override {
    Json args;
    jsonParse(argsJson.empty() ? "{}" : argsJson, args);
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

      const Json *inc = args.get("includeBase64");
      bool includeBase64 = !(inc && inc->kind == Json::Bool && !inc->b);
      const Json *mb = args.get("maxBytes");
      size_t maxBytes = (mb && mb->kind == Json::Num && mb->num > 0)
                            ? static_cast<size_t>(mb->num)
                            : (10 * 1024 * 1024);

      std::ifstream f(wpath, std::ios::binary | std::ios::ate);
      size_t size = 0;
      std::string b64;
      if (f) {
        auto end = f.tellg();
        if (end > 0) size = static_cast<size_t>(end);
        if (includeBase64 && size > 0 && size <= maxBytes) {
          std::vector<unsigned char> data(size);
          f.seekg(0, std::ios::beg);
          if (f.read(reinterpret_cast<char *>(data.data()), static_cast<std::streamsize>(size))) {
            b64 = toBase64Win(data);
          }
        }
      }
      std::string out = "{\"recording\":false,\"canceled\":false,\"mimeType\":\"audio/wav\""
                        ",\"durationMs\":" + std::to_string(elapsed) +
                        ",\"size\":" + std::to_string(size) +
                        ",\"uri\":" + jsonQuote("file:///" + utf8);
      if (!b64.empty()) out += ",\"base64\":" + jsonQuote(b64);
      out += "}";
      reply(true, out);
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

void elurjs_microphone_register() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurMicrophoneWinModule>());
}
