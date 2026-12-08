package com.elur.universal

import android.os.Bundle
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.window.layout.WindowMetricsCalculator
import com.facebook.soloader.SoLoader

/**
 * QuickJS-ng (default) o Hermes V1 via extra "engine" en el intent (am start -e engine hermes).
 * Mismo JsBridge contract en ambos.
 */
class MainActivity : ComponentActivity() {
    private lateinit var renderer: ElurHostRenderer
    private lateinit var container: ElurShellView
    private var bridge: EngineBridge? = null
    // androidx.activity (ADR-0114): UN callback cubre los tres carriles
    // — <33 el dispatcher invoca handleOnBackPressed; 33 registra
    // OnBackInvokedCallback internamente; 34+ OnBackAnimationCallback
    // alimenta handleOnBackStarted/Progressed/Cancelled con
    // BackEventCompat.progress. Habilitado solo con stack JS >1 (las
    // ops nav-* del renderer derivan navDepth); en la raíz el sistema
    // finaliza la activity.
    private val backPressedCallback =
            object : OnBackPressedCallback(false) {
                override fun handleOnBackStarted(backEvent: BackEventCompat) {
                    backDx = 0f
                    if (!hasBackInterceptors && navDepth > 1 && ::renderer.isInitialized) {
                        renderer.onSwipeBegin()
                    }
                }

                override fun handleOnBackProgressed(backEvent: BackEventCompat) {
                    if (hasBackInterceptors || navDepth <= 1 || !::renderer.isInitialized) return
                    val w = container.width.toFloat().coerceAtLeast(1f)
                    backDx = (backEvent.progress * w).coerceIn(0f, w)
                    renderer.onSwipeMove(backDx)
                }

                override fun handleOnBackPressed() {
                    if (!sessionAlive()) return
                    if (!hasBackInterceptors && ::renderer.isInitialized && renderer.swipeActive()) {
                        // El preview siguió al dedo — commit por el MISMO
                        // driver reversible del edge-drag (ADR-0075).
                        renderer.onSwipeEnd(backDx, 400f, false)
                    } else {
                        bridge?.jsBridge?.callHandler("__elur_back")
                    }
                }

                override fun handleOnBackCancelled() {
                    if (!hasBackInterceptors && ::renderer.isInitialized && renderer.swipeActive()) {
                        renderer.onSwipeEnd(backDx, 0f, true)
                    }
                }
            }
    private var backDx = 0f
    private var hasBackInterceptors = false

    private fun syncBackCallback() {
        backPressedCallback.isEnabled = navDepth > 1 || hasBackInterceptors
    }

    // ADR-0179: los atajos (`shortcut`) son de ámbito ventana — la Activity ve la tecla antes que
    // la vista enfocada; si un combo registrado coincide, se consume aquí.
    override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
        if (::renderer.isInitialized && sessionAlive() && renderer.onHotkey(event, currentFocus))
                return true
        return super.dispatchKeyEvent(event)
    }
    private var navDepth = 0
    // ADR-0191 §arranque — fases de cold start atribuibles en logcat
    // (`adb logcat -s ElurBridge | grep '\[boot\]'`). t0 es el arranque
    // del proceso reportado por AMS (cubre dex/AOT + Application +
    // ContentProviders), no el entry de onCreate — minSdk 24 ya lo tiene.
    private val bootT0 = android.os.Process.getStartElapsedRealtime()
    private fun bootLog(stage: String) {
        android.util.Log.i(
                "ElurBridge",
                "[boot] $stage +${android.os.SystemClock.elapsedRealtime() - bootT0}ms"
        )
    }
    private var stateModule: ElurStateModule? = null
    private var currentAsset = "elurApp.js"
    private var currentEngine = "quickjs"
    private var currentNativeList = true
    private var currentCesm = true
    private var devMode = false
    private var forceRtl = false
    private var currentDevSeq: String? = null
    // Token de la sesión que esta activity inició — destroy solo cierra
    // el runtime si sigue siendo la sesión viva (restart fuera de orden:
    // una segunda task puede dejar esta activity zombie sin onDestroy
    // mientras otra instancia reclama los globals nativos).
    private var bridgeSession = 0L

    private sealed class EngineBridge(val jsBridge: JsBridge) {
        /** U11: init reporta ready/failed real — onReady corre en main. */
        abstract fun init(
                renderer: Any,
                signalsSource: String,
                appSource: String,
                onReady: (Boolean) -> Unit
        ): Long
        abstract fun destroy(session: Long)
        abstract fun isLiveSession(session: Long): Boolean

        object QuickJS : EngineBridge(ElurBridge) {
            override fun init(
                    renderer: Any,
                    signalsSource: String,
                    appSource: String,
                    onReady: (Boolean) -> Unit
            ) = ElurBridge.init(renderer, signalsSource, appSource, onReady)
            override fun destroy(session: Long) = ElurBridge.destroy(session)
            override fun isLiveSession(session: Long) = ElurBridge.isLiveSession(session)
        }

        object Hermes : EngineBridge(ElurBridgeHermes) {
            override fun init(
                    renderer: Any,
                    signalsSource: String,
                    appSource: String,
                    onReady: (Boolean) -> Unit
            ) = ElurBridgeHermes.init(renderer, signalsSource, appSource, onReady)
            override fun destroy(session: Long) = ElurBridgeHermes.destroy(session)
            override fun isLiveSession(session: Long) = ElurBridgeHermes.isLiveSession(session)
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
            override fun destroy(session: Long) = ElurBridgeHermes.destroy(session)
            override fun isLiveSession(session: Long) = ElurBridgeHermes.isLiveSession(session)
        }

        /** Camino .qjsc: evalúa bytecode si los assets existen (ADR-0157) */
        class QuickJSBc(private val signalsBc: ByteArray, private val appBc: ByteArray) :
                EngineBridge(ElurBridge) {
            override fun init(
                    renderer: Any,
                    signalsSource: String,
                    appSource: String,
                    onReady: (Boolean) -> Unit
            ) = ElurBridge.initBytecode(renderer, signalsBc, appBc, onReady)
            override fun destroy(session: Long) = ElurBridge.destroy(session)
            override fun isLiveSession(session: Long) = ElurBridge.isLiveSession(session)
        }
    }

    /**
     * ¿Esta activity sigue siendo dueña de la sesión nativa? Gate para posts de lifecycle: una
     * activity zombie (segunda task, sin onDestroy) no debe seguir conduciendo el runtime de la
     * sesión nueva — suspend/resume/back/deeplink se ignoran.
     */
    private fun sessionAlive() = bridge?.isLiveSession(bridgeSession) == true

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        bootLog("onCreate")
        SoLoader.init(this, false) // requerido por Yoga antes de crear nodos

        // Edge-to-edge: el contenido dibuja bajo status/nav bar; los insets
        // se reparten en ElurRenderer (status → padding top del container,
        // nav bar → padding interno de la BottomNavigationView).
        window.setDecorFitsSystemWindows(false)
        androidx.core.view.WindowInsetsControllerCompat(window, window.decorView)
                .isAppearanceLightStatusBars = true

        // Launcher tap no lleva extras — persistir la última config para
        // que reabrir la app muestre el mismo bundle (no el default).
        // U13: la superficie dev (extras + prefs + /data/local/tmp) solo
        // existe en builds DEBUG — release fija engine/asset/perfil.
        val dev = BuildConfig.DEBUG
        val prefs = getSharedPreferences("elur_shell", MODE_PRIVATE)
        // ADR-0083: el manifiesto se lee antes de elegir engine — en
        // release la declaración gobierna (los extras no existen) y su
        // ausencia es fallo, no default. En debug los extras/prefs
        // siguen mandando y el campo es informativo.
        val manifestJson =
                try {
                    assets.open("elur-manifest.json").bufferedReader().use { it.readText() }
                } catch (e: Exception) {
                    null
                }
        val declaredEngine = manifestJson?.let { ElurManifest.engineOf(it) }
        // ADR-0194 — superficie declarada: "native" (default, Platform
        // Views) | "custom" (renderer Skia del árbol, opt-in) | "auto"
        // (el framework decide — hoy ≡ native). Dev la pide por extra
        // `-e surface custom`; release la fija el manifiesto.
        val declaredSurface = manifestJson?.let { ElurManifest.surfaceOf(it) }
        val surface =
                if (dev)
                        intent.getStringExtra("surface")
                                ?: prefs.getString("surface", null) ?: declaredSurface ?: "native"
                else declaredSurface ?: "native"
        if (!dev && declaredEngine == null) {
            val tv = android.widget.TextView(this)
            tv.text = "elur: release sin engine declarado en el manifiesto"
            tv.setTextColor(0xffcc2255.toInt())
            tv.setPadding(32, 96, 32, 32)
            setContentView(tv)
            return
        }
        val engine =
                if (dev)
                        intent.getStringExtra("engine")
                                ?: prefs.getString("engine", null) ?: declaredEngine ?: "quickjs"
                else declaredEngine!!
        // appAsset extra permite cargar bundles de verificación (p.ej.
        // elurEncParity.js para P1-ENC) sin tocar el runtime.
        val appAsset =
                if (dev)
                        intent.getStringExtra("appAsset")
                                ?: prefs.getString("appAsset", null) ?: "elurApp.js"
                else "elurApp.js"
        val benchmark =
                dev &&
                        (if (intent.hasExtra("benchmark"))
                                intent.getBooleanExtra("benchmark", false)
                        else prefs.getBoolean("benchmark", false))
        // Toggles de prueba A/B: -e nativeList false fuerza el path JS de
        // lista (cap negada); -e cesm false desactiva el canal CESM.
        val nativeList =
                !dev ||
                        (if (intent.hasExtra("nativeList"))
                                intent.getBooleanExtra("nativeList", true)
                        else prefs.getBoolean("nativeList", true))
        val cesm =
                !dev ||
                        (if (intent.hasExtra("cesm")) intent.getBooleanExtra("cesm", true)
                        else prefs.getBoolean("cesm", true))
        // Traza end-to-end del tap físico (DoD) — extra `trace`: emite
        // [trace] por hop (touch → click → commit → adapter). No
        // persiste en prefs: es diagnóstico por sesión, no toggle de A/B.
        ElurTrace.enabled = dev && intent.getBooleanExtra("trace", false)
        // Reloj determinista para la paridad geométrica (docs §3.16) —
        // extra `now` (`-e now <ms>`); clock() lo lee vía debugNow().
        ElurTrace.debugNowMs = intent.getLongExtra("now", -1)
        // Carril RTL de la matriz de paridad (ADR-0154): extra `rtl`
        // fuerza layoutDirection en el container — mismo camino que un
        // locale RTL real (configuration.layoutDirection → Yoga).
        forceRtl = intent.getBooleanExtra("rtl", false)
        if (dev &&
                        (intent.hasExtra("appAsset") ||
                                intent.hasExtra("engine") ||
                                intent.hasExtra("surface") ||
                                intent.hasExtra("nativeList") ||
                                intent.hasExtra("cesm"))
        ) {
            prefs.edit()
                    .putString("engine", engine)
                    .putString("appAsset", appAsset)
                    .putString("surface", surface)
                    .putBoolean("benchmark", benchmark)
                    .putBoolean("nativeList", nativeList)
                    .putBoolean("cesm", cesm)
                    .apply()
        }
        currentAsset = appAsset
        currentEngine = engine
        currentNativeList = nativeList
        currentCesm = cesm
        devMode = dev
        // ADR-0111: el loop dev estampa devSeq único por rebuild — mismo
        // asset, código nuevo. Se conserva para detectar el intent de
        // relaunch en onNewIntent.
        currentDevSeq = if (dev) intent.getStringExtra("devSeq") else null
        // Carril A/B resuelto (U14): el intent pedido no prueba el path —
        // esto registra lo que la sesión realmente configuró.
        android.util.Log.i(
                "ElurBridge",
                "[elur] toggles nativeList=$nativeList cesm=$cesm benchmark=$benchmark engine=$engine asset=$appAsset dev=$dev trace=${ElurTrace.enabled} now=${ElurTrace.debugNowMs}"
        )
        bridge =
                when {
                    engine != "hermes" ->
                            // .qjsc solo para el bundle de producción;
                            // appAsset custom → source (misma regla que .hbc)
                            if (appAsset != "elurApp.js") EngineBridge.QuickJS
                            else
                                    try {
                                        val signalsBc =
                                                assets.open("elurSignals.qjsc").use {
                                                    it.readBytes()
                                                }
                                        val appBc =
                                                assets.open("elurApp.qjsc").use { it.readBytes() }
                                        EngineBridge.QuickJSBc(signalsBc, appBc)
                                    } catch (e: Exception) {
                                        // U13 simétrico: en release el
                                        // fallback silencioso a source
                                        // desharía la promesa bytecode.
                                        if (!dev) {
                                            android.util.Log.e(
                                                    "ElurBridge",
                                                    "[elur] .qjsc assets ilegibles en release — no hay fallback a source"
                                            )
                                            null
                                        } else EngineBridge.QuickJS
                                    }
                    // .hbc solo para el bundle de producción; appAsset custom → source
                    appAsset != "elurApp.js" -> EngineBridge.Hermes
                    else ->
                            try {
                                val signalsBc =
                                        assets.open("elurSignals.hbc").use { it.readBytes() }
                                val appBc = assets.open("elurApp.hbc").use { it.readBytes() }
                                EngineBridge.HermesHbc(signalsBc, appBc)
                            } catch (e: Exception) {
                                // U13: en release el fallback silencioso a
                                // source JS desharía la promesa HBC — un asset
                                // bytecode ilegible es fallo, no degradación.
                                if (!dev) {
                                    android.util.Log.e(
                                            "ElurBridge",
                                            "[elur] HBC assets ilegibles en release — no hay fallback a source"
                                    )
                                    null
                                } else EngineBridge.Hermes
                            }
                }
        if (bridge == null) {
            // Fallo estructural de selección — sin engine no hay sesión.
            val tv = android.widget.TextView(this)
            tv.text = "elur: engine init failed — HBC assets ilegibles"
            tv.setTextColor(0xffcc2255.toInt())
            tv.setPadding(32, 96, 32, 32)
            setContentView(tv)
            return
        }

        // U18/ADR-0072: provenance del par — qué forma de asset corre.
        // engine=hermes + asset=elurApp.js debe ser "hermes-hbc" (par
        // npm+device de producción); "hermes-source" indica fallback o
        // asset custom.
        android.util.Log.i(
                "ElurBridge",
                "[elur] bridge=" +
                        when (bridge) {
                            EngineBridge.QuickJS -> "quickjs"
                            is EngineBridge.QuickJSBc -> "quickjs-qjsc"
                            is EngineBridge.HermesHbc -> "hermes-hbc"
                            EngineBridge.Hermes -> "hermes-source"
                            else -> "none"
                        } +
                        " asset=$appAsset"
        )

        // ElurShellView: edge-drag recognizer del swipe-back (ADR-0013)
        // — intercepta drag desde el borde izquierdo y lo conduce via
        // renderer (translationX directo, sin JS por move).
        container = ElurShellView(this)
        if (forceRtl) container.layoutDirection = android.view.View.LAYOUT_DIRECTION_RTL
        setContentView(container)
        // ADR-0194: renderer por superficie — "custom" exige la lib
        // nativa (libelur-skiatree.so); sin ella warn + views, misma
        // regla de degradación que el renderer=skia sin ELUR_HAS_SKIA
        // en Linux.
        val wantSkia = surface == "custom"
        if (wantSkia && !ElurSkiaTreeRenderer.isAvailable) {
            android.util.Log.w(
                    "ElurBridge",
                    "[elur] surface=custom sin libelur-skiatree — cayendo a views"
            )
        }
        val skiaLane = wantSkia && ElurSkiaTreeRenderer.isAvailable
        bootLog(if (skiaLane) "skia-tree" else "views")
        // Retener el primer dibujo del container hasta que aterrice el primer
        // contenido real con hojas medidas (TTFD real, sin flash blanco/esqueleto).
        // Límite de seguridad de 1500 ms o fallo del motor para nunca bloquear la ventana.
        var firstContentReady = false
        val holdDeadline = android.os.SystemClock.uptimeMillis() + 1500L
        val preDrawGate =
                object : android.view.ViewTreeObserver.OnPreDrawListener {
                    override fun onPreDraw(): Boolean {
                        if (firstContentReady || android.os.SystemClock.uptimeMillis() >= holdDeadline) {
                            container.viewTreeObserver.removeOnPreDrawListener(this)
                            bootLog("first-frame")
                            return true
                        }
                        return false
                    }
                }
        container.viewTreeObserver.addOnPreDrawListener(preDrawGate)
        container.postDelayed({
            if (!firstContentReady) {
                firstContentReady = true
                container.invalidate()
            }
        }, 1500L)

        // androidx.window: viewport inicial eager — computeCurrentWindowMetrics
        // da los bounds de la ventana en onCreate, antes del primer layout
        // (bajo edge-to-edge coinciden con el container). Evita un frame
        // de viewport 0×0; el reporte del listener corrige tras el layout.
        val wm = WindowMetricsCalculator.getOrCreate().computeCurrentWindowMetrics(this).bounds
        bridge!!.jsBridge.setViewport(
                wm.width().toFloat(),
                wm.height().toFloat(),
                resources.displayMetrics.density,
                resources.configuration.layoutDirection == android.view.View.LAYOUT_DIRECTION_RTL ||
                        forceRtl
        )

        // Platform views: "web:webview" → WebView real
        ElurRenderer.PlatformViews.register("web", "webview") { ctx -> android.webkit.WebView(ctx) }

        // androidx.profileinstaller (ADR-0114): en dev reporta el estado
        // de compilación del baseline profile — RESULT_CODE_COMPILED_WITH_
        // PROFILE cuando el Macrobenchmark generado esté instalado.
        if (dev) {
            val fut = androidx.profileinstaller.ProfileVerifier.getCompilationStatusAsync()
            fut.addListener(
                    {
                        runCatching {
                            val s = fut.get()
                            android.util.Log.i(
                                    "ElurBridge",
                                    "[elur] baseline-profile compile=${s.profileInstallResultCode}"
                            )
                        }
                    },
                    java.util.concurrent.Executors.newSingleThreadExecutor()
            )
        }

        // benchmark extra → silencia [binary-perf] por batch (DoD: sin
        // logging por frame en mediciones). Ej: -e benchmark true
        renderer =
                if (skiaLane) ElurSkiaTreeRenderer(container, bridge!!.jsBridge, benchmark)
                else ElurRenderer(container, bridge!!.jsBridge, benchmark)
        container.swipeDriver = renderer
        // TTFD real: primer batch con contenido y hojas medidas → liberar
        // el pre-draw gate y reportar Fully Drawn oficial al sistema.
        renderer.onFirstApply = {
            firstContentReady = true
            container.invalidate()
            container.viewTreeObserver.addOnPreDrawListener(
                    object : android.view.ViewTreeObserver.OnPreDrawListener {
                        override fun onPreDraw(): Boolean {
                            container.viewTreeObserver.removeOnPreDrawListener(this)
                            bootLog("first-content")
                            runCatching { reportFullyDrawn() }
                            return true
                        }
                    }
            )
        }
        // Overlay de inspección (docs §3.16): `-e inspect true` dibuja
        // cajas+ids sobre la app — equivalente a `?__inspect=1` en web.
        renderer!!.setInspectEnabled(dev && intent.getBooleanExtra("inspect", false))
        // U20/ADR-0074 + ADR-0103: los módulos de paquetes (i18n, kv,
        // location…) los registra el registrant GENERADO — una línea
        // por bindings.android.class de los elur.plugin.json del
        // grafo; la app no toca registro manual para librerías.
        ElurModuleRegistrar.registerAll(renderer, this)
        // U21/ADR-0075: módulo "state" — retiene el último snapshot de
        // NavState que JS empuja tras cada commit y lo devuelve por
        // getRestore cuando la activity renace con savedInstanceState.
        val stateModule =
                ElurStateModule(
                        savedInstanceState?.getString(KEY_NAV_SNAPSHOT)
                                ?: if (dev && intent.getBooleanExtra("hotReload", false))
                                        ElurStateModule.consumeHotSnapshot()
                                else null
                )
        this.stateModule = stateModule
        renderer.registerModule(stateModule)
        // ADR-0095: el módulo de contrato solo se registra para assets
        // elurTck* — los carriles de verificación lo negocian como
        // required; en la app normal no aparece en el handshake.
        if (appAsset.startsWith("elurTck")) {
            renderer.registerModule(ElurTckModule())
        }
        // ADR-0182: módulo "crypto" — verificación ed25519 de envelopes
        // SDUI. La capacidad depende del build de Conscrypt (APEX), no
        // solo del SDK: isSupported() corre un probe real de la ruta
        // Ed25519 y sin él el módulo no se registra — el def negocia
        // unavailable (la vía net.i2p.crypto:eddsa queda documentada en
        // ElurCryptoModule para consumidores <33 o sin EdDSA).
        if (ElurCryptoModule.isSupported()) {
            renderer.registerModule(ElurCryptoModule())
        }
        // ADR-0242: módulo "auth_session" (OAuth 2.0 + PKCE vía Custom Tabs + deep link).
        // Los módulos opcionales (`@elurjs/files`, `@elurjs/permissions`, `@elurjs/secure-storage`)
        // se registran vía `ElurModuleRegistrar.registerAll(...)`.
        renderer.registerModule(ElurAuthSessionModule(this))
        // ADR-0184: módulo "http" — transporte del cliente SDUI. El
        // permiso INTERNET está en el manifest; cleartext queda acotado
        // por network_security_config (10.0.2.2 = host del emulador) —
        // un dominio cleartext fuera de esa lista falla como "network".
        renderer.registerModule(ElurHttpModule())
        renderer.registerModule(ElurRealtimeModule())
        renderer.registerModule(ElurUiModule(renderer))
        // ADR-0076: el registro sigue siendo explícito del host, pero
        // ya no es mudo — el handshake de __elur_module_ctl publica esta
        // lista y services.modules.required la verifica en el mount.

        // CESM (ADR-0055): opt-in del host — habilita el gate de
        // capability y el canal de eventos continuos por región
        // (scroll/select). Sin esto, todo cae al path JSON normal.
        renderer.nativeListEnabled = nativeList
        if (cesm) {
            bridge!!.jsBridge.cesmSetEnabled(true)
            renderer.cesmEnabled = true
        }

        // El back lo gobierna OnBackPressedDispatcher (androidx.activity):
        // el callback se habilita solo cuando el stack JS tiene >1 entry
        // (derivado de ops nav-* en el renderer — el view tree no lo
        // refleja: push detach la previa); en la raíz el sistema aplica
        // su default (finish → launcher).
        onBackPressedDispatcher.addCallback(this, backPressedCallback)
        renderer.onNavDepthChanged = { depth ->
            navDepth = depth
            syncBackCallback()
        }
        renderer.onBackInterceptChanged = { active ->
            hasBackInterceptors = active
            syncBackCallback()
        }

        // Dev loop on-device (solo DEBUG — U13): un appAsset custom se
        // lee primero de /data/local/tmp → `adb push` itera el bundle
        // sin rebuild del APK. En release no existe este camino.
        // elurSignals viaja por el mismo carril: un appAsset custom
        // puede requerir signals más nuevos que los del APK (p.ej. los
        // carriles TCK regenerados tras un cambio de theme).
        val needSource = bridge !is EngineBridge.HermesHbc && bridge !is EngineBridge.QuickJSBc
        val tmpSignals = java.io.File("/data/local/tmp/elurSignals.js")
        val signalsSource =
                if (!needSource) ""
                else if (dev && appAsset != "elurApp.js" && tmpSignals.canRead()) {
                    tmpSignals.bufferedReader().use { it.readText() }
                } else {
                    assets.open("elurSignals.js").bufferedReader().use { it.readText() }
                }
        val tmpBundle = java.io.File("/data/local/tmp/$appAsset")
        val appSource =
                if (!needSource) ""
                else if (dev && appAsset != "elurApp.js" && tmpBundle.canRead()) {
                    tmpBundle.readText()
                } else {
                    assets.open(appAsset).bufferedReader().use { it.readText() }
                }
        bootLog("assets")

        // U13: manifiesto verificado antes de init — sha256 de los assets
        // cargados + dlAbi del decoder. Release exige manifiesto válido;
        // en debug un asset custom (fuera del manifiesto) solo advierte.
        val manifestFp =
                try {
                    val mjson =
                            manifestJson
                                    ?: throw java.io.FileNotFoundException("elur-manifest.json")
                    ElurManifest.verify(
                            mjson,
                            DL_ABI_VERSION,
                            listOf("elurSignals.js", appAsset),
                            !dev
                    ) { name ->
                        try {
                            assets.open(name).use { it.readBytes() }
                        } catch (e: Exception) {
                            null
                        }
                    }
                } catch (e: ElurManifest.ManifestException) {
                    if (!dev) {
                        android.util.Log.e("ElurBridge", "[elur] manifest FAILED: ${e.message}")
                        firstContentReady = true
                        container.invalidate()
                        renderer.onEngineFailed()
                        return
                    }
                    android.util.Log.w(
                            "ElurBridge",
                            "[elur] manifest no verifica (dev): ${e.message}"
                    )
                    null
                } catch (e: Exception) {
                    if (!dev) {
                        android.util.Log.e(
                                "ElurBridge",
                                "[elur] sin manifiesto en release — no se inicia"
                        )
                        firstContentReady = true
                        container.invalidate()
                        renderer.onEngineFailed()
                        return
                    }
                    android.util.Log.w("ElurBridge", "[elur] sin elur-manifest.json (dev loop)")
                    null
                }
        bootLog("manifest")

        // R4.1/ADR-0084: provenance + sink del push cadenciado — el dump
        // completo sale en onPause (frontera de lifecycle), no por frame.
        ElurMetrics.engine = engine
        ElurMetrics.buildFp = manifestFp ?: "dev"
        ElurMetrics.onReport = { android.util.Log.i("ElurMetrics", it) }
        // ADR-0191 — watchdog del hilo JS: un JS detenido (bucle del
        // firmante, deadlock) no produce ANR de main — sin latido la app
        // queda viva y muda sin señal. El stall se reporta una vez por
        // episodio al ring de errores (dump en onPause).
        JsThread.startHeartbeat { ms -> ElurMetrics.recordError("js-stall", "{\"ms\":$ms}") }
        // ADR-0112: conteo honesto de g_nodes — muestreo async por
        // reporte (JsThread-confined), una lectura directa es data race.
        renderer.installYogaCountSampler()

        // R7.3: el host loguea las versiones de contrato que declara —
        // un logcat muestra el par host↔bundle (dlAbi/moduleAbi del
        // Kotlin vs los que viajan en el manifest/asset) sin debugger.
        android.util.Log.i(
                "ElurBridge",
                "[elur] host versions: dlAbi=$DL_ABI_VERSION " +
                        "moduleAbi=${ModuleRegistry.MODULE_ABI_VERSION} " +
                        "engine=$currentEngine asset=$currentAsset fp=${manifestFp ?: "dev"}"
        )

        // U11: ready/failed real — un eval fallido no queda como "ready"
        // silencioso: se reporta en logcat y la sesión queda degradada
        // (el renderer no recibe ops porque el bundle no registró
        // handlers — visible en vez de pantalla en blanco muda).
        bridgeSession =
                bridge!!.init(renderer, signalsSource, appSource) { ok ->
                    bootLog("engine-ready")
                    android.util.Log.i(
                            "ElurBridge",
                            "[elur] engine ${if (ok) "ready" else "FAILED"} " +
                                    "(engine=$currentEngine asset=$currentAsset fp=${manifestFp ?: "dev"})"
                    )
                    if (!ok) {
                        firstContentReady = true
                        container.invalidate()
                        renderer.onEngineFailed()
                    }
                }
        bootLog("init-posted")
        reportPrevProcessExit()
        dispatchDeepLink(intent)
    }

    /**
     * ADR-0191 — causa de muerte del proceso previo (API 30+): `getHistoricalProcessExitReasons`
     * reporta CRASH/ANR nativos que el canal reportError no puede ver (el proceso murió sin llegar
     * al dump). Corre tras init — beginSession ya limpió el ring — así un crash previo queda
     * visible en el primer dump de la sesión nueva. Solo metadata del sistema (reason/timestamp),
     * nunca payloads.
     */
    private fun reportPrevProcessExit() {
        if (android.os.Build.VERSION.SDK_INT < 30) return
        runCatching {
            val am = getSystemService(android.app.ActivityManager::class.java)
            val exits = am?.getHistoricalProcessExitReasons(packageName, 0, 4) ?: return
            for (info in exits) {
                val reason =
                        when (info.reason) {
                            android.app.ApplicationExitInfo.REASON_CRASH -> "crash"
                            android.app.ApplicationExitInfo.REASON_CRASH_NATIVE -> "crash-native"
                            android.app.ApplicationExitInfo.REASON_ANR -> "anr"
                            android.app.ApplicationExitInfo.REASON_SIGNALED -> "signaled"
                            android.app.ApplicationExitInfo.REASON_LOW_MEMORY -> "lowmem-kill"
                            android.app.ApplicationExitInfo.REASON_OTHER -> "other:${info.reason}"
                            else -> continue
                        }
                ElurMetrics.recordError(
                        "prev-exit",
                        "{\"reason\":\"$reason\",\"t\":${info.timestamp}," +
                                "\"importance\":${info.importance},\"pss\":${info.pss}," +
                                "\"rss\":${info.rss}}"
                )
            }
        }
    }

    /**
     * Deep link → JS: "__elur_deeplink" con path+query (el host se ignora — el router navega en
     * path-space). Llamado tras init (handlers ya registrados) y en onNewIntent (singleTop).
     */
    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: android.content.Intent?) {
        if (ElurActivityResultGate.dispatch(requestCode, resultCode, data)) return
        super.onActivityResult(requestCode, resultCode, data)
    }

    private fun dispatchDeepLink(intent: android.content.Intent?) {
        val uri = intent?.data ?: return
        // ADR-0242: si hay una sesión OAuth 2.0 + PKCE activa esperando este scheme://,
        // consumimos el callback aquí sin navegar el router de la app.
        if (ElurAuthSessionModule.handleDeepLink(uri.toString())) return
        // Ruta reservada del host: avisos OSS — nativa, no necesita sesión
        // JS viva ni una ruta de la app (ElurLicensesActivity).
        if (uri.path == "/_licenses") {
            startActivity(android.content.Intent(this, ElurLicensesActivity::class.java))
            return
        }
        if (!sessionAlive()) return
        val path = (uri.path ?: "/") + (uri.query?.let { "?$it" } ?: "")
        bridge?.jsBridge?.callHandlerWithString("__elur_deeplink", path)
    }

    // Hop 0 de la traza de tap (ElurTrace): el MotionEvent DOWN/UP que
    // el sistema entrega — evidencia de que el tap físico entró al
    // proceso antes de que el click llegue al listener de la vista.
    override fun dispatchTouchEvent(ev: android.view.MotionEvent): Boolean {
        if (ElurTrace.enabled) {
            val a = ev.actionMasked
            if (a == android.view.MotionEvent.ACTION_DOWN || a == android.view.MotionEvent.ACTION_UP
            ) {
                android.util.Log.i(
                        "ElurTrace",
                        "[trace] touch ${if (a == android.view.MotionEvent.ACTION_DOWN) "down" else "up"}" +
                                " x=${ev.x.toInt()} y=${ev.y.toInt()} t=${ev.eventTime}"
                )
            }
        }
        return super.dispatchTouchEvent(ev)
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        // Relaunch con otro bundle u OTRO MOTOR o toggle A/B distinto
        // (dev loop): finish+start recrea la activity — onDestroy postea
        // destroy al JsThread y el nuevo onCreate re-inicializa. V13: sin
        // esto, `am start -e engine hermes` sobre una sesión quickjs se
        // tragaba el extra y seguía corriendo el engine viejo. U14: igual
        // para nativeList/cesm — un flip de carril sobre sesión viva no
        // puede seguir midiendo el path viejo.
        val newAsset = intent?.getStringExtra("appAsset")
        val newEngine = intent?.getStringExtra("engine")
        val toggleFlip =
                (intent?.hasExtra("nativeList") == true &&
                        intent.getBooleanExtra("nativeList", true) != currentNativeList) ||
                        (intent?.hasExtra("cesm") == true &&
                                intent.getBooleanExtra("cesm", true) != currentCesm)
        // ADR-0111: devSeq es el trigger del hot reload — `elur dev`
        // estampa uno nuevo por rebuild, así el relaunch ocurre aunque
        // asset/engine/toggles sean idénticos.
        val newDevSeq = intent?.getStringExtra("devSeq")
        val devReload = devMode && newDevSeq != null && newDevSeq != currentDevSeq
        // Los extras de diagnóstico (trace/inspect/now) solo se leen en
        // onCreate — pedirlos sobre una sesión viva exige el recreate
        // para que apliquen.
        val diagFlip =
                devMode &&
                        (intent?.hasExtra("trace") == true ||
                                intent?.hasExtra("inspect") == true ||
                                intent?.hasExtra("now") == true)
        if ((newAsset != null && newAsset != currentAsset) ||
                        (newEngine != null && newEngine != currentEngine) ||
                        toggleFlip ||
                        devReload ||
                        diagFlip
        ) {
            // Mismo app (mismo asset o asset ausente) → preservar el
            // snapshot vivo: finish()+start no entrega savedInstanceState,
            // el holder de proceso lo pasa a la instancia nueva.
            if (devMode && (newAsset == null || newAsset == currentAsset)) {
                ElurStateModule.pendingHotSnapshot = stateModule?.lastSnapshot
                intent!!.putExtra("hotReload", true)
            }
            finish()
            startActivity(intent)
            return
        }
        dispatchDeepLink(intent)
    }

    /**
     * R4.5: fontScale/orientación/teclado ya no recrean la Activity (configChanges en el manifest —
     * el estado JS sobrevive). El viewport nuevo se reporta al engine y el renderer re-mide todas
     * las hojas: la fuente cambió de tamaño real con fontScale, y las constraints de Yoga con la
     * orientación.
     */
    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        if (sessionAlive()) {
            val dm = resources.displayMetrics
            bridge?.jsBridge?.setViewport(
                    dm.widthPixels.toFloat(),
                    dm.heightPixels.toFloat(),
                    dm.density,
                    // newConfig ya lleva el layoutDirection nuevo — RTL
                    // puede llegar aquí por force_rtl sin recreate.
                    newConfig.layoutDirection == android.view.View.LAYOUT_DIRECTION_RTL
            )
            // ADR-0132: uiMode llega por configChanges (sin recrear la
            // Activity) → el cambio de tema del SO llega a createTheme.
            val night =
                    newConfig.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK ==
                            android.content.res.Configuration.UI_MODE_NIGHT_YES
            bridge?.jsBridge?.callHandlerWithString("__elur_scheme", if (night) "dark" else "light")
        }
        if (::renderer.isInitialized) renderer.onConfigurationChanged()
    }

    override fun onPause() {
        super.onPause()
        // V13: sesión JS suspendida — el frame source deja de programar
        // commits mientras la app está en background (emit sigue
        // acumulando; resume() los vacía en un flush). sessionAlive:
        // una activity zombie no suspende la sesión de otra instancia.
        if (sessionAlive()) bridge?.jsBridge?.callHandler("__elur_suspend")
        // R4.1/ADR-0084: exportación en frontera de lifecycle — snapshot
        // JSON completo del lado host (commits/yoga/colas/heaps).
        for (line in ElurMetrics.dumpLogLines()) android.util.Log.i("ElurMetrics", line)
    }

    /**
     * Enruta respuestas de runtime permission al gate — módulos con PermissionDecl required (p.ej.
     * @elurjs/location) continúan ahí.
     */
    override fun onRequestPermissionsResult(
            requestCode: Int,
            permissions: Array<String>,
            grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        ElurPermissionGate.dispatch(requestCode, grantResults)
    }

    override fun onResume() {
        super.onResume()
        ElurAuthSessionModule.cancelPendingIfResumed()
        if (sessionAlive()) bridge?.jsBridge?.callHandler("__elur_resume")
    }

    // U21/ADR-0075: el snapshot de NavState que JS empujó por el módulo
    // "state" se escribe al Bundle — tras muerte de proceso en
    // background el sistema lo devuelve y el mount lo restaura antes
    // del push inicial (state.getRestore).
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        stateModule?.lastSnapshot?.let { outState.putString(KEY_NAV_SNAPSHOT, it) }
        android.util.Log.i(
                "ElurState",
                "[state] onSaveInstanceState len=${stateModule?.lastSnapshot?.length ?: -1}"
        )
    }

    private companion object {
        const val KEY_NAV_SNAPSHOT = "elur_nav_snapshot"
    }

    override fun onDestroy() {
        super.onDestroy()
        // R2.3: marcar la superficie ANTES de cerrar el bridge — los
        // apply posteados en vuelo se descartan como stale commits.
        if (::renderer.isInitialized) renderer.destroy()
        // Una activity zombie no debe interceptar el back de la
        // instancia nueva — el dispatcher androidx libera el callback
        // al DESTROYED del lifecycle, lo quitamos explícito antes.
        backPressedCallback.remove()
        // V13: __elur_close + nativeDestroy van dentro del guard de
        // sesión en destroy() — un cierre estampado de una activity
        // zombie llegaría al runtime de la sesión nueva.
        bridge?.destroy(bridgeSession)
    }
}
