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
        private external fun nativeSetViewport(w: Float, h: Float, density: Float, rtl: Boolean)
        private external fun nativeMarkLeavesDirty(ids: IntArray, reqSeq: Int)
        private external fun nativeYogaNodeCount(): Int
        private external fun nativeJsHeapBytes(): Long
        private external fun nativeCesmSetEnabled(enabled: Boolean)
        private external fun nativeCesmCreateRegion(
                name: String,
                byteLength: Long,
                workletSafe: Boolean
        ): Long
        private external fun nativeCesmWriteAll(handle: Long, values: DoubleArray): Boolean
        private external fun nativeCesmCreateRing(
                name: String,
                byteLength: Long,
                workletSafe: Boolean
        ): Long
        private external fun nativeCesmRingWrite(handle: Long, bytes: ByteArray): Long
        private external fun nativeCesmRingRead(handle: Long, n: Int): ByteArray?
        private external fun nativeCesmRingWriteByName(name: String, bytes: ByteArray): Long
        private external fun nativeCesmRingReadByName(name: String, n: Int): ByteArray?
        private external fun nativeCesmRelease(handle: Long): Boolean
        private external fun nativeCesmAttachUi(name: String): Long
        private external fun nativeCesmDetachUi(name: String)

        // Token de sesión (mismo contrato que ElurBridge): dos MainActivity
        // pueden coexistir en tasks distintas y comparten los globals del
        // .so — un destroy tardío de la activity vieja no debe tumbar el
        // runtime de la sesión nueva. sessionSeq se incrementa en main;
        // liveSession/cancelledSessions solo se tocan en el JsThread.
        private val sessionSeq = java.util.concurrent.atomic.AtomicLong(0)
        private var liveSession = 0L
        // Generación de JsThread en la que abrió la sesión viva (ver
        // ElurBridge.destroy — quit solo si la época sigue siendo suya).
        private var sessionGen = 0
        private val cancelledSessions = HashSet<Long>()

        /** Mismo gate aproximado que ElurBridge.isLiveSession. */
        fun isLiveSession(session: Long) = session != 0L && session == sessionSeq.get()

        fun init(
                renderer: Any,
                signalsSource: String,
                appSource: String,
                onReady: (Boolean) -> Unit
        ): Long {
                val session = sessionSeq.incrementAndGet()
                val gen = JsThread.beginSession()
                return session.also {
                        JsThread.post {
                                if (cancelledSessions.remove(session)) return@post
                                liveSession = session
                                sessionGen = gen
                                val ok = nativeInit(renderer, signalsSource, appSource)
                                android.os.Handler(android.os.Looper.getMainLooper()).post {
                                        onReady(ok)
                                }
                        }
                }
        }

        fun initBytecode(
                renderer: Any,
                signalsBc: ByteArray,
                appBc: ByteArray,
                onReady: (Boolean) -> Unit
        ): Long {
                val session = sessionSeq.incrementAndGet()
                val gen = JsThread.beginSession()
                return session.also {
                        JsThread.post {
                                if (cancelledSessions.remove(session)) return@post
                                liveSession = session
                                sessionGen = gen
                                val ok = nativeInitBytecode(renderer, signalsBc, appBc)
                                android.os.Handler(android.os.Looper.getMainLooper()).post {
                                        onReady(ok)
                                }
                        }
                }
        }

        fun destroy(session: Long) {
                JsThread.post {
                        when {
                                session != 0L && session == liveSession -> {
                                        liveSession = 0
                                        nativeCallHandler("__elur_close")
                                        nativeDestroy()
                                        // Mismo guard que ElurBridge: solo
                                        // invalida la época si esta sesión
                                        // aún la posee.
                                        if (sessionGen == JsThread.generation) JsThread.quit()
                                }
                                // destroy anterior a su propio init:
                                // cancelar para no levantar un runtime huérfano.
                                session > liveSession -> cancelledSessions += session
                        }
                }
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

        // Sin sello: estado proceso-global (ver ElurBridge.setViewport).
        override fun setViewport(w: Float, h: Float, density: Float, rtl: Boolean) =
                JsThread.post { nativeSetViewport(w, h, density, rtl) }

        override fun requestLeafRemeasure(ids: IntArray, reqSeq: Int) =
                JsThread.postStamped { gen ->
                        if (gen == JsThread.generation) nativeMarkLeavesDirty(ids, reqSeq)
                }

        // ADR-0112: lectura generation-guarded de g_nodes — el callback
        // aterriza en main; un conteo de una época muerta se descarta.
        override fun yogaNodeCount(cb: (Int) -> Unit) =
                JsThread.postStamped { gen ->
                        if (gen == JsThread.generation) {
                                val n = nativeYogaNodeCount()
                                android.os.Handler(android.os.Looper.getMainLooper()).post { cb(n) }
                        }
                }

        // ADR-0112: heap Hermes (instrumentation.getHeapInfo) — mismo sello.
        override fun jsHeapBytes(cb: (Long) -> Unit) =
                JsThread.postStamped { gen ->
                        if (gen == JsThread.generation) {
                                val n = nativeJsHeapBytes()
                                android.os.Handler(android.os.Looper.getMainLooper()).post { cb(n) }
                        }
                }

        // CESM (ADR-0055): opt-in — el host habilita la capability y crea
        // regiones; JS adjunta vía ElurSharedMemory.attach(name). El write
        // es directo (no postea): se llama desde el hilo productor del
        // valor continuo (main para scroll/pointer). setEnabled va sin
        // sello: flag proceso-global, se postea antes de init().
        override fun cesmSetEnabled(enabled: Boolean) =
                JsThread.post { nativeCesmSetEnabled(enabled) }

        override fun cesmCreateRegion(name: String, byteLength: Long, workletSafe: Boolean): Long =
                nativeCesmCreateRegion(name, byteLength, workletSafe)

        override fun cesmWrite(handle: Long, values: DoubleArray): Boolean =
                nativeCesmWriteAll(handle, values)

        // ADR-0105 — ring de bytes: mismas reglas que createRegion; el
        // productor escribe desde su hilo, el consumidor lee desde JS.
        override fun cesmCreateRing(name: String, byteLength: Long, workletSafe: Boolean): Long =
                nativeCesmCreateRing(name, byteLength, workletSafe)

        override fun cesmRingWrite(handle: Long, bytes: ByteArray): Long =
                nativeCesmRingWrite(handle, bytes)

        override fun cesmRingRead(handle: Long, n: Int): ByteArray? = nativeCesmRingRead(handle, n)
        override fun cesmRingWriteByName(name: String, bytes: ByteArray): Long =
                nativeCesmRingWriteByName(name, bytes)
        override fun cesmRingReadByName(name: String, n: Int): ByteArray? =
                nativeCesmRingReadByName(name, n)

        override fun cesmRelease(handle: Long): Boolean = nativeCesmRelease(handle)

        // ADR-0087 §cesm — attach lectura-UI: el Region* lo retiene el
        // bridge nativo (mapa por nombre) hasta cesmDetachUi.
        override fun cesmAttachUi(name: String): Long = nativeCesmAttachUi(name)
        override fun cesmDetachUi(name: String) = nativeCesmDetachUi(name)

        init {
                System.loadLibrary("elur-bridge-hermes")
        }
}
