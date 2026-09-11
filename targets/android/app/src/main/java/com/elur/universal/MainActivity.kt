package com.elur.universal

import android.app.Activity
import android.os.Bundle
import android.widget.FrameLayout
import com.facebook.soloader.SoLoader

/**
 * QuickJS-ng (default) o Hermes V1 via extra "engine" en el intent (am start -e engine hermes).
 * Mismo JsBridge contract en ambos.
 */
class MainActivity : Activity() {
    private lateinit var renderer: ElurRenderer
    private var bridge: EngineBridge? = null

    private sealed class EngineBridge(val jsBridge: JsBridge) {
        abstract fun init(renderer: Any, signalsSource: String, appSource: String)
        abstract fun destroy()

        object QuickJS : EngineBridge(ElurBridge) {
            override fun init(renderer: Any, signalsSource: String, appSource: String) =
                    ElurBridge.init(renderer, signalsSource, appSource)
            override fun destroy() = ElurBridge.destroy()
        }

        object Hermes : EngineBridge(ElurBridgeHermes) {
            override fun init(renderer: Any, signalsSource: String, appSource: String) =
                    ElurBridgeHermes.init(renderer, signalsSource, appSource)
            override fun destroy() = ElurBridgeHermes.destroy()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        SoLoader.init(this, false) // requerido por Yoga antes de crear nodos

        // Edge-to-edge: el contenido dibuja bajo status/nav bar; los insets
        // se reparten en ElurRenderer (status → padding top del container,
        // nav bar → padding interno de la BottomNavigationView).
        window.setDecorFitsSystemWindows(false)
        androidx.core.view.WindowInsetsControllerCompat(window, window.decorView)
                .isAppearanceLightStatusBars = true

        val engine = intent.getStringExtra("engine") ?: "quickjs"
        bridge = if (engine == "hermes") EngineBridge.Hermes else EngineBridge.QuickJS

        val container = FrameLayout(this)
        setContentView(container)

        // Platform views: "web:webview" → WebView real
        ElurRenderer.PlatformViews.register("web", "webview") { ctx -> android.webkit.WebView(ctx) }

        renderer = ElurRenderer(container, bridge!!.jsBridge)

        val signalsSource = assets.open("elurSignals.js").bufferedReader().use { it.readText() }
        val appSource = assets.open("elurApp.js").bufferedReader().use { it.readText() }

        bridge!!.init(renderer, signalsSource, appSource)
    }

    @Deprecated("Shell mínimo — el back real lo materializa el shell nativo (Phase 1)")
    override fun onBackPressed() {
        bridge?.jsBridge?.callHandler("__elur_back")
    }

    override fun onDestroy() {
        super.onDestroy()
        bridge?.destroy()
    }
}
