// elur_permissions_module_win.cpp — binding Windows del módulo "permissions"
// (@elurjs/permissions, ADR-0242).
// Consulta Windows CapabilityAccessManager ConsentStore en HKCU y abre
// `ms-settings:privacy` vía ShellExecuteW cuando la app solicita openSettings.

#include "elur_modules.h"
#include <windows.h>
#include <shellapi.h>
#include <string>

#pragma comment(lib, "Advapi32.lib")
#pragma comment(lib, "Shell32.lib")

namespace {

using namespace elur::modules;

const wchar_t *consentKeyFor(const std::string &perm) {
  if (perm == "location" || perm == "location_precise") return L"location";
  if (perm == "camera") return L"webcam";
  if (perm == "microphone") return L"microphone";
  if (perm == "contacts") return L"contacts";
  if (perm == "calendar") return L"appointments";
  if (perm == "photos") return L"picturesLibrary";
  if (perm == "bluetooth") return L"bluetoothSync";
  return nullptr;
}

std::string readConsentValue(const std::wstring &subkey) {
  HKEY hKey = nullptr;
  if (RegOpenKeyExW(HKEY_CURRENT_USER, subkey.c_str(), 0, KEY_READ, &hKey) != ERROR_SUCCESS) {
    return "";
  }
  wchar_t buf[64] = {};
  DWORD bufSize = sizeof(buf);
  DWORD type = 0;
  LONG rc = RegQueryValueExW(hKey, L"Value", nullptr, &type,
                             reinterpret_cast<LPBYTE>(buf), &bufSize);
  RegCloseKey(hKey);
  if (rc != ERROR_SUCCESS || type != REG_SZ) return "";
  std::wstring val(buf);
  if (val == L"Allow") return "granted";
  if (val == L"Deny") return "denied";
  return "prompt";
}

std::string queryWindowsConsent(const std::string &perm) {
  if (perm == "notifications") return "granted";
  const wchar_t *cap = consentKeyFor(perm);
  if (!cap) return "unavailable";
  std::wstring base =
      L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\";
  base += cap;
  std::string top = readConsentValue(base);
  if (top == "denied") return "denied";
  std::string nonPkg = readConsentValue(base + L"\\NonPackaged");
  if (nonPkg == "denied") return "denied";
  if (top == "granted" && (nonPkg.empty() || nonPkg == "granted")) return "granted";
  return "prompt";
}

class ElurPermissionsWinModule : public ElurModule {
public:
  std::string name() const override { return "permissions"; }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 Reply reply) override {
    Json args;
    if (!jsonParse(argsJson.empty() ? "{}" : argsJson, args)) {
      reply(false, "{\"code\":\"internal\",\"message\":\"args JSON inválidos\"}");
      return;
    }
    const Json *p = args.get("permission");
    std::string perm = (p && p->kind == Json::Str) ? p->str : "";

    if (command == "check" || command == "request") {
      reply(true, "{\"status\":" + jsonQuote(queryWindowsConsent(perm)) + "}");
      return;
    }
    if (command == "openSettings") {
      HINSTANCE res = ShellExecuteW(nullptr, L"open", L"ms-settings:privacy",
                                    nullptr, nullptr, SW_SHOWNORMAL);
      bool opened = reinterpret_cast<INT_PTR>(res) > 32;
      reply(true, std::string("{\"opened\":") + (opened ? "true" : "false") + "}");
      return;
    }
    reply(false, "{\"code\":\"unsupported\",\"message\":\"comando permissions desconocido\"}");
  }
};

} // namespace

void elurjs_permissions_register() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurPermissionsWinModule>());
}
