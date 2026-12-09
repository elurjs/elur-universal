package com.elur.universal

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.util.Log
import android.view.View
import android.widget.FrameLayout
import androidx.core.graphics.PathParser
import org.json.JSONArray

/**
 * Nodo `canvas` (ADR-0020): wrapper que elige superficie por `renderPolicy` (ADR-0123, §5.6).
 * `auto`/`native` → [ViewsCanvasImpl] (replay sobre android.graphics.Canvas, Platform Views);
 * `custom` → [ElurSkiaCanvasView] (replay del MISMO draw-list sobre libskia raster). `custom` sin
 * la cap `skia` (libelur-skia.so ausente) degrada a views con warn — nunca crash.
 */
class ElurCanvasView(context: Context) : FrameLayout(context) {

    private var impl: View = ViewsCanvasImpl(context)
    private var commands: JSONArray? = null
    private var policy: String = "auto"

    init {
        addView(impl, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    }

    fun setCommands(cmds: JSONArray) {
        commands = cmds
        forward()
    }

    fun setRenderPolicy(p: String) {
        if (p == policy) return
        policy = p
        val want = p == "custom"
        val have = impl is ElurSkiaCanvasView
        if (want == have) return
        if (want && !ElurSkiaCanvasView.isAvailable) {
            Log.w("ElurCanvas", "renderPolicy='custom' sin cap skia — degradando a views")
            return
        }
        impl = if (want) ElurSkiaCanvasView(context) else ViewsCanvasImpl(context)
        removeAllViews()
        addView(impl, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        forward()
    }

    private fun forward() {
        val cmds = commands ?: return
        when (val v = impl) {
            is ElurSkiaCanvasView -> v.setCommands(cmds)
            is ViewsCanvasImpl -> v.setCommands(cmds)
        }
    }
}

/** Replay del draw-list ADR-0020 sobre android.graphics.Canvas (Platform Views). */
private class ViewsCanvasImpl(context: Context) : View(context) {

    private var commands: JSONArray? = null
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)

    fun setCommands(cmds: JSONArray) {
        commands = cmds
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val cmds = commands ?: return
        // ADR-0129: el draw-list está en unidades lógicas (como el layout,
        // ADR-0120) — se escala el lienzo una vez, no cada magnitud.
        val density = resources.displayMetrics.density
        canvas.save()
        canvas.scale(density, density)
        try {
            drawCommands(canvas, cmds)
        } finally {
            canvas.restore()
        }
    }

    private fun drawCommands(canvas: Canvas, cmds: JSONArray) {
        for (i in 0 until cmds.length()) {
            val c = cmds.optJSONObject(i) ?: continue
            when (c.optString("op")) {
                "clear" -> {
                    if (c.has("color")) {
                        canvas.drawColor(parseElurColor(c.optString("color"), Color.BLACK))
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
                        paint.color = parseElurColor(c.optString("fill"), Color.BLACK)
                        if (radius > 0f) canvas.drawRoundRect(r, radius, radius, paint)
                        else canvas.drawRect(r, paint)
                    }
                    if (c.has("stroke")) {
                        paint.style = Paint.Style.STROKE
                        paint.color = parseElurColor(c.optString("stroke"), Color.BLACK)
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
                        paint.color = parseElurColor(c.optString("fill"), Color.BLACK)
                        canvas.drawCircle(x, y, r, paint)
                    }
                    if (c.has("stroke")) {
                        paint.style = Paint.Style.STROKE
                        paint.color = parseElurColor(c.optString("stroke"), Color.BLACK)
                        paint.strokeWidth = c.optDouble("lineWidth", 1.0).toFloat()
                        canvas.drawCircle(x, y, r, paint)
                        paint.style = Paint.Style.FILL
                    }
                }
                "line" -> {
                    paint.style = Paint.Style.STROKE
                    paint.color = parseElurColor(c.optString("stroke", "#000000"), Color.BLACK)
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
                "arc" -> {
                    val x = c.optDouble("x").toFloat()
                    val y = c.optDouble("y").toFloat()
                    val r = c.optDouble("r").toFloat()
                    val startDeg = Math.toDegrees(c.optDouble("startAngle", 0.0)).toFloat()
                    val endDeg = Math.toDegrees(c.optDouble("endAngle", Math.PI * 2)).toFloat()
                    val sweep = endDeg - startDeg
                    val oval = RectF(x - r, y - r, x + r, y + r)
                    if (c.has("fill")) {
                        paint.style = Paint.Style.FILL
                        paint.color = parseElurColor(c.optString("fill"), Color.BLACK)
                        canvas.drawArc(oval, startDeg, sweep, true, paint)
                    }
                    if (c.has("stroke")) {
                        paint.style = Paint.Style.STROKE
                        paint.strokeCap = Paint.Cap.ROUND
                        paint.color = parseElurColor(c.optString("stroke"), Color.BLACK)
                        paint.strokeWidth = c.optDouble("lineWidth", 1.0).toFloat()
                        canvas.drawArc(oval, startDeg, sweep, false, paint)
                        paint.style = Paint.Style.FILL
                    }
                }
                "path", "svgPath" -> {
                    val p: Path? = PathParser.createPathFromPathData(c.optString("d"))
                    if (p != null) {
                        if (c.has("fill")) {
                            paint.style = Paint.Style.FILL
                            paint.color = parseElurColor(c.optString("fill"), Color.BLACK)
                            canvas.drawPath(p, paint)
                        }
                        if (c.has("stroke")) {
                            paint.style = Paint.Style.STROKE
                            paint.strokeCap = Paint.Cap.ROUND
                            paint.strokeJoin = Paint.Join.ROUND
                            paint.color = parseElurColor(c.optString("stroke"), Color.BLACK)
                            paint.strokeWidth = c.optDouble("lineWidth", 1.0).toFloat()
                            canvas.drawPath(p, paint)
                            paint.style = Paint.Style.FILL
                        }
                    }
                }
                "text" -> {
                    paint.color = parseElurColor(c.optString("color", "#000000"), Color.BLACK)
                    paint.textSize = c.optDouble("size", 14.0).toFloat()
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
}
