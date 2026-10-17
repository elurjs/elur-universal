package com.elur.universal

import org.json.JSONArray
import org.json.JSONObject

/**
 * ADR-0084 / R4.1 — métricas acotadas del lado host.
 *
 * Tres piezas:
 * - ring de los últimos [COMMIT_RING] commits aplicados en main
 * ```
 *    (commitId=frame, ops, bytes, ms decode+apply, ms de espera en la
 *    cola JS→main, hojas re-medidas);
 * ```
 * - contadores de sesión (Yoga: llamadas de medida, hits de cache,
 * ```
 *    timeouts, remeasures; stale commits por surfaceEpoch; profundidad
 *    de la cola UI→JS leída de [JsThread]);
 * ```
 * - `dump()` → JSON con provenance (generación de sesión, engine
 * ```
 *    declarado, fingerprint del manifiesto) + heaps (PSS por bucket:
 *    java/native/graphics + total).
 * ```
 * Nada se loggea por frame: el push cadenciado sale cada [REPORT_EVERY] commits por `onReport`
 * (MainActivity lo cablea a logcat; null = mudo) y el dump completo en frontera de lifecycle
 * (onPause). La contraparte JS es `metrics()` del EmbeddedHost, que empuja `[metrics-js]` por
 * console.log al mismo logcat — juntas separan JS activo / espera en colas / decode+apply / ack.
 *
 * `beginSession` la invoca JsThread.beginSession: los contadores son POR SESIÓN — un restart de
 * engine reinicia la muestra y el dump lleva la generación para correlacionar con `[metrics-js]`.
 */
object ElurMetrics {

    const val COMMIT_RING = 128
    const val REPORT_EVERY = 600
    private const val LOGCAT_MAX = 3600
    private const val ERROR_RING = 32

    /**
     * ADR-0191 — evento de error de producción, acotado y sin PII: `kind` del vocabulario cerrado
     * (session-overflow, session-close, unhandled-rejection, js-stall, prev-exit, engine-init),
     * `detail` JSON con contadores/ids solamente (nunca payloads de app).
     */
    class ErrorRec(val t: Long, val kind: String, val detail: String) {
        fun toJson(): JSONObject = JSONObject().put("t", t).put("kind", kind).put("detail", detail)
    }

    private val errors = ArrayDeque<ErrorRec>()

    /**
     * Un commit aplicado en el hilo main. `applyEndMs` es uptime (mismo reloj que
     * FrameTimeline/framestats) — el ancla que permite correlacionar commit→present con una traza
     * Perfetto sin marker por frame (R7.7).
     */
    class CommitRec(
            val frame: Long,
            val ops: Int,
            val bytes: Int,
            val decodeApplyMs: Double,
            val queueWaitMs: Double,
            val remeasured: Int,
            val applyEndMs: Long,
    ) {
        fun toJson(): JSONObject =
                JSONObject()
                        .put("f", frame)
                        .put("ops", ops)
                        .put("b", bytes)
                        .put("apply", decodeApplyMs)
                        .put("qw", queueWaitMs)
                        .put("rm", remeasured)
                        .put("at", applyEndMs)
    }

    private val commits = ArrayDeque<CommitRec>()

    var sessionGen = 0
        private set
    var commitsApplied = 0L
        private set
    var opsApplied = 0L
        private set
    var bytesApplied = 0L
        private set
    var decodeApplyMsTotal = 0.0
        private set
    var queueWaitMsTotal = 0.0
        private set
    var yogaMeasureCalls = 0L
        private set
    var yogaMeasureCacheHits = 0L
        private set
    var yogaMeasureTimeouts = 0L

    /** Medidas de texto resueltas en el hilo JS (PrecomputedText) sin latch a main. */
    var yogaMeasureOffUi = 0L
        private set
    /** Tandas de requestLeafRemeasure (dirty leaves post-apply + config change). */
    var remeasureRequests = 0L
        private set
    /** Hojas efectivamente re-medidas post-apply. */
    var remeasuredLeaves = 0L
        private set
    /** Commits descartados por surfaceEpoch (posteados antes de destroy). */
    var staleCommits = 0L
        private set

    /** Errores reportados en la sesión (ring en `errors`; total aquí). */
    var errorsTotal = 0L
        private set

    /** Provenance del build/medición — lo fija MainActivity al boot. */
    @JvmField var engine: String = ""
    @JvmField var buildFp: String = ""

    // ADR-0112: nodos vivos del árbol Yoga nativo (g_nodes). La lectura
    // es JsThread-confined — el renderer cablea `yogaCountSampler` que
    // postea la lectura y aterriza aquí por callback en main; el valor
    // del dump puede ir un reporte por detrás (nunca una lectura con
    // data race). -1 = engine sin soporte / aún sin muestra.
    @Volatile var yogaNodeCount = -1
    @JvmField var yogaCountSampler: (() -> Unit)? = null

    // ADR-0112: bytes del heap JS (JS_ComputeMemoryUsage / instrumentation
    // .getHeapInfo) — misma disciplina JsThread-confined que yogaNodeCount.
    // -1 = engine sin soporte / aún sin muestra.
    @Volatile var jsHeapBytes = -1L
    @JvmField var jsHeapSampler: (() -> Unit)? = null

    /** Sink del resumen cadenciado — MainActivity lo cablea a Log.i. */
    @JvmField var onReport: ((String) -> Unit)? = null

    /** Frontera de sesión: todo contador/ring reinicia con la generación. */
    @Synchronized
    fun beginSession(gen: Int) {
        sessionGen = gen
        commits.clear()
        commitsApplied = 0
        opsApplied = 0
        bytesApplied = 0
        decodeApplyMsTotal = 0.0
        queueWaitMsTotal = 0.0
        yogaMeasureCalls = 0
        yogaMeasureCacheHits = 0
        yogaMeasureTimeouts = 0
        remeasureRequests = 0
        remeasuredLeaves = 0
        staleCommits = 0
        errors.clear()
        errorsTotal = 0
    }

    /**
     * Un commit aplicado (path binario o drain JSON). `queueWaitMs` es post→inicio-de-apply en main
     * (cola JS→UI); `decodeApplyMs` es el trabajo de main (decode + ops sobre Views). Ambos se
     * acumulan Y entran al ring — el agregado es de sesión, el ring conserva el tramo reciente.
     */
    @Synchronized
    fun recordCommit(
            frame: Long,
            ops: Int,
            bytes: Int,
            decodeApplyMs: Double,
            queueWaitMs: Double,
            remeasured: Int,
            applyEndMs: Long = android.os.SystemClock.uptimeMillis()
    ) {
        commits.addLast(
                CommitRec(frame, ops, bytes, decodeApplyMs, queueWaitMs, remeasured, applyEndMs)
        )
        while (commits.size > COMMIT_RING) commits.removeFirst()
        commitsApplied++
        opsApplied += ops
        bytesApplied += bytes
        decodeApplyMsTotal += decodeApplyMs
        queueWaitMsTotal += queueWaitMs
        if (commitsApplied == 1L || commitsApplied % REPORT_EVERY == 0L) {
            yogaCountSampler?.invoke() // muestrea async — aterriza en el próximo reporte
            jsHeapSampler?.invoke()
            onReport?.invoke(summaryLine())
        }
    }

    @Synchronized
    fun recordMeasureCall() {
        yogaMeasureCalls++
    }

    @Synchronized
    fun recordMeasureHit() {
        yogaMeasureCacheHits++
    }

    @Synchronized
    fun recordMeasureTimeout() {
        yogaMeasureTimeouts++
    }

    @Synchronized
    fun recordMeasureOffUi() {
        yogaMeasureOffUi++
    }

    @Synchronized
    fun recordRemeasure(leaves: Int) {
        remeasureRequests++
        remeasuredLeaves += leaves
    }

    @Synchronized
    fun recordStale() {
        staleCommits++
    }

    /**
     * ADR-0191 — error de producción estructurado. Llamadores: bridge JNI
     * (ElurRenderer.reportError), watchdog de JsThread (js-stall), ApplicationExitInfo del proceso
     * previo (prev-exit), fallo de init del engine (engine-init). Ring acotado — un burst de
     * rechazos no desplaza el resto del estado.
     */
    @Synchronized
    fun recordError(kind: String, detail: String) {
        errors.addLast(ErrorRec(System.currentTimeMillis(), kind, detail))
        while (errors.size > ERROR_RING) errors.removeFirst()
        errorsTotal++
        onReport?.invoke("[metrics-host] error kind=$kind $detail")
    }

    /** Resumen de una línea para el push cadenciado (sin heaps — eso va en dump). */
    @Synchronized
    fun summaryLine(): String =
            "[metrics-host] gen=$sessionGen commits=$commitsApplied ops=$opsApplied " +
                    "apply=${r1(decodeApplyMsTotal)}ms qw=${r1(queueWaitMsTotal)}ms " +
                    "yoga=$yogaMeasureCalls/hit=$yogaMeasureCacheHits/to=$yogaMeasureTimeouts" +
                    "/offui=$yogaMeasureOffUi " +
                    "/nodes=$yogaNodeCount " +
                    "stale=$staleCommits jsq=${JsThread.queueDepth}/${JsThread.queueDepthMax}"

    /**
     * Snapshot completo exportable — JSON en una línea. Con ~128 recs supera el límite del logger
     * (~4KB/entrada); para logcat usar [dumpLogLines], que lo parte en chunks etiquetados.
     */
    @Synchronized
    fun dump(): String {
        val recent = JSONArray()
        for (c in commits) recent.put(c.toJson())
        val errs = JSONArray()
        for (e in errors) errs.put(e.toJson())
        return JSONObject()
                .put("gen", sessionGen)
                .put("engine", engine)
                .put("fp", buildFp)
                .put(
                        "commits",
                        JSONObject()
                                .put("n", commitsApplied)
                                .put("ops", opsApplied)
                                .put("bytes", bytesApplied)
                                .put("applyMs", r2(decodeApplyMsTotal))
                                .put("queueWaitMs", r2(queueWaitMsTotal))
                )
                .put(
                        "yoga",
                        JSONObject()
                                .put("calls", yogaMeasureCalls)
                                .put("cacheHits", yogaMeasureCacheHits)
                                .put("timeouts", yogaMeasureTimeouts)
                                .put("offUi", yogaMeasureOffUi)
                                .put("remeasureReqs", remeasureRequests)
                                .put("remeasuredLeaves", remeasuredLeaves)
                                .put("nodes", yogaNodeCount)
                )
                .put("staleCommits", staleCommits)
                .put(
                        "jsQueue",
                        JSONObject()
                                .put("depth", JsThread.queueDepth)
                                .put("maxDepth", JsThread.queueDepthMax)
                )
                .put("mem", memJson())
                .put("errors", JSONObject().put("n", errorsTotal).put("recent", errs))
                .put("recentCommits", recent)
                .toString()
    }

    /**
     * `dump()` partido para el logger: cada línea es `"[metrics-host] k/n <chunk>"` (k desde 1).
     * Reensamblar concatenando los chunks en orden. LOGCAT_MAX guarda margen bajo el límite de
     * ~4076B por entrada del kernel logger.
     */
    fun dumpLogLines(): List<String> {
        val body = dump()
        val n = (body.length + LOGCAT_MAX - 1) / LOGCAT_MAX
        return (0 until n).map { i ->
            "[metrics-host] ${i + 1}/$n " +
                    body.substring(i * LOGCAT_MAX, minOf((i + 1) * LOGCAT_MAX, body.length))
        }
    }

    private fun memJson(): JSONObject {
        val mi = android.os.Debug.MemoryInfo()
        android.os.Debug.getMemoryInfo(mi)
        fun stat(name: String) = mi.getMemoryStat(name)?.toIntOrNull() ?: 0
        // Algunos vendors (MIUI) no rellenan los buckets summary.* —
        // fallback a las APIs directas para no exportar ceros falsos.
        val javaKb =
                stat("summary.javaHeap").takeIf { it > 0 }
                        ?: ((Runtime.getRuntime().totalMemory() -
                                        Runtime.getRuntime().freeMemory()) / 1024)
                                .toInt()
        val nativeKb =
                stat("summary.nativeHeap").takeIf { it > 0 }
                        ?: (android.os.Debug.getNativeHeapAllocatedSize() / 1024).toInt()
        return JSONObject()
                .put("javaKb", javaKb)
                .put("nativeKb", nativeKb)
                .put("graphicsKb", stat("summary.graphics"))
                .put("jsBytes", jsHeapBytes)
                .put("pssKb", mi.totalPss)
    }

    private fun r1(v: Double) = Math.round(v * 10.0) / 10.0
    private fun r2(v: Double) = Math.round(v * 100.0) / 100.0
}
