package com.elur.universal

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.util.Log
import android.view.View
import org.json.JSONArray
import org.json.JSONObject

/**
 * Superficie Skia (raster CPU) para `canvas` con `renderPolicy:"custom"` (ADR-0123, §5.6).
 * El draw-list ADR-0020 se aplana a pools ([cmds]/[ints]/[floats]/[strs]) y libskia lo
 * replaya sobre un Bitmap del tamaño exacto de la View — JNI único por repintado.
 *
 * `isAvailable` = cap `skia`: false si libelur-skia.so no se linkeó al build
 * (prebuilt ausente) — el host degrada a Platform Views con warn, nunca crash.
 */
class ElurSkiaCanvasView(context: Context) : View(context) {

    companion object {
        private const val TAG = "ElurSkia"
        val isAvailable: Boolean by lazy {
            try {
                System.loadLibrary("elur-skia")
                true
            } catch (e: UnsatisfiedLinkError) {
                Log.w(TAG, "libelur-skia ausente — canvas 'custom' degrada a views")
                false
            }
        }

        @JvmStatic
        external fun nativeDraw(
                bitmap: Bitmap,
                cmds: IntArray,
                floats: FloatArray,
                ints: IntArray,
                strs: Array<String?>,
                density: Float
        ): Int
    }

    private var bitmap: Bitmap? = null
    private var encoded: Flattened? = null
    private var dirty = true

    fun setCommands(cmds: JSONArray) {
        encoded = flatten(cmds)
        dirty = true
        invalidate()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        if (w > 0 && h > 0) {
            bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            dirty = true
        }
    }

    override fun onDraw(canvas: Canvas) {
        val bm = bitmap ?: return
        val enc = encoded
        if (dirty && enc != null) {
            val rc =
                    nativeDraw(
                            bm, enc.cmds, enc.floats, enc.ints, enc.strs,
                            resources.displayMetrics.density)
            if (rc != 0) Log.w(TAG, "nativeDraw rc=$rc")
            dirty = false
        }
        canvas.drawBitmap(bm, 0f, 0f, null)
    }

    private class Flattened(
            val cmds: IntArray,
            val floats: FloatArray,
            val ints: IntArray,
            val strs: Array<String?>
    )

    private fun flatten(list: JSONArray): Flattened {
        val cmds = ArrayList<Int>(list.length() * 4)
        val ints = ArrayList<Int>()
        val floats = ArrayList<Float>()
        val strs = ArrayList<String?>()
        fun color(obj: JSONObject, key: String, hasFlag: Boolean): Int {
            val has = obj.has(key)
            if (hasFlag) ints.add(if (has) 1 else 0)
            ints.add(if (has) parseElurColor(obj.optString(key), Color.BLACK) else 0)
            return 0
        }
        for (i in 0 until list.length()) {
            val c = list.optJSONObject(i) ?: continue
            when (c.optString("op")) {
                "clear" -> {
                    cmds.add(0); cmds.add(2); cmds.add(0); cmds.add(0)
                    val has = c.has("color")
                    ints.add(if (has) 1 else 0)
                    ints.add(if (has) parseElurColor(c.optString("color"), Color.BLACK) else 0)
                }
                "rect" -> {
                    cmds.add(1); cmds.add(4); cmds.add(6); cmds.add(0)
                    color(c, "fill", true); color(c, "stroke", true)
                    floats.add(c.optDouble("x").toFloat()); floats.add(c.optDouble("y").toFloat())
                    floats.add(c.optDouble("w").toFloat()); floats.add(c.optDouble("h").toFloat())
                    floats.add(c.optDouble("radius", 0.0).toFloat())
                    floats.add(c.optDouble("lineWidth", 1.0).toFloat())
                }
                "circle" -> {
                    cmds.add(2); cmds.add(4); cmds.add(4); cmds.add(0)
                    color(c, "fill", true); color(c, "stroke", true)
                    floats.add(c.optDouble("x").toFloat()); floats.add(c.optDouble("y").toFloat())
                    floats.add(c.optDouble("r").toFloat())
                    floats.add(c.optDouble("lineWidth", 1.0).toFloat())
                }
                "line" -> {
                    cmds.add(3); cmds.add(1); cmds.add(5); cmds.add(0)
                    ints.add(parseElurColor(c.optString("stroke", "#000000"), Color.BLACK))
                    floats.add(c.optDouble("x1").toFloat()); floats.add(c.optDouble("y1").toFloat())
                    floats.add(c.optDouble("x2").toFloat()); floats.add(c.optDouble("y2").toFloat())
                    floats.add(c.optDouble("lineWidth", 1.0).toFloat())
                }
                "path" -> {
                    cmds.add(4); cmds.add(4); cmds.add(1); cmds.add(1)
                    color(c, "fill", true); color(c, "stroke", true)
                    floats.add(c.optDouble("lineWidth", 1.0).toFloat())
                    strs.add(c.optString("d"))
                }
                "text" -> {
                    cmds.add(5); cmds.add(1); cmds.add(3); cmds.add(2)
                    ints.add(parseElurColor(c.optString("color", "#000000"), Color.BLACK))
                    floats.add(c.optDouble("x").toFloat()); floats.add(c.optDouble("y").toFloat())
                    floats.add(c.optDouble("size", 14.0).toFloat())
                    strs.add(c.optString("text")); strs.add(c.optString("align", "left"))
                }
                "save" -> { cmds.add(6); cmds.add(0); cmds.add(0); cmds.add(0) }
                "restore" -> { cmds.add(7); cmds.add(0); cmds.add(0); cmds.add(0) }
                "translate" -> {
                    cmds.add(8); cmds.add(0); cmds.add(2); cmds.add(0)
                    floats.add(c.optDouble("x").toFloat()); floats.add(c.optDouble("y").toFloat())
                }
                "rotate" -> {
                    cmds.add(9); cmds.add(0); cmds.add(1); cmds.add(0)
                    floats.add(c.optDouble("deg").toFloat())
                }
                "scale" -> {
                    cmds.add(10); cmds.add(0); cmds.add(2); cmds.add(0)
                    floats.add(c.optDouble("x").toFloat())
                    floats.add(if (c.has("y")) c.optDouble("y").toFloat() else c.optDouble("x").toFloat())
                }
            }
        }
        return Flattened(
                cmds.toIntArray(),
                floats.toFloatArray(),
                ints.toIntArray(),
                strs.toTypedArray())
    }

}
