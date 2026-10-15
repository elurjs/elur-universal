package com.elur.universal

import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

// Módulo nativo "http" (ADR-0184 §consumidor): transporte del cliente
// SDUI — el motor embebido no tiene fetch; la petición corre en la cola
// "worker" del registry y responde por reply.ok/err.
//
// Comando "request" — httpModuleDef (src/sdui/httpModule.ts):
//   input  { method, url, headers?, body? } — headers es objeto JSON
//          plano; body texto ya serializado.
//   output { status, body } — status real (0 = sin respuesta no llega
//          aquí: eso es reply.err "network"); body crudo (errorStream
//          en 4xx/5xx — el status viaja igual, la política es del
//          cliente).
//   Límites: 10 s connect+read; body de respuesta acotado a 4 MiB —
//   más grande → err "body_too_large", nunca OOM en el worker.
class ElurHttpModule : ElurModule {
    override val name = "http"

    override fun threading(command: String): String =
            if (command == "request") "worker" else "main"

    override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
        when (command) {
            "request" -> {
                val a = JSONObject(argsJson)
                doRequest(
                        a.optString("method", "GET"),
                        a.optString("url"),
                        a.optJSONObject("headers"),
                        if (a.isNull("body")) null else a.optString("body"),
                        reply,
                )
            }
            else -> reply.err("unknown_command", "comando desconocido: $command")
        }
    }

    private fun doRequest(
            method: String,
            url: String,
            headers: JSONObject?,
            body: String?,
            reply: ModuleReply,
    ) {
        if (url.isEmpty()) {
            reply.err("bad_request", "url vacía")
            return
        }
        var conn: HttpURLConnection? = null
        try {
            conn = URL(url).openConnection() as HttpURLConnection
            conn.requestMethod = method.uppercase()
            conn.connectTimeout = TIMEOUT_MS
            conn.readTimeout = TIMEOUT_MS
            if (headers != null) {
                for (k in headers.keys()) {
                    conn.setRequestProperty(k, headers.optString(k))
                }
            }
            if (body != null) {
                conn.doOutput = true
                if (!headers?.has("content-type").let { it == true }) {
                    conn.setRequestProperty("content-type", "application/json")
                }
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val status = conn.responseCode
            val stream =
                    if (status >= 400) conn.errorStream else conn.inputStream
            val text =
                    stream?.let { s ->
                        val bytes = s.readBytes()
                        if (bytes.size > MAX_BODY) {
                            reply.err("body_too_large", "${bytes.size} > $MAX_BODY bytes")
                            conn.disconnect()
                            return
                        }
                        String(bytes, Charsets.UTF_8)
                    }
                            ?: ""
            reply.ok(JSONObject().put("status", status).put("body", text).toString())
        } catch (e: Exception) {
            reply.err("network", "${e.javaClass.simpleName}: ${e.message}")
        } finally {
            conn?.disconnect()
        }
    }

    companion object {
        private const val TIMEOUT_MS = 10_000
        private const val MAX_BODY = 4 * 1024 * 1024
    }
}
