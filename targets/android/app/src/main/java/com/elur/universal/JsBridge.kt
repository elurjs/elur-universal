package com.elur.universal

interface JsBridge {
    fun callHandler(name: String)
    fun callHandlerWithString(name: String, value: String)
    fun flushPending()
    /** P1-TREE: viewport del container en px reales + density (árbol Yoga en C++). */
    fun setViewport(w: Float, h: Float, density: Float)
}
