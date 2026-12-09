package com.elur.universal

// P1-TREE (ADR-0018): el árbol Yoga vive en C++ (elurYoga.cpp) — este
// renderer solo crea Views, mide hojas y aplica ops `layout` (x,y,w,h
// relativos al padre → LayoutParams absolutos via margins).

import android.app.Activity
import android.graphics.Rect
import android.util.Log
import android.view.Choreographer
import android.view.MotionEvent
import android.view.TouchDelegate
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityEvent
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.TextView
import androidx.annotation.Keep
import androidx.tracing.Trace
import org.json.JSONArray
import org.json.JSONObject

class ElurRenderer(
        private val container: FrameLayout,
        private val bridge: JsBridge = ElurBridge,
        private val benchmarkMode: Boolean = false
) : ElurHostRenderer {
    /**
     * Registry de platform views: "module:view" → factory. Los módulos nativos registran sus
     * factories aquí (§6.2).
     */
    object PlatformViews {
        private val factories = mutableMapOf<String, (android.content.Context) -> View>()
        fun register(module: String, view: String, factory: (android.content.Context) -> View) {
            factories["$module:$view"] = factory
        }
        fun create(module: String, view: String, ctx: android.content.Context): View? =
                factories["$module:$view"]?.invoke(ctx)
    }
    // ADR-0026: concurrent — measureNode() lo lee desde el hilo JS
    // durante el layout Yoga mientras las ops lo escriben en main.
    private val views = java.util.concurrent.ConcurrentHashMap<Int, View>()
    private val handlers = mutableMapOf<Int, String>()
    /**
     * ADR-0204 — canales `load`/`error` de imagen. La entrega es async
     * (ElurImageService): el attach guarda el canal y el renderer lo
     * despacha cuando el bitmap/null llega. `imageFallback` es
     * `fallbackSrc`; `imageUsingFallback` evita bucles y distingue el
     * error definitivo (fallback también falló) del primario.
     */
    private val imageEvents = mutableMapOf<Int, MutableMap<String, InputChannel>>()
    private val imageFallback = mutableMapOf<Int, String>()
    private val imagePlaceholder = mutableMapOf<Int, Int>()
    private val sliderStep = mutableMapOf<Int, Int>()
    private val imageUsingFallback = mutableSetOf<Int>()
    private val swipeActionChannels = mutableMapOf<Int, InputChannel>()
    private data class ScrollListCfg(
            var horizontal: Boolean = false,
            var inverted: Boolean = false,
            var paging: Boolean = false,
            var columns: Int = 1,
            var refreshing: Boolean = false,
            var scrollLeft: Float? = null,
    )
    private val scrollListConfigs = mutableMapOf<Int, ScrollListCfg>()
    private val refreshChannels = mutableMapOf<Int, InputChannel>()
    private val changeChannels = mutableMapOf<Int, InputChannel>()
    /**
     * Nodos que son platform-view — sus attach-event caen en pvHandlers ("$id:$event" → handler +
     * continuous), no en el when estándar.
     */
    private val pvNodes = mutableSetOf<Int>()
    private val pvHandlers = mutableMapOf<String, Pair<String, Boolean>>()
    /**
     * R5.5/V11: pool de imágenes con cola ACOTADA — newFixedThreadPool usa LinkedBlockingQueue sin
     * cota (acepta 1000+ tareas pendientes con 4 workers). ArrayBlockingQueue(MAX_IMAGE_QUEUE) +
     * rechazo explícito: una src rechazada sale de inFlight y sus waiters conservan su tag — el
     * próximo loadImage de esa src reintenta. Nada se encola sin cota.
     */
    private val imageExecutor =
            java.util.concurrent.ThreadPoolExecutor(
                    4,
                    4,
                    0L,
                    java.util.concurrent.TimeUnit.MILLISECONDS,
                    java.util.concurrent.ArrayBlockingQueue(MAX_IMAGE_QUEUE)
            ) { _, _ ->
                // RejectedExecutionHandler → lanza en el hilo que encola;
                // loadRemoteImage lo captura y libera la entrada inFlight.
                throw java.util.concurrent.RejectedExecutionException("image queue full")
            }

    /**
     * U17/ADR-0071 — el pipeline de imágenes vive en ElurImageService (identidad de request
     * src+bucket, waiters dedup por view, purga por holder, budgets). El renderer solo inyecta las
     * primitivas Android (fetch/decode/deliver) — la semántica es JVM-testable.
     */
    /**
     * Coil 3 (ADR-0115): engine de fetch+decode para el path remoto de ElurImageService — disk
     * cache propia de Coil, okhttp, downsampling al bucket destino (Size(px,px)). Memory cache OFF:
     * el cache del servicio ya lleva budgets por bytes + liveBytes; duplicar sería contar dos
     * veces. El path remoto sin Coil (fetchRemote+decode) queda como fallback si el loader no
     * inicializa.
     */
    private val coilLoader: coil3.ImageLoader? =
            runCatching {
                        coil3.ImageLoader.Builder(container.context)
                                .components {
                                    add(coil3.network.okhttp.OkHttpNetworkFetcherFactory())
                                }
                                .memoryCachePolicy(coil3.request.CachePolicy.DISABLED)
                                .build()
                    }
                    .getOrNull()

    private fun coilFetch(src: String, targetPx: Int): android.graphics.Bitmap? {
        val loader = coilLoader ?: return null
        return kotlinx.coroutines.runBlocking {
            val req =
                    coil3.request.ImageRequest.Builder(container.context)
                            .data(src)
                            // El bucket de destino ES la request identity —
                            // Coil samplea el decode a ese tamaño (no entrega
                            // el bitmap full-size de la fuente remota).
                            .size(coil3.size.Size(targetPx, targetPx))
                            .build()
            val result = loader.execute(req)
            (result as? coil3.request.SuccessResult)?.image
                    ?.let { it as? coil3.BitmapImage }
                    ?.bitmap
        }
    }

    private val imageService =
            ElurImageService<android.widget.ImageView, android.graphics.Bitmap>(
                    submit = { task -> imageExecutor.execute(task) },
                    postMain = { action -> mainHandler.post(action) },
                    fetchRemote = { src -> fetchImageBytes(src) },
                    fetchRemoteDecoded = if (coilLoader != null) this::coilFetch else null,
                    fetchLocal = { src ->
                        container.context.assets.open(src).use { readBounded(it, MAX_IMAGE_BYTES) }
                    },
                    decode = { bytes, targetPx -> decodeSampled(bytes, targetPx) },
                    setImage = { v, bmp ->
                        if (bmp != null) v.setImageBitmap(bmp)
                        else
                                v.setImageDrawable(
                                        android.graphics.drawable.ColorDrawable(0xFFE0E0E0.toInt())
                                )
                    },
                    tagOf = { it.tag as? String },
                    isAlive = { id, v -> id < 0 || views[id] === v },
                    byteCountOf = { it.byteCount },
                    decodeBase64 = { payload ->
                        android.util.Base64.decode(payload, android.util.Base64.DEFAULT)
                    },
                    log = { msg, err -> Log.e("ElurImageService", msg, err) },
                    diskCacheDir = java.io.File(container.context.cacheDir, "elur-img-cache"),
                    onDelivered = { id, view, bmp ->
                        // El bitmap llega async — cambia la medida intrínseca de la
                        // hoja. Pseudo-ids negativos (filas nativas) no existen en
                        // Yoga — un remeasure sería un post+JNI a nodo inexistente.
                        if (id >= 0) {
                            ElurMetrics.recordRemeasure(1)
                            requestRemeasure(intArrayOf(id))
                        }
                        // ADR-0204 — fallback + eventos load/error.
                        imageSettled(id, view, bmp)
                    },
            )
    private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private val exitSpecs = mutableMapOf<Int, org.json.JSONObject>()
    // Screen detachado este frame (remove-child sobre el shell) — la op
    // nav-* lo consume para el parallax saliente (ADR-0013).
    private var detachedScreen: View? = null
    private val focusHandlers = mutableMapOf<Int, Pair<String?, String?>>()

    /**
     * TextWatchers vivos por nodo — referencia requerida para removeTextChangedListener en
     * detachEvent/deleteNode (R2.2).
     */
    private val inputWatchers = mutableMapOf<Int, android.text.TextWatcher>()

    /**
     * ADR-0109 — canal por evento: (handler, continuous, payload). El watcher compartido del
     * EditText los lee al disparar — attach independiente de "input" y "composition".
     */
    private data class InputChannel(
            val handler: String,
            val continuous: Boolean,
            val payload: String?
    )
    private val inputChannels = mutableMapOf<Int, InputChannel>()
    private val compositionChannels = mutableMapOf<Int, InputChannel>()

    /**
     * Escritura `value` diferida por composición IME activa (ADR-0109) — la última gana; se aplica
     * en la transición a composing=false.
     */
    private val pendingProgramValues = mutableMapOf<Int, String>()

    /**
     * ADR-0033: nodeId → handler del evento "scroll" por nodo. El payload es JSON {"y":..,"vh":..}
     * en unidades LÓGICAS (px/density) — mismo contrato que web (scrollTop/clientHeight CSS px).
     */
    private val scrollHandlers = mutableMapOf<Int, String>()
    private val scrollSettle = mutableMapOf<Int, Runnable>()

    /** ADR-0179: gestos y puntero por nodo (un View admite un solo touch/hover listener). */
    private val gestures = mutableMapOf<Int, NodeGestures>()
    /** ADR-0159/0179: canal `key` por nodo enfocable. */
    private val keyChannels = mutableMapOf<Int, InputChannel>()
    /** ADR-0179: atajos de ámbito ventana en orden de attach — gana el último vivo. */
    private data class Hotkey(val id: Int, val combo: String, val ch: InputChannel)
    private val hotkeys = mutableListOf<Hotkey>()

    /**
     * ADR-0179 — longPress, pan, hover, pointer y contextMenu de un nodo. Posee el OnTouchListener
     * y el OnHoverListener del View y reparte a los canales attachados. La última posición conocida
     * del puntero (touch-down o hover) da las coordenadas de longPress/contextMenu, cuyos listeners
     * del SO no las traen; sin ninguna (teclado/TalkBack) se usa el centro del nodo. Umbrales del
     * SO: ViewConfiguration (long-press timeout, touch slop).
     */
    private inner class NodeGestures(val id: Int, val view: View) {
        var longPress: InputChannel? = null
        var pan: InputChannel? = null
        var hover: InputChannel? = null
        var pointer: InputChannel? = null
        var contextMenu: InputChannel? = null
        var pinch: InputChannel? = null
        private var scaleDet: android.view.ScaleGestureDetector? = null
        private val density = view.resources.displayMetrics.density
        private val slop =
                android.view.ViewConfiguration.get(view.context).scaledTouchSlop.toDouble()
        private var lastX = Float.NaN
        private var lastY = Float.NaN
        private var downX = 0f
        private var downY = 0f
        private var panPointer = -1
        private var panning = false

        fun isEmpty() =
                longPress == null &&
                        pan == null &&
                        hover == null &&
                        pointer == null &&
                        contextMenu == null &&
                        pinch == null

        fun install() {
            view.setOnTouchListener { v, ev -> onTouch(v, ev) }
            view.setOnHoverListener { _, ev -> onHover(ev) }
            if (longPress != null) {
                // true consume el gesto: el UP posterior no produce click (press).
                view.setOnLongClickListener {
                    emitAt(longPress, "longPress")
                    true
                }
            } else {
                view.setOnLongClickListener(null)
                view.isLongClickable = false
            }
            if (contextMenu != null) {
                // Click secundario de mouse o botón del lápiz (API 23+).
                view.setOnContextClickListener {
                    emitAt(contextMenu, "contextMenu")
                    true
                }
            } else {
                view.setOnContextClickListener(null)
                view.isContextClickable = false
            }
            // pinch: ScaleGestureDetector del framework — payload del
            // contrato {scale,focalX,focalY,phase} en dp (events.ts).
            scaleDet =
                    if (pinch != null)
                            android.view.ScaleGestureDetector(
                                    view.context,
                                    object :
                                            android.view.ScaleGestureDetector
                                                    .SimpleOnScaleGestureListener() {
                                        override fun onScaleBegin(
                                                d: android.view.ScaleGestureDetector
                                        ): Boolean {
                                            emitPinch("start", d)
                                            return true
                                        }

                                        override fun onScale(
                                                d: android.view.ScaleGestureDetector
                                        ): Boolean {
                                            emitPinch("move", d)
                                            return true
                                        }

                                        override fun onScaleEnd(
                                                d: android.view.ScaleGestureDetector
                                        ) {
                                            emitPinch("end", d)
                                        }
                                    })
                    else null
        }

        private fun emitPinch(phase: String, d: android.view.ScaleGestureDetector) {
            val ch = pinch ?: return
            callEventHandler(
                    ch.handler,
                    "pinch",
                    "user",
                    "{\"phase\":\"$phase\",\"scale\":${d.scaleFactor}," +
                            "\"focalX\":${lg(d.focusX)},\"focalY\":${lg(d.focusY)}}",
                    ch.continuous && phase == "move",
                    ch.payload,
                    "pinch:$id"
            )
            scheduleFrameCallback()
        }

        fun uninstall() {
            view.setOnTouchListener(null)
            view.setOnHoverListener(null)
            view.setOnLongClickListener(null)
            view.isLongClickable = false
            view.setOnContextClickListener(null)
            view.isContextClickable = false
            scaleDet = null
        }

        private fun lg(px: Float) = px / density

        private fun emitAt(ch: InputChannel?, event: String) {
            ch ?: return
            val x = if (lastX.isNaN()) view.width / 2f else lastX
            val y = if (lastY.isNaN()) view.height / 2f else lastY
            callEventHandler(
                    ch.handler,
                    event,
                    "user",
                    "{\"x\":${lg(x)},\"y\":${lg(y)}}",
                    false,
                    ch.payload,
                    "node:$id"
            )
            scheduleFrameCallback()
        }

        // start/end/cancel discretos (no pueden perderse); move coalescido por frame si el
        // binding es continuous — el runnable coalescido precede al discreto siguiente.
        private fun emitPan(phase: String, x: Float, y: Float) {
            val ch = pan ?: return
            callEventHandler(
                    ch.handler,
                    "pan",
                    "user",
                    "{\"phase\":\"$phase\",\"x\":${lg(x)},\"y\":${lg(y)}," +
                            "\"dx\":${lg(x - downX)},\"dy\":${lg(y - downY)}}",
                    ch.continuous && phase == "move",
                    ch.payload,
                    "pan:$id"
            )
            scheduleFrameCallback()
        }

        private fun onTouch(v: View, ev: MotionEvent): Boolean {
            scaleDet?.onTouchEvent(ev)
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = ev.x
                    downY = ev.y
                    lastX = ev.x
                    lastY = ev.y
                    panning = false
                    panPointer = ev.getPointerId(0)
                    if (pan != null) {
                        // Paridad web `touch-action:none`: el pan del nodo no cede al scroll
                        // ancestro.
                        v.parent?.requestDisallowInterceptTouchEvent(true)
                        // Sin click/long-click que consuman el DOWN no llegarían los MOVE.
                        return !v.isClickable && !v.isLongClickable
                    }
                }
                MotionEvent.ACTION_MOVE -> {
                    if (pan == null) return false
                    val i = ev.findPointerIndex(panPointer)
                    if (i < 0) return false
                    val x = ev.getX(i)
                    val y = ev.getY(i)
                    lastX = x
                    lastY = y
                    if (!panning) {
                        if (Math.hypot((x - downX).toDouble(), (y - downY).toDouble()) <= slop) {
                            return false
                        }
                        // Un pan iniciado no es press ni longPress.
                        panning = true
                        v.cancelLongPress()
                        v.isPressed = false
                        emitPan("start", x, y)
                    } else emitPan("move", x, y)
                    return true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL ->
                        if (panning) {
                            panning = false
                            emitPan(
                                    if (ev.actionMasked == MotionEvent.ACTION_UP) "end"
                                    else "cancel",
                                    ev.x,
                                    ev.y
                            )
                            return true
                        }
            }
            return false
        }

        // No consume: el estado hovered nativo (stateStyle, tooltips) sigue funcionando.
        private fun onHover(ev: MotionEvent): Boolean {
            lastX = ev.x
            lastY = ev.y
            val phase =
                    when (ev.actionMasked) {
                        MotionEvent.ACTION_HOVER_ENTER -> "enter"
                        MotionEvent.ACTION_HOVER_MOVE -> "move"
                        MotionEvent.ACTION_HOVER_EXIT -> "leave"
                        else -> return false
                    }
            val h = hover
            if (phase == "enter" && h != null) {
                callEventHandler(h.handler, "hover", "user", "{}", false, h.payload, "node:$id")
            }
            pointer?.let {
                callEventHandler(
                        it.handler,
                        "pointer",
                        "user",
                        "{\"phase\":\"$phase\",\"x\":${lg(ev.x)},\"y\":${lg(ev.y)}}",
                        it.continuous && phase == "move",
                        it.payload,
                        "pointer:$id"
                )
            }
            if (h != null || pointer != null) scheduleFrameCallback()
            return false
        }
    }

    /**
     * ADR-0179 — atajos de ámbito ventana. La Activity entrega cada tecla antes que el foco: si el
     * combo canónico coincide con un `shortcut` de un nodo vivo (gana el último adjuntado) se
     * consume y se despacha con el payload del attach ({combo}).
     */
    override fun onHotkey(ev: android.view.KeyEvent, focus: View?): Boolean {
        if (hotkeys.isEmpty() ||
                        ev.action != android.view.KeyEvent.ACTION_DOWN ||
                        ev.repeatCount > 0
        )
                return false
        val name = domKeyName(ev) ?: return false
        val combo =
                comboOfKey(
                        name,
                        ev.isCtrlPressed,
                        ev.isAltPressed,
                        ev.isShiftPressed,
                        ev.isMetaPressed
                )
        if (focus is EditText && !firesWhileEditing(combo)) return false
        for (i in hotkeys.indices.reversed()) {
            val h = hotkeys[i]
            if (h.combo != combo || views[h.id]?.isAttachedToWindow != true) continue
            callEventHandler(
                    h.ch.handler,
                    "shortcut",
                    "user",
                    "{}",
                    false,
                    h.ch.payload,
                    "node:${h.id}"
            )
            scheduleFrameCallback()
            return true
        }
        return false
    }

    /**
     * Profundidad y stack de entries por shell — autoritativos desde ABI v3 (ADR-0032): cada op
     * nav-* lleva depth + ids ordenados post-commit, el host no deriva por deltas (derivaba en
     * tab-switch y deep link frío). El host lo necesita para registrar el OnBackInvokedCallback
     * solo cuando hay algo que popear — en raíz el sistema aplica finish.
     */
    private val shellDepth = HashMap<String, Int>()
    private val shellStacks = HashMap<String, List<String>>()
    override var onNavDepthChanged: ((Int) -> Unit)? = null
    override var onBackInterceptChanged: ((Boolean) -> Unit)? = null
    /** ADR-0191 §arranque — primera tanda de ops con contenido (TTFD). */
    override var onFirstApply: (() -> Unit)? = null
    private var firstApplySeen = false

    /**
     * R2.3 — surfaceEpoch: commits posteados antes de destroy() que aterrizan después se descartan
     * aquí (apply en una superficie muerta = trabajo perdido o crash). Tras apply real se devuelve
     * `__elur_commit_ack` al hilo JS — el host mide pendingAcks.
     */
    @Volatile private var destroyed = false
    private var staleCommits = 0

    /**
     * R4.5 — ids de hojas que alguna vez midieron (los únicos nodos con MeasureFunc llegan a
     * measureNode). Los usa onConfigurationChanged para re-medir todo — fontScale cambia la medida
     * de cada TextView.
     */
    private val measuredIds = java.util.concurrent.ConcurrentHashMap.newKeySet<Int>()

    /**
     * R4.7 — targets táctiles (§1.4): vistas con `press` y tamaño < 48dp reciben un TouchDelegate
     * en el padre que expande su zona de impacto sin alterar el layout (ElurTouchTargets).
     * `touchTargets` = id→view a las que se instaló (para recálculo tras cada op layout). La lista
     * nativa (ElurListView) usa el mismo helper por fila reciclada. Todo en main.
     */
    private val touchTargets = mutableMapOf<Int, View>()

    /**
     * Espejo de g_absorbedByButton (elurYoga.cpp): un hijo `text` absorbido por un Button no monta
     * vista — su texto es el label del padre. update-text del hijo debe reenviarse al Button y su
     * re-medida marca dirty al PADRE (eso ya lo redirige C++ en yogaMarkLeafDirty).
     */
    private val absorbedByButton = mutableMapOf<Int, Int>()
    /** ADR-0201 — KeyListener original de un EditText readOnly (restore). */
    private val readOnlyKeyListeners =
            mutableMapOf<Int, android.text.method.KeyListener?>()

    /**
     * R4.7 — hojas con rect degenerado pendientes de re-medida. Una hoja medida a 0 queda en 0px de
     * por vida si su respuesta se pierde (el delta-emit no la vuelve a mencionar), así que el id se
     * retiene aquí y se re-verifica tras CADA apply por los bounds reales de la vista — no por los
     * ops del frame. Un rect sano la retira; un rect aún degenerado consume un reintento (máx 8 por
     * nodo — el cold start de un emulador en churn puede tumbar varias rondas seguidas).
     */
    private val pendingZero = HashMap<Int, Int>()

    /** Instala/actualiza la zona táctil expandida de `view` (48dp mínimo — ElurTouchTargets). */
    private fun ensureMinTouchTarget(view: View) {
        ElurTouchTargets.register(view)
    }

    /** Retira la zona expandida de `view` si alguna vez se instaló. */
    private fun releaseTouchTarget(view: View) {
        ElurTouchTargets.release(view)
    }

    /**
     * R4.4 — seq monotónico de requests de re-medida: liga cada requestLeafRemeasure con la
     * respuesta (frame negativo -seq). Las respuestas aplican en el mismo orden FIFO en que se
     * emitieron (JS thread → main), y cada una lleva DELTAS por nodo (C++ no re-emite rects ya
     * emitidos): descartar una respuesta "superada" perdería geometría que ningún frame posterior
     * re-emite — los nodos quedarían con rects stale de por vida. El guard es por tanto monotónico
     * de APLICACIÓN (`isStaleLayoutResponse` solo descarta replays fuera de orden) + descarte por
     * generación en `dropFrame`. Solo se toca en main.
     */
    private val remeasureSeq = java.util.concurrent.atomic.AtomicInteger(0)
    private var lastRemeasureReqSeq = 0
    private var lastAppliedLayoutSeq = 0

    private fun requestRemeasure(ids: IntArray) {
        val seq = remeasureSeq.incrementAndGet()
        lastRemeasureReqSeq = seq
        bridge.requestLeafRemeasure(ids, seq)
    }

    /**
     * R4.5 — cambio de configuración sin recreación (fontScale, orientación, teclado): las medidas
     * de hoja que dependían de fontScale/densidad quedan obsoletas — marcar TODAS las hojas medidas
     * como dirty (Yoga recalcula con la config nueva) y forzar relayout. El viewport nuevo lo
     * reporta la Activity (setViewport) antes de esta llamada.
     */
    override fun onConfigurationChanged() {
        // R4.7: re-aplicar los sp declarados ANTES de la re-medida —
        // view.textSize guarda px resueltos con la fontScale vieja.
        ElurFontScale.reapplyAll(container)
        emitReducedMotion()
        if (measuredIds.isNotEmpty()) {
            ElurMetrics.recordRemeasure(measuredIds.size)
            requestRemeasure(measuredIds.toIntArray())
        }
        container.requestLayout()
    }

    override fun measureNodeInWindow(id: Int): FloatArray? {
        val target = absorbedByButton[id]?.let { views[it] } ?: views[id] ?: return null
        val d = container.resources.displayMetrics.density.coerceAtLeast(0.001f)
        val vLoc = IntArray(2)
        val cLoc = IntArray(2)
        target.getLocationInWindow(vLoc)
        container.getLocationInWindow(cLoc)
        return floatArrayOf(
                (vLoc[0] - cLoc[0]) / d,
                (vLoc[1] - cLoc[1]) / d,
                target.width / d,
                target.height / d,
        )
    }

    private fun emitReducedMotion() {
        val reduced =
                android.os.Build.VERSION.SDK_INT >= 26 &&
                        !android.animation.ValueAnimator.areAnimatorsEnabled()
        bridge.callHandlerWithString("__elur_reduced_motion", if (reduced) "1" else "0")
    }

    /**
     * U11: init reportó failed — la sesión JS no registró handlers y nunca aplicará ops. Se muestra
     * el fallo en vez de una pantalla en blanco muda (la sesión sigue viva para logs/diagnóstico).
     */
    override fun onEngineFailed() {
        ElurMetrics.recordError("engine-init", "{\"source\":\"nativeInit\"}")
        container.post {
            if (destroyed) return@post
            val tv = android.widget.TextView(container.context)
            tv.text = "elur: engine init failed — revisar logcat (eval de bundle)"
            tv.setTextColor(0xffcc2255.toInt())
            tv.setPadding(32, 96, 32, 32)
            container.addView(tv)
        }
    }

    /**
     * ADR-0191 — ElurBridge.reportError(kind, json): canal de errores de producción JS→host. El
     * JS-side reporta transiciones anómalas de sesión (overflow→closing, close con contadores
     * sucios) y el host reporta js-stall/prev-exit. Todo aterriza en el ring de [ElurMetrics] —
     * exportable en el dump, loggeado al instante. Llamado desde el hilo JS vía JNI — nunca lanza
     * hacia el engine.
     */
    fun reportError(kind: String, json: String) {
        runCatching { ElurMetrics.recordError(kind, json) }
    }

    override fun destroy() {
        destroyed = true
        // R5.5/V11: el executor muere con el renderer (sus posts a main
        // comprueban `destroyed`); inFlight se purga y el cache se libera
        // explícitamente — los bitmaps no sobreviven al renderer.
        imageExecutor.shutdownNow()
        imageService.clear()
        lastMeasures.clear()
        pendingZero.clear()
        // ADR-0051: los módulos mueren con la sesión — las respuestas
        // tardías se descartan en JS (sesión closed) y aquí (destroyed).
        moduleRegistry.clear()
        // ADR-0055: las regiones de eventos son por sesión — release
        // (las proyecciones JS vivas conservan sus datos, ver §6.4.7).
        for ((_, h) in eventRegions) bridge.cesmRelease(h)
        eventRegions.clear()
        // ADR-0087: el contexto UI de worklets muere con la sesión —
        // los emits posteriores caen en el guard de destroyed.
        ElurUiWorklet.reset(container)
        ElurUiWorklet.viewLookup = { null }
    }

    /**
     * ADR-0106 — I/O CESM del registry: anillos por nombre vía JsBridge (g_cesm es mutex-guardado y
     * el ring es SPSC — seguro desde main).
     */
    private val cesmIoImpl =
            CesmIo(
                    createRegion = { name, bytes, ring, ws ->
                        if (ring) bridge.cesmCreateRing(name, bytes, ws)
                        else bridge.cesmCreateRegion(name, bytes, ws)
                    },
                    ringRead = { name, n -> bridge.cesmRingReadByName(name, n) },
                    ringWrite = { name, bytes -> bridge.cesmRingWriteByName(name, bytes) },
            )

    // ADR-0043/0051/0076: superficie de módulos nativos. JS llama
    // ElurBridge.callCommand → JNI → aquí (hilo JS) → dispatch en main.
    // La respuesta vuelve por __elur_module_result vía JsBridge. El canal
    // de control __elur_module_ctl (handshake + suscripciones) lo atiende
    // el propio registry — capabilities declara las primitivas que este
    // host prueba (sharedMemory solo si CESM está activo en la sesión).
    val moduleRegistry =
            ModuleRegistry(
                    postToJs = { handler, payload ->
                        if (!destroyed) {
                            try {
                                bridge.callHandlerWithString(handler, payload)
                            } catch (e: Exception) {
                                Log.e("ElurRenderer", "[module] reply a hilo JS caído", e)
                            }
                        }
                    },
                    postToJsCoalesced = { handler, payload, key ->
                        if (!destroyed) {
                            try {
                                bridge.callHandlerWithStringCoalesced(handler, payload, key)
                            } catch (e: Exception) {
                                Log.e("ElurRenderer", "[module] evento a hilo JS caído", e)
                            }
                        }
                    },
                    capabilities = {
                        if (cesmEnabled) setOf("commands", "events", "sharedMemory", "binaryCodec")
                        else setOf("commands", "events")
                    },
                    // ADR-0106 — I/O CESM para `cesm.create` y los
                    // marcadores $bin del codec: anillos por nombre sobre
                    // el JsBridge. g_cesm es mutex-guardado y el ring es
                    // SPSC — llamadas seguras desde main. Provider porque
                    // cesmEnabled se activa tras construir el renderer.
                    cesmIo = { if (cesmEnabled) cesmIoImpl else null },
                    // ADR-0094 §12 — timeouts de CommandSpec.timeoutMs se
                    // arman contra el main looper; worker commands salen
                    // al executor del registry.
                    timeoutScheduler = { ms, action -> mainHandler.postDelayed(action, ms) },
                    // ADR-0093 §10.2 — el comando estándar
                    // permission.request corre el diálogo del SO vía el
                    // gate (Activity del container); sin ella → el
                    // requester devuelve false → `unavailable`.
                    permissionRequester = { perm, cont ->
                        val act = container.context as? Activity
                        if (act == null) {
                            false
                        } else {
                            ElurPermissionGate.ensure(act, perm, cont)
                            true
                        }
                    },
            )

    /** Registro público del host — MainActivity/plugins instalan módulos. */
    override fun registerModule(module: ElurModule) = moduleRegistry.register(module)

    // ADR-0087 (R6.2): UIThreadRunner — JS llama ElurBridge.uiWorklet*
    // vía JNI (hilo JS); ElurUiWorklet postea al hilo UI donde vive el
    // segundo contexto QuickJS. viewLookup usa el mapa vivo del renderer.
    init {
        ElurUiWorklet.attach(
                lookup = { id -> views[id] },
                post = { handler, payload ->
                    if (!destroyed) {
                        try {
                            bridge.callHandlerWithString(handler, payload)
                        } catch (e: Exception) {
                            Log.e("ElurRenderer", "[uiwk] reply a hilo JS caído", e)
                        }
                    }
                },
        )
        ElurUiWorklet.density = container.resources.displayMetrics.density
        // ADR-0087 §cesm — el resolver de regiones workletSafe va al
        // bridge del motor activo (QuickJS u Hermes — mismo contrato).
        ElurUiWorklet.cesmAttach = { name -> bridge.cesmAttachUi(name) }
        ElurUiWorklet.cesmDetach = { name -> bridge.cesmDetachUi(name) }
    }

    @Keep
    fun uiWorkletStart(specJson: String) {
        ElurUiWorklet.register(specJson, container)
    }

    @Keep
    fun uiWorkletCancel(id: String) {
        ElurUiWorklet.cancel(id, container)
    }

    @Keep
    fun uiWorkletSyncSignal(name: String, v: Double) {
        ElurUiWorklet.syncSignal(name, v, container)
    }

    @Keep
    fun uiWorkletReset() {
        ElurUiWorklet.reset(container)
    }

    @Keep
    fun callCommand(callId: Int, module: String, command: String, argsJson: String) {
        // Llamado desde el hilo JS vía JNI — el módulo puede tocar
        // Views/permisos: el dispatch va a main; la respuesta es async.
        container.post {
            if (!destroyed) moduleRegistry.dispatch(callId, module, command, argsJson)
        }
    }

    @Keep
    fun cancelCommand(callId: Int) {
        container.post { if (!destroyed) moduleRegistry.cancel(callId) }
    }

    private fun ackCommit(frame: Int) {
        if (destroyed) return
        // V12: frames host-initiated (layout de re-medida/resize) llevan
        // id ≤0 — no son commits de JS y no deben ack-earse (un ack con
        // id 0/negativo sería ruido para el contador lastAcked del lane).
        if (frame <= 0) return
        try {
            bridge.callHandlerWithString("__elur_commit_ack", frame.toString())
        } catch (_: Exception) {
            // el hilo JS puede estar cerrándose — el ack es best-effort
        }
    }

    /**
     * ADR-0032: fija el estado autoritativo del shell desde la op nav decodificada (depth · stack
     * base→top) — sin deltas.
     */
    private fun applyNavState(shellId: String, depth: Int, stack: List<String>) {
        shellDepth[shellId] = depth
        shellStacks[shellId] = stack
        onNavDepthChanged?.invoke(shellDepth.values.maxOrNull() ?: 0)
    }

    private fun jsonToMap(o: JSONObject): Map<String, Any> {
        val map = mutableMapOf<String, Any>()
        val keys = o.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            map[k] = o.get(k)
        }
        return map
    }

    init {
        // P1-TREE: el árbol Yoga C++ necesita el viewport real. Se reporta
        // al primer layout y en cada resize (rotation, split-screen…).
        var lastVpW = -1
        var lastVpH = -1
        var lastVpD = -1f
        var lastVpRtl = false
        val reportViewport = {
            val w = container.width
            val h = container.height
            if (w > 0 && h > 0) {
                val density = container.resources.displayMetrics.density
                val fontScale = container.resources.configuration.fontScale
                val rtl = container.layoutDirection == android.view.View.LAYOUT_DIRECTION_RTL
                if (w != lastVpW || h != lastVpH || density != lastVpD || rtl != lastVpRtl) {
                    lastVpW = w
                    lastVpH = h
                    lastVpD = density
                    lastVpRtl = rtl
                    bridge.setViewport(w.toFloat(), h.toFloat(), density, rtl)
                    // ADR-0197: la señal JS `viewport` usa unidades lógicas.
                    bridge.callHandlerWithString(
                            "__elur_viewport",
                            org.json.JSONObject()
                                    .put("width", w.toDouble() / density)
                                    .put("height", h.toDouble() / density)
                                    .put("fontScale", fontScale.toDouble())
                                    .toString()
                    )
                    emitReducedMotion()
                }
            }
        }
        container.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> reportViewport() }
        container.post { reportViewport() }

        // U12: safe-area + IME para TODO shell — antes el padding del
        // status bar solo se aplicaba dentro de materializeShell(tabs):
        // el feed (stack) quedaba edge-to-edge bajo la status bar.
        // shellBottomInset lo pone el shell con barra propia (tabs → bnv
        // margin ya compensa el nav bar; no se suma dos veces).
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(container) { v, insets ->
            val sys = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.ime())
            val bottom =
                    if (ime.bottom > 0) ime.bottom else if (shellBottomInset == 0) sys.bottom else 0
            v.setPadding(0, sys.top, 0, bottom)
            // ADR-0197: insets lógicos para safeArea/keyboardAvoiding.
            val density = v.resources.displayMetrics.density
            bridge.callHandlerWithString(
                    "__elur_insets",
                    org.json.JSONObject()
                            .put("top", sys.top.toDouble() / density)
                            .put("right", sys.right.toDouble() / density)
                            .put("bottom", sys.bottom.toDouble() / density)
                            .put("left", sys.left.toDouble() / density)
                            .put("imeBottom", ime.bottom.toDouble() / density)
                            .toString()
            )
            insets
        }
    }

    /**
     * Alto de la barra del shell que ya compensa el nav bar (tabs). 0 = ningún shell compensa → el
     * inset listener aplica sys.bottom.
     */
    private var shellBottomInset = 0

    // Deferred render: batch multiple applyDisplayList calls into one VSync-aligned frame
    /** Lotes JSON pendientes + su ts de post (R4.1: qw = post→drain). */
    private val pendingBatches = mutableListOf<Pair<String, Long>>()
    private var frameCallbackScheduled = false
    private val frameCallback =
            Choreographer.FrameCallback { frameTimeNanos ->
                frameCallbackScheduled = false

                // Flush any pending JS ops before processing batches.
                // This groups multiple handler calls into 1 flush per frame.
                try {
                    bridge.flushPending()
                } catch (e: Exception) {}

                drainPendingBatches()
            }

    /**
     * Mergea pendingBatches y aplica — usado por el frame callback y por el swipe-back (el preview
     * debe montar sin esperar al vsync).
     */
    private fun drainPendingBatches() {
        if (pendingBatches.isEmpty()) return

        val t0 = System.nanoTime()
        val mergedOps = org.json.JSONArray()
        var frame = 0
        var bytes = 0
        // qw del drain = post del batch más viejo → inicio (el merge
        // espera al frame cb — la espera real es hasta el más antiguo).
        var oldestPost = Long.MAX_VALUE
        for ((json, postedAt) in pendingBatches) {
            if (postedAt < oldestPost) oldestPost = postedAt
            bytes += json.length
            val batch = JSONObject(json)
            frame = batch.optInt("frame", 0)
            val ops = batch.getJSONArray("ops")
            for (i in 0 until ops.length()) {
                mergedOps.put(ops.get(i))
            }
        }
        val queueWaitMs = (t0 - oldestPost) / 1_000_000.0
        val t1 = System.nanoTime()
        pendingBatches.clear()

        Log.i(
                "ElurRenderer",
                "[applyDisplayList] merged ${mergedOps.length()} ops from frame=$frame"
        )
        applyOps(mergedOps)
        ackCommit(frame)
        val t2 = System.nanoTime()

        val parseMs = (t1 - t0) / 1_000_000.0
        val applyMs = (t2 - t1) / 1_000_000.0
        val totalMs = (t2 - t0) / 1_000_000.0
        // R4.1: el drain JSON se registra como un commit (frame = el del
        // último batch del merge; las hojas re-medidas ya contaron en
        // recordRemeasure dentro de applyOps).
        ElurMetrics.recordCommit(frame.toLong(), mergedOps.length(), bytes, totalMs, queueWaitMs, 0)
        Log.i(
                "ElurRenderer",
                "[perf] ops=${mergedOps.length()} parse=${String.format("%.2f", parseMs)}ms apply=${String.format("%.2f", applyMs)}ms total=${String.format("%.2f", totalMs)}ms"
        )
    }

    // JNI callback del árbol Yoga C++: mide una hoja (text, image,
    // text-input, switch, slider). ADR-0026: llega en el hilo JS durante
    // YGNodeCalculateLayout. view.measure() NO es thread-safe — Switch/
    // SeekBar mutan DrawableContainerState (crash: mDrawableFutures NPE
    // concurrente con el traversal de main). Se delega a main con latch:
    // main nunca espera síncrono al hilo JS (todo inbound es posteado),
    // así que el bloqueo no puede deadlockear; timeout como cinturón.
    // `views` es ConcurrentHashMap (único acceso cross-thread).
    // Packs: (measuredWidth << 32) | measuredHeight
    /**
     * V12: timeouts de medida observables — un await agotado ya no devuelve 0 silencioso (hoja
     * medida a cero = contenido invisible sin rastro). Se cuenta y se devuelve la última medida
     * conocida del nodo (stale > cero: layout aproximado en vez de vacío).
     */
    @Volatile
    var measureTimeouts = 0
        private set
    @Volatile
    var measureCalls = 0
        private set
    private val lastMeasures = java.util.concurrent.ConcurrentHashMap<Int, Long>()

    /**
     * U12+R4.2: cache de medidas por nodo — clave = constraints (w/wMode/h/hMode) + contenido
     * (texto+textSize+typeface) + fontScale + densidad. Un relayout de Yoga con las mismas entradas
     * no re-mide la view. Acotado por nodo (MAX_MEASURE_ENTRIES).
     */
    private val measureCache =
            java.util.concurrent.ConcurrentHashMap<Int, java.util.LinkedHashMap<String, Long>>()
    private val MAX_MEASURE_ENTRIES = 8

    /** Identidad de contenido que afecta la medida (hoy: texto de hojas). */
    private fun measureContentKey(view: View): String =
            when (view) {
                is EditText ->
                        "${view.text}|${view.textSize}|${view.typeface?.hashCode() ?: 0}" +
                                "|${view.paddingLeft},${view.paddingRight}"
                // ADR-0147: los spans cambian la medida con el mismo
                // texto — forman parte de la clave con sus parámetros.
                // El padding de la vista (applyLeafPadding) entra en la
                // medida vía compoundPadding — forma parte de la clave.
                is TextView ->
                        "${view.text}|${view.textSize}|${view.typeface?.hashCode() ?: 0}" +
                                "|${spansKeyOf(view.text)}" +
                                "|${view.paddingLeft},${view.paddingRight}"
                else -> ""
            }

    /**
     * Identidad estructural de los spans aplicados — el mismo texto con otro reparto de estilos no
     * puede compartir medida cacheada.
     */
    private fun spansKeyOf(text: CharSequence): String {
        if (text !is android.text.Spanned) return ""
        val spans =
                text.getSpans(0, text.length, Any::class.java).sortedBy {
                    "${it.javaClass.name}:${text.getSpanStart(it)}:${text.getSpanEnd(it)}"
                }
        val sb = StringBuilder()
        for (s in spans) {
            sb.append(s.javaClass.simpleName)
                    .append('@')
                    .append(text.getSpanStart(s))
                    .append('-')
                    .append(text.getSpanEnd(s))
            when (s) {
                is android.text.style.StyleSpan -> sb.append('=').append(s.style)
                is android.text.style.AbsoluteSizeSpan -> sb.append('=').append(s.size)
                is android.text.style.ForegroundColorSpan ->
                        sb.append('=').append(s.foregroundColor)
                is android.text.style.BackgroundColorSpan ->
                        sb.append('=').append(s.backgroundColor)
                is SpanLetterSpacing -> sb.append('=').append(s.ems)
                is SpanTypeface -> sb.append('=').append(s.tf.hashCode())
            }
            sb.append(';')
        }
        return sb.toString()
    }

    private fun measureKey(view: View, w: Float, wMode: Int, h: Float, hMode: Int) =
            "$w|$wMode|$h|$hMode|${measureContentKey(view)}|" +
                    "${view.resources.configuration.fontScale}|" +
                    "${view.resources.displayMetrics.density}|" +
                    // line-height declarado cambia la medida con la misma
                    // textSize — forma parte de la clave como el resto de
                    // la tipografía (R4.5).
                    "${(view as? TextView)?.lineSpacingExtra}|" +
                    "${(view as? TextView)?.lineSpacingMultiplier}|" +
                    "${(view as? TextView)?.includeFontPadding}|" +
                    "${(view as? TextView)?.maxLines}|" +
                    "${(view as? TextView)?.ellipsize}"

    private fun spec(v: Float, m: Int): Int =
            when (m) {
                1 -> // YGMeasureModeExactly
                View.MeasureSpec.makeMeasureSpec(kotlin.math.ceil(v.toDouble()).toInt(), View.MeasureSpec.EXACTLY)
                2 -> // YGMeasureModeAtMost
                View.MeasureSpec.makeMeasureSpec(kotlin.math.ceil(v.toDouble()).toInt(), View.MeasureSpec.AT_MOST)
                else -> View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
            }

    /**
     * ADR-0116: medida de texto en el propio hilo JS — `PrecomputedTextCompat` + `StaticLayout` son
     * thread-safe por contrato (no mutan la View), así que una hoja TextView/Button no necesita el
     * latch a main. Devuelve el packed (w<<32|h) ya cacheado, o null para que el llamador caiga al
     * path de latch (editable, imagen, control nativo, o cualquier fallo de plataforma). Misma
     * matemática de constraints que View.measure: padding compuesto dentro de la spec, desired =
     * max line width, min = suggestedMinimum*.
     */
    private val UNBOUNDED_TEXT_WIDTH = 1 shl 20
    @Volatile private var measureOffUiWarned = false

    /**
     * StaticLayout off-UI del contenido actual del TextView — mismo resultado que la pasada de
     * medida del widget, sin tocar la View. Thread-safe por contrato de
     * PrecomputedText/StaticLayout. Devuelve null en cualquier fallo de plataforma (el llamador cae
     * al path clásico).
     */
    private fun buildOffUiTextLayout(view: TextView, w: Float, wMode: Int): android.text.Layout? {
        return runCatching {
                    val text = view.text ?: return null
                    val params = androidx.core.widget.TextViewCompat.getTextMetricsParams(view)
                    val precomputed = androidx.core.text.PrecomputedTextCompat.create(text, params)
                    // API 29+: StaticLayout reusa el shaping solo si recibe el
                    // PrecomputedText de plataforma, no el wrapper compat.
                    val seq: CharSequence =
                            if (android.os.Build.VERSION.SDK_INT >= 29) precomputed.precomputedText
                            else precomputed
                    val padW = view.compoundPaddingLeft + view.compoundPaddingRight
                    val availW =
                            if (wMode == 0) UNBOUNDED_TEXT_WIDTH
                            else (kotlin.math.ceil(w.toDouble()).toInt() - padW).coerceAtLeast(0)
                    val builder =
                            android.text.StaticLayout.Builder.obtain(
                                            seq,
                                            0,
                                            seq.length,
                                            params.textPaint,
                                            availW
                                    )
                                    .setLineSpacing(
                                            view.lineSpacingExtra,
                                            view.lineSpacingMultiplier
                                    )
                                    .setIncludePad(view.includeFontPadding)
                                    .setEllipsize(view.ellipsize)
                                    .setMaxLines(view.maxLines)
                                    .apply {
                                        // getTextMetricsParams puede devolver
                                        // textDirection null (API 34): un NPE
                                        // aquí cae a getOrNull → TODA la medida
                                        // de texto iría al latch a main.
                                        params.textDirection?.let { setTextDirection(it) }
                                    }
                    if (android.os.Build.VERSION.SDK_INT >= 23) {
                        builder.setBreakStrategy(view.breakStrategy)
                                .setHyphenationFrequency(view.hyphenationFrequency)
                    }
                    builder.build()
                }
                .getOrNull()
    }

    private fun tryMeasureTextOffUi(
            view: TextView,
            id: Int,
            cacheKey: String,
            w: Float,
            wMode: Int,
            h: Float,
            hMode: Int
    ): Long? {
        // Texto vacío: CSS no genera line-box → 0×0. StaticLayout con ""
        // produce una línea entera (ascent+descent) — divergencia de
        // paridad medida por la matriz (ADR-0154). Solo textos puros:
        // un EditText vacío sí tiene caja real (hint/cursor/línea).
        if (view !is ElurEditText && view.text.isNullOrBlank()) {
            val packed0 = packMeasuredSize(0, 0)
            lastMeasures[id] = packed0
            return packed0
        }
        val packed =
                runCatching {
                            val layout =
                                    buildOffUiTextLayout(view, w, wMode) ?: return@runCatching null
                            val padW = view.compoundPaddingLeft + view.compoundPaddingRight
                            var desiredW = 0f
                            for (i in 0 until layout.lineCount) {
                                desiredW = kotlin.math.max(
                                        desiredW,
                                        kotlin.math.max(layout.getLineMax(i), layout.getLineWidth(i))
                                )
                            }
                            // ceil, no round: round-to-nearest puede quedar
                            // hasta 0.5px por debajo del advance real del
                            // texto; la vista renderiza con ese ancho menos
                            // el padding y la última glifo ya no cabe en la
                            // línea 1 — salta a una línea 2 invisible (el
                            // carácter final desaparece entero, con espacio
                            // libre a la derecha, dependiendo de la parte
                            // fraccionaria del ancho de cada string).
                            val measuredW =
                                    resolveMeasureSize(
                                                    kotlin.math.ceil(desiredW.toDouble()).toInt() +
                                                            padW,
                                                    w,
                                                    wMode
                                            )
                                            .coerceAtLeast(view.minimumWidth)
                            // line-height unitless (ADR-0140): la caja CSS
                            // es exactamente lineCount × lh × fontSize — la
                            // última línea en StaticLayout conserva el extent
                            // natural de la fuente (ascent→descent o
                            // top→bottom según includePad) y nunca iguala el
                            // line-height declarado.
                            val lhTag = view.getTag(R.id.elur_line_height) as? Float
                            val contentH =
                                    if (lhTag != null) layout.lineCount * lhTag * view.textSize
                                    else layout.height.toFloat()
                            val measuredH =
                                    resolveMeasureSize(
                                                    Math.round(contentH) +
                                                            view.extendedPaddingTop +
                                                            view.extendedPaddingBottom,
                                                    h,
                                                    hMode
                                            )
                                            .coerceAtLeast(view.minimumHeight)
                            packMeasuredSize(measuredW, measuredH)
                        }
                        .getOrNull()
                        ?: return null
        lastMeasures[id] = packed
        val cache =
                measureCache.getOrPut(id) {
                    object : java.util.LinkedHashMap<String, Long>() {
                        override fun removeEldestEntry(e: MutableMap.MutableEntry<String, Long>?) =
                                size > MAX_MEASURE_ENTRIES
                    }
                }
        cache[cacheKey] = packed
        ElurMetrics.recordMeasureOffUi()
        return packed
    }

    private fun doMeasure(
            view: View,
            id: Int,
            cacheKey: String,
            w: Float,
            wMode: Int,
            h: Float,
            hMode: Int
    ): Long {
        view.measure(spec(w, wMode), spec(h, hMode))
        val packed =
                (view.measuredWidth.toLong() shl 32) or
                        (view.measuredHeight.toLong() and 0xffffffffL)
        lastMeasures[id] = packed
        val cache =
                measureCache.getOrPut(id) {
                    // LinkedHashMap accessOrder=false: evicción del más
                    // viejo por orden de inserción.
                    object : java.util.LinkedHashMap<String, Long>() {
                        override fun removeEldestEntry(e: MutableMap.MutableEntry<String, Long>?) =
                                size > MAX_MEASURE_ENTRIES
                    }
                }
        cache[cacheKey] = packed
        return packed
    }

    /**
     * R4.3/ADR-0085: pasada collect de Yoga — en modo defer las medidas no cacheadas se encolan y
     * se devuelve la última medida conocida (o 0) SIN bloquear; `drainMeasureBatch` resuelve el
     * lote en main con un solo latch. Fin de la cadena de latches por hoja. Solo el hilo JS escribe
     * `pendingMeasures`; el flag lo fija el bridge nativo entre pasadas de layout.
     */
    @Volatile private var deferring = false
    private class MeasureReq(
            val id: Int,
            val w: Float,
            val wMode: Int,
            val h: Float,
            val hMode: Int
    )
    private val pendingMeasures = ArrayList<MeasureReq>()

    @Keep
    fun setMeasureDefer(defer: Boolean) {
        deferring = defer
        if (!defer) pendingMeasures.clear()
    }

    /**
     * Mide en main todo lo encolado durante la pasada collect — UNA tarea, un latch. Devuelve los
     * ids resueltos (C++ los re-marca dirty y re-corre layout); null si el post/await falló (la
     * pasada final bloqueante los resuelve por hoja).
     */
    @Keep
    fun drainMeasureBatch(): IntArray? {
        val reqs = pendingMeasures.toList()
        pendingMeasures.clear()
        if (reqs.isEmpty()) return IntArray(0)
        // Solo medir vistas que ya existen en main: los nodos creados en el
        // batch actual todavía no aterrizaron (views[id] == null) — devolverlos
        // aquí hacía repetir 3 rondas en vacío + 1 pasada final antes del apply.
        val existing = reqs.filter { views[it.id] != null }
        if (existing.isEmpty()) return IntArray(0)
        val latch = java.util.concurrent.CountDownLatch(1)
        var posted = false
        try {
            posted =
                    mainHandler.post {
                        try {
                            for (r in existing) {
                                val v = views[r.id] ?: continue
                                doMeasure(
                                        v,
                                        r.id,
                                        measureKey(v, r.w, r.wMode, r.h, r.hMode),
                                        r.w,
                                        r.wMode,
                                        r.h,
                                        r.hMode
                                )
                            }
                        } finally {
                            latch.countDown()
                        }
                    }
        } catch (_: RuntimeException) {
            // mainHandler moribundo — la pasada bloqueante resuelve.
        }
        // El lote corre N doMeasure seguidos en main — TextView.measure
        // construye un StaticLayout por hoja y en un emulador lento (o en
        // cold start con el sistema en churn) 500 ms no dan para el lote
        // entero aunque main responda. Presupuesto acotado por tamaño.
        val budgetMs = (500L + existing.size * 40L).coerceAtMost(5000L)
        val ok = posted && latch.await(budgetMs, java.util.concurrent.TimeUnit.MILLISECONDS)
        if (!ok) {
            measureTimeouts++
            ElurMetrics.recordMeasureTimeout()
            return null
        }
        return existing.map { it.id }.toIntArray()
    }

    @Keep
    fun measureNode(id: Int, w: Float, wMode: Int, h: Float, hMode: Int): Long {
        val view = views[id]
        // La vista se crea en main durante el mismo apply que dispara el
        // layout — en pasada collect se encola para el drain (que corre tras
        // el apply) en vez de quedarse en 0 hasta el próximo relayout.
        if (view == null) {
            if (deferring && !destroyed) pendingMeasures.add(MeasureReq(id, w, wMode, h, hMode))
            return 0L
        }
        if (view === container || destroyed) return 0L
        measureCalls++
        ElurMetrics.recordMeasureCall()
        // R4.5: el set de hojas medidas se descubre aquí — solo nodos con
        // MeasureFunc (texto, input, imagen…) llegan a este callback.
        measuredIds.add(id)
        val cacheKey = measureKey(view, w, wMode, h, hMode)
        measureCache[id]?.get(cacheKey)?.let {
            ElurMetrics.recordMeasureHit()
            return it
        }
        // EditText incluido: la medida off-UI solo lee el contenido
        // actual — misma matemática que el TextView (ADR-0140 hace que
        // el line-height CSS cuadre en inputs también). Si la plataforma
        // falla (Editable raro, IME en curso) cae al path de latch.
        // CompoundButton (switch/checkbox/radio) también es TextView pero
        // su tamaño intrínseco viene del drawable, no del texto — con
        // label vacío el path off-UI devolvería 0×0 y la hoja quedaría
        // invisible. Mide por el path real (latch a main).
        if (view is TextView && view !is android.widget.CompoundButton) {
            tryMeasureTextOffUi(view, id, cacheKey, w, wMode, h, hMode)?.let {
                return it
            }
        }
        if (deferring) {
            pendingMeasures.add(MeasureReq(id, w, wMode, h, hMode))
            return lastMeasures[id] ?: 0L
        }
        if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) {
            return doMeasure(view, id, cacheKey, w, wMode, h, hMode)
        }
        val latch = java.util.concurrent.CountDownLatch(1)
        var packed = 0L
        var posted = false
        try {
            posted =
                    mainHandler.post {
                        try {
                            packed = doMeasure(view, id, cacheKey, w, wMode, h, hMode)
                        } finally {
                            latch.countDown()
                        }
                    }
        } catch (_: RuntimeException) {
            // mainHandler moribundo (destroy en curso) — cae al timeout path.
        }
        val ok = posted && latch.await(500, java.util.concurrent.TimeUnit.MILLISECONDS)
        if (!ok) {
            measureTimeouts++
            ElurMetrics.recordMeasureTimeout()
            val stale = lastMeasures[id]
            if (stale != null) {
                Log.w(
                        "ElurRenderer",
                        "measureNode timeout nodo=$id — devuelvo última medida conocida"
                )
                return stale
            }
            Log.w("ElurRenderer", "measureNode timeout nodo=$id sin medida previa — 0")
        }
        return packed
    }

    /**
     * ADR-0118: BaselineFunc de Yoga — corre en el hilo JS durante calculateLayout, sin latch.
     * TextView/Button: baseline de la primera línea vía StaticLayout off-UI (misma construcción que
     * la medida). Otras hojas: `view.baseline` si el widget ya reportó uno, y si no el borde
     * inferior (h) — el default de Yoga cuando un nodo no declara baseline.
     */
    @Keep
    fun baselineNode(id: Int, w: Float, h: Float): Float {
        if (ElurTrace.enabled) Log.i("ElurTrace", "[trace] baseline id=$id w=$w h=$h")
        val view = views[id] ?: return h
        if (view === container || destroyed) return h
        if (view is TextView && view !is EditText) {
            val layout = buildOffUiTextLayout(view, w, 1) // AT_MOST — ancho ya resuelto por Yoga
            if (layout != null && layout.lineCount > 0) {
                val out = (layout.getLineBaseline(0) + view.extendedPaddingTop).toFloat()
                if (ElurTrace.enabled) Log.i("ElurTrace", "[trace] baseline id=$id → $out")
                return out
            }
        }
        val b = runCatching { view.baseline }.getOrDefault(-1)
        return if (b > 0) b.toFloat() else h
    }

    // ── ADR-0122: delegados de layout por subárbol ─────────────────────

    /**
     * id → nombre del delegado (prop `layout`); null/ausente = flex Yoga normal. ConcurrentHashMap:
     * escrito en main (applyStyleOnView), leído en el hilo de layout JS (customCtx dentro de
     * CalculateLayout).
     */
    private val customLayoutNodes = java.util.concurrent.ConcurrentHashMap<Int, String>()

    /** id → params del delegado (prop `layoutParams`, JSON con números en unidades lógicas). */
    private val customLayoutParams = java.util.concurrent.ConcurrentHashMap<Int, JSONObject>()

    /**
     * parentId → hijos en orden de insert — el delegado los recorre en ese orden.
     * CopyOnWriteArrayList: muta en main (insert/remove/move), itera en el hilo de layout —
     * snapshot consistente sin locks.
     */
    private val childOrder =
            java.util.concurrent.ConcurrentHashMap<
                    Int, java.util.concurrent.CopyOnWriteArrayList<Int>>()

    private fun customCtx(id: Int): ElurCustomLayout.Ctx? {
        val name = customLayoutNodes[id] ?: return null
        return ElurCustomLayout.Ctx(
                id,
                name,
                customLayoutParams[id],
                childOrder[id] ?: emptyList(),
                container.context.resources.displayMetrics.density
        )
    }

    /**
     * JNI desde yogaLayoutIfDirty (hilo de layout, post-pasada): tamaño deseado de la caja en px —
     * el delegado mide a sus hijos por measureChild (CalculateLayout standalone del subárbol). Solo
     * las dims cuyo estilo es auto adoptan el resultado (ver ADR-0122).
     */
    @Suppress("unused")
    fun customMeasure(id: Int, w: Float, h: Float): Long {
        val ctx = customCtx(id) ?: return 0L
        val d = ElurCustomLayout.delegate(ctx.name) ?: return 0L
        val wh = d.measure(ctx, w, h)
        return (wh[0].toLong() shl 32) or (wh[1].toLong() and 0xffffffffL)
    }

    /**
     * JNI desde yogaLayoutIfDirty (hilo de layout, tras CalculateLayout): rects delegados en px
     * `[childId, l, t, w, h]*` relativos al nodo — emitLayout los usa en vez de los de Yoga.
     */
    @Suppress("unused")
    fun customLayout(id: Int, w: Float, h: Float): IntArray? {
        val ctx = customCtx(id) ?: return null
        val d = ElurCustomLayout.delegate(ctx.name) ?: return null
        return d.layout(ctx, w, h)
    }

    @Keep
    fun applyDisplayList(json: String) {
        Log.i("ElurRenderer", "[applyDisplayList] queued: $json")
        val postedAt = System.nanoTime()
        container.post {
            // R2.3: commit posteado antes de destroy que aterriza después
            // — la superficie ya no existe, descartar (stale commit).
            if (destroyed) {
                staleCommits++
                ElurMetrics.recordStale()
                return@post
            }
            pendingBatches.add(json to postedAt)
            scheduleFrameCallback()
        }
    }

    /**
     * Schedule a frame callback to flush pending JS ops and apply batches. Called after handler
     * invocations and after applyDisplayList.
     */
    fun scheduleFrameCallback() {
        // V13: un schedule post-destroy no registra callback — el frame
        // huérfano re-entraría a JS sobre un runtime cerrado.
        if (destroyed || frameCallbackScheduled) return
        frameCallbackScheduled = true
        Choreographer.getInstance().postFrameCallback(frameCallback)
    }

    // ADR-0134: timers del host embebido. Llamado desde el hilo JS; el
    // disparo corre en el mismo looper y re-entra por "__elur_timer".
    private val timerTokens = HashMap<Int, Any>()

    @Keep
    fun setTimer(id: Int, ms: Int) {
        val token = Any()
        synchronized(timerTokens) { timerTokens.put(id, token)?.let { JsThread.cancel(it) } }
        JsThread.postDelayed(token, ms.coerceAtLeast(0).toLong()) {
            val live =
                    synchronized(timerTokens) {
                        if (timerTokens[id] === token) {
                            timerTokens.remove(id)
                            true
                        } else false
                    }
            if (live && !destroyed) {
                bridge.callHandlerWithString("__elur_timer", id.toString())
                bridge.flushPending()
            }
        }
    }

    @Keep
    fun clearTimer(id: Int) {
        synchronized(timerTokens) { timerTokens.remove(id) }?.let { JsThread.cancel(it) }
    }

    // ADR-0132: esquema del SO para createTheme "system" — lectura
    // síncrona desde JS (ElurBridge.colorScheme). Los cambios llegan por
    // "__elur_scheme" desde MainActivity.onConfigurationChanged.
    @Keep
    fun colorScheme(): String {
        val mode =
                container.resources.configuration.uiMode and
                        android.content.res.Configuration.UI_MODE_NIGHT_MASK
        return if (mode == android.content.res.Configuration.UI_MODE_NIGHT_YES) "dark" else "light"
    }

    /**
     * Reloj determinista (docs §3.16): `-e now <ms>` fija `clock()` en JS para que web y Android
     * comparen la misma escena. ≤0 = real.
     */
    @Keep fun debugNow(): Double = ElurTrace.debugNowMs.toDouble()

    // Inspector (docs §3.16): overlay con cajas+ids en ViewOverlay.
    private var inspectDrawable: InspectDrawable? = null

    /**
     * `-e inspect true` (dev): dibuja los rects de cada vista con su id del Display List sobre el
     * container — el mismo overlay que web pinta con `?__inspect=1`.
     */
    override fun setInspectEnabled(on: Boolean) {
        if (on && inspectDrawable == null) {
            val d = InspectDrawable()
            d.setBounds(0, 0, container.width, container.height)
            container.overlay.add(d)
            inspectDrawable = d
            container.postOnAnimation(inspectTick)
        } else if (!on) {
            inspectDrawable?.let { container.overlay.remove(it) }
            inspectDrawable = null
        }
    }

    private val inspectTick =
            object : Runnable {
                override fun run() {
                    val d = inspectDrawable ?: return
                    d.setBounds(0, 0, container.width, container.height)
                    d.invalidateSelf()
                    container.postOnAnimation(this)
                }
            }

    private inner class InspectDrawable : android.graphics.drawable.Drawable() {
        private val stroke =
                android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                    color = 0x99FF40A0.toInt()
                    style = android.graphics.Paint.Style.STROKE
                    strokeWidth = 2f
                }
        private val text =
                android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                    color = 0xFF7EF0D4.toInt()
                    textSize = 22f
                    typeface = android.graphics.Typeface.MONOSPACE
                }
        private val labelBg = android.graphics.Paint().apply { color = 0xE614141E.toInt() }

        override fun draw(canvas: android.graphics.Canvas) {
            val rootLoc = IntArray(2)
            container.getLocationOnScreen(rootLoc)
            val tmp = IntArray(2)
            for ((id, v) in views.entries.sortedBy { it.key }) {
                if (v.visibility != View.VISIBLE || !v.isAttachedToWindow) continue
                v.getLocationOnScreen(tmp)
                val l = (tmp[0] - rootLoc[0]).toFloat()
                val t = (tmp[1] - rootLoc[1]).toFloat()
                canvas.drawRect(l, t, l + v.width, t + v.height, stroke)
                val label = "$id"
                val tw = text.measureText(label) + 8
                canvas.drawRect(l, t - 26, l + tw, t, labelBg)
                canvas.drawText(label, l + 4, t - 5, text)
            }
        }

        override fun setAlpha(alpha: Int) {}

        override fun setColorFilter(cf: android.graphics.ColorFilter?) {}

        override fun getOpacity(): Int = android.graphics.PixelFormat.TRANSLUCENT
    }

    // ADR-0133: `href` externo (http:, mailto:, tel:…) → app del sistema.
    @Keep
    fun openUrl(url: String) {
        container.post {
            try {
                container.context.startActivity(
                        android.content.Intent(
                                        android.content.Intent.ACTION_VIEW,
                                        android.net.Uri.parse(url)
                                )
                                .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                )
            } catch (e: Exception) {
                Log.w("ElurRenderer", "[openUrl] sin app para $url", e)
            }
        }
    }

    // ADR-0025: worklet frame source. ElurBridge.requestFrame() pide UN
    // vsync; el callback re-entra a JS con "__elur_frame" (el runner hace
    // tick y re-pide si quedan animaciones) y flushea las ops resultantes
    // en el mismo frame.
    private var workletFrameRequested = false

    @Keep
    fun requestFrame() {
        // ADR-0026: llamado desde el hilo JS. El flag y el Choreographer
        // viven en main — posteamos el registro; el tick vuelve a JS via
        // callHandler/flushPending (posteados por el bridge).
        container.post {
            // V13: post-destroy no registra frame ni re-entra a JS.
            if (destroyed || workletFrameRequested) return@post
            workletFrameRequested = true
            Choreographer.getInstance().postFrameCallback {
                workletFrameRequested = false
                try {
                    bridge.callHandler("__elur_frame")
                    bridge.flushPending()
                } catch (e: Exception) {
                    Log.e("ElurRenderer", "[requestFrame] tick error", e)
                }
            }
        }
    }

    // Swipe-back interactivo (ADR-0013): ElurShellView detecta el
    // edge-drag y conduce los translationX directo a las Views — sin
    // round-trip JS por move. JS solo monta el preview (popPreview) al
    // iniciar y resuelve commit/cancel tras el settle. Los ids no se
    // usan: prev = penúltimo hijo del container (popPreview la inserta
    // bajo la top), top = último.
    private var swipeTop: View? = null
    private var swipePrev: View? = null
    private var swiping = false

    override fun onSwipeBegin() {
        if (swiping) return
        swiping = true
        swipePrev = null
        swipeTop =
                if (container.childCount > 0) container.getChildAt(container.childCount - 1)
                else null
        bridge.callHandler("__elur_swipe_begin")
        // ADR-0026: callHandler/flushPending postean al hilo JS — el
        // insert-child de popPreview() aterriza asíncrono via op posteada
        // a main. captureSwipePrev lazy en el primer move cubre el hueco
        // (a dx≈0 la previa aún no debe verse).
        try {
            bridge.flushPending()
        } catch (e: Exception) {}
        drainPendingBatches()
        captureSwipePrev()
    }

    override fun onSwipeMove(dx: Float) {
        if (!swiping) return
        captureSwipePrev()
        val w = container.width.toFloat().coerceAtLeast(1f)
        val d = dx.coerceIn(0f, w)
        swipeTop?.translationX = d
        swipePrev?.translationX = -0.3f * w * (1f - d / w)
    }

    /** ¿Hay un gesto de back reversible en vuelo? (OnBackAnimationCallback). */
    override fun swipeActive(): Boolean = swiping

    override fun onSwipeEnd(dx: Float, velocityX: Float, cancelled: Boolean) {
        if (!swiping) return
        // U21: el back predictivo del sistema puede commitear sin un
        // solo progress event (fling instantáneo) — el insert-child del
        // preview es async y captureSwipePrev aún no corrió; capturar
        // antes de decidir evita tragar el back.
        captureSwipePrev()
        swiping = false
        val top = swipeTop
        val prev = swipePrev
        swipeTop = null
        swipePrev = null
        if (top == null) return
        val w = container.width.toFloat().coerceAtLeast(1f)
        val d = dx.coerceIn(0f, w)
        // Mismos umbrales que el recognizer web: ≥33% del ancho o flick
        // ≥0.3px/ms (=300px/s). Sin preview (stack=1) nunca hay commit.
        val commit = !cancelled && prev != null && (d / w >= 0.33f || velocityX >= 300f)
        val interp = android.view.animation.DecelerateInterpolator()
        if (commit) {
            top.animate().translationX(w).setDuration(180).setInterpolator(interp).start()
            prev!!.animate()
                    .translationX(0f)
                    .setDuration(180)
                    .setInterpolator(interp)
                    .withEndAction {
                        // Las pantallas ya están colocadas → back sin
                        // transición; el top muere via ops (no se resetea
                        // su transform — quedaría visible un frame).
                        bridge.callHandler("__elur_swipe_commit")
                        try {
                            bridge.flushPending()
                        } catch (e: Exception) {}
                        drainPendingBatches()
                        // back() es async — canPop puede vetar. El check
                        // va posteado: en el path JSON las ops se aplican
                        // via container.post y deben aterrizar antes.
                        container.post {
                            if (top.parent === container) {
                                // Veto: revertir el gesto — top vuelve,
                                // previa sale; JS limpia el estado via
                                // cancelPopPreview (back resolvió false).
                                top.animate()
                                        .translationX(0f)
                                        .setDuration(160)
                                        .setInterpolator(interp)
                                        .start()
                                prev.animate()
                                        .translationX(-0.3f * w)
                                        .setDuration(160)
                                        .setInterpolator(interp)
                                        .withEndAction { prev.translationX = 0f }
                                        .start()
                            }
                        }
                    }
                    .start()
        } else {
            val endAction = Runnable {
                bridge.callHandler("__elur_swipe_cancel")
                try {
                    bridge.flushPending()
                } catch (e: Exception) {}
                drainPendingBatches()
                // La previa ya salió del container via ops; reset seguro
                // (invisible bajo la top, que volvió a 0).
                prev?.translationX = 0f
            }
            if (prev != null) {
                top.animate().translationX(0f).setDuration(180).setInterpolator(interp).start()
                prev.animate()
                        .translationX(-0.3f * w)
                        .setDuration(180)
                        .setInterpolator(interp)
                        .withEndAction(endAction)
                        .start()
            } else {
                // Sin preview montado (stack=1): top vuelve; el cancel en
                // JS es no-op pero mantiene el handshake simétrico.
                top.animate()
                        .translationX(0f)
                        .setDuration(180)
                        .setInterpolator(interp)
                        .withEndAction(endAction)
                        .start()
            }
        }
    }

    private fun captureSwipePrev() {
        if (swipePrev != null || swipeTop == null || container.childCount < 2) return
        val candidate = container.getChildAt(container.childCount - 2)
        if (candidate !== swipeTop) swipePrev = candidate
    }

    fun benchmarkScrollTo(offsetPx: Int) {
        views.values
                .filterIsInstance<android.widget.ScrollView>()
                .firstOrNull()
                ?.scrollTo(0, offsetPx)
    }

    fun getViewCount(): Int = views.size

    // ADR-0112: conteo real del árbol Yoga — el registro es g_nodes en
    // elurYoga.cpp (JsThread). La lectura se postea generation-guarded
    // y aterriza por callback; `yogaCountSampler` dispara una muestra
    // por reporte cadenciado (ElurMetrics).
    override fun installYogaCountSampler() {
        ElurMetrics.yogaCountSampler = {
            bridge.yogaNodeCount { n -> ElurMetrics.yogaNodeCount = n }
        }
        ElurMetrics.jsHeapSampler = { bridge.jsHeapBytes { n -> ElurMetrics.jsHeapBytes = n } }
    }

    // ADR-0026: el callback C++ corre en el hilo JS — las ops aplican
    // Views en main. El post mantiene orden FIFO entre frames.
    @Keep
    fun applyDisplayListBinary(data: ByteArray) {
        val postedAt = System.nanoTime()
        container.post {
            if (destroyed) {
                staleCommits++
                ElurMetrics.recordStale()
                return@post
            }
            applyBinaryNow(data, postedAt)
        }
    }

    private fun applyBinaryNow(data: ByteArray, postedAt: Long) {
        val t0 = System.nanoTime()
        val queueWaitMs = (t0 - postedAt) / 1_000_000.0
        // R3.8/U15: DlDecoder consume el frame ENTERO antes de tocar
        // una view — magic/abi/longitudes/opcode/JSON malformado/consumo
        // no exacto fallan sin apply parcial.
        val decoded = DlDecoder.decode(data)
        val frame = decoded.frame
        val opCount = decoded.ops.size

        if (isStaleLayoutResponse(frame, lastAppliedLayoutSeq)) {
            staleCommits++
            ElurMetrics.recordStale()
            return
        }
        if (frame < 0 && frame > -HOST_LAYOUT_SEQ_BASE) {
            lastAppliedLayoutSeq = -frame
        }

        // Hojas cuyo contenido cambió este batch — se re-miden post-apply:
        // el layout del batch las midió vacías (el texto aterriza aquí, en
        // main, después de que C++ calculó). Sin el aviso quedan con h≈0.
        val dirtyLeaves = HashSet<Int>()

        // androidx.tracing (ADR-0114): sección Perfetto por batch —
        // "Elur.applyBinary" aparece en un systrace del host con el
        // tiempo de decode+apply por frame.
        Trace.beginSection("Elur.applyBinary")
        for (op in decoded.ops) {
            when (op) {
                is WireOp.CreateNode -> createNode(op.id, op.type)
                is WireOp.UpdateText -> {
                    updateText(op.id, op.value)
                    dirtyLeaves.add(op.id)
                }
                is WireOp.UpdateStyle -> {
                    updateStyle(op.id, op.style)
                    // R4.5: tipografía invalida la medida de la hoja —
                    // fontSize vía update-style quedaba con geometría
                    // obsoleta (solo update-text/props re-medían).
                    if (op.style.keys.any { TEXT_MEASURE_KEYS.contains(it) }) {
                        dirtyLeaves.add(absorbedByButton[op.id] ?: op.id)
                    }
                }
                is WireOp.UpdateProps -> {
                    updateProps(op.id, jsonToMap(op.props))
                    dirtyLeaves.add(op.id)
                }
                is WireOp.UpdateSemantics -> {
                    // ADR-0108: a11y por op dedicada — misma
                    // materialización que antes por update-props.
                    applySemantics(op.id, op.semantics)
                }
                is WireOp.InsertChild -> insertChild(op.parentId, op.childId, op.index)
                is WireOp.RemoveChild -> removeChild(op.parentId, op.childId)
                is WireOp.MoveChild -> moveChild(op.parentId, op.childId, op.index)
                is WireOp.DeleteNode -> deleteNode(op.id)
                is WireOp.AttachEvent ->
                        attachEvent(op.id, op.event, op.handler, op.continuous, op.payload)
                // R2.2: detach desconecta el listener — un skip dejaba el
                // handler emitiendo tras el detach.
                is WireOp.DetachEvent -> detachEvent(op.id, op.event)
                is WireOp.CreatePlatformView ->
                        createPlatformView(op.id, op.module, op.view, op.props)
                is WireOp.UpdatePlatformViewProps -> updateProps(op.id, jsonToMap(op.props))
                is WireOp.SetPlatformViewVisible ->
                        views[op.id]?.visibility = if (op.visible) View.VISIBLE else View.GONE
                // El stack físico ya se aplicó via remove/insert-child
                // en este mismo frame → animar la top revelada (push/pop);
                // replace no anima (ADR-0013).
                is WireOp.NavPush -> {
                    applyNavState(op.shellId, op.depth, op.stack)
                    applyWireTransition("nav-push", op.transition, op.transitionJson)
                }
                is WireOp.NavPop -> {
                    applyNavState(op.shellId, op.depth, op.stack)
                    applyWireTransition("nav-pop", op.transition, op.transitionJson)
                }
                is WireOp.NavReplace -> {
                    applyNavState(op.shellId, op.depth, op.stack)
                    applyWireTransition("nav-replace", op.transition, op.transitionJson)
                }
                is WireOp.Layout -> applyLayout(op.id, op.x, op.y, op.w, op.h)
                is WireOp.SetListTemplate -> setListTemplate(op.id, op.template, op.rowHeight)
                is WireOp.SetListItems -> setListItems(op.id, op.items)
                is WireOp.ListSplice -> listSplice(op.id, op.index, op.removeCount, op.items)
                is WireOp.ListUpdate -> listUpdate(op.id, op.key, op.fields, op.removed)
                is WireOp.ListMove -> listMove(op.id, op.from, op.to)
                is WireOp.ResetNode -> resetNode(op.id)
            }
        }
        Trace.endSection()

        val t1 = System.nanoTime()
        val totalMs = (t1 - t0) / 1_000_000.0
        if (!benchmarkMode) {
            Log.i(
                    "ElurRenderer",
                    "[binary-perf] frame=$frame ops=$opCount total=${String.format("%.2f", totalMs)}ms"
            )
        }
        // Hop commit→apply de la traza DoD (ElurTrace): qué ops trajo el
        // commit que siguió al evento — cierra la cadena tap→handler→commit.
        if (ElurTrace.enabled) {
            Log.i(
                    "ElurTrace",
                    "[trace] commit→apply frame=$frame ops=${decoded.ops.joinToString(",") { it.javaClass.simpleName }}"
            )
        }

        // detachedScreen = "detachado en ESTE batch" — una op nav-* lo
        // consume dentro del mismo paso; un remove-child sin nav-* (swipe
        // commit/cancel) no debe filtrar la view a la próxima navegación.
        detachedScreen = null
        sweepPendingExitDetach()

        // R4.7: rects degenerados aplicados en este frame entran a
        // pendingZero; los ya pendientes se re-verifican por los bounds
        // reales de la vista (un resp pudo perderse sin volver a emitir
        // el id). La re-medida va en el mismo request que dirtyLeaves.
        for (op in decoded.ops) {
            val l = op as? WireOp.Layout ?: continue
            if (l.w > 0 && l.h > 0) {
                pendingZero.remove(l.id)
                continue
            }
            val v = views[l.id]
            // display:none da rect 0 legítimo — no es una medida perdida.
            // CompoundButton/SeekBar tienen tamaño intrínseco sin texto
            // (el thumb del switch, la barra del slider); sin ellos en
            // la lista un control medido a 0 antes de existir su View
            // jamás se re-mide.
            val hasIntrinsic = when {
                v is android.widget.CompoundButton ||
                    v is android.widget.SeekBar ||
                    v is android.widget.ProgressBar ||
                    v is ElurEditText -> true
                v is TextView -> v.text.isNotEmpty()
                else -> false
            }
            if (hasIntrinsic && v?.visibility == View.VISIBLE) {
                pendingZero.putIfAbsent(l.id, 0)
            }
        }
        if (pendingZero.isNotEmpty()) {
            val it = pendingZero.entries.iterator()
            while (it.hasNext()) {
                val e = it.next()
                val v = views[e.key]
                if (v == null || (v.width > 0 && v.height > 0)) {
                    it.remove()
                    continue
                }
                if (e.value < 8) {
                    e.setValue(e.value + 1)
                    dirtyLeaves.add(e.key)
                    Log.w("ElurRenderer", "hoja ${e.key} en rect 0 — re-medida ${e.value}/8")
                }
            }
        }

        if (dirtyLeaves.isNotEmpty()) {
            ElurMetrics.recordRemeasure(dirtyLeaves.size)
            requestRemeasure(dirtyLeaves.toIntArray())
        } else if (!firstApplySeen && views.isNotEmpty() && pendingZero.isEmpty()) {
            firstApplySeen = true
            onFirstApply?.invoke()
        }
        ElurMetrics.recordCommit(
                frame.toLong(),
                opCount,
                data.size,
                totalMs,
                queueWaitMs,
                dirtyLeaves.size
        )

        // Paridad geométrica (docs §3.16, D5): con la traza activa se
        // vuelca el rect de cada vista tras el próximo layout — el
        // runner los compara con getBoundingClientRect de la web por
        // data-elur-id. Post-layout: las ops de este frame aún no se
        // han medido — el dump espera al siguiente pase de layout.
        if (ElurTrace.enabled) {
            container.post { dumpLayoutRects() }
        }

        ackCommit(frame)
    }

    /**
     * Volcado de rects por `ElurTrace`: `[rect] id=N p=P l,t,w,h` en unidades lógicas, con l/t
     * relativos a la vista del padre elur-id más cercano (un drift acumulado del ancestro —
     * métricas de fuente, barra de estado — no contamina al hijo); P=-1 → relativo al container
     * raíz. Cerradas por `[rect] end`. Solo corre con `-e trace true`.
     */
    private fun dumpLayoutRects() {
        val density = container.resources.displayMetrics.density
        val rootLoc = IntArray(2)
        container.getLocationOnScreen(rootLoc)
        val tmp = IntArray(2)
        val parTmp = IntArray(2)
        val byView = HashMap<View, Int>(views.size * 2)
        for ((id, v) in views) byView[v] = id
        Log.i("ElurTrace", "[rect] begin")
        for ((id, v) in views.entries.sortedBy { it.key }) {
            if (v.visibility != View.VISIBLE || !v.isAttachedToWindow) continue
            // Padre elur más cercano por la cadena de Views — hay
            // contenedores sintéticos sin id entre medias.
            var parId = -1
            var par: View? = v.parent as? View
            while (par != null && par !== container) {
                val pid = byView[par]
                if (pid != null) {
                    parId = pid
                    break
                }
                par = par.parent as? View
            }
            if (par != null) par.getLocationOnScreen(parTmp)
            else {
                parTmp[0] = rootLoc[0]
                parTmp[1] = rootLoc[1]
            }
            v.getLocationOnScreen(tmp)
            val l = (tmp[0] - parTmp[0]) / density
            val t = (tmp[1] - parTmp[1]) / density
            val w = v.width / density
            val h = v.height / density
            Log.i(
                    "ElurTrace",
                    "[rect] id=$id p=$parId " +
                            "${"%.1f".format(l)},${"%.1f".format(t)}," +
                            "${"%.1f".format(w)},${"%.1f".format(h)}"
            )
            // Aviso strict (docs §3.16): scroll-view cuyo contenido no
            // supera su alto — casi siempre un hijo con alto fijo donde
            // debía medirse por contenido (o al revés). Una vez por id.
            if (v is android.widget.ScrollView && ElurTrace.scrollWarned.add(id)) {
                val content = v.getChildAt(0)?.height ?: 0
                if (content > 0 && content <= v.height) {
                    Log.w(
                            "ElurRenderer",
                            "[strict] scroll-view id=$id: contenido " +
                                    "${content}px ≤ viewport ${v.height}px — nada que desplazar"
                    )
                }
            }
        }
        Log.i("ElurTrace", "[rect] end")
    }

    private fun applyOps(ops: org.json.JSONArray) {

        if (!firstApplySeen && ops.length() > 0) {
            firstApplySeen = true
            onFirstApply?.invoke()
        }
        val dirtyLeaves = HashSet<Int>()
        Trace.beginSection("Elur.applyOps")
        for (i in 0 until ops.length()) {
            val op = ops.getJSONObject(i)
            when (op.getString("op")) {
                "create-node" -> createNode(op.getInt("id"), op.getString("type"))
                "update-text" -> {
                    val id = op.getInt("id")
                    updateText(id, op.getString("value"))
                    dirtyLeaves.add(id)
                }
                "update-props" -> {
                    val id = op.getInt("id")
                    val propsObj = op.getJSONObject("changedProps")
                    val propsMap = mutableMapOf<String, Any>()
                    val keys = propsObj.keys()
                    while (keys.hasNext()) {
                        val key = keys.next()
                        propsMap[key] = propsObj.get(key)
                    }
                    updateProps(id, propsMap)
                    dirtyLeaves.add(id)
                }
                "update-style" -> {
                    val styleObj = op.getJSONObject("style")
                    val styleMap = mutableMapOf<String, Any>()
                    var affectsMeasure = false
                    val keys = styleObj.keys()
                    while (keys.hasNext()) {
                        val key = keys.next()
                        styleMap[key] = styleObj.get(key)
                        if (!affectsMeasure && TEXT_MEASURE_KEYS.contains(key)) {
                            affectsMeasure = true
                        }
                    }
                    updateStyle(op.getInt("id"), styleMap)
                    if (affectsMeasure) dirtyLeaves.add(op.getInt("id"))
                }
                "insert-child" -> {
                    insertChild(op.getInt("parentId"), op.getInt("childId"), op.getInt("index"))
                }
                "attach-event" ->
                        attachEvent(
                                op.getInt("id"),
                                op.getString("event"),
                                op.getString("handler"),
                                op.optString("class") == "continuous",
                                op.optString("payload").takeIf { it.isNotEmpty() }
                        )
                "delete-node" -> {
                    deleteNode(op.getInt("id"))
                }
                "remove-child" -> {
                    removeChild(op.getInt("parentId"), op.getInt("childId"))
                }
                "move-child" -> {
                    moveChild(op.getInt("parentId"), op.getInt("childId"), op.getInt("index"))
                }
                "detach-event" -> detachEvent(op.getInt("id"), op.getString("event"))
                "reset-node" -> resetNode(op.getInt("id"))
                "create-platform-view" -> {
                    createPlatformView(
                            op.getInt("id"),
                            op.getString("module"),
                            op.getString("view"),
                            op.optJSONObject("props")
                    )
                }
                "update-platform-view-props" -> {
                    val propsObj = op.getJSONObject("changedProps")
                    val propsMap = mutableMapOf<String, Any>()
                    val keys = propsObj.keys()
                    while (keys.hasNext()) {
                        val key = keys.next()
                        propsMap[key] = propsObj.get(key)
                    }
                    updateProps(op.getInt("id"), propsMap)
                }
                "set-platform-view-visible" -> {
                    val v = views[op.getInt("id")]
                    v?.visibility = if (op.getBoolean("visible")) View.VISIBLE else View.GONE
                }
                "nav-push", "nav-pop", "nav-replace" -> {
                    val shellId = op.optString("shellId", "main")
                    // ADR-0032: depth/stack autoritativos; el fallback por
                    // deltas cubre emisores JSON v2 (debug lane sin versión).
                    val depth = op.optInt("depth", -1)
                    if (depth >= 0) {
                        shellDepth[shellId] = depth
                        val arr = op.optJSONArray("stack")
                        if (arr != null) {
                            val ids = ArrayList<String>(arr.length())
                            for (i in 0 until arr.length()) ids.add(arr.optString(i))
                            shellStacks[shellId] = ids
                        }
                        onNavDepthChanged?.invoke(shellDepth.values.maxOrNull() ?: 0)
                    } else if (op.getString("op") != "nav-replace" ||
                                    (shellDepth[shellId] ?: 0) == 0
                    ) {
                        shellDepth[shellId] =
                                ((shellDepth[shellId]
                                                ?: 0) +
                                                if (op.getString("op") == "nav-pop") -1 else 1)
                                        .coerceAtLeast(1)
                        onNavDepthChanged?.invoke(shellDepth.values.maxOrNull() ?: 0)
                    }
                    val navTr = op.optJSONObject("transition")
                    val navKind = navTr?.optString("kind") ?: "system"
                    if (navKind == "custom" && navTr?.optJSONObject("def") != null) {
                        // ADR-0165: descriptor declarativo adjunto por el
                        // screen-host (solo flush JSON — el binario cae a
                        // system hasta el bump de DL_ABI).
                        applyDefNavTransition(op.getString("op"), navTr!!)
                    } else if (navKind != "none" && op.getString("op") != "nav-replace") {
                        // ADR-0013: el stack físico ya se aplicó en este batch;
                        // animar la top revelada salvo transition kind=none.
                        applyNavTransition(op.getString("op") == "nav-push")
                    }
                }
            }
        }
        Trace.endSection()

        // El path JSON es debug: el layout lo emite el árbol Yoga C++
        // solo en el camino binario (flushOps). Los layouts llegan como
        // ops 17 en el frame binario.
        if (ElurTrace.enabled) {
            val names = ArrayList<String>(ops.length())
            for (i in 0 until ops.length()) names.add(ops.getJSONObject(i).getString("op"))
            Log.i("ElurTrace", "[trace] commit→apply(json) ops=${names.joinToString(",")}")
        }

        // detachedScreen = "detachado en ESTE batch" — igual que en el
        // path binario: un remove-child sin nav-* (swipe commit/cancel)
        // no debe filtrar la view a la próxima navegación.
        detachedScreen = null
        sweepPendingExitDetach()

        if (dirtyLeaves.isNotEmpty()) {
            ElurMetrics.recordRemeasure(dirtyLeaves.size)
            requestRemeasure(dirtyLeaves.toIntArray())
        } else if (!firstApplySeen && views.isNotEmpty() && pendingZero.isEmpty()) {
            firstApplySeen = true
            onFirstApply?.invoke()
        }
    }

    /**
     * Overlay de transición en curso — se barre si su endAction nunca corre (animación cancelada
     * por un nav posterior o un layout).
     */
    private var transitionOverlay: View? = null

    /**
     * Transición de navegación (ADR-0013): fade-through secuencial de Material — la saliente funde
     * hacia fuera primero y la entrante aparece después, de modo que nunca hay dos pantallas
     * semitransparentes mezcladas a la vez (el blend de un crossfade se leía como "una pantalla
     * encima de la otra" y un slide a media posición parecía un modal). En pop la entrante ya está
     * completa debajo y la saliente funde+drift hacia fuera encima — un reveal nunca muestra dos
     * pantallas porque la inferior está entera y estática. La saliente ya está detached cuando la
     * op llega.
     */
    private fun applyNavTransition(isPush: Boolean) {
        val top =
                if (container.childCount > 0) container.getChildAt(container.childCount - 1)
                else null
        top ?: return
        val w =
                if (container.width > 0) container.width.toFloat()
                else container.resources.displayMetrics.widthPixels.toFloat()
        val interp = android.view.animation.DecelerateInterpolator()

        // Overlay stale de una transición anterior — barrer antes de
        // montar la nueva (un endAction perdido no debe dejarlo fijo).
        transitionOverlay?.let {
            container.removeView(it)
            it.translationX = 0f
            it.alpha = 1f
        }
        transitionOverlay = null

        val outgoing = detachedScreen
        detachedScreen = null

        if (outgoing == null || outgoing === top || outgoing.parent != null) {
            // Sin saliente disponible: fundido simple de la entrante.
            top.alpha = 0f
            top.animate().alpha(1f).setDuration(160).setInterpolator(interp).start()
            return
        }

        outgoing.translationX = 0f
        outgoing.alpha = 1f
        container.addView(outgoing)
        transitionOverlay = outgoing
        val removeOutgoing = {
            if (outgoing.parent === container) container.removeView(outgoing)
            outgoing.translationX = 0f
            outgoing.alpha = 1f
            if (transitionOverlay === outgoing) transitionOverlay = null
        }

        if (isPush) {
            // Saliente encima funde hacia fuera (110ms); entrante aparece a partir
            // de ~80ms (130ms). El punto medio casi coincide con la retirada de la
            // saliente, así que el frame intermedio es fondo sólido + entrante
            // emergiendo — sin blend de dos pantallas.
            top.alpha = 0f
            outgoing.animate()
                    .alpha(0f)
                    .setDuration(110)
                    .setInterpolator(interp)
                    .withEndAction { removeOutgoing() }
                    .start()
            top.animate()
                    .alpha(1f)
                    .setStartDelay(80)
                    .setDuration(130)
                    .setInterpolator(interp)
                    .start()
            container.postDelayed({ removeOutgoing() }, 500)
        } else {
            // Reveal: la entrante completa queda debajo; la saliente funde hacia
            // fuera encima con un leve drift a la derecha para direccionalidad.
            outgoing.animate()
                    .alpha(0f)
                    .translationX(0.08f * w)
                    .setDuration(170)
                    .setInterpolator(interp)
                    .withEndAction { removeOutgoing() }
                    .start()
            // Fallback: un endAction perdido no debe dejar el overlay fijo.
            container.postDelayed({ removeOutgoing() }, 500)
        }
    }

    /**
     * Easing name → interpolador (ADR-0175): cada nombre resuelve a la cubic-bezier exacta de CSS
     * Easing L1 vía PathInterpolator — la misma tabla que `src/animations/easing.ts` y `animEase`
     * del host Linux. `spring` es la curva Elur ADR-0165 (y puede salir de [0,1] → overshoot real,
     * no aproximación por OvershootInterpolator).
     */
    private fun navInterpolator(easing: String?): android.animation.TimeInterpolator =
            when (easing) {
                null, "ease-out" -> android.view.animation.PathInterpolator(0f, 0f, .58f, 1f)
                "linear" -> android.view.animation.LinearInterpolator()
                "ease" -> android.view.animation.PathInterpolator(.25f, .1f, .25f, 1f)
                "ease-in" -> android.view.animation.PathInterpolator(.42f, 0f, 1f, 1f)
                "ease-in-out" -> android.view.animation.PathInterpolator(.42f, 0f, .58f, 1f)
                "spring" -> android.view.animation.PathInterpolator(.34f, 1.56f, .64f, 1f)
                else ->
                        if (easing.startsWith("cubic-bezier(")) {
                            val n =
                                    easing.removePrefix("cubic-bezier(")
                                            .removeSuffix(")")
                                            .split(",")
                                            .mapNotNull { it.trim().toFloatOrNull() }
                            if (n.size == 4)
                                    android.view.animation.PathInterpolator(n[0], n[1], n[2], n[3])
                            else android.view.animation.PathInterpolator(0f, 0f, .58f, 1f)
                        } else android.view.animation.PathInterpolator(0f, 0f, .58f, 1f)
            }

    /**
     * Valor de prop del descriptor: num→px, "±N%"→fracción del span (x→ancho del shell, y→alto).
     * null = prop ausente (no anima).
     */
    private fun navPropVal(side: JSONObject, key: String, span: Float): Float? {
        if (!side.has(key)) return null
        return when (val v = side.opt(key)) {
            is Number -> v.toFloat()
            is String -> {
                val s = v.trim()
                if (s.endsWith("%")) s.dropLast(1).toFloatOrNull()?.times(span / 100f)
                else s.toFloatOrNull()
            }
            else -> null
        }
    }

    /**
     * Aplica un lado del descriptor (ADR-0165) sobre `v`: los valores `from` se fijan de inmediato;
     * se animan hacia `to` las props declaradas (o hacia el valor natural cuando solo `from` existe
     * — semántica de keyframes implícitos de WAAPI). Devuelve el animator ya iniciado, o null si la
     * capa no declaraba nada que animar.
     */
    private fun navAnimSide(
            v: View,
            side: JSONObject?,
            w: Float,
            h: Float,
            dur: Long,
            interp: android.animation.TimeInterpolator,
    ): android.view.ViewPropertyAnimator? {
        side ?: return null
        val from = side.optJSONObject("from")
        val to = side.optJSONObject("to")
        // naturales WAAPI: translate 0, scale/alpha 1
        var ax = 0f
        var ay = 0f
        var asc = 1f
        var aop = 1f
        val fx = from?.let { navPropVal(it, "x", w) }
        val fy = from?.let { navPropVal(it, "y", h) }
        val fsc = from?.let { navPropVal(it, "scale", 1f) }
        val fop = from?.let { navPropVal(it, "opacity", 1f) }
        val tx = to?.let { navPropVal(it, "x", w) }
        val ty = to?.let { navPropVal(it, "y", h) }
        val tsc = to?.let { navPropVal(it, "scale", 1f) }
        val top_ = to?.let { navPropVal(it, "opacity", 1f) }
        if (fx == null &&
                        fy == null &&
                        fsc == null &&
                        fop == null &&
                        tx == null &&
                        ty == null &&
                        tsc == null &&
                        top_ == null
        )
                return null
        fx?.let { v.translationX = it }
        fy?.let { v.translationY = it }
        fsc?.let {
            v.scaleX = it
            v.scaleY = it
        }
        fop?.let { v.alpha = it }
        if (tx != null) ax = tx else if (fx == null) ax = v.translationX
        if (ty != null) ay = ty else if (fy == null) ay = v.translationY
        if (tsc != null) asc = tsc else if (fsc == null) asc = v.scaleX
        if (top_ != null) aop = top_ else if (fop == null) aop = v.alpha
        return v.animate()
                .translationX(ax)
                .translationY(ay)
                .scaleX(asc)
                .scaleY(asc)
                .alpha(aop)
                .setDuration(dur)
                .setInterpolator(interp)
    }

    /**
     * Transición declarativa (ADR-0165): el def especifica capas incoming/outgoing completas — capa
     * ausente → coreografía system; prop ausente dentro de capa declarada → no anima (paridad web).
     */
    private fun applyDefNavTransition(navOp: String, tr: JSONObject) {
        val top =
                if (container.childCount > 0) container.getChildAt(container.childCount - 1)
                else null
        top ?: return
        val def = tr.optJSONObject("def") ?: return
        val w =
                if (container.width > 0) container.width.toFloat()
                else container.resources.displayMetrics.widthPixels.toFloat()
        val h =
                if (container.height > 0) container.height.toFloat()
                else container.resources.displayMetrics.heightPixels.toFloat()
        // spec.duration (hint por-navegación) gana a def.duration.
        val specDur = if (tr.has("duration")) tr.optLong("duration") else -1L
        val dur = (if (specDur > 0) specDur else def.optLong("duration", 250)).coerceAtLeast(1)
        val interp = navInterpolator(def.optString("easing", "").ifEmpty { null })

        transitionOverlay?.let {
            container.removeView(it)
            it.translationX = 0f
            it.translationY = 0f
            it.alpha = 1f
            it.scaleX = 1f
            it.scaleY = 1f
        }
        transitionOverlay = null

        val incoming = def.optJSONObject("incoming")
        val outgoingDef = def.optJSONObject("outgoing")
        var didIncoming = false
        if (incoming != null) {
            val a = navAnimSide(top, incoming, w, h, dur, interp)
            a?.start()
            didIncoming = a != null
        }
        val outgoing = detachedScreen
        detachedScreen = null
        if (outgoingDef != null && outgoing != null && outgoing !== top && outgoing.parent == null
        ) {
            container.addView(outgoing)
            transitionOverlay = outgoing
            val anim = navAnimSide(outgoing, outgoingDef, w, h, dur, interp)
            val removeOutgoing = {
                if (outgoing.parent === container) container.removeView(outgoing)
                outgoing.translationX = 0f
                outgoing.translationY = 0f
                outgoing.alpha = 1f
                outgoing.scaleX = 1f
                outgoing.scaleY = 1f
                if (transitionOverlay === outgoing) transitionOverlay = null
            }
            anim?.withEndAction { removeOutgoing() }?.start()
            if (anim == null) removeOutgoing()
            // Fallback: un endAction perdido no debe dejar el overlay fijo.
            container.postDelayed({ removeOutgoing() }, dur + 300)
        } else if (outgoing != null && outgoing === top) {
            detachedScreen = null
        }
        if (!didIncoming && navOp == "nav-replace") {
            // replace con def sin incoming: fade mínimo (paridad system).
            top.alpha = 0f
            top.animate().alpha(1f).setDuration(dur).setInterpolator(interp).start()
        }
    }

    /**
     * Despacho de transición en el carril binario (ABI v11): `code` 1=none no anima; 2=custom con
     * spec JSON → descriptor declarativo (ADR-0165); el resto cae a la coreografía system (replace
     * no anima en Material — ADR-0013).
     */
    private fun applyWireTransition(navOp: String, code: Int, specJson: String?) {
        if (code == 1) return
        if (code == 2 && specJson != null) {
            applyDefNavTransition(navOp, JSONObject(specJson))
            return
        }
        if (navOp != "nav-replace") applyNavTransition(navOp == "nav-push")
    }

    private fun createNode(id: Int, type: String) {
        if (id == 1) {
            views[id] = container
            return
        }
        val view = createViewOfType(type, id)
        views[id] = view
        // Las hojas (text, image, text-input, switch, slider) se miden
        // via measureNode() — callback JNI del árbol Yoga C++ (P1-TREE).
        // R4.7: capturar el sp efectivo al crear (px/scaledDensity) — un
        // fontScale posterior re-aplica el mismo sp (ver onConfigurationChanged).
        if (view is TextView) {
            ElurFontScale.set(
                    view,
                    view.textSize / container.resources.displayMetrics.scaledDensity
            )
        }
    }

    /**
     * Fábrica de views por tipo IR — compartida por create-node y por la inflación de filas
     * template de ElurListView (ADR-0054). En filas nativas `id` es un pseudo-id negativo: nunca
     * está en `views` (su ciclo de vida lo posee el RecyclerView) — sirve solo como clave de
     * scrollHandlers/textTransforms.
     */
    internal fun createViewOfType(type: String, id: Int): View {
        val view: View =
                when (type) {
                    "column" ->
                            object : FrameLayout(container.context) {
                                // Respect LayoutParams.height when measured with UNSPECIFIED
                                // (needed for ScrollView children to have correct scroll range)
                                override fun onMeasure(
                                        widthMeasureSpec: Int,
                                        heightMeasureSpec: Int
                                ) {
                                    if (MeasureSpec.getMode(heightMeasureSpec) ==
                                                    MeasureSpec.UNSPECIFIED
                                    ) {
                                        val lp = layoutParams
                                        val h = if (lp != null && lp.height > 0) lp.height else 0
                                        super.onMeasure(
                                                widthMeasureSpec,
                                                MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY)
                                        )
                                    } else {
                                        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
                                    }
                                }
                            }
                    "row" -> FrameLayout(container.context)
                    "text" -> TextView(container.context).apply { textSize = 24f }
                    // El tamaño lo impone Yoga (bounds absolutos): los insets
                    // de tema (minHeight ~48dp + padding) pueden exceder la
                    // altura asignada y dejar 0px al Layout de texto →
                    // el label no dibuja.
                    "button" ->
                            Button(container.context).apply {
                                minHeight = 0
                                minimumHeight = 0
                                minWidth = 0
                                minimumWidth = 0
                                includeFontPadding = false
                                setPadding(0, 0, 0, 0)
                                // ADR-0125: el button no hereda apariencia del
                                // tema — su aspecto sale entero del estilo.
                                // El drawable Material pinta una píldora con
                                // insets ópticos (~4dp) sin padding de
                                // contenido: el label desbordaba la píldora.
                                // Web declara `appearance:none;
                                // background:transparent` — mismo contrato.
                                background = null
                                // Paridad con web: el texto se pinta tal cual
                                // (mayúsculas solo vía textTransform) y sin la
                                // elevación Material, que el estilo no expresa.
                                isAllCaps = false
                                stateListAnimator = null
                            }
                    "text-input" ->
                            ElurEditText(container.context).apply {
                                textSize = 16f
                                // Guard contra loop infinito: cuando JS envía update-props(value),
                                // no queremos re-disparar onInput
                                tag = "elur-text-input"
                            }
                    "switch" -> androidx.appcompat.widget.SwitchCompat(container.context)
                    "switch:checkbox" -> android.widget.CheckBox(container.context)
                    "switch:radio" -> android.widget.RadioButton(container.context)
                    "slider" -> android.widget.SeekBar(container.context)
                    "image" -> ElurImageView(container.context)
                    "list" ->
                            FrameLayout(container.context).apply {
                                // Contenedor lógico (repeat): sus hijas pueden
                                // ser absolutas — la altura Yoga del contenedor
                                // es 0 y el clip por defecto las haría invisibles.
                                clipChildren = false
                                clipToPadding = false
                            }
                    "canvas" -> ElurCanvasView(container.context) // draw-list (ADR-0020)
                    "scroll-view" ->
                            ElurScrollView(container.context).apply {
                                isFillViewport = true
                                val density = context.resources.displayMetrics.density
                                var densityReported = false
                                var lastViewportHeight = -1
                                // ADR-0033: reporte por nodo al handler
                                // "scroll" registrado via attachEvent —
                                // unidades lógicas (px/density). `ty` es el
                                // destino exacto del fling (ElurScrollView) —
                                // la ventana virtual puede cubrir el path
                                // completo de una vez; -1/ausente = sin fling.
                                fun reportScroll() {
                                    val h = scrollHandlers[id] ?: return
                                    val c =
                                            if (contentView.childCount == 1)
                                                    contentView.getChildAt(0)
                                            else null
                                    if (c?.tag === ElurScrollView.NATIVE_LIST_CHILD) return
                                    val ty = flingTargetY
                                    val yL = (scrollY / density).toDouble()
                                    val xL = (scrollX / density).toDouble()
                                    val vhL = (height / density).toDouble()
                                    val vwL = (width / density).toDouble()
                                    val chL = (contentHeightPx() / density).toDouble()
                                    val cwL = (contentWidthPx() / density).toDouble()
                                    if (ty >= 0) {
                                        callEventHandlerSlots(
                                                h,
                                                "scroll",
                                                "user",
                                                arrayOf("y", "x", "vh", "vw", "ch", "cw", "ty"),
                                                doubleArrayOf(
                                                        yL, xL, vhL, vwL, chL, cwL,
                                                        (ty / density).toDouble(),
                                                ),
                                                "{\"node\":$id}",
                                                "scroll:$id"
                                        )
                                    } else {
                                        callEventHandlerSlots(
                                                h,
                                                "scroll",
                                                "user",
                                                arrayOf("y", "x", "vh", "vw", "ch", "cw"),
                                                doubleArrayOf(yL, xL, vhL, vwL, chL, cwL),
                                                "{\"node\":$id}",
                                                "scroll:$id"
                                        )
                                    }
                                }
                                viewTreeObserver.addOnGlobalLayoutListener {
                                    if (height > 0) {
                                        if (!densityReported) {
                                            bridge.callHandlerWithString(
                                                    "onDensity",
                                                    density.toString()
                                            )
                                            densityReported = true
                                        }
                                        if (height != lastViewportHeight) {
                                            bridge.callHandlerWithString(
                                                    "onViewportResize",
                                                    height.toString()
                                            )
                                            lastViewportHeight = height
                                            reportScroll()
                                        }
                                        scheduleFrameCallback()
                                    }
                                }
                                // Scroll propio (U08): solo el desplazamiento
                                // de ESTE scroll-view reporta — nunca el de
                                // un hijo (el listener de ViewTreeObserver
                                // disparaba por scroll ajeno y reportaba
                                // y=0 encima del feed de la lista nativa).
                                onOwnScroll = {
                                    bridge.callHandlerWithStringCoalesced(
                                            "onScroll",
                                            scrollY.toString(),
                                            "onScroll:$id"
                                    )
                                    reportScroll()
                                    scheduleFrameCallback()
                                    // Scroll-settle (ADR-0033): el reconciler
                                    // difiere re-windows durante el fling y
                                    // necesita un evento terminal (dy=0) para
                                    // aplicar la ventana final si el stream
                                    // muere de golpe a mitad del contenido.
                                    scrollSettle[id]?.let { mainHandler.removeCallbacks(it) }
                                    val settle = Runnable {
                                        scrollSettle.remove(id)
                                        reportScroll()
                                    }
                                    scrollSettle[id] = settle
                                    mainHandler.postDelayed(settle, 120)
                                }
                            }
                    else -> TextView(container.context)
                }
        return view
    }

    /**
     * Materialización del shell (§12.4): kind=tabs → BottomNavigationView nativa anclada abajo
     * (menú con ripple/estado selected de Material). Los screens siguen insertando en el container
     * (id=1); el padding bottom evita que el contenido quede bajo la barra. Tab tap →
     * bridge.callHandler("__elur_tab:<id>") → router.setTab.
     */
    /** BNV del shell tabs + ids en orden de menú (itemId == índice). */
    private var shellBnv: com.google.android.material.bottomnavigation.BottomNavigationView? = null
    private var shellTabIds: List<String> = emptyList()

    /** Sincroniza la selección del BNV con activeTab del modelo (ADR-0075). */
    private fun selectShellTab(tabId: String) {
        val i = shellTabIds.indexOf(tabId)
        val bnv = shellBnv
        if (i >= 0 && bnv != null && bnv.selectedItemId != i) {
            bnv.selectedItemId = i
        }
    }

    private fun materializeShell(value: Any) {
        val def = value as? JSONObject ?: return
        // ADR-0133: chrome "none" — la app dibuja su barra; sin BNV.
        if (def.optString("kind") != "tabs" || def.optString("chrome") == "none") return
        val tabs = def.optJSONArray("tabs") ?: return

        val bnv =
                com.google.android.material.bottomnavigation.BottomNavigationView(container.context)
        val tabIds = mutableListOf<String>()
        for (i in 0 until tabs.length()) {
            val tab = tabs.getJSONObject(i)
            val tabId = tab.getString("id")
            tabIds.add(tabId)
            val item = bnv.menu.add(android.view.Menu.NONE, i, i, tab.optString("label", tabId))
            item.icon = container.context.getDrawable(tabIcon(tab.optString("icon")))
        }
        bnv.setOnItemSelectedListener { item ->
            val tabId = tabIds.getOrNull(item.itemId)
            if (tabId != null) {
                bridge.callHandler("__elur_tab:$tabId")
                scheduleFrameCallback()
            }
            true
        }

        // Edge-to-edge: la barra vive en el content parent (fuera del
        // container de Yoga) → su fondo llega al borde real; padding
        // interno = inset del nav bar; el container recibe margin bottom
        // = altura de la barra para que los screens no queden debajo.
        val contentParent = container.parent as? android.view.ViewGroup ?: container
        val lp =
                FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.WRAP_CONTENT,
                        android.view.Gravity.BOTTOM
                )
        contentParent.addView(bnv, lp)

        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(bnv) { v, insets ->
            val sys = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.systemBars())
            v.setPadding(0, 0, 0, sys.bottom)
            v.post {
                val clp = container.layoutParams as? android.view.ViewGroup.MarginLayoutParams
                if (clp != null) {
                    clp.bottomMargin = v.height
                    container.layoutParams = clp
                }
                // U12: la barra del shell ya compensa el nav bar — el
                // listener universal de container no debe sumar sys.bottom.
                shellBottomInset = v.height
            }
            insets
        }
        // El padding top del container lo aplica el listener universal de
        // init{} (systemBars top para todos los shells, no solo tabs).
        shellBnv = bnv
        shellTabIds = tabIds
    }

    /** Nombre de icono del ShellTab → drawable builtin de Android. */
    private fun tabIcon(name: String): Int =
            when (name) {
                "inbox", "mail" -> android.R.drawable.ic_dialog_email
                "sent", "send" -> android.R.drawable.ic_menu_send
                "home" -> android.R.drawable.ic_menu_view
                "search" -> android.R.drawable.ic_menu_search
                "settings" -> android.R.drawable.ic_menu_preferences
                "person", "profile" -> android.R.drawable.ic_menu_myplaces
                else -> android.R.drawable.ic_menu_agenda
            }

    private fun createPlatformView(id: Int, module: String, view: String, props: JSONObject?) {
        // ADR-0080 §13: primero el carril contratado — la vista la declara
        // el módulo (ElurPlatformViewSource) con emisor de eventos por
        // nodo; el registry ad-hoc queda como escape hatch (web:webview).
        val emit = pvEmitter(id)
        val v =
                moduleRegistry.platformViewFactory(module, view)?.invoke(container.context, emit)
                        ?: PlatformViews.create(module, view, container.context)
        if (v == null) {
            Log.e("ElurRenderer", "platform-view no registrado: $module:$view")
            return
        }
        views[id] = v
        pvNodes.add(id)
        // Props iniciales del create (mismo dispatch que updateProps)
        if (props != null) {
            val map = mutableMapOf<String, Any>()
            val keys = props.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                map[k] = props.get(k)
            }
            updateProps(id, map)
        }
    }

    /**
     * Emisor de eventos de la platform-view `id` (ADR-0080 §13): el attach-event del nodo registró
     * handler+clase en pvHandlers; el emit enruta por él — sin attach, el evento se descarta (igual
     * que el gate de suscriptor del §11.2.4).
     */
    private fun pvEmitter(id: Int): PlatformViewEmit = { event, dataJson ->
        val h = pvHandlers["$id:$event"]
        if (h != null) {
            callEventHandler(h.first, event, "user", dataJson, h.second, null, "pv:$id")
            scheduleFrameCallback()
        }
    }

    private fun updateText(id: Int, value: String) {
        val tv = views[id] as? TextView ?: return
        textRaw[id] = value
        // ADR-0147: transform primero, spans sobre el texto RENDERIZADO.
        val base = textTransforms[id]?.let { applyTransform(value, it) } ?: value
        tv.text = applySpans(id, base)
        // Hijo absorbido por un Button: su texto vive en el label del padre
        // — reenviar cada update o el botón muestra el texto viejo.
        absorbedByButton[id]?.let { pid -> (views[pid] as? Button)?.text = tv.text }
    }

    private fun updateProps(id: Int, props: Map<String, Any>) {
        val view = views[id] ?: return
        applyPropsOnView(id, view, props)
    }

    /**
     * ADR-0108 — apply de `update-semantics`: materialización a11y por clave (src/ir/semantics.ts =
     * fuente normativa). Valores tipados: Double | String | Boolean | JSONObject.NULL (retirada).
     */
    /**
     * ADR-0117: estado a11y que solo existe en el node info (role/hint/ checkable+checked) se
     * acumula por view en [a11yMeta] — un delegate por clave se pisaría entre sí (cada
     * setAccessibilityDelegate reemplaza al anterior).
     */
    private class A11yMeta {
        var role: CharSequence? = null
        var hint: CharSequence? = null
        var checkable = false
        var checked = false
        // ADR-0152 — vocabulario v3 de formularios/rangos/acciones.
        var expanded: Boolean? = null
        var invalid = false
        var required = false
        var checkedMixed = false
        var valueMin: Float? = null
        var valueMax: Float? = null
        var valueNow: Float? = null
        var valueText: CharSequence? = null
        /** id de acción custom → (nombre declarativo, etiqueta para TalkBack). */
        val customActions = LinkedHashMap<Int, Pair<String, String>>()
        /** Handler del evento `action` (attach-event) — null si no hay. */
        var actionHandler: String? = null
        var actionNodeId = -1
    }
    private val a11yMeta = HashMap<View, A11yMeta>()

    /**
     * Descripción de estado compuesta (v3): valueText + required + tristate — un solo campo, las
     * partes en orden fijo.
     */
    private fun composeStateDescription(view: View, m: A11yMeta): CharSequence? {
        val parts = ArrayList<String>(3)
        m.valueText?.let { parts.add(it.toString()) }
        if (m.checkedMixed) parts.add(view.context.getString(R.string.elur_a11y_partial))
        if (m.required) parts.add(view.context.getString(R.string.elur_a11y_required))
        if (parts.isEmpty()) return null
        return parts.joinToString(", ")
    }

    private fun a11y(view: View): A11yMeta {
        val existing = a11yMeta[view]
        if (existing != null) return existing
        val meta = A11yMeta()
        a11yMeta[view] = meta
        androidx.core.view.ViewCompat.setAccessibilityDelegate(
                view,
                object : androidx.core.view.AccessibilityDelegateCompat() {
                    override fun onInitializeAccessibilityNodeInfo(
                            host: View,
                            info: androidx.core.view.accessibility.AccessibilityNodeInfoCompat
                    ) {
                        super.onInitializeAccessibilityNodeInfo(host, info)
                        val m = a11yMeta[host] ?: return
                        m.role?.let { info.roleDescription = it }
                        m.hint?.let { info.hintText = it }
                        if (m.checkable) {
                            info.isCheckable = true
                            info.isChecked = m.checked
                        }
                        // ADR-0152 — expanded se anuncia como acción
                        // disponible (sin flag <API36): el estado actual
                        // ofrece la acción inversa.
                        m.expanded?.let { expanded ->
                            info.addAction(
                                    if (expanded)
                                            androidx.core.view.accessibility
                                                    .AccessibilityNodeInfoCompat.ACTION_COLLAPSE
                                    else
                                            androidx.core.view.accessibility
                                                    .AccessibilityNodeInfoCompat.ACTION_EXPAND
                            )
                        }
                        if (m.invalid) info.isContentInvalid = true
                        val min = m.valueMin
                        val max = m.valueMax
                        val now = m.valueNow
                        if (min != null && max != null && now != null) {
                            info.rangeInfo =
                                    androidx.core.view.accessibility.AccessibilityNodeInfoCompat
                                            .RangeInfoCompat.obtain(
                                            androidx.core.view.accessibility
                                                    .AccessibilityNodeInfoCompat.RangeInfoCompat
                                                    .RANGE_TYPE_FLOAT,
                                            min,
                                            max,
                                            now
                                    )
                        }
                        composeStateDescription(host, m)?.let { info.stateDescription = it }
                        for ((actionId, def) in m.customActions) {
                            info.addAction(
                                    androidx.core.view.accessibility.AccessibilityNodeInfoCompat
                                            .AccessibilityActionCompat(actionId, def.second)
                            )
                        }
                    }

                    /**
                     * ADR-0152 — TalkBack invoca una acción declarada (`expanded` derive
                     * ACTION_EXPAND/COLLAPSE; customs de `actions`): despacha el evento `action` si
                     * hay handler, o `press` como activación canónica.
                     */
                    override fun performAccessibilityAction(
                            host: View,
                            action: Int,
                            args: android.os.Bundle?
                    ): Boolean {
                        val m =
                                a11yMeta[host]
                                        ?: return super.performAccessibilityAction(
                                                host,
                                                action,
                                                args
                                        )
                        val name =
                                when (action) {
                                    androidx.core.view.accessibility.AccessibilityNodeInfoCompat
                                            .ACTION_EXPAND ->
                                            if (m.expanded != null) "expand" else null
                                    androidx.core.view.accessibility.AccessibilityNodeInfoCompat
                                            .ACTION_COLLAPSE ->
                                            if (m.expanded != null) "collapse" else null
                                    else -> m.customActions[action]?.first
                                }
                        if (name != null) {
                            val h = m.actionHandler
                            if (h != null) {
                                callEventHandler(
                                        h,
                                        "action",
                                        "user",
                                        "{\"action\":${JSONObject.quote(name)}}",
                                        false,
                                        null,
                                        "node:${m.actionNodeId}"
                                )
                                scheduleFrameCallback()
                                return true
                            }
                            val press = handlers[m.actionNodeId]
                            if (press != null) {
                                callEventHandler(
                                        press,
                                        "press",
                                        "user",
                                        "{}",
                                        false,
                                        null,
                                        "node:${m.actionNodeId}"
                                )
                                scheduleFrameCallback()
                                return true
                            }
                            return false
                        }
                        return super.performAccessibilityAction(host, action, args)
                    }
                }
        )
        return meta
    }

    private fun applySemantics(id: Int, semantics: Map<String, Any>) {
        val view = views[id] ?: return
        for ((key, value) in semantics) {
            val null_ = value === JSONObject.NULL
            val on = !null_ && (value === true || value.toString() == "true")
            when (key) {
                "label" -> {
                    view.contentDescription = if (null_) null else value.toString()
                    if (ElurTrace.enabled) {
                        Log.i(
                                "ElurTrace",
                                "[trace] a11y label=${view.contentDescription} view=${view.javaClass.simpleName}"
                        )
                    }
                }
                "accessible" -> {
                    // false saca al nodo del árbol a11y; default = yes.
                    view.importantForAccessibility =
                            if (value.toString() == "false") View.IMPORTANT_FOR_ACCESSIBILITY_NO
                            else View.IMPORTANT_FOR_ACCESSIBILITY_YES
                }
                "role" -> {
                    // Rol a11y declarado (ARIA sin prefijo) →
                    // roleDescription del node info — TalkBack lo
                    // anuncia ("botón", "imagen"…).
                    a11y(view).role = if (null_) null else value.toString()
                }
                "live" -> {
                    // "polite"|"assertive" — null/otro → no-región.
                    view.accessibilityLiveRegion =
                            when (value.toString()) {
                                "assertive" -> View.ACCESSIBILITY_LIVE_REGION_ASSERTIVE
                                "polite" -> View.ACCESSIBILITY_LIVE_REGION_POLITE
                                else -> View.ACCESSIBILITY_LIVE_REGION_NONE
                            }
                }
                "checked" -> {
                    // ADR-0117: estado del widget Y del node info.
                    // "mixed" (ADR-0152): nodeInfo sin tristate →
                    // unchecked + stateDescription "partially checked".
                    val mixed = !null_ && value.toString() == "mixed"
                    (view as? android.widget.CompoundButton)?.isChecked = on && !mixed
                    val m = a11y(view)
                    m.checkable = !null_
                    m.checked = on && !mixed
                    m.checkedMixed = mixed
                }
                "selected" -> view.isSelected = on
                "disabled" -> view.isEnabled = !on
                "hint" -> a11y(view).hint = if (null_) null else value.toString()
                "focused" -> {
                    if (on) {
                        view.isFocusableInTouchMode = true
                        // ADR-0117: requestFocus sobre una view detached es
                        // no-op — post difiere hasta el attach (View.post
                        // encola pre-attach en Android moderno).
                        // ADR-0149: el foco de entrada no mueve el foco de
                        // accesibilidad — TYPE_VIEW_ACCESSIBILITY_FOCUSED
                        // pide a TalkBack anunciar la vista (a11y real tras
                        // pop-back/restore de foco programático).
                        view.post {
                            view.requestFocus()
                            view.sendAccessibilityEvent(
                                    AccessibilityEvent.TYPE_VIEW_ACCESSIBILITY_FOCUSED
                            )
                        }
                    } else if (!null_) {
                        view.clearFocus()
                    }
                }
                "focusable" -> view.isFocusable = on
                "expanded" -> a11y(view).expanded = if (null_) null else on
                "invalid" -> a11y(view).invalid = on
                "required" -> a11y(view).required = on
                "valueMin" ->
                        a11y(view).valueMin = if (null_) null else (value as? Number)?.toFloat()
                "valueMax" ->
                        a11y(view).valueMax = if (null_) null else (value as? Number)?.toFloat()
                "valueNow" ->
                        a11y(view).valueNow = if (null_) null else (value as? Number)?.toFloat()
                "valueText" -> a11y(view).valueText = if (null_) null else value.toString()
                "actions" -> {
                    // ADR-0152: CSV "id|Etiqueta" — ids internos se
                    // asignan por orden de declaración desde
                    // A11Y_ACTION_BASE. null/"" limpia el set.
                    val m = a11y(view)
                    m.customActions.clear()
                    if (!null_) {
                        var nextId = A11Y_ACTION_BASE
                        for (entry in value.toString().split(",")) {
                            val trimmed = entry.trim()
                            if (trimmed.isEmpty()) continue
                            val sep = trimmed.indexOf('|')
                            val name = if (sep >= 0) trimmed.substring(0, sep) else trimmed
                            val label = if (sep >= 0) trimmed.substring(sep + 1) else trimmed
                            m.customActions[nextId++] = Pair(name, label)
                        }
                    }
                }
            }
            if (ElurTrace.enabled &&
                            (key == "checked" ||
                                    key == "selected" ||
                                    key == "disabled" ||
                                    key == "hint" ||
                                    key == "focused" ||
                                    key == "focusable")
            ) {
                Log.i("ElurTrace", "[trace] a11y $key=${if (null_) "null" else value}")
            }
        }
    }

    /**
     * Aplicación de props sobre una view concreta — compartida por updateProps (nodos con id real)
     * y por el bind de filas nativas (ADR-0054), donde `id` es un pseudo-id negativo.
     */
    internal fun applyPropsOnView(id: Int, view: View, props: Map<String, Any>) {
        for ((key, value) in props) {
            when (key) {
                "placeholder" -> (view as? EditText)?.hint = value.toString()
                "value" -> {
                    // Guard contra loop: solo actualizar si el valor es diferente
                    val et = view as? EditText
                    if (et != null && et.text.toString() != value.toString()) {
                        // ADR-0109: con composición IME activa el setText
                        // se difiere — pisaría el tramo SPAN_COMPOSING y
                        // rompería el IME. Última escritura gana.
                        val composing =
                                android.view.inputmethod.BaseInputConnection.getComposingSpanStart(
                                        et.text
                                ) >= 0
                        if (composing) {
                            pendingProgramValues[id] = value.toString()
                        } else {
                            // V14: origen programático — el watcher de input
                            // lee el tag y reporta origin:"program" (la app
                            // puede distinguir un eco de una escritura real).
                            // Se preserva el tag previo: un restore fijo
                            // pisaría cualquier otro uso del tag.
                            val prevTag = et.tag
                            et.tag = "elur-program"
                            et.setText(value.toString())
                            et.tag = prevTag
                        }
                    }
                    // slider: value = progreso
                    (view as? android.widget.SeekBar)?.progress =
                            value.toString().toFloatOrNull()?.toInt() ?: return
                }
                "checked" ->
                        (view as? android.widget.CompoundButton)?.isChecked = value.toString() == "true"
                "min" ->
                        (view as? android.widget.SeekBar)?.min = value.toString().toIntOrNull() ?: 0
                "max" ->
                        (view as? android.widget.SeekBar)?.max =
                                value.toString().toIntOrNull() ?: 100
                "step" -> {
                    val step = value.toString().toDoubleOrNull()?.toInt()?.coerceAtLeast(1) ?: 1
                    sliderStep[id] = step
                    (view as? android.widget.SeekBar)?.keyProgressIncrement = step
                }
                "src" -> {
                    // ADR-0204: un src nuevo re-arma el fallback.
                    imageUsingFallback.remove(id)
                    loadImage(id, view as? android.widget.ImageView, value.toString())
                }
                "fallbackSrc" -> {
                    val fb =
                            if (value === org.json.JSONObject.NULL) ""
                            else value.toString()
                    if (fb.isEmpty()) imageFallback.remove(id)
                    else imageFallback[id] = fb
                    // El fallback se re-arma con cada actualización; si la
                    // imagen ya falló, el próximo src/rebind lo usa.
                    imageUsingFallback.remove(id)
                }
                "placeholderColor" -> {
                    val raw = if (value === org.json.JSONObject.NULL) "" else value.toString()
                    val col = runCatching { android.graphics.Color.parseColor(raw) }.getOrNull()
                    if (col != null) {
                        imagePlaceholder[id] = col
                        (view as? android.widget.ImageView)?.let { iv ->
                            if (iv.drawable == null) {
                                iv.setImageDrawable(android.graphics.drawable.ColorDrawable(col))
                            }
                        }
                    } else {
                        imagePlaceholder.remove(id)
                    }
                }
                "swipeActions" -> {
                    val obj = value as? org.json.JSONObject
                    fun parseSide(o: org.json.JSONObject?): ElurListView.SwipeActionSpec? {
                        if (o == null) return null
                        val aid = o.optString("id", "").ifBlank { return null }
                        val label = o.optString("label", aid)
                        val colorStr = o.optString("color", "#EF4444")
                        val col = runCatching { android.graphics.Color.parseColor(colorStr) }
                            .getOrDefault(android.graphics.Color.parseColor("#EF4444"))
                        return ElurListView.SwipeActionSpec(aid, label, col)
                    }
                    nativeLists[id]?.let { lv ->
                        lv.setSwipeActions(
                            parseSide(obj?.optJSONObject("left")),
                            parseSide(obj?.optJSONObject("right")),
                        )
                        wireSwipeActionTarget(id)
                    }
                }
                "url" -> (view as? android.webkit.WebView)?.loadUrl(value.toString())
                "draw" ->
                        (view as? ElurCanvasView)?.let {
                            // draw-list (ADR-0020): JSONArray de comandos
                            if (value is org.json.JSONArray) it.setCommands(value)
                        }
                // ADR-0123: superficie del canvas — "custom" → Skia raster
                // (cap `skia`); resto → Platform Views. El wrapper decide.
                "renderPolicy" -> (view as? ElurCanvasView)?.setRenderPolicy(value.toString())
                // ADR-0147: `spans` — rangos inline {start,end,style,href}
                // sobre el texto renderizado (nodos `text` → TextView).
                // EditText excluido: spans estáticos sobre contenido IME
                // romperían la composición (ADR-0109).
                // ADR-0148: `scrollTop` — escritura puntual de la
                // posición de scroll en unidades lógicas (restore tras
                // remount). La lista nativa resuelve posición+offset por
                // rowHeight; el ScrollView aplica post-layout (un
                // scrollTo antes de medir el contenido clampearía).
                "scrollTop" -> {
                    val yLogical =
                            (value as? Number)?.toDouble()
                                    ?: value.toString().toDoubleOrNull() ?: 0.0
                    val lv = nativeLists[id]
                    if (lv != null) {
                        lv.scrollToLogical(yLogical.toFloat())
                    } else {
                        (view as? android.widget.ScrollView)?.let { sv ->
                            val d = sv.context.resources.displayMetrics.density
                            sv.post { sv.scrollTo(sv.scrollX, (yLogical * d).toInt()) }
                        }
                    }
                }
                "scrollLeft" -> {
                    val xLogical =
                            ((value as? Number)?.toDouble()
                                    ?: value.toString().toDoubleOrNull() ?: 0.0).toFloat()
                    scrollListConfigs.getOrPut(id) { ScrollListCfg() }.scrollLeft = xLogical
                    val lv = nativeLists[id]
                    if (lv != null) {
                        lv.scrollToLogicalX(xLogical)
                    } else {
                        val d = view.context.resources.displayMetrics.density
                        when (view) {
                            is android.widget.HorizontalScrollView ->
                                    view.post { view.scrollTo((xLogical * d).toInt(), view.scrollY) }
                            is android.widget.ScrollView ->
                                    view.post { view.scrollTo((xLogical * d).toInt(), view.scrollY) }
                        }
                    }
                }
                "horizontal", "inverted", "paging", "columns", "refreshing" -> {
                    val cfg = scrollListConfigs.getOrPut(id) { ScrollListCfg() }
                    val boolVal = value == true || value.toString() == "true"
                    when (key) {
                        "horizontal" -> cfg.horizontal = boolVal
                        "inverted" -> cfg.inverted = boolVal
                        "paging" -> cfg.paging = boolVal
                        "columns" -> cfg.columns = (value.toString().toIntOrNull() ?: 1).coerceAtLeast(1)
                        "refreshing" -> cfg.refreshing = boolVal
                    }
                    if (key == "horizontal" && id > 0) {
                        swapScrollOrientationIfNeeded(id, view, cfg.horizontal)
                    }
                    val curView = if (id > 0) views[id] ?: view else view
                    when (curView) {
                        is ElurScrollView -> {
                            curView.pagingEnabled = cfg.paging
                            curView.invertedEnabled = cfg.inverted
                            curView.isRefreshing = cfg.refreshing
                            if (cfg.refreshing) curView.post { curView.ensureRefreshSpinner() }
                        }
                        is ElurHorizontalScrollView -> {
                            curView.pagingEnabled = cfg.paging
                            curView.invertedEnabled = cfg.inverted
                        }
                    }
                    nativeLists[id]?.let { lv ->
                        lv.applyListConfig(cfg.horizontal, cfg.inverted, cfg.columns, cfg.paging)
                        lv.setRefreshing(cfg.refreshing)
                    }
                }
                "endReachedThreshold" -> {
                    // Consumido por el reconciler (auto-wire sobre `scroll`).
                }
                "variant" -> {
                    if (view is android.widget.CompoundButton && id > 0) {
                        swapSwitchVariantIfNeeded(id, view, value.toString())
                    }
                }
                // ADR-0150: `sticky` — pin al borde top del scroll-view
                // ancestro (number|true = umbral lógico, true→0). El
                // wiring se resuelve aquí y en applyLayout (la prop
                // puede llegar antes de insert-child).
                "sticky" -> {
                    val thrL =
                            when (value) {
                                is Number -> value.toFloat()
                                is Boolean -> if (value) 0f else null
                                null -> null
                                else -> value.toString().toFloatOrNull()
                            }
                    if (thrL == null) {
                        stickyThresholdPx.remove(id)
                        unwireSticky(id)
                    } else {
                        val d = view.resources.displayMetrics.density
                        stickyThresholdPx[id] = thrL * d
                        wireSticky(id)
                    }
                }
                "spans" -> {
                    val tv = view as? TextView
                    if (tv != null && tv !is EditText) {
                        val specs = parseTextSpans(value as? org.json.JSONArray)
                        if (specs == null) textSpans.remove(id) else textSpans[id] = specs
                        val raw = textRaw[id] ?: tv.text?.toString() ?: ""
                        tv.text =
                                applySpans(
                                        id,
                                        textTransforms[id]?.let { applyTransform(raw, it) } ?: raw
                                )
                        // retirada: sin spans no hay enlaces que mover
                        if (specs == null) tv.movementMethod = null
                        absorbedByButton[id]?.let { pid -> (views[pid] as? Button)?.text = tv.text }
                    }
                }
                "keyboard" ->
                        (view as? EditText)?.inputType =
                                when (value.toString()) {
                                    // ADR-0021: intención → InputType flags
                                    "email" ->
                                            android.text.InputType.TYPE_CLASS_TEXT or
                                                    android.text.InputType
                                                            .TYPE_TEXT_VARIATION_EMAIL_ADDRESS
                                    "number" -> android.text.InputType.TYPE_CLASS_NUMBER
                                    "decimal" ->
                                            android.text.InputType.TYPE_CLASS_NUMBER or
                                                    android.text.InputType.TYPE_NUMBER_FLAG_DECIMAL
                                    "phone" -> android.text.InputType.TYPE_CLASS_PHONE
                                    "url" ->
                                            android.text.InputType.TYPE_CLASS_TEXT or
                                                    android.text.InputType.TYPE_TEXT_VARIATION_URI
                                    "password" ->
                                            android.text.InputType.TYPE_CLASS_TEXT or
                                                    android.text.InputType
                                                            .TYPE_TEXT_VARIATION_PASSWORD
                                    else -> android.text.InputType.TYPE_CLASS_TEXT
                                }
                "autocomplete" ->
                        (view as? EditText)?.let { et ->
                            // ADR-0021: token → autofillHints (off/none desactiva)
                            val token = value.toString()
                            if (token == "off" || token == "none") {
                                et.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
                            } else {
                                et.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_YES
                                et.setAutofillHints(
                                        when (token) {
                                            "email" -> View.AUTOFILL_HINT_EMAIL_ADDRESS
                                            "username" -> View.AUTOFILL_HINT_USERNAME
                                            "current-password", "password" ->
                                                    View.AUTOFILL_HINT_PASSWORD
                                            "tel", "phone" -> View.AUTOFILL_HINT_PHONE
                                            "name" -> View.AUTOFILL_HINT_NAME
                                            "postal-address", "postalAddress" ->
                                                    View.AUTOFILL_HINT_POSTAL_ADDRESS
                                            else -> token
                                        }
                                )
                            }
                        }
                "enterkey" ->
                        (view as? EditText)?.imeOptions =
                                when (value.toString()) {
                                    // ADR-0021: intención → IME_ACTION
                                    "go" -> android.view.inputmethod.EditorInfo.IME_ACTION_GO
                                    "next" -> android.view.inputmethod.EditorInfo.IME_ACTION_NEXT
                                    "search" ->
                                            android.view.inputmethod.EditorInfo.IME_ACTION_SEARCH
                                    "send" -> android.view.inputmethod.EditorInfo.IME_ACTION_SEND
                                    else -> android.view.inputmethod.EditorInfo.IME_ACTION_DONE
                                }
                "maxlength" ->
                        (view as? EditText)?.filters =
                                arrayOf(
                                        android.text.InputFilter.LengthFilter(
                                                value.toString().toIntOrNull() ?: Int.MAX_VALUE
                                        )
                                )
                "selection" ->
                        (view as? EditText)?.let { et ->
                            // ADR-0021 write-only: {"start":n,"end":m}
                            (value as? org.json.JSONObject)?.let { sel ->
                                et.setSelection(
                                        sel.optInt("start"),
                                        sel.optInt("end", sel.optInt("start"))
                                )
                            }
                        }
                // ADR-0201 — props de texto/input portables (fase 1).
                "maxLines" -> (view as? TextView)?.let { tv ->
                    val n = value.toString().toIntOrNull() ?: -1
                    tv.maxLines = if (n > 0) n else Int.MAX_VALUE
                }
                "textOverflow" -> (view as? TextView)?.let { tv ->
                    tv.ellipsize = when (value.toString()) {
                        "ellipsis" -> android.text.TextUtils.TruncateAt.END
                        "middle" -> android.text.TextUtils.TruncateAt.MIDDLE
                        "start" -> android.text.TextUtils.TruncateAt.START
                        else -> null   // "clip" / null
                    }
                }
                "selectable" -> (view as? TextView)?.let { tv ->
                    if (tv !is EditText) {
                        tv.setTextIsSelectable(
                                value == true || value.toString() == "true")
                    }
                }
                "multiline" -> (view as? EditText)?.let { et ->
                    val on = value == true || value.toString() == "true"
                    if (on) {
                        et.setSingleLine(false)
                        et.inputType = et.inputType or
                                android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE
                        et.gravity = android.view.Gravity.TOP or
                                android.view.Gravity.START
                        et.setHorizontallyScrolling(false)
                    } else {
                        et.setSingleLine(true)
                        et.inputType = et.inputType and
                                android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE.inv()
                    }
                }
                "rows" -> (view as? EditText)?.let { et ->
                    val n = value.toString().toIntOrNull() ?: 1
                    et.setMinLines(if (n > 0) n else 1)
                }
                "readOnly" -> (view as? EditText)?.let { et ->
                    val ro = value == true || value.toString() == "true"
                    if (ro) {
                        if (!readOnlyKeyListeners.containsKey(id)) {
                            readOnlyKeyListeners[id] = et.keyListener
                        }
                        et.keyListener = null
                        et.isCursorVisible = false
                    } else {
                        if (readOnlyKeyListeners.containsKey(id)) {
                            et.keyListener = readOnlyKeyListeners.remove(id)
                        }
                        et.isCursorVisible = true
                    }
                }
                "autoCapitalize" -> (view as? EditText)?.let { et ->
                    val clear = (android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or
                            android.text.InputType.TYPE_TEXT_FLAG_CAP_WORDS or
                            android.text.InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS).inv()
                    var t = et.inputType and clear
                    t = t or when (value.toString()) {
                        "sentences" ->
                            android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
                        "words" ->
                            android.text.InputType.TYPE_TEXT_FLAG_CAP_WORDS
                        "characters" ->
                            android.text.InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS
                        else -> 0
                    }
                    et.inputType = t
                }
                "spellcheck" -> (view as? EditText)?.let { et ->
                    val noSuggest =
                            android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                    et.inputType = if (value == false ||
                            value.toString() == "false") {
                        et.inputType or noSuggest
                    } else {
                        et.inputType and noSuggest.inv()
                    }
                }
                "label" -> {
                    // §1.4 accesibilidad → contentDescription (TalkBack)
                    view.contentDescription = value.toString()
                    if (ElurTrace.enabled) {
                        Log.i(
                                "ElurTrace",
                                "[trace] a11y label=${view.contentDescription} view=${view.javaClass.simpleName}"
                        )
                    }
                }
                "accessible" -> {
                    // §1.4: false → fuera del árbol a11y
                    view.importantForAccessibility =
                            if (value.toString() == "false") View.IMPORTANT_FOR_ACCESSIBILITY_NO
                            else View.IMPORTANT_FOR_ACCESSIBILITY_YES
                }
                "dir" -> {
                    // U17/ADR-0071: dirección de layout (web: attr dir). RTL afecta
                    // flujo flex + texto; solo valores "ltr"/"rtl" del vocabulario.
                    val rtl = value.toString() == "rtl"
                    view.layoutDirection =
                            if (rtl) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
                    (view as? android.widget.TextView)?.textDirection =
                            if (rtl) View.TEXT_DIRECTION_RTL else View.TEXT_DIRECTION_LTR
                }
                "as" -> {
                    // V14: semántica portable — web hace swap de tag real
                    // (h1→<h1>); en Android el equivalente es heading
                    // para TalkBack/lectores (API 28+, compat via
                    // ViewCompat para <28).
                    val heading = value.toString().matches(Regex("h[1-6]"))
                    androidx.core.view.ViewCompat.setAccessibilityHeading(view, heading)
                }
                "shell" -> materializeShell(value)
                "activeTab" ->
                        // La selección del BNV sigue al modelo (restore/
                        // deeplink aterrizan en tabs no-default). El
                        // setSelectedItemId dispara el listener → setTab
                        // del router — early-return por oldTab===tabId.
                        (value as? String)?.let { selectShellTab(it) }
                "animate" ->
                        // ADR-0023: animación declarativa → ViewPropertyAnimator.
                        (value as? org.json.JSONObject)?.let { playAnimation(view, it) }
                "animate-exit" ->
                        // ADR-0023: spec guardada — corre en deleteNode.
                        (value as? org.json.JSONObject)?.let { exitSpecs[id] = it }
                "stateStyle" ->
                        // ADR-0131: variantes por estado → StateListDrawable/
                        // ColorStateList/StateListAnimator — el cambio de
                        // estado no cruza el puente JS.
                        applyStateStyle(id, view, value as? org.json.JSONObject)
                // ADR-0122: params del delegado de layout (el flag
                // `layout` viaja por update-style — el árbol C++ es
                // JsThread-confined y las props aplican en main).
                "layoutParams" ->
                        if (views.containsKey(id)) {
                            if (value is org.json.JSONObject) customLayoutParams[id] = value
                            else customLayoutParams.remove(id)
                        }
            }
        }
    }

    /**
     * AnimationSpec (ADR-0023) → ViewPropertyAnimator. Se anima first→last keyframe sobre las props
     * soportadas (alpha, translationX/Y, scaleX/Y, rotation). Keyframes intermedios, iterations y
     * fill se ignoran — el spec completo WAAPI requiere worklets (Phase 1.5).
     */
    private fun playAnimation(view: View, spec: org.json.JSONObject) {
        val keyframes = spec.optJSONArray("keyframes") ?: return
        if (keyframes.length() == 0) return
        val first = keyframes.optJSONObject(0)
        val last = keyframes.optJSONObject(keyframes.length() - 1) ?: return
        val density = view.resources.displayMetrics.density

        fun px(v: Any?): Float? =
                when (v) {
                    is Number -> v.toFloat() * density
                    is String -> v.removeSuffix("px").toFloatOrNull()?.times(density)
                    else -> null
                }

        // Valores iniciales del primer keyframe
        first?.let { f ->
            px(f.opt("translationX"))?.let { view.translationX = it }
            px(f.opt("translationY"))?.let { view.translationY = it }
            f.optDouble("scaleX", Double.NaN).takeIf { !it.isNaN() }?.let {
                view.scaleX = it.toFloat()
            }
            f.optDouble("scaleY", Double.NaN).takeIf { !it.isNaN() }?.let {
                view.scaleY = it.toFloat()
            }
            f.optDouble("opacity", Double.NaN).takeIf { !it.isNaN() }?.let {
                view.alpha = it.toFloat()
            }
            f.optDouble("rotation", Double.NaN).takeIf { !it.isNaN() }?.let {
                view.rotation = it.toFloat()
            }
        }

        val anim = view.animate()
        px(last.opt("translationX"))?.let { anim.translationX(it) }
        px(last.opt("translationY"))?.let { anim.translationY(it) }
        last.optDouble("scaleX", Double.NaN).takeIf { !it.isNaN() }?.let {
            anim.scaleX(it.toFloat())
        }
        last.optDouble("scaleY", Double.NaN).takeIf { !it.isNaN() }?.let {
            anim.scaleY(it.toFloat())
        }
        last.optDouble("opacity", Double.NaN).takeIf { !it.isNaN() }?.let {
            anim.alpha(it.toFloat())
        }
        last.optDouble("rotation", Double.NaN).takeIf { !it.isNaN() }?.let {
            anim.rotation(it.toFloat())
        }
        anim.setDuration(spec.optLong("duration", 300))
                .setStartDelay(spec.optLong("delay", 0))
                .setInterpolator(
                        when (spec.optString("easing")) {
                            "linear" -> android.view.animation.LinearInterpolator()
                            "ease-in" -> android.view.animation.AccelerateInterpolator()
                            "ease-out", "ease" -> android.view.animation.DecelerateInterpolator()
                            else -> android.view.animation.DecelerateInterpolator()
                        }
                )
                .start()
    }

    // Las props geométricas (flex*, padding, margin, width…) ya no se
    // aplican aquí: las procesa el árbol Yoga en C++ observando la op
    // update-style. Este método solo aplica estilos visuales al View.

    private fun updateStyle(id: Int, style: Map<String, Any>) {
        val view = views[id]
        if (view == null) return
        applyStyleOnView(view, style, id)
        absorbedByButton[id]?.let { pid -> forwardTextStyle(pid, style) }
    }

    /**
     * El hijo `text` absorbido por un Button no se monta: su tipografía y color deben pintarse en
     * el label del Button (en web el `<span>` interior los conserva).
     */
    private fun forwardTextStyle(buttonId: Int, style: Map<String, Any>) {
        val button = views[buttonId] as? Button ?: return
        val text = style.filterKeys { it in BUTTON_TEXT_KEYS }
        if (text.isNotEmpty()) applyStyleOnView(button, text, buttonId)
    }

    /**
     * Aplicación de estilos visuales sobre una view — compartida por updateStyle (nodos con id
     * real) y por el bind de filas nativas (ADR-0054). `transformKey` clavea textTransforms: en
     * filas es un pseudo-id negativo estable por holder.
     */
    internal fun applyStyleOnView(view: View, style: Map<String, Any>, transformKey: Int) {
        val density = container.context.resources.displayMetrics.density
        // U12: estado de style por nodo — el patch se fusiona antes de
        // aplicar. Sin esto, applyBackground reconstruía el drawable solo
        // con las keys del patch y perdía borderRadius/borderColor/
        // backgroundColor previos.
        val merged = styleStates.getOrPut(transformKey) { mutableMapOf() }
        merged.putAll(style)
        for ((key, value) in style) {
            when (key) {
                // ADR-0122: `layout` nombra el delegado — el flag nativo
                // lo pone yogaSetStyle (canal JS); aquí solo se anota el
                // nombre para resolver el delegate en customMeasure.
                // transformKey>0 = nodo real (los pseudo-ids de fila no
                // son delegables).
                "layout" -> {
                    if (transformKey > 0) {
                        val name = value?.toString()?.takeIf { it.isNotEmpty() }
                        // Delegado desconocido = la marca nativa queda pero
                        // customCtx falla → el nodo sigue con flex normal
                        // (degradación graceful, no 0×0).
                        if (name != null && ElurCustomLayout.delegate(name) != null) {
                            customLayoutNodes[transformKey] = name
                            // El flag C++ se activa en el pase anterior a
                            // este registro (update-style se espeja nativo
                            // antes de aplicar en main) — sin re-dirty el
                            // delegado no corre hasta el próximo op.
                            requestRemeasure(intArrayOf(transformKey))
                        } else {
                            customLayoutNodes.remove(transformKey)
                        }
                    }
                }
                "backgroundColor" -> {
                    applyBackground(view, merged, transformKey)
                }
                "color" -> {
                    val color = parseElurColor(value, 0xFF000000.toInt())
                    when (view) {
                        is TextView -> view.setTextColor(color)
                        is Button -> view.setTextColor(color)
                    }
                    // Placeholder: mismo color con menos opacidad — sigue
                    // al tema como `::placeholder{color:currentColor}`.
                    if (view is EditText) {
                        view.setHintTextColor(
                                androidx.core.graphics.ColorUtils.setAlphaComponent(color, 0x99)
                        )
                    }
                }
                // ADR-0225: tinte del control interactivo — track+thumb del
                // SeekBar y casilla del CompoundButton; sin él quedan con el
                // acento del tema Material (morado), divergente de web/Linux.
                "accentColor" -> {
                    val tint =
                            android.content.res.ColorStateList.valueOf(
                                    parseElurColor(value, 0xFF2563EB.toInt())
                            )
                    when (view) {
                        is android.widget.SeekBar -> {
                            view.progressTintList = tint
                            view.thumbTintList = tint
                        }
                        is android.widget.CompoundButton -> view.buttonTintList = tint
                    }
                }
                "fontSize" -> {
                    val size =
                            (value as? Number)?.toFloat()
                                    ?: value.toString().replace("px", "").toFloatOrNull() ?: 14f
                    when (view) {
                        is TextView -> view.textSize = size
                        is Button -> view.textSize = size
                    }
                    // R4.7: sp declarado — fontScale re-aplica (ElurFontScale).
                    if (view is TextView) {
                        ElurFontScale.set(view, size)
                        applyLineHeight(view)
                    }
                }
                // ADR-0135: las tres props resuelven la misma tripleta
                // (family stack + weight + italic) guardada en la vista —
                // ninguna pisotea a las otras.
                "fontWeight" -> {
                    (view as? TextView)?.let { ElurFontRegistry.applyFontWeight(it, value) }
                }
                "fontStyle" -> {
                    (view as? TextView)?.let { ElurFontRegistry.applyFontStyle(it, value) }
                }
                "fontFamily" -> {
                    (view as? TextView)?.let {
                        ElurFontRegistry.applyFontFamily(it, value.toString())
                    }
                }
                "fontVariant" -> {
                    (view as? TextView)?.let { tv ->
                        val s = value.toString()
                        tv.fontFeatureSettings = if (s.contains("tabular-nums")) "tnum" else null
                    }
                }
                "textAlign" -> {
                    val g =
                            when (value.toString()) {
                                "center" -> android.view.Gravity.CENTER_HORIZONTAL
                                "right", "end" -> android.view.Gravity.END
                                else -> android.view.Gravity.START
                            }
                    (view as? TextView)?.gravity = g
                }
                "textDecoration" -> {
                    val flags =
                            when (value.toString()) {
                                "underline" -> android.graphics.Paint.UNDERLINE_TEXT_FLAG
                                "line-through" -> android.graphics.Paint.STRIKE_THRU_TEXT_FLAG
                                else -> 0
                            }
                    (view as? TextView)?.let {
                        it.paintFlags =
                                (it.paintFlags and
                                        (android.graphics.Paint.UNDERLINE_TEXT_FLAG or
                                                        android.graphics.Paint
                                                                .STRIKE_THRU_TEXT_FLAG)
                                                .inv()) or flags
                    }
                }
                "lineHeight" -> {
                    // unitless CSS → alto de línea EXACTO = N × fontSize
                    // (setLineSpacing(add,0) con add en px), no el
                    // multiplicador sobre métricas de la fuente.
                    (view as? TextView)?.let {
                        val lh = (value as? Number)?.toFloat()
                        it.setTag(R.id.elur_line_height, lh)
                        applyLineHeight(it)
                    }
                }
                "textTransform" -> {
                    textTransforms[transformKey] = value.toString()
                    // re-aplicar sobre el texto actual — re-materializa
                    // los spans (ADR-0147) si el nodo los tiene.
                    // transformKey es el id del nodo cuando >0 (pseudo-ids
                    // de fila no tienen entrada en textSpans → no-op).
                    (view as? TextView)?.let {
                        it.text =
                                applySpans(
                                        transformKey,
                                        applyTransform(it.text.toString(), value.toString())
                                )
                    }
                }
                "borderRadius",
                "borderTopLeftRadius",
                "borderTopRightRadius",
                "borderBottomRightRadius",
                "borderBottomLeftRadius",
                "backgroundGradient",
                "borderWidth",
                "borderColor",
                // ADR-0131: bordes por lado (Yoga ya reservó el espacio).
                "borderTopWidth",
                "borderRightWidth",
                "borderBottomWidth",
                "borderLeftWidth",
                "borderInlineStartWidth",
                "borderInlineEndWidth",
                "borderBlockStartWidth",
                "borderBlockEndWidth" -> {
                    // Se aplican juntos con backgroundColor via ElurBoxDrawable
                    applyBackground(view, merged, transformKey)
                }
                "opacity" -> {
                    val opacity =
                            (value as? Number)?.toFloat() ?: value.toString().toFloatOrNull() ?: 1f
                    view.alpha = opacity
                }
                // ADR-0038 — transforms de compositor (post-layout; no
                // pasan por Yoga). translate en unidades lógicas→px;
                // scale factor; rotate grados (misma semántica CSS).
                "translateX" -> {
                    view.translationX = ((value as? Number)?.toFloat() ?: 0f) * density
                }
                "translateY" -> {
                    view.translationY = ((value as? Number)?.toFloat() ?: 0f) * density
                }
                "scaleX" -> {
                    view.scaleX = (value as? Number)?.toFloat() ?: 1f
                }
                "scaleY" -> {
                    view.scaleY = (value as? Number)?.toFloat() ?: 1f
                }
                "rotate" -> {
                    view.rotation = (value as? Number)?.toFloat() ?: 0f
                }
                "display" -> {
                    when (value.toString()) {
                        "none" -> view.visibility = View.GONE
                        // ADR-0118: contents — la View no genera caja:
                        // Yoga le asigna 0x0 pero emitLayout la expande
                        // al bbox de las hijas (coords del abuelo) para
                        // que HWUI las dibuje. Sin caja propia: fondo y
                        // bordes no pintan, y sin clip los descendientes
                        // no quedan recortados por sus bounds.
                        "contents" -> {
                            view.visibility = View.VISIBLE
                            view.background = null
                            (view as? ViewGroup)?.let {
                                it.clipChildren = false
                                it.clipToPadding = false
                            }
                        }
                        else -> view.visibility = View.VISIBLE
                    }
                }
                "overflow" -> {
                    val clip = value.toString() == "hidden"
                    (view as? ViewGroup)?.let {
                        it.clipChildren = clip
                        it.clipToPadding = clip
                    }
                }
                "boxShadow" -> {
                    // Aproximación: elevation = max(blur, offsetY) del string
                    // CSS "0 2px 8px rgba(...)" → dp. Sombras con color real
                    // requieren outline provider — fuera del vocabulario MVP.
                    val nums =
                            Regex("-?\\d+(\\.\\d+)?px?")
                                    .findAll(value.toString())
                                    .map { it.value.replace("px", "").toFloat() }
                                    .toList()
                    view.elevation = (nums.maxOrNull() ?: 0f) * density
                }
                "objectFit" -> {
                    (view as? android.widget.ImageView)?.scaleType =
                            when (value.toString()) {
                                "cover" -> android.widget.ImageView.ScaleType.CENTER_CROP
                                "contain" -> android.widget.ImageView.ScaleType.FIT_CENTER
                                "fill" -> android.widget.ImageView.ScaleType.FIT_XY
                                "scale-down" -> android.widget.ImageView.ScaleType.CENTER_INSIDE
                                "none" -> android.widget.ImageView.ScaleType.CENTER
                                else -> android.widget.ImageView.ScaleType.FIT_CENTER
                            }
                }
            }
        }
        if (view is TextView && style.keys.any { it in LEAF_PADDING_KEYS }) {
            applyLeafPadding(view, merged, density)
        }
        if ((view is ElurScrollView || view is ElurHorizontalScrollView) &&
                style.keys.any { it in LEAF_PADDING_KEYS }) {
            fun numPad(k: String): Float? = (merged[k] as? Number)?.toFloat()
            val all = numPad("padding") ?: 0f
            val inline = numPad("paddingInline") ?: all
            val block = numPad("paddingBlock") ?: all
            val rtl = view.layoutDirection == View.LAYOUT_DIRECTION_RTL
            val start = numPad("paddingInlineStart") ?: inline
            val end = numPad("paddingInlineEnd") ?: inline
            val right = numPad("paddingRight") ?: if (rtl) start else end
            val bottom = numPad("paddingBottom") ?: numPad("paddingBlockEnd") ?: block
            if (view is ElurScrollView) {
                view.padBottomPx = (bottom * density).toInt()
                view.syncContentExtent()
            } else if (view is ElurHorizontalScrollView) {
                view.padRightPx = (right * density).toInt()
                view.syncContentExtent()
            }
        }
        // ADR-0131: el estilo base llega/después del stateStyle — rebuild
        // de color/animador con la nueva base cuando hay spec viva.
        stateStyles[transformKey]?.let { spec ->
            if (style.keys.any { it == "color" || it in STATE_ANIMATOR_KEYS }) {
                applyStateTextColor(view, spec)
                applyStateAnimator(view, spec)
            }
        }
    }

    private val STATE_ANIMATOR_KEYS =
            setOf("opacity", "scaleX", "scaleY", "translateX", "translateY", "rotate")

    /**
     * Padding en vistas hoja (text, text-input, button): Yoga ya reserva el espacio en la caja,
     * pero el contenido solo se desplaza si la View lo lleva como padding propio — sin esto el
     * texto quedaba pegado al borde (en web el padding sí insetea el contenido). Precedencia de
     * Yoga: borde físico > lógico (Start/End según dirección) > eje > `padding`.
     */
    private fun applyLeafPadding(view: TextView, s: Map<String, Any>, density: Float) {
        fun n(k: String): Float? = (s[k] as? Number)?.toFloat()
        val all = n("padding") ?: 0f
        val inline = n("paddingInline") ?: all
        val block = n("paddingBlock") ?: all
        val rtl = view.layoutDirection == View.LAYOUT_DIRECTION_RTL
        val start = n("paddingInlineStart") ?: inline
        val end = n("paddingInlineEnd") ?: inline
        val left = n("paddingLeft") ?: if (rtl) end else start
        val right = n("paddingRight") ?: if (rtl) start else end
        val top = n("paddingTop") ?: n("paddingBlockStart") ?: block
        val bottom = n("paddingBottom") ?: n("paddingBlockEnd") ?: block
        view.setPadding(
                (left * density).toInt(),
                (top * density).toInt(),
                (right * density).toInt(),
                (bottom * density).toInt()
        )
    }

    /**
     * Fondo resuelto por View — la pantalla en cima del shell lo presta a las barras del sistema.
     */
    private val backgroundByView = java.util.WeakHashMap<View, Int>()

    /**
     * Edge-to-edge: status/nav bar dejan ver el `container`. Se pinta con el fondo de la pantalla
     * visible en cima del shell y los iconos se invierten según su luminancia — sin esto la franja
     * conservaba el color del tema Material, ajeno a la app (y roto en temas oscuros).
     */
    private fun syncSystemBars(shell: ViewGroup) {
        var color: Int? = null
        for (i in shell.childCount - 1 downTo 0) {
            val v = shell.getChildAt(i)
            if (v.visibility == View.VISIBLE) {
                color = backgroundByView[v]
                if (color != null) break
            }
        }
        val c = color ?: return
        container.setBackgroundColor(c)
        val window = (container.context as? Activity)?.window ?: return
        val light = androidx.core.graphics.ColorUtils.calculateLuminance(c) > 0.5
        androidx.core.view.WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = light
            isAppearanceLightNavigationBars = light
        }
    }

    private val textTransforms = mutableMapOf<Int, String>()

    // ADR-0147 — `spans`: rangos inline sobre el texto de nodos `text`.
    // `textRaw` guarda el texto fuente (pre-textTransform): un cambio de
    // spans o de transform re-materializa desde el origen, no sobre el
    // ya decorado.
    private class TextSpanSpec(
            val start: Int,
            val end: Int,
            val style: org.json.JSONObject?,
            val href: String?,
    )
    private val textSpans = mutableMapOf<Int, List<TextSpanSpec>>()
    private val textRaw = mutableMapOf<Int, String>()

    /**
     * Typeface por span — CustomTypefaceSpan exige API 26 (minSdk 24); MetricAffectingSpan cubre
     * draw+measure igual y funciona en toda la gama soportada.
     */
    private class SpanTypeface(val tf: android.graphics.Typeface) :
            android.text.style.MetricAffectingSpan() {
        override fun updateDrawState(ds: android.text.TextPaint) {
            ds.typeface = tf
        }

        override fun updateMeasureState(p: android.text.TextPaint) {
            p.typeface = tf
        }
    }

    /**
     * Letter-spacing por span en ems — `android.text.style.LetterSpacingSpan` es API 35 (minSdk
     * 24); `TextPaint.letterSpacing` existe desde API 21 y afecta medida vía Paint igualmente.
     */
    private class SpanLetterSpacing(val ems: Float) : android.text.style.MetricAffectingSpan() {
        override fun updateDrawState(ds: android.text.TextPaint) {
            ds.letterSpacing = ems
        }

        override fun updateMeasureState(p: android.text.TextPaint) {
            p.letterSpacing = ems
        }
    }

    private fun parseTextSpans(arr: org.json.JSONArray?): List<TextSpanSpec>? {
        if (arr == null || arr.length() == 0) return null
        val out = ArrayList<TextSpanSpec>(arr.length())
        for (i in 0 until arr.length()) {
            // Entrada malformada invalida la prop entera (la misma regla
            // todo-o-nada que validateTextSpans en el reconciler).
            val o = arr.optJSONObject(i) ?: return null
            val start = o.optInt("start", -1)
            val end = o.optInt("end", -1)
            if (start < 0 || end <= start) return null
            out.add(
                    TextSpanSpec(
                            start,
                            end,
                            o.optJSONObject("style"),
                            o.optString("href").takeIf { it.isNotEmpty() },
                    )
            )
        }
        return out
    }

    /**
     * Materializa los spans declarados (parseTextSpans) sobre el texto ya transformado. Rangos
     * clamped al largo vigente — el texto puede venir de un binding más corto que los rangos
     * declarados.
     */
    private fun applySpans(id: Int, base: CharSequence): CharSequence {
        val specs = textSpans[id]
        val view = views[id] as? TextView
        if (specs == null || specs.isEmpty() || view == null) return base
        val ssb = android.text.SpannableStringBuilder(base)
        var links = false
        for (s in specs) {
            val st = s.start.coerceIn(0, ssb.length)
            val en = s.end.coerceIn(st, ssb.length)
            if (en <= st) continue
            applySpanStyle(ssb, s, st, en, view)
            s.href?.let { url ->
                links = true
                // ADR-0133/0147: navegación por handler interno — el
                // split interna(router)/externa(openUrl) vive en JS,
                // igual que el href de nodo.
                ssb.setSpan(
                        object : android.text.style.ClickableSpan() {
                            override fun onClick(widget: View) {
                                try {
                                    bridge.callHandlerWithString("__elur_span_href", url)
                                    bridge.flushPending()
                                } catch (e: Exception) {
                                    Log.w("ElurRenderer", "[span] href error", e)
                                }
                            }
                        },
                        st,
                        en,
                        android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
                )
            }
        }
        // LinkMovementMethod solo con hrefs presentes — un update sin
        // ellos no puede heredar el movimiento (clicks) del anterior.
        view.movementMethod =
                if (links) android.text.method.LinkMovementMethod.getInstance() else null
        return ssb
    }

    private fun applySpanStyle(
            ssb: android.text.SpannableStringBuilder,
            s: TextSpanSpec,
            st: Int,
            en: Int,
            view: TextView,
    ) {
        val style = s.style ?: return
        val F = android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
        val density = view.resources.displayMetrics.density
        val weight =
                when (val w = style.opt("fontWeight")) {
                    is Number -> w.toInt()
                    "bold" -> 700
                    else -> 400
                }
        val italic = style.optString("fontStyle") == "italic"
        val family = style.optString("fontFamily").takeIf { it.isNotBlank() }
        // ADR-0135: misma tripleta (familia+peso+cursiva) que el estilo
        // de nodo — sin familia, Typeface.create deriva del de la View.
        val tf =
                if (family != null) {
                    ElurFontRegistry.resolve(view.context, family, weight, italic)
                } else {
                    android.graphics.Typeface.create(
                            view.typeface,
                            when {
                                weight >= 600 && italic -> android.graphics.Typeface.BOLD_ITALIC
                                weight >= 600 -> android.graphics.Typeface.BOLD
                                italic -> android.graphics.Typeface.ITALIC
                                else -> android.graphics.Typeface.NORMAL
                            }
                    )
                }
        if (tf != null) ssb.setSpan(SpanTypeface(tf), st, en, F)
        style.opt("fontSize")?.toString()?.replace("px", "")?.toFloatOrNull()?.let {
            ssb.setSpan(android.text.style.AbsoluteSizeSpan(it.toInt(), true), st, en, F)
        }
        style.opt("color")?.let {
            ssb.setSpan(android.text.style.ForegroundColorSpan(parseElurColor(it, 0)), st, en, F)
        }
        style.opt("backgroundColor")?.let {
            ssb.setSpan(android.text.style.BackgroundColorSpan(parseElurColor(it, 0)), st, en, F)
        }
        when (style.optString("textDecoration")) {
            "underline" -> ssb.setSpan(android.text.style.UnderlineSpan(), st, en, F)
            "line-through" -> ssb.setSpan(android.text.style.StrikethroughSpan(), st, en, F)
        }
        style.opt("letterSpacing")?.toString()?.replace("px", "")?.toFloatOrNull()?.let { ls ->
            // LetterSpacingSpan toma ems — el contrato es unidades
            // lógicas (px CSS): em = spacing / fontSize efectivo.
            val spanSize =
                    style.opt("fontSize")?.toString()?.replace("px", "")?.toFloatOrNull()
                            ?: (view.textSize / density)
            if (spanSize > 0) {
                ssb.setSpan(SpanLetterSpacing(ls / spanSize), st, en, F)
            }
        }
    }

    /**
     * U12: style acumulado por nodo/pseudo-id — los patches se fusionan aquí; los aplicadores que
     * reconstruyen estado (GradientDrawable) leen el estado completo, no el patch.
     */
    private val styleStates = mutableMapOf<Int, MutableMap<String, Any>>()

    private fun applyTransform(text: String, transform: String): String {
        return when (transform) {
            "uppercase" -> text.uppercase()
            "lowercase" -> text.lowercase()
            "capitalize" ->
                    text.split(" ").joinToString(" ") { it.replaceFirstChar { c -> c.uppercase() } }
            else -> text
        }
    }

    /**
     * Fondo + bordes por lado (ADR-0131): un lado explícito gana sobre su clave lógica y esta sobre
     * `borderWidth` uniforme. Con `stateStyle` registrado construye el StateListDrawable completo.
     */
    private fun applyBackground(view: View, style: Map<String, Any>, transformKey: Int) {
        val density = container.context.resources.displayMetrics.density
        val spec = stateStyles[transformKey]
        val drawable =
                if (spec != null) {
                    val sld = android.graphics.drawable.StateListDrawable()
                    for ((name, attrs) in ANDROID_STATE_ORDER) {
                        val st = spec.optJSONObject(name) ?: continue
                        sld.addState(attrs, boxDrawable(mergeStyleJson(style, st), density, view))
                    }
                    sld.addState(intArrayOf(), boxDrawable(style, density, view))
                    sld
                } else {
                    boxDrawable(style, density, view)
                }
        view.background = drawable
        if (view is android.widget.ImageView) {
            val baseRad = ((style["borderRadius"] as? Number)?.toFloat() ?: 0f) * density
            val tl = (style["borderTopLeftRadius"] as? Number)?.let { it.toFloat() * density }
            val tr = (style["borderTopRightRadius"] as? Number)?.let { it.toFloat() * density }
            val br = (style["borderBottomRightRadius"] as? Number)?.let { it.toFloat() * density }
            val bl = (style["borderBottomLeftRadius"] as? Number)?.let { it.toFloat() * density }
            val hasPerCorner = tl != null || tr != null || br != null || bl != null
            if (hasPerCorner) {
                val rtlPx = tl ?: baseRad
                val rtrPx = tr ?: baseRad
                val rbrPx = br ?: baseRad
                val rblPx = bl ?: baseRad
                val radii = floatArrayOf(rtlPx, rtlPx, rtrPx, rtrPx, rbrPx, rbrPx, rblPx, rblPx)
                (view as? ElurImageView)?.setUnevenRadii(if (radii.any { it > 0f }) radii else null)
                view.clipToOutline = false
                view.outlineProvider = android.view.ViewOutlineProvider.BOUNDS
            } else if (baseRad > 0f) {
                (view as? ElurImageView)?.setUnevenRadii(null)
                view.outlineProvider =
                        object : android.view.ViewOutlineProvider() {
                            override fun getOutline(v: View, out: android.graphics.Outline) {
                                out.setRoundRect(0, 0, v.width, v.height, baseRad)
                            }
                        }
                view.clipToOutline = true
                view.invalidateOutline()
            } else {
                (view as? ElurImageView)?.setUnevenRadii(null)
                view.clipToOutline = false
                view.outlineProvider = android.view.ViewOutlineProvider.BOUNDS
            }
        }
        val bgColor = parseElurColor(style["backgroundColor"], 0)
        backgroundByView[view] = bgColor
        (view.parent as? ElurShellView)?.let { syncSystemBars(it) }
    }

    /** JSONObject de estado → mapa de estilo que pisa el base. */
    private fun mergeStyleJson(base: Map<String, Any>, st: org.json.JSONObject): Map<String, Any> {
        val out = HashMap<String, Any>(base)
        for (k in st.keys()) out[k] = st.get(k)
        return out
    }

    private fun borderSideWidth(style: Map<String, Any>, side: String): Float {
        (style["border${side}Width"] as? Number)?.let {
            return it.toFloat()
        }
        val logical =
                when (side) {
                    "Top" -> "borderBlockStartWidth"
                    "Bottom" -> "borderBlockEndWidth"
                    else -> null
                }
        if (logical != null) {
            (style[logical] as? Number)?.let {
                return it.toFloat()
            }
        }
        return (style["borderWidth"] as? Number)?.toFloat() ?: 0f
    }

    private fun parseLinearGradientSpec(raw: Any?): LinearGradientSpec? {
        val s = raw?.toString()?.trim() ?: return null
        if (!s.startsWith("linear-gradient(", ignoreCase = true) || !s.endsWith(")")) return null
        val inner = s.substring(s.indexOf('(') + 1, s.length - 1).trim()
        val parts = ArrayList<String>()
        var depth = 0
        var start = 0
        for (i in inner.indices) {
            when (inner[i]) {
                '(' -> depth++
                ')' -> if (depth > 0) depth--
                ',' -> if (depth == 0) {
                    parts.add(inner.substring(start, i).trim())
                    start = i + 1
                }
            }
        }
        parts.add(inner.substring(start).trim())
        if (parts.isEmpty()) return null
        var angleDeg = 180f
        var idx = 0
        val first = parts[0].lowercase()
        when {
            first.endsWith("deg") -> {
                angleDeg = first.removeSuffix("deg").trim().toFloatOrNull() ?: 180f
                idx = 1
            }
            first.startsWith("to ") -> {
                val dir = first.removePrefix("to ").trim()
                angleDeg = when (dir) {
                    "top" -> 0f
                    "right" -> 90f
                    "bottom" -> 180f
                    "left" -> 270f
                    "top right", "right top" -> 45f
                    "bottom right", "right bottom" -> 135f
                    "bottom left", "left bottom" -> 225f
                    "top left", "left top" -> 315f
                    else -> 180f
                }
                idx = 1
            }
        }
        val stopTokens = parts.subList(idx, parts.size)
        if (stopTokens.size < 2) return null
        val colors = IntArray(stopTokens.size)
        val positions = FloatArray(stopTokens.size)
        var anyExplicitPos = false
        for (i in stopTokens.indices) {
            val tok = stopTokens[i]
            // Separar el último espacio fuera de paréntesis si termina en '%'.
            var splitAt = -1
            var pDepth = 0
            for (j in tok.indices.reversed()) {
                when (tok[j]) {
                    ')' -> pDepth++
                    '(' -> if (pDepth > 0) pDepth--
                    ' ', '\t' -> if (pDepth == 0) {
                        splitAt = j
                        break
                    }
                }
            }
            if (splitAt > 0 && tok.substring(splitAt + 1).trim().endsWith("%")) {
                val colorStr = tok.substring(0, splitAt).trim()
                val pct = tok.substring(splitAt + 1).trim().removeSuffix("%").toFloatOrNull()
                colors[i] = parseElurColor(colorStr, 0)
                if (pct != null) {
                    positions[i] = (pct / 100f).coerceIn(0f, 1f)
                    anyExplicitPos = true
                } else {
                    positions[i] = i.toFloat() / (stopTokens.size - 1)
                }
            } else {
                colors[i] = parseElurColor(tok, 0)
                positions[i] = i.toFloat() / (stopTokens.size - 1)
            }
        }
        return LinearGradientSpec(angleDeg, colors, if (anyExplicitPos) positions else null)
    }

    private fun boxDrawable(style: Map<String, Any>, density: Float, view: View): ElurBoxDrawable {
        val rtl = view.resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL
        val inlineStart = (style["borderInlineStartWidth"] as? Number)?.toFloat()
        val inlineEnd = (style["borderInlineEndWidth"] as? Number)?.toFloat()
        val left =
                (style["borderLeftWidth"] as? Number)?.toFloat()
                        ?: if (rtl) inlineEnd else inlineStart
        val right =
                (style["borderRightWidth"] as? Number)?.toFloat()
                        ?: if (rtl) inlineStart else inlineEnd
        val bColor = parseElurColor(style["borderColor"], 0)
        val baseRad = ((style["borderRadius"] as? Number)?.toFloat() ?: 0f) * density
        val tl = (style["borderTopLeftRadius"] as? Number)?.let { it.toFloat() * density }
        val tr = (style["borderTopRightRadius"] as? Number)?.let { it.toFloat() * density }
        val br = (style["borderBottomRightRadius"] as? Number)?.let { it.toFloat() * density }
        val bl = (style["borderBottomLeftRadius"] as? Number)?.let { it.toFloat() * density }
        val radii =
                if (tl != null || tr != null || br != null || bl != null) {
                    val rtlPx = tl ?: baseRad
                    val rtrPx = tr ?: baseRad
                    val rbrPx = br ?: baseRad
                    val rblPx = bl ?: baseRad
                    floatArrayOf(rtlPx, rtlPx, rtrPx, rtrPx, rbrPx, rbrPx, rblPx, rblPx)
                } else null
        return ElurBoxDrawable(
                fill = parseElurColor(style["backgroundColor"], 0),
                radiusPx = baseRad,
                cornerRadii = radii,
                gradient = parseLinearGradientSpec(style["backgroundGradient"]),
                borderW =
                        floatArrayOf(
                                borderSideWidth(style, "Top") * density,
                                (right ?: borderSideWidth(style, "Right")) * density,
                                borderSideWidth(style, "Bottom") * density,
                                (left ?: borderSideWidth(style, "Left")) * density,
                        ),
                borderC = intArrayOf(bColor, bColor, bColor, bColor),
        )
    }

    // ADR-0131 — `stateStyle`: variantes visuales por estado de vista.
    // El cambio de estado corre entero en el host (StateListDrawable /
    // ColorStateList / StateListAnimator) — no cruza el puente JS.
    // Orden: el primer match del StateList gana → prioridad
    // disabled > pressed > focused > hovered > selected.
    private val stateStyles = mutableMapOf<Int, org.json.JSONObject>()

    private val ANDROID_STATE_ORDER =
            listOf(
                    "disabled" to intArrayOf(-android.R.attr.state_enabled),
                    "pressed" to intArrayOf(android.R.attr.state_pressed),
                    "focused" to intArrayOf(android.R.attr.state_focused),
                    "hovered" to intArrayOf(android.R.attr.state_hovered),
                    "selected" to intArrayOf(android.R.attr.state_selected),
            )

    /**
     * ADR-0140 — CSS `line-height` unitless → alto de línea exacto `N × textSize`
     * (`setLineSpacing(add, 0)`). Sin declaración: métricas naturales de la fuente (`add=0, mult=1`
     * + fontPadding). `includeFontPadding=false` con altura explícita — el padding extra de la
     * fuente no existe en el modelo CSS. La medida off-UI lee `lineSpacingExtra/Multiplier` e
     * `includeFontPadding` de la vista, así que mide igual que se pinta.
     */
    private fun applyLineHeight(view: TextView) {
        val lh = view.getTag(R.id.elur_line_height) as? Float
        if (lh == null) {
            view.setLineSpacing(0f, 1f)
            view.includeFontPadding = true
            return
        }
        view.includeFontPadding = false
        view.setLineSpacing(lh * view.textSize, 0f)
    }

    private fun applyStateStyle(id: Int, view: View, spec: org.json.JSONObject?) {
        if (spec == null) stateStyles.remove(id) else stateStyles[id] = spec
        applyBackground(view, styleStates[id] ?: emptyMap(), id)
        applyStateTextColor(view, spec)
        applyStateAnimator(view, spec)
    }

    /** `color` por estado → ColorStateList (TextView/Button). */
    private fun applyStateTextColor(view: View, spec: org.json.JSONObject?) {
        val tv = view as? android.widget.TextView ?: return
        if (spec == null) {
            // Restaurar color plano del estilo base.
            tv.setTextColor(tv.textColors.defaultColor)
            return
        }
        val base = tv.textColors.defaultColor
        val states = ArrayList<IntArray>()
        val colors = ArrayList<Int>()
        for ((name, attrs) in ANDROID_STATE_ORDER) {
            val st = spec.optJSONObject(name) ?: continue
            if (!st.has("color")) continue
            states.add(attrs)
            colors.add(parseElurColor(st.get("color"), base))
        }
        states.add(intArrayOf())
        colors.add(base)
        tv.setTextColor(
                android.content.res.ColorStateList(states.toTypedArray(), colors.toIntArray())
        )
    }

    /** opacity/transform por estado → StateListAnimator (API 21+). */
    private fun applyStateAnimator(view: View, spec: org.json.JSONObject?) {
        if (spec == null) {
            view.stateListAnimator = null
            return
        }
        val density = container.context.resources.displayMetrics.density
        var any = false
        val sla = android.animation.StateListAnimator()
        fun animatorsFor(st: org.json.JSONObject?, base: Boolean): android.animation.Animator? {
            val set = android.animation.AnimatorSet()
            val list = ArrayList<android.animation.Animator>()
            fun num(k: String, baseV: Float): Float? =
                    if (base) baseV
                    else st?.takeIf { it.has(k) }?.get(k)?.toString()?.toFloatOrNull()
            num("opacity", view.alpha)?.let {
                list.add(android.animation.ObjectAnimator.ofFloat(view, "alpha", it))
            }
            num("scaleX", view.scaleX)?.let {
                list.add(android.animation.ObjectAnimator.ofFloat(view, "scaleX", it))
            }
            num("scaleY", view.scaleY)?.let {
                list.add(android.animation.ObjectAnimator.ofFloat(view, "scaleY", it))
            }
            num("translateX", view.translationX / density)?.let {
                list.add(
                        android.animation.ObjectAnimator.ofFloat(view, "translationX", it * density)
                )
            }
            num("translateY", view.translationY / density)?.let {
                list.add(
                        android.animation.ObjectAnimator.ofFloat(view, "translationY", it * density)
                )
            }
            num("rotate", view.rotation)?.let {
                list.add(android.animation.ObjectAnimator.ofFloat(view, "rotation", it))
            }
            if (list.isEmpty()) return null
            set.playTogether(list)
            set.duration = 120
            return set
        }
        for ((name, attrs) in ANDROID_STATE_ORDER) {
            val st = spec.optJSONObject(name) ?: continue
            val anim = animatorsFor(st, false) ?: continue
            sla.addState(attrs, anim)
            any = true
        }
        // Estado default: restaura los valores base al soltar el estado.
        animatorsFor(null, true)?.let { sla.addState(intArrayOf(), it) }
        view.stateListAnimator = if (any) sla else null
    }

    private val pressChannels = mutableMapOf<Int, InputChannel>()

    /** ADR-0226 — promueve un `Button` hoja a `FrameLayout` clicable accesible
     *  cuando recibe un hijo compuesto (`Row`/`Column`/`Image`), conservando
     *  estilo, animadores de estado, rol a11y y listener `press`. */
    private fun promoteButtonToContainer(id: Int, oldBtn: Button): FrameLayout {
        val box =
                object : FrameLayout(oldBtn.context) {
                    override fun getAccessibilityClassName(): CharSequence =
                            Button::class.java.name
                }.apply {
                    clipChildren = false
                    clipToPadding = false
                    isEnabled = oldBtn.isEnabled
                    isSelected = oldBtn.isSelected
                    isFocusable = oldBtn.isFocusable
                    visibility = oldBtn.visibility
                    alpha = oldBtn.alpha
                    contentDescription = oldBtn.contentDescription
                    importantForAccessibility = oldBtn.importantForAccessibility
                }
        oldBtn.layoutParams?.let { box.layoutParams = it }
        val par = oldBtn.parent as? ViewGroup
        if (par != null) {
            val idx = par.indexOfChild(oldBtn)
            par.removeViewAt(idx)
            par.addView(box, idx)
        }
        views[id] = box
        styleStates[id]?.let { applyStyleOnView(box, it, id) }
        stateStyles[id]?.let { applyStateStyle(id, box, it) }
        pressChannels[id]?.let { ch ->
            attachEvent(id, "press", ch.handler, ch.continuous, ch.payload)
        } ?: handlers[id]?.let { h ->
            attachEvent(id, "press", h, false, null)
        }
        return box
    }

    private fun insertChild(parentId: Int, childId: Int, index: Int) {
        // parentId 0 = container del host (sentinel del wire, ADR-0002) —
        // el segundo mount de un documento (swap SDUI) o un overlay se
        // adjunta aquí. Sin este alias el insert era no-op: la raíz solo
        // llegaba al layout por ser g_root, y la vista nunca entraba al
        // árbol de Views.
        var parent = if (parentId == 0) container else views[parentId]
        val child = views[childId] ?: return
        // El doc root inicial ES el container (id=1): insert(0→1) sería
        // auto-parent — ciclo de Views → StackOverflow en layout.
        if (child === parent) return

        // Button special case: single text child becomes button label;
        // composite children (Row/Column, ADR-0226) promote Button to container.
        if (parent is Button) {
            if (child is TextView && child !is EditText) {
                absorbedByButton[childId] = parentId
                val text = child.text?.toString() ?: ""
                if (parent.layoutParams == null) {
                    parent.layoutParams =
                            FrameLayout.LayoutParams(
                                    FrameLayout.LayoutParams.WRAP_CONTENT,
                                    FrameLayout.LayoutParams.WRAP_CONTENT,
                            )
                }
                parent.text = text
                styleStates[childId]?.let { forwardTextStyle(parentId, it) }
                return
            }
            parent = promoteButtonToContainer(parentId, parent)
        }

        // View tree — add to ViewGroup (el árbol Yoga C++ se espeja solo).
        // ScrollView / HorizontalScrollView montan sus hijos en `contentView`
        // (FrameLayout interno) para soportar N hijos directos sin crash.
        val group = surfaceGroup(parent) ?: return
        // Re-parenting/reorder: insert-child sobre un hijo ya montado es
        // legal (popPreview del swipe-back, move-child) — detach primero
        // para mantener el árbol de Views en sync con Yoga.
        (child.parent as? ViewGroup)?.removeView(child)

        if (child.tag === ElurScrollView.NATIVE_LIST_CHILD) {
            val lp =
                    android.widget.FrameLayout.LayoutParams(
                            android.widget.FrameLayout.LayoutParams.MATCH_PARENT,
                            android.widget.FrameLayout.LayoutParams.MATCH_PARENT,
                    )
            group.addView(child, minOf(index, group.childCount), lp)
        } else {
            group.addView(child, minOf(index, group.childCount))
        }
        if (parent is ElurShellView) syncSystemBars(parent)
        // ADR-0122: orden de hijos para el delegado de layout — sigue
        // al árbol de Views (los absorbidos por button no entran).
        val order = childOrder.getOrPut(parentId) { java.util.concurrent.CopyOnWriteArrayList() }
        order.add(minOf(index, order.size), childId)
    }

    /**
     * Carga una imagen en un ImageView (V11): `view.tag = src` en TODA fuente — el tag es la
     * generación del request; un fetch remoto en vuelo no sobreescribe una src posterior
     * (data:/asset/otra URL). data: y assets decodifican en el pool (misma cota de bytes y sampling
     * que remoto — nunca en main). http → single-flight acotado.
     */
    /**
     * Punto único de carga de imagen — toda la semántica (identidad de request, single-flight,
     * budgets, purga por holder) vive en ElurImageService (U17/ADR-0071). `view.tag = src` es el
     * guard de generación: un rebind con src distinta cancela la entrega.
     */
    private fun loadImage(id: Int, view: android.widget.ImageView?, src: String) {
        if (view == null) return
        view.tag = src
        imagePlaceholder[id]?.let { col ->
            if (view.drawable == null) {
                view.setImageDrawable(android.graphics.drawable.ColorDrawable(col))
            }
        }
        imageService.load(id, view, src, maxOf(view.width, view.height))
    }

    /**
     * ADR-0204 — resultado final de una carga de imagen. Un fallo con
     * `fallbackSrc` reintenta una vez con el fallback; el evento `error`
     * solo sale cuando no hay fallback o el fallback también falló.
     * `load` lleva las dimensiones del bitmap y `fallback=true` cuando el
     * recurso mostrado es el alternativo.
     */
    private fun imageSettled(
            id: Int,
            view: android.widget.ImageView,
            bmp: android.graphics.Bitmap?
    ) {
        if (bmp != null) {
            val isFallback = imageUsingFallback.contains(id)
            val data =
                    "{\"width\":${bmp.width},\"height\":${bmp.height}" +
                            (if (isFallback) ",\"fallback\":true" else "") +
                            "}"
            imageUsingFallback.remove(id)
            dispatchImageEvent(id, "load", data)
            return
        }
        val fallback = imageFallback[id]
        if (!fallback.isNullOrEmpty() && !imageUsingFallback.contains(id) &&
                view.tag != fallback) {
            imageUsingFallback.add(id)
            view.tag = fallback
            imageService.load(id, view, fallback, maxOf(view.width, view.height))
            return
        }
        val wasFallback = imageUsingFallback.contains(id)
        imageUsingFallback.remove(id)
        dispatchImageEvent(
                id,
                "error",
                "{\"message\":\"image load failed\"" +
                        (if (wasFallback) ",\"fallback\":true" else "") +
                        "}"
        )
    }

    private fun dispatchImageEvent(id: Int, event: String, dataJson: String) {
        val channel = imageEvents[id]?.get(event) ?: return
        callEventHandler(
                channel.handler,
                event,
                "program",
                dataJson,
                channel.continuous,
                channel.payload,
                "image:$id"
        )
        scheduleFrameCallback()
    }

    /**
     * Fetch remoto acotado: Content-Length temprano + readBounded — un body sin tamaño declarado no
     * agota el heap (V11).
     */
    private fun fetchImageBytes(src: String): ByteArray {
        val conn = java.net.URL(src).openConnection() as java.net.HttpURLConnection
        try {
            conn.connectTimeout = 10_000
            conn.readTimeout = 10_000
            conn.instanceFollowRedirects = true
            if (conn.contentLength > MAX_IMAGE_BYTES)
                    throw java.io.IOException("image over ${MAX_IMAGE_BYTES}B")
            return conn.inputStream.use { readBounded(it, MAX_IMAGE_BYTES) }
        } finally {
            conn.disconnect()
        }
    }

    /**
     * Lee como mucho `max` bytes — lanza si el stream los supera. El límite aplica ANTES de
     * materializar el array completo (V11: un body sin Content-Length no puede agotar el heap).
     */
    private fun readBounded(input: java.io.InputStream, max: Int): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            total += n
            if (total > max) throw java.io.IOException("image over ${max}B")
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }

    /**
     * Decode con downsampling al bucket destino (ya cuantizado por el servicio — ver destBucket).
     * V11: el bucle corre hasta que el lado decodificado sea ≤ target — nunca para por encima del
     * techo.
     */
    private fun decodeSampled(bytes: ByteArray, target: Int): android.graphics.Bitmap? {
        val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
        android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        var sample = 1
        val maxSide = maxOf(bounds.outWidth, bounds.outHeight)
        while (maxSide / sample > target) sample *= 2
        return android.graphics.BitmapFactory.decodeByteArray(
                bytes,
                0,
                bytes.size,
                android.graphics.BitmapFactory.Options().apply { inSampleSize = sample }
        )
    }

    /**
     * ADR-0034/0047: `continuous` = la clase de entrega del evento (viaja en la op attach-event,
     * ABI v4) — los continuos se despachan coalescidos latest-wins; los discretos garantizan cada
     * invocación. V14: TODA entrega es un envelope `{v,event,origin,ts,data}` — el handler JS
     * recibe la misma forma que en web. `dataJson` es JSON ya serializado del payload tipado del
     * evento.
     */
    // CESM (ADR-0055): eventos continuos con payload numérico van por
    // región compartida — el envelope lleva {"$cesm":name,"keys":[...]}
    // y JS resuelve los slots. Sin CESM habilitado → mismo JSON de
    // siempre (fallback obligatorio §6.4.10). Región por canal
    // ("ev:<handler>:<event>") creada al primer tick y liberada en destroy.
    @Volatile override var cesmEnabled = false
    private val eventRegions = HashMap<String, Long>()

    private fun cesmRegionFor(key: String, slots: Int): Long {
        eventRegions[key]?.let {
            return it
        }
        val h = bridge.cesmCreateRegion("ev:$key", slots * 8L, true)
        if (h != 0L) {
            eventRegions[key] = h
            android.util.Log.i("ElurCESM", "region ev:$key slots=$slots")
        }
        return h
    }

    private fun callEventHandlerSlots(
            handler: String,
            event: String,
            origin: String,
            keys: Array<String>,
            values: DoubleArray,
            extraJson: String? = null,
            coalesceKey: String? = null
    ) {
        if (cesmEnabled) {
            // Región por (handler, evento, identidad del origen): dos
            // nodos con el mismo handler continuo no pueden compartir
            // slots — se pisarían en memoria compartida (U08).
            val name = "ev:$handler:$event:${coalesceKey ?: handler}"
            val h = cesmRegionFor("$handler:$event:${coalesceKey ?: handler}", values.size)
            if (h != 0L && bridge.cesmWrite(h, values)) {
                val keysJson = keys.joinToString(",") { "\"$it\"" }
                callEventHandler(
                        handler,
                        event,
                        origin,
                        "{\"\$cesm\":\"$name\",\"keys\":[$keysJson]}",
                        true,
                        extraJson,
                        coalesceKey
                )
                return
            }
        }
        val sb = StringBuilder("{")
        for (i in keys.indices) {
            if (i > 0) sb.append(',')
            sb.append('"').append(keys[i]).append("\":").append(values[i])
        }
        sb.append('}')
        callEventHandler(handler, event, origin, sb.toString(), true, extraJson, coalesceKey)
    }

    private fun callEventHandler(
            handler: String,
            event: String,
            origin: String,
            dataJson: String,
            continuous: Boolean,
            extraJson: String? = null,
            coalesceKey: String? = null
    ) {
        // ADR-0054: el contexto del attach (p.ej. {"key"} de una fila
        // template) se mergea en `data` — ambos son objetos JSON.
        val data =
                if (extraJson != null && extraJson.length > 2) {
                    val inner = extraJson.substring(1, extraJson.length - 1)
                    val base = dataJson.substring(0, dataJson.length - 1)
                    if (base.endsWith("{")) "$base$inner}" else "$base,$inner}"
                } else dataJson
        val env =
                "{\"v\":$EVENT_CONTRACT_VERSION_HOST,\"event\":\"$event\",\"origin\":\"$origin\"," +
                        "\"ts\":${android.os.SystemClock.uptimeMillis()},\"data\":$data}"
        // Traza DoD (ElurTrace): hop click→JS. Solo eventos discretos —
        // los continuous inundarían logcat por frame.
        if (ElurTrace.enabled && !continuous) {
            Log.i("ElurTrace", "[trace] click→js event=$event handler=$handler origin=$origin")
        }
        // La clave de coalescencia discrimina por origen (nodo/item):
        // dos fuentes continuas con el mismo handler entregan su último
        // estado cada una, no se descartan entre sí (U08).
        if (continuous) bridge.callHandlerWithStringCoalesced(handler, env, coalesceKey ?: handler)
        else bridge.callHandlerWithString(handler, env)
    }

    private fun attachEvent(
            id: Int,
            event: String,
            handler: String,
            continuous: Boolean = false,
            payload: String? = null
    ) {
        when (event) {
            "press" -> {
                handlers[id] = handler
                pressChannels[id] = InputChannel(handler, continuous, payload)
                val view = views[id]
                if (view != null) {
                    view.isClickable = true
                    view.setOnClickListener {
                        callEventHandler(
                                handler,
                                "press",
                                "user",
                                "{}",
                                continuous,
                                payload,
                                "node:$id"
                        )
                        scheduleFrameCallback()
                    }
                    // R4.7 §1.4: target táctil ≥48dp — el rect puede no
                    // existir todavía (attach antes del layout) → post;
                    // cada op layout sobre el nodo lo recalcula.
                    touchTargets[id] = view
                    view.post { if (!destroyed) ensureMinTouchTarget(view) }
                }
            }
            "action" -> {
                // ADR-0152: handler de acciones a11y — TalkBack invoca
                // la acción declarada (`actions`/`expanded`) y el
                // delegate la despacha aquí con {action:"id"}.
                val view = views[id]
                if (view != null) {
                    val m = a11y(view)
                    m.actionHandler = handler
                    m.actionNodeId = id
                }
            }
            "composition" -> {
                // ADR-0109: el evento de composición comparte el watcher
                // de input (transiciones del SPAN_COMPOSING → start/
                // update/end). Attach sin "input" funciona igual.
                val et = views[id] as? EditText ?: return
                compositionChannels[id] = InputChannel(handler, continuous, payload)
                ensureInputWatcher(id, et)
            }
            "input" -> {
                val slider = views[id] as? android.widget.SeekBar
                if (slider != null) {
                    slider.setOnSeekBarChangeListener(
                            object : android.widget.SeekBar.OnSeekBarChangeListener {
                                override fun onProgressChanged(
                                        sb: android.widget.SeekBar?,
                                        progress: Int,
                                        fromUser: Boolean
                                ) {
                                    val step = sliderStep[id] ?: 1
                                    val minVal = sb?.min ?: 0
                                    val snapped =
                                            if (step > 1) {
                                                val offset = progress - minVal
                                                val q = ((offset + step / 2) / step) * step + minVal
                                                q.coerceIn(minVal, sb?.max ?: q)
                                            } else progress
                                    if (sb != null && snapped != progress) {
                                        sb.progress = snapped
                                        return
                                    }
                                    // V14: la clase de entrega la declara
                                    // el binding (continuous), no el tipo
                                    // de widget — y el origen viaja en el
                                    // envelope (fromUser honesto).
                                    callEventHandler(
                                            handler,
                                            "input",
                                            if (fromUser) "user" else "program",
                                            "{\"text\":\"$snapped\"," +
                                                    "\"progress\":$snapped," +
                                                    "\"composing\":false}",
                                            continuous,
                                            payload,
                                            "node:$id"
                                    )
                                    scheduleFrameCallback()
                                }
                                override fun onStartTrackingTouch(sb: android.widget.SeekBar?) {}
                                override fun onStopTrackingTouch(sb: android.widget.SeekBar?) {}
                            }
                    )
                    return
                }
                val et = views[id] as? EditText ?: return
                inputChannels[id] = InputChannel(handler, continuous, payload)
                ensureInputWatcher(id, et)
            }
            "change" -> {
                val ch = InputChannel(handler, continuous, payload)
                changeChannels[id] = ch
                val sw = views[id] as? android.widget.CompoundButton ?: return
                wireCompoundChange(id, sw, ch)
            }
            "select" -> {
                // ADR-0021/0047: selección de texto → data {start,end}
                (views[id] as? ElurEditText)?.onSelect = { selStart, selEnd ->
                    callEventHandlerSlots(
                            handler,
                            "select",
                            "user",
                            arrayOf("start", "end"),
                            doubleArrayOf(selStart.toDouble(), selEnd.toDouble()),
                            null,
                            "node:$id"
                    )
                    scheduleFrameCallback()
                }
            }
            "focus" -> {
                val v = views[id] ?: return
                val existing = focusHandlers[id]
                focusHandlers[id] = handler to (existing?.second)
                v.setOnFocusChangeListener { _, hasFocus ->
                    val (focusH, blurH) = focusHandlers[id] ?: (null to null)
                    if (hasFocus)
                            focusH?.let {
                                callEventHandler(
                                        it,
                                        "focus",
                                        "user",
                                        "{}",
                                        continuous,
                                        payload,
                                        "node:$id"
                                )
                            }
                    else
                            blurH?.let {
                                callEventHandler(
                                        it,
                                        "blur",
                                        "user",
                                        "{}",
                                        continuous,
                                        payload,
                                        "node:$id"
                                )
                            }
                    scheduleFrameCallback()
                }
            }
            "blur" -> {
                val v = views[id] ?: return
                val existing = focusHandlers[id]
                focusHandlers[id] = (existing?.first) to handler
                v.setOnFocusChangeListener { _, hasFocus ->
                    val (focusH, blurH) = focusHandlers[id] ?: (null to null)
                    if (hasFocus)
                            focusH?.let {
                                callEventHandler(
                                        it,
                                        "focus",
                                        "user",
                                        "{}",
                                        continuous,
                                        payload,
                                        "node:$id"
                                )
                            }
                    else
                            blurH?.let {
                                callEventHandler(
                                        it,
                                        "blur",
                                        "user",
                                        "{}",
                                        continuous,
                                        payload,
                                        "node:$id"
                                )
                            }
                    scheduleFrameCallback()
                }
            }
            "scroll" -> {
                // ADR-0033: registro por nodo; el ScrollView despacha
                // {y, vh} lógicas desde su OnScrollChangedListener.
                // Reporte inmediato = primer viewport (vh>0 expande la
                // ventana virtual).
                scrollHandlers[id] = handler
                // ADR-0054: si el nodo aloja una lista nativa, el
                // RecyclerView reporta el mismo payload {y,vh}.
                val lv = nativeLists[id]
                if (lv != null) {
                    wireListScroll(id, lv)
                    return
                }
                val sv = views[id]
                if (sv is ElurScrollView && sv.height > 0) {
                    val d = sv.context.resources.displayMetrics.density
                    callEventHandlerSlots(
                            handler,
                            "scroll",
                            "user",
                            arrayOf("y", "x", "vh", "vw", "ch", "cw"),
                            doubleArrayOf(
                                    (sv.scrollY / d).toDouble(),
                                    (sv.scrollX / d).toDouble(),
                                    (sv.height / d).toDouble(),
                                    (sv.width / d).toDouble(),
                                    (sv.contentHeightPx() / d).toDouble(),
                                    (sv.contentWidthPx() / d).toDouble(),
                            ),
                            "{\"node\":$id}",
                            "scroll:$id"
                    )
                } else if (sv is ElurHorizontalScrollView && sv.width > 0) {
                    val d = sv.context.resources.displayMetrics.density
                    callEventHandlerSlots(
                            handler,
                            "scroll",
                            "user",
                            arrayOf("y", "x", "vh", "vw", "ch", "cw"),
                            doubleArrayOf(
                                    (sv.scrollY / d).toDouble(),
                                    (sv.scrollX / d).toDouble(),
                                    (sv.height / d).toDouble(),
                                    (sv.width / d).toDouble(),
                                    (sv.contentHeightPx() / d).toDouble(),
                                    (sv.contentWidthPx() / d).toDouble(),
                            ),
                            "{\"node\":$id}",
                            "scroll:$id"
                    )
                }
            }
            "refresh" -> {
                val ch = InputChannel(handler, continuous, payload)
                refreshChannels[id] = ch
                wireRefreshTarget(id)
            }
            "swipeAction" -> {
                val ch = InputChannel(handler, continuous, payload)
                swipeActionChannels[id] = ch
                wireSwipeActionTarget(id)
            }
            "endReached" -> {
                // Sintetizado por el reconciler sobre `scroll`.
            }
            "longPress", "pan", "hover", "pointer", "contextMenu", "contextmenu", "pinch" -> {
                val view = views[id] ?: return
                val g = gestures.getOrPut(id) { NodeGestures(id, view) }
                val ch = InputChannel(handler, continuous, payload)
                when (event) {
                    "longPress" -> g.longPress = ch
                    "pan" -> g.pan = ch
                    "hover" -> g.hover = ch
                    "pointer" -> g.pointer = ch
                    "pinch" -> g.pinch = ch
                    else -> g.contextMenu = ch
                }
                g.install()
            }
            "key" -> {
                val view = views[id] ?: return
                keyChannels[id] = InputChannel(handler, continuous, payload)
                // La tecla llega con el foco — el nodo lo reclama (paridad Linux). No consume:
                // la navegación DPAD/Enter nativa sigue (paridad web, sin preventDefault).
                view.isFocusable = true
                view.setOnKeyListener { _, _, ev ->
                    val ch = keyChannels[id]
                    if (ch != null && ev.action == android.view.KeyEvent.ACTION_DOWN) {
                        domKeyName(ev)?.let { name ->
                            callEventHandler(
                                    ch.handler,
                                    "key",
                                    "user",
                                    keyEventJson(name, ev),
                                    ch.continuous,
                                    ch.payload,
                                    "node:$id"
                            )
                            scheduleFrameCallback()
                        }
                    }
                    false
                }
            }
            "submit" -> {
                // ADR-0179: acción del IME (la etiqueta la fija `enterkey`) o Enter físico.
                // false = la acción nativa sigue (DONE cierra el teclado, NEXT avanza el foco).
                val et = views[id] as? EditText ?: return
                val ch = InputChannel(handler, continuous, payload)
                et.setOnEditorActionListener { tv, actionId, ev ->
                    val imeAction = actionId != android.view.inputmethod.EditorInfo.IME_NULL
                    val enterDown =
                            ev != null &&
                                    ev.action == android.view.KeyEvent.ACTION_DOWN &&
                                    (ev.keyCode == android.view.KeyEvent.KEYCODE_ENTER ||
                                            ev.keyCode ==
                                                    android.view.KeyEvent.KEYCODE_NUMPAD_ENTER)
                    val composing =
                            (tv.text as? android.text.Spannable)?.let {
                                android.view.inputmethod.BaseInputConnection.getComposingSpanStart(
                                        it
                                ) >= 0
                            }
                                    ?: false
                    if ((imeAction || enterDown) && !composing) {
                        callEventHandler(
                                ch.handler,
                                "submit",
                                "user",
                                "{\"text\":${JSONObject.quote(tv.text.toString())}}",
                                ch.continuous,
                                ch.payload,
                                "node:$id"
                        )
                        scheduleFrameCallback()
                    }
                    false
                }
            }
            "shortcut" -> {
                // El reconciler deja el combo canónico en el payload (src/ir/shortcut.ts).
                val combo =
                        payload?.let {
                            runCatching { JSONObject(it).optString("combo") }.getOrNull()
                        }
                if (combo.isNullOrEmpty()) return
                hotkeys.removeAll { it.id == id }
                hotkeys.add(Hotkey(id, combo, InputChannel(handler, continuous, payload)))
            }
            "load", "error" -> {
                // ADR-0204: la entrega es async — el canal se guarda y
                // imageSettled lo despacha al llegar el bitmap/null.
                imageEvents.getOrPut(id) { mutableMapOf() }[event] =
                        InputChannel(handler, continuous, payload)
            }
            else -> {
                // ADR-0080 §13: evento de platform-view — el attach va
                // a pvHandlers y el emit del factory lo despacha con la
                // clase declarada. En un nodo no-PV sigue cayendo fuera.
                if (pvNodes.contains(id)) {
                    pvHandlers["$id:$event"] = handler to continuous
                }
            }
        }
    }

    /**
     * V14: detach cubre TODO el vocabulario — cada attach guarda una referencia retirable; un
     * detach sin efecto es una fuga (el listener seguiría emitiendo a un handler desconectado).
     * Idempotente: detacher dos veces no lanza.
     */
    /**
     * ADR-0057 (U03) — reset de estado efímero al rebind del pool estructural: el estado es por
     * item, no por holder. Los listeners del item saliente se retiran ANTES de tocar estado — un
     * callback disparado por el propio reset (scrollTo→scroll, setChecked→change, clearFocus→blur,
     * setText→input) no puede llegar al handler viejo; los del item nuevo se re-adjuntan después
     * por attach-event (la igualdad de firmas garantiza que toda key vuelve).
     */
    private fun resetNode(id: Int) {
        val view = views[id] ?: return
        handlers.remove(id)
        view.setOnClickListener(null)
        touchTargets.remove(id)
        releaseTouchTarget(view)
        inputWatchers.remove(id)?.let { w -> (view as? EditText)?.removeTextChangedListener(w) }
        inputChannels.remove(id)
        compositionChannels.remove(id)
        pendingProgramValues.remove(id)
        (view as? android.widget.SeekBar)?.setOnSeekBarChangeListener(null)
        (view as? android.widget.CompoundButton)?.setOnCheckedChangeListener(null)
        (view as? ElurEditText)?.onSelect = null
        view.setOnFocusChangeListener(null)
        focusHandlers.remove(id)
        scrollHandlers.remove(id)
        gestures.remove(id)?.uninstall()
        keyChannels.remove(id)
        view.setOnKeyListener(null)
        (view as? EditText)?.setOnEditorActionListener(null)
        hotkeys.removeAll { it.id == id }
        view.clearFocus()
        view.isPressed = false
        view.isSelected = false
        view.isActivated = false
        view.jumpDrawablesToCurrentState()
        view.clearAnimation()
        view.animate().cancel()
        if (view.scrollX != 0 || view.scrollY != 0) view.scrollTo(0, 0)
        (view as? EditText)?.let {
            it.setText("")
            it.setSelection(0)
        }
        (view as? android.widget.CompoundButton)?.isChecked = false
        // ADR-0147: spans/texto fuente son estado del item — un holder
        // reciclado no puede heredar los del item saliente.
        textSpans.remove(id)
        textRaw.remove(id)
        readOnlyKeyListeners.remove(id)
        imageEvents.remove(id)?.clear()
        imageFallback.remove(id)
        sliderStep.remove(id)
        imageUsingFallback.remove(id)
        (view as? TextView)?.movementMethod = null
    }

    /**
     * ADR-0109 — watcher compartido del EditText: reporta `input` al canal input y `composition`
     * (start/update/end) al canal composition — ambos leídos al disparar para attach/detach
     * independiente. Además drena pendingProgramValues al fin de la composición.
     */
    private fun ensureInputWatcher(id: Int, et: EditText) {
        if (inputWatchers.containsKey(id)) return
        val watcher =
                object : android.text.TextWatcher {
                    var wasComposing = false
                    override fun beforeTextChanged(
                            s: CharSequence?,
                            start: Int,
                            count: Int,
                            after: Int
                    ) {}
                    override fun onTextChanged(
                            s: CharSequence?,
                            start: Int,
                            before: Int,
                            count: Int
                    ) {}
                    override fun afterTextChanged(s: android.text.Editable?) {
                        val value = s?.toString() ?: ""
                        // Composición IME en curso: spans con SPAN_COMPOSING
                        // marcan el tramo provisional (dato no confirmado).
                        val composing =
                                s != null &&
                                        android.view.inputmethod.BaseInputConnection
                                                .getComposingSpanStart(s) >= 0
                        val comp = compositionChannels[id]
                        if (comp != null) {
                            val phase =
                                    if (composing && !wasComposing) "start"
                                    else if (composing) "update"
                                    else if (wasComposing) "end" else null
                            if (phase != null) {
                                callEventHandler(
                                        comp.handler,
                                        "composition",
                                        "user",
                                        "{\"phase\":\"$phase\"," +
                                                "\"text\":${org.json.JSONObject.quote(value)}}",
                                        comp.continuous,
                                        comp.payload,
                                        "node:$id"
                                )
                            }
                        }
                        val input = inputChannels[id]
                        if (input != null) {
                            // Origen honesto (V14): updateProps marca el tag
                            // "elur-program" durante setText.
                            val origin = if (et.tag == "elur-program") "program" else "user"
                            callEventHandler(
                                    input.handler,
                                    "input",
                                    origin,
                                    "{\"text\":${org.json.JSONObject.quote(value)}," +
                                            "\"composing\":$composing}",
                                    input.continuous,
                                    input.payload,
                                    "node:$id"
                            )
                        }
                        if (!composing) {
                            // ADR-0109 §2: escritura `value` diferida durante
                            // composición — última gana, se aplica al commit.
                            val pending = pendingProgramValues.remove(id)
                            if (pending != null) {
                                val prevTag = et.tag
                                et.tag = "elur-program"
                                et.post {
                                    et.setText(pending)
                                    et.tag = prevTag
                                }
                            }
                        }
                        wasComposing = composing
                        scheduleFrameCallback()
                    }
                }
        inputWatchers[id] = watcher
        et.addTextChangedListener(watcher)
    }

    private fun detachEvent(id: Int, event: String) {
        when (event) {
            "press" -> {
                handlers.remove(id)
                pressChannels.remove(id)
                views[id]?.let {
                    it.setOnClickListener(null)
                    // R4.7: la zona táctil expandida no sobrevive al handler.
                    touchTargets.remove(id)
                    releaseTouchTarget(it)
                }
            }
            "input" -> {
                inputChannels.remove(id)
                // El watcher es compartido con "composition" (ADR-0109):
                // solo se retira cuando ningún canal queda registrado.
                if (!compositionChannels.containsKey(id)) {
                    inputWatchers.remove(id)?.let { w ->
                        (views[id] as? EditText)?.removeTextChangedListener(w)
                    }
                }
                (views[id] as? android.widget.SeekBar)?.setOnSeekBarChangeListener(null)
            }
            "composition" -> {
                compositionChannels.remove(id)
                if (!inputChannels.containsKey(id)) {
                    inputWatchers.remove(id)?.let { w ->
                        (views[id] as? EditText)?.removeTextChangedListener(w)
                    }
                }
            }
            "change" -> {
                changeChannels.remove(id)
                (views[id] as? android.widget.CompoundButton)?.setOnCheckedChangeListener(null)
            }
            "select" -> (views[id] as? ElurEditText)?.onSelect = null
            "focus", "blur" -> {
                val pair = focusHandlers[id]
                if (pair != null) {
                    val next = if (event == "focus") null to pair.second else pair.first to null
                    if (next.first == null && next.second == null) {
                        focusHandlers.remove(id)
                        views[id]?.setOnFocusChangeListener(null)
                    } else focusHandlers[id] = next
                }
            }
            "scroll" -> {
                scrollHandlers.remove(id)
                nativeLists[id]?.onScrollReport = null
            }
            "refresh" -> {
                refreshChannels.remove(id)
                nativeLists[id]?.onRefreshTrigger = null
                (views[id] as? ElurScrollView)?.onRefreshTrigger = null
            }
            "swipeAction" -> {
                swipeActionChannels.remove(id)
                nativeLists[id]?.onSwipeAction = null
            }
            "endReached" -> {}
            "longPress", "pan", "hover", "pointer", "contextMenu", "contextmenu", "pinch" -> {
                val g = gestures[id] ?: return
                when (event) {
                    "longPress" -> g.longPress = null
                    "pan" -> g.pan = null
                    "hover" -> g.hover = null
                    "pointer" -> g.pointer = null
                    "pinch" -> g.pinch = null
                    else -> g.contextMenu = null
                }
                if (g.isEmpty()) {
                    g.uninstall()
                    gestures.remove(id)
                } else g.install()
            }
            "key" -> {
                keyChannels.remove(id)
                views[id]?.setOnKeyListener(null)
            }
            "submit" -> (views[id] as? EditText)?.setOnEditorActionListener(null)
            "shortcut" -> hotkeys.removeAll { it.id == id }
            "load", "error" -> {
                val map = imageEvents[id] ?: return
                map.remove(event)
                if (map.isEmpty()) imageEvents.remove(id)
            }
            // ADR-0087 §scroll — el detach del canal UI corre cuando el
            // nodo lista muere (deleteNode → remove de nativeLists).
            else -> {
                // ADR-0080 §13: evento de platform-view — el detach
                // retira el registro; el emit siguiente no encuentra
                // handler y descarta (idempotente).
                pvHandlers.remove("$id:$event")
            }
        }
    }

    /**
     * U08: cablea el reporte de scroll del RecyclerView al handler registrado para el nodo. Llamado
     * desde attachEvent "scroll" y desde setListTemplate — el attach puede llegar ANTES de que la
     * lista exista en `nativeLists` (sin reconexión el feed quedaba muerto).
     */
    private fun wireCompoundChange(
            id: Int,
            sw: android.widget.CompoundButton,
            ch: InputChannel
    ) {
        sw.setOnCheckedChangeListener { _, isChecked ->
            callEventHandler(
                    ch.handler,
                    "change",
                    "user",
                    "{\"checked\":$isChecked}",
                    ch.continuous,
                    ch.payload,
                    "node:$id"
            )
            scheduleFrameCallback()
        }
    }

    private fun swapSwitchVariantIfNeeded(
            id: Int,
            oldView: android.widget.CompoundButton,
            variant: String
    ) {
        val wantCheck = variant == "checkbox"
        val wantRadio = variant == "radio"
        val matches =
                (wantCheck && oldView is android.widget.CheckBox) ||
                        (wantRadio && oldView is android.widget.RadioButton) ||
                        (!wantCheck && !wantRadio && oldView is androidx.appcompat.widget.SwitchCompat)
        if (matches) return
        val nw: android.widget.CompoundButton =
                when {
                    wantCheck -> android.widget.CheckBox(oldView.context)
                    wantRadio -> android.widget.RadioButton(oldView.context)
                    else -> androidx.appcompat.widget.SwitchCompat(oldView.context)
                }
        nw.isChecked = oldView.isChecked
        nw.isEnabled = oldView.isEnabled
        nw.visibility = oldView.visibility
        nw.alpha = oldView.alpha
        nw.contentDescription = oldView.contentDescription
        // El update-props puede llegar antes del insert-child del mismo
        // frame → la vista vieja aún no tiene params (setLayoutParams(null)
        // es NPE). El insert posterior le asigna los suyos.
        oldView.layoutParams?.let { nw.layoutParams = it }
        val parent = oldView.parent as? ViewGroup
        if (parent != null) {
            val idx = parent.indexOfChild(oldView)
            parent.removeViewAt(idx)
            parent.addView(nw, idx)
        }
        views[id] = nw
        styleStates[id]?.let { applyStyleOnView(nw, it, id) }
        changeChannels[id]?.let { wireCompoundChange(id, nw, it) }
    }

    private fun swapScrollOrientationIfNeeded(id: Int, oldView: View, horizontal: Boolean) {
        val needSwap =
                (horizontal && oldView is ElurScrollView) ||
                        (!horizontal && oldView is ElurHorizontalScrollView)
        if (!needSwap) return
        val ctx = oldView.context
        val d = ctx.resources.displayMetrics.density
        val newScroller: FrameLayout =
                if (horizontal) {
                    ElurHorizontalScrollView(ctx).apply {
                        isFillViewport = true
                        val cfg = scrollListConfigs[id]
                        if (cfg != null) {
                            pagingEnabled = cfg.paging
                            invertedEnabled = cfg.inverted
                        }
                        onOwnScroll = {
                            val h = scrollHandlers[id]
                            if (h != null) {
                                callEventHandlerSlots(
                                        h,
                                        "scroll",
                                        "user",
                                        arrayOf("y", "x", "vh", "vw", "ch", "cw"),
                                        doubleArrayOf(
                                                (scrollY / d).toDouble(),
                                                (scrollX / d).toDouble(),
                                                (height / d).toDouble(),
                                                (width / d).toDouble(),
                                                (contentHeightPx() / d).toDouble(),
                                                (contentWidthPx() / d).toDouble(),
                                        ),
                                        "{\"node\":$id}",
                                        "scroll:$id"
                                )
                            }
                            scheduleFrameCallback()
                        }
                    }
                } else {
                    createViewOfType("scroll-view", id) as FrameLayout
                }
        oldView.layoutParams?.let { newScroller.layoutParams = it }
        newScroller.visibility = oldView.visibility
        val oldSurface = surfaceGroup(oldView)
        val newSurface = surfaceGroup(newScroller)
        if (oldSurface != null && newSurface != null) {
            while (oldSurface.childCount > 0) {
                val child = oldSurface.getChildAt(0)
                val lp = child.layoutParams
                oldSurface.removeViewAt(0)
                if (lp != null) newSurface.addView(child, lp) else newSurface.addView(child)
            }
        }
        when (newScroller) {
            is ElurScrollView -> newScroller.syncContentExtent()
            is ElurHorizontalScrollView -> newScroller.syncContentExtent()
        }
        val parent = oldView.parent as? ViewGroup
        if (parent != null) {
            val idx = parent.indexOfChild(oldView)
            parent.removeViewAt(idx)
            parent.addView(newScroller, idx)
        }
        views[id] = newScroller
        styleStates[id]?.let { applyStyleOnView(newScroller, it, id) }
        wireRefreshTarget(id)
    }

    private fun wireSwipeActionTarget(id: Int) {
        val ch = swipeActionChannels[id] ?: return
        nativeLists[id]?.onSwipeAction = { itemKey, actionId, direction ->
            val data = "{\"key\":${org.json.JSONObject.quote(itemKey)}," +
                "\"action\":${org.json.JSONObject.quote(actionId)}," +
                "\"actionId\":${org.json.JSONObject.quote(actionId)}," +
                "\"direction\":${org.json.JSONObject.quote(direction)}}"
            callEventHandler(
                    ch.handler,
                    "swipeAction",
                    "user",
                    data,
                    ch.continuous,
                    ch.payload,
                    "node:$id",
            )
        }
    }

    private fun wireRefreshTarget(id: Int) {
        val ch = refreshChannels[id] ?: return
        val fire = {
            callEventHandler(
                    ch.handler,
                    "refresh",
                    "user",
                    "{}",
                    ch.continuous,
                    ch.payload,
                    "node:$id"
            )
            scheduleFrameCallback()
        }
        val lv = nativeLists[id]
        if (lv != null) {
            lv.onRefreshTrigger = fire
            return
        }
        (views[id] as? ElurScrollView)?.onRefreshTrigger = fire
    }

    private fun wireListScroll(id: Int, lv: ElurListView) {
        val handler = scrollHandlers[id] ?: return
        lv.onScrollReport = { y, x, vh, vw, ch, cw ->
            callEventHandlerSlots(
                    handler,
                    "scroll",
                    "user",
                    arrayOf("y", "x", "vh", "vw", "ch", "cw"),
                    doubleArrayOf(
                            y.toDouble(),
                            x.toDouble(),
                            vh.toDouble(),
                            vw.toDouble(),
                            ch.toDouble(),
                            cw.toDouble(),
                    ),
                    "{\"node\":$id}",
                    "scroll:$id"
            )
            scheduleFrameCallback()
        }
    }

    // ── ADR-0054 — lista nativa (cap "native-list") ──────────────────
    // El host posee ventana/recycle/bind a nivel item: recibe la
    // plantilla de fila (IR serializable) + datos y los traduce a un
    // RecyclerView — nunca llegan create-node por fila. Las views de
    // fila viven fuera de `views`; se identifican por pseudo-id
    // negativo (estable por holder) en las rutas compartidas
    // (imágenes, transforms).

    /** Nodos lista materializados como RecyclerView (listId → widget). */
    private val nativeLists = mutableMapOf<Int, ElurListView>()

    /**
     * Declaración de la cap para el bridge JS (versions().caps). El toggle existe para A/B de
     * estrés: `false` antes de init → el reconciler cae al path JS de ventana+pool con el mismo IR.
     */
    @Volatile override var nativeListEnabled = true
    fun supportsNativeList(): Boolean = nativeListEnabled

    /** Cap `skia` (ADR-0123): true si libelur-skia.so cargó — canvas `custom` usa raster Skia. */
    fun supportsSkia(): Boolean = ElurSkiaCanvasView.isAvailable

    /**
     * Cap `skiaTree` (ADR-0194): libelur-skiatree.so presente — la superficie "custom" podría
     * correr este carril (la selección viva es de arranque, MainActivity).
     */
    fun supportsSkiaTree(): Boolean = ElurSkiaTreeRenderer.isAvailable

    /** ADR-0194 — backend que usaría el carril Skia-árbol; hoy solo raster ANativeWindow. */
    fun skiaBackend(): String = if (ElurSkiaTreeRenderer.isAvailable) "raster" else ""

    private fun setListTemplate(id: Int, template: JSONObject, rowHeight: Double) {
        val host = views[id] as? ViewGroup ?: return
        // ADR-0054: si el nodo lista cuelga de un ScrollView, el padre lo
        // mide con alto exacto del viewport — la RecyclerView interna es
        // la scroller real (sin la marca el hijo se mediría wrap-content).
        host.tag = ElurScrollView.NATIVE_LIST_CHILD
        val lv =
                nativeLists.getOrPut(id) {
                    ElurListView(
                                    host.context,
                                    object : ElurListHost {
                                        override fun createRowView(type: String, key: Int) =
                                                createViewOfType(type, key)

                                        override fun applyRowStyles(
                                                view: View,
                                                style: Map<String, Any?>,
                                                pid: Int
                                        ) {
                                            @Suppress("UNCHECKED_CAST")
                                            applyStyleOnView(view, style as Map<String, Any>, pid)
                                        }

                                        override fun applyRowProps(
                                                view: View,
                                                pid: Int,
                                                props: Map<String, Any?>
                                        ) {
                                            @Suppress("UNCHECKED_CAST")
                                            applyPropsOnView(pid, view, props as Map<String, Any>)
                                        }

                                        override fun loadRowImage(
                                                view: android.widget.ImageView,
                                                src: String
                                        ) = loadImage(-System.identityHashCode(view), view, src)

                                        override fun dispatchRowEvent(
                                                handler: String,
                                                event: String,
                                                keyJson: String,
                                                continuous: Boolean,
                                                itemKey: String,
                                                origin: String
                                        ) {
                                            callEventHandler(
                                                    handler,
                                                    event,
                                                    origin,
                                                    "{}",
                                                    continuous,
                                                    keyJson,
                                                    "row:$itemKey"
                                            )
                                            scheduleFrameCallback()
                                        }

                                        override fun scheduleFrame() = scheduleFrameCallback()
                                    }
                            )
                            .also {
                                host.addView(
                                        it,
                                        FrameLayout.LayoutParams(
                                                FrameLayout.LayoutParams.MATCH_PARENT,
                                                FrameLayout.LayoutParams.MATCH_PARENT
                                        )
                                )
                                // Evidencia de carril A/B (U14): el path
                                // nativo solo se prueba por attach real —
                                // el intent -e nativeList declara, esto prueba.
                                Log.i("ElurRenderer", "[natlist] attach id=$id")
                            }
                }
        lv.setTemplate(template, rowHeight)
        scrollListConfigs[id]?.let { cfg ->
            lv.applyListConfig(cfg.horizontal, cfg.inverted, cfg.columns, cfg.paging)
            lv.setRefreshing(cfg.refreshing)
            cfg.scrollLeft?.let { lv.scrollToLogicalX(it) }
        }
        wireListScroll(id, lv)
        wireRefreshTarget(id)
        // ADR-0087 §scroll — feed directo al contexto UI: el offset del
        // RecyclerView alimenta "__scroll_<id>" sin tocar el JsThread.
        // Si ningún scroll-worklet lo suscribe es un map-set barato.
        lv.uiScrollReport = { y -> ElurUiWorklet.setSignalNow("__scroll_" + id, y.toDouble()) }
        // ADR-0087 §bind — row-worklets kind:"bind" evalúan dentro del
        // onBindViewHolder; el gate interno por lista lo hace no-op sin specs.
        lv.uiBindRow = { v, pos -> ElurUiWorklet.bindRow(id, v, pos) }
    }

    private fun setListItems(id: Int, items: JSONArray) {
        nativeLists[id]?.setItems(items)
    }

    private fun listSplice(id: Int, index: Int, removeCount: Int, items: JSONArray) {
        nativeLists[id]?.splice(index, removeCount, items)
    }

    private fun listUpdate(id: Int, key: String, fields: JSONObject, removed: JSONArray) {
        nativeLists[id]?.updateItem(key, fields, removed)
    }

    private fun listMove(id: Int, from: Int, to: Int) {
        nativeLists[id]?.move(from, to)
    }

    /**
     * Views retenidas por exit-spec en remove-child que nunca recibieron su delete-node en el batch
     * (pool/detach) → removerlas sin animar.
     */
    private fun sweepPendingExitDetach() {
        if (pendingExitDetach.isEmpty()) return
        for (id in pendingExitDetach) {
            val v = views[id] ?: continue
            if (ElurTrace.enabled) Log.i("ElurTrace", "[exit] sweep removes id=$id")
            if (exitOverlayViews.remove(v)) container.overlay.remove(v)
            else (v.parent as? ViewGroup)?.removeView(v)
        }
        pendingExitDetach.clear()
    }

    private fun deleteNode(id: Int) {
        val view = views[id]
        // ADR-0002: destroy libera el nodo (detach no) — el árbol Yoga
        // C++ hace YGNodeFree en su propio mirror del stream de ops.
        pendingExitDetach.remove(id)

        if (view != null && view !== container) {
            // ADR-0023: exit animation — el View se remueve al terminar
            // (deferred); el id sale del mapa YA (el nodo murió en el IR).
            // La vista llegó aquí aún attachada si removeChild la retuvo.
            val exit = exitSpecs.remove(id)
            if (exit != null) {
                playExitAnimation(view, exit)
            } else if (!insideExitOverlay(view)) {
                // Dentro de un overlay de salida no se remueve nada: la
                // raíz retenida se lleva el subárbol entero al terminar
                // su animación (el texto no debe desaparecer antes que
                // el fondo del chip).
                (view.parent as? ViewGroup)?.removeView(view)
            }
        }

        // V13: toda referencia por nodo se purga — listeners, watchers,
        // medidas y scroll handlers no sobreviven al delete (un mapa que
        // solo crece retiene el View y re-emite sobre un id muerto).
        inputWatchers.remove(id)?.let { w -> (view as? EditText)?.removeTextChangedListener(w) }
        views.remove(id)
        a11yMeta.remove(view)
        handlers.remove(id)
        pressChannels.remove(id)
        pvNodes.remove(id)
        pvHandlers.keys.removeAll { it.startsWith("$id:") }
        focusHandlers.remove(id)
        scrollHandlers.remove(id)
        gestures.remove(id)?.uninstall()
        keyChannels.remove(id)
        hotkeys.removeAll { it.id == id }
        scrollSettle.remove(id)?.let { mainHandler.removeCallbacks(it) }
        stickyThresholdPx.remove(id)
        textTransforms.remove(id)
        textSpans.remove(id)
        textRaw.remove(id)
        readOnlyKeyListeners.remove(id)
        imageEvents.remove(id)
        imageFallback.remove(id)
        sliderStep.remove(id)
        imageUsingFallback.remove(id)
        styleStates.remove(id)
        stateStyles.remove(id)
        // ADR-0122: estado del delegado de layout del nodo muerto.
        customLayoutNodes.remove(id)
        customLayoutParams.remove(id)
        childOrder.remove(id)
        childOrder.values.forEach { it.remove(id) }
        absorbedByButton.remove(id)
        absorbedByButton.entries.removeAll { it.value == id }
        pendingZero.remove(id)
        measuredIds.remove(id)
        lastMeasures.remove(id)
        measureCache.remove(id)
        // R4.7: el rect expandido en el padre no sobrevive al nodo — un
        // delegate con vista muerta interceptaría toques de hermanos.
        touchTargets.remove(id)
        if (view != null) releaseTouchTarget(view)
        // ADR-0054: la lista nativa muere con su nodo — el RecyclerView
        // (hijo del contenedor) sale con la vista; la entrada se libera.
        // U17: los waiters de imagen de sus holders (pseudo-ids, fuera de
        // `views`) se purgan por identidad de vista — antes quedaban
        // colgados hasta que el fetch terminara.
        val deadList = nativeLists.remove(id)
        if (deadList != null) {
            // Canal UI de scroll muerto con el nodo — un reporte tardío
            // a una señal sin subs es no-op, pero el detach es gratis.
            deadList.uiScrollReport = null
            deadList.uiBindRow = null
            // ADR-0121: los árboles Yoga de los holders mueren con la lista.
            deadList.release()
            imageService.removeViews(deadList.collectImageViews())
        }
        // V11: si el nodo esperaba una imagen, su waiter sale YA — no
        // retener el View hasta que el fetch termine.
        if (view is android.widget.ImageView) imageService.removeView(view)
    }

    /**
     * Exit animation (ADR-0023): anima a los valores del último keyframe y remueve la view al
     * terminar (equivalente a fill:forwards).
     */
    private fun playExitAnimation(view: View, spec: org.json.JSONObject) {
        val t0 = android.os.SystemClock.uptimeMillis()
        if (ElurTrace.enabled)
                Log.i(
                        "ElurTrace",
                        "[exit] play id attached=${view.isAttachedToWindow} parent=${view.parent != null}"
                )
        val keyframes = spec.optJSONArray("keyframes")
        val last = keyframes?.optJSONObject(keyframes.length() - 1)
        val anim = view.animate()
        val density = view.resources.displayMetrics.density
        fun px(v: Any?): Float? =
                when (v) {
                    is Number -> v.toFloat() * density
                    is String -> v.removeSuffix("px").toFloatOrNull()?.times(density)
                    else -> null
                }
        last?.let { l ->
            px(l.opt("translationX"))?.let { anim.translationX(it) }
            px(l.opt("translationY"))?.let { anim.translationY(it) }
            l.optDouble("scaleX", Double.NaN).takeIf { !it.isNaN() }?.let {
                anim.scaleX(it.toFloat())
            }
            l.optDouble("scaleY", Double.NaN).takeIf { !it.isNaN() }?.let {
                anim.scaleY(it.toFloat())
            }
            l.optDouble("opacity", Double.NaN).takeIf { !it.isNaN() }?.let {
                anim.alpha(it.toFloat())
            }
            l.optDouble("rotation", Double.NaN).takeIf { !it.isNaN() }?.let {
                anim.rotation(it.toFloat())
            }
        }
        anim.setDuration(spec.optLong("duration", 200))
                .setStartDelay(spec.optLong("delay", 0))
                .withEndAction {
                    if (ElurTrace.enabled)
                            Log.i(
                                    "ElurTrace",
                                    "[exit] endAction after=${android.os.SystemClock.uptimeMillis() - t0}ms"
                            )
                    if (exitOverlayViews.remove(view)) container.overlay.remove(view)
                    else (view.parent as? ViewGroup)?.removeView(view)
                }
                .start()
    }

    private fun surfaceGroup(view: View?): ViewGroup? =
            when (view) {
                is ElurScrollView -> view.contentView
                is ElurHorizontalScrollView -> view.contentView
                is ViewGroup -> view
                else -> null
            }

    private fun removeChild(parentId: Int, childId: Int) {
        // parentId 0 = container (mismo alias que insertChild).
        val parent = if (parentId == 0) container else views[parentId]
        val group = surfaceGroup(parent)
        val child = views[childId]

        // Hijo absorbido: nunca montó vista — se des-absorbe, el label queda
        // vacío y el padre re-mide (el rect del label viejo queda stale).
        if (absorbedByButton.remove(childId) != null) {
            (parent as? Button)?.text = ""
            requestRemeasure(intArrayOf(parentId))
            return
        }
        childOrder[parentId]?.remove(childId)

        if (group != null && child != null) {
            // ADR-0023: un hijo con exit-spec pasa al ViewOverlay del
            // container — si quedara en su padre, el re-layout sin el nodo
            // muerto colapsa los bounds del padre y clipChildren oculta la
            // animación. El overlay no es un child normal: no entra en
            // childCount ni se confunde con la top-screen de nav-*. La
            // view conserva su rect absoluto de pantalla hasta que
            // delete-node la anime y remueva. Si el delete nunca llega
            // (pool/detach real) el barrido de fin de batch la remueve.
            if (exitSpecs.containsKey(childId)) {
                pendingExitDetach.add(childId)
                val src = IntArray(2)
                val dst = IntArray(2)
                child.getLocationOnScreen(src)
                container.getLocationOnScreen(dst)
                val l = src[0] - dst[0]
                val t = src[1] - dst[1]
                // add() hace removeView interno — layout() después del
                // add o los bounds calculados se pierden.
                container.overlay.add(child)
                child.layout(l, t, l + child.width, t + child.height)
                exitOverlayViews.add(child)
                if (ElurTrace.enabled)
                        Log.i("ElurTrace", "[exit] overlay child=$childId parent=$parentId")
            } else {
                group.removeView(child)
            }
            when (parent) {
                is ElurScrollView -> parent.syncContentExtent()
                is ElurHorizontalScrollView -> parent.syncContentExtent()
            }
            // ADR-0013 parallax: detach del screen saliente (sigue vivo
            // en views) — la op nav-* de este frame lo re-añade como
            // overlay para animarlo fuera.
            if (parent === container) detachedScreen = child
            if (parent is ElurShellView) syncSystemBars(parent)
        }
    }

    /** Hijo removido con exit-spec pendiente de delete-node (ver removeChild). */
    private val pendingExitDetach = mutableSetOf<Int>()

    /**
     * ADR-0150: umbral sticky por nodo en px físicos. La resolución del ElurScrollView ancestro se
     * hace al aplicar la prop y en cada applyLayout — la prop puede llegar antes de que la vista
     * esté attachada (ops create/update preceden a insert-child).
     */
    private val stickyThresholdPx = mutableMapOf<Int, Float>()

    private fun scrollAncestorOf(view: View): ElurScrollView? {
        var n = view.parent
        while (n != null && n !is ElurScrollView) n = (n as? View)?.parent
        return n as? ElurScrollView
    }

    private fun wireSticky(id: Int) {
        val thr = stickyThresholdPx[id] ?: return
        val v = views[id] ?: return
        scrollAncestorOf(v)?.let { sv ->
            sv.stickyViews[v] = thr
            sv.applySticky()
        }
    }

    private fun unwireSticky(id: Int) {
        val v = views[id] ?: return
        scrollAncestorOf(v)?.stickyViews?.remove(v)
        v.translationY = 0f
        v.translationZ = 0f
    }

    /** Views reparenteadas al ViewOverlay del container para su exit anim. */
    private val exitOverlayViews = mutableSetOf<View>()

    /** `true` si `v` cuelga de una raíz retenida en el overlay de salida. */
    private fun insideExitOverlay(v: View): Boolean {
        var p = v.parent
        while (p is View) {
            if (exitOverlayViews.contains(p)) return true
            p = p.parent
        }
        return false
    }

    private fun moveChild(parentId: Int, childId: Int, index: Int) {
        // parentId 0 = container (mismo alias que insertChild).
        val parent = if (parentId == 0) container else views[parentId]
        val child = views[childId]

        childOrder[parentId]?.let { order ->
            order.remove(childId)
            order.add(minOf(index, order.size), childId)
        }
        // View tree: remove and re-add at new index
        val group = surfaceGroup(parent)
        if (group != null && child != null) {
            group.removeView(child)
            group.addView(child, minOf(index, group.childCount))
        }
    }

    // OP_LAYOUT (17): posición absoluta calculada por el árbol Yoga C++
    // (hilo JS). x,y son relativos al padre → LayoutParams margins.
    // ADR-0120: los coords viajan en unidades lógicas (px/density) —
    // el árbol corre en lógico y Yoga redondea al grid de px vía
    // PointScaleFactor; aquí se convierte al px físico del widget.
    private fun applyLayout(id: Int, x: Float, y: Float, w: Float, h: Float) {
        val view = views[id] ?: return
        if (view === container) return

        val density = container.resources.displayMetrics.density
        val l = Math.round(x * density)
        val t = Math.round(y * density)
        val wp = Math.round(w * density)
        val hp = Math.round(h * density)

        val parent = view.parent
        val hostScroller = (parent as? View)?.parent
        if (view.tag === ElurScrollView.NATIVE_LIST_CHILD &&
                (hostScroller is ElurScrollView || hostScroller is ElurHorizontalScrollView)) {
            val lp =
                    view.layoutParams as? FrameLayout.LayoutParams
                            ?: FrameLayout.LayoutParams(
                                    FrameLayout.LayoutParams.MATCH_PARENT,
                                    FrameLayout.LayoutParams.MATCH_PARENT,
                            )
            lp.width = FrameLayout.LayoutParams.MATCH_PARENT
            lp.height = FrameLayout.LayoutParams.MATCH_PARENT
            lp.leftMargin = 0
            lp.topMargin = 0
            view.layoutParams = lp
        } else {
            val params =
                    view.layoutParams as? FrameLayout.LayoutParams
                            ?: FrameLayout.LayoutParams(wp, hp)
            params.width = wp
            params.height = hp
            params.leftMargin = l
            params.topMargin = t
            // U17/ADR-0071: la gravedad default de FrameLayout es TOP|START —
            // con dir=rtl (layoutDirection RTL en el padre) el "start" se
            // vuelve la derecha y todos los hijos se anclan superpuestos al
            // margen. Yoga ya resolvió posiciones absolutas: la gravedad
            // debe ser LEFT fija para que leftMargin/topMargin sean literales.
            params.gravity = android.view.Gravity.TOP or android.view.Gravity.LEFT
            view.layoutParams = params
            when (hostScroller) {
                is ElurScrollView -> hostScroller.syncContentExtent()
                is ElurHorizontalScrollView -> hostScroller.syncContentExtent()
            }
        }
        if (ElurTrace.enabled) {
            Log.i("ElurTrace", "[trace] layout id=$id x=$x y=$y w=$w h=$h px=$l,$t,$wp,$hp")
        }
        // R4.7: la vista con press puede haber cambiado de bounds — el
        // rect del TouchDelegate se recalcula cuando el layout aterriza.
        touchTargets[id]?.let { t -> t.post { if (!destroyed) ensureMinTouchTarget(t) } }
        // ADR-0150: el ancestro scroll puede no existir cuando llegó la
        // prop — cada layout reintenta el wiring (idempotente).
        if (stickyThresholdPx.containsKey(id)) wireSticky(id)
    }
}

/**
 * R4.5 — claves de style que cambian la medida de una hoja de texto (espejo de StyleKey
 * tipográficas en src/ir/schema.ts). Un update-style que las toca marca la hoja para re-medida;
 * color/fondo no miden.
 */
/**
 * Display List ABI esperado por el decoder binario (src/transport/format.ts DL_ABI_VERSION).
 * Mismatch → require() falla ruidoso — nunca parseo de un formato distinto (R7.3).
 */
internal const val DL_ABI_VERSION = 11 // ADR-0165: transition lleva str32 JSON en custom

/**
 * V11 — presupuestos del pipeline de imágenes: cola de trabajo acotada (rechazo → inFlight
 * liberado, retry en el próximo loadImage), bytes comprimidos máximos por fetch (un PNG gigante no
 * agota el heap) y lado decodificado máximo cuando no hay bounds de destino todavía.
 */
private const val MAX_IMAGE_QUEUE = 64
private const val MAX_IMAGE_BYTES = ElurImageService.MAX_IMAGE_BYTES

/**
 * R4.4 — base del rango de seqs de frames de layout internos del host (resize de viewport — ver
 * elurYoga.cpp): los requests del renderer van 1..HOST_LAYOUT_SEQ_BASE-1; ids ≥ base siempre
 * aplican (no son respuesta a ningún request).
 */
private const val HOST_LAYOUT_SEQ_BASE = 1_000_000
/**
 * ADR-0152: base de ids de acciones a11y custom (`actions`) — por encima de los ACTION_* de
 * sistema, estable por nodo y reasignable.
 */
private const val A11Y_ACTION_BASE = 0x0E000000

/**
 * Espejo host de `EVENT_CONTRACT_VERSION` (src/events.ts) — mismo bump (ADR-0179: payloads de
 * hover/longPress/pan/submit/shortcut). Si difiere del lado JS, parseEnvelope descarta el evento
 * host→JS en silencio.
 */
private const val EVENT_CONTRACT_VERSION_HOST = 5

/**
 * ADR-0159/0179 — tecla Android → vocabulario DOM `KeyboardEvent.key`. Imprimibles: el carácter con
 * shift/capslock aplicados y sin ctrl/alt/meta (Ctrl+S → "s", igual que en web). null = tecla sin
 * nombre DOM (no se emite).
 */
internal fun domKeyName(ev: android.view.KeyEvent): String? {
    val k = ev.keyCode
    namedKey(k)?.let {
        return it
    }
    val strip =
            android.view.KeyEvent.META_CTRL_MASK or
                    android.view.KeyEvent.META_ALT_MASK or
                    android.view.KeyEvent.META_META_MASK
    val ch = ev.getUnicodeChar(ev.metaState and strip.inv())
    if (ch == 0 || (ch and android.view.KeyCharacterMap.COMBINING_ACCENT) != 0) return null
    return String(Character.toChars(ch))
}

/** Nombre DOM de las teclas no imprimibles (keycode Android). */
internal fun namedKey(k: Int): String? {
    if (k in android.view.KeyEvent.KEYCODE_F1..android.view.KeyEvent.KEYCODE_F12) {
        return "F" + (k - android.view.KeyEvent.KEYCODE_F1 + 1)
    }
    return when (k) {
        android.view.KeyEvent.KEYCODE_ENTER, android.view.KeyEvent.KEYCODE_NUMPAD_ENTER -> "Enter"
        android.view.KeyEvent.KEYCODE_ESCAPE -> "Escape"
        android.view.KeyEvent.KEYCODE_DEL -> "Backspace"
        android.view.KeyEvent.KEYCODE_FORWARD_DEL -> "Delete"
        android.view.KeyEvent.KEYCODE_TAB -> "Tab"
        android.view.KeyEvent.KEYCODE_SPACE -> " "
        android.view.KeyEvent.KEYCODE_DPAD_LEFT -> "ArrowLeft"
        android.view.KeyEvent.KEYCODE_DPAD_RIGHT -> "ArrowRight"
        android.view.KeyEvent.KEYCODE_DPAD_UP -> "ArrowUp"
        android.view.KeyEvent.KEYCODE_DPAD_DOWN -> "ArrowDown"
        android.view.KeyEvent.KEYCODE_MOVE_HOME -> "Home"
        android.view.KeyEvent.KEYCODE_MOVE_END -> "End"
        android.view.KeyEvent.KEYCODE_PAGE_UP -> "PageUp"
        android.view.KeyEvent.KEYCODE_PAGE_DOWN -> "PageDown"
        android.view.KeyEvent.KEYCODE_INSERT -> "Insert"
        android.view.KeyEvent.KEYCODE_CAPS_LOCK -> "CapsLock"
        android.view.KeyEvent.KEYCODE_SHIFT_LEFT, android.view.KeyEvent.KEYCODE_SHIFT_RIGHT ->
                "Shift"
        android.view.KeyEvent.KEYCODE_CTRL_LEFT, android.view.KeyEvent.KEYCODE_CTRL_RIGHT ->
                "Control"
        android.view.KeyEvent.KEYCODE_ALT_LEFT, android.view.KeyEvent.KEYCODE_ALT_RIGHT -> "Alt"
        android.view.KeyEvent.KEYCODE_META_LEFT, android.view.KeyEvent.KEYCODE_META_RIGHT -> "Meta"
        else -> null
    }
}

/** Payload `key` (ADR-0159): {key, ctrl?, alt?, shift?, meta?}. */
internal fun keyEventJson(name: String, ev: android.view.KeyEvent): String =
        keyJson(name, ev.isCtrlPressed, ev.isAltPressed, ev.isShiftPressed, ev.isMetaPressed)

internal fun keyJson(name: String, ctrl: Boolean, alt: Boolean, shift: Boolean, meta: Boolean) =
        buildString {
            append("{\"key\":").append(JSONObject.quote(name))
            if (ctrl) append(",\"ctrl\":true")
            if (alt) append(",\"alt\":true")
            if (shift) append(",\"shift\":true")
            if (meta) append(",\"meta\":true")
            append('}')
        }

// Espejo de src/ir/shortcut.ts (ADR-0179): forma canónica `ctrl+alt+shift+meta+tecla`. El host
// no parsea combos de autor — solo construye esta forma desde la tecla y compara strings.
internal fun keyToken(key: String): String =
        when (key) {
            " " -> "space"
            "+" -> "plus"
            else -> key.lowercase(java.util.Locale.ROOT)
        }

internal fun comboOfKey(key: String, ctrl: Boolean, alt: Boolean, shift: Boolean, meta: Boolean) =
        buildString {
            if (ctrl) append("ctrl+")
            if (alt) append("alt+")
            if (shift) append("shift+")
            if (meta) append("meta+")
            append(keyToken(key))
        }

private val F_KEY = Regex("^f([1-9]|1\\d|2[0-4])$")

internal fun firesWhileEditing(combo: String): Boolean {
    val parts = combo.split("+")
    if (parts.dropLast(1).any { it == "ctrl" || it == "alt" || it == "meta" }) return true
    val key = parts.last()
    return key == "escape" || F_KEY.matches(key)
}

/**
 * R4.7/§1.4 — target táctil mínimo 48dp (guía Android/WCAG). Compartido por el renderer (nodos con
 * `press` vía attach-event) y la lista nativa (ElurListView — sus filas recicladas no pasan por
 * attachEvent): ambos registran la vista interactiva y este helper instala en el padre un
 * TouchDelegate compuesto por host. Los rects se clipean al padre — delegar fuera de los bounds no
 * recibe eventos y podría solapar al hermano equivocado. Estado por View (no por id): la fila
 * reciclada conserva su delegate y un rebind solo refresca el rect. Todo en main.
 */
internal object ElurTouchTargets {
    private const val MIN_TOUCH_DP = 48

    private class CompositeTouchDelegate(private val host: ViewGroup) :
            TouchDelegate(Rect(), host) {
        private val entries = mutableListOf<Pair<Rect, View>>()
        private var current: View? = null

        fun add(rect: Rect, view: View) {
            entries.removeAll { it.second === view }
            entries.add(Rect(rect) to view)
        }

        fun remove(view: View) {
            entries.removeAll { it.second === view }
            if (current === view) current = null
        }

        override fun onTouchEvent(event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    val x = event.x.toInt()
                    val y = event.y.toInt()
                    current = entries.firstOrNull { it.first.contains(x, y) }?.second
                }
                MotionEvent.ACTION_CANCEL -> current = null
            }
            val target = current ?: return false
            // AOSP TouchDelegate centra el punto en la vista delegada —
            // para press el sitio exacto no importa (el hit ya se decidió
            // por el rect expandido) y el centro evita coords negativas.
            event.setLocation(target.width / 2f, target.height / 2f)
            return target.dispatchTouchEvent(event)
        }
    }

    /** view→padre que aloja su delegate — para retirarla en detach/delete. */
    private val hosts = mutableMapOf<View, ViewGroup>()

    /**
     * Registra `view` para expansión en su padre actual. Si la vista ya medía ≥48dp no instala nada
     * (y retira un delegate previo — p.ej. tras relayout). Llamar cuando la vista ya está attachada
     * y medida (post-layout) o el rect queda en 0.
     */
    fun register(view: View) {
        val minPx = (MIN_TOUCH_DP * view.resources.displayMetrics.density).toInt()
        val parent = view.parent as? ViewGroup ?: return
        if (view.width >= minPx && view.height >= minPx) {
            release(view)
            return
        }
        val rect = Rect()
        view.getHitRect(rect)
        rect.inset(-maxOf(0, (minPx - rect.width()) / 2), -maxOf(0, (minPx - rect.height()) / 2))
        rect.left = maxOf(rect.left, 0)
        rect.top = maxOf(rect.top, 0)
        rect.right = minOf(rect.right, parent.width)
        rect.bottom = minOf(rect.bottom, parent.height)
        val comp =
                (parent.touchDelegate as? CompositeTouchDelegate)
                        ?: CompositeTouchDelegate(parent).also { parent.touchDelegate = it }
        comp.add(rect, view)
        hosts[view] = parent
    }

    fun release(view: View) {
        hosts.remove(view)?.let { host ->
            (host.touchDelegate as? CompositeTouchDelegate)?.remove(view)
        }
    }
}

/**
 * R4.7/§1.4 — fontScale E2E. `setTextSize` resuelve sp→px en el set y NO se re-deriva cuando la
 * fontScale de configuración cambia (la Activity declara configChanges — sin recreación el px queda
 * congelado y la re-medida mediría lo mismo). Este mapa guarda el sp declarado por vista
 * (WeakHashMap: las vistas borradas/recicladas se limpian solas) y `reapplyAll` recorre el árbol
 * del container — incluye los RecyclerView de las listas nativas, cuyos hijos no están en `views`.
 * Todo en main.
 */
internal object ElurFontScale {
    private val sp = java.util.WeakHashMap<View, Float>()

    fun set(view: View, spValue: Float) {
        if (view is TextView) sp[view] = spValue
    }

    /** Re-aplica el sp declarado a todo TextView bajo `root` (config con fontScale nueva). */
    fun reapplyAll(root: View) {
        if (sp.isEmpty()) return
        fun walk(v: View) {
            if (v is TextView)
                    sp[v]?.let { ts ->
                        v.textSize = ts
                        // lineSpacingExtra guarda px resueltos (lh × textSize):
                        // con textSize nuevo el add guardado queda obsoleto.
                        (v.getTag(R.id.elur_line_height) as? Float)?.let { lh ->
                            v.setLineSpacing(lh * v.textSize, 0f)
                        }
                    }
            if (v is ViewGroup) {
                for (i in 0 until v.childCount) walk(v.getChildAt(i))
            }
        }
        walk(root)
    }
}

/**
 * R4.4/ADR-0085 — guard monotónico de aplicación de frames host-initiated (id negativo = -seq). Las
 * respuestas aplican FIFO en el mismo orden en que se emitieron: cada una lleva deltas por nodo que
 * NINGÚN frame posterior re-emite — descartar una respuesta "superada" congela rects de por vida
 * (bug observado: botones con width=0 tras remount con requests concurrentes). Solo se descarta un
 * replay/fuera-de-orden (`seq <= lastAppliedSeq`, no debería ocurrir pero defensa). Seqs ≥
 * HOST_LAYOUT_SEQ_BASE son frames internos del host (resize — ver elurYoga.cpp): no responden a
 * ningún request y siempre aplican. Frames positivos = commits JS, no respuestas.
 */
internal fun isStaleLayoutResponse(frameId: Int, lastAppliedSeq: Int): Boolean {
    if (frameId >= 0) return false
    val seq = -frameId
    return seq in 1 until HOST_LAYOUT_SEQ_BASE && seq <= lastAppliedSeq
}

private val BUTTON_TEXT_KEYS =
        setOf(
                "color",
                "fontSize",
                "fontWeight",
                "fontFamily",
                "fontStyle",
                "letterSpacing",
                "textDecoration",
                "lineHeight"
        )

private val LEAF_PADDING_KEYS =
        setOf(
                "padding",
                "paddingTop",
                "paddingRight",
                "paddingBottom",
                "paddingLeft",
                "paddingInline",
                "paddingInlineStart",
                "paddingInlineEnd",
                "paddingBlock",
                "paddingBlockStart",
                "paddingBlockEnd"
        )

private val TEXT_MEASURE_KEYS =
        setOf(
                "fontSize",
                "fontWeight",
                "lineHeight",
                "fontFamily",
                "fontStyle",
                "letterSpacing",
                "textTransform",
                "textAlign",
                "textDecoration"
        )

/**
 * ADR-0024: colores llegan como Number empaquetado o string CSS
 * ("#rgb"/"#rrggbb"/"#aarrggbb"/nombre) — cubre ambos. Compartida por el renderer (estilos) y los
 * backends de `canvas` (draw-list, ADR-0020/0123).
 */
internal fun parseElurColor(value: Any?, fallback: Int): Int {
    return when (value) {
        // Los colores viajan por el wire como f64 (ABI v5): un ARGB
        // opaco (>Int.MAX, p.ej. 0xFF22AA66) llega como Double y
        // Double.toInt() SATURA a 0x7FFFFFFF — blanco 50% alpha. La
        // conversión correcta es Long→Int (trunca los 32 bits bajos).
        is Number -> value.toLong().toInt()
        is String -> {
            val trimmed = value.trim()
            if (trimmed.startsWith("rgba(", ignoreCase = true) ||
                trimmed.startsWith("rgb(", ignoreCase = true)) {
                val inner = trimmed.substringAfter("(").substringBeforeLast(")")
                val parts = inner.split(",")
                if (parts.size >= 3) {
                    val r = parts[0].trim().toFloatOrNull()?.toInt()?.coerceIn(0, 255)
                    val g = parts[1].trim().toFloatOrNull()?.toInt()?.coerceIn(0, 255)
                    val b = parts[2].trim().toFloatOrNull()?.toInt()?.coerceIn(0, 255)
                    val a = if (parts.size >= 4) {
                        ((parts[3].trim().toFloatOrNull() ?: 1f).coerceIn(0f, 1f) * 255f).toInt()
                    } else 255
                    if (r != null && g != null && b != null) {
                        return android.graphics.Color.argb(a, r, g, b)
                    }
                }
            }
            // Color.parseColor solo acepta #RRGGBB / #AARRGGBB — el
            // vocabulario web usa #RGB/#RGBA: expandir a 6/8 dígitos.
            var v = trimmed
            if (v.length == 4 && v[0] == '#') {
                v = "#" + v[1] + v[1] + v[2] + v[2] + v[3] + v[3]
            } else if (v.length == 5 && v[0] == '#') {
                v = "#" + v[1] + v[1] + v[2] + v[2] + v[3] + v[3] + v[4] + v[4]
            }
            try {
                android.graphics.Color.parseColor(v)
            } catch (e: IllegalArgumentException) {
                fallback
            }
        }
        else -> fallback
    }
}

/** ADR-0226 — recorte de esquinas por esquina (`borderTopLeftRadius`…) en
 *  `<image>` cuando los cuatro radios no son uniformes; el caso uniforme
 *  usa `ViewOutlineProvider` + `clipToOutline` por hardware. */
private class ElurImageView(context: android.content.Context) : android.widget.ImageView(context) {
    private var unevenRadii: FloatArray? = null
    private val clipPath = android.graphics.Path()
    private val clipRect = android.graphics.RectF()

    fun setUnevenRadii(radii: FloatArray?) {
        unevenRadii = radii
        invalidate()
    }

    override fun onDraw(canvas: android.graphics.Canvas) {
        val r = unevenRadii
        if (r != null && width > 0 && height > 0) {
            val save = canvas.save()
            clipRect.set(0f, 0f, width.toFloat(), height.toFloat())
            clipPath.reset()
            clipPath.addRoundRect(clipRect, r, android.graphics.Path.Direction.CW)
            canvas.clipPath(clipPath)
            super.onDraw(canvas)
            canvas.restoreToCount(save)
        } else {
            super.onDraw(canvas)
        }
    }
}

