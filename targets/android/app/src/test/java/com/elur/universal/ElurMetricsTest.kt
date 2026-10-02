package com.elur.universal

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * R4.1/ADR-0084 — métricas acotadas del lado host: ring de commits, contadores por sesión (Yoga,
 * stale, remeasure, cola UI→JS) y dump() JSON exportable. Las heaps salen de Debug.MemoryInfo (stub
 * en JVM → ceros; el contrato que se prueba es la forma del documento).
 */
class ElurMetricsTest {

    @Before
    fun reset() {
        ElurMetrics.beginSession(7)
        ElurMetrics.onReport = null
        ElurMetrics.engine = ""
        ElurMetrics.buildFp = ""
    }

    @Test
    fun `recordCommit acumula contadores y entra al ring`() {
        ElurMetrics.recordCommit(
                frame = 3,
                ops = 12,
                bytes = 480,
                decodeApplyMs = 1.5,
                queueWaitMs = 8.25,
                remeasured = 2
        )

        assertEquals(1, ElurMetrics.commitsApplied)
        assertEquals(12, ElurMetrics.opsApplied)
        assertEquals(480, ElurMetrics.bytesApplied)
        assertEquals(1.5, ElurMetrics.decodeApplyMsTotal, 0.001)
        assertEquals(8.25, ElurMetrics.queueWaitMsTotal, 0.001)

        val dump = JSONObject(ElurMetrics.dump())
        assertEquals(7, dump.getInt("gen"))
        val commits = dump.getJSONObject("commits")
        assertEquals(1, commits.getInt("n"))
        val recent = dump.getJSONArray("recentCommits")
        assertEquals(1, recent.length())
        val rec = recent.getJSONObject(0)
        assertEquals(3, rec.getLong("f"))
        assertEquals(12, rec.getInt("ops"))
        assertEquals(480, rec.getInt("b"))
        assertEquals(8.25, rec.getDouble("qw"), 0.001)
        assertEquals(2, rec.getInt("rm"))
        assertTrue(rec.has("at"))
    }

    @Test
    fun `at serializa el applyEndMs explícito del commit`() {
        // En JVM el default uptimeMillis() sale 0 (stub) — se pasa explícito
        // para fijar el contrato del campo.
        ElurMetrics.recordCommit(
                frame = 9,
                ops = 1,
                bytes = 8,
                decodeApplyMs = 0.5,
                queueWaitMs = 1.0,
                remeasured = 0,
                applyEndMs = 123_456L
        )
        val rec = JSONObject(ElurMetrics.dump()).getJSONArray("recentCommits").getJSONObject(0)
        assertEquals(123_456L, rec.getLong("at"))
    }

    @Test
    fun `el ring queda acotado a COMMIT_RING`() {
        for (i in 0 until ElurMetrics.COMMIT_RING + 40) {
            ElurMetrics.recordCommit(i.toLong(), 1, 10, 0.1, 0.2, 0)
        }
        assertEquals((ElurMetrics.COMMIT_RING + 40).toLong(), ElurMetrics.commitsApplied)
        val recent = JSONObject(ElurMetrics.dump()).getJSONArray("recentCommits")
        assertEquals(ElurMetrics.COMMIT_RING, recent.length())
        // El ring conserva el tramo reciente — el más viejo quedó fuera.
        assertEquals(40L, recent.getJSONObject(0).getLong("f"))
    }

    @Test
    fun `contadores yoga, remeasure y stale`() {
        repeat(5) { ElurMetrics.recordMeasureCall() }
        repeat(3) { ElurMetrics.recordMeasureHit() }
        ElurMetrics.recordMeasureTimeout()
        ElurMetrics.recordRemeasure(4)
        ElurMetrics.recordRemeasure(2)
        repeat(2) { ElurMetrics.recordStale() }

        val yoga = JSONObject(ElurMetrics.dump()).getJSONObject("yoga")
        assertEquals(5, yoga.getInt("calls"))
        assertEquals(3, yoga.getInt("cacheHits"))
        assertEquals(1, yoga.getInt("timeouts"))
        assertEquals(2, yoga.getInt("remeasureReqs"))
        assertEquals(6, yoga.getInt("remeasuredLeaves"))
        assertEquals(2, JSONObject(ElurMetrics.dump()).getInt("staleCommits"))
    }

    @Test
    fun `beginSession reinicia contadores y ring con la generación nueva`() {
        repeat(10) { ElurMetrics.recordCommit(it.toLong(), 2, 20, 1.0, 1.0, 0) }
        ElurMetrics.recordStale()
        ElurMetrics.beginSession(8)

        assertEquals(8, ElurMetrics.sessionGen)
        assertEquals(0, ElurMetrics.commitsApplied)
        assertEquals(0, ElurMetrics.staleCommits)
        val dump = JSONObject(ElurMetrics.dump())
        assertEquals(8, dump.getInt("gen"))
        assertEquals(0, dump.getJSONArray("recentCommits").length())
    }

    @Test
    fun `onReport reporta en el primer commit y cada REPORT_EVERY`() {
        val reports = mutableListOf<String>()
        ElurMetrics.onReport = { reports.add(it) }
        repeat(ElurMetrics.REPORT_EVERY + 10) {
            ElurMetrics.recordCommit(it.toLong(), 1, 1, 0.0, 0.0, 0)
        }
        // commits 1 y REPORT_EVERY: el primero hace que toda sesión (aunque sea
        // corta) muestree nodos Yoga / heap JS al menos una vez.
        assertEquals(2, reports.size)
        assertTrue(reports[1].startsWith("[metrics-host] gen=7"))
        assertTrue(reports[1].contains("commits=600"))
    }

    @Test
    fun `dump lleva provenance, cola JS y heaps`() {
        ElurMetrics.engine = "hermes-hbc"
        ElurMetrics.buildFp = "3398dfef"
        val dump = JSONObject(ElurMetrics.dump())
        assertEquals("hermes-hbc", dump.getString("engine"))
        assertEquals("3398dfef", dump.getString("fp"))
        val jsq = dump.getJSONObject("jsQueue")
        assertTrue(jsq.getInt("depth") >= 0)
        assertTrue(jsq.getInt("maxDepth") >= 0)
        val mem = dump.getJSONObject("mem")
        for (k in listOf("javaKb", "nativeKb", "graphicsKb", "pssKb")) {
            assertTrue("$k presente", mem.getInt(k) >= 0)
        }
    }

    @Test
    fun `dumpLogLines parte el dump y se reensambla a JSON idéntico`() {
        repeat(ElurMetrics.COMMIT_RING) {
            ElurMetrics.recordCommit(it.toLong(), 3, 300, 1.0, 2.0, 1)
        }
        val lines = ElurMetrics.dumpLogLines()
        assertTrue("un ring lleno exige chunks", lines.size > 1)
        for ((i, line) in lines.withIndex()) {
            assertTrue(line.startsWith("[metrics-host] ${i + 1}/${lines.size} "))
        }
        val prefix = Regex("^\\[metrics-host\\] \\d+/\\d+ ")
        val reassembled = lines.joinToString("") { prefix.replace(it, "") }
        // Los heaps se muestrean en vivo — no se compara el dump entero,
        // solo que el JSON reensamblado es válido y trae el ring completo.
        val parsed = JSONObject(reassembled)
        assertEquals(ElurMetrics.COMMIT_RING, parsed.getJSONArray("recentCommits").length())
        assertEquals(ElurMetrics.COMMIT_RING.toLong(), parsed.getJSONObject("commits").getLong("n"))
    }
}
