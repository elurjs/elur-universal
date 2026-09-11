package com.elur.universal

object ElurBridgeHermes : JsBridge {
    external fun init(renderer: Any, signalsSource: String, appSource: String)
    external fun initBytecode(renderer: Any, signalsBc: ByteArray, appBc: ByteArray)
    external fun destroy()
    override external fun callHandler(name: String)
    override external fun callHandlerWithString(name: String, value: String)
    override external fun flushPending()
    external fun flush()
    external fun setGcEnabled(enabled: Boolean)
    override external fun setViewport(w: Float, h: Float, density: Float)

    init {
        System.loadLibrary("elur-bridge-hermes")
    }
}
