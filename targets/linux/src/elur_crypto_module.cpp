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
#include <openssl/hmac.h>
#include <openssl/rand.h>
#include <openssl/sha.h>

#include <map>
#include <memory>
#include <string>
#include <vector>

namespace {

constexpr size_t kEd25519KeyLen = 32;
constexpr size_t kEd25519SigLen = 64;

std::string b64urlEncode(const unsigned char *data, size_t len) {
  gchar *b64 = g_base64_encode(data, len);
  if (b64 == nullptr)
    return {};
  std::string out(b64);
  g_free(b64);
  for (auto &c : out) {
    if (c == '+')
      c = '-';
    else if (c == '/')
      c = '_';
  }
  while (!out.empty() && out.back() == '=')
    out.pop_back();
  return out;
}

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

std::string bytesToHex(const unsigned char *data, size_t len) {
  static const char *kHex = "0123456789abcdef";
  std::string out;
  out.reserve(len * 2);
  for (size_t i = 0; i < len; ++i) {
    out.push_back(kHex[(data[i] >> 4) & 0xf]);
    out.push_back(kHex[data[i] & 0xf]);
  }
  return out;
}

// HKDF-SHA256 RFC 5869 (compatible byte a byte con createNodeHpkeProvider).
bool hkdfSha256(const unsigned char *ikm, size_t ikmLen,
                const unsigned char *salt, size_t saltLen,
                const char *info, unsigned char *okm, size_t okmLen) {
  unsigned char prk[SHA256_DIGEST_LENGTH];
  unsigned int prkLen = 0;
  if (!HMAC(EVP_sha256(), salt, static_cast<int>(saltLen), ikm, ikmLen, prk,
            &prkLen) ||
      prkLen != SHA256_DIGEST_LENGTH) {
    return false;
  }
  size_t infoLen = std::char_traits<char>::length(info);
  unsigned char prev[SHA256_DIGEST_LENGTH];
  size_t prevLen = 0;
  size_t produced = 0;
  unsigned char counter = 1;
  while (produced < okmLen) {
    std::vector<unsigned char> msg;
    msg.insert(msg.end(), prev, prev + prevLen);
    msg.insert(msg.end(), reinterpret_cast<const unsigned char *>(info),
               reinterpret_cast<const unsigned char *>(info) + infoLen);
    msg.push_back(counter++);
    unsigned int tLen = 0;
    if (!HMAC(EVP_sha256(), prk, SHA256_DIGEST_LENGTH, msg.data(), msg.size(),
              prev, &tLen) ||
        tLen != SHA256_DIGEST_LENGTH) {
      return false;
    }
    prevLen = tLen;
    size_t take = std::min(static_cast<size_t>(tLen), okmLen - produced);
    std::copy(prev, prev + take, okm + produced);
    produced += take;
  }
  return true;
}

bool x25519Derive(EVP_PKEY *priv, const std::vector<unsigned char> &peerRaw,
                  std::vector<unsigned char> &sharedOut) {
  if (peerRaw.size() != 32)
    return false;
  EVP_PKEY *peer = EVP_PKEY_new_raw_public_key(EVP_PKEY_X25519, nullptr,
                                               peerRaw.data(), peerRaw.size());
  if (!peer)
    return false;
  EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new(priv, nullptr);
  size_t slen = 0;
  bool ok = ctx != nullptr && EVP_PKEY_derive_init(ctx) == 1 &&
            EVP_PKEY_derive_set_peer(ctx, peer) == 1 &&
            EVP_PKEY_derive(ctx, nullptr, &slen) == 1 && slen == 32;
  if (ok) {
    sharedOut.resize(slen);
    ok = EVP_PKEY_derive(ctx, sharedOut.data(), &slen) == 1;
  }
  EVP_PKEY_CTX_free(ctx);
  EVP_PKEY_free(peer);
  return ok;
}

bool verifyMlDsa65(const std::string &payload,
                   const std::vector<unsigned char> &pqcSig,
                   const std::vector<unsigned char> &pqcPub) {
#if defined(OPENSSL_VERSION_NUMBER) && OPENSSL_VERSION_NUMBER >= 0x30500000L
  EVP_PKEY *key = EVP_PKEY_new_raw_public_key_ex(
      nullptr, "ML-DSA-65", nullptr, pqcPub.data(), pqcPub.size());
  if (!key)
    return false;
  EVP_MD_CTX *ctx = EVP_MD_CTX_new();
  bool ok = ctx != nullptr &&
            EVP_DigestVerifyInit_ex(ctx, nullptr, nullptr, nullptr, nullptr,
                                    key, nullptr) == 1 &&
            EVP_DigestVerify(
                ctx, pqcSig.data(), pqcSig.size(),
                reinterpret_cast<const unsigned char *>(payload.data()),
                payload.size()) == 1;
  EVP_MD_CTX_free(ctx);
  EVP_PKEY_free(key);
  return ok;
#else
  (void)payload;
  (void)pqcSig;
  (void)pqcPub;
  return false;
#endif
}

class ElurCryptoModule : public elur::modules::ElurModule {
public:
  ~ElurCryptoModule() override {
    for (auto &kv : keys_)
      EVP_PKEY_free(kv.second);
    for (auto &kv : x25519Keys_)
      EVP_PKEY_free(kv.second);
  }

  std::string name() const override { return "crypto"; }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 elur::modules::Reply reply) override {
    elur::modules::Json args;
    if (command == "verify") {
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
      return;
    }
    if (command == "generateKeyPair") {
      std::string alias = "device-session";
      if (elur::modules::jsonParse(argsJson, args)) {
        if (const auto *a = args.get("alias"); a && !a->asStr().empty())
          alias = a->asStr();
      }
      EVP_PKEY *pkey = nullptr;
      auto it = keys_.find(alias);
      if (it != keys_.end()) {
        pkey = it->second;
      } else {
        EVP_PKEY_CTX *kctx = EVP_PKEY_CTX_new_id(EVP_PKEY_ED25519, nullptr);
        if (kctx != nullptr && EVP_PKEY_keygen_init(kctx) == 1) {
          EVP_PKEY_keygen(kctx, &pkey);
        }
        EVP_PKEY_CTX_free(kctx);
        if (pkey != nullptr)
          keys_[alias] = pkey;
      }
      unsigned char rawPub[kEd25519KeyLen];
      size_t pubLen = sizeof(rawPub);
      if (pkey == nullptr ||
          EVP_PKEY_get_raw_public_key(pkey, rawPub, &pubLen) != 1 ||
          pubLen != kEd25519KeyLen) {
        reply(false, "{\"code\":\"keygen_failed\",\"message\":\"no se pudo generar Ed25519\"}");
        return;
      }
      reply(true, "{\"key\":" +
                      elur::modules::jsonQuote(b64urlEncode(rawPub, pubLen)) +
                      "}");
      return;
    }
    if (command == "sign") {
      if (!elur::modules::jsonParse(argsJson, args)) {
        reply(false, "{\"code\":\"bad_args\",\"message\":\"JSON inválido\"}");
        return;
      }
      const auto *a = args.get("alias");
      const auto *p = args.get("payload");
      std::string alias = (a && !a->asStr().empty()) ? a->asStr() : "device-session";
      auto it = keys_.find(alias);
      if (p == nullptr || it == keys_.end()) {
        reply(false, "{\"code\":\"unknown_key\",\"message\":\"alias no generado\"}");
        return;
      }
      const std::string &payload = p->asStr();
      unsigned char sigBuf[kEd25519SigLen];
      size_t sigLen = sizeof(sigBuf);
      EVP_MD_CTX *ctx = EVP_MD_CTX_new();
      bool ok = ctx != nullptr &&
                EVP_DigestSignInit(ctx, nullptr, nullptr, nullptr, it->second) == 1 &&
                EVP_DigestSign(ctx, sigBuf, &sigLen,
                               reinterpret_cast<const unsigned char *>(payload.data()),
                               payload.size()) == 1 &&
                sigLen == kEd25519SigLen;
      EVP_MD_CTX_free(ctx);
      unsigned char rawPub[kEd25519KeyLen];
      size_t pubLen = sizeof(rawPub);
      if (!ok ||
          EVP_PKEY_get_raw_public_key(it->second, rawPub, &pubLen) != 1) {
        reply(false, "{\"code\":\"sign_failed\",\"message\":\"fallo en Ed25519 sign\"}");
        return;
      }
      reply(true, "{\"sig\":" +
                      elur::modules::jsonQuote(b64urlEncode(sigBuf, sigLen)) +
                      ",\"key\":" +
                      elur::modules::jsonQuote(b64urlEncode(rawPub, pubLen)) +
                      "}");
      return;
    }
    if (command == "hash") {
      std::string data;
      if (elur::modules::jsonParse(argsJson, args)) {
        if (const auto *d = args.get("data"))
          data = d->asStr();
      }
      unsigned char digest[SHA256_DIGEST_LENGTH];
      SHA256(reinterpret_cast<const unsigned char *>(data.data()), data.size(),
             digest);
      reply(true, "{\"sha256\":" +
                      elur::modules::jsonQuote(
                          bytesToHex(digest, SHA256_DIGEST_LENGTH)) +
                      "}");
      return;
    }
    if (command == "verifyHybrid") {
      bool ok = false;
      if (elur::modules::jsonParse(argsJson, args)) {
        const auto *p = args.get("payload");
        const auto *s = args.get("sig");
        const auto *k = args.get("key");
        const auto *ps = args.get("pqcSig");
        const auto *pk = args.get("pqcKey");
        std::vector<unsigned char> sig, pub, pqcSig, pqcPub;
        if (p && s && k && ps && pk && b64urlDecode(s->asStr(), sig) &&
            b64urlDecode(k->asStr(), pub) &&
            b64urlDecode(ps->asStr(), pqcSig) &&
            b64urlDecode(pk->asStr(), pqcPub)) {
          ok = verifyEd25519(p->asStr(), sig, pub) &&
               verifyMlDsa65(p->asStr(), pqcSig, pqcPub);
        }
      }
      reply(true, std::string("{\"ok\":") + (ok ? "true" : "false") + "}");
      return;
    }
    if (command == "hpkeSeal") {
      if (!elur::modules::jsonParse(argsJson, args)) {
        reply(false, "{\"code\":\"bad_args\"}");
        return;
      }
      const auto *rk = args.get("recipientKey");
      const auto *pt = args.get("plaintext");
      const auto *aad = args.get("aad");
      std::vector<unsigned char> recRaw;
      if (!rk || !pt || !aad || !b64urlDecode(rk->asStr(), recRaw) ||
          recRaw.size() != 32) {
        reply(false, "{\"code\":\"bad_args\",\"message\":\"recipientKey X25519 inválida\"}");
        return;
      }
      EVP_PKEY *eph = nullptr;
      EVP_PKEY_CTX *kctx = EVP_PKEY_CTX_new_id(EVP_PKEY_X25519, nullptr);
      if (kctx && EVP_PKEY_keygen_init(kctx) == 1)
        EVP_PKEY_keygen(kctx, &eph);
      EVP_PKEY_CTX_free(kctx);
      unsigned char encRaw[32];
      size_t encLen = 32;
      std::vector<unsigned char> shared;
      if (!eph || EVP_PKEY_get_raw_public_key(eph, encRaw, &encLen) != 1 ||
          !x25519Derive(eph, recRaw, shared)) {
        if (eph)
          EVP_PKEY_free(eph);
        reply(false, "{\"code\":\"internal\",\"message\":\"fallo X25519\"}");
        return;
      }
      EVP_PKEY_free(eph);

      std::vector<unsigned char> salt(64);
      std::copy(encRaw, encRaw + 32, salt.begin());
      std::copy(recRaw.begin(), recRaw.end(), salt.begin() + 32);
      unsigned char okm[44];
      if (!hkdfSha256(shared.data(), shared.size(), salt.data(), salt.size(),
                      "elur-hpke-v1-aes256gcm", okm, sizeof(okm))) {
        reply(false, "{\"code\":\"internal\",\"message\":\"fallo HKDF\"}");
        return;
      }
      unsigned char extraSalt[4];
      if (RAND_bytes(extraSalt, 4) != 1) {
        reply(false, "{\"code\":\"internal\",\"message\":\"fallo CSPRNG RAND_bytes\"}");
        return;
      }
      unsigned char nonce[12];
      std::copy(okm + 32, okm + 44, nonce);
      for (int i = 0; i < 4; ++i)
        nonce[i] ^= extraSalt[i];

      const std::string &plain = pt->asStr();
      const std::string &aadStr = aad->asStr();
      std::vector<unsigned char> ct(plain.size() + 16);
      int out1 = 0, out2 = 0;
      unsigned char tag[16];
      EVP_CIPHER_CTX *cctx = EVP_CIPHER_CTX_new();
      bool encOk = cctx != nullptr &&
                   EVP_EncryptInit_ex(cctx, EVP_aes_256_gcm(), nullptr, okm,
                                      nonce) == 1 &&
                   EVP_EncryptUpdate(
                       cctx, nullptr, &out1,
                       reinterpret_cast<const unsigned char *>(aadStr.data()),
                       static_cast<int>(aadStr.size())) == 1 &&
                   EVP_EncryptUpdate(
                       cctx, ct.data(), &out1,
                       reinterpret_cast<const unsigned char *>(plain.data()),
                       static_cast<int>(plain.size())) == 1 &&
                   EVP_EncryptFinal_ex(cctx, ct.data() + out1, &out2) == 1 &&
                   EVP_CIPHER_CTX_ctrl(cctx, EVP_CTRL_GCM_GET_TAG, 16, tag) == 1;
      EVP_CIPHER_CTX_free(cctx);
      if (!encOk) {
        reply(false, "{\"code\":\"internal\",\"message\":\"fallo AES-GCM\"}");
        return;
      }
      std::vector<unsigned char> blob;
      blob.insert(blob.end(), extraSalt, extraSalt + 4);
      blob.insert(blob.end(), tag, tag + 16);
      blob.insert(blob.end(), ct.begin(), ct.begin() + out1 + out2);
      reply(true, "{\"enc\":" +
                      elur::modules::jsonQuote(b64urlEncode(encRaw, 32)) +
                      ",\"ct\":" +
                      elur::modules::jsonQuote(
                          b64urlEncode(blob.data(), blob.size())) +
                      "}");
      return;
    }
    if (command == "hpkeOpen") {
      if (!elur::modules::jsonParse(argsJson, args)) {
        reply(false, "{\"code\":\"bad_args\"}");
        return;
      }
      const auto *a = args.get("alias");
      const auto *enc = args.get("enc");
      const auto *ct = args.get("ct");
      const auto *aad = args.get("aad");
      std::string alias = (a && !a->asStr().empty()) ? a->asStr() : "hpke-session";
      auto it = x25519Keys_.find(alias);
      std::vector<unsigned char> encRaw, blob;
      if (it == x25519Keys_.end() || !enc || !ct || !aad ||
          !b64urlDecode(enc->asStr(), encRaw) || encRaw.size() != 32 ||
          !b64urlDecode(ct->asStr(), blob) || blob.size() < 20) {
        reply(false, "{\"code\":\"hpke_open_failed\"}");
        return;
      }
      unsigned char recRaw[32];
      size_t recLen = 32;
      std::vector<unsigned char> shared;
      if (EVP_PKEY_get_raw_public_key(it->second, recRaw, &recLen) != 1 ||
          !x25519Derive(it->second, encRaw, shared)) {
        reply(false, "{\"code\":\"hpke_open_failed\"}");
        return;
      }
      std::vector<unsigned char> salt(64);
      std::copy(encRaw.begin(), encRaw.end(), salt.begin());
      std::copy(recRaw, recRaw + 32, salt.begin() + 32);
      unsigned char okm[44];
      if (!hkdfSha256(shared.data(), shared.size(), salt.data(), salt.size(),
                      "elur-hpke-v1-aes256gcm", okm, sizeof(okm))) {
        reply(false, "{\"code\":\"hpke_open_failed\"}");
        return;
      }
      unsigned char nonce[12];
      std::copy(okm + 32, okm + 44, nonce);
      for (int i = 0; i < 4; ++i)
        nonce[i] ^= blob[i];
      const std::string &aadStr = aad->asStr();
      std::vector<unsigned char> pt(blob.size() - 20);
      int out1 = 0, out2 = 0;
      EVP_CIPHER_CTX *cctx = EVP_CIPHER_CTX_new();
      bool decOk =
          cctx != nullptr &&
          EVP_DecryptInit_ex(cctx, EVP_aes_256_gcm(), nullptr, okm, nonce) == 1 &&
          EVP_DecryptUpdate(
              cctx, nullptr, &out1,
              reinterpret_cast<const unsigned char *>(aadStr.data()),
              static_cast<int>(aadStr.size())) == 1 &&
          EVP_DecryptUpdate(cctx, pt.data(), &out1, blob.data() + 20,
                            static_cast<int>(blob.size() - 20)) == 1 &&
          EVP_CIPHER_CTX_ctrl(cctx, EVP_CTRL_GCM_SET_TAG, 16,
                              blob.data() + 4) == 1 &&
          EVP_DecryptFinal_ex(cctx, pt.data() + out1, &out2) == 1;
      EVP_CIPHER_CTX_free(cctx);
      if (!decOk) {
        reply(false, "{\"code\":\"hpke_open_failed\"}");
        return;
      }
      std::string plain(reinterpret_cast<const char *>(pt.data()), out1 + out2);
      reply(true, "{\"plaintext\":" + elur::modules::jsonQuote(plain) + "}");
      return;
    }
    reply(false,
          "{\"code\":\"unknown_command\",\"message\":" +
              elur::modules::jsonQuote("comando desconocido: " + command) +
              "}");
  }

private:
  std::map<std::string, EVP_PKEY *> keys_;
  std::map<std::string, EVP_PKEY *> x25519Keys_;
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
