package com.elur.universal

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * U13 — el manifiesto se verifica antes de ready: hash por asset, dlAbi del decoder y fingerprint
 * de build.
 */
class ElurManifestTest {

    private fun manifest(
            files: Map<String, ByteArray>,
            dlAbi: Int = 8,
            engine: String? = null
    ): String {
        val f = JSONObject()
        for ((name, bytes) in files) {
            f.put(
                    name,
                    JSONObject()
                            .put("sha256", ElurManifest.sha256Hex(bytes))
                            .put("bytes", bytes.size)
            )
        }
        val m =
                JSONObject()
                        .put("ir", 9)
                        .put("dlAbi", dlAbi)
                        .put("nav", 1)
                        .put("hbc", 99)
                        .put("build", "ab".repeat(32))
                        .put("files", f)
        if (engine != null) m.put("engine", engine)
        return m.toString()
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
                JSONObject(manifest(fs)).remove("build")?.let {
                    JSONObject(manifest(fs)).apply { remove("build") }.toString()
                }!!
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

    // ADR-0083 — perfil release: el manifiesto declara el engine que el
    // host ejecuta (sin extras) y con hermes el bytecode del par.

    @Test
    fun `release sin engine declarado → no inicia`() {
        val fs = mapOf("elurSignals.js" to sig, "elurApp.js" to app)
        val e =
                try {
                    ElurManifest.verify(
                            manifest(fs), // sin campo engine
                            expectedDlAbi = 8,
                            assetNames = listOf("elurSignals.js", "elurApp.js"),
                            requireEngine = true
                    ) { fs[it] }
                    null
                } catch (x: ElurManifest.ManifestException) {
                    x
                }
        assertTrue(e!!.message!!.contains("engine"))
    }

    @Test
    fun `release engine=quickjs declarado → inicia sin hbc`() {
        val fs = mapOf("elurSignals.js" to sig, "elurApp.js" to app)
        val fp =
                ElurManifest.verify(
                        manifest(fs, engine = "quickjs"),
                        expectedDlAbi = 8,
                        assetNames = listOf("elurSignals.js", "elurApp.js"),
                        requireEngine = true
                ) { fs[it] }
        assertEquals("abababab", fp)
    }

    @Test
    fun `release engine=hermes sin hbc declarado → no inicia`() {
        val fs = mapOf("elurSignals.js" to sig, "elurApp.js" to app)
        val e =
                try {
                    ElurManifest.verify(
                            manifest(fs, engine = "hermes"),
                            expectedDlAbi = 8,
                            assetNames = listOf("elurSignals.js", "elurApp.js"),
                            requireEngine = true
                    ) { fs[it] }
                    null
                } catch (x: ElurManifest.ManifestException) {
                    x
                }
        assertTrue(e!!.message!!.contains("hbc"))
    }

    @Test
    fun `release engine=hermes con par hbc declarado → inicia`() {
        val hbcSig = "signals-bc".toByteArray()
        val hbcApp = "app-bc".toByteArray()
        val fs =
                mapOf(
                        "elurSignals.js" to sig,
                        "elurApp.js" to app,
                        "elurSignals.hbc" to hbcSig,
                        "elurApp.hbc" to hbcApp
                )
        val fp =
                ElurManifest.verify(
                        manifest(fs, engine = "hermes"),
                        expectedDlAbi = 8,
                        assetNames = listOf("elurSignals.js", "elurApp.js"),
                        requireEngine = true
                ) { fs[it] }
        assertEquals("abababab", fp)
        assertEquals("hermes", ElurManifest.engineOf(manifest(fs, engine = "hermes")))
    }

    @Test
    fun `ADR-0194 surface — vocabulario native|custom|auto, ausente o inválido → null`() {
        val fs = mapOf("elurSignals.js" to sig, "elurApp.js" to app)
        fun withSurface(v: String?) =
                JSONObject(manifest(fs)).apply { if (v != null) put("surface", v) }.toString()
        assertEquals("native", ElurManifest.surfaceOf(withSurface("native")))
        assertEquals("custom", ElurManifest.surfaceOf(withSurface("custom")))
        assertEquals("auto", ElurManifest.surfaceOf(withSurface("auto")))
        // Ausente → null (el caller cae a "native"); fuera del
        // vocabulario → null (un valor desconocido nunca selecciona
        // un carril que el host no sabe pintar).
        assertEquals(null, ElurManifest.surfaceOf(withSurface(null)))
        assertEquals(null, ElurManifest.surfaceOf(withSurface("skia")))
        assertEquals(null, ElurManifest.surfaceOf(withSurface("")))
        assertEquals(null, ElurManifest.surfaceOf("{no json"))
    }
}
