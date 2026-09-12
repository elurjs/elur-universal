package com.elur.universal

import android.app.Activity
import android.os.Bundle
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

        /** Camino .hbc: evalúa bytecode si los assets existen (ADR-0016) */
        class HermesHbc(private val signalsBc: ByteArray, private val appBc: ByteArray) :
                EngineBridge(ElurBridgeHermes) {
            override fun init(renderer: Any, signalsSource: String, appSource: String) =
                    ElurBridgeHermes.initBytecode(renderer, signalsBc, appBc)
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
        // appAsset extra permite cargar bundles de verificación (p.ej.
        // elurEncParity.js para P1-ENC) sin tocar el runtime.
        val appAsset = intent.getStringExtra("appAsset") ?: "elurApp.js"
        bridge =
                when {
                    engine != "hermes" -> EngineBridge.QuickJS
                    // .hbc solo para el bundle de producción; appAsset custom → source
                    appAsset != "elurApp.js" -> EngineBridge.Hermes
                    else ->
                            try {
                                val signalsBc =
                                        assets.open("elurSignals.hbc").use { it.readBytes() }
                                val appBc = assets.open("elurApp.hbc").use { it.readBytes() }
                                EngineBridge.HermesHbc(signalsBc, appBc)
                            } catch (e: Exception) {
                                EngineBridge.Hermes
                            }
                }

        // ElurShellView: edge-drag recognizer del swipe-back (ADR-0013)
        // — intercepta drag desde el borde izquierdo y lo conduce via
        // renderer (translationX directo, sin JS por move).
        val container = ElurShellView(this)
        setContentView(container)

        // Platform views: "web:webview" → WebView real
        ElurRenderer.PlatformViews.register("web", "webview") { ctx -> android.webkit.WebView(ctx) }

        // benchmark extra → silencia [binary-perf] por batch (DoD: sin
        // logging por frame en mediciones). Ej: -e benchmark true
        val benchmark = intent.getBooleanExtra("benchmark", false)
        renderer = ElurRenderer(container, bridge!!.jsBridge, benchmark)
        container.swipeDriver = renderer

        val signalsSource = assets.open("elurSignals.js").bufferedReader().use { it.readText() }
        val appSource = assets.open(appAsset).bufferedReader().use { it.readText() }

        bridge!!.init(renderer, signalsSource, appSource)
        dispatchDeepLink(intent)
    }

    /**
     * Deep link → JS: "__elur_deeplink" con path+query (el host se ignora — el router navega en
     * path-space). Llamado tras init (handlers ya registrados) y en onNewIntent (singleTop).
     */
    private fun dispatchDeepLink(intent: android.content.Intent?) {
        val uri = intent?.data ?: return
        val path = (uri.path ?: "/") + (uri.query?.let { "?$it" } ?: "")
        bridge?.jsBridge?.callHandlerWithString("__elur_deeplink", path)
    }

    override fun onNewIntent(intent: android.content.Intent?) {
        super.onNewIntent(intent)
        dispatchDeepLink(intent)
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
