package com.elur.universal

import android.os.Build
import android.util.Base64
import java.security.KeyFactory
import java.security.Security
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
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
// funcionando. El registro (MainActivity) usa `isSupported()` — probe
// real de la ruta completa— para que el hello nunca liste un "crypto"
// que siempre responde ok:false; sin capacidad el def negocia
// unavailable (moduleVerifier → null, fail-closed). Cuando un
// consumidor exija <33, la vía es net.i2p.crypto:eddsa (dep
// documentada, no vendoreada).
class ElurCryptoModule : ElurModule {
    override val name = "crypto"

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
            else -> reply.err("unknown_command", "comando desconocido: $command")
        }
    }

    private fun b64url(s: String): ByteArray =
            Base64.decode(s, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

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
        var ran = false
        for (p in Security.getProviders()) {
            try {
                val kf = KeyFactory.getInstance("Ed25519", p.name)
                val key = kf.generatePublic(X509EncodedKeySpec(ED25519_SPKI_PREFIX + pub))
                val verifier = Signature.getInstance("Ed25519", p.name)
                verifier.initVerify(key)
                verifier.update(msg)
                ran = true
                // true cierra; false continúa — un provider que declara
                // Ed25519 pero verifica mal no puede vetar al resto.
                if (verifier.verify(sig)) return true
            } catch (e: Exception) {
                // Provider sin Ed25519 (NoSuchAlgorithmException) o sin
                // soporte X509 (InvalidKeySpecException) → siguiente.
                // El log distingue "firma mala" de "backend ausente"
                // solo para depuración — al llamador sigue siendo
                // el mismo ok:false (contrato).
                android.util.Log.e(
                        "ElurCrypto",
                        "provider ${p.name}: ${e.javaClass.name}: ${e.message}"
                )
            }
        }
        if (!ran) android.util.Log.e("ElurCrypto", "ningún provider completó Ed25519")
        return if (ran) false else null
    }

    companion object {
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
            if (Build.VERSION.SDK_INT < 33) return false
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
