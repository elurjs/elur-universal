// elur_crypto_module_win.cpp — módulo builtin "crypto" del host
// Windows (paridad elur_crypto_module.cpp Linux / cryptoModuleDef
// src/sdui/cryptoModule.ts): verificación Ed25519 de envelopes SDUI.
// CNG/BCrypt no implementa Ed25519 (solo curvas NIST) — se usa
// TweetNaCl (native/ed25519, dominio público) con randombytes sobre
// BCryptGenRandom.
//
// Comando "verify": input { payload, sig(b64url), key(b64url) }
// → output { ok }.

#include "elur_modules.h"

#include <windows.h>
#include <bcrypt.h>
#include <string>
#include <vector>

#pragma comment(lib, "bcrypt.lib")

extern "C" {
#include "ed25519/tweetnacl.h"
}

// TweetNaCl exige randombytes externo (lo usa sign-keygen; verify no
// lo consume, pero el símbolo debe existir para enlazar).
extern "C" void randombytes(unsigned char *buf, unsigned long long len) {
  BCryptGenRandom(nullptr, buf, (ULONG)len,
                  BCRYPT_USE_SYSTEM_PREFERRED_RNG);
}

namespace {

constexpr size_t kEd25519KeyLen = 32;
constexpr size_t kEd25519SigLen = 64;

bool b64urlDecode(const std::string &in, std::vector<unsigned char> &out) {
  std::string s = in;
  for (auto &c : s) {
    if (c == '-')
      c = '+';
    else if (c == '_')
      c = '/';
  }
  while (s.size() % 4 != 0)
    s.push_back('=');
  DWORD len = 0;
  if (!CryptStringToBinaryA(s.c_str(), (DWORD)s.size(),
                            CRYPT_STRING_BASE64, nullptr, &len, nullptr,
                            nullptr))
    return false;
  out.resize(len);
  return CryptStringToBinaryA(s.c_str(), (DWORD)s.size(),
                              CRYPT_STRING_BASE64, out.data(), &len,
                              nullptr, nullptr) &&
         len > 0;
}

// Verificación detached: sm = sig(64) || payload → crypto_sign_open.
bool verifyEd25519(const std::string &payload,
                   const std::vector<unsigned char> &sig,
                   const std::vector<unsigned char> &pub) {
  if (pub.size() != kEd25519KeyLen || sig.size() != kEd25519SigLen)
    return false;
  std::vector<unsigned char> sm(sig.size() + payload.size());
  memcpy(sm.data(), sig.data(), sig.size());
  memcpy(sm.data() + sig.size(), payload.data(), payload.size());
  std::vector<unsigned char> m(sm.size());
  unsigned long long mlen = 0;
  return crypto_sign_open(m.data(), &mlen, sm.data(), sm.size(),
                          pub.data()) == 0;
}

class ElurCryptoModule : public elur::modules::ElurModule {
public:
  std::string name() const override { return "crypto"; }

  void onCommand(int, const std::string &command,
                 const std::string &argsJson,
                 elur::modules::Reply reply) override {
    if (command != "verify") {
      reply(false, "{\"code\":\"unknown_command\"}");
      return;
    }
    elur::modules::Json args;
    if (!elur::modules::jsonParse(argsJson, args)) {
      reply(false, "{\"code\":\"bad_args\"}");
      return;
    }
    std::string payload;
    if (auto *p = args.get("payload"))
      payload = p->asStr();
    // Contrato (src/sdui/cryptoModule.ts): { payload, sig, key };
    // `signature`/`pubkey` quedan como alias heredados.
    auto *sigArg = args.get("sig") ? args.get("sig") : args.get("signature");
    auto *keyArg = args.get("key") ? args.get("key") : args.get("pubkey");
    std::vector<unsigned char> sig, pub;
    bool ok = sigArg && keyArg &&
              b64urlDecode(sigArg->asStr(), sig) &&
              b64urlDecode(keyArg->asStr(), pub) &&
              verifyEd25519(payload, sig, pub);
    reply(true, std::string("{\"ok\":") + (ok ? "true" : "false") + "}");
  }
};

} // namespace

void elurRegisterCryptoModule() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurCryptoModule>());
}
