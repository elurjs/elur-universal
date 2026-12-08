package com.elurjs.microphone

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import com.elur.universal.ElurModule
import com.elur.universal.ElurPermissionGate
import com.elur.universal.ModuleReply
import org.json.JSONObject
import java.io.File

/**
 * Binding Android del módulo opcional `microphone` (`@elurjs/microphone`).
 * Graba audio real con `android.media.MediaRecorder` (MPEG-4 / AAC `.m4a` en `cacheDir`),
 * pasando por `ElurPermissionGate` (`RECORD_AUDIO`). Soporta `isAvailable`, `start`, `stop`,
 * `record` (grabación acotada en un paso) y `status` (con amplitud en tiempo real).
 */
class ElurMicrophoneModule(private val activity: Activity) : ElurModule {
    override val name: String = "microphone"

    override val permissions = mapOf("microphone" to Manifest.permission.RECORD_AUDIO)

    private val mainHandler = Handler(Looper.getMainLooper())
    @Volatile private var recorder: MediaRecorder? = null
    private var outputFile: File? = null
    @Volatile private var startedAtMs: Long = 0L
    private var pendingAutoStop: Runnable? = null
    private var pendingRecordReply: ModuleReply? = null

    override fun onSessionEnd() {
        mainHandler.post { stopSilently() }
    }

    private fun createRecorder(): MediaRecorder {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            MediaRecorder(activity)
        } else {
            @Suppress("DEPRECATION")
            MediaRecorder()
        }
    }

    private fun startInternal(sampleRate: Int, maxDurationMs: Int): Pair<File, Long> {
        stopSilently()
        val file = File(activity.cacheDir, "elur-mic-${System.currentTimeMillis()}.m4a")
        val rec = createRecorder().apply {
            setAudioSource(MediaRecorder.AudioSource.MIC)
            setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            setAudioEncodingBitRate(96_000)
            setAudioSamplingRate(sampleRate.coerceIn(8_000, 48_000))
            if (maxDurationMs > 0) {
                setMaxDuration(maxDurationMs)
            }
            setOutputFile(file.absolutePath)
            prepare()
            start()
        }
        val now = System.currentTimeMillis()
        recorder = rec
        outputFile = file
        startedAtMs = now
        return file to now
    }

    private fun stopSilently() {
        pendingAutoStop?.let { mainHandler.removeCallbacks(it) }
        pendingAutoStop = null
        pendingRecordReply?.let { r ->
            pendingRecordReply = null
            r.ok("{\"recording\":false,\"canceled\":true}")
        }
        val rec = recorder
        recorder = null
        if (rec != null) {
            runCatching { rec.stop() }
            runCatching { rec.release() }
        }
    }

    private fun finalizeRecording(includeBase64: Boolean, maxBytes: Int, cancelPendingReply: Boolean = true): JSONObject {
        val rec = recorder
        val file = outputFile
        val startTs = startedAtMs
        pendingAutoStop?.let { mainHandler.removeCallbacks(it) }
        pendingAutoStop = null
        if (cancelPendingReply) {
            pendingRecordReply?.let { r ->
                pendingRecordReply = null
                r.ok("{\"recording\":false,\"canceled\":true}")
            }
        }
        recorder = null
        outputFile = null
        startedAtMs = 0L

        if (rec == null || file == null) {
            return JSONObject().put("recording", false).put("canceled", true)
        }
        runCatching { rec.stop() }
        runCatching { rec.release() }
        val durationMs = (System.currentTimeMillis() - startTs).coerceAtLeast(0L)
        if (!file.exists() || file.length() == 0L) {
            return JSONObject().put("recording", false).put("canceled", true)
        }
        val size = file.length()
        val out = JSONObject()
            .put("recording", false)
            .put("canceled", false)
            .put("mimeType", "audio/mp4")
            .put("durationMs", durationMs)
            .put("size", size)
            .put("uri", Uri.fromFile(file).toString())
        if (includeBase64 && size <= maxBytes) {
            runCatching {
                val bytes = file.readBytes()
                out.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
            }
        }
        return out
    }

    override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
        try {
            val args = if (argsJson.isBlank()) JSONObject() else JSONObject(argsJson)
            when (command) {
                "isAvailable" -> {
                    val hasMic = activity.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)
                    reply.ok(JSONObject().put("available", hasMic).toString())
                }

                "status" -> {
                    val rec = recorder
                    val isRec = rec != null
                    val durationMs = if (isRec) (System.currentTimeMillis() - startedAtMs).coerceAtLeast(0L) else 0L
                    val amp = if (isRec) {
                        runCatching { (rec!!.maxAmplitude.toDouble() / 32767.0).coerceIn(0.0, 1.0) }.getOrDefault(0.0)
                    } else 0.0
                    reply.ok(
                        JSONObject()
                            .put("recording", isRec)
                            .put("durationMs", durationMs)
                            .put("amplitude", amp)
                            .toString(),
                    )
                }

                "start" -> {
                    val sampleRate = args.optInt("sampleRate", 44_100)
                    val maxDurationMs = args.optInt("maxDurationMs", 60_000).coerceIn(1_000, 300_000)
                    activity.runOnUiThread {
                        ElurPermissionGate.ensure(activity, Manifest.permission.RECORD_AUDIO) { granted ->
                            if (!granted) {
                                reply.err("permission_denied", "RECORD_AUDIO denegado por el usuario")
                                return@ensure
                            }
                            runCatching { startInternal(sampleRate, maxDurationMs) }
                                .onSuccess { (file, ts) ->
                                    reply.ok(
                                        JSONObject()
                                            .put("recording", true)
                                            .put("startedAt", ts)
                                            .put("uri", Uri.fromFile(file).toString())
                                            .toString(),
                                    )
                                }
                                .onFailure { err ->
                                    reply.err("internal", err.message ?: "error iniciando grabación")
                                }
                        }
                    }
                }

                "stop" -> {
                    val includeBase64 = args.optBoolean("includeBase64", true)
                    val maxBytes = args.optInt("maxBytes", 10 * 1024 * 1024).coerceIn(1024, 25 * 1024 * 1024)
                    activity.runOnUiThread {
                        reply.ok(finalizeRecording(includeBase64, maxBytes).toString())
                    }
                }

                "record" -> {
                    val durationMs = args.optInt("durationMs", 3_000).coerceIn(500, 120_000)
                    val sampleRate = args.optInt("sampleRate", 44_100)
                    val includeBase64 = args.optBoolean("includeBase64", true)
                    val maxBytes = args.optInt("maxBytes", 10 * 1024 * 1024).coerceIn(1024, 25 * 1024 * 1024)
                    activity.runOnUiThread {
                        ElurPermissionGate.ensure(activity, Manifest.permission.RECORD_AUDIO) { granted ->
                            if (!granted) {
                                reply.err("permission_denied", "RECORD_AUDIO denegado por el usuario")
                                return@ensure
                            }
                            runCatching { startInternal(sampleRate, durationMs + 5_000) }
                                .onSuccess {
                                    pendingRecordReply = reply
                                    val stopper = Runnable {
                                        val pending = pendingRecordReply
                                        pendingRecordReply = null
                                        val res = finalizeRecording(includeBase64, maxBytes, cancelPendingReply = false)
                                        pending?.ok(res.toString())
                                    }
                                    pendingAutoStop = stopper
                                    mainHandler.postDelayed(stopper, durationMs.toLong())
                                }
                                .onFailure { err ->
                                    reply.err("internal", err.message ?: "error grabando audio")
                                }
                        }
                    }
                }

                else -> reply.err("unsupported", "comando microphone desconocido: $command")
            }
        } catch (t: Throwable) {
            reply.err("internal", t.message ?: "error en microphone")
        }
    }
}
