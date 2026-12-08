package com.elur.universal

import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.Socket
import java.net.URL
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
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
//     es sobre la IP conectada, no sobre el nombre;
//     sin allow no hay destino privado implícito (SSRF de primer hop).
//   · `allowPrivate:true` desactiva el chequeo de rangos — escape
//     declarado, nunca implícito.
// ADR-0189 §pinning — el DNS se resuelve UNA vez por salto y la
// conexión se fija a la primera IP de ESA respuesta (pinHop): sin pin
// había una ventana TOCTOU — el chequeo validaba la respuesta A1 y
// openConnection resolvía de nuevo pudiendo recibir A2 (rebinding).
// El socket ya no vuelve a consultar DNS; Host header, SNI y la
// verificación del certificado preservan el hostname original.
// Coste declarado: se pierde el fallback multi-IP del stack (antes
// probaba la siguiente IP si la primera moría); una IP pineada caída
// da err "network".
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
                        if (a.isNull("bodyBase64")) null else a.optString("bodyBase64"),
                        allow,
                        a.optBoolean("allowPrivate", false),
                        reply,
                )
            }
            else -> reply.err("unknown_command", "comando desconocido: $command")
        }
    }

    private class EgressDenied(msg: String) : Exception(msg)

    private fun originOf(url: String): String {
        return try {
            val u = URL(url)
            val p = if (u.port >= 0) u.port else u.defaultPort
            "${u.protocol.lowercase()}://${u.host.lowercase()}:$p"
        } catch (_: Exception) {
            ""
        }
    }

    private fun readBounded(stream: java.io.InputStream, maxBytes: Int): ByteArray? {
        val out = java.io.ByteArrayOutputStream()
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

    private fun doRequest(
            method: String,
            url: String,
            headers: JSONObject?,
            body: String?,
            bodyBase64: String?,
            allow: List<String>?,
            allowPrivate: Boolean,
            reply: ModuleReply,
    ) {
        if (url.isEmpty()) {
            reply.err("bad_request", "url vacía")
            return
        }
        var current = url
        val initialOrigin = originOf(url)
        var currentMethod = method.uppercase()
        var currentBodyBytes: ByteArray? = when {
            !bodyBase64.isNullOrEmpty() -> android.util.Base64.decode(bodyBase64, android.util.Base64.DEFAULT)
            body != null -> body.toByteArray(Charsets.UTF_8)
            else -> null
        }
        var hops = 0
        try {
            while (true) {
                val target = pinHop(current, allow, allowPrivate)
                val sameOrigin = originOf(current) == initialOrigin
                val conn = URL(target.url).openConnection() as HttpURLConnection
                try {
                    if (conn is HttpsURLConnection) {
                        conn.sslSocketFactory = pinningSslFactory(target.host)
                        conn.hostnameVerifier = HostnameVerifier { _, session ->
                            HttpsURLConnection.getDefaultHostnameVerifier()
                                    .verify(target.host, session)
                        }
                    }
                    conn.instanceFollowRedirects = false
                    conn.requestMethod = currentMethod
                    conn.connectTimeout = TIMEOUT_MS
                    conn.readTimeout = TIMEOUT_MS
                    var hasContentType = false
                    if (headers != null) {
                        for (k in headers.keys()) {
                            val kl = k.lowercase()
                            if (!sameOrigin && (kl == "authorization" || kl == "cookie")) continue
                            if (kl == "content-type") hasContentType = true
                            conn.setRequestProperty(k, headers.optString(k))
                        }
                    }
                    // El Host header va tras los headers del llamador:
                    // con la URL pineada a la IP, el servidor necesita
                    // el hostname original (vhost/TLS) — el pin manda
                    // sobre cualquier "Host" que viniera en headers.
                    conn.setRequestProperty("Host", target.authority)
                    if (currentBodyBytes != null) {
                        conn.doOutput = true
                        if (!hasContentType) {
                            conn.setRequestProperty("content-type", "application/json")
                        }
                        conn.outputStream.use { it.write(currentBodyBytes!!) }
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
                            currentBodyBytes = null
                        }
                        // Location relativo resuelve contra la URL del salto.
                        current = URL(URL(current), location).toExternalForm()
                        continue
                    }
                    val stream = if (status >= 400) conn.errorStream else conn.inputStream
                    val text =
                            stream?.let { s ->
                                val bytes = readBounded(s, MAX_BODY)
                                if (bytes == null) {
                                    reply.err(
                                            "body_too_large",
                                            "respuesta supera $MAX_BODY bytes",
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

    /**
     * Destino pineado de un salto: `url` ya lleva la IP literal validada; `host`/`authority`
     * preservan el nombre original para SNI, el certificado y el Host header.
     */
    private class PinnedTarget(
            val url: String,
            val host: String,
            val authority: String,
    )

    /**
     * Re-chequeo + pinning por salto — el destino del 30x no hereda la confianza del origen.
     * Resuelve UNA vez: la IP que se conecta es exactamente una de las validadas (TOCTOU cerrado).
     */
    private fun pinHop(
            url: String,
            allow: List<String>?,
            allowPrivate: Boolean,
    ): PinnedTarget {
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
        if (allow != null &&
                        allow.none {
                            it.equals(authority, ignoreCase = true) ||
                                    it.equals(host, ignoreCase = true)
                        }
        ) {
            throw EgressDenied("host fuera de la allowlist de egreso: $authority")
        }
        // Una sola resolución por salto: se valida (sin allow) y se
        // pinea la primera — openConnection ya no vuelve al resolver.
        val ips =
                try {
                    InetAddress.getAllByName(host)
                } catch (e: Exception) {
                    throw EgressDenied("DNS sin respuesta: $host")
                }
        if (allow == null && !allowPrivate) {
            for (a in ips) {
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
        val pinned = ips[0].hostAddress.let { if (it.contains(":")) "[$it]" else it }
        val port = if (u.port >= 0) ":${u.port}" else ""
        val file = u.file?.takeIf { it.isNotEmpty() } ?: "/"
        return PinnedTarget("$proto://$pinned$port$file", host, authority)
    }

    /**
     * SSLSocketFactory que re-inyecta el SNI del hostname original: la URL pineada lleva una IP
     * literal y Conscrypt no emitiría SNI (o lo derivaría de la IP) — sin SNI los vhosts TLS sirven
     * el certificado equivocado. `SNIHostName` rechaza literales IP: en ese caso no hay SNI que
     * preservar.
     */
    private fun pinningSslFactory(sniHost: String): SSLSocketFactory {
        val delegate = HttpsURLConnection.getDefaultSSLSocketFactory()
        val sni = runCatching { SNIHostName(sniHost) }.getOrNull()
        return object : SSLSocketFactory() {
            private fun tune(s: Socket): Socket {
                if (sni != null && s is SSLSocket) {
                    val p = s.sslParameters
                    p.serverNames = listOf(sni)
                    s.sslParameters = p
                }
                return s
            }

            override fun getDefaultCipherSuites() = delegate.defaultCipherSuites
            override fun getSupportedCipherSuites() = delegate.supportedCipherSuites
            override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean) =
                    tune(delegate.createSocket(s, host, port, autoClose))

            override fun createSocket(host: String, port: Int) =
                    tune(delegate.createSocket(host, port))

            override fun createSocket(host: String, port: Int, local: InetAddress, lp: Int) =
                    tune(delegate.createSocket(host, port, local, lp))

            override fun createSocket(host: InetAddress, port: Int) =
                    tune(delegate.createSocket(host, port))

            override fun createSocket(a: InetAddress, port: Int, l: InetAddress, lp: Int) =
                    tune(delegate.createSocket(a, port, l, lp))
        }
    }

    companion object {
        private const val TIMEOUT_MS = 10_000
        private const val MAX_BODY = 4 * 1024 * 1024
        private const val MAX_REDIRECTS = 5
        private val REDIRECT_CODES = setOf(301, 302, 303, 307, 308)
    }
}
