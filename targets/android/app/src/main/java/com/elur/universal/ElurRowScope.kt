package com.elur.universal

import android.content.Context
import android.view.View
import android.view.ViewGroup

/**
 * ADR-0121: contenedor de fila posicionado por Yoga — sustituye al
 * LinearLayout/FrameLayout del mini-flex. No mide ni posiciona por
 * reglas propias: lee los rects que [ElurRowLayout.layout] calculó para
 * su árbol compartido y despacha bounds exactos a las hijas.
 *
 * Cada scope corresponde a un nodo contenedor de la plantilla
 * (row/column/list); comparte el [ElurRowLayout.RowTree] del holder y
 * conoce su `nodeKey` (el pseudo-id negativo por instancia). La scope
 * raíz (`isTreeRoot`) es la que invoca el cálculo al medir.
 */
class ElurRowScope(context: Context) : ViewGroup(context) {

    var rowTree: ElurRowLayout.RowTree? = null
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
        val wMode = MeasureSpec.getMode(widthMeasureSpec)
        val wSize = MeasureSpec.getSize(widthMeasureSpec)
        if (isTreeRoot) {
            // ADR-0121 — el spec dicta cómo el árbol resuelve el ancho
            // raíz: EXACTLY (MATCH_PARENT vertical) lo fuerza; AT_MOST/
            // UNSPECIFIED (WRAP_CONTENT horizontal) deja el ancho al
            // template y clampea el resultado al bound. -1 = libre
            // (UNSPECIFIED: MeasureSpec.getSize reporta 0 y apagaría
            // la fila entera).
            ElurRowLayout.layout(
                    tree,
                    if (wMode == MeasureSpec.UNSPECIFIED) -1f else wSize.toFloat(),
                    wMode == MeasureSpec.EXACTLY
            )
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
        val hSize = MeasureSpec.getSize(heightMeasureSpec)
        val rootRect = if (isTreeRoot) tree.rects[nodeKey] else null
        val w =
                if (wMode == MeasureSpec.EXACTLY) wSize
                else rootRect?.get(2)?.let {
                    if (wMode == MeasureSpec.AT_MOST) minOf(it, wSize) else it
                } ?: wSize
        val h =
                when {
                    fixedHeightPx > 0 -> fixedHeightPx
                    rootRect != null -> rootRect[3]
                    else -> hSize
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
