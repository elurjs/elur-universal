package com.elur.universal

import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ADR-0188 §egreso — redirects con re-chequeo por salto: un 302 no puede evadir la allowlist (que
 * el transporte JS solo aplica a la URL inicial) ni aterrizar en rangos reservados sin declaración.
 *
 * `MiniHttp` es un servidor HTTP/1.1 mínimo sobre ServerSocket — `com.sun.net.httpserver` no está
 * en el classpath de tests Android. Cada petición es una conexión propia (se responde `Connection:
 * close`, así el siguiente salto es un accept nuevo).
 */
class ElurHttpModuleTest {

    private val module = ElurHttpModule()
    private val servers = mutableListOf<MiniHttp>()

    /** Petición observada por el servidor — method:path + headers + body crudo. */
    class MiniReq(
            val method: String,
            val path: String,
            val headers: Map<String, String>,
            val body: ByteArray,
    ) {
        fun bodyText() = String(body, Charsets.UTF_8)
    }

    private class MiniHttp : AutoCloseable {
        private val socket = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        val port: Int
            get() = socket.localPort
        val base: String
            get() = "http://127.0.0.1:$port"
        private val handlers = ArrayBlockingQueue<(MiniReq) -> String>(32)
        val requests = ArrayBlockingQueue<MiniReq>(32)
        @Volatile private var closed = false

        private val thread =
                Thread {
                    while (!closed) {
                        val c =
                                try {
                                    socket.accept()
                                } catch (e: Exception) {
                                    break
                                }
                        try {
                            handle(c)
                        } catch (_: Exception) {
                            try {
                                c.close()
                            } catch (_: Exception) {}
                        }
                    }
                }
                        .apply {
                            isDaemon = true
                            start()
                        }

        fun enqueue(fn: (MiniReq) -> String) = handlers.add(fn)
        fun takeRequest(): MiniReq =
                requests.poll(10, TimeUnit.SECONDS) ?: error("sin petición en 10s")

        private fun handle(c: Socket) {
            c.soTimeout = 10_000
            val inp = c.getInputStream()
            val lines = readHead(inp)
            val reqLine = lines.firstOrNull() ?: return
            val parts = reqLine.split(" ")
            val headers =
                    lines.drop(1).mapNotNull {
                        val i = it.indexOf(':')
                        if (i < 0) null
                        else it.substring(0, i).trim().lowercase() to it.substring(i + 1).trim()
                    }
            val map = headers.toMap()
            val len = map["content-length"]?.toIntOrNull() ?: 0
            val body = ByteArray(len)
            var off = 0
            while (off < len) {
                val n = inp.read(body, off, len - off)
                if (n < 0) break
                off += n
            }
            val req = MiniReq(parts[0], parts.getOrElse(1) { "/" }, map, body)
            requests.offer(req)
            val respond =
                    handlers.poll()
                            ?: {
                                "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            }
            val out = c.getOutputStream()
            out.write(respond(req).toByteArray(Charsets.ISO_8859_1))
            out.flush()
            c.close()
        }

        private fun readHead(inp: InputStream): List<String> {
            val lines = mutableListOf<String>()
            val sb = StringBuilder()
            while (true) {
                val b = inp.read()
                if (b < 0) break
                if (b == '\n'.code) {
                    val line = sb.toString().trimEnd('\r')
                    sb.setLength(0)
                    lines.add(line)
                    if (line.isEmpty()) break
                } else {
                    sb.append(b.toChar())
                }
            }
            return lines
        }

        override fun close() {
            closed = true
            try {
                socket.close()
            } catch (_: Exception) {}
        }
    }

    private class Captured {
        var okJson: String? = null
        var errCode: String? = null
        var errMsg: String? = null
    }

    private fun reply(c: Captured) =
            object : ModuleReply {
                override fun ok(dataJson: String) {
                    c.okJson = dataJson
                }
                override fun err(code: String, msg: String) {
                    c.errCode = code
                    c.errMsg = msg
                }
            }

    private fun respondOk(body: String = "ok"): (MiniReq) -> String = {
        "HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body"
    }

    private fun respondRedirect(code: Int, target: String): (MiniReq) -> String = {
        "HTTP/1.1 $code Redirect\r\nLocation: $target\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    }

    /** Servidor que redirige N veces seguidas (una respuesta en cola por salto esperado). */
    private fun redirectServer(target: String, times: Int = 8): MiniHttp {
        val s = MiniHttp()
        repeat(times) { s.enqueue(respondRedirect(302, "$target/final")) }
        servers.add(s)
        return s
    }

    private fun okServer(): MiniHttp {
        val s = MiniHttp()
        repeat(8) { s.enqueue(respondOk()) }
        servers.add(s)
        return s
    }

    @After
    fun tearDown() {
        servers.forEach { it.close() }
        servers.clear()
    }

    private fun request(
            url: String,
            allow: String? = null,
            allowPrivate: Boolean = false,
            method: String = "GET",
            body: String? = null,
    ): Captured {
        val c = Captured()
        val args =
                JSONObject()
                        .put("method", method)
                        .put("url", url)
                        .put("body", body ?: JSONObject.NULL)
                        .put("allowPrivate", allowPrivate)
        if (allow != null) args.put("allow", JSONArray(allow.split(",")))
        module.onCommand(1, "request", args.toString(), reply(c))
        return c
    }

    @Test
    fun `200 directo responde status+body+finalUrl`() {
        val base = okServer()
        val c = request("${base.base}/x", allowPrivate = true)
        assertEquals(null, c.errCode)
        val r = JSONObject(c.okJson!!)
        assertEquals(200, r.getInt("status"))
        assertEquals("ok", r.getString("body"))
        assertEquals("${base.base}/x", r.getString("finalUrl"))
    }

    @Test
    fun `allow sin el origen → el hop 0 ya deniega`() {
        val target = okServer()
        val origin = redirectServer(target.base)
        // allow lista solo el destino; la petición va al origen → el
        // chequeo de hop 0 (la misma lista en el módulo) deniega.
        val c = request("${origin.base}/start", allow = "127.0.0.1:${target.port}")
        assertEquals("egress_denied", c.errCode)
    }

    @Test
    fun `redirect a host no listado en allow → egress_denied`() {
        val target = okServer()
        val origin = redirectServer(target.base)
        val c = request("${origin.base}/start", allow = "127.0.0.1:${origin.port}")
        assertEquals("egress_denied", c.errCode)
        assertTrue(c.errMsg!!.contains("allowlist"))
    }

    @Test
    fun `redirect con ambos hops en allow → sigue y reporta finalUrl`() {
        val target = okServer()
        val origin = MiniHttp()
        origin.enqueue(respondRedirect(302, "${target.base}/final"))
        servers.add(origin)
        val c =
                request(
                        "${origin.base}/start",
                        allow = "127.0.0.1:${origin.port},127.0.0.1:${target.port}",
                )
        assertEquals(null, c.errCode)
        val r = JSONObject(c.okJson!!)
        assertEquals(200, r.getInt("status"))
        assertEquals("${target.base}/final", r.getString("finalUrl"))
    }

    @Test
    fun `redirect a loopback sin allow → egress_denied por rango`() {
        val target = okServer()
        val origin = redirectServer(target.base)
        // Sin allow: todo salto a rangos reservados deniega (SSRF).
        val c = request("${origin.base}/start")
        assertEquals("egress_denied", c.errCode)
        assertTrue(c.errMsg!!.contains("reservada"))
    }

    @Test
    fun `primer hop a loopback sin allow también deniega`() {
        val s = okServer()
        val c = request("${s.base}/x")
        assertEquals("egress_denied", c.errCode)
    }

    @Test
    fun `redirect a loopback con allowPrivate → permitido`() {
        val target = okServer()
        val origin = redirectServer(target.base)
        val c = request("${origin.base}/start", allowPrivate = true)
        assertEquals(null, c.errCode)
        assertEquals(200, JSONObject(c.okJson!!).getInt("status"))
    }

    @Test
    fun `cadena de redirects agota el tope → too_many_redirects`() {
        val loop = MiniHttp()
        repeat(8) { loop.enqueue(respondRedirect(302, "${loop.base}/spin")) }
        servers.add(loop)
        val c = request("${loop.base}/start", allowPrivate = true)
        assertEquals("too_many_redirects", c.errCode)
    }

    @Test
    fun `redirect a esquema file → egress_denied`() {
        val origin = MiniHttp()
        origin.enqueue(respondRedirect(302, "file:///etc/passwd"))
        servers.add(origin)
        val c = request("${origin.base}/start", allowPrivate = true)
        assertEquals("egress_denied", c.errCode)
        assertTrue(c.errMsg!!.contains("esquema"))
    }

    @Test
    fun `307 conserva método y body en el salto`() {
        val target = MiniHttp()
        target.enqueue(respondOk())
        servers.add(target)
        val origin = MiniHttp()
        origin.enqueue(respondRedirect(307, "${target.base}/final"))
        servers.add(origin)
        val c =
                request(
                        "${origin.base}/start",
                        method = "POST",
                        body = "data",
                        allowPrivate = true,
                )
        assertEquals(null, c.errCode)
        val seen = target.takeRequest()
        assertEquals("POST", seen.method)
        assertEquals("data", seen.bodyText())
    }

    @Test
    fun `302 convierte POST en GET sin body`() {
        val target = MiniHttp()
        target.enqueue(respondOk())
        servers.add(target)
        val origin = MiniHttp()
        origin.enqueue(respondRedirect(302, "${target.base}/final"))
        servers.add(origin)
        val c =
                request(
                        "${origin.base}/start",
                        method = "POST",
                        body = "data",
                        allowPrivate = true,
                )
        assertEquals(null, c.errCode)
        val seen = target.takeRequest()
        assertEquals("GET", seen.method)
        assertEquals(0, seen.body.size)
    }
}
