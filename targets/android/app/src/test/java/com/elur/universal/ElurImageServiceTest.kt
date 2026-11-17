package com.elur.universal

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * U17/ADR-0071 — ImageService bajo JVM puro: identidad de request (src+bucket), waiters dedup por
 * view, purga por holder, budgets y guards de generación. V=fake view (tag), B=fake bitmap (bytes).
 */
class ElurImageServiceTest {

    class FakeView(var tag: String? = null)
    class FakeBmp(val bytes: Int)

    class Env {
        val tasks = ArrayDeque<() -> Unit>()
        val main = ArrayDeque<() -> Unit>()
        val delivered = mutableListOf<Pair<FakeView, FakeBmp?>>()
        val fetched = mutableListOf<String>()
        val decodedWith = mutableListOf<Int>()
        val alive = mutableSetOf<FakeView>()
        val remeasured = mutableListOf<Int>()
        val settled = mutableListOf<FakeBmp?>()
        var failFetch = false
        var rejectSubmit = false

        val svc =
                ElurImageService<FakeView, FakeBmp>(
                        submit = {
                            if (rejectSubmit)
                                    throw java.util.concurrent.RejectedExecutionException(
                                            "queue full"
                                    )
                            tasks.addLast(it)
                        },
                        postMain = { main.addLast(it) },
                        fetchRemote = { src ->
                            if (failFetch) throw java.io.IOException("net fail")
                            fetched += src
                            src.toByteArray()
                        },
                        fetchLocal = { it.toByteArray() },
                        decode = { bytes, bucket ->
                            decodedWith += bucket
                            FakeBmp(bytes.size * 4)
                        },
                        setImage = { v, b -> delivered += v to b },
                        tagOf = { it.tag },
                        isAlive = { _, v -> v in alive },
                        byteCountOf = { it.bytes },
                        decodeBase64 = { java.util.Base64.getDecoder().decode(it) },
                        log = { _, _ -> },
                        onDelivered = { id, _, bmp ->
                            remeasured += id
                            settled += bmp
                        },
                )

        fun runTasks() {
            while (tasks.isNotEmpty()) tasks.removeFirst()()
        }
        fun runMain() {
            while (main.isNotEmpty()) main.removeFirst()()
        }
        fun pump() {
            runTasks()
            runMain()
        }
    }

    private fun env() = Env()
    /**
     * Vista viva ya taggeada con su src — el renderer hace `view.tag = src` antes de load (guard de
     * generación).
     */
    private fun view(env: Env, src: String) = FakeView(src).also { env.alive += it }

    @Test
    fun `cache hit no re-fetch`() {
        val e = env()
        val v = view(e, "https://x/a.png")
        e.svc.load(1, v, "https://x/a.png", 100)
        e.pump()
        e.svc.load(2, view(e, "https://x/a.png"), "https://x/a.png", 100)
        e.pump()
        assertEquals(1, e.fetched.size)
        assertEquals(2, e.delivered.size)
    }

    @Test
    fun `waiter dedup — rebind mismo view no duplica entrega`() {
        val e = env()
        val v = view(e, "https://x/a.png")
        e.svc.load(1, v, "https://x/a.png", 100)
        e.svc.load(7, v, "https://x/a.png", 100) // rebind, holderId nuevo
        e.pump()
        assertEquals(1, e.fetched.size)
        assertEquals(1, e.delivered.size)
        assertEquals(listOf(7), e.remeasured) // holderId actualizado
    }

    @Test
    fun `identidad por bucket — mismo src otro destino refetchea`() {
        val e = env()
        e.svc.load(1, view(e, "https://x/a.png"), "https://x/a.png", 100)
        e.svc.load(2, view(e, "https://x/a.png"), "https://x/a.png", 900)
        e.pump()
        assertEquals(2, e.fetched.size)
        // buckets: 100→128, 900→1024
        assertEquals(listOf(128, 1024), e.decodedWith)
    }

    @Test
    fun `single-flight comparte fetch dentro del mismo bucket`() {
        val e = env()
        val v1 = view(e, "https://x/a.png")
        val v2 = view(e, "https://x/a.png")
        e.svc.load(1, v1, "https://x/a.png", 100)
        e.svc.load(2, v2, "https://x/a.png", 120) // mismo bucket 128
        e.pump()
        assertEquals(1, e.fetched.size)
        assertEquals(setOf(v1, v2), e.delivered.map { it.first }.toSet())
    }

    @Test
    fun `generación — rebind a otra src cancela la entrega vieja`() {
        val e = env()
        val v = view(e, "https://x/a.png")
        e.svc.load(1, v, "https://x/a.png", 100)
        v.tag = "https://x/b.png" // rebind antes del fetch
        e.svc.load(1, v, "https://x/b.png", 100)
        e.pump()
        // a.png completó pero no se entregó al view (tag ya es b.png)
        assertEquals(listOf("https://x/a.png", "https://x/b.png"), e.fetched)
        assertEquals(1, e.delivered.size)
        assertEquals(v, e.delivered[0].first)
    }

    @Test
    fun `purga por vista — delete de lista no entrega a holders`() {
        val e = env()
        val v1 = view(e, "https://x/a.png")
        val v2 = view(e, "https://x/a.png")
        val v3 = view(e, "https://x/b.png")
        e.svc.load(-5, v1, "https://x/a.png", 100)
        e.svc.load(-6, v2, "https://x/a.png", 100)
        e.svc.load(-7, v3, "https://x/b.png", 100)
        e.svc.removeViews(listOf(v1, v2)) // deleteNode(listId)
        e.pump()
        // solo v3 recibe — los waiters de v1/v2 se purgaron
        assertEquals(listOf(v3), e.delivered.map { it.first })
        assertEquals(0, e.svc.stats()["inFlight"])
    }

    @Test
    fun `removeView de imagen purga su waiter`() {
        val e = env()
        val v = view(e, "https://x/a.png")
        e.svc.load(3, v, "https://x/a.png", 100)
        e.svc.removeView(v)
        e.pump()
        assertTrue(e.delivered.isEmpty())
    }

    @Test
    fun `data-URI sobredimensionado se rechaza sin decodificar`() {
        val e = env()
        val payload = "A".repeat(ElurImageService.MAX_IMAGE_BYTES * 2)
        val src = "data:image/png;base64,$payload"
        val v = view(e, src)
        e.svc.load(1, v, src, 100)
        e.pump()
        assertTrue(e.decodedWith.isEmpty()) // ni un byte decodificado
        assertEquals(1, e.delivered.size)
        assertNull(e.delivered[0].second) // placeholder
    }

    @Test
    fun `cola llena liquida data-URI y local con null`() {
        val e = env()
        e.rejectSubmit = true
        val data = "data:image/png;base64,AAAA"
        val local = "assets/logo.png"
        val v1 = view(e, data)
        val v2 = view(e, local)
        e.svc.load(1, v1, data, 100)
        e.svc.load(2, v2, local, 100)
        e.runMain()
        // ADR-0204: sin entrega fantasma, pero con resultado null para
        // que el renderer aplique fallback/`error`.
        assertEquals(2, e.delivered.size)
        assertTrue(e.delivered.all { it.second == null })
        assertEquals(2, e.settled.size)
        assertTrue(e.settled.all { it == null })
    }

    @Test
    fun `data-URI pequeño decodifica y entrega`() {
        val e = env()
        val b64 = java.util.Base64.getEncoder().encodeToString("abc".toByteArray())
        val src = "data:image/png;base64,$b64"
        val v = view(e, src)
        e.svc.load(1, v, src, 100)
        e.pump()
        assertEquals(listOf(128), e.decodedWith)
        assertEquals(1, e.delivered.size)
    }

    @Test
    fun `fetch que falla entrega placeholder a todos los waiters`() {
        val e = env()
        e.failFetch = true
        val v1 = view(e, "https://x/a.png")
        val v2 = view(e, "https://x/a.png")
        e.svc.load(1, v1, "https://x/a.png", 100)
        e.svc.load(2, v2, "https://x/a.png", 100)
        e.pump()
        assertEquals(2, e.delivered.size)
        assertTrue(e.delivered.all { it.second == null })
        // ADR-0204: el renderer recibe el resultado (null = fallo) y
        // decide fallback/`error`; antes solo sabía que "algo" llegó.
        assertEquals(2, e.settled.size)
        assertTrue(e.settled.all { it == null })
        assertEquals(0, e.svc.stats()["inFlight"])
    }

    @Test
    fun `liveBytes cuenta bitmaps entregados y descuenta al purgar`() {
        val e = env()
        val v = view(e, "https://x/a.png")
        e.svc.load(1, v, "https://x/a.png", 100)
        e.pump()
        val live = e.svc.stats()["liveBytes"]!!
        assertTrue(live > 0)
        e.svc.removeView(v)
        assertEquals(0, e.svc.stats()["liveBytes"])
    }

    @Test
    fun `waiters acotados por request`() {
        val e = env()
        val views =
                (0 until ElurImageService.MAX_WAITERS_PER_REQUEST + 20).map {
                    view(e, "https://x/a.png")
                }
        views.forEachIndexed { i, v -> e.svc.load(i, v, "https://x/a.png", 100) }
        e.pump()
        // solo los primeros MAX waiters reciben
        assertEquals(ElurImageService.MAX_WAITERS_PER_REQUEST, e.delivered.size)
    }

    @Test
    fun `entrega a nodo muerto se cancela`() {
        val e = env()
        val v = view(e, "https://x/a.png")
        e.svc.load(1, v, "https://x/a.png", 100)
        e.alive.remove(v) // deleteNode durante fetch
        e.pump()
        assertTrue(e.delivered.isEmpty())
    }

    @Test
    fun `fetchRemoteDecoded delegado mantiene waiters y entrega`() {
        // ADR-0115: el path Coil delega fetch+decode — la identidad de
        // request, waiters dedup y la entrega por generación no cambian.
        val e = env()
        val delegated = mutableListOf<Pair<String, Int>>()
        val svc =
                ElurImageService<FakeView, FakeBmp>(
                        submit = { e.tasks.addLast(it) },
                        postMain = { e.main.addLast(it) },
                        fetchRemote = { error("delegado — no debe llamarse") },
                        fetchLocal = { it.toByteArray() },
                        decode = { _, _ -> error("delegado — no debe llamarse") },
                        setImage = { v, b -> e.delivered += v to b },
                        tagOf = { it.tag },
                        isAlive = { _, v -> v in e.alive },
                        byteCountOf = { it.bytes },
                        decodeBase64 = { it.toByteArray() },
                        log = { _, _ -> },
                        fetchRemoteDecoded = { src, px ->
                            delegated += src to px
                            FakeBmp(8)
                        },
                )
        val v1 = view(e, "https://x/a.png")
        val v2 = view(e, "https://x/a.png")
        svc.load(1, v1, "https://x/a.png", 100)
        svc.load(2, v2, "https://x/a.png", 100)
        e.pump()
        // single-flight: UNA llamada delegada para dos waiters
        assertEquals(1, delegated.size)
        assertEquals("https://x/a.png" to 128, delegated[0])
        assertEquals(2, e.delivered.size)
    }

    @Test
    fun `destBucket cuantiza potencias de dos`() {
        assertEquals(ElurImageService.MAX_IMAGE_SIDE, ElurImageService.destBucket(0))
        assertEquals(64, ElurImageService.destBucket(10))
        assertEquals(128, ElurImageService.destBucket(100))
        assertEquals(1024, ElurImageService.destBucket(900))
        assertEquals(1024, ElurImageService.destBucket(9000))
    }
}
