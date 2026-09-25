package com.elur.universal

import java.security.MessageDigest
import org.json.JSONObject

/**
 * U13 — verificación del manifiesto de assets antes de `ready`.
 *
 * `elur build --target android` emite `elur-manifest.json` con las
 * versiones del contrato vigente (ir/dlAbi/nav/hbc), un `build`
 * fingerprint (sha256 del conjunto) y sha256+bytes de cada asset
 * `elur*.{js,hbc}`. En release el host no inicia sin manifiesto
 * verificado: un asset corrupto/stale no llega a evaluarse.
 *
 * Objeto puro — `readFile` abstrae el origen (assets en prod, mapa en
 * tests JVM).
 */
object ElurManifest {

    class ManifestException(msg: String) : Exception(msg)

    /** Devuelve el fingerprint `build` (8 chars) si todo verifica. */
    fun verify(
            manifestJson: String,
            expectedDlAbi: Int,
            assetNames: List<String>,
            readFile: (String) -> ByteArray?
    ): String {
        val m =
                try {
                    JSONObject(manifestJson)
                } catch (e: Exception) {
                    throw ManifestException("manifiesto ilegible: ${e.message}")
                }
        val dlAbi = m.optInt("dlAbi", -1)
        if (dlAbi != expectedDlAbi) {
            throw ManifestException(
                    "dlAbi del manifiesto ($dlAbi) != decoder del host ($expectedDlAbi)"
            )
        }
        val files = m.optJSONObject("files")
                ?: throw ManifestException("manifiesto sin 'files'")
        for (name in assetNames) {
            val entry = files.optJSONObject(name)
                    ?: throw ManifestException("asset '$name' no declarado en el manifiesto")
            val bytes = readFile(name)
                    ?: throw ManifestException("asset '$name' declarado pero no legible")
            val sha = sha256Hex(bytes)
            val declared = entry.optString("sha256")
            if (sha != declared) {
                throw ManifestException(
                        "sha256 de '$name' no coincide (declarado ${declared.take(12)}…, real ${sha.take(12)}…)"
                )
            }
            if (entry.optLong("bytes", -1) != bytes.size.toLong()) {
                throw ManifestException("bytes de '$name' no coinciden con el manifiesto")
            }
        }
        val build = m.optString("build")
        if (build.isEmpty()) throw ManifestException("manifiesto sin fingerprint 'build'")
        return build.take(8)
    }

    fun sha256Hex(bytes: ByteArray): String {
        val d = MessageDigest.getInstance("SHA-256").digest(bytes)
        return d.joinToString("") { "%02x".format(it) }
    }
}
