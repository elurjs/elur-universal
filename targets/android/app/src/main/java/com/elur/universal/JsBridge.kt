package com.elur.universal

interface JsBridge {
    fun callHandler(name: String)
    fun callHandlerWithString(name: String, value: String)
    /**
     * Variante latest-wins para eventos continuos (onScroll, seek): entregas pendientes con el
     * mismo name se coalescen — ver JsThread.
     */
    fun callHandlerWithStringCoalesced(name: String, value: String)
    fun flushPending()
    /** P1-TREE: viewport del container en px reales + density (árbol Yoga en C++). */
    fun setViewport(w: Float, h: Float, density: Float)
    /**
     * Re-medida post-apply: el contenido de update-text/update-props aterriza en la View después
     * del layout del batch; sin este aviso la hoja conserva la medida vacía cacheada. Corre en el
     * hilo JS (post interno).
     */
    fun requestLeafRemeasure(ids: IntArray)
}
