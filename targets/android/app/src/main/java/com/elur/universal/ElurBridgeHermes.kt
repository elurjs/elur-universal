package com.elur.universal

/**
 * Bridge Hermes V1. ADR-0026: mismo modelo que ElurBridge — las entradas postean al JsThread
 * compartido (un solo engine activo por sesión).
 */
object ElurBridgeHermes : JsBridge {
        private external fun nativeInit(renderer: Any, signalsSource: String, appSource: String)
        private external fun nativeInitBytecode(
                renderer: Any,
                signalsBc: ByteArray,
                appBc: ByteArray
        )
        private external fun nativeDestroy()
        private external fun nativeCallHandler(name: String)
        private external fun nativeCallHandlerWithString(name: String, value: String)
        private external fun nativeFlushPending()
        private external fun nativeFlush()
        private external fun nativeSetGcEnabled(enabled: Boolean)
        private external fun nativeSetViewport(w: Float, h: Float, density: Float)
        private external fun nativeMarkLeavesDirty(ids: IntArray)
        private external fun nativeCesmSetEnabled(enabled: Boolean)
        private external fun nativeCesmCreateRegion(
                name: String,
                byteLength: Long,
                workletSafe: Boolean
        ): Long
        private external fun nativeCesmWriteAll(handle: Long, values: DoubleArray): Boolean
        private external fun nativeCesmRelease(handle: Long): Boolean

        fun init(renderer: Any, signalsSource: String, appSource: String) =
                JsThread.post { nativeInit(renderer, signalsSource, appSource) }

        fun initBytecode(renderer: Any, signalsBc: ByteArray, appBc: ByteArray) =
                JsThread.post { nativeInitBytecode(renderer, signalsBc, appBc) }

        fun destroy() {
                JsThread.post { nativeDestroy() }
                JsThread.quit()
        }

        override fun callHandler(name: String) = JsThread.post { nativeCallHandler(name) }

        override fun callHandlerWithString(name: String, value: String) =
                JsThread.post { nativeCallHandlerWithString(name, value) }

        override fun callHandlerWithStringCoalesced(
                name: String,
                value: String,
                coalesceKey: String
        ) =
                JsThread.postCoalesced("$name|$coalesceKey") {
                        nativeCallHandlerWithString(name, value)
                }

        override fun flushPending() = JsThread.post { nativeFlushPending() }

        fun flush() = JsThread.post { nativeFlush() }

        fun setGcEnabled(enabled: Boolean) = JsThread.post { nativeSetGcEnabled(enabled) }

        override fun setViewport(w: Float, h: Float, density: Float) =
                JsThread.post { nativeSetViewport(w, h, density) }

        override fun requestLeafRemeasure(ids: IntArray) =
                JsThread.post { nativeMarkLeavesDirty(ids) }

        // CESM (ADR-0055): opt-in — el host habilita la capability y crea
        // regiones; JS adjunta vía ElurSharedMemory.attach(name). El write
        // es directo (no postea): se llama desde el hilo productor del
        // valor continuo (main para scroll/pointer).
        override fun cesmSetEnabled(enabled: Boolean) =
                JsThread.post { nativeCesmSetEnabled(enabled) }

        override fun cesmCreateRegion(name: String, byteLength: Long, workletSafe: Boolean): Long =
                nativeCesmCreateRegion(name, byteLength, workletSafe)

        override fun cesmWrite(handle: Long, values: DoubleArray): Boolean =
                nativeCesmWriteAll(handle, values)

        override fun cesmRelease(handle: Long): Boolean = nativeCesmRelease(handle)

        init {
                System.loadLibrary("elur-bridge-hermes")
        }
}
