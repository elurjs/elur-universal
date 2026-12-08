// elur_secure_storage_module_win.cpp — binding Windows del módulo "secure_storage"
// (@elurjs/secure-storage, ADR-0242).
// Respaldado por Windows Credential Manager (`CredWriteW`, `CredReadW`,
// `CredDeleteW`, `CredEnumerateW` en Advapi32 / DPAPI por usuario).

#include "elur_modules.h"
#include <windows.h>
#include <wincred.h>
#include <string>

#pragma comment(lib, "Advapi32.lib")

namespace {

using namespace elur::modules;

std::wstring utf8ToWide(const std::string &s) {
  if (s.empty()) return L"";
  int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
  std::wstring out(n, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), out.data(), n);
  return out;
}

std::string hexEncode(const std::string &s) {
  static const char hex[] = "0123456789abcdef";
  std::string out;
  out.reserve(s.size() * 2);
  for (unsigned char c : s) {
    out.push_back(hex[c >> 4]);
    out.push_back(hex[c & 0x0f]);
  }
  return out;
}

std::wstring targetName(const std::string &app, const std::string &ns,
                        const std::string &key) {
  return utf8ToWide("elur:" + hexEncode(app) + ":" + hexEncode(ns) + ":" + hexEncode(key));
}

class ElurSecureStorageWinModule : public ElurModule {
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
    std::string key = strOf("key");

    if (command == "info") {
      reply(true, "{\"backend\":\"windows-credential-manager\",\"hardwareBacked\":true}");
      return;
    }
    if (command == "set") {
      std::string val = strOf("value");
      if (val.size() > CRED_MAX_CREDENTIAL_BLOB_SIZE) {
        reply(false, "{\"code\":\"value_too_large\",\"message\":\"valor supera límite DPAPI Credential Manager (2560 bytes)\"}");
        return;
      }
      std::wstring tgt = targetName(app, ns, key);
      CREDENTIALW cred = {};
      cred.Type = CRED_TYPE_GENERIC;
      cred.TargetName = const_cast<LPWSTR>(tgt.c_str());
      cred.CredentialBlobSize = static_cast<DWORD>(val.size());
      cred.CredentialBlob = val.empty() ? nullptr : reinterpret_cast<LPBYTE>(const_cast<char *>(val.data()));
      cred.Persist = CRED_PERSIST_LOCAL_MACHINE;
      if (!CredWriteW(&cred, 0)) {
        reply(false, "{\"code\":\"internal\",\"message\":\"CredWriteW falló\"}");
        return;
      }
      reply(true, "{\"ok\":true}");
      return;
    }
    if (command == "get") {
      std::wstring tgt = targetName(app, ns, key);
      PCREDENTIALW cred = nullptr;
      if (!CredReadW(tgt.c_str(), CRED_TYPE_GENERIC, 0, &cred) || !cred) {
        reply(true, "{\"value\":null}");
        return;
      }
      std::string val = (cred->CredentialBlob && cred->CredentialBlobSize > 0)
                            ? std::string(reinterpret_cast<const char *>(cred->CredentialBlob),
                                          cred->CredentialBlobSize)
                            : std::string();
      CredFree(cred);
      reply(true, "{\"value\":" + jsonQuote(val) + "}");
      return;
    }
    if (command == "has") {
      std::wstring tgt = targetName(app, ns, key);
      PCREDENTIALW cred = nullptr;
      bool exists = CredReadW(tgt.c_str(), CRED_TYPE_GENERIC, 0, &cred) && cred != nullptr;
      if (cred) CredFree(cred);
      reply(true, std::string("{\"exists\":") + (exists ? "true" : "false") + "}");
      return;
    }
    if (command == "del") {
      std::wstring tgt = targetName(app, ns, key);
      CredDeleteW(tgt.c_str(), CRED_TYPE_GENERIC, 0);
      reply(true, "{\"ok\":true}");
      return;
    }
    if (command == "clear") {
      std::wstring filter = utf8ToWide("elur:" + hexEncode(app) + ":" + hexEncode(ns) + ":*");
      DWORD count = 0;
      PCREDENTIALW *creds = nullptr;
      if (CredEnumerateW(filter.c_str(), 0, &count, &creds) && creds) {
        for (DWORD i = 0; i < count; ++i) {
          CredDeleteW(creds[i]->TargetName, CRED_TYPE_GENERIC, 0);
        }
        CredFree(creds);
      }
      reply(true, "{\"ok\":true}");
      return;
    }
    reply(false, "{\"code\":\"unsupported\",\"message\":\"comando secure_storage desconocido\"}");
  }
};

} // namespace

void elurjs_secure_storage_register() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurSecureStorageWinModule>());
}
