package com.elur.universal

import android.util.Base64
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Security
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

// Módulo nativo "crypto" (ADR-0182 §firma): verificación ed25519 de
// envelopes SDUI — el motor JS (QuickJS/Hermes) no tiene WebCrypto, la
// primitiva vive en el host y se invoca por el contrato de módulos.
//
// Comando "verify" — cryptoModuleDef (src/sdui/cryptoModule.ts):
//   input  { payload, sig, key } — payload = canonicalJson del
//          envelope − sig (UTF-8); sig/key = base64url.
//   output { ok } — boolean; firma mala y backend fallido son el mismo
//          ok:false (el cliente no puede distinguirlos sin abrir un
//          canal de confianza extra — contrato, no pereza).
//
// Cobertura: Ed25519 raw exige API 33+ Y un Conscrypt con EdDSA — el
// módulo es Mainline/APEX (se actualiza vía Play), así que la
// capacidad depende del build del provider, no solo del SDK: medido
// emulador API 35 sin Ed25519 en ningún provider vs Xiaomi API 36
// funcionando. Para cubrir el hueco, `ensureProviders()` registra
// `net.i2p.crypto:eddsa` (EdDSA puro-Java, dep del APK) como provider
// de RESERVA — va último en la cadena: solo responde cuando el stack
// del SO no puede. El registro (MainActivity) sigue usando
// `isSupported()` — probe real de la ruta completa— para que el hello
// nunca liste un "crypto" que siempre responde ok:false; sin capacidad
// el def negocia unavailable (moduleVerifier → null, fail-closed).
class ElurCryptoModule : ElurModule {
    override val name = "crypto"

    private data class SigningSlot(
        val pair: KeyPair,
        val provider: String,
        val sigAlg: String,
        val rawPubB64Url: String,
    )

    private val sessionKeys = ConcurrentHashMap<String, SigningSlot>()
    private val x25519Keys = ConcurrentHashMap<String, KeyPair>()

    override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
        when (command) {
            "verify" -> {
                val a = JSONObject(argsJson)
                val ok =
                        verifyEd25519(
                                a.optString("payload").toByteArray(Charsets.UTF_8),
                                b64url(a.optString("sig")),
                                b64url(a.optString("key")),
                        )
                reply.ok(JSONObject().put("ok", ok).toString())
            }
            "generateKeyPair" -> {
                val a = JSONObject(argsJson)
                val alias = a.optString("alias", "device-session").ifEmpty { "device-session" }
                val slot = sessionKeys[alias] ?: generateEd25519Slot()?.also { sessionKeys[alias] = it }
                if (slot == null) {
                    reply.err("keygen_failed", "ningún provider Ed25519 generó par de claves")
                } else {
                    reply.ok(JSONObject().put("key", slot.rawPubB64Url).toString())
                }
            }
            "sign" -> {
                val a = JSONObject(argsJson)
                val alias = a.optString("alias", "device-session").ifEmpty { "device-session" }
                val payload = a.optString("payload").toByteArray(Charsets.UTF_8)
                val slot = sessionKeys[alias]
                if (slot == null) {
                    reply.err("unknown_key", "alias no generado: $alias")
                    return
                }
                try {
                    val signer = Signature.getInstance(slot.sigAlg, slot.provider)
                    signer.initSign(slot.pair.private)
                    signer.update(payload)
                    val sigB64 = b64urlEnc(signer.sign())
                    reply.ok(JSONObject().put("sig", sigB64).put("key", slot.rawPubB64Url).toString())
                } catch (e: Exception) {
                    reply.err("sign_failed", e.message ?: "fallo en Ed25519 sign")
                }
            }
            "hash" -> {
                val a = JSONObject(argsJson)
                val data = a.optString("data").toByteArray(Charsets.UTF_8)
                val digest = MessageDigest.getInstance("SHA-256").digest(data)
                val hex = digest.joinToString("") { "%02x".format(it) }
                reply.ok(JSONObject().put("sha256", hex).toString())
            }
            "verifyHybrid" -> {
                val a = JSONObject(argsJson)
                val msg = a.optString("payload").toByteArray(Charsets.UTF_8)
                val edOk = verifyEd25519(msg, b64url(a.optString("sig")), b64url(a.optString("key")))
                val pqcOk = if (edOk) verifyMlDsa65(msg, b64url(a.optString("pqcSig")), b64url(a.optString("pqcKey"))) else false
                reply.ok(JSONObject().put("ok", edOk && pqcOk).toString())
            }
            "hpkeSeal" -> {
                val a = JSONObject(argsJson)
                try {
                    val recRaw = b64url(a.optString("recipientKey"))
                    val plain = a.optString("plaintext").toByteArray(Charsets.UTF_8)
                    val aad = a.optString("aad").toByteArray(Charsets.UTF_8)
                    val (encB64, ctB64) = hpkeSealX25519(recRaw, plain, aad)
                    reply.ok(JSONObject().put("enc", encB64).put("ct", ctB64).toString())
                } catch (e: Exception) {
                    reply.err("unavailable", e.message ?: "HPKE X25519 no disponible")
                }
            }
            "hpkeOpen" -> {
                val a = JSONObject(argsJson)
                try {
                    val alias = a.optString("alias", "hpke-session").ifEmpty { "hpke-session" }
                    val pair = x25519Keys[alias] ?: throw IllegalStateException("alias X25519 ausente")
                    val plain = hpkeOpenX25519(
                        pair,
                        b64url(a.optString("enc")),
                        b64url(a.optString("ct")),
                        a.optString("aad").toByteArray(Charsets.UTF_8),
                    )
                    reply.ok(JSONObject().put("plaintext", String(plain, Charsets.UTF_8)).toString())
                } catch (e: Exception) {
                    reply.err("hpke_open_failed", e.message ?: "fallo descifrando HPKE")
                }
            }
            else -> reply.err("unknown_command", "comando desconocido: $command")
        }
    }

    private fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(salt, "HmacSHA256"))
        val prk = mac.doFinal(ikm)
        val out = ByteArray(length)
        var prev = ByteArray(0)
        var offset = 0
        var counter = 1
        while (offset < length) {
            mac.init(SecretKeySpec(prk, "HmacSHA256"))
            mac.update(prev)
            mac.update(info)
            mac.update(counter.toByte())
            prev = mac.doFinal()
            val take = minOf(prev.size, length - offset)
            System.arraycopy(prev, 0, out, offset, take)
            offset += take
            counter++
        }
        return out
    }

    private fun hpkeSealX25519(recRaw: ByteArray, plain: ByteArray, aad: ByteArray): Pair<String, String> {
        require(recRaw.size == 32) { "clave X25519 inválida" }
        val x25519Prefix = byteArrayOf(
            0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00,
        )
        val kpg = KeyPairGenerator.getInstance("X25519")
        val eph = kpg.generateKeyPair()
        val ephEnc = eph.public.encoded
        val encRaw = ephEnc.copyOfRange(ephEnc.size - 32, ephEnc.size)
        val kf = KeyFactory.getInstance("X25519")
        val peerPub = kf.generatePublic(X509EncodedKeySpec(x25519Prefix + recRaw))
        val ka = KeyAgreement.getInstance("X25519")
        ka.init(eph.private)
        ka.doPhase(peerPub, true)
        val shared = ka.generateSecret()
        val okm = hkdfSha256(shared, encRaw + recRaw, "elur-hpke-v1-aes256gcm".toByteArray(Charsets.UTF_8), 44)
        val extraSalt = ByteArray(4).also { SecureRandom().nextBytes(it) }
        val nonce = okm.copyOfRange(32, 44)
        for (i in 0 until 4) nonce[i] = (nonce[i].toInt() xor extraSalt[i].toInt()).toByte()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(okm.copyOfRange(0, 32), "AES"), GCMParameterSpec(128, nonce))
        cipher.updateAAD(aad)
        val encOut = cipher.doFinal(plain)
        val ctBody = encOut.copyOfRange(0, encOut.size - 16)
        val tag = encOut.copyOfRange(encOut.size - 16, encOut.size)
        return b64urlEnc(encRaw) to b64urlEnc(extraSalt + tag + ctBody)
    }

    private fun hpkeOpenX25519(pair: KeyPair, encRaw: ByteArray, blob: ByteArray, aad: ByteArray): ByteArray {
        require(encRaw.size == 32 && blob.size >= 20) { "ciphertext HPKE inválido" }
        val x25519Prefix = byteArrayOf(
            0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00,
        )
        val recEnc = pair.public.encoded
        val recRaw = recEnc.copyOfRange(recEnc.size - 32, recEnc.size)
        val kf = KeyFactory.getInstance("X25519")
        val ephPub = kf.generatePublic(X509EncodedKeySpec(x25519Prefix + encRaw))
        val ka = KeyAgreement.getInstance("X25519")
        ka.init(pair.private)
        ka.doPhase(ephPub, true)
        val shared = ka.generateSecret()
        val okm = hkdfSha256(shared, encRaw + recRaw, "elur-hpke-v1-aes256gcm".toByteArray(Charsets.UTF_8), 44)
        val nonce = okm.copyOfRange(32, 44)
        for (i in 0 until 4) nonce[i] = (nonce[i].toInt() xor blob[i].toInt()).toByte()
        val tag = blob.copyOfRange(4, 20)
        val ctBody = blob.copyOfRange(20, blob.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(okm.copyOfRange(0, 32), "AES"), GCMParameterSpec(128, nonce))
        cipher.updateAAD(aad)
        return cipher.doFinal(ctBody + tag)
    }

    private fun verifyMlDsa65(msg: ByteArray, pqcSig: ByteArray, pqcPub: ByteArray): Boolean {
        if (pqcSig.isEmpty() || pqcPub.isEmpty()) return false
        for (p in Security.getProviders()) {
            try {
                val kf = KeyFactory.getInstance("ML-DSA-65", p.name)
                val key = kf.generatePublic(X509EncodedKeySpec(pqcPub))
                val v = Signature.getInstance("ML-DSA-65", p.name)
                v.initVerify(key)
                v.update(msg)
                if (v.verify(pqcSig)) return true
            } catch (_: Exception) {
                // Provider sin ML-DSA-65 → fail-closed.
            }
        }
        return false
    }

    private fun b64url(s: String): ByteArray =
            Base64.decode(s, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

    private fun b64urlEnc(b: ByteArray): String =
            Base64.encodeToString(b, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

    private fun generateEd25519Slot(): SigningSlot? {
        ensureEdDsaProvider()
        for (p in Security.getProviders()) {
            for (alg in ALG_PAIRS) {
                try {
                    val kpg = KeyPairGenerator.getInstance(alg[0], p.name)
                    val pair = kpg.generateKeyPair()
                    val enc = pair.public.encoded
                    if (enc.size >= ED25519_KEY_LEN) {
                        val rawPub = enc.copyOfRange(enc.size - ED25519_KEY_LEN, enc.size)
                        return SigningSlot(pair, p.name, alg[1], b64urlEnc(rawPub))
                    }
                } catch (_: Exception) {
                    // Siguiente provider.
                }
            }
        }
        return null
    }

    private fun verifyEd25519(msg: ByteArray, sig: ByteArray, pub: ByteArray): Boolean {
        if (pub.size != ED25519_KEY_LEN || sig.size != ED25519_SIG_LEN) return false
        return runEd25519(msg, sig, pub) == true
    }

    /**
     * Corre la ruta Ed25519 en cada provider hasta que uno diga true. Divergencia medida on-device
     * (emulador API 35 vs Xiaomi API 36): getInstance sin provider puede resolver a
     * AndroidKeyStore, cuya factory solo acepta claves keystore y rechaza X509EncodedKeySpec con
     * InvalidKeySpecException. Mismo provider para KeyFactory y Signature (una PublicKey de un
     * provider puede no ser aceptada por el Signature de otro). Retorna null si NINGÚN provider
     * completó la ruta (capacidad ausente — lo usa isSupported); false si alguno corrió y dijo
     * false.
     */
    private fun runEd25519(msg: ByteArray, sig: ByteArray, pub: ByteArray): Boolean? {
        ensureEdDsaProvider()
        var ran = false
        for (p in Security.getProviders()) {
            // Pares (KeyFactory, Signature): JCA de plataforma los nombra
            // "Ed25519"; net.i2p.crypto:eddsa los registra como
            // "EdDSA"/"NONEwithEdDSA" (EdDSASecurityProvider no declara
            // alias Ed25519 — medido inspeccionando el jar).
            for (alg in ALG_PAIRS) {
                try {
                    val kf = KeyFactory.getInstance(alg[0], p.name)
                    val key = kf.generatePublic(X509EncodedKeySpec(ED25519_SPKI_PREFIX + pub))
                    val verifier = Signature.getInstance(alg[1], p.name)
                    verifier.initVerify(key)
                    verifier.update(msg)
                    ran = true
                    // true cierra; false continúa — un provider que declara
                    // Ed25519 pero verifica mal no puede vetar al resto.
                    if (verifier.verify(sig)) return true
                } catch (e: Exception) {
                    // Provider sin el algoritmo (NoSuchAlgorithmException) o
                    // sin soporte X509 (InvalidKeySpecException) → siguiente.
                    // El log distingue "firma mala" de "backend ausente"
                    // solo para depuración — al llamador sigue siendo
                    // el mismo ok:false (contrato).
                    android.util.Log.d(
                            "ElurCrypto",
                            "provider ${p.name} (${alg[0]}): ${e.javaClass.name}: ${e.message}"
                    )
                }
            }
        }
        if (!ran) android.util.Log.e("ElurCrypto", "ningún provider completó Ed25519")
        return if (ran) false else null
    }

    companion object {
        /**
         * EdDSA de reserva — `Security.addProvider` lo pone ÚLTIMO: solo responde cuando ningún
         * provider del SO completa la ruta (API<33, Conscrypt sin EdDSA — medido emulador API 35).
         */
        @Volatile private var eddsaArmed = false
        @JvmStatic
        private fun ensureEdDsaProvider() {
            if (eddsaArmed) return
            synchronized(ElurCryptoModule::class.java) {
                if (eddsaArmed) return
                try {
                    if (Security.getProvider("EdDSA") == null) {
                        Security.addProvider(net.i2p.crypto.eddsa.EdDSASecurityProvider())
                    }
                } catch (e: Throwable) {
                    // Dep ausente/proguardada — la cadena del SO decide
                    // sola; el probe isSupported() seguirá diciendo la
                    // verdad (sin provider que complete → no se registra).
                    android.util.Log.w("ElurCrypto", "EdDSA provider no registrado", e)
                }
                eddsaArmed = true
            }
        }

        // (KeyFactory, Signature) por provider: plataforma nombra
        // "Ed25519"; eddsa registra "EdDSA"/"NONEwithEdDSA".
        private val ALG_PAIRS =
                arrayOf(
                        arrayOf("Ed25519", "Ed25519"),
                        arrayOf("EdDSA", "NONEwithEdDSA"),
                )

        private const val ED25519_KEY_LEN = 32
        private const val ED25519_SIG_LEN = 64
        // X.509 SubjectPublicKeyInfo Ed25519 — 302a300506032b6570032100.
        private val ED25519_SPKI_PREFIX =
                byteArrayOf(
                        0x30,
                        0x2a,
                        0x30,
                        0x05,
                        0x06,
                        0x03,
                        0x2b,
                        0x65,
                        0x70,
                        0x03,
                        0x21,
                        0x00,
                )

        /**
         * ¿El stack JCA del dispositivo verifica Ed25519 raw? El probe corre la ruta completa
         * —clave X509 + initVerify + verify— con la clave pública del TEST 1 de RFC 8032 y firma
         * cero (false esperado; lo que importa es que algún provider complete sin lanzar). Registro
         * condicionado a esto: si ningún provider recorre la ruta, el hello no lista "crypto" y el
         * def negocia unavailable — nunca un módulo anunciado que siempre responde ok:false.
         */
        fun isSupported(): Boolean {
            // Clave pública Ed25519 del RFC 8032 TEST 1 — punto válido
            // (una clave degenerada podría ser rechazada por parsers
            // estrictos antes de medir la ruta).
            val pub =
                    byteArrayOf(
                            0xd7.toByte(),
                            0x5a,
                            0x98.toByte(),
                            0x01,
                            0x82.toByte(),
                            0xb1.toByte(),
                            0x0a,
                            0xb7.toByte(),
                            0xd5.toByte(),
                            0x4b,
                            0xfe.toByte(),
                            0xd3.toByte(),
                            0xc9.toByte(),
                            0x64,
                            0x07,
                            0x3a,
                            0x0e,
                            0xe1.toByte(),
                            0x72,
                            0xf3.toByte(),
                            0xda.toByte(),
                            0xa6.toByte(),
                            0x23,
                            0x25,
                            0xaf.toByte(),
                            0x02,
                            0x1a,
                            0x68,
                            0xf7.toByte(),
                            0x07,
                            0x51,
                            0x1a,
                    )
            return ElurCryptoModule()
                    .runEd25519(byteArrayOf(0x00), ByteArray(ED25519_SIG_LEN), pub) != null
        }
    }
}
