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
#include <wincrypt.h>
#include <map>
#include <string>
#include <vector>

#pragma comment(lib, "bcrypt.lib")
#pragma comment(lib, "crypt32.lib")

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
constexpr size_t kEd25519SecLen = 64;

std::string b64urlEncode(const unsigned char *data, size_t len) {
  DWORD outLen = 0;
  if (!CryptBinaryToStringA(data, (DWORD)len,
                            CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF,
                            nullptr, &outLen))
    return {};
  std::string s(outLen, '\0');
  if (!CryptBinaryToStringA(data, (DWORD)len,
                            CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF,
                            s.data(), &outLen))
    return {};
  s.resize(outLen);
  for (auto &c : s) {
    if (c == '+')
      c = '-';
    else if (c == '/')
      c = '_';
  }
  while (!s.empty() && s.back() == '=')
    s.pop_back();
  return s;
}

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
    elur::modules::Json args;
    if (command == "verify") {
      if (!elur::modules::jsonParse(argsJson, args)) {
        reply(false, "{\"code\":\"bad_args\"}");
        return;
      }
      std::string payload;
      if (auto *p = args.get("payload"))
        payload = p->asStr();
      auto *sigArg = args.get("sig") ? args.get("sig") : args.get("signature");
      auto *keyArg = args.get("key") ? args.get("key") : args.get("pubkey");
      std::vector<unsigned char> sig, pub;
      bool ok = sigArg && keyArg &&
                b64urlDecode(sigArg->asStr(), sig) &&
                b64urlDecode(keyArg->asStr(), pub) &&
                verifyEd25519(payload, sig, pub);
      reply(true, std::string("{\"ok\":") + (ok ? "true" : "false") + "}");
      return;
    }
    if (command == "generateKeyPair") {
      std::string alias = "device-session";
      if (elur::modules::jsonParse(argsJson, args)) {
        if (auto *a = args.get("alias"); a && !a->asStr().empty())
          alias = a->asStr();
      }
      auto it = keys_.find(alias);
      if (it == keys_.end()) {
        KeySlot slot;
        slot.pub.resize(kEd25519KeyLen);
        slot.sec.resize(kEd25519SecLen);
        crypto_sign_keypair(slot.pub.data(), slot.sec.data());
        it = keys_.emplace(alias, std::move(slot)).first;
      }
      reply(true, "{\"key\":" +
                      elur::modules::jsonQuote(
                          b64urlEncode(it->second.pub.data(), kEd25519KeyLen)) +
                      "}");
      return;
    }
    if (command == "sign") {
      if (!elur::modules::jsonParse(argsJson, args)) {
        reply(false, "{\"code\":\"bad_args\"}");
        return;
      }
      auto *a = args.get("alias");
      auto *p = args.get("payload");
      std::string alias = (a && !a->asStr().empty()) ? a->asStr() : "device-session";
      auto it = keys_.find(alias);
      if (!p || it == keys_.end()) {
        reply(false, "{\"code\":\"unknown_key\"}");
        return;
      }
      const std::string &payload = p->asStr();
      std::vector<unsigned char> sm(kEd25519SigLen + payload.size());
      unsigned long long smlen = 0;
      crypto_sign(sm.data(), &smlen,
                  reinterpret_cast<const unsigned char *>(payload.data()),
                  payload.size(), it->second.sec.data());
      reply(true, "{\"sig\":" +
                      elur::modules::jsonQuote(
                          b64urlEncode(sm.data(), kEd25519SigLen)) +
                      ",\"key\":" +
                      elur::modules::jsonQuote(
                          b64urlEncode(it->second.pub.data(), kEd25519KeyLen)) +
                      "}");
      return;
    }
    if (command == "hash") {
      std::string data;
      if (elur::modules::jsonParse(argsJson, args)) {
        if (auto *d = args.get("data"))
          data = d->asStr();
      }
      unsigned char digest[32] = {};
      BCRYPT_ALG_HANDLE hAlg = nullptr;
      bool ok = false;
      if (BCRYPT_SUCCESS(BCryptOpenAlgorithmProvider(&hAlg, BCRYPT_SHA256_ALGORITHM, nullptr, 0))) {
        if (BCRYPT_SUCCESS(BCryptHash(hAlg, nullptr, 0,
                                      reinterpret_cast<PUCHAR>(const_cast<char *>(data.data())),
                                      (ULONG)data.size(), digest, sizeof(digest)))) {
          ok = true;
        }
        BCryptCloseAlgorithmProvider(hAlg, 0);
      }
      if (!ok) {
        reply(false, "{\"code\":\"internal\"}");
        return;
      }
      static const char *kHex = "0123456789abcdef";
      std::string hex;
      hex.reserve(64);
      for (int i = 0; i < 32; ++i) {
        hex.push_back(kHex[(digest[i] >> 4) & 0xf]);
        hex.push_back(kHex[digest[i] & 0xf]);
      }
      reply(true, "{\"sha256\":" + elur::modules::jsonQuote(hex) + "}");
      return;
    }
    if (command == "verifyHybrid") {
      // CNG/Windows sin ML-DSA-65 nativo → fail-closed explícito (ADR-0236).
      reply(true, "{\"ok\":false}");
      return;
    }
    if (command == "hpkeSeal" || command == "hpkeOpen") {
      reply(false, "{\"code\":\"unavailable\",\"message\":\"HPKE pendiente de binding CNG X25519\"}");
      return;
    }
    reply(false, "{\"code\":\"unknown_command\"}");
  }

private:
  struct KeySlot {
    std::vector<unsigned char> pub;
    std::vector<unsigned char> sec;
  };
  std::map<std::string, KeySlot> keys_;
};

} // namespace

void elurRegisterCryptoModule() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurCryptoModule>());
}
