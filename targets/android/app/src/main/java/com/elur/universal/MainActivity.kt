package com.elur.universal

import android.app.Activity
import android.os.Bundle
import android.widget.FrameLayout
import com.facebook.soloader.SoLoader

/**
 * Tracer bullet M0.6 — QuickJS-ng estático + Platform Views. Evals: elurSignals.js + elurApp.js
 * (reconciler + ui + host + counter).
 */
class MainActivity : Activity() {
    private lateinit var renderer: ElurRenderer

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        SoLoader.init(this, false) // requerido por Yoga antes de crear nodos

        // Edge-to-edge: el contenido dibuja bajo status/nav bar; los insets
        // se reparten en ElurRenderer (status → padding top del container,
        // nav bar → padding interno de la BottomNavigationView).
        window.setDecorFitsSystemWindows(false)
        androidx.core.view.WindowInsetsControllerCompat(window, window.decorView)
                .isAppearanceLightStatusBars = true

        val container = FrameLayout(this)
        setContentView(container)

        // Platform views: "web:webview" → WebView real
        ElurRenderer.PlatformViews.register("web", "webview") { ctx -> android.webkit.WebView(ctx) }

        renderer = ElurRenderer(container, ElurBridge)

        val signalsSource = assets.open("elurSignals.js").bufferedReader().use { it.readText() }
        val appSource = assets.open("elurApp.js").bufferedReader().use { it.readText() }

        ElurBridge.init(renderer, signalsSource, appSource)
    }

    @Deprecated("Shell mínimo — el back real lo materializa el shell nativo (Phase 1)")
    override fun onBackPressed() {
        ElurBridge.callHandler("__elur_back")
    }

    override fun onDestroy() {
        super.onDestroy()
        ElurBridge.destroy()
    }
}
