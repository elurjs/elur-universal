package com.elur.universal

import android.util.Base64
import org.json.JSONObject
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec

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
// Cobertura: Signature.getInstance("Ed25519") exige API 33+ — el
// módulo solo se registra ahí (MainActivity); en 24–32 el hello no lo
// lista y el def negocia unavailable (moduleVerifier → null). Cuando
// un consumidor exija <33, la vía es net.i2p.crypto:eddsa (dep
// documentada, no vendoreada) — registración condicional ya escrita.
class ElurCryptoModule : ElurModule {
    override val name = "crypto"

    override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
        when (command) {
            "verify" -> {
                val a = JSONObject(argsJson)
                val ok = verifyEd25519(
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
        return try {
            // SPKI DER: prefijo estándar Ed25519 (OID 1.3.101.112) +
            // la clave raw de 32 bytes — evita depender de KeySpec.raw
            // del proveedor, que varía entre versiones.
            val kf = KeyFactory.getInstance("Ed25519")
            val verifier = Signature.getInstance("Ed25519")
            verifier.initVerify(kf.generatePublic(X509EncodedKeySpec(ED25519_SPKI_PREFIX + pub)))
            verifier.update(msg)
            verifier.verify(sig)
        } catch (e: Exception) {
            false
        }
    }

    private companion object {
        const val ED25519_KEY_LEN = 32
        const val ED25519_SIG_LEN = 64
        // X.509 SubjectPublicKeyInfo Ed25519 — 302a300506032b6570032100.
        val ED25519_SPKI_PREFIX = byteArrayOf(
            0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
        )
    }
}
