package com.elur.universal

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * ADR-0122 — MasonryDelegate: el math del delegado de referencia corre sobre un `Ctx` con
 * `measureChild` inyectado (sin JNI). 2 columnas greedy: cada hijo a la más baja; gap entre items
 * de la misma columna; el box auto adopta el fondo de la columna más alta.
 */
class ElurCustomLayoutTest {

        /** heights[px] por hijo en orden de Ctx.children; el delegado pide [w,h] por id. */
        private fun ctx(children: List<Int>, heights: Map<Int, Int>, params: JSONObject?) =
                ElurCustomLayout.Ctx(
                        id = 1,
                        name = "masonry",
                        params = params,
                        children = children,
                        density = 1f,
                        measurer = { cid, _, _ -> intArrayOf(0, heights[cid] ?: 0) }
                )

        @Test
        fun `greedy asigna cada hijo a la columna mas baja`() {
                // colW = (500-10)/2 = 245; secuencia m1..m6 = el caso de examples/masonry.
                val c =
                        ctx(
                                children = listOf(10, 11, 12, 13, 14, 15),
                                heights =
                                        mapOf(
                                                10 to 60,
                                                11 to 30,
                                                12 to 90,
                                                13 to 45,
                                                14 to 75,
                                                15 to 40
                                        ),
                                params = JSONObject("""{"columns":2,"gap":10}""")
                        )
                val flat = MasonryDelegate.layout(c, 500f, 0f)
                val rects = LinkedHashMap<Int, IntArray>()
                for (i in flat.indices step 5) rects[flat[i]] =
                        intArrayOf(flat[i + 1], flat[i + 2], flat[i + 3], flat[i + 4])
                assertArrayEquals(intArrayOf(0, 0, 245, 60), rects[10]) // col0
                assertArrayEquals(
                        intArrayOf(255, 0, 245, 30),
                        rects[11]
                ) // col1: 60<0? no — col1 vacía
                assertArrayEquals(intArrayOf(255, 40, 245, 90), rects[12]) // col1 (30<60): 30+10
                assertArrayEquals(intArrayOf(0, 70, 245, 45), rects[13]) // col0 (60<130): 60+10
                assertArrayEquals(intArrayOf(0, 125, 245, 75), rects[14]) // col0 (115<130): 115+10
                assertArrayEquals(
                        intArrayOf(255, 140, 245, 40),
                        rects[15]
                ) // col1 (130<200): 130+10
        }

        @Test
        fun `measure devuelve el fondo de la columna mas alta`() {
                val c =
                        ctx(
                                children = listOf(1, 2, 3),
                                heights = mapOf(1 to 100, 2 to 50, 3 to 80),
                                params = JSONObject("""{"columns":2,"gap":0}""")
                        )
                // col0: h1=100; col1: h2=50, h3=50+0+80=130 → box=130 (columna más alta)
                val wh = MasonryDelegate.measure(c, 400f, 0f)
                assertEquals(400, wh[0])
                assertEquals(130, wh[1])
        }

        @Test
        fun `columns=1 apila sin gap por encima del primero y defaults a 2 sin params`() {
                val one =
                        ctx(
                                children = listOf(1, 2),
                                heights = mapOf(1 to 50, 2 to 60),
                                params = JSONObject("""{"columns":1,"gap":10}""")
                        )
                val flat = MasonryDelegate.layout(one, 300f, 0f)
                assertArrayEquals(intArrayOf(1, 0, 0, 300, 50), flat.copyOfRange(0, 5))
                assertArrayEquals(intArrayOf(2, 0, 60, 300, 60), flat.copyOfRange(5, 10))

                val noParams =
                        ctx(
                                children = listOf(1, 2),
                                heights = mapOf(1 to 10, 2 to 20),
                                params = null
                        )
                val flat2 = MasonryDelegate.layout(noParams, 100f, 0f)
                // 2 cols por defecto, gap=0: colW=50 — ambos en primera fila
                assertArrayEquals(intArrayOf(1, 0, 0, 50, 10), flat2.copyOfRange(0, 5))
                assertArrayEquals(intArrayOf(2, 50, 0, 50, 20), flat2.copyOfRange(5, 10))
        }

        @Test
        fun `grid posiciona por celda con fila al maximo de sus hijos`() {
                // colW=(310-20)/3=96; fila0 max=80 (h2), fila1 max=40 → tops 0, 90.
                val c =
                        ElurCustomLayout.Ctx(
                                id = 1,
                                name = "grid",
                                params = JSONObject("""{"columns":3,"gap":10}"""),
                                children = listOf(1, 2, 3, 4),
                                density = 1f,
                                measurer = { cid, _, _ ->
                                        intArrayOf(
                                                0,
                                                mapOf(1 to 50, 2 to 80, 3 to 20, 4 to 40)[cid] ?: 0
                                        )
                                }
                        )
                val flat = GridDelegate.layout(c, 310f, 0f)
                val rects = LinkedHashMap<Int, IntArray>()
                for (i in flat.indices step 5) rects[flat[i]] =
                        intArrayOf(flat[i + 1], flat[i + 2], flat[i + 3], flat[i + 4])
                assertArrayEquals(intArrayOf(0, 0, 96, 50), rects[1])
                assertArrayEquals(intArrayOf(106, 0, 96, 80), rects[2])
                assertArrayEquals(intArrayOf(213, 0, 96, 20), rects[3])
                assertArrayEquals(intArrayOf(0, 90, 96, 40), rects[4])

                val wh = GridDelegate.measure(c, 310f, 0f)
                assertEquals(310, wh[0])
                assertEquals(130, wh[1]) // 80 + gap 10 + 40
        }
}
