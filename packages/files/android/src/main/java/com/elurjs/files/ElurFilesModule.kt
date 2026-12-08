package com.elurjs.files

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import com.elur.universal.ElurActivityResultGate
import com.elur.universal.ElurModule
import com.elur.universal.ElurPermissionGate
import com.elur.universal.ModuleReply
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream

/**
 * ADR-0242 — binding Android del módulo opcional `files` (`@elurjs/files`).
 * Selector de documentos e imágenes vía Storage Access Framework (`ACTION_OPEN_DOCUMENT`)
 * sobre `ElurActivityResultGate`, sin acoplarse a `MainActivity` ni exigir permisos
 * amplios de almacenamiento (`READ_EXTERNAL_STORAGE`).
 */
class ElurFilesModule(private val activity: Activity) : ElurModule {
    override val name: String = "files"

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

    override fun onCommand(id: Int, command: String, argsJson: String, reply: ModuleReply) {
        if (command != "pick") {
            reply.err("unsupported", "comando files desconocido: $command")
            return
        }
        try {
            val args = if (argsJson.isBlank()) JSONObject() else JSONObject(argsJson)
            val acceptArr = args.optJSONArray("accept")
            val mimes = mutableListOf<String>()
            if (acceptArr != null) {
                for (i in 0 until acceptArr.length()) {
                    val m = acceptArr.optString(i, "").trim()
                    if (m.isNotEmpty()) mimes.add(m)
                }
            }
            val multiple = args.optBoolean("multiple", false)
            val source = args.optString("source", "files").trim().lowercase()
            val includeBase64 = args.optBoolean("includeBase64", true)
            val maxBytes = args.optInt("maxBytes", 10 * 1024 * 1024).coerceIn(1024, 25 * 1024 * 1024)

            if (source == "camera") {
                activity.runOnUiThread {
                    ElurPermissionGate.ensure(activity, Manifest.permission.CAMERA) { granted ->
                        if (!granted) {
                            reply.err("permission_denied", "CAMERA denegado por el usuario")
                            return@ensure
                        }
                        val camIntent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                        try {
                            ElurActivityResultGate.launch(activity, camIntent) { resultCode, data ->
                                @Suppress("DEPRECATION")
                                val bmp = if (resultCode == Activity.RESULT_OK) data?.extras?.get("data") as? Bitmap else null
                                if (bmp == null) {
                                    reply.ok("{\"canceled\":true,\"files\":[]}")
                                    return@launch
                                }
                                val baos = ByteArrayOutputStream()
                                bmp.compress(Bitmap.CompressFormat.JPEG, 85, baos)
                                val bytes = baos.toByteArray()
                                val obj = JSONObject()
                                    .put("name", "camera-${System.currentTimeMillis()}.jpg")
                                    .put("mimeType", "image/jpeg")
                                    .put("size", bytes.size)
                                    .put("uri", "camera://capture")
                                if (includeBase64 && bytes.size <= maxBytes) {
                                    obj.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                                }
                                val filesJson = JSONArray().put(obj)
                                reply.ok(JSONObject().put("canceled", false).put("files", filesJson).toString())
                            }
                        } catch (_: ActivityNotFoundException) {
                            reply.ok("{\"canceled\":true,\"files\":[]}")
                        }
                    }
                }
                return
            }

            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = if (mimes.size == 1) mimes[0] else "*/*"
                if (mimes.size > 1) {
                    putExtra(Intent.EXTRA_MIME_TYPES, mimes.toTypedArray())
                }
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
            }

            ElurActivityResultGate.launch(activity, intent) { resultCode, data ->
                if (resultCode != Activity.RESULT_OK || data == null) {
                    reply.ok("{\"canceled\":true,\"files\":[]}")
                    return@launch
                }
                val uris = mutableListOf<Uri>()
                val clip = data.clipData
                if (clip != null) {
                    for (i in 0 until clip.itemCount) {
                        clip.getItemAt(i)?.uri?.let { uris.add(it) }
                    }
                } else {
                    data.data?.let { uris.add(it) }
                }
                val filesJson = JSONArray()
                val cr = activity.contentResolver
                for (uri in uris) {
                    var displayName = "file"
                    var size = 0L
                    cr.query(uri, null, null, null, null)?.use { c ->
                        if (c.moveToFirst()) {
                            val nameIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                            if (nameIdx >= 0) displayName = c.getString(nameIdx) ?: displayName
                            val sizeIdx = c.getColumnIndex(OpenableColumns.SIZE)
                            if (sizeIdx >= 0) size = c.getLong(sizeIdx)
                        }
                    }
                    val mime = cr.getType(uri) ?: "application/octet-stream"
                    val obj = JSONObject()
                        .put("name", displayName)
                        .put("mimeType", mime)
                        .put("size", size)
                        .put("uri", uri.toString())
                    if (includeBase64 && (size <= 0L || size <= maxBytes.toLong())) {
                        try {
                            cr.openInputStream(uri)?.use { inp ->
                                val bytes = readBounded(inp, maxBytes)
                                if (bytes != null) {
                                    obj.put("size", bytes.size)
                                    obj.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                                }
                            }
                        } catch (_: Throwable) {
                            // Si no se puede leer stream, devolvemos metadata + uri.
                        }
                    }
                    filesJson.put(obj)
                }
                val out = JSONObject()
                    .put("canceled", filesJson.length() == 0)
                    .put("files", filesJson)
                reply.ok(out.toString())
            }
        } catch (t: Throwable) {
            reply.err("internal", t.message ?: "error abriendo selector de archivos")
        }
    }
}
