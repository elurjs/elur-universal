package com.elur.universal

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.view.View
import androidx.core.graphics.PathParser
import org.json.JSONArray

/**
 * View de `canvas` (ADR-0020): replay del draw-list sobre android.graphics.Canvas (Platform Views).
 * El path Skia (opt-in, renderer del árbol completo) consume el MISMO vocabulario de comandos —
 * solo cambia la superficie.
 *
 * Los comandos llegan como JSONArray vía prop `draw` (update-props). Cada comando lleva su pintura
 * (fill/stroke/lineWidth) — replay determinista, sin estado ambiente.
 */
class ElurCanvasView(context: Context) : View(context) {

    private var commands: JSONArray? = null
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)

    fun setCommands(cmds: JSONArray) {
        commands = cmds
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val cmds = commands ?: return
        for (i in 0 until cmds.length()) {
            val c = cmds.optJSONObject(i) ?: continue
            when (c.optString("op")) {
                "clear" -> {
                    if (c.has("color")) {
                        canvas.drawColor(parseColor(c.optString("color")))
                    } else {
                        canvas.drawColor(Color.TRANSPARENT, android.graphics.PorterDuff.Mode.CLEAR)
                    }
                }
                "rect" -> {
                    val x = c.optDouble("x").toFloat()
                    val y = c.optDouble("y").toFloat()
                    val r =
                            RectF(
                                    x,
                                    y,
                                    x + c.optDouble("w").toFloat(),
                                    y + c.optDouble("h").toFloat()
                            )
                    val radius = c.optDouble("radius", 0.0).toFloat()
                    if (c.has("fill")) {
                        paint.style = Paint.Style.FILL
                        paint.color = parseColor(c.optString("fill"))
                        if (radius > 0f) canvas.drawRoundRect(r, radius, radius, paint)
                        else canvas.drawRect(r, paint)
                    }
                    if (c.has("stroke")) {
                        paint.style = Paint.Style.STROKE
                        paint.color = parseColor(c.optString("stroke"))
                        paint.strokeWidth = c.optDouble("lineWidth", 1.0).toFloat()
                        if (radius > 0f) canvas.drawRoundRect(r, radius, radius, paint)
                        else canvas.drawRect(r, paint)
                        paint.style = Paint.Style.FILL
                    }
                }
                "circle" -> {
                    val x = c.optDouble("x").toFloat()
                    val y = c.optDouble("y").toFloat()
                    val r = c.optDouble("r").toFloat()
                    if (c.has("fill")) {
                        paint.style = Paint.Style.FILL
                        paint.color = parseColor(c.optString("fill"))
                        canvas.drawCircle(x, y, r, paint)
                    }
                    if (c.has("stroke")) {
                        paint.style = Paint.Style.STROKE
                        paint.color = parseColor(c.optString("stroke"))
                        paint.strokeWidth = c.optDouble("lineWidth", 1.0).toFloat()
                        canvas.drawCircle(x, y, r, paint)
                        paint.style = Paint.Style.FILL
                    }
                }
                "line" -> {
                    paint.style = Paint.Style.STROKE
                    paint.color = parseColor(c.optString("stroke", "#000000"))
                    paint.strokeWidth = c.optDouble("lineWidth", 1.0).toFloat()
                    canvas.drawLine(
                            c.optDouble("x1").toFloat(),
                            c.optDouble("y1").toFloat(),
                            c.optDouble("x2").toFloat(),
                            c.optDouble("y2").toFloat(),
                            paint
                    )
                    paint.style = Paint.Style.FILL
                }
                "path" -> {
                    val p: Path? = PathParser.createPathFromPathData(c.optString("d"))
                    if (p != null) {
                        if (c.has("fill")) {
                            paint.style = Paint.Style.FILL
                            paint.color = parseColor(c.optString("fill"))
                            canvas.drawPath(p, paint)
                        }
                        if (c.has("stroke")) {
                            paint.style = Paint.Style.STROKE
                            paint.color = parseColor(c.optString("stroke"))
                            paint.strokeWidth = c.optDouble("lineWidth", 1.0).toFloat()
                            canvas.drawPath(p, paint)
                            paint.style = Paint.Style.FILL
                        }
                    }
                }
                "text" -> {
                    paint.color = parseColor(c.optString("color", "#000000"))
                    paint.textSize =
                            c.optDouble("size", 14.0).toFloat() * resources.displayMetrics.density
                    paint.textAlign =
                            when (c.optString("align", "left")) {
                                "center" -> Paint.Align.CENTER
                                "right" -> Paint.Align.RIGHT
                                else -> Paint.Align.LEFT
                            }
                    canvas.drawText(
                            c.optString("text"),
                            c.optDouble("x").toFloat(),
                            c.optDouble("y").toFloat(),
                            paint
                    )
                    paint.textAlign = Paint.Align.LEFT
                }
                "save" -> canvas.save()
                "restore" -> canvas.restore()
                "translate" ->
                        canvas.translate(c.optDouble("x").toFloat(), c.optDouble("y").toFloat())
                "rotate" -> canvas.rotate(c.optDouble("deg").toFloat())
                "scale" ->
                        canvas.scale(
                                c.optDouble("x").toFloat(),
                                if (c.has("y")) c.optDouble("y").toFloat()
                                else c.optDouble("x").toFloat()
                        )
            }
        }
    }

    private fun parseColor(s: String): Int =
            try {
                Color.parseColor(s)
            } catch (e: IllegalArgumentException) {
                Color.BLACK
            }
}
