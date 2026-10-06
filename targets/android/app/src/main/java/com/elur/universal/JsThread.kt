package com.elur.universal

import android.os.Handler
import android.os.HandlerThread

/**
 * ADR-0026: hilo dedicado que posee el runtime JS (QuickJS-ng o Hermes). Todas las entradas JNI se
 * serializan aquí — el hilo main nunca ejecuta JS. Los callbacks C++→Kotlin postean la aplicación
 * de ops de vuelta a main. Solo un engine está activo por sesión (extra "engine" del intent); ambos
 * comparten este hilo.
 *
 * V13 — el hilo es PERMANENTE (vive con el proceso): la sesión JS muere y renace, el hilo no.
 * Motivo: los globals nativos (g_ctx/g_runtime) son únicos por .so — si quit() matara el hilo y un
 * post posterior lo recreara, el nativeDestroy encolado en el hilo moribundo podría correr en
 * paralelo con trabajo de la sesión nueva en el hilo nuevo → dos hilos dentro del mismo runtime =
 * SIGSEGV (reproducido: restart engine→asset seguidos). Con un único hilo, destroy → init → trabajo
 * quedan FIFO estrictos y los guards nativos (`if (!g_runtime)`) absorben lo tardío. `generation`
 * sigue identificando la sesión para estampar y descartar trabajo async. `quit(onClosed)` corre la
 * confirmación tras el último bloque pendiente — cierre confirmado en el hilo correcto.
 */
object JsThread {
    private val thread = HandlerThread("elur-js").apply { start() }
    private val handler = Handler(thread.looper)

    /** Generación de sesión — aumenta en cada quit. */
    @Volatile
    var generation = 0
        private set

    private val coalescedBlocks = java.util.concurrent.ConcurrentHashMap<String, () -> Unit>()
    private val coalescedQueued = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    /**
     * R4.1/ADR-0084 — profundidad de la cola UI→JS: trabajo posteado no iniciado aún en este hilo.
     * El máximo se reinicia por sesión en beginSession (ElurMetrics lo exporta en el dump).
     */
    private val pendingDepth = java.util.concurrent.atomic.AtomicInteger(0)
    val queueDepth: Int
        get() = pendingDepth.get()

    @Volatile
    var queueDepthMax = 0
        private set

    private fun trackEnqueue() {
        val d = pendingDepth.incrementAndGet()
        if (d > queueDepthMax) queueDepthMax = d
    }

    /** ADR-0134 — bloque diferido en el looper JS, cancelable por token;
     *  descartado si la sesión cambió de generación entretanto. */
    fun postDelayed(token: Any, delayMs: Long, block: () -> Unit) {
        val gen = generation
        handler.postAtTime(
            { if (gen == generation) block() },
            token,
            android.os.SystemClock.uptimeMillis() + delayMs
        )
    }

    fun cancel(token: Any) = handler.removeCallbacksAndMessages(token)

    fun post(block: () -> Unit) {
        trackEnqueue()
        handler.post {
            pendingDepth.decrementAndGet()
            block()
        }
    }

    /**
     * Igual que post pero el bloque conoce su generación y puede auto-descartarse: `postStamped {
     * gen -> if (gen != generation) … }`.
     */
    fun postStamped(block: (Int) -> Unit) {
        val gen = generation
        trackEnqueue()
        handler.post {
            pendingDepth.decrementAndGet()
            block(gen)
        }
    }

    /**
     * Eventos continuos latest-wins (scroll, drag, seek): mientras haya una entrega pendiente para
     * la misma clave, solo se reemplaza el bloque — el JS recibe el estado final, no la historia
     * completa. Sin esto un scroll rápido encola cientos de onScroll y el árbol va segundos por
     * detrás del dedo (ventana virtualizada montada en posiciones ya rebasadas).
     */
    fun postCoalesced(key: String, block: () -> Unit) {
        coalescedBlocks[key] = block
        if (coalescedQueued.add(key)) {
            trackEnqueue()
            handler.post {
                pendingDepth.decrementAndGet()
                coalescedQueued.remove(key)
                coalescedBlocks.remove(key)?.invoke()
            }
        }
    }

    /**
     * Nueva sesión = nueva época, igual que quit() pero desde el lado del nacimiento: dos
     * MainActivity pueden coexistir (una segunda task deja la vieja viva sin onDestroy) y su
     * trabajo estampado en vuelo no debe entrar al runtime de la sesión nueva. Los coalesced
     * pendientes se descartan igual — invocarían handlers sobre el runtime nuevo.
     */
    fun beginSession(): Int {
        val gen: Int
        synchronized(this) { gen = ++generation }
        coalescedBlocks.clear()
        coalescedQueued.clear()
        return gen
    }

    /**
     * Frontera de sesión: `generation++` es SÍNCRONO (el trabajo estampado con la generación vieja
     * puede descartarse) y `onClosed` corre posteado detrás del trabajo pendiente — p.ej. detrás de
     * `nativeDestroy` — confirmación ordenada en el único hilo. Las entradas JNI posteadas después
     * quedan detrás en la misma cola y los guards nativos las descartan sobre runtime ya muerto.
     */
    fun quit(onClosed: (() -> Unit)? = null) {
        synchronized(this) { generation++ }
        coalescedBlocks.clear()
        coalescedQueued.clear()
        trackEnqueue()
        handler.post {
            pendingDepth.decrementAndGet()
            onClosed?.invoke()
        }
    }
}
