// elur_files_module_win.cpp — binding Windows del módulo opcional "files"
// (@elurjs/files, ADR-0242). Abre el diálogo nativo Win32 `GetOpenFileNameW`
// y devuelve metadata + Base64 (vía CryptBinaryToStringA) hasta `maxBytes`.

#include "elur_modules.h"
#include <windows.h>
#include <commdlg.h>
#include <wincrypt.h>
#include <fstream>
#include <string>
#include <vector>

#pragma comment(lib, "Comdlg32.lib")
#pragma comment(lib, "Crypt32.lib")

namespace {

using namespace elur::modules;

std::string wideToUtf8(const std::wstring &w) {
  if (w.empty()) return "";
  int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
  std::string out(n, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), out.data(), n, nullptr, nullptr);
  return out;
}

std::string toBase64(const std::vector<unsigned char> &bytes) {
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

std::string basenameOf(const std::string &path) {
  auto pos = path.find_last_of("\\/");
  return pos == std::string::npos ? path : path.substr(pos + 1);
}

class ElurFilesWinModule : public ElurModule {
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

    std::vector<wchar_t> buf(32768, L'\0');
    OPENFILENAMEW ofn = {};
    ofn.lStructSize = sizeof(ofn);
    ofn.lpstrFilter = L"All Files\0*.*\0";
    ofn.lpstrFile = buf.data();
    ofn.nMaxFile = static_cast<DWORD>(buf.size());
    ofn.Flags = OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR |
                (multiple ? OFN_ALLOWMULTISELECT : 0);

    if (!GetOpenFileNameW(&ofn)) {
      reply(true, "{\"canceled\":true,\"files\":[]}");
      return;
    }

    std::vector<std::wstring> paths;
    std::wstring first(buf.data());
    const wchar_t *p = buf.data() + first.size() + 1;
    if (*p == L'\0') {
      paths.push_back(first);
    } else {
      std::wstring sep = (!first.empty() && (first.back() == L'\\' || first.back() == L'/')) ? L"" : L"\\";
      while (*p != L'\0') {
        std::wstring fname(p);
        paths.push_back(first + sep + fname);
        p += fname.size() + 1;
      }
    }

    std::string json = "{\"canceled\":false,\"files\":[";
    size_t count = 0;
    for (const auto &wp : paths) {
      std::string utf8Path = wideToUtf8(wp);
      std::ifstream f(wp, std::ios::binary | std::ios::ate);
      size_t size = 0;
      std::string b64;
      if (f) {
        auto end = f.tellg();
        if (end > 0) size = static_cast<size_t>(end);
        if (includeBase64 && size <= maxBytes && size > 0) {
          std::vector<unsigned char> data(size);
          f.seekg(0, std::ios::beg);
          if (f.read(reinterpret_cast<char *>(data.data()), static_cast<std::streamsize>(size))) {
            b64 = toBase64(data);
          }
        }
      }
      if (count++ > 0) json += ",";
      json += "{\"name\":" + jsonQuote(basenameOf(utf8Path)) +
              ",\"mimeType\":\"application/octet-stream\"" +
              ",\"size\":" + std::to_string(size) +
              ",\"uri\":" + jsonQuote("file:///" + utf8Path);
      if (!b64.empty()) json += ",\"base64\":" + jsonQuote(b64);
      json += "}";
    }
    json += "]}";
    reply(true, json);
  }
};

} // namespace

void elurjs_files_register() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurFilesWinModule>());
}
