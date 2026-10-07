package com.elur.universal

interface JsBridge {
    fun callHandler(name: String)
    fun callHandlerWithString(name: String, value: String)
    /**
     * Variante latest-wins para eventos continuos (onScroll, seek): entregas pendientes con la
     * misma clave se coalescen — ver JsThread. `coalesceKey` discrimina por identidad del origen
     * (nodo/item): sin ella dos scroll-views o dos filas con el mismo handler continuo se
     * sobrescriben (U08).
     */
    fun callHandlerWithStringCoalesced(name: String, value: String, coalesceKey: String = name)
    fun flushPending()
    /** P1-TREE: viewport del container en px reales + density (árbol Yoga en C++). */
    fun setViewport(w: Float, h: Float, density: Float, rtl: Boolean)
    /**
     * Re-medida post-apply: el contenido de update-text/update-props aterriza en la View después
     * del layout del batch; sin este aviso la hoja conserva la medida vacía cacheada. Corre en el
     * hilo JS (post interno). R4.4: `reqSeq` liga la respuesta al request — el frame de layout sale
     * con id `-reqSeq` y el renderer descarta respuestas superadas por un request más nuevo.
     */
    fun requestLeafRemeasure(ids: IntArray, reqSeq: Int)

    /**
     * ADR-0112: conteo real del árbol Yoga nativo (g_nodes). La lectura es JsThread-confined — esta
     * API postea la lectura y entrega el valor por callback en main. -1 si el engine no lo
     * implementa.
     */
    fun yogaNodeCount(cb: (Int) -> Unit) {
        cb(-1)
    }

    /**
     * ADR-0112: bytes del heap JS (QuickJS `JS_ComputeMemoryUsage` / Hermes
     * `instrumentation().getHeapInfo`). Misma disciplina: lectura JsThread-confined, callback en
     * main. -1 si el engine no lo expone.
     */
    fun jsHeapBytes(cb: (Long) -> Unit) {
        cb(-1)
    }

    // CESM (ADR-0055): opt-in del host + regiones por nombre. El write
    // es directo (no postea — llamarlo desde el hilo productor).
    fun cesmSetEnabled(enabled: Boolean)
    fun cesmCreateRegion(name: String, byteLength: Long, workletSafe: Boolean): Long
    fun cesmWrite(handle: Long, values: DoubleArray): Boolean
    /**
     * ADR-0105 — región `mode:"ring"`: buffer circular de bytes SPSC (producer/consumer por nombre;
     * JS adjunta y ve ringWrite/ringRead). `cesmRingWrite` devuelve los bytes que entraron (0 =
     * lleno; backpressure explícito — nunca se descartan bytes sin leer).
     */
    fun cesmCreateRing(name: String, byteLength: Long, workletSafe: Boolean): Long = 0
    fun cesmRingWrite(handle: Long, bytes: ByteArray): Long = 0
    fun cesmRingRead(handle: Long, n: Int): ByteArray? = null
    /** ADR-0106 — codec binario: ops por nombre (attach efímero host-side). */
    fun cesmRingWriteByName(name: String, bytes: ByteArray): Long = 0
    fun cesmRingReadByName(name: String, n: Int): ByteArray? = null
    fun cesmRelease(handle: Long): Boolean
    /**
     * ADR-0087 §cesm — attach de una región workletSafe para lectura seqlock desde el contexto UI
     * de worklets. Devuelve el Region* raw (0 si el canal está off, la región no existe o no es
     * workletSafe). El bridge retiene la región hasta cesmDetachUi — vida del attach = sesión UI.
     */
    fun cesmAttachUi(name: String): Long = 0
    /** Libera la retención de un attach UI previo. */
    fun cesmDetachUi(name: String) {}
}
