package com.elur.universal

import android.content.Context
import android.view.View
import android.view.ViewGroup

/**
 * ADR-0121: contenedor de fila posicionado por Yoga — sustituye al
 * LinearLayout/FrameLayout del mini-flex. No mide ni posiciona por
 * reglas propias: lee los rects que [ElurRowYoga.layout] calculó para
 * su árbol compartido y despacha bounds exactos a las hijas.
 *
 * Cada scope corresponde a un nodo contenedor de la plantilla
 * (row/column/list); comparte el [ElurRowYoga.RowTree] del holder y
 * conoce su `nodeKey` (el pseudo-id negativo por instancia). La scope
 * raíz (`isTreeRoot`) es la que invoca el cálculo al medir.
 */
class YogaRowScope(context: Context) : ViewGroup(context) {

    var rowTree: ElurRowYoga.RowTree? = null
    var nodeKey = 0
    /** Solo la scope raíz: dispara el cálculo del árbol al medir. */
    var isTreeRoot = false
    /** Alto fijo de la fila raíz (rowHeight del template op, en px). */
    var fixedHeightPx = 0

    private val childKeys = HashMap<View, Int>()

    fun addKeyedChild(child: View, key: Int) {
        childKeys[child] = key
        addView(child)
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val tree = rowTree
        if (tree == null) {
            setMeasuredDimension(
                    MeasureSpec.getSize(widthMeasureSpec),
                    if (fixedHeightPx > 0) fixedHeightPx
                    else MeasureSpec.getSize(heightMeasureSpec)
            )
            return
        }
        if (isTreeRoot) {
            ElurRowYoga.layout(tree, MeasureSpec.getSize(widthMeasureSpec).toFloat())
        }
        for (i in 0 until childCount) {
            val child = getChildAt(i)
            val r = tree.rects[childKeys[child]]
            if (r != null && child.visibility != GONE) {
                child.measure(
                        MeasureSpec.makeMeasureSpec(r[2], MeasureSpec.EXACTLY),
                        MeasureSpec.makeMeasureSpec(r[3], MeasureSpec.EXACTLY)
                )
            } else if (child.visibility != GONE) {
                // Sin rect (aún no calculó): medida generosa — el primer
                // layout real la corrige antes de dibujar.
                child.measure(widthMeasureSpec, heightMeasureSpec)
            }
        }
        val w = MeasureSpec.getSize(widthMeasureSpec)
        val h =
                when {
                    fixedHeightPx > 0 -> fixedHeightPx
                    isTreeRoot -> tree.rects[nodeKey]?.get(3)
                            ?: MeasureSpec.getSize(heightMeasureSpec)
                    else -> MeasureSpec.getSize(heightMeasureSpec)
                }
        setMeasuredDimension(w, h)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val tree = rowTree ?: return
        for (i in 0 until childCount) {
            val child = getChildAt(i)
            val rect = tree.rects[childKeys[child]] ?: continue
            child.layout(rect[0], rect[1], rect[0] + rect[2], rect[1] + rect[3])
        }
    }
}
