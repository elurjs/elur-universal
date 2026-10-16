package com.elur.universal

import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.URL
import org.json.JSONObject

// Módulo nativo "http" (ADR-0184 §consumidor): transporte del cliente
// SDUI — el motor embebido no tiene fetch; la petición corre en la cola
// "worker" del registry y responde por reply.ok/err.
//
// Comando "request" — httpModuleDef (src/sdui/httpModule.ts):
//   input  { method, url, headers?, body?, allow?, allowPrivate? } —
//          headers es objeto JSON plano; body texto ya serializado.
//          `allow` es la lista de egreso `host[:port]` (sin esquema) que
//          declara el transporte del cliente; `allowPrivate` permite
//          destinos en rangos reservados (default: denegado en saltos).
//   output { status, body, finalUrl } — status real (0 = sin respuesta
//          no llega aquí: eso es reply.err "network"); body crudo
//          (errorStream en 4xx/5xx — el status viaja igual, la política
//          es del cliente); finalUrl = URL tras el último salto.
//   Límites: 10 s connect+read por salto; body de respuesta acotado a
//   4 MiB — más grande → err "body_too_large", nunca OOM en el worker.
//
// ADR-0188 §egreso — redirects NO son automáticos
// (instanceFollowRedirects=false): un 302 a otro host evadía la
// allowlist del transporte, que solo veía la URL inicial. Cada salto
// re-chequea el destino:
//   · esquema http(s) solamente (file:/ftp:/jar: no saltan);
//   · `allow` declarado → todo salto (incluido el inicial) debe estar
//     en la lista — la declaración explícita gana al chequeo de
//     rangos (un host declarado puede ser privado, p.ej. 10.0.2.2);
//   · `allow` ausente → en TODO salto el destino se resuelve por DNS
//     (InetAddress.getAllByName) y se deniega si cualquier IP es
//     loopback/any-local/link-local/site-local/multicast — el chequeo
//     es sobre la IP conectada, no sobre el nombre (DNS rebinding);
//     sin allow no hay destino privado implícito (SSRF de primer hop).
//   · `allowPrivate:true` desactiva el chequeo de rangos — escape
//     declarado, nunca implícito.
// Violación → err "egress_denied"; más de 5 saltos → "too_many_redirects".
class ElurHttpModule : ElurModule {
    override val name = "http"

    override fun threading(command: String): String = if (command == "request") "worker" else "main"

    override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
        when (command) {
            "request" -> {
                val a = JSONObject(argsJson)
                val allow =
                        a.optJSONArray("allow")?.let { j ->
                            (0 until j.length()).map { j.optString(it) }
                        }
                doRequest(
                        a.optString("method", "GET"),
                        a.optString("url"),
                        a.optJSONObject("headers"),
                        if (a.isNull("body")) null else a.optString("body"),
                        allow,
                        a.optBoolean("allowPrivate", false),
                        reply,
                )
            }
            else -> reply.err("unknown_command", "comando desconocido: $command")
        }
    }

    private class EgressDenied(msg: String) : Exception(msg)

    private fun doRequest(
            method: String,
            url: String,
            headers: JSONObject?,
            body: String?,
            allow: List<String>?,
            allowPrivate: Boolean,
            reply: ModuleReply,
    ) {
        if (url.isEmpty()) {
            reply.err("bad_request", "url vacía")
            return
        }
        var current = url
        var currentMethod = method.uppercase()
        var currentBody = body
        var hops = 0
        try {
            while (true) {
                checkEgress(current, allow, allowPrivate)
                val conn = URL(current).openConnection() as HttpURLConnection
                try {
                    conn.instanceFollowRedirects = false
                    conn.requestMethod = currentMethod
                    conn.connectTimeout = TIMEOUT_MS
                    conn.readTimeout = TIMEOUT_MS
                    if (headers != null) {
                        for (k in headers.keys()) {
                            conn.setRequestProperty(k, headers.optString(k))
                        }
                    }
                    if (currentBody != null) {
                        conn.doOutput = true
                        if (!headers?.has("content-type").let { it == true }) {
                            conn.setRequestProperty("content-type", "application/json")
                        }
                        conn.outputStream.use { it.write(currentBody.toByteArray(Charsets.UTF_8)) }
                    }
                    val status = conn.responseCode
                    val location = conn.getHeaderField("Location")
                    if (status in REDIRECT_CODES && !location.isNullOrEmpty()) {
                        hops++
                        if (hops > MAX_REDIRECTS) {
                            reply.err(
                                    "too_many_redirects",
                                    "más de $MAX_REDIRECTS saltos",
                            )
                            return
                        }
                        // 303 → GET siempre; 301/302 → GET salvo GET/HEAD
                        // (semántica de navegador); 307/308 conservan
                        // método y body.
                        if (status == 303 ||
                                        ((status == 301 || status == 302) &&
                                                currentMethod != "GET" &&
                                                currentMethod != "HEAD")
                        ) {
                            currentMethod = "GET"
                            currentBody = null
                        }
                        // Location relativo resuelve contra la URL del salto.
                        current = URL(URL(current), location).toExternalForm()
                        continue
                    }
                    val stream = if (status >= 400) conn.errorStream else conn.inputStream
                    val text =
                            stream?.let { s ->
                                val bytes = s.readBytes()
                                if (bytes.size > MAX_BODY) {
                                    reply.err(
                                            "body_too_large",
                                            "${bytes.size} > $MAX_BODY bytes",
                                    )
                                    conn.disconnect()
                                    return
                                }
                                String(bytes, Charsets.UTF_8)
                            }
                                    ?: ""
                    reply.ok(
                            JSONObject()
                                    .put("status", status)
                                    .put("body", text)
                                    .put("finalUrl", current)
                                    .toString()
                    )
                    return
                } finally {
                    conn.disconnect()
                }
            }
        } catch (e: EgressDenied) {
            reply.err("egress_denied", e.message ?: "egreso denegado")
        } catch (e: Exception) {
            reply.err("network", "${e.javaClass.simpleName}: ${e.message}")
        }
    }

    /** Re-chequeo por salto — el destino del 30x no hereda la confianza del origen. */
    private fun checkEgress(
            url: String,
            allow: List<String>?,
            allowPrivate: Boolean,
    ) {
        val u =
                try {
                    URL(url)
                } catch (e: Exception) {
                    throw EgressDenied("url no parseable: $url")
                }
        val proto = u.protocol.lowercase()
        if (proto != "http" && proto != "https") {
            throw EgressDenied("esquema no http(s): $proto")
        }
        val host = u.host?.takeIf { it.isNotEmpty() } ?: throw EgressDenied("url sin host: $url")
        val authority = if (u.port >= 0) "$host:${u.port}" else host
        if (allow != null) {
            if (allow.none {
                        it.equals(authority, ignoreCase = true) ||
                                it.equals(host, ignoreCase = true)
                    }
            ) {
                throw EgressDenied("host fuera de la allowlist de egreso: $authority")
            }
            return // declaración explícita — gana al chequeo de rangos
        }
        if (!allowPrivate) {
            for (a in InetAddress.getAllByName(host)) {
                if (a.isAnyLocalAddress ||
                                a.isLoopbackAddress ||
                                a.isLinkLocalAddress ||
                                a.isSiteLocalAddress ||
                                a.isMulticastAddress
                ) {
                    throw EgressDenied(
                            "redirect a dirección reservada: " + "$host → ${a.hostAddress}"
                    )
                }
            }
        }
    }

    companion object {
        private const val TIMEOUT_MS = 10_000
        private const val MAX_BODY = 4 * 1024 * 1024
        private const val MAX_REDIRECTS = 5
        private val REDIRECT_CODES = setOf(301, 302, 303, 307, 308)
    }
}
