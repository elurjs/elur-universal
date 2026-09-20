package com.elur.universal

import android.os.Handler
import android.os.HandlerThread

/**
 * ADR-0026: hilo dedicado que posee el runtime JS (QuickJS-ng o Hermes). Todas las entradas JNI se
 * serializan aquí — el hilo main nunca ejecuta JS. Los callbacks C++→Kotlin postean la aplicación
 * de ops de vuelta a main. Solo un engine está activo por sesión (extra "engine" del intent); ambos
 * comparten este hilo.
 *
 * `quit` postea el cierre DETRÁS de cualquier trabajo pendiente (p.ej. nativeDestroy) — así un
 * re-init en el mismo proceso (singleTop, relaunch con otro appAsset) recrea el hilo sin correr en
 * paralelo con el destroy previo.
 */
object JsThread {
    private var thread = HandlerThread("elur-js").apply { start() }
    private var handler = Handler(thread.looper)
    private var running = true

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

    fun quit() {
        handler.post {
            synchronized(this) {
                running = false
                thread.quitSafely()
            }
        }
    }
}
