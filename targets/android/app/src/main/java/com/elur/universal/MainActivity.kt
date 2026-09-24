package com.elur.universal

import android.app.Activity
import android.os.Build
import android.os.Bundle
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import com.facebook.soloader.SoLoader

/**
 * QuickJS-ng (default) o Hermes V1 via extra "engine" en el intent (am start -e engine hermes).
 * Mismo JsBridge contract en ambos.
 */
class MainActivity : Activity() {
    private lateinit var renderer: ElurRenderer
    private lateinit var container: ElurShellView
    private var bridge: EngineBridge? = null
    private var backCallback: OnBackInvokedCallback? = null
    private var navDepth = 0
    private var currentAsset = "elurApp.js"
    private var currentEngine = "quickjs"

    private sealed class EngineBridge(val jsBridge: JsBridge) {
        /** U11: init reporta ready/failed real — onReady corre en main. */
        abstract fun init(
                renderer: Any,
                signalsSource: String,
                appSource: String,
                onReady: (Boolean) -> Unit
        )
        abstract fun destroy()

        object QuickJS : EngineBridge(ElurBridge) {
            override fun init(
                    renderer: Any,
                    signalsSource: String,
                    appSource: String,
                    onReady: (Boolean) -> Unit
            ) = ElurBridge.init(renderer, signalsSource, appSource, onReady)
            override fun destroy() = ElurBridge.destroy()
        }

        object Hermes : EngineBridge(ElurBridgeHermes) {
            override fun init(
                    renderer: Any,
                    signalsSource: String,
                    appSource: String,
                    onReady: (Boolean) -> Unit
            ) = ElurBridgeHermes.init(renderer, signalsSource, appSource, onReady)
            override fun destroy() = ElurBridgeHermes.destroy()
        }

        /** Camino .hbc: evalúa bytecode si los assets existen (ADR-0016) */
        class HermesHbc(private val signalsBc: ByteArray, private val appBc: ByteArray) :
                EngineBridge(ElurBridgeHermes) {
            override fun init(
                    renderer: Any,
                    signalsSource: String,
                    appSource: String,
                    onReady: (Boolean) -> Unit
            ) = ElurBridgeHermes.initBytecode(renderer, signalsBc, appBc, onReady)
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

        // Launcher tap no lleva extras — persistir la última config para
        // que reabrir la app muestre el mismo bundle (no el default).
        val prefs = getSharedPreferences("elur_shell", MODE_PRIVATE)
        val engine = intent.getStringExtra("engine") ?: prefs.getString("engine", null) ?: "quickjs"
        // appAsset extra permite cargar bundles de verificación (p.ej.
        // elurEncParity.js para P1-ENC) sin tocar el runtime.
        val appAsset =
                intent.getStringExtra("appAsset")
                        ?: prefs.getString("appAsset", null) ?: "elurApp.js"
        val benchmark =
                if (intent.hasExtra("benchmark")) intent.getBooleanExtra("benchmark", false)
                else prefs.getBoolean("benchmark", false)
        // Toggles de prueba A/B: -e nativeList false fuerza el path JS de
        // lista (cap negada); -e cesm false desactiva el canal CESM.
        val nativeList =
                if (intent.hasExtra("nativeList")) intent.getBooleanExtra("nativeList", true)
                else prefs.getBoolean("nativeList", true)
        val cesm =
                if (intent.hasExtra("cesm")) intent.getBooleanExtra("cesm", true)
                else prefs.getBoolean("cesm", true)
        if (intent.hasExtra("appAsset") ||
                        intent.hasExtra("engine") ||
                        intent.hasExtra("nativeList") ||
                        intent.hasExtra("cesm")
        ) {
            prefs.edit()
                    .putString("engine", engine)
                    .putString("appAsset", appAsset)
                    .putBoolean("benchmark", benchmark)
                    .putBoolean("nativeList", nativeList)
                    .putBoolean("cesm", cesm)
                    .apply()
        }
        currentAsset = appAsset
        currentEngine = engine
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
        container = ElurShellView(this)
        setContentView(container)

        // Platform views: "web:webview" → WebView real
        ElurRenderer.PlatformViews.register("web", "webview") { ctx -> android.webkit.WebView(ctx) }

        // benchmark extra → silencia [binary-perf] por batch (DoD: sin
        // logging por frame en mediciones). Ej: -e benchmark true
        renderer = ElurRenderer(container, bridge!!.jsBridge, benchmark)
        container.swipeDriver = renderer

        // CESM (ADR-0055): opt-in del host — habilita el gate de
        // capability y el canal de eventos continuos por región
        // (scroll/select). Sin esto, todo cae al path JSON normal.
        renderer.nativeListEnabled = nativeList
        if (cesm) {
            bridge!!.jsBridge.cesmSetEnabled(true)
            renderer.cesmEnabled = true
        }

        // API 33+: el back lo gobierna OnBackInvokedDispatcher — el
        // override onBackPressed() ya no se invoca (API 36 lo fuerza,
        // enableOnBackInvokedCallback implícito). El callback se
        // registra solo cuando el stack JS tiene >1 entry (derivado de
        // ops nav-* en el renderer — el view tree no lo refleja: push
        // detach la previa); en la raíz el sistema aplica su default
        // (finish → launcher).
        renderer.onNavDepthChanged = { depth ->
            navDepth = depth
            updateBackCallback()
        }

        val signalsSource = assets.open("elurSignals.js").bufferedReader().use { it.readText() }
        // Dev loop on-device: un appAsset custom se lee primero de
        // /data/local/tmp → `adb push` itera el bundle sin rebuild del APK.
        val tmpBundle = java.io.File("/data/local/tmp/$appAsset")
        val appSource =
                if (appAsset != "elurApp.js" && tmpBundle.canRead()) {
                    tmpBundle.readText()
                } else {
                    assets.open(appAsset).bufferedReader().use { it.readText() }
                }

        // g_density se hornea en cada yogaSetStyle (C++): si el primer
        // reporte de viewport llega tras el eval del bundle, los estilos
        // iniciales quedan escalados ×1 (filas "achicadas" hasta su
        // re-mount). setViewport e init corren en el mismo JsThread en
        // FIFO → reportar antes garantiza densidad correcta desde el
        // primer estilo. w/h de displayMetrics son aproximados; el
        // reporte real del container corrige en el primer layout.
        val dm = resources.displayMetrics
        bridge!!.jsBridge.setViewport(
                dm.widthPixels.toFloat(),
                dm.heightPixels.toFloat(),
                dm.density
        )
        // U11: ready/failed real — un eval fallido no queda como "ready"
        // silencioso: se reporta en logcat y la sesión queda degradada
        // (el renderer no recibe ops porque el bundle no registró
        // handlers — visible en vez de pantalla en blanco muda).
        bridge!!.init(renderer, signalsSource, appSource) { ok ->
            android.util.Log.i(
                    "ElurBridge",
                    "[elur] engine ${if (ok) "ready" else "FAILED"} " +
                            "(engine=$currentEngine asset=$currentAsset)"
            )
            if (!ok) renderer.onEngineFailed()
        }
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
        // Relaunch con otro bundle u OTRO MOTOR (dev loop): finish+start
        // recrea la activity — onDestroy postea destroy al JsThread y el
        // nuevo onCreate re-inicializa sobre el hilo recreado. V13: sin
        // esto, `am start -e engine hermes` sobre una sesión quickjs se
        // tragaba el extra y seguía corriendo el engine viejo.
        val newAsset = intent?.getStringExtra("appAsset")
        val newEngine = intent?.getStringExtra("engine")
        if ((newAsset != null && newAsset != currentAsset) ||
                        (newEngine != null && newEngine != currentEngine)
        ) {
            finish()
            startActivity(intent)
            return
        }
        dispatchDeepLink(intent)
    }

    private fun updateBackCallback() {
        if (Build.VERSION.SDK_INT < 33) return
        val canGoBack = navDepth > 1
        if (canGoBack == (backCallback != null)) return
        if (canGoBack) {
            val cb = OnBackInvokedCallback { bridge?.jsBridge?.callHandler("__elur_back") }
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                    cb
            )
            backCallback = cb
        } else {
            backCallback?.let { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
            backCallback = null
        }
    }

    // Path legacy (API <33): mismo criterio — dispatch a JS solo si el
    // stack tiene profundidad; en la raíz super finaliza la activity.
    @Deprecated("Shell mínimo — el back real lo materializa el shell nativo (Phase 1)")
    override fun onBackPressed() {
        if (navDepth > 1) {
            bridge?.jsBridge?.callHandler("__elur_back")
        } else {
            super.onBackPressed()
        }
    }

    /**
     * R4.5: fontScale/orientación/teclado ya no recrean la Activity (configChanges en el manifest —
     * el estado JS sobrevive). El viewport nuevo se reporta al engine y el renderer re-mide todas
     * las hojas: la fuente cambió de tamaño real con fontScale, y las constraints de Yoga con la
     * orientación.
     */
    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        val dm = resources.displayMetrics
        bridge?.jsBridge?.setViewport(
                dm.widthPixels.toFloat(),
                dm.heightPixels.toFloat(),
                dm.density
        )
        if (::renderer.isInitialized) renderer.onConfigurationChanged()
    }

    override fun onPause() {
        super.onPause()
        // V13: sesión JS suspendida — el frame source deja de programar
        // commits mientras la app está en background (emit sigue
        // acumulando; resume() los vacía en un flush).
        bridge?.jsBridge?.callHandler("__elur_suspend")
    }

    override fun onResume() {
        super.onResume()
        bridge?.jsBridge?.callHandler("__elur_resume")
    }

    override fun onDestroy() {
        super.onDestroy()
        // R2.3: marcar la superficie ANTES de cerrar el bridge — los
        // apply posteados en vuelo se descartan como stale commits.
        if (::renderer.isInitialized) renderer.destroy()
        // V13: cierre formal de la sesión JS ANTES de nativeDestroy —
        // FIFO en el JsThread: drop de pendientes, globals y worklet
        // runner liberados mientras el runtime aún está sano.
        bridge?.jsBridge?.callHandler("__elur_close")
        bridge?.destroy()
    }
}
