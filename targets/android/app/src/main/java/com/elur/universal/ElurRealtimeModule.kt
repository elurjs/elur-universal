package com.elur.universal

import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONObject

/**
 * Módulo builtin "realtime" para Android (ADR-0235 §A7): streaming SSE
 * multiplexado en hilo de fondo con `Last-Event-ID` y cancelación cooperativa,
 * eliminando polling en dispositivos móviles.
 */
class ElurRealtimeModule : ElurModule, ElurEventSource {
    override val name = "realtime"

    private var emitFn: ((event: String, dataJson: String, coalesceKey: String?) -> Unit)? = null
    private val seq = AtomicInteger(0)
    private val streams = ConcurrentHashMap<String, StreamTask>()

    private class StreamTask(
        val id: String,
        val stopped: AtomicBoolean = AtomicBoolean(false),
        @Volatile var conn: HttpURLConnection? = null,
    ) {
        fun cancel() {
            stopped.set(true)
            try {
                conn?.disconnect()
            } catch (_: Exception) {
                // Ignorar error al cerrar socket.
            }
        }
    }

    override fun attach(emit: (event: String, dataJson: String, coalesceKey: String?) -> Unit) {
        emitFn = emit
    }

    override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
        val args = try { JSONObject(argsJson) } catch (_: Exception) { JSONObject() }
        when (command) {
            "open" -> {
                val urlStr = args.optString("url", "")
                if (!urlStr.startsWith("http://") && !urlStr.startsWith("https://")) {
                    reply.err("bad_args", "url http(s) requerida")
                    return
                }
                val lastEventId = args.optString("lastEventId", "")
                val streamId = "rt-" + seq.incrementAndGet()
                val task = StreamTask(streamId)
                streams[streamId] = task
                reply.ok(JSONObject().put("streamId", streamId).toString())

                val t = Thread({
                    runSseLoop(task, urlStr, lastEventId)
                }, "elur-realtime-$streamId")
                t.isDaemon = true
                t.start()
            }
            "close" -> {
                val streamId = args.optString("streamId", "")
                streams.remove(streamId)?.cancel()
                reply.ok(JSONObject().put("ok", true).toString())
            }
            else -> reply.err("unknown_command", "comando desconocido: $command")
        }
    }

    override fun onSessionEnd() {
        for ((_, task) in streams) task.cancel()
        streams.clear()
    }

    private fun runSseLoop(task: StreamTask, urlStr: String, lastEventId: String) {
        try {
            val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10_000
                readTimeout = 0 // Streaming persistente.
                setRequestProperty("Accept", "text/event-stream")
                setRequestProperty("Cache-Control", "no-cache")
                if (lastEventId.isNotEmpty()) {
                    setRequestProperty("Last-Event-ID", lastEventId)
                }
            }
            task.conn = conn
            val code = conn.responseCode
            if (code !in 200..299) {
                emitError(task.id, "HTTP $code")
                return
            }
            BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { reader ->
                var evId = ""
                val dataBuf = StringBuilder()
                while (!task.stopped.get()) {
                    val line = reader.readLine() ?: break
                    if (line.isEmpty()) {
                        if (dataBuf.isNotEmpty()) {
                            emitMessage(task.id, evId, dataBuf.toString())
                            dataBuf.setLength(0)
                        }
                    } else if (line.startsWith("id:")) {
                        evId = line.substring(3).trim()
                    } else if (line.startsWith("data:")) {
                        if (dataBuf.isNotEmpty()) dataBuf.append('\n')
                        dataBuf.append(line.substring(5).trimStart())
                    }
                }
            }
        } catch (e: Exception) {
            if (!task.stopped.get()) {
                emitError(task.id, e.message ?: "error de stream SSE")
            }
        } finally {
            streams.remove(task.id)
            emitFn?.invoke("closed", JSONObject().put("streamId", task.id).toString(), null)
        }
    }

    private fun emitMessage(streamId: String, id: String, data: String) {
        val payload = JSONObject()
            .put("streamId", streamId)
            .put("id", id)
            .put("data", data)
            .toString()
        emitFn?.invoke("message", payload, null)
    }

    private fun emitError(streamId: String, message: String) {
        val payload = JSONObject()
            .put("streamId", streamId)
            .put("message", message)
            .toString()
        emitFn?.invoke("error", payload, null)
    }
}
