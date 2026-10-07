package com.elur.universal

/**
 * Bridge QuickJS-ng. ADR-0026: cada entrada postea al JsThread — el runtime JS no corre en main.
 * Todos los métodos son fire-and-forget; las ops salen por callbacks C++→Kotlin que postean a main.
 */
object ElurBridge : JsBridge {
        /** U11: init reporta ready/failed real (eval de ambos bundles). */
        private external fun nativeInit(
                renderer: Any,
                signalsSource: String,
                appSource: String
        ): Boolean
        /** Camino .qjsc (ADR-0157): bytecode BC 28 del vendored. */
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

        // Token de sesión: dos MainActivity pueden coexistir (una segunda
        // task deja la vieja viva sin onDestroy) y comparten los globals
        // del .so. init asigna un token monotónico y abre época nueva —
        // el trabajo estampado de la sesión vieja se descarta. destroy
        // solo tumba el runtime si su token sigue vivo: un destroy tardío
        // de la activity zombie no mata el runtime de la sesión nueva.
        // sessionSeq se incrementa en main (llamadas de lifecycle);
        // liveSession/cancelledSessions solo se tocan en el JsThread.
        private val sessionSeq = java.util.concurrent.atomic.AtomicLong(0)
        private var liveSession = 0L
        // Generación de JsThread en la que abrió la sesión viva — un destroy
        // solo invalida la época si la sesión aún la posee (JsThread-confined).
        private var sessionGen = 0
        private val cancelledSessions = HashSet<Long>()

        /**
         * ¿Es esta la sesión más reciente emitida por este bridge? Gate aproximado en main para
         * suprimir posts de lifecycle de una activity zombie — el guard autoritativo vive en el
         * JsThread.
         */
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

        /** Camino .qjsc (ADR-0157): mismo ciclo de sesión que init(). */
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
                                        // La época solo se invalida si esta
                                        // sesión aún la posee: cuando otro
                                        // bridge ya corrió beginSession
                                        // (switch de engine) quit() aquí
                                        // tumbaría el trabajo estampado de
                                        // la sesión nueva.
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

        // Viewport va sin sello: g_vpW/g_vpH/g_density son globals de yoga
        // (proceso), no estado del runtime — se postea ANTES de init() y el
        // primer layout ya debe ver densidad y tamaño reales (una lista
        // virtual con vh=0 nunca materializa filas). La corrección tardía
        // del container no basta: un app event-driven no re-emite tras el
        // relayout. Una activity zombie no reporta — sus posts de lifecycle
        // están gated por sessionAlive en MainActivity.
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

        // ADR-0112: heap QuickJS (JS_ComputeMemoryUsage) — mismo sello.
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

        // ADR-0105 — ring de bytes SPSC: mismas regiones, modo Ring.
        override fun cesmCreateRing(name: String, byteLength: Long, workletSafe: Boolean): Long =
                nativeCesmCreateRing(name, byteLength, workletSafe)
        override fun cesmRingWrite(handle: Long, bytes: ByteArray): Long =
                nativeCesmRingWrite(handle, bytes)
        override fun cesmRingRead(handle: Long, n: Int): ByteArray? = nativeCesmRingRead(handle, n)
        // ADR-0106 — codec binario: el registry opera por nombre.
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
                System.loadLibrary("elur-bridge")
        }
}
