package com.elurjs.permissions

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.elur.universal.ElurModule
import com.elur.universal.ElurPermissionGate
import com.elur.universal.ModuleReply
import org.json.JSONObject

/**
 * ADR-0242 — binding Android del módulo "permissions" (@elurjs/permissions).
 * Expone `check`, `request` y `openSettings` sobre `ElurPermissionGate` para
 * el catálogo estándar de permisos de Elur Universal (SDUI/A2UI + API programática).
 */
class ElurPermissionsModule(private val activity: Activity) : ElurModule {
    override val name: String = "permissions"

    private val prefs by lazy {
        activity.getSharedPreferences("elur_perm_asked", Context.MODE_PRIVATE)
    }

    private sealed class ResolvedPerm {
        object AlwaysGranted : ResolvedPerm()
        object Unavailable : ResolvedPerm()
        data class Runtime(val androidPermission: String) : ResolvedPerm()
    }

    private fun resolveAndroidPermission(logical: String): ResolvedPerm {
        return when (logical) {
            "location" -> ResolvedPerm.Runtime(Manifest.permission.ACCESS_COARSE_LOCATION)
            "location_precise" -> ResolvedPerm.Runtime(Manifest.permission.ACCESS_FINE_LOCATION)
            "location_background" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ResolvedPerm.Runtime(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
            } else {
                ResolvedPerm.Runtime(Manifest.permission.ACCESS_FINE_LOCATION)
            }
            "camera" -> ResolvedPerm.Runtime(Manifest.permission.CAMERA)
            "microphone" -> ResolvedPerm.Runtime(Manifest.permission.RECORD_AUDIO)
            "notifications" -> if (Build.VERSION.SDK_INT >= 33) {
                ResolvedPerm.Runtime("android.permission.POST_NOTIFICATIONS")
            } else {
                ResolvedPerm.AlwaysGranted
            }
            "photos" -> if (Build.VERSION.SDK_INT >= 33) {
                ResolvedPerm.Runtime("android.permission.READ_MEDIA_IMAGES")
            } else {
                ResolvedPerm.Runtime(Manifest.permission.READ_EXTERNAL_STORAGE)
            }
            "contacts" -> ResolvedPerm.Runtime(Manifest.permission.READ_CONTACTS)
            "calendar" -> ResolvedPerm.Runtime(Manifest.permission.READ_CALENDAR)
            "bluetooth" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                ResolvedPerm.Runtime("android.permission.BLUETOOTH_CONNECT")
            } else {
                ResolvedPerm.Runtime(Manifest.permission.BLUETOOTH)
            }
            else -> if (logical.startsWith("android.permission.")) {
                ResolvedPerm.Runtime(logical)
            } else {
                ResolvedPerm.Unavailable
            }
        }
    }

    private fun checkRuntimeStatus(androidPermission: String): String {
        if (activity.checkSelfPermission(androidPermission) == PackageManager.PERMISSION_GRANTED) {
            return "granted"
        }
        val askedBefore = prefs.getBoolean(androidPermission, false)
        if (!askedBefore) {
            return "prompt"
        }
        val canAskAgain = activity.shouldShowRequestPermissionRationale(androidPermission)
        return if (canAskAgain) "denied" else "permanently_denied"
    }

    override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
        try {
            val args = if (argsJson.isBlank()) JSONObject() else JSONObject(argsJson)
            when (command) {
                "check" -> {
                    val perm = args.optString("permission", "").trim()
                    val status = when (val resolved = resolveAndroidPermission(perm)) {
                        ResolvedPerm.AlwaysGranted -> "granted"
                        ResolvedPerm.Unavailable -> "unavailable"
                        is ResolvedPerm.Runtime -> checkRuntimeStatus(resolved.androidPermission)
                    }
                    reply.ok(JSONObject().put("status", status).toString())
                }
                "request" -> {
                    val perm = args.optString("permission", "").trim()
                    when (val resolved = resolveAndroidPermission(perm)) {
                        ResolvedPerm.AlwaysGranted -> {
                            reply.ok(JSONObject().put("status", "granted").toString())
                        }
                        ResolvedPerm.Unavailable -> {
                            reply.ok(JSONObject().put("status", "unavailable").toString())
                        }
                        is ResolvedPerm.Runtime -> {
                            val androidPerm = resolved.androidPermission
                            if (activity.checkSelfPermission(androidPerm) == PackageManager.PERMISSION_GRANTED) {
                                reply.ok(JSONObject().put("status", "granted").toString())
                                return
                            }
                            activity.runOnUiThread {
                                ElurPermissionGate.ensure(activity, androidPerm) { granted ->
                                    prefs.edit().putBoolean(androidPerm, true).apply()
                                    val status = if (granted) {
                                        "granted"
                                    } else {
                                        val canAskAgain = activity.shouldShowRequestPermissionRationale(androidPerm)
                                        if (canAskAgain) "denied" else "permanently_denied"
                                    }
                                    reply.ok(JSONObject().put("status", status).toString())
                                }
                            }
                        }
                    }
                }
                "openSettings" -> {
                    activity.runOnUiThread {
                        try {
                            val intent = Intent(
                                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.fromParts("package", activity.packageName, null),
                            ).apply {
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            activity.startActivity(intent)
                            reply.ok("{\"opened\":true}")
                        } catch (_: Throwable) {
                            reply.ok("{\"opened\":false}")
                        }
                    }
                }
                else -> reply.err("unsupported", "comando permissions desconocido: $command")
            }
        } catch (t: Throwable) {
            reply.err("internal", t.message ?: "error en permissions")
        }
    }
}
