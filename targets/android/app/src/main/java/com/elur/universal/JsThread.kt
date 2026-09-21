package com.elur.universal

import android.os.Handler
import android.os.HandlerThread

/**
 * ADR-0026: hilo dedicado que posee el runtime JS (QuickJS-ng o Hermes). Todas las entradas JNI se
 * serializan aquí — el hilo main nunca ejecuta JS. Los callbacks C++→Kotlin postean la aplicación
 * de ops de vuelta a main. Solo un engine está activo por sesión (extra "engine" del intent); ambos
 * comparten este hilo.
 *
 * V13 — ciclo de vida de sesión: `quit()` declara el cierre SÍNCRONAMENTE (running=false bajo lock)
 * — un post posterior al quit nunca se encola en el hilo moribundo; el quit físico del looper sigue
 * posteado detrás del trabajo pendiente (p.ej. nativeDestroy). `generation` identifica la sesión:
 * el caller puede estamparla en trabajo async y descartarlo si cambió. `quit(onClosed)` corre la
 * confirmación EN el hilo JS tras el último bloque — cierre confirmado en el hilo correcto.
 */
object JsThread {
    private var thread = HandlerThread("elur-js").apply { start() }
    private var handler = Handler(thread.looper)
    private var running = true

    /** Generación de sesión — aumenta en cada quit. */
    @Volatile
    var generation = 0
        private set

    private val coalescedBlocks = java.util.concurrent.ConcurrentHashMap<String, () -> Unit>()
    private val coalescedQueued = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    @Synchronized
    private fun liveHandler(): Handler {
        if (!running) {
            thread = HandlerThread("elur-js").apply { start() }
            handler = Handler(thread.looper)
            running = true
        }
        return handler
    }

    fun post(block: () -> Unit) {
        liveHandler().post(block)
    }

    /**
     * Igual que post pero el bloque conoce su generación y puede auto-descartarse: `postStamped {
     * gen -> if (gen != generation) … }`.
     */
    fun postStamped(block: (Int) -> Unit) {
        val h = liveHandler()
        val gen = generation
        h.post { block(gen) }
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
            liveHandler().post {
                coalescedQueued.remove(key)
                coalescedBlocks.remove(key)?.invoke()
            }
        }
    }

    /**
     * Declara el cierre de la sesión actual: `running=false` es SÍNCRONO (los post siguientes
     * recrean el hilo — nunca se encolan en el moribundo) y la generación avanza. El quit del
     * looper y `onClosed` se postean detrás del trabajo pendiente — corren EN el hilo JS, último
     * acto de la sesión.
     */
    fun quit(onClosed: (() -> Unit)? = null) {
        val dead: Handler
        val deadThread: HandlerThread
        synchronized(this) {
            running = false
            generation++
            dead = handler
            deadThread = thread
        }
        coalescedBlocks.clear()
        coalescedQueued.clear()
        dead.post {
            onClosed?.invoke()
            // El hilo a cerrar es el capturado — `thread` puede haberse
            // reasignado ya por un post de la sesión siguiente.
            deadThread.quitSafely()
        }
    }
}
