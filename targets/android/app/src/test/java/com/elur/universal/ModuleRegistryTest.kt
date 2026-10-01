package com.elur.universal

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ADR-0076 — canal de control __elur_module_ctl: handshake/epoch, suscripciones gated, errores
 * canónicos, reply único por callId.
 */
class ModuleRegistryTest {

    private class Captured(
            val handler: String,
            val payload: String,
            val coalesceKey: String? = null,
    )

    private class Harness(caps: Set<String> = setOf("commands", "events")) {
        val sent = mutableListOf<Captured>()
        val registry =
                ModuleRegistry(
                        postToJs = { h, p -> sent.add(Captured(h, p)) },
                        postToJsCoalesced = { h, p, k -> sent.add(Captured(h, p, k)) },
                        capabilities = { caps },
                )

        fun results() =
                sent.filter { it.handler == "__elur_module_result" }.map { JSONObject(it.payload) }
        fun events() =
                sent.filter { it.handler == "__elur_module_event" }.map { JSONObject(it.payload) }
        fun lastResult() = results().last()
        fun coalesced() = sent.filter { it.coalesceKey != null }
    }

    private class DummyModule(override val name: String) : ElurModule {
        val commands = mutableListOf<String>()
        override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
            commands.add(command)
            reply.ok("{}")
        }
    }

    private class Emitter(override val name: String) : ElurModule, ElurEventSource {
        private var emit: ((String, String, String?) -> Unit)? = null
        val subs = mutableListOf<Pair<String, Boolean>>()
        override fun attach(e: (String, String, String?) -> Unit) {
            emit = e
        }
        override fun onEventSubscription(event: String, active: Boolean) {
            subs.add(event to active)
        }
        override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
            reply.ok("{}")
        }
        fun fire(event: String, json: String, key: String? = null) = emit!!(event, json, key)
    }

    private fun handshake(h: Harness, callId: Int = 1) =
            h.registry.dispatch(callId, ModuleRegistry.CTL_MODULE, "handshake", "{}")

    @Test
    fun `comando a módulo no registrado → module_not_found`() {
        val h = Harness()
        h.registry.dispatch(7, "ghost", "x", "{}")
        val r = h.lastResult()
        assertEquals(7, r.getInt("callId"))
        assertEquals(false, r.getBoolean("ok"))
        assertEquals("module_not_found", r.getJSONObject("error").getString("code"))
    }

    @Test
    fun `excepción en onCommand → internal`() {
        val h = Harness()
        h.registry.register(
                object : ElurModule {
                    override val name = "boom"
                    override fun onCommand(
                            callId: Int,
                            command: String,
                            argsJson: String,
                            reply: ModuleReply
                    ) {
                        throw RuntimeException("x")
                    }
                }
        )
        h.registry.dispatch(3, "boom", "go", "{}")
        assertEquals("internal", h.lastResult().getJSONObject("error").getString("code"))
    }

    @Test
    fun `handshake entrega epoch + platform + catálogo + módulos`() {
        val h = Harness(setOf("commands", "events", "sharedMemory"))
        h.registry.register(DummyModule("i18n"))
        handshake(h)
        val d = h.lastResult().getJSONObject("data")
        assertEquals(1, d.getInt("sessionId"))
        assertEquals("android", d.getString("platform"))
        val prims = d.getJSONArray("primitives")
        assertTrue((0 until prims.length()).map { prims.getString(it) }.contains("sharedMemory"))
        val mods = d.getJSONArray("modules")
        assertTrue((0 until mods.length()).map { mods.getString(it) }.contains("i18n"))
        // ABI v5 (ADR-0093): el hello declara el ABI de módulos que el
        // host implementa — el runtime JS lo verifica en negotiate.
        assertEquals(ModuleRegistry.MODULE_ABI_VERSION, d.getInt("moduleAbi"))
    }

    @Test
    fun `handshake abre epoch nuevo y purga suscripciones`() {
        val h = Harness()
        val m = Emitter("cam")
        h.registry.register(m)
        handshake(h, 1)
        h.registry.dispatch(
                2,
                ModuleRegistry.CTL_MODULE,
                "subscribe",
                """{"module":"cam","event":"tick","sessionId":1}"""
        )
        m.fire("tick", "{}")
        assertEquals(1, h.events().size)
        handshake(h, 3) // epoch 2 — subs del epoch 1 purgadas
        m.fire("tick", "{}")
        assertEquals(1, h.events().size)
        assertEquals(2, h.lastResult().getJSONObject("data").getInt("sessionId"))
    }

    @Test
    fun `eventos solo salen con suscriptor vivo — gate por evento`() {
        val h = Harness()
        val m = Emitter("cam")
        h.registry.register(m)
        m.fire("tick", "{}")
        assertTrue(h.events().isEmpty()) // sin suscripción → nada
        handshake(h, 1)
        h.registry.dispatch(
                2,
                ModuleRegistry.CTL_MODULE,
                "subscribe",
                """{"module":"cam","event":"tick","sessionId":1}"""
        )
        m.fire("tick", "{\"v\":1}")
        m.fire("otro", "{}") // evento distinto no suscrito → gate
        val evs = h.events()
        assertEquals(1, evs.size)
        assertEquals(1, evs[0].getInt("sessionId"))
        assertEquals("tick", evs[0].getString("event"))
    }

    @Test
    fun `coalesceKey usa el carril coalesced`() {
        val h = Harness()
        val m = Emitter("cam")
        h.registry.register(m)
        h.registry.dispatch(
                1,
                ModuleRegistry.CTL_MODULE,
                "subscribe",
                """{"module":"cam","event":"tick","sessionId":0}"""
        )
        m.fire("tick", "{}", "cam:tick")
        assertEquals(1, h.coalesced().size)
        assertEquals("cam:tick", h.coalesced()[0].coalesceKey)
    }

    @Test
    fun `ElurEventSource recibe transiciones de suscripción`() {
        val h = Harness()
        val m = Emitter("cam")
        h.registry.register(m)
        h.registry.dispatch(
                1,
                ModuleRegistry.CTL_MODULE,
                "subscribe",
                """{"module":"cam","event":"tick","sessionId":0}"""
        )
        h.registry.dispatch(
                2,
                ModuleRegistry.CTL_MODULE,
                "unsubscribe",
                """{"module":"cam","event":"tick","sessionId":0}"""
        )
        assertEquals(listOf("tick" to true, "tick" to false), m.subs)
    }

    @Test
    fun `subscribe a módulo inexistente → module_not_found`() {
        val h = Harness()
        h.registry.dispatch(
                5,
                ModuleRegistry.CTL_MODULE,
                "subscribe",
                """{"module":"ghost","event":"x","sessionId":0}"""
        )
        assertEquals("module_not_found", h.lastResult().getJSONObject("error").getString("code"))
    }

    @Test
    fun `subscribe con sessionId de otro epoch → session_reset`() {
        val h = Harness()
        h.registry.register(DummyModule("cam"))
        handshake(h, 1)
        h.registry.dispatch(
                2,
                ModuleRegistry.CTL_MODULE,
                "subscribe",
                """{"module":"cam","event":"x","sessionId":42}"""
        )
        assertEquals("session_reset", h.lastResult().getJSONObject("error").getString("code"))
    }

    @Test
    fun `unsubscribe sin alta previa responde ok (idempotente)`() {
        val h = Harness()
        h.registry.dispatch(
                9,
                ModuleRegistry.CTL_MODULE,
                "unsubscribe",
                """{"module":"cam","event":"x","sessionId":0}"""
        )
        assertTrue(h.lastResult().getBoolean("ok"))
    }

    @Test
    fun `ctl desconocido → unknown_command`() {
        val h = Harness()
        h.registry.dispatch(4, ModuleRegistry.CTL_MODULE, "blink", "{}")
        assertEquals("unknown_command", h.lastResult().getJSONObject("error").getString("code"))
    }

    @Test
    fun `el canal ctl nunca despacha a módulos de usuario`() {
        val h = Harness()
        val m = DummyModule(ModuleRegistry.CTL_MODULE)
        // un módulo con el nombre reservado se ignora: ctl gana siempre
        h.registry.register(m)
        handshake(h, 1)
        assertEquals(0, m.commands.size)
    }

    @Test
    fun `unregister purga suscripciones del módulo`() {
        val h = Harness()
        val m = Emitter("cam")
        h.registry.register(m)
        h.registry.dispatch(
                1,
                ModuleRegistry.CTL_MODULE,
                "subscribe",
                """{"module":"cam","event":"tick","sessionId":0}"""
        )
        h.registry.unregister("cam")
        // gate cerrado tras unregister — el emit ya no sale
        h.registry.dispatch(2, ModuleRegistry.CTL_MODULE, "handshake", "{}")
        val before = h.events().size
        // sin subscriptions purgadas esta llamada no debería existir
        m.fire("tick", "{}")
        assertEquals(before, h.events().size)
    }

    @Test
    fun `ElurStateModule save responde ok — reply único por callId`() {
        var replies = 0
        var okReply = false
        val reply =
                object : ModuleReply {
                    override fun ok(dataJson: String) {
                        replies++
                        okReply = true
                    }
                    override fun err(code: String, msg: String) {
                        replies++
                    }
                }
        val m = ElurStateModule(null)
        m.onCommand(1, "save", """{"v":1,"nav":{"stack":[]}}""", reply)
        assertEquals(1, replies)
        assertTrue(okReply)
        assertEquals("""{"v":1,"nav":{"stack":[]}}""", m.lastSnapshot)
    }

    @Test
    fun `ElurStateModule getRestore devuelve el snapshot sembrado`() {
        val outs = mutableListOf<String>()
        val reply =
                object : ModuleReply {
                    override fun ok(dataJson: String) {
                        outs.add(dataJson)
                    }
                    override fun err(code: String, msg: String) {}
                }
        ElurStateModule("""{"v":1,"nav":{"stack":[{"url":"/a"}]}}""")
                .onCommand(1, "getRestore", "{}", reply)
        val snap = JSONObject(outs[0]).get("snapshot")
        assertTrue(snap is JSONObject)
        ElurStateModule(null).onCommand(2, "getRestore", "{}", reply)
        assertEquals(JSONObject.NULL, JSONObject(outs[1]).get("snapshot"))
    }

    // ── Handles por sesión (ADR-0079 §7) ─────────────────────────────

    /**
     * Módulo con hostObject: despacha <obj>/create, <obj>/<método> y release contra una HandleTable
     * — el patrón canónico del spec.
     */
    private class SessionModule : ElurModule {
        override val name = "cam"
        val table = HandleTable()
        var sessionEnds = 0
        override fun onSessionEnd() {
            sessionEnds++
            table.releaseAll()
        }
        override fun onCommand(
                callId: Int,
                command: String,
                argsJson: String,
                reply: ModuleReply,
        ) {
            val args = JSONObject(argsJson)
            when {
                command == "session/create" -> {
                    val id = table.create(Any())
                    reply.ok(JSONObject().put("handleId", id).put("state", "ready").toString())
                }
                command == "release" -> {
                    table.release(args.getString("handleId"))
                    reply.ok("{}")
                }
                command.startsWith("session/") -> {
                    val h = table.get(args.getString("handleId"))
                    if (h == null) {
                        reply.err("unavailable", "handle_invalid")
                    } else {
                        reply.ok("{}")
                    }
                }
                else -> reply.err("unknown_command", command)
            }
        }
    }

    @Test
    fun `handshake abre epoch y cada módulo recibe onSessionEnd`() {
        val h = Harness()
        val m = SessionModule()
        h.registry.register(m)
        handshake(h, 1)
        assertEquals(1, m.sessionEnds)
        handshake(h, 2)
        assertEquals(2, m.sessionEnds)
    }

    @Test
    fun `ctl release-all purga handles del módulo y responde ok`() {
        val h = Harness()
        val m = SessionModule()
        h.registry.register(m)
        h.registry.dispatch(1, "cam", "session/create", "{}")
        assertEquals(1, m.table.size)
        h.registry.dispatch(2, ModuleRegistry.CTL_MODULE, "release-all", """{"sessionId":1}""")
        assertTrue(h.lastResult().getBoolean("ok"))
        assertEquals(0, m.table.size)
        assertEquals(1, m.sessionEnds)
    }

    @Test
    fun `handle de epoch muerto → get devuelve null tras handshake`() {
        val h = Harness()
        val m = SessionModule()
        h.registry.register(m)
        h.registry.dispatch(1, "cam", "session/create", "{}")
        val handleId = h.lastResult().getJSONObject("data").getString("handleId")
        handshake(h, 2) // epoch nuevo — los handles anteriores mueren
        h.registry.dispatch(3, "cam", "session/focus", """{"handleId":"$handleId","x":1}""")
        assertEquals("unavailable", h.lastResult().getJSONObject("error").getString("code"))
    }

    @Test
    fun `HandleTable create-get-release-releaseAll`() {
        val t = HandleTable()
        val a = t.create("obj-a")
        val b = t.create("obj-b")
        assertEquals("obj-a", t.get(a))
        assertEquals("obj-b", t.get(b))
        assertTrue(t.release(a))
        assertNull(t.get(a))
        assertFalse(t.release(a)) // idempotente
        assertEquals(1, t.releaseAll())
        assertNull(t.get(b))
    }

    @Test
    fun `clear() cierra sesiones de todos los módulos`() {
        val h = Harness()
        val m = SessionModule()
        h.registry.register(m)
        h.registry.clear()
        assertEquals(1, m.sessionEnds)
    }

    // ── Platform Views por contrato (ADR-0080 §13) ───────────────────

    /**
     * Módulo dueño de una platform-view — Context/View no son instanciables en JVM puro: la factory
     * se prueba por resolución, la invocación queda del lado del renderer.
     */
    private class PvModule : ElurModule, ElurPlatformViewSource {
        override val name = "elur.map"
        override val platformViews =
                mapOf<String, (android.content.Context, PlatformViewEmit) -> android.view.View>(
                        "map" to { _, _ -> error("JVM: no instanciable") },
                )

        override fun onCommand(
                callId: Int,
                command: String,
                argsJson: String,
                reply: ModuleReply,
        ) = reply.err("unknown_command", command)
    }

    @Test
    fun `platformViewFactory resuelve solo la vista declarada por el módulo`() {
        val h = Harness()
        h.registry.register(PvModule())
        assertNotNull(h.registry.platformViewFactory("elur.map", "map"))
        assertNull(h.registry.platformViewFactory("elur.map", "ghost"))
        assertNull(h.registry.platformViewFactory("ghost", "map"))
    }

    @Test
    fun `unregister cierra la sesión del módulo (handles incluidos)`() {
        val h = Harness()
        val m = SessionModule()
        h.registry.register(m)
        h.registry.dispatch(1, "cam", "session/create", "{}")
        assertEquals(1, m.table.size)
        h.registry.unregister("cam")
        assertEquals(1, m.sessionEnds)
        assertEquals(0, m.table.size)
    }

    // ── permission.request estándar (ADR-0093 §10.2) ─────────────────

    private class PermHarness(
            requester: ((String, (Boolean) -> Unit) -> Boolean)? = null,
    ) {
        val sent = mutableListOf<Captured>()
        val registry =
                ModuleRegistry(
                        postToJs = { h, p -> sent.add(Captured(h, p)) },
                        permissionRequester = requester,
                )
        fun lastResult() =
                sent
                        .filter { it.handler == "__elur_module_result" }
                        .map { JSONObject(it.payload) }
                        .last()
    }

    private class PermModule : ElurModule {
        override val name = "elur.m"
        override val permissions = mapOf("perm-x" to "android.permission.X")
        var commands = 0
        override fun onCommand(
                callId: Int,
                command: String,
                argsJson: String,
                reply: ModuleReply,
        ) {
            commands++
            reply.ok("{}")
        }
    }

    @Test
    fun `permission request concede via flujo del host sin tocar onCommand`() {
        var grant: ((Boolean) -> Unit)? = null
        val h = PermHarness { _, cont ->
            grant = cont
            true
        }
        val m = PermModule()
        h.registry.register(m)
        h.registry.dispatch(1, "elur.m", "permission.request", """{"id":"perm-x"}""")
        grant!!(true)
        val r = h.lastResult()
        assertTrue(r.getBoolean("ok"))
        assertTrue(r.getJSONObject("data").getBoolean("granted"))
        assertEquals(0, m.commands) // el comando estándar no cae al módulo
    }

    @Test
    fun `permission request con id no declarado → unknown_command`() {
        val h = PermHarness { _, _ -> true }
        h.registry.register(PermModule())
        h.registry.dispatch(2, "elur.m", "permission.request", """{"id":"ghost"}""")
        val e = h.lastResult().getJSONObject("error")
        assertEquals("unknown_command", e.getString("code"))
    }

    @Test
    fun `permission request sin flujo de host → unavailable`() {
        val h = PermHarness() // permissionRequester = null
        h.registry.register(PermModule())
        h.registry.dispatch(3, "elur.m", "permission.request", """{"id":"perm-x"}""")
        val e = h.lastResult().getJSONObject("error")
        assertEquals("unavailable", e.getString("code"))
    }

    @Test
    fun `permission request con requester que no arranca → unavailable`() {
        val h = PermHarness { _, _ -> false }
        h.registry.register(PermModule())
        h.registry.dispatch(4, "elur.m", "permission.request", """{"id":"perm-x"}""")
        val e = h.lastResult().getJSONObject("error")
        assertEquals("unavailable", e.getString("code"))
    }

    // ── Colas worker + timeoutMs (ADR-0094 §12) ──────────────────────

    private class QueuedModule : ElurModule {
        override val name = "elur.q"
        val threads = HashMap<String, String>()
        override fun threading(command: String) = if (command == "heavy") "worker" else "main"
        override fun onCommand(
                callId: Int,
                command: String,
                argsJson: String,
                reply: ModuleReply,
        ) {
            threads[command] = Thread.currentThread().name
            reply.ok("{}")
        }
    }

    @Test
    fun `command worker corre en el executor y main en el caller`() {
        val m = QueuedModule()
        val reg =
                ModuleRegistry(
                        postToJs = { _, _ -> },
                        // Executor que corre el Runnable en un hilo
                        // marcado y bloquea al caller hasta terminar —
                        // prueba el routing sin asincronía real.
                        workerExecutor =
                                java.util.concurrent.Executor { r ->
                                    Thread(r, "elur-test-worker").also {
                                        it.start()
                                        it.join(2000)
                                    }
                                },
                )
        reg.register(m)
        reg.dispatch(1, "elur.q", "heavy", "{}")
        reg.dispatch(2, "elur.q", "lite", "{}")
        assertEquals("elur-test-worker", m.threads["heavy"])
        assertTrue(m.threads["lite"] != "elur-test-worker")
    }

    @Test
    fun `timeoutMs expira responde timeout y cancela el command`() {
        val posts = mutableListOf<String>()
        var fire: (() -> Unit)? = null
        val h =
                ModuleRegistry(
                        postToJs = { _, p -> posts.add(p) },
                        timeoutScheduler = { _, action -> fire = action },
                )
        var cancelled = -1
        val m =
                object : ElurModule {
                    override val name = "elur.m"
                    override fun timeoutMs(command: String) = if (command == "slow") 50L else 0L
                    override fun onCommand(
                            callId: Int,
                            command: String,
                            argsJson: String,
                            reply: ModuleReply,
                    ) {} // nunca responde
                    override fun onCancel(callId: Int) {
                        cancelled = callId
                    }
                }
        h.register(m)
        h.dispatch(7, "elur.m", "slow", "{}")
        fire!!()
        assertTrue(posts.last().contains("\"timeout\""))
        assertEquals(7, cancelled)
    }

    @Test
    fun `reply tardía tras timeout se descarta`() {
        val posts = mutableListOf<String>()
        var fire: (() -> Unit)? = null
        var captured: ModuleReply? = null
        val h =
                ModuleRegistry(
                        postToJs = { _, p -> posts.add(p) },
                        timeoutScheduler = { _, action -> fire = action },
                )
        h.register(
                object : ElurModule {
                    override val name = "elur.m"
                    override fun timeoutMs(command: String) = 10L
                    override fun onCommand(
                            callId: Int,
                            command: String,
                            argsJson: String,
                            reply: ModuleReply,
                    ) {
                        captured = reply
                    }
                }
        )
        h.dispatch(8, "elur.m", "slow", "{}")
        fire!!()
        captured!!.ok("{}")
        assertEquals(1, posts.size) // solo el timeout — la tardía no viaja
    }

    @Test
    fun `doble reply del módulo se descarta (reply-once en el host)`() {
        val posts = mutableListOf<String>()
        val h = ModuleRegistry(postToJs = { _, p -> posts.add(p) })
        h.register(
                object : ElurModule {
                    override val name = "elur.m"
                    override fun onCommand(
                            callId: Int,
                            command: String,
                            argsJson: String,
                            reply: ModuleReply,
                    ) {
                        reply.ok("{}")
                        reply.ok("{\"extra\":1}") // segunda reply — no viaja
                    }
                }
        )
        h.dispatch(9, "elur.m", "go", "{}")
        assertEquals(1, posts.size)
    }

    // ── Carril TCK-módulos (ADR-0095 §18) ────────────────────────────

    private fun tckHarness(): Harness {
        val h = Harness()
        h.registry.register(ElurTckModule())
        return h
    }

    @Test
    fun `tck echo round-trip por el wire`() {
        val h = tckHarness()
        h.registry.dispatch(1, "elur.tck", "echo", """{"msg":"tck"}""")
        val r = h.lastResult()
        assertTrue(r.getBoolean("ok"))
        assertEquals("tck", r.getJSONObject("data").getString("pong"))
    }

    @Test
    fun `tck fail propaga el código canónico pedido`() {
        val h = tckHarness()
        h.registry.dispatch(1, "elur.tck", "fail", """{"code":"unavailable"}""")
        assertEquals("unavailable", h.lastResult().getJSONObject("error").getString("code"))
    }

    @Test
    fun `tck slow corre en worker y cancel lo responde cancelled descartado`() {
        val posts = mutableListOf<String>()
        val threads = mutableListOf<String>()
        val h =
                ModuleRegistry(
                        postToJs = { _, p -> posts.add(p) },
                        workerExecutor =
                                java.util.concurrent.Executor { r ->
                                    Thread(
                                                    {
                                                        threads.add(Thread.currentThread().name)
                                                        r.run()
                                                    },
                                                    "elur-tck-worker",
                                            )
                                            .also {
                                                it.start()
                                                it.join(2000)
                                            }
                                },
                )
        h.register(ElurTckModule())
        h.dispatch(1, "elur.tck", "slow", "{}")
        assertEquals(listOf("elur-tck-worker"), threads) // §12: la cola la declara el comando
        h.cancel(1)
        // onCancel respondió cancelled, pero callId ya estaba consumido
        // — la reply no viaja (la cancelación ya rechazó en JS).
        assertEquals(0, posts.size)
    }

    @Test
    fun `tck eventos gated por suscripción y frame por carril coalesced`() {
        val h = tckHarness()
        h.registry.dispatch(1, ModuleRegistry.CTL_MODULE, "handshake", "{}")
        h.registry.dispatch(2, "elur.tck", "emitTick", """{"v":1}""")
        assertTrue(h.events().isEmpty()) // sin suscriptor → gate cerrado
        h.registry.dispatch(
                3,
                ModuleRegistry.CTL_MODULE,
                "subscribe",
                """{"module":"elur.tck","event":"tick","sessionId":1}"""
        )
        h.registry.dispatch(4, "elur.tck", "emitTick", """{"v":1}""")
        h.registry.dispatch(
                5,
                ModuleRegistry.CTL_MODULE,
                "subscribe",
                """{"module":"elur.tck","event":"frame","sessionId":1}"""
        )
        h.registry.dispatch(6, "elur.tck", "emitFrame", """{"v":2}""")
        val evs = h.events()
        assertEquals(2, evs.size)
        assertEquals("tick", evs[0].getString("event"))
        assertEquals(1.0, evs[0].getJSONObject("data").getDouble("v"), 0.001)
        assertEquals("frame", evs[1].getString("event"))
        assertEquals("elur.tck:frame", h.coalesced()[0].coalesceKey)
    }

    @Test
    fun `tck host object probe crea invoca y libera`() {
        val h = tckHarness()
        h.registry.dispatch(1, "elur.tck", "probe/create", "{}")
        val d = h.lastResult().getJSONObject("data")
        val hid = d.getString("handleId")
        assertEquals(0, d.getInt("n"))
        h.registry.dispatch(2, "elur.tck", "probe/bump", """{"handleId":"$hid"}""")
        assertEquals(1, h.lastResult().getJSONObject("data").getInt("n"))
        h.registry.dispatch(3, "elur.tck", "release", """{"handleId":"$hid"}""")
        h.registry.dispatch(4, "elur.tck", "probe/bump", """{"handleId":"$hid"}""")
        assertEquals("unavailable", h.lastResult().getJSONObject("error").getString("code"))
    }

    @Test
    fun `tck handshake purga handles y responde session_reset al slow en vuelo`() {
        val posts = mutableListOf<String>()
        val h =
                ModuleRegistry(
                        postToJs = { _, p -> posts.add(p) },
                        workerExecutor =
                                java.util.concurrent.Executor { r ->
                                    Thread(r, "elur-tck-worker").also {
                                        it.start()
                                        it.join(2000)
                                    }
                                },
                )
        h.register(ElurTckModule())
        h.dispatch(1, "elur.tck", "slow", "{}")
        h.dispatch(2, ModuleRegistry.CTL_MODULE, "handshake", "{}")
        // onSessionEnd respondió session_reset al pending antes del ok
        // del handshake — dos results: el reset y el hello.
        val results = posts.map { JSONObject(it) }
        val slow = results.find { it.optInt("callId") == 1 }
        assertEquals("session_reset", slow!!.getJSONObject("error").getString("code"))
        assertEquals(1, results.last().getJSONObject("data").getInt("sessionId"))
        // probe del epoch viejo muerto
        h.dispatch(3, "elur.tck", "probe/create", "{}")
        val hid = JSONObject(posts.last()).getJSONObject("data").getString("handleId")
        h.dispatch(4, ModuleRegistry.CTL_MODULE, "handshake", "{}")
        h.dispatch(5, "elur.tck", "probe/bump", """{"handleId":"$hid"}""")
        assertEquals(
                "unavailable",
                JSONObject(posts.last()).getJSONObject("error").getString("code")
        )
    }

    @Test
    fun `tck permission request via flujo del host`() {
        var grant: ((Boolean) -> Unit)? = null
        val h = PermHarness { _, cont ->
            grant = cont
            true
        }
        h.registry.register(ElurTckModule())
        h.registry.dispatch(1, "elur.tck", "permission.request", """{"id":"tck-perm"}""")
        grant!!(true)
        assertTrue(h.lastResult().getJSONObject("data").getBoolean("granted"))
        h.registry.dispatch(2, "elur.tck", "permission.request", """{"id":"ghost"}""")
        assertEquals("unknown_command", h.lastResult().getJSONObject("error").getString("code"))
    }
}
