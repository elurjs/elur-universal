package com.elur.universal

/**
 * Bridge Hermes V1. ADR-0026: mismo modelo que ElurBridge — las entradas postean al JsThread
 * compartido (un solo engine activo por sesión).
 */
object ElurBridgeHermes : JsBridge {
        /** U11: init reporta ready/failed real (eval de ambos bundles). */
        private external fun nativeInit(
                renderer: Any,
                signalsSource: String,
                appSource: String
        ): Boolean

        private external fun nativeInitBytecode(
                renderer: Any,
                signalsBc: ByteArray,
                appBc: ByteArray
        ): Boolean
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

        // init/destroy van SIN sello de generación (U11): son la frontera
        // estructural de la sesión — quit() ya bump-ea generation y un
        // destroy estampado se auto-descartaría. Todo lo demás es trabajo
        // DE la sesión: estampado para que un callback viejo no entre al
        // runtime de la sesión siguiente.
        fun init(
                renderer: Any,
                signalsSource: String,
                appSource: String,
                onReady: (Boolean) -> Unit
        ) =
                JsThread.post {
                        val ok = nativeInit(renderer, signalsSource, appSource)
                        android.os.Handler(android.os.Looper.getMainLooper()).post { onReady(ok) }
                }

        fun initBytecode(
                renderer: Any,
                signalsBc: ByteArray,
                appBc: ByteArray,
                onReady: (Boolean) -> Unit
        ) =
                JsThread.post {
                        val ok = nativeInitBytecode(renderer, signalsBc, appBc)
                        android.os.Handler(android.os.Looper.getMainLooper()).post { onReady(ok) }
                }

        fun destroy() {
                JsThread.post { nativeDestroy() }
                JsThread.quit()
        }

        override fun callHandler(name: String) =
                JsThread.postStamped { gen ->
                        if (gen == JsThread.generation) nativeCallHandler(name)
                }

        override fun callHandlerWithString(name: String, value: String) =
                JsThread.postStamped { gen ->
                        if (gen == JsThread.generation) nativeCallHandlerWithString(name, value)
                }

        // Coalesced: quit() vacía los mapas — un post previo al cierre
        // ya no-op por mapa vacío (U11).
        override fun callHandlerWithStringCoalesced(
                name: String,
                value: String,
                coalesceKey: String
        ) =
                JsThread.postCoalesced("$name|$coalesceKey") {
                        nativeCallHandlerWithString(name, value)
                }

        override fun flushPending() =
                JsThread.postStamped { gen -> if (gen == JsThread.generation) nativeFlushPending() }

        fun flush() = JsThread.postStamped { gen -> if (gen == JsThread.generation) nativeFlush() }

        fun setGcEnabled(enabled: Boolean) =
                JsThread.postStamped { gen ->
                        if (gen == JsThread.generation) nativeSetGcEnabled(enabled)
                }

        override fun setViewport(w: Float, h: Float, density: Float) =
                JsThread.postStamped { gen ->
                        if (gen == JsThread.generation) nativeSetViewport(w, h, density)
                }

        override fun requestLeafRemeasure(ids: IntArray) =
                JsThread.postStamped { gen ->
                        if (gen == JsThread.generation) nativeMarkLeavesDirty(ids)
                }

        // CESM (ADR-0055): opt-in — el host habilita la capability y crea
        // regiones; JS adjunta vía ElurSharedMemory.attach(name). El write
        // es directo (no postea): se llama desde el hilo productor del
        // valor continuo (main para scroll/pointer).
        override fun cesmSetEnabled(enabled: Boolean) =
                JsThread.postStamped { gen ->
                        if (gen == JsThread.generation) nativeCesmSetEnabled(enabled)
                }

        override fun cesmCreateRegion(name: String, byteLength: Long, workletSafe: Boolean): Long =
                nativeCesmCreateRegion(name, byteLength, workletSafe)

        override fun cesmWrite(handle: Long, values: DoubleArray): Boolean =
                nativeCesmWriteAll(handle, values)

        override fun cesmRelease(handle: Long): Boolean = nativeCesmRelease(handle)

        init {
                System.loadLibrary("elur-bridge-hermes")
        }
}
