package com.elur.universal

/**
 * Flag de traza on-device — extra `trace` del intent (verificación DoD: un tap físico debe ser
 * trazable de extremo a extremo: touch → click → handler JS → commit → adapter). Apagada no emite
 * nada; encendida emite líneas `[trace]` por hop en logcat y el volcado `[rect]` tras cada commit
 * aplicado (paridad geométrica, docs §3.16).
 */
object ElurTrace {
    @JvmField var enabled = false

    /**
     * Reloj determinista para la paridad geométrica — extra `now` del intent (`-e now <ms>`).
     * Expuesto a JS como `ElurBridge.debugNow()`; `clock()` lo consulta en nowMs(). `-1` = reloj
     * real.
     */
    @JvmField var debugNowMs: Long = -1

    /**
     * Aviso strict de scroll-view (docs §3.16): ids ya reportados para no repetir el Log.w en cada
     * layout.
     */
    @JvmField val scrollWarned = java.util.HashSet<Int>()
}
