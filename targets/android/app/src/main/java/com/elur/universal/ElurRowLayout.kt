package com.elur.universal

import android.view.View
import android.widget.TextView
import java.util.concurrent.ConcurrentHashMap

/**
 * ADR-0121: árboles Yoga por view-holder de [ElurListView] — sustituye al mini-flex
 * (LinearLayout/weight/gravity aproximado) por layout real de Yoga sobre la misma config del árbol
 * principal (unidades lógicas + PointScaleFactor).
 *
 * JNI: los símbolos `native*` se exportan desde `elurYoga.cpp`, que se compila dentro de
 * `elur-bridge` y `elur-bridge-hermes`. Este objeto no carga librería propia: la resolución lazy de
 * JNI encuentra los nombres en la lib del engine activo (cargada antes de que exista lista alguna).
 * Usar la otra lib sería un fallo real — su arena global distinta tendría `g_config`/`g_rowYoga`
 * sin inicializar.
 */
object ElurRowLayout {

    private external fun nativeTreeCreate(): Int
    private external fun nativeRowNode(tree: Int, key: Int, parentKey: Int, type: String)
    private external fun nativeRowStyle(
            tree: Int,
            key: Int,
            name: String,
            isNum: Boolean,
            num: Double,
            str: String?
    )
    private external fun nativeRowStyleReset(tree: Int, key: Int, name: String)
    private external fun nativeRowLayout(tree: Int, wPx: Float, forceWidth: Boolean): IntArray
    private external fun nativeRowFree(tree: Int)

    /**
     * Estado Kotlin de un árbol nativo: [rects] se rellena en cada [layout] (px, relativo al padre
     * del nodo) y [views] mapea la pseudo-key del nodo a la View reciclada que mide.
     */
    class RowTree(val treeId: Int) {
        val rects = HashMap<Int, IntArray>()
        val views = HashMap<Int, View>()
        var alive = true
    }

    /** treeId → estado — las scopes consultan rects y el callback de medida las views. */
    private val trees = ConcurrentHashMap<Int, RowTree>()

    fun treeCreate(): RowTree {
        val t = RowTree(nativeTreeCreate())
        trees[t.treeId] = t
        return t
    }

    fun treeFree(t: RowTree) {
        if (!t.alive) return
        t.alive = false
        trees.remove(t.treeId)
        nativeRowFree(t.treeId)
    }

    fun node(t: RowTree, key: Int, parentKey: Int, type: String) =
            nativeRowNode(t.treeId, key, parentKey, type)

    /**
     * Estilo desde la plantilla o un bind: `Number` → num, `null` → reset a Undefined/default,
     * cualquier otro → string enum/porcentaje.
     */
    fun style(t: RowTree, key: Int, name: String, value: Any?) {
        when (value) {
            null, org.json.JSONObject.NULL -> nativeRowStyleReset(t.treeId, key, name)
            is Number -> nativeRowStyle(t.treeId, key, name, true, value.toDouble(), null)
            else -> nativeRowStyle(t.treeId, key, name, false, 0.0, value.toString())
        }
    }

    /**
     * Calcula el layout del árbol con ancho `wPx` y llena [RowTree.rects] con [key]=[l,t,w,h] px
     * (convertidos en C++ con el mismo round que applyLayout). `wPx < 0` = ancho libre (spec
     * UNSPECIFIED — fila horizontal WRAP_CONTENT); `forceWidth` clava el ancho raíz al spec
     * (EXACTLY — fila MATCH_PARENT de lista vertical). Con AT_MOST el ancho del template manda
     * y la scope clampea al bound. Devuelve false si el árbol murió (lista reciclada tras un
     * template swap — la scope se re-infla antes de volver a medir).
     */
    fun layout(t: RowTree, wPx: Float, forceWidth: Boolean): Boolean {
        if (!t.alive) return false
        val flat = nativeRowLayout(t.treeId, wPx, forceWidth) ?: return false
        t.rects.clear()
        var i = 0
        while (i + 4 < flat.size) {
            t.rects[flat[i]] = intArrayOf(flat[i + 1], flat[i + 2], flat[i + 3], flat[i + 4])
            i += 5
        }
        return true
    }

    /**
     * Callback JNI desde `measureLeaf` (mismo thread que CalculateLayout — el de onMeasure): mide
     * la View real del nodo con los constraints que Yoga pasa ya convertidos a px y devuelve
     * `w<<32|h` como measureNode.
     */
    @Suppress("unused")
    fun measureRowNode(treeId: Int, key: Int, w: Float, wMode: Int, h: Float, hMode: Int): Long {
        val v = trees[treeId]?.views?.get(key) ?: return 0L
        v.measure(spec(w, wMode), spec(h, hMode))
        val mw = v.measuredWidth.coerceAtLeast(0)
        var mh = v.measuredHeight.coerceAtLeast(0)
        // ADR-0140: con line-height declarado la caja es lineCount×lh×textSize —
        // el widget reporta el extent natural de la última línea (~±0.8dp corto),
        // igual que StaticLayout en la hoja normal.
        if (v is TextView) {
            val lh = v.getTag(R.id.elur_line_height) as? Float
            if (lh != null && v.lineCount > 0) {
                mh =
                        Math.round(v.lineCount * lh * v.textSize) +
                                v.extendedPaddingTop +
                                v.extendedPaddingBottom
            }
        }
        return (mw.toLong() shl 32) or (mh.toLong() and 0xffffffffL)
    }

    /** YGMeasureMode → MeasureSpec: 0=Undefined→UNSPECIFIED, 1=Exactly, 2=AtMost. */
    private fun spec(v: Float, mode: Int): Int {
        val size = if (v.isFinite() && v > 0) kotlin.math.ceil(v.toDouble()).toInt() else 0
        return when (mode) {
            1 -> View.MeasureSpec.makeMeasureSpec(size, View.MeasureSpec.EXACTLY)
            2 -> View.MeasureSpec.makeMeasureSpec(size, View.MeasureSpec.AT_MOST)
            else -> View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
        }
    }
}
