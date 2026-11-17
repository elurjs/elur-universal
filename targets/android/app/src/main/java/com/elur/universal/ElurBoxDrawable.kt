package com.elur.universal

import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.Drawable
import kotlin.math.cos
import kotlin.math.sin

internal class LinearGradientSpec(
    val angleDeg: Float,
    val colors: IntArray,
    val positions: FloatArray?,
)

/**
 * ADR-0131 — fondo (color plano + gradiente lineal) + bordes por lado + radios
 * por esquina, todo en px físicos (el caller multiplica por density).
 */
internal class ElurBoxDrawable(
    var fill: Int = 0,
    var radiusPx: Float = 0f,
    // 8 valores [tlX, tlY, trX, trY, brX, brY, blX, blY]; null = usa radiusPx uniforme.
    val cornerRadii: FloatArray? = null,
    val gradient: LinearGradientSpec? = null,
    // top, right, bottom, left — ancho en px (0 = sin borde)
    val borderW: FloatArray = floatArrayOf(0f, 0f, 0f, 0f),
    val borderC: IntArray = intArrayOf(0, 0, 0, 0),
) : Drawable() {

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val outline = Path()
    private val rect = RectF()

    private fun hasAnyRadius(): Boolean =
        if (cornerRadii != null) cornerRadii.any { it > 0f } else radiusPx > 0f

    private fun buildOutline(target: RectF) {
        outline.reset()
        if (cornerRadii != null) {
            outline.addRoundRect(target, cornerRadii, Path.Direction.CW)
        } else {
            outline.addRoundRect(target, radiusPx, radiusPx, Path.Direction.CW)
        }
    }

    private fun makeShader(bounds: RectF, g: LinearGradientSpec): Shader {
        // Ángulo CSS: 0deg = abajo→arriba, 90deg = izq→der, 180deg = arriba→abajo.
        val rad = Math.toRadians((g.angleDeg - 90f).toDouble())
        val dx = cos(rad).toFloat()
        val dy = sin(rad).toFloat()
        val cx = bounds.centerX()
        val cy = bounds.centerY()
        val halfLen = (kotlin.math.abs(bounds.width() * dx) +
            kotlin.math.abs(bounds.height() * dy)) / 2f
        return LinearGradient(
            cx - dx * halfLen,
            cy - dy * halfLen,
            cx + dx * halfLen,
            cy + dy * halfLen,
            g.colors,
            g.positions,
            Shader.TileMode.CLAMP,
        )
    }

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
        val rounded = hasAnyRadius()
        if (fill != 0 || gradient != null || !hasBorder) {
            paint.style = Paint.Style.FILL
            if (gradient != null && gradient.colors.size >= 2) {
                paint.color = 0xFFFFFFFF.toInt()
                paint.shader = makeShader(rect, gradient)
            } else {
                paint.shader = null
                paint.color = fill
            }
            if (rounded) {
                buildOutline(rect)
                canvas.drawPath(outline, paint)
            } else {
                canvas.drawRect(rect, paint)
            }
            paint.shader = null
        }
        if (!hasBorder) return
        paint.style = Paint.Style.STROKE
        if (uniformBorder()) {
            paint.color = borderC[0]
            paint.strokeWidth = borderW[0]
            val inset = borderW[0] / 2f
            val r = RectF(rect).apply { inset(inset, inset) }
            if (rounded) {
                if (cornerRadii != null) {
                    val insetRadii = FloatArray(8) { (cornerRadii[it] - inset).coerceAtLeast(0f) }
                    outline.reset()
                    outline.addRoundRect(r, insetRadii, Path.Direction.CW)
                    canvas.drawPath(outline, paint)
                } else {
                    canvas.drawRoundRect(r, radiusPx, radiusPx, paint)
                }
            } else {
                canvas.drawRect(r, paint)
            }
            return
        }
        val save = canvas.save()
        if (rounded) {
            buildOutline(rect)
            canvas.clipPath(outline)
        }
        val edges = arrayOf(
            floatArrayOf(rect.left, rect.top, rect.right, rect.top),
            floatArrayOf(rect.right, rect.top, rect.right, rect.bottom),
            floatArrayOf(rect.right, rect.bottom, rect.left, rect.bottom),
            floatArrayOf(rect.left, rect.bottom, rect.left, rect.top),
        )
        for (i in 0..3) {
            val w = borderW[i]
            if (w <= 0f) continue
            paint.color = borderC[i]
            paint.strokeWidth = w
            val e = edges[i]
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
