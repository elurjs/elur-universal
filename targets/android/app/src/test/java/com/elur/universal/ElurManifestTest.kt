package com.elur.universal

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** U13 — el manifiesto se verifica antes de ready: hash por asset,
 *  dlAbi del decoder y fingerprint de build. */
class ElurManifestTest {

    private fun manifest(files: Map<String, ByteArray>, dlAbi: Int = 8): String {
        val f = JSONObject()
        for ((name, bytes) in files) {
            f.put(
                    name,
                    JSONObject()
                            .put("sha256", ElurManifest.sha256Hex(bytes))
                            .put("bytes", bytes.size)
            )
        }
        return JSONObject()
                .put("ir", 9)
                .put("dlAbi", dlAbi)
                .put("nav", 1)
                .put("hbc", 99)
                .put("build", "ab".repeat(32))
                .put("files", f)
                .toString()
    }

    private val sig = "signals-source".toByteArray()
    private val app = "app-source".toByteArray()

    @Test
    fun `assets que coinciden → fingerprint de build`() {
        val fs = mapOf("elurSignals.js" to sig, "elurApp.js" to app)
        val fp =
                ElurManifest.verify(
                        manifest(fs),
                        expectedDlAbi = 8,
                        assetNames = listOf("elurSignals.js", "elurApp.js")
                ) { fs[it] }
        assertEquals("abababab", fp)
    }

    @Test
    fun `asset corrupto → no inicia`() {
        val fs = mapOf("elurSignals.js" to sig, "elurApp.js" to app)
        val e =
                try {
                    ElurManifest.verify(
                            manifest(fs),
                            expectedDlAbi = 8,
                            assetNames = listOf("elurApp.js")
                    ) { "corrupto".toByteArray() }
                    null
                } catch (x: ElurManifest.ManifestException) {
                    x
                }
        assertTrue(e!!.message!!.contains("sha256"))
    }

    @Test
    fun `asset no declarado → no inicia`() {
        val fs = mapOf("elurSignals.js" to sig)
        val e =
                try {
                    ElurManifest.verify(
                            manifest(fs),
                            expectedDlAbi = 8,
                            assetNames = listOf("elurApp.js")
                    ) { fs[it] }
                    null
                } catch (x: ElurManifest.ManifestException) {
                    x
                }
        assertTrue(e!!.message!!.contains("no declarado"))
    }

    @Test
    fun `dlAbi del manifiesto distinto al decoder → no inicia`() {
        val fs = mapOf("elurApp.js" to app)
        val e =
                try {
                    ElurManifest.verify(
                            manifest(fs, dlAbi = 7),
                            expectedDlAbi = 8,
                            assetNames = listOf("elurApp.js")
                    ) { fs[it] }
                    null
                } catch (x: ElurManifest.ManifestException) {
                    x
                }
        assertTrue(e!!.message!!.contains("dlAbi"))
    }

    @Test
    fun `manifiesto sin fingerprint → no inicia`() {
        val fs = mapOf("elurApp.js" to app)
        val noBuild =
                JSONObject(manifest(fs)).remove("build")?.let { JSONObject(manifest(fs)).apply {
                    remove("build")
                }.toString() }!!
        val e =
                try {
                    ElurManifest.verify(
                            noBuild,
                            expectedDlAbi = 8,
                            assetNames = listOf("elurApp.js")
                    ) { fs[it] }
                    null
                } catch (x: ElurManifest.ManifestException) {
                    x
                }
        assertTrue(e!!.message!!.contains("build"))
    }
}
