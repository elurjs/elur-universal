package com.elur.universal

import android.app.Activity
import android.graphics.Typeface
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/**
 * Pantalla de avisos OSS (THIRD_PARTY_NOTICES → assets/oss-notices.txt,
 * materializado por gen-host-integration). Nativa a propósito: la pantalla
 * debe existir aunque el motor JS no haya arrancado, y no depende de que
 * la app monte una ruta concreta.
 *
 * Acceso: deep link reservado `scheme://app/_licenses` — MainActivity lo
 * intercepta antes del dispatch al router JS. Las apps consumidoras lo
 * enlazan desde su propia pantalla de ajustes/legal.
 */
class ElurLicensesActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val dp = resources.displayMetrics.density

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(0xFFFAFAFC.toInt())
        }

        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding((16 * dp).toInt(), (14 * dp).toInt(), (16 * dp).toInt(), (14 * dp).toInt())
            setBackgroundColor(0xFFFFFFFF.toInt())
        }
        val back = TextView(this).apply {
            text = "‹"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 28f)
            setTextColor(0xFF222228.toInt())
            setPadding(0, 0, (16 * dp).toInt(), 0)
            setOnClickListener { finish() }
        }
        val title = TextView(this).apply {
            text = "Licencias de código abierto"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
            setTextColor(0xFF222228.toInt())
            setTypeface(typeface, Typeface.BOLD)
        }
        header.addView(back)
        header.addView(title)
        root.addView(header, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        val divider = android.view.View(this).apply { setBackgroundColor(0xFFE4E4EA.toInt()) }
        root.addView(divider, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, (0.5f * dp).toInt().coerceAtLeast(1)))

        val body = TextView(this).apply {
            text = loadNotices()
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setTextColor(0xFF33333B.toInt())
            typeface = Typeface.MONOSPACE
            setPadding((16 * dp).toInt(), (14 * dp).toInt(), (16 * dp).toInt(), (24 * dp).toInt())
            setTextIsSelectable(true)
        }
        val scroll = ScrollView(this).apply { addView(body) }
        root.addView(scroll, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        setContentView(root)
    }

    private fun loadNotices(): String = runCatching {
        assets.open("oss-notices.txt").bufferedReader().use { it.readText() }
    }.getOrElse {
        "Sin avisos de terceros empaquetados.\n\n" +
            "El build copia THIRD_PARTY_NOTICES.md del proyecto a " +
            "assets/oss-notices.txt (cli/gen-host-integration.mjs)."
    }
}
