package com.elur.universal

import android.app.Activity
import android.content.Intent
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * Gate genérico de `startActivityForResult` para módulos de plugins (ADR-0242):
 * espeja `ElurPermissionGate` en el bloque 8000+ para que paquetes opcionales
 * (como `@elurjs/files`) puedan abrir selectores SAF/cámara/escáneres sin
 * acoplarse ni editar `MainActivity`.
 */
object ElurActivityResultGate {
    private val pending = ConcurrentHashMap<Int, (Int, Intent?) -> Unit>()
    private val seq = AtomicInteger(0)

    /** Lanza `intent` en `activity` y enruta `(resultCode, data)` a `onResult`.
     *  Si `startActivityForResult` lanza (ej. `ActivityNotFoundException`), invoca `onError` si se proveyó. */
    @Suppress("DEPRECATION")
    fun launch(
        activity: Activity,
        intent: Intent,
        onError: ((Throwable) -> Unit)? = null,
        onResult: (Int, Intent?) -> Unit,
    ) {
        val code = 8000 + seq.incrementAndGet()
        pending[code] = onResult
        activity.runOnUiThread {
            try {
                activity.startActivityForResult(intent, code)
            } catch (t: Throwable) {
                val cb = pending.remove(code)
                if (onError != null) {
                    onError(t)
                } else {
                    cb?.invoke(Activity.RESULT_CANCELED, null)
                }
            }
        }
    }

    /** `MainActivity.onActivityResult` delega aquí; `true` si el código era nuestro. */
    fun dispatch(requestCode: Int, resultCode: Int, data: Intent?): Boolean {
        val cb = pending.remove(requestCode) ?: return false
        cb(resultCode, data)
        return true
    }
}
