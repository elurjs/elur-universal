package com.elurjs.location

import android.app.Activity
import android.content.Context
import android.location.Location
import android.location.LocationManager
import com.elur.universal.ElurModule
import com.elur.universal.ElurPermissionGate
import com.elur.universal.ModuleReply
import org.json.JSONObject

/**
 * Binding Android de @elurjs/location — PermissionDecl `required` materializado: `locate` pasa por
 * ElurPermissionGate (ACCESS_COARSE_LOCATION, dangerous → diálogo del sistema); denegado responde
 * `permission_denied` (§8). Concedido → último fix conocido (NETWORK primero, GPS si existe); sin
 * fix → `unavailable`. Necesita Activity para el request runtime — la app pasa su composición
 * (MainActivity), no un Context aislado.
 */
class ElurLocationModule(private val activity: Activity) : ElurModule {

    companion object {
        private const val PERMISSION = "android.permission.ACCESS_COARSE_LOCATION"
    }

    override val name = "location"

    /**
     * Permiso declarado del def (spec §10.2, ADR-0093): el comando estándar `permission.request`
     * del registry lo consulta aquí — `{id:"coarse-location"} → {granted}`. El flujo interno de
     * `locate` sigue pasando por ElurPermissionGate: preguntar al usar el comando (UX §4.3.5), no
     * al instalar el módulo.
     */
    override val permissions = mapOf("coarse-location" to PERMISSION)

    override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
        if (command != "locate") {
            reply.err("unknown_command", command)
            return
        }
        ElurPermissionGate.ensure(activity, PERMISSION) { granted ->
            if (!granted) {
                reply.err("permission_denied", "ACCESS_COARSE_LOCATION denegado")
                return@ensure
            }
            val lm = activity.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
            val loc: Location? =
                    runCatching {
                                lm?.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
                                        ?: lm?.getLastKnownLocation(LocationManager.GPS_PROVIDER)
                            }
                            .getOrNull()
            if (loc == null) {
                reply.err("unavailable", "sin fix conocido")
            } else {
                reply.ok(
                        JSONObject()
                                .put("lat", loc.latitude)
                                .put("lng", loc.longitude)
                                .put(
                                        "accuracy",
                                        if (loc.hasAccuracy()) loc.accuracy.toDouble()
                                        else JSONObject.NULL,
                                )
                                .toString(),
                )
            }
        }
    }
}
