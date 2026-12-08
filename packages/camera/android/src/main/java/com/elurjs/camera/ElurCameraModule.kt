package com.elurjs.camera

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import com.elur.universal.ElurActivityResultGate
import com.elur.universal.ElurModule
import com.elur.universal.ElurPermissionGate
import com.elur.universal.ModuleReply
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Binding Android del módulo opcional `camera` (`@elurjs/camera`).
 * Abre la cámara nativa del SO (`MediaStore.ACTION_IMAGE_CAPTURE` / `ACTION_VIDEO_CAPTURE`)
 * pasando por `ElurPermissionGate` (CAMERA) y `ElurActivityResultGate`, devolviendo la
 * fotografía en JPEG (`base64` + `dataUri`) lista para renderizarse en `<Image>` o subirse.
 */
class ElurCameraModule(private val activity: Activity) : ElurModule {
    override val name: String = "camera"

    override val permissions = mapOf("camera" to Manifest.permission.CAMERA)

    private fun scaleBitmapIfNeeded(bmp: Bitmap, maxDimension: Int): Bitmap {
        if (maxDimension <= 0) return bmp
        val maxSide = max(bmp.width, bmp.height)
        if (maxSide <= maxDimension) return bmp
        val ratio = maxDimension.toFloat() / maxSide.toFloat()
        val nw = max(1, (bmp.width * ratio).roundToInt())
        val nh = max(1, (bmp.height * ratio).roundToInt())
        return Bitmap.createScaledBitmap(bmp, nw, nh, true)
    }

    private fun readBounded(stream: java.io.InputStream, maxBytes: Int): ByteArray? {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (true) {
            val n = stream.read(buf)
            if (n < 0) break
            total += n
            if (total > maxBytes) return null
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }

    override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
        try {
            val args = if (argsJson.isBlank()) JSONObject() else JSONObject(argsJson)
            when (command) {
                "isAvailable" -> {
                    val pm = activity.packageManager
                    val hasAny = pm.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)
                    val hasFront = pm.hasSystemFeature(PackageManager.FEATURE_CAMERA_FRONT)
                    val hasBack = pm.hasSystemFeature(PackageManager.FEATURE_CAMERA)
                    reply.ok(
                        JSONObject()
                            .put("available", hasAny)
                            .put("hasFront", hasFront)
                            .put("hasBack", hasBack)
                            .toString(),
                    )
                }

                "capturePhoto" -> {
                    val facing = args.optString("facing", "back")
                    val quality = args.optInt("quality", 85).coerceIn(10, 100)
                    val maxDimension = args.optInt("maxDimension", 0)
                    val includeBase64 = args.optBoolean("includeBase64", true)

                    activity.runOnUiThread {
                        ElurPermissionGate.ensure(activity, Manifest.permission.CAMERA) { granted ->
                            if (!granted) {
                                reply.err("permission_denied", "CAMERA denegado por el usuario")
                                return@ensure
                            }
                            val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                            if (facing == "front") {
                                intent.putExtra("android.intent.extras.CAMERA_FACING", 1)
                                intent.putExtra("android.intent.extra.USE_FRONT_CAMERA", true)
                            }
                            try {
                                ElurActivityResultGate.launch(activity, intent) { resultCode, data ->
                                    if (resultCode != Activity.RESULT_OK || data == null) {
                                        reply.ok("{\"canceled\":true}")
                                        return@launch
                                    }
                                    @Suppress("DEPRECATION")
                                    val rawBitmap = data.extras?.get("data") as? Bitmap
                                    if (rawBitmap == null) {
                                        reply.ok("{\"canceled\":true}")
                                        return@launch
                                    }
                                    val bitmap = scaleBitmapIfNeeded(rawBitmap, maxDimension)
                                    val baos = ByteArrayOutputStream()
                                    bitmap.compress(Bitmap.CompressFormat.JPEG, quality, baos)
                                    val bytes = baos.toByteArray()
                                    val out = JSONObject()
                                        .put("canceled", false)
                                        .put("mimeType", "image/jpeg")
                                        .put("width", bitmap.width)
                                        .put("height", bitmap.height)
                                        .put("size", bytes.size)
                                    if (includeBase64) {
                                        val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                                        out.put("base64", b64)
                                        out.put("dataUri", "data:image/jpeg;base64,$b64")
                                    }
                                    reply.ok(out.toString())
                                }
                            } catch (err: Throwable) {
                                if (err is ActivityNotFoundException) {
                                    reply.err("unavailable", "No hay aplicación de cámara disponible en el dispositivo")
                                } else {
                                    reply.err("internal", err.message ?: "error lanzando cámara")
                                }
                            }
                        }
                    }
                }

                "captureVideo" -> {
                    val maxDurationSec = args.optInt("maxDurationSec", 30).coerceIn(1, 300)
                    val includeBase64 = args.optBoolean("includeBase64", false)
                    val maxBytes = args.optInt("maxBytes", 15 * 1024 * 1024).coerceIn(1024, 25 * 1024 * 1024)

                    activity.runOnUiThread {
                        ElurPermissionGate.ensure(activity, Manifest.permission.CAMERA) { granted ->
                            if (!granted) {
                                reply.err("permission_denied", "CAMERA denegado por el usuario")
                                return@ensure
                            }
                            val intent = Intent(MediaStore.ACTION_VIDEO_CAPTURE).apply {
                                putExtra(MediaStore.EXTRA_DURATION_LIMIT, maxDurationSec)
                            }
                            try {
                                ElurActivityResultGate.launch(activity, intent) { resultCode, data ->
                                    val uri = if (resultCode == Activity.RESULT_OK) data?.data else null
                                    if (uri == null) {
                                        reply.ok("{\"canceled\":true}")
                                        return@launch
                                    }
                                    val cr = activity.contentResolver
                                    var size = 0L
                                    cr.query(uri, null, null, null, null)?.use { c ->
                                        if (c.moveToFirst()) {
                                            val idx = c.getColumnIndex(OpenableColumns.SIZE)
                                            if (idx >= 0) size = c.getLong(idx)
                                        }
                                    }
                                    val mime = cr.getType(uri) ?: "video/mp4"
                                    val out = JSONObject()
                                        .put("canceled", false)
                                        .put("mimeType", mime)
                                        .put("uri", uri.toString())
                                        .put("size", size)
                                    if (includeBase64 && (size <= 0L || size <= maxBytes.toLong())) {
                                        runCatching {
                                            cr.openInputStream(uri)?.use { inp ->
                                                val bytes = readBounded(inp, maxBytes)
                                                if (bytes != null) {
                                                    out.put("size", bytes.size)
                                                    out.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                                                }
                                            }
                                        }
                                    }
                                    reply.ok(out.toString())
                                }
                            } catch (err: Throwable) {
                                if (err is ActivityNotFoundException) {
                                    reply.err("unavailable", "No hay aplicación de video disponible en el dispositivo")
                                } else {
                                    reply.err("internal", err.message ?: "error lanzando video")
                                }
                            }
                        }
                    }
                }

                else -> reply.err("unsupported", "comando camera desconocido: $command")
            }
        } catch (t: Throwable) {
            reply.err("internal", t.message ?: "error en camera")
        }
    }
}
