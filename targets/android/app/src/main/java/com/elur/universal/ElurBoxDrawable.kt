package com.elur.universal

import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.drawable.Drawable

/**
 * ADR-0131 — fondo + bordes por lado + radio de esquinas, todo en px
 * físicos (el caller multiplica por density). Sustituye al
 * GradientDrawable uniforme: Yoga ya reservó el espacio de cada borde,
 * aquí solo se pinta.
 *
 * Bordes por lado: cada lado se dibuja como rect recortado por el
 * outline redondeado. En las esquinas gana el lado pintado después
 * (top, right, bottom, left — CSS mitra la diagonal; diferencia
 * visible solo con anchos/colores distintos por lado, caso `approx`
 * documentado en la capacidad).
 */
internal class ElurBoxDrawable(
    var fill: Int = 0,
    var radiusPx: Float = 0f,
    // top, right, bottom, left — ancho en px (0 = sin borde)
    val borderW: FloatArray = floatArrayOf(0f, 0f, 0f, 0f),
    val borderC: IntArray = intArrayOf(0, 0, 0, 0),
) : Drawable() {

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val outline = Path()
    private val rect = RectF()

    /** true si los cuatro bordes tienen el mismo ancho y color. */
    private fun uniformBorder(): Boolean =
        borderW[0] == borderW[1] && borderW[1] == borderW[2] &&
            borderW[2] == borderW[3] &&
            borderC[0] == borderC[1] && borderC[1] == borderC[2] &&
            borderC[2] == borderC[3]

    override fun draw(canvas: Canvas) {
        rect.set(bounds)
        if (rect.isEmpty) return
        val hasBorder = borderW.any { it > 0f }
        if (fill != 0 || !hasBorder) {
            paint.style = Paint.Style.FILL
            paint.color = fill
            if (radiusPx > 0f) {
                outline.reset()
                outline.addRoundRect(rect, radiusPx, radiusPx, Path.Direction.CW)
                canvas.drawPath(outline, paint)
            } else {
                canvas.drawRect(rect, paint)
            }
        }
        if (!hasBorder) return
        paint.style = Paint.Style.STROKE
        if (uniformBorder()) {
            // Trazo uniforme con radio — crisp, mitrado por la GPU.
            paint.color = borderC[0]
            paint.strokeWidth = borderW[0]
            val inset = borderW[0] / 2f
            val r = RectF(rect).apply { inset(inset, inset) }
            if (radiusPx > 0f) canvas.drawRoundRect(r, radiusPx, radiusPx, paint)
            else canvas.drawRect(r, paint)
            return
        }
        // Por lado: clip al outline para que el radio recorte las
        // esquinas; cada lado es un rect del ancho pedido.
        val save = canvas.save()
        if (radiusPx > 0f) {
            outline.reset()
            outline.addRoundRect(rect, radiusPx, radiusPx, Path.Direction.CW)
            canvas.clipPath(outline)
        }
        val edges = arrayOf(
            floatArrayOf(rect.left, rect.top, rect.right, rect.top),       // top
            floatArrayOf(rect.right, rect.top, rect.right, rect.bottom), // right
            floatArrayOf(rect.right, rect.bottom, rect.left, rect.bottom),// bottom
            floatArrayOf(rect.left, rect.bottom, rect.left, rect.top),   // left
        )
        for (i in 0..3) {
            val w = borderW[i]
            if (w <= 0f) continue
            paint.color = borderC[i]
            paint.strokeWidth = w
            val e = edges[i]
            // Línea en el centro del borde — el ancho crece hacia dentro.
            val half = w / 2f
            val x1 = if (i == 1) e[0] - half else if (i == 3) e[0] + half else e[0]
            val x2 = if (i == 1) e[2] - half else if (i == 3) e[2] + half else e[2]
            val y1 = if (i == 0) e[1] + half else if (i == 2) e[1] - half else e[1]
            val y2 = if (i == 0) e[3] + half else if (i == 2) e[3] - half else e[3]
            canvas.drawLine(x1, y1, x2, y2, paint)
        }
        canvas.restoreToCount(save)
    }

    override fun setAlpha(alpha: Int) {
        paint.alpha = alpha
        invalidateSelf()
    }

    override fun setColorFilter(colorFilter: ColorFilter?) {
        paint.colorFilter = colorFilter
        invalidateSelf()
    }

    @Deprecated("Deprecated in Java")
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
}
