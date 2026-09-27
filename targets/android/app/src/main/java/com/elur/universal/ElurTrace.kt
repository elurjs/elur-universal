package com.elur.universal

/** Flag de traza on-device — extra `trace` del intent (verificación DoD:
 *  un tap físico debe ser trazable de extremo a extremo:
 *  touch → click → handler JS → commit → adapter). Apagada no emite
 *  nada; encendida emite líneas `[trace]` por hop en logcat. */
object ElurTrace {
    @JvmField var enabled = false
}
