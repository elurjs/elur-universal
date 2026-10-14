// elur_crypto_module.cpp — módulo builtin "crypto" (ADR-0182 §firma):
// verificación ed25519 de envelopes SDUI sobre OpenSSL EVP (Ed25519
// PureEdDSA — EVP_DigestVerify de un paso, sin digest). Paridad con
// ElurCryptoModule.kt (API 33+ en Android; aquí la presencia la decide
// el build: ELUR_HAVE_CRYPTO define libcrypto localizado por pkg-config,
// sin él el módulo no se registra y el def negocia unavailable).
//
// Comando "verify" — cryptoModuleDef (src/sdui/cryptoModule.ts):
//   input  { payload, sig, key } — payload = canonicalJson del
//          envelope − sig (UTF-8); sig/key = base64url.
//   output { ok } — boolean; firma mala y backend fallido son el mismo
//          ok:false (contrato: el cliente no puede distinguirlos).

// Compilado solo si el build localizó libcrypto (ELUR_HAVE_CRYPTO) —
// sin ella el host no ofrece la primitiva y el def negocia
// unavailable, nunca un comando mudo.
#if defined(ELUR_HAVE_CRYPTO)

#include "elur_modules.h"

#include <glib.h>
#include <openssl/evp.h>

#include <string>
#include <vector>

namespace {

constexpr size_t kEd25519KeyLen = 32;
constexpr size_t kEd25519SigLen = 64;

// base64url → bytes: traduce -_ → +/, repone padding y delega en glib.
// Devuelve false si la entrada no decodifica.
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
  gsize len = 0;
  guchar *raw = g_base64_decode(s.c_str(), &len);
  if (raw == nullptr || len == 0) {
    g_free(raw);
    return false;
  }
  out.assign(raw, raw + len);
  g_free(raw);
  return true;
}

bool verifyEd25519(const std::string &payload,
                   const std::vector<unsigned char> &sig,
                   const std::vector<unsigned char> &pub) {
  if (pub.size() != kEd25519KeyLen || sig.size() != kEd25519SigLen) {
    return false;
  }
  EVP_PKEY *key = EVP_PKEY_new_raw_public_key(EVP_PKEY_ED25519, nullptr,
                                              pub.data(), pub.size());
  if (key == nullptr)
    return false;
  EVP_MD_CTX *ctx = EVP_MD_CTX_new();
  bool ok = false;
  if (ctx != nullptr &&
      EVP_DigestVerifyInit(ctx, nullptr, nullptr, nullptr, key) == 1 &&
      EVP_DigestVerify(ctx, sig.data(), sig.size(),
                       reinterpret_cast<const unsigned char *>(payload.data()),
                       payload.size()) == 1) {
    ok = true;
  }
  EVP_MD_CTX_free(ctx);
  EVP_PKEY_free(key);
  return ok;
}

class ElurCryptoModule : public elur::modules::ElurModule {
public:
  std::string name() const override { return "crypto"; }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 elur::modules::Reply reply) override {
    if (command != "verify") {
      reply(false,
            "{\"code\":\"unknown_command\",\"message\":" +
                elur::modules::jsonQuote("comando desconocido: " + command) +
                "}");
      return;
    }
    elur::modules::Json args;
    bool ok = false;
    if (elur::modules::jsonParse(argsJson, args)) {
      const elur::modules::Json *p = args.get("payload");
      const elur::modules::Json *s = args.get("sig");
      const elur::modules::Json *k = args.get("key");
      std::vector<unsigned char> sig, pub;
      if (p != nullptr && s != nullptr && k != nullptr &&
          b64urlDecode(s->asStr(), sig) && b64urlDecode(k->asStr(), pub)) {
        ok = verifyEd25519(p->asStr(), sig, pub);
      }
    }
    reply(true, std::string("{\"ok\":") + (ok ? "true" : "false") + "}");
  }
};

} // namespace

void elurRegisterCryptoModule() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurCryptoModule>());
}

#else

// Sin libcrypto: el símbolo existe pero registra nada — el hello del
// host no lista "crypto" y el def negocia unavailable (fail-loud).
void elurRegisterCryptoModule() {}

#endif
