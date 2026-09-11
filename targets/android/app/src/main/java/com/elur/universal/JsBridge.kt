package com.elur.universal

interface JsBridge {
    fun callHandler(name: String)
    fun callHandlerWithString(name: String, value: String)
    fun flushPending()
}
