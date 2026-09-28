package com.elur.universal

import android.app.Activity
import android.content.pm.PackageManager

/**
 * Gate de permisos runtime (ADR-0076 §8, error `permission_denied`):
 * un módulo con PermissionDecl `required` pide vía ensure() — la
 * Activity del host enruta onRequestPermissionsResult a dispatch()
 * y la continuación del comando corre donde el diálogo lo dejó.
 * Sin androidx: APIs de framework (API 23+).
 * Un pending por requestCode; códigos del bloque 7000+ no colisionan
 * con usos propios del host.
 */
object ElurPermissionGate {
    private val pending = HashMap<Int, (Boolean) -> Unit>()
    private var seq = 0

    /** Ejecuta `cont` ahora si ya está concedido; si no, pide y continúa al resultado. */
    fun ensure(activity: Activity, permission: String, cont: (Boolean) -> Unit) {
        if (activity.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) {
            cont(true)
            return
        }
        val code = 7000 + (++seq)
        pending[code] = cont
        activity.requestPermissions(arrayOf(permission), code)
    }

    /** La Activity lo invoca desde onRequestPermissionsResult; true = era nuestro. */
    fun dispatch(requestCode: Int, grantResults: IntArray): Boolean {
        val cont = pending.remove(requestCode) ?: return false
        cont(grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED)
        return true
    }
}
