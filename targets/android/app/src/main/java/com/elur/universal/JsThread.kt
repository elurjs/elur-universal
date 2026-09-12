package com.elur.universal

import android.os.Handler
import android.os.HandlerThread

/**
 * ADR-0026: hilo dedicado que posee el runtime JS (QuickJS-ng o Hermes).
 * Todas las entradas JNI se serializan aquí — el hilo main nunca ejecuta
 * JS. Los callbacks C++→Kotlin postean la aplicación de ops de vuelta a
 * main. Solo un engine está activo por sesión (extra "engine" del intent);
 * ambos comparten este hilo. `quit` se llama tras postear destroy —
 * re-init en el mismo proceso no está soportado.
 */
object JsThread {
    private val thread = HandlerThread("elur-js").apply { start() }
    private val handler = Handler(thread.looper)

    fun post(block: () -> Unit) {
        handler.post(block)
    }

    fun quit() {
        thread.quitSafely()
    }
}
