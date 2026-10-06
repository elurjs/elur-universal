package com.elur.universal

import android.content.Context
import android.graphics.Typeface
import android.widget.TextView
import androidx.core.graphics.TypefaceCompat
import org.json.JSONObject

/**
 * ADR-0135 — registro de fuentes de la app. `gen-host-integration` copia las declaradas en
 * `elur.app.json`/`elur.plugin.json` a `assets/fonts/` y emite `fonts.json`; este registro las
 * resuelve por nombre de familia a Typeface (createFromAsset, cacheado).
 *
 * `fontFamily` se parsea como stack CSS: `"Fraunces", serif` → se prueba cada nombre en orden —
 * registro → genérico (serif, sans-serif, monospace, cursive) → familia del sistema — y gana la
 * primera que resuelve. La medida off-UI (ADR-0116) usa el mismo Typeface vía el typeface de la
 * View, así layout y pintado no divergen.
 */
object ElurFontRegistry {
    private data class Face(val file: String, val weight: Int, val style: String)

    @Volatile private var loaded = false
    private val faces = HashMap<String, MutableList<Face>>()
    private val cache = HashMap<String, Typeface>()

    /** Pesos CSS → flags de Typeface.create (400 normal / 700 bold). */
    private fun faceWeight(w: Any?): Int =
            when (w) {
                is Number -> w.toInt()
                is String -> w.trim().split(" ").firstOrNull()?.toIntOrNull() ?: 400
                else -> 400
            }

    @Synchronized
    private fun ensureLoaded(context: Context) {
        if (loaded) return
        loaded = true
        try {
            val json = context.assets.open("fonts/fonts.json").bufferedReader().readText()
            val fonts = JSONObject(json).getJSONObject("fonts")
            for (family in fonts.keys()) {
                val list = mutableListOf<Face>()
                val arr = fonts.getJSONArray(family)
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    list.add(
                            Face(
                                    o.getString("file"),
                                    faceWeight(o.opt("weight")),
                                    o.optString("style", "normal"),
                            )
                    )
                }
                faces[family] = list
            }
        } catch (_: Exception) {
            /* sin fonts.json — registro vacío */
        }
    }

    /** Cara registrada más cercana a (weight, italic) de la familia. */
    private fun fromAssets(
            context: Context,
            family: String,
            weight: Int,
            italic: Boolean,
    ): Typeface? {
        ensureLoaded(context)
        val list = faces[family] ?: return null
        if (list.isEmpty()) return null
        val wantStyle = if (italic) "italic" else "normal"
        var best = list[0]
        var bestScore = Int.MAX_VALUE
        for (f in list) {
            var score = kotlin.math.abs(f.weight - weight) / 100
            if (f.style != wantStyle) score += 10
            if (score < bestScore) {
                bestScore = score
                best = f
            }
        }
        return cache.getOrPut("${best.file}|$weight|$italic") {
            val base = Typeface.createFromAsset(context.assets, "fonts/${best.file}")
            // TypefaceCompat.create aplica peso numérico en API <28
            // (Typeface.create(tf, weight, italic) solo existe ≥28).
            TypefaceCompat.create(context, base, weight, italic)
        }
    }

    /** Genéricos CSS → familia del sistema (mismos alias que Android). */
    private val GENERICS =
            mapOf(
                    "serif" to "serif",
                    "sans-serif" to "sans-serif",
                    "sans" to "sans-serif",
                    "monospace" to "monospace",
                    "cursive" to "cursive",
                    "system-ui" to "sans-serif",
            )

    /**
     * Resuelve un stack CSS (`'"Fraunces", serif'` o `system-ui`) a un Typeface: primera familia
     * del stack registrada, genérica conocida o instalada en el sistema; `Typeface.create(tf,
     * weight, italic)` aplica peso/cursiva sobre ella. Sin stack → null (default de la View).
     */
    fun resolve(
            context: Context,
            spec: String?,
            weight: Int,
            italic: Boolean,
    ): Typeface? {
        if (spec.isNullOrBlank()) return null
        for (raw in spec.split(",")) {
            val name = raw.trim().trim('"', '\'')
            if (name.isEmpty()) continue
            fromAssets(context, name, weight, italic)?.let {
                return it
            }
            val generic = GENERICS[name.lowercase()]
            if (generic != null) {
                return TypefaceCompat.create(
                        context,
                        Typeface.create(generic, Typeface.NORMAL),
                        weight,
                        italic
                )
            }
            // Familia del sistema (sans-serif-medium, serif-display…).
            val sys = Typeface.create(name, Typeface.NORMAL)
            if (sys != null && sys != Typeface.DEFAULT) {
                return TypefaceCompat.create(context, sys, weight, italic)
            }
        }
        return null
    }

    /** Tripleta tipográfica declarada por las props de la vista. */
    data class Spec(val family: String?, val weight: Int, val italic: Boolean)

    private fun specOf(view: TextView): Spec =
            (view.getTag(R.id.elur_font_spec) as? Spec) ?: Spec(null, 400, false)

    /**
     * `fontFamily`/`fontWeight`/`fontStyle` llegan como props separadas en cualquier orden — cada
     * una actualiza su campo del spec guardado en la vista y el typeface se resuelve de la tripleta
     * completa, así ninguna pisotea a las otras ni pierde el peso/cursiva ya aplicado.
     */
    fun applyFontFamily(view: TextView, spec: String?) {
        val s = specOf(view).copy(family = spec)
        view.setTag(R.id.elur_font_spec, s)
        applyTypeface(view, s)
    }

    fun applyFontWeight(view: TextView, value: Any?) {
        val w =
                when {
                    value.toString() == "bold" -> 700
                    value is Number -> value.toInt()
                    value?.toString()?.toIntOrNull() != null -> value.toString().toInt()
                    else -> 400
                }
        val s = specOf(view).copy(weight = w)
        view.setTag(R.id.elur_font_spec, s)
        applyTypeface(view, s)
    }

    fun applyFontStyle(view: TextView, value: Any?) {
        val s = specOf(view).copy(italic = value.toString() == "italic")
        view.setTag(R.id.elur_font_spec, s)
        applyTypeface(view, s)
    }

    private fun applyTypeface(view: TextView, s: Spec) {
        val tf =
                if (s.family != null) {
                    resolve(view.context, s.family, s.weight, s.italic)
                            ?: TypefaceCompat.create(
                                    view.context,
                                    Typeface.DEFAULT,
                                    s.weight,
                                    s.italic
                            )
                } else {
                    // Sin familia declarada: conservar la familia actual de la
                    // vista (default del sistema) y solo aplicar peso/cursiva.
                    TypefaceCompat.create(view.context, view.typeface, s.weight, s.italic)
                }
        view.typeface = tf
    }
}
