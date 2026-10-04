package com.elur.universal

import kotlin.math.max
import org.json.JSONObject

/**
 * ADR-0122: delegados de layout por subárbol — un nodo declara `layout: <name>` y el delegado
 * registrado resuelve (a) el tamaño de sus dims auto y (b) los rects de sus hijos directos, que
 * sustituyen a los de flex (patrón de los RenderObject custom de Flutter).
 *
 * Yoga 3.2.1 prohíbe hijos en nodos con measure func (assertFatal) — por eso la "caja opaca" no es
 * una measure func sino una fase post-pasada en `yogaLayoutIfDirty`: el nodo queda contenedor Yoga
 * normal, los hijos flex-layoutean (sus rects se descartan) y el delegado corre [measure] — sus
 * dims auto se materializan con `YGNodeStyleSet*` + recálculo — y [layout] para posicionar.
 *
 * El delegado corre en el hilo de layout (JS); sus lecturas de `customLayoutNodes`/`childOrder` son
 * estructuras concurrentes porque se escriben en main. Las medidas de hijos van por
 * [Ctx.measureChild] — CalculateLayout standalone del subárbol del hijo (los hijos siguen adjuntos;
 * el cálculo anidado solo re-derivar sus coords internas al ancho de columna).
 *
 * JNI: mismo patrón que `ElurRowYoga` — símbolos exportados desde elurYoga.cpp, resolución lazy
 * contra la lib del engine activo. Contrato de unidades: params en lógico (como los estilos),
 * measure/layout en px físicos (frontera JNI, igual que measureNode).
 */
object ElurCustomLayout {

    private external fun nativeMeasureChild(id: Int, wPx: Float, hPx: Float): IntArray?

    interface Delegate {
        /** Tamaño de la caja opaca en px [w,h] con el ancho/alto disponible que Yoga ofrece. */
        fun measure(node: Ctx, availW: Float, availH: Float): IntArray

        /**
         * Rects de los hijos directos en px, planos `[childId, l, t, w, h]*`, relativos al nodo.
         */
        fun layout(node: Ctx, w: Float, h: Float): IntArray
    }

    /** Contexto del nodo delegado: id, nombre, params del contrato e hijos en orden de insert. */
    class Ctx(
            val id: Int,
            val name: String,
            val params: JSONObject?,
            val children: List<Int>,
            private val density: Float,
            private val measurer: (Int, Float, Float) -> IntArray? = { cid, w, h ->
                nativeMeasureChild(cid, w, h)
            }
    ) {
        /** `Number` lógico → px físicos. */
        fun px(v: Any?): Float = (v as? Number)?.toFloat()?.times(density) ?: 0f

        /**
         * Mide el subárbol del hijo a `wPx` de ancho (hPx<0 = alto libre) y devuelve [w,h] px.
         * Corre el layout completo del subárbol — los hijos internos quedan listos para emitir.
         */
        fun measureChild(childId: Int, wPx: Float, hPx: Float = -1f): IntArray? =
                measurer(childId, wPx, hPx)
    }

    private val delegates = java.util.concurrent.ConcurrentHashMap<String, Delegate>()

    fun register(name: String, d: Delegate) {
        delegates[name] = d
    }

    fun delegate(name: String): Delegate? = delegates[name]

    init {
        register("masonry", MasonryDelegate)
        register("grid", GridDelegate)
    }
}

/**
 * Masonry de referencia: `columns` columnas de ancho igual repartiendo `gap`, cada hijo a la
 * columna más baja (greedy — clásico Pinterest). El hijo mide su subárbol Yoga al ancho de la
 * columna; su flex interno queda intacto — el delegado solo decide posición y ancho.
 */
object MasonryDelegate : ElurCustomLayout.Delegate {

    /** Rects completos en una pasada: `[i]`→(col, top, h) por hijo + fondos de columna. */
    private class Pass(
            val rects: IntArray,
            val colBottoms: FloatArray,
            val colW: Float,
            val gap: Float
    )

    private fun run(node: ElurCustomLayout.Ctx, availW: Float): Pass {
        val cols = max(1, node.params?.optInt("columns", 2) ?: 2)
        val gap = node.px(node.params?.opt("gap"))
        val colW = ((availW - gap * (cols - 1)) / cols).coerceAtLeast(0f)
        val bottoms = FloatArray(cols)
        val used = BooleanArray(cols)
        val rects = IntArray(node.children.size * 4) // childIdx, col, top, h
        node.children.forEachIndexed { i, cid ->
            val m = node.measureChild(cid, colW) ?: intArrayOf(0, 0)
            var col = 0
            for (c in 1 until cols) if (bottoms[c] < bottoms[col]) col = c
            val top = if (used[col]) bottoms[col] + gap else 0f
            bottoms[col] = top + m[1]
            used[col] = true
            rects[i * 4] = i
            rects[i * 4 + 1] = col
            rects[i * 4 + 2] = top.toInt()
            rects[i * 4 + 3] = m[1]
        }
        return Pass(rects, bottoms, colW, gap)
    }

    override fun measure(node: ElurCustomLayout.Ctx, availW: Float, availH: Float): IntArray {
        val p = run(node, availW)
        return intArrayOf(availW.toInt(), (p.colBottoms.max() ?: 0f).toInt())
    }

    override fun layout(node: ElurCustomLayout.Ctx, w: Float, h: Float): IntArray {
        val p = run(node, w)
        val flat = IntArray(p.rects.size / 4 * 5)
        var o = 0
        for (i in p.rects.indices step 4) {
            flat[o++] = node.children[p.rects[i]]
            flat[o++] = (p.rects[i + 1] * (p.colW + p.gap)).toInt()
            flat[o++] = p.rects[i + 2]
            flat[o++] = p.colW.toInt()
            flat[o++] = p.rects[i + 3]
        }
        return flat
    }
}

/**
 * Grid uniforme de referencia (§5.4): `columns` celdas de ancho igual repartiendo `gap`, cada hijo
 * en la celda `i/columns, i%columns`; la fila mide al hijo más alto. Sin spanning ni template-areas
 * — el grid completo queda para un delegado de módulo (mismo contrato).
 */
object GridDelegate : ElurCustomLayout.Delegate {

    private class Pass(
            val colW: Float,
            val rowHeights: FloatArray,
            val childHeights: IntArray,
            val gap: Float,
            val cols: Int
    )

    private fun run(node: ElurCustomLayout.Ctx, availW: Float): Pass {
        val cols = max(1, node.params?.optInt("columns", 2) ?: 2)
        val gap = node.px(node.params?.opt("gap"))
        val colW = ((availW - gap * (cols - 1)) / cols).coerceAtLeast(0f)
        val rows = (node.children.size + cols - 1) / cols
        val rowH = FloatArray(rows)
        val childH = IntArray(node.children.size)
        node.children.forEachIndexed { i, cid ->
            val m = node.measureChild(cid, colW) ?: intArrayOf(0, 0)
            childH[i] = m[1]
            val r = i / cols
            if (m[1] > rowH[r]) rowH[r] = m[1].toFloat()
        }
        return Pass(colW, rowH, childH, gap, cols)
    }

    override fun measure(node: ElurCustomLayout.Ctx, availW: Float, availH: Float): IntArray {
        val p = run(node, availW)
        var total = 0f
        p.rowHeights.forEachIndexed { r, rh -> total += rh + (if (r > 0) p.gap else 0f) }
        return intArrayOf(availW.toInt(), total.toInt())
    }

    override fun layout(node: ElurCustomLayout.Ctx, w: Float, h: Float): IntArray {
        val p = run(node, w)
        val tops = FloatArray(p.rowHeights.size)
        for (r in 1 until p.rowHeights.size) tops[r] = tops[r - 1] + p.rowHeights[r - 1] + p.gap
        val flat = IntArray(node.children.size * 5)
        var o = 0
        node.children.forEachIndexed { i, cid ->
            flat[o++] = cid
            flat[o++] = ((i % p.cols) * (p.colW + p.gap)).toInt()
            flat[o++] = tops[i / p.cols].toInt()
            flat[o++] = p.colW.toInt()
            flat[o++] = p.childHeights[i]
        }
        return flat
    }
}
