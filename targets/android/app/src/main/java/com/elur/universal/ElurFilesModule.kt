package com.elur.universal

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicReference

/**
 * ADR-0242 — módulo nativo Android `files` (`files.pick`) para selección de
 * documentos e imágenes vía Storage Access Framework (`ACTION_OPEN_DOCUMENT`),
 * sin exigir permisos de almacenamiento amplios (`READ_EXTERNAL_STORAGE`).
 */
class ElurFilesModule(private val activity: Activity) : ElurModule {
    override val name: String = "files"

    private data class PendingPick(
        val includeBase64: Boolean,
        val maxBytes: Int,
        val reply: ModuleReply,
    )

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
            val includeBase64 = args.optBoolean("includeBase64", true)
            val maxBytes = args.optInt("maxBytes", 10 * 1024 * 1024).coerceIn(1024, 25 * 1024 * 1024)

            pending.getAndSet(PendingPick(includeBase64, maxBytes, reply))?.let { prev ->
                prev.reply.ok("{\"canceled\":true,\"files\":[]}")
            }

            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = if (mimes.size == 1) mimes[0] else "*/*"
                if (mimes.size > 1) {
                    putExtra(Intent.EXTRA_MIME_TYPES, mimes.toTypedArray())
                }
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
            }
            @Suppress("DEPRECATION")
            activity.startActivityForResult(intent, REQUEST_CODE_PICK_FILES)
        } catch (t: Throwable) {
            pending.set(null)
            reply.err("internal", t.message ?: "error abriendo selector de archivos")
        }
    }

    companion object {
        const val REQUEST_CODE_PICK_FILES = 0xE10F
        private val pending = AtomicReference<PendingPick?>(null)

        fun handleActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?): Boolean {
            if (requestCode != REQUEST_CODE_PICK_FILES) return false
            val cur = pending.getAndSet(null) ?: return true
            if (resultCode != Activity.RESULT_OK || data == null) {
                cur.reply.ok("{\"canceled\":true,\"files\":[]}")
                return true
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
                if (cur.includeBase64) {
                    try {
                        cr.openInputStream(uri)?.use { inp ->
                            val bytes = inp.readBytes()
                            if (bytes.size <= cur.maxBytes) {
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
            cur.reply.ok(out.toString())
            return true
        }
    }
}
