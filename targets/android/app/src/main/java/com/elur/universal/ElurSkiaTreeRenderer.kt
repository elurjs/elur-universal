// ElurSkiaTreeRenderer.kt — host Android del render-tree compartido
// (native/skia-tree, propuesta skia-renderer-arbol fase 4 — surface
// "custom" opt-in). Mismo contrato duck-typed que ElurRenderer ante el
// bridge JNI: applyDisplayListBinary, measureNode, baselineNode,
// requestFrame, callCommand… La selección vive en MainActivity
// (extra `surface` dev / campo `surface` del manifiesto en release);
// este objeto nunca decide — recibe ops.
//
// Superficie: SurfaceView raster (ANativeWindow lock→SkSurface→post en
// la lib nativa). Unidades: el árbol trabaja en dp — los rects Layout,
// el hit-test y la medida comparten espacio; los MotionEvent se
// dividen por density al cruzar a JNI. PV overlay: FrameLayout hermano
// del SurfaceView — las platform views son Views reales posicionadas
// por márgenes a su rect absoluto (mismo patrón GtkOverlay de Linux).
package com.elur.universal

import android.util.Log
import android.view.MotionEvent
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.widget.FrameLayout
import org.json.JSONArray
import org.json.JSONObject

class ElurSkiaTreeRenderer(
        private val container: ElurShellView,
        private val bridge: JsBridge,
        private val benchmarkMode: Boolean,
) : ElurHostRenderer {

    companion object {
        private const val TAG = "ElurSkiaTree"
        val isAvailable: Boolean by lazy {
            runCatching { System.loadLibrary("elur-skiatree") }.isSuccess
        }
        private const val EVENT_CONTRACT_VERSION_HOST = 5
        private const val LONG_PRESS_MS = 400L
        private const val FLING_MIN_DP_S = 250f
        private const val FLING_END_DP_S = 30f
        private const val FLING_TAU_S = 0.25

        private val LEAF_TYPES = setOf("text", "text-input", "button", "image", "switch", "slider")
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
                        "textDecoration",
                )
    }

    private val density = container.resources.displayMetrics.density
    private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())

    /**
     * Vista raíz del carril: SurfaceView (pintura nativa) + overlay de platform views reales (hijos
     * del FrameLayout, posicionados por márgenes al rect Yoga).
     */
    val root = FrameLayout(container.context)
    private val surfaceView = SurfaceView(container.context)
    private val pvOverlay =
            FrameLayout(container.context).apply {
                // La capa no captura eventos donde no hay widget: el táctil cae
                // al SurfaceView; los hijos PV sí reciben sus eventos.
                isClickable = false
            }

    private val pvViews = HashMap<Int, View>()
    private val warnedOps = HashSet<String>()
    private var destroyed = false
    private var focusedId = 0

    /**
     * Hojas medibles en el espejo (mismo isLeafType que el árbol C++). `absorbedLeaf` mapea texto
     * absorbido por un button a la hoja real que mide Yoga — paridad con absorbedByButton del
     * carril views.
     */
    private val nodeTypes = HashMap<Int, String>()
    private val absorbedLeaf = HashMap<Int, Int>()
    private val zeroRetries = HashMap<Int, Int>()
    private val remeasureSeq = java.util.concurrent.atomic.AtomicInteger(0)
    private var lastAppliedLayoutSeq = 0
    private var pressTarget = 0
    private var scrollTarget = 0
    private var lastTouchX = 0f
    private var lastTouchY = 0f
    private var downX = 0f
    private var downY = 0f
    private var beyondSlop = false
    private var velY = 0f // dp/s — EMA del último tramo del gesto
    private var lastMoveT = 0L
    private var flingTarget = 0
    private var flingRunning = false
    private val touchSlopPx by lazy {
        android.view.ViewConfiguration.get(container.context).scaledTouchSlop.toFloat()
    }
    private var renderPosted = false
    private var longPressFired = false
    private var navDepthLocal = 0

    override var onNavDepthChanged: ((Int) -> Unit)? = null
    override var onBackInterceptChanged: ((Boolean) -> Unit)? = null
    override var onFirstApply: (() -> Unit)? = null
    override var nativeListEnabled = false
    override var cesmEnabled = false

    // ── módulos (mismo registry que el carril views — ADR-0076) ─────
    val moduleRegistry =
            ModuleRegistry(
                    postToJs = { handler, payload ->
                        if (!destroyed)
                                runCatching { bridge.callHandlerWithString(handler, payload) }
                    },
                    postToJsCoalesced = { handler, payload, key ->
                        if (!destroyed)
                                runCatching {
                                    bridge.callHandlerWithStringCoalesced(handler, payload, key)
                                }
                    },
                    capabilities = { setOf("commands", "events") },
                    cesmIo = { null },
                    timeoutScheduler = { ms, action -> mainHandler.postDelayed(action, ms) },
                    permissionRequester = { perm, cont ->
                        val act = container.context as? android.app.Activity
                        if (act == null) false
                        else {
                            ElurPermissionGate.ensure(act, perm, cont)
                            true
                        }
                    },
            )

    override fun registerModule(module: ElurModule) = moduleRegistry.register(module)

    fun callCommand(callId: Int, module: String, command: String, argsJson: String) {
        mainHandler.post {
            if (!destroyed) moduleRegistry.dispatch(callId, module, command, argsJson)
        }
    }

    fun cancelCommand(callId: Int) {
        mainHandler.post { if (!destroyed) moduleRegistry.cancel(callId) }
    }

    // ── superficie ────────────────────────────────────────────────

    init {
        root.addView(
                surfaceView,
                FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT,
                ),
        )
        root.addView(
                pvOverlay,
                FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT,
                ),
        )
        container.addView(
                root,
                FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT,
                ),
        )
        // U12/edge-to-edge: mismo contrato de insets que views — el
        // viewport Yoga es la ventana completa y el padding del root
        // desplaza surface+overlay fuera de status/nav bar (y del IME).
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val sys = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.ime())
            val bottom = if (ime.bottom > 0) ime.bottom else sys.bottom
            v.setPadding(0, sys.top, 0, bottom)
            insets
        }
        androidx.core.view.ViewCompat.requestApplyInsets(root)
        nativeInit(density)
        // ADR-0087 — el contexto UI de worklets comparte el container;
        // viewLookup solo resuelve PVs del overlay (los nodos del árbol
        // no son Views en este carril).
        ElurUiWorklet.attach(
                lookup = { id -> pvViews[id] },
                post = { handler, payload ->
                    if (!destroyed) {
                        try {
                            bridge.callHandlerWithString(handler, payload)
                        } catch (e: Exception) {
                            Log.e(TAG, "[uiwk] reply a hilo JS caído", e)
                        }
                    }
                },
        )
        ElurUiWorklet.density = density
        ElurUiWorklet.cesmAttach = { name -> bridge.cesmAttachUi(name) }
        ElurUiWorklet.cesmDetach = { name -> bridge.cesmDetachUi(name) }
        surfaceView.holder.addCallback(
                object : SurfaceHolder.Callback {
                    override fun surfaceCreated(holder: SurfaceHolder) {
                        nativeSetSurface(holder.surface, surfaceView.width, surfaceView.height)
                        postRender()
                    }
                    override fun surfaceChanged(holder: SurfaceHolder, fmt: Int, w: Int, h: Int) {
                        nativeSetSurface(holder.surface, w, h)
                        postRender()
                    }
                    override fun surfaceDestroyed(holder: SurfaceHolder) {
                        nativeReleaseSurface()
                    }
                },
        )
        surfaceView.setOnTouchListener { _, ev -> onTouch(ev) }
    }

    private var statFrames = 0
    private var statJanky = 0
    private var statTotalNs = 0L
    private var statMaxNs = 0L

    private fun postRender() {
        if (renderPosted || destroyed) return
        renderPosted = true
        mainHandler.post {
            renderPosted = false
            if (destroyed) return@post
            val t0 = System.nanoTime()
            nativeRender()
            // La SurfaceView no pasa por el pipeline View/FrameTimeline:
            // el jank del carril solo se puede medir aquí (lock→unlock).
            val dt = System.nanoTime() - t0
            statFrames++
            statTotalNs += dt
            if (dt > statMaxNs) statMaxNs = dt
            if (dt > 16_700_000) statJanky++
            if (benchmarkMode && statFrames % 32 == 0) {
                Log.i(
                        "ElurSkiaTree",
                        "[skiatree-render] frames=$statFrames jank=$statJanky " +
                                "avgMs=${statTotalNs / statFrames / 1000000.0} " +
                                "maxMs=${statMaxNs / 1000000.0}"
                )
            }
        }
    }

    // ── ops ───────────────────────────────────────────────────────

    /**
     * Punto de entrada del bridge (hilo JS) — postea a main como el carril views
     * (applyDisplayListBinary).
     */
    fun applyDisplayListBinary(data: ByteArray) {
        val postedAt = System.nanoTime()
        container.post {
            if (destroyed) return@post
            val t0 = System.nanoTime()
            val queueWaitMs = (t0 - postedAt) / 1_000_000.0
            val decoded = DlDecoder.decode(data)
            // R4.4/ADR-0085 — frames host-initiated (id<0 = -seq): solo se
            // descarta un replay fuera de orden (paridad con views).
            val f = decoded.frame
            if (f < 0 && -f in 1 until 1_000_000 && -f <= lastAppliedLayoutSeq) {
                ElurMetrics.recordStale()
                return@post
            }
            if (f < 0 && -f in 1 until 1_000_000) lastAppliedLayoutSeq = -f
            val dirtyLeaves = HashSet<Int>()
            for (op in decoded.ops) {
                when (op) {
                    is WireOp.UpdateText -> dirtyLeaves.add(leafOf(op.id))
                    is WireOp.UpdateProps -> dirtyLeaves.add(leafOf(op.id))
                    is WireOp.UpdateStyle ->
                            if (op.style.keys.any { TEXT_MEASURE_KEYS.contains(it) }) {
                                dirtyLeaves.add(leafOf(op.id))
                            }
                    else -> {}
                }
                applyOp(op)
            }
            // Backstop: hoja que quedó en rect 0 teniendo contenido (el
            // yoga pass midió antes de que aterrizara el texto).
            for (op in decoded.ops) {
                val l = op as? WireOp.Layout ?: continue
                if (l.w > 0 && l.h > 0) {
                    zeroRetries.remove(l.id)
                    continue
                }
                val t = nodeTypes[l.id] ?: continue
                if (t in LEAF_TYPES && nativeMeasure(l.id, 0f, 0, 0f, 0) != 0L) {
                    val tries = zeroRetries[l.id] ?: 0
                    if (tries < 8) {
                        zeroRetries[l.id] = tries + 1
                        dirtyLeaves.add(l.id)
                        Log.w(TAG, "hoja ${l.id} en rect 0 — re-medida ${tries + 1}/8")
                    }
                }
            }
            if (dirtyLeaves.isNotEmpty()) {
                ElurMetrics.recordRemeasure(dirtyLeaves.size)
                bridge.requestLeafRemeasure(
                        dirtyLeaves.toIntArray(),
                        remeasureSeq.incrementAndGet()
                )
            }
            ElurMetrics.recordCommit(
                    decoded.frame.toLong(),
                    decoded.ops.size,
                    data.size,
                    (System.nanoTime() - t0) / 1_000_000.0,
                    queueWaitMs,
                    dirtyLeaves.size
            )
            postRender()
            onFirstApply?.invoke()
        }
    }

    private fun leafOf(id: Int) = absorbedLeaf[id] ?: id

    /**
     * Carril JSON (flush) — mismo dispatch que el binario; el decode JSON lo resuelve el DlDecoder
     * de la capa manual si existe.
     */
    fun applyDisplayList(json: String) {
        container.post {
            if (destroyed) return@post
            val ops = JSONObject(json).optJSONArray("ops") ?: JSONArray(json)
            for (i in 0 until ops.length()) applyJsonOp(ops.getJSONObject(i))
            postRender()
        }
    }

    private fun applyOp(op: WireOp) {
        when (op) {
            is WireOp.CreateNode -> {
                knownNodes.add(op.id)
                nodeTypes[op.id] = op.type
                nativeCreateNode(op.id, op.type)
            }
            is WireOp.UpdateText -> nativeUpdateText(op.id, op.value)
            is WireOp.UpdateStyle -> updateStyle(op.id, op.style)
            is WireOp.UpdateProps -> updateProps(op.id, op.props)
            is WireOp.InsertChild -> {
                if (nodeTypes[op.childId] == "text" && nodeTypes[op.parentId] == "button") {
                    absorbedLeaf[op.childId] = op.parentId
                }
                nativeInsertChild(op.parentId, op.childId, op.index)
            }
            is WireOp.RemoveChild -> {
                absorbedLeaf.remove(op.childId)
                nativeRemoveChild(op.parentId, op.childId)
            }
            is WireOp.MoveChild -> nativeMoveChild(op.parentId, op.childId, op.index)
            is WireOp.DeleteNode -> {
                knownNodes.remove(op.id)
                lastMeasures.remove(op.id)
                nodeTypes.remove(op.id)
                absorbedLeaf.remove(op.id)
                zeroRetries.remove(op.id)
                nativeDeleteNode(op.id)
            }
            is WireOp.AttachEvent ->
                    nativeAttachEvent(op.id, op.event, op.handler, op.continuous, op.payload)
            is WireOp.DetachEvent -> nativeDetachEvent(op.id, op.event)
            is WireOp.ResetNode -> nativeResetNode(op.id)
            is WireOp.Layout -> layoutNode(op.id, op.x, op.y, op.w, op.h)
            is WireOp.CreatePlatformView -> createPlatformView(op.id, op.module, op.view, op.props)
            is WireOp.UpdatePlatformViewProps -> updatePvProps(op.id, op.props)
            is WireOp.SetPlatformViewVisible ->
                    pvViews[op.id]?.visibility = if (op.visible) View.VISIBLE else View.GONE
            is WireOp.NavPush -> onNav(op.depth)
            is WireOp.NavPop -> onNav(op.depth)
            is WireOp.NavReplace -> onNav(op.depth)
            else -> warnOnce("op", op.javaClass.simpleName)
        }
    }

    private fun applyJsonOp(op: JSONObject) {
        when (op.optString("op")) {
            "create-node" -> nativeCreateNode(op.getInt("id"), op.getString("type"))
            "update-text" -> nativeUpdateText(op.getInt("id"), op.getString("value"))
            "insert-child" ->
                    nativeInsertChild(
                            op.getInt("parentId"),
                            op.getInt("childId"),
                            op.getInt("index")
                    )
            "remove-child" -> nativeRemoveChild(op.getInt("parentId"), op.getInt("childId"))
            "move-child" ->
                    nativeMoveChild(op.getInt("parentId"), op.getInt("childId"), op.getInt("index"))
            "delete-node" -> nativeDeleteNode(op.getInt("id"))
            "reset-node" -> nativeResetNode(op.getInt("id"))
            else -> warnOnce("op-json", op.optString("op"))
        }
    }

    private fun updateStyle(id: Int, style: Map<String, Any>) {
        val keys = style.keys.toTypedArray()
        val isNum = BooleanArray(keys.size)
        val nums = DoubleArray(keys.size)
        val strs = arrayOfNulls<String>(keys.size)
        for ((i, k) in keys.withIndex()) {
            when (val v = style[k]) {
                is Number -> {
                    isNum[i] = true
                    nums[i] = v.toDouble()
                }
                // NULL = retira la clave (mismo contrato que el carril
                // Linux: str vacío borra en setStyle).
                JSONObject.NULL -> strs[i] = ""
                else -> strs[i] = v.toString()
            }
        }
        nativeUpdateStyle(id, keys, isNum, nums, strs)
    }

    private fun updateProps(id: Int, props: JSONObject) {
        val keys = props.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val v = props.opt(k)
            // Escalares aplanados (mismo contrato que el glue Linux:
            // objetos/arrays no cruzan — fase posterior del carril).
            when (v) {
                null, JSONObject.NULL -> nativeSetProp(id, k, "")
                is String, is Number, is Boolean -> nativeSetProp(id, k, v.toString())
                else -> warnOnce("prop-obj", "$k:${v.javaClass.simpleName}")
            }
        }
    }

    private fun layoutNode(id: Int, x: Float, y: Float, w: Float, h: Float) {
        pvViews[id]?.let { v ->
            val lp = v.layoutParams as? FrameLayout.LayoutParams ?: FrameLayout.LayoutParams(0, 0)
            lp.width = Math.round(w * density)
            lp.height = Math.round(h * density)
            lp.leftMargin = Math.round(x * density)
            lp.topMargin = Math.round(y * density)
            lp.gravity = android.view.Gravity.TOP or android.view.Gravity.LEFT
            v.layoutParams = lp
            return
        }
        nativeLayout(id, x, y, w, h)
    }

    // ── platform views (Views reales en el overlay — ADR-0181) ──────

    private fun createPlatformView(id: Int, module: String, view: String, props: JSONObject?) {
        val emit: PlatformViewEmit = { event, dataJson -> emitBound(id, event, dataJson) }
        val v =
                moduleRegistry.platformViewFactory(module, view)?.invoke(container.context, emit)
                        ?: ElurRenderer.PlatformViews.create(module, view, container.context)
        if (v == null) {
            warnOnce("pv", "$module:$view")
            return
        }
        pvViews[id] = v
        pvOverlay.addView(v)
        if (props != null) updatePvProps(id, props)
    }

    private fun updatePvProps(id: Int, props: JSONObject) {
        val v = pvViews[id] ?: return
        if (props.has("sensitive") || props.has("enabled")) {
            v.isEnabled = props.optBoolean("sensitive", props.optBoolean("enabled", true))
        }
    }

    private fun onNav(depth: Int) {
        if (depth != navDepthLocal) {
            navDepthLocal = depth
            onNavDepthChanged?.invoke(depth)
        }
    }

    // ── eventos nodo→JS (mismo envelope que el carril views) ────────

    /**
     * handler+payload del binding (id,event) viven en el árbol — nativeEventInfo los devuelve como
     * "handler\tpayload".
     */
    private fun emitBound(id: Int, event: String, dataJson: String) {
        val info = nativeEventInfo(id, event) ?: return
        val tab = info.indexOf('\t')
        if (tab < 0) return
        val handler = info.substring(0, tab)
        val payload = info.substring(tab + 1)
        val data =
                if (payload.length > 2) {
                    val inner = payload.substring(1, payload.length - 1)
                    val base = dataJson.substring(0, dataJson.length - 1)
                    if (base.endsWith("{")) "$base$inner}" else "$base,$inner}"
                } else dataJson
        val env =
                "{\"v\":$EVENT_CONTRACT_VERSION_HOST,\"event\":\"$event\",\"origin\":\"user\"," +
                        "\"ts\":${android.os.SystemClock.uptimeMillis()},\"data\":$data}"
        if (!destroyed) bridge.callHandlerWithString(handler, env)
    }

    // ── input ─────────────────────────────────────────────────────

    private val longPressRunnable = Runnable {
        longPressFired = true
        val id = nativeHitTest(lastTouchX / density, lastTouchY / density, "longPress")
        if (id != 0) emitBound(id, "longPress", jsonXY(lastTouchX / density, lastTouchY / density))
    }

    private fun jsonXY(x: Float, y: Float) = "{\"x\":$x,\"y\":$y}"

    private fun onTouch(ev: MotionEvent): Boolean {
        val x = ev.x
        val y = ev.y
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                lastTouchX = x
                lastTouchY = y
                downX = x
                downY = y
                beyondSlop = false
                flingRunning = false
                pressTarget = nativeHitTest(x / density, y / density, "press")
                scrollTarget = nativeScrollableAt(x / density, y / density)
                velY = 0f
                lastMoveT = ev.eventTime
                longPressFired = false
                mainHandler.postDelayed(longPressRunnable, LONG_PRESS_MS)
                val id = nativeNodeAt(x / density, y / density)
                if (id != focusedId) setFocus(id)
                return true
            }
            MotionEvent.ACTION_MOVE -> {
                val dtMs = ev.eventTime - lastMoveT
                if (dtMs > 0) {
                    val inst = (y - lastTouchY) / density / dtMs * 1000f
                    velY = velY * 0.7f + inst * 0.3f
                    lastMoveT = ev.eventTime
                }
                val dx = (x - lastTouchX) / density
                val dy = (y - lastTouchY) / density
                lastTouchX = x
                lastTouchY = y
                if (Math.hypot((x - downX).toDouble(), (y - downY).toDouble()) > touchSlopPx) {
                    beyondSlop = true
                    mainHandler.removeCallbacks(longPressRunnable)
                }
                if (beyondSlop && scrollTarget != 0 && nativeScrollBy(scrollTarget, -dx, -dy)) {
                    emitScroll(scrollTarget)
                    postRender()
                }
                return true
            }
            MotionEvent.ACTION_UP -> {
                mainHandler.removeCallbacks(longPressRunnable)
                val id = nativeHitTest(x / density, y / density, "press")
                if (!longPressFired && !beyondSlop && id != 0 && id == pressTarget) {
                    val type = nativeNodeType(id)
                    if (type == "switch") {
                        emitBound(id, "change", "{\"checked\":${nativeSwitchToggle(id)}}")
                        postRender()
                    } else if (type == "slider") {
                        val lx = nativeLocalX(id, x / density)
                        emitBound(id, "change", "{\"value\":${nativeSliderSetAt(id, lx)}}")
                        postRender()
                    } else {
                        emitBound(id, "press", jsonXY(x / density, y / density))
                    }
                }
                // Fling: dedo levantado con velocidad residual — el gesto
                // sigue con decaimiento exponencial (mismo modelo que el
                // glue Linux; el offset sigue viviendo en el árbol).
                if (beyondSlop && scrollTarget != 0 && Math.abs(velY) > FLING_MIN_DP_S) {
                    flingTarget = scrollTarget
                    if (!flingRunning) {
                        flingRunning = true
                        flingLastT = 0L
                        android.view.Choreographer.getInstance().postFrameCallback(flingCallback)
                    }
                }
                pressTarget = 0
                scrollTarget = 0
                return true
            }
            MotionEvent.ACTION_CANCEL -> {
                mainHandler.removeCallbacks(longPressRunnable)
                pressTarget = 0
                scrollTarget = 0
                return true
            }
        }
        return false
    }

    private var flingLastT = 0L
    private val flingCallback =
            object : android.view.Choreographer.FrameCallback {
                override fun doFrame(frameTimeNanos: Long) {
                    if (destroyed || !flingRunning || flingTarget == 0) {
                        flingRunning = false
                        return
                    }
                    val dtS =
                            if (flingLastT == 0L) 0.016f
                            else ((frameTimeNanos - flingLastT) / 1e9).toFloat()
                    flingLastT = frameTimeNanos
                    val step = -velY * dtS
                    velY *= Math.exp(-dtS.toDouble() / FLING_TAU_S).toFloat()
                    val settled = Math.abs(velY) < FLING_END_DP_S
                    if (!nativeScrollBy(flingTarget, 0f, step) || settled) {
                        flingRunning = false
                        return
                    }
                    emitScroll(flingTarget)
                    postRender()
                    android.view.Choreographer.getInstance().postFrameCallback(this)
                }
            }

    private fun emitScroll(id: Int) {
        emitBound(
                id,
                "scroll",
                "{\"y\":${nativeScrollY(id)},\"vh\":${nativeNodeH(id)},\"node\":$id}"
        )
    }

    private fun setFocus(id: Int) {
        if (focusedId != 0) emitBound(focusedId, "blur", "{}")
        focusedId = id
        nativeSetFocused(id)
        if (id != 0) emitBound(id, "focus", "{}")
    }

    // ── vtable del espejo Yoga / caps (nombres que el bridge invoca) ──

    /**
     * ADR-0122 — el espejo llama measureNode/baselineNode en el hilo JS DURANTE calculateLayout. El
     * árbol vive en main (ops+paint+input); toda medida cruza a main: en pasada collect se encola y
     * el drain corre el lote tras el apply del frame (una latch), fuera de defer una latch por hoja
     * como la pasada final de views.
     */
    @Volatile private var deferring = false
    private data class MeasureReq(
            val id: Int,
            val w: Float,
            val wMode: Int,
            val h: Float,
            val hMode: Int,
    )
    private val pendingMeasures = ArrayList<MeasureReq>()
    private val lastMeasures = java.util.concurrent.ConcurrentHashMap<Int, Long>()
    private val knownNodes = java.util.concurrent.ConcurrentHashMap.newKeySet<Int>()

    fun setMeasureDefer(defer: Boolean) {
        deferring = defer
        if (!defer) pendingMeasures.clear()
    }

    /** Drena el lote encolado en la pasada collect — una tarea, un latch (R4.3). */
    fun drainMeasureBatch(): IntArray? {
        val reqs = pendingMeasures.toList()
        pendingMeasures.clear()
        if (reqs.isEmpty()) return IntArray(0)
        val latch = java.util.concurrent.CountDownLatch(1)
        var posted = false
        try {
            posted =
                    mainHandler.post {
                        try {
                            for (r in reqs) {
                                if (!knownNodes.contains(r.id)) continue
                                val packed = nativeMeasure(r.id, r.w, r.wMode, r.h, r.hMode)
                                if (packed != 0L) lastMeasures[r.id] = packed
                            }
                        } finally {
                            latch.countDown()
                        }
                    }
        } catch (_: RuntimeException) {}
        val budgetMs = (500L + reqs.size * 40L).coerceAtMost(5000L)
        val ok = posted && latch.await(budgetMs, java.util.concurrent.TimeUnit.MILLISECONDS)
        if (!ok) {
            ElurMetrics.recordMeasureTimeout()
            return null
        }
        return reqs.map { it.id }.toIntArray()
    }

    fun measureNode(id: Int, wPx: Float, wMode: Int, hPx: Float, hMode: Int): Long {
        // La hoja puede no existir aún en el árbol (mide antes del
        // apply del frame) — en collect se encola; fuera de defer el
        // latch la resuelve tras el apply si ya aterrizó.
        if (!knownNodes.contains(id)) {
            if (deferring && !destroyed) pendingMeasures.add(MeasureReq(id, wPx, wMode, hPx, hMode))
            return 0L
        }
        if (deferring) {
            pendingMeasures.add(MeasureReq(id, wPx, wMode, hPx, hMode))
            return lastMeasures[id] ?: 0L
        }
        if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) {
            val packed = nativeMeasure(id, wPx, wMode, hPx, hMode)
            if (packed != 0L) lastMeasures[id] = packed
            return packed
        }
        val latch = java.util.concurrent.CountDownLatch(1)
        var packed = 0L
        val posted =
                try {
                    mainHandler.post {
                        try {
                            packed = nativeMeasure(id, wPx, wMode, hPx, hMode)
                        } finally {
                            latch.countDown()
                        }
                    }
                } catch (_: RuntimeException) {
                    false
                }
        val ok = posted && latch.await(500, java.util.concurrent.TimeUnit.MILLISECONDS)
        if (ok && packed != 0L) lastMeasures[id] = packed
        return if (ok) packed else lastMeasures[id] ?: 0L
    }

    fun baselineNode(id: Int, wPx: Float, hPx: Float): Float {
        if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) {
            return nativeBaseline(id, wPx, hPx)
        }
        val latch = java.util.concurrent.CountDownLatch(1)
        var out = hPx
        val posted =
                try {
                    mainHandler.post {
                        try {
                            out = nativeBaseline(id, wPx, hPx)
                        } finally {
                            latch.countDown()
                        }
                    }
                } catch (_: RuntimeException) {
                    false
                }
        if (!posted || !latch.await(500, java.util.concurrent.TimeUnit.MILLISECONDS)) return hPx
        return out
    }

    fun requestFrame() {
        container.post {
            if (destroyed) return@post
            android.view.Choreographer.getInstance().postFrameCallback {
                if (!destroyed) {
                    bridge.callHandler("__elur_frame")
                    bridge.flushPending()
                }
            }
        }
    }

    // ADR-0134: timers del host — disparo en el looper del JsThread y
    // re-entrada por "__elur_timer" (misma disciplina que views).
    private val timerTokens = HashMap<Int, Any>()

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

    fun clearTimer(id: Int) {
        synchronized(timerTokens) { timerTokens.remove(id) }?.let { JsThread.cancel(it) }
    }

    /** Reloj determinista (`-e now <ms>`, docs §3.16); ≤0 = real. */
    fun debugNow(): Double = ElurTrace.debugNowMs.toDouble()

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
                Log.w(TAG, "[openUrl] sin app para $url", e)
            }
        }
    }

    /** ADR-0191 — errores de producción JS→host; nunca lanza hacia el engine. */
    fun reportError(kind: String, json: String) {
        runCatching { ElurMetrics.recordError(kind, json) }
    }

    // ADR-0087: el contexto UI de worklets es agnóstico del aplicador —
    // viewLookup solo resuelve los Platform Views del overlay (los
    // nodos del árbol no tienen View; un worklet que los toque no-opea,
    // igual que un id inexistente en views).
    fun uiWorkletStart(specJson: String) {
        ElurUiWorklet.register(specJson, container)
    }

    fun uiWorkletCancel(id: String) {
        ElurUiWorklet.cancel(id, container)
    }

    fun uiWorkletSyncSignal(name: String, v: Double) {
        ElurUiWorklet.syncSignal(name, v, container)
    }

    fun uiWorkletReset() {
        ElurUiWorklet.reset(container)
    }

    fun supportsNativeList(): Boolean = false
    fun supportsSkia(): Boolean = ElurSkiaCanvasView.isAvailable
    fun supportsSkiaTree(): Boolean = isAvailable
    /** ADR-0194 — backend del carril; este glue solo expone raster ANativeWindow. */
    fun skiaBackend(): String = if (isAvailable) "raster" else ""
    fun colorScheme(): String =
            if ((container.resources.configuration.uiMode and
                            android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
                            android.content.res.Configuration.UI_MODE_NIGHT_YES
            )
                    "dark"
            else "light"

    // ── ciclo de vida / stubs del contrato MainActivity ──────────────

    override fun destroy() {
        if (destroyed) return
        destroyed = true
        flingRunning = false
        mainHandler.removeCallbacksAndMessages(null)
        // ADR-0087: el contexto UI muere con la sesión (mismo teardown
        // que views — los emits posteriores caen en el guard).
        ElurUiWorklet.reset(container)
        ElurUiWorklet.viewLookup = { null }
        knownNodes.clear()
        lastMeasures.clear()
        pendingMeasures.clear()
        nodeTypes.clear()
        absorbedLeaf.clear()
        zeroRetries.clear()
        nativeShutdown()
    }

    override fun onConfigurationChanged() {
        nativeSetFontScale(container.resources.configuration.fontScale)
        nativeSetRtl(container.resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL)
        nativeInvalidate()
        postRender()
    }

    override fun onEngineFailed() {}
    override fun installYogaCountSampler() {}
    override fun setInspectEnabled(on: Boolean) {}

    // Edge-swipe back: mismos canales que views (__elur_swipe_*,
    // ADR-0013) — la guarda navDepthLocal>=2 sustituye al "preview
    // montado" del carril views (stack de 1 nunca commitea). El
    // arrastre visual (translate top/prev) es fase posterior; el
    // commit/cancel ya llega al reconciler igual.
    private var swiping = false

    override fun onSwipeBegin() {
        if (swiping) return
        swiping = true
        bridge.callHandler("__elur_swipe_begin")
        try {
            bridge.flushPending()
        } catch (e: Exception) {}
    }

    override fun onSwipeMove(dx: Float) {}

    override fun swipeActive(): Boolean = swiping

    override fun onSwipeEnd(dx: Float, vx: Float, cancelled: Boolean) {
        if (!swiping) return
        swiping = false
        val w = container.width.toFloat().coerceAtLeast(1f)
        val commit =
                !cancelled && navDepthLocal >= 2 && (dx.coerceIn(0f, w) / w >= 0.33f || vx >= 300f)
        bridge.callHandler(if (commit) "__elur_swipe_commit" else "__elur_swipe_cancel")
        try {
            bridge.flushPending()
        } catch (e: Exception) {}
    }
    override fun onHotkey(event: android.view.KeyEvent, focus: View?): Boolean = false

    private fun warnOnce(kind: String, what: String) {
        if (warnedOps.add("$kind:$what")) {
            Log.w(TAG, "[skia-tree] no soportado en este carril: $kind=$what")
        }
    }

    // ── JNI ────────────────────────────────────────────────────────

    private external fun nativeInit(density: Float)
    private external fun nativeSetSurface(surface: android.view.Surface, w: Int, h: Int)
    private external fun nativeReleaseSurface()
    private external fun nativeCreateNode(id: Int, type: String)
    private external fun nativeUpdateText(id: Int, value: String)
    private external fun nativeUpdateStyle(
            id: Int,
            keys: Array<String>,
            isNum: BooleanArray,
            nums: DoubleArray,
            strs: Array<String?>,
    )
    private external fun nativeSetProp(id: Int, key: String, flat: String)
    private external fun nativeInsertChild(parent: Int, child: Int, index: Int)
    private external fun nativeRemoveChild(parent: Int, child: Int)
    private external fun nativeMoveChild(parent: Int, child: Int, index: Int)
    private external fun nativeDeleteNode(id: Int)
    private external fun nativeAttachEvent(
            id: Int,
            event: String,
            handler: String,
            continuous: Boolean,
            payload: String?,
    )
    private external fun nativeDetachEvent(id: Int, event: String)
    private external fun nativeResetNode(id: Int)
    private external fun nativeLayout(id: Int, x: Float, y: Float, w: Float, h: Float)
    private external fun nativeMeasure(id: Int, w: Float, wMode: Int, h: Float, hMode: Int): Long
    private external fun nativeBaseline(id: Int, w: Float, h: Float): Float
    private external fun nativeSetFontScale(s: Float)
    private external fun nativeSetRtl(rtl: Boolean)
    private external fun nativeSetFocused(id: Int)
    private external fun nativeHitTest(x: Float, y: Float, event: String): Int
    private external fun nativeNodeAt(x: Float, y: Float): Int
    private external fun nativeScrollableAt(x: Float, y: Float): Int
    private external fun nativeScrollBy(id: Int, dx: Float, dy: Float): Boolean
    private external fun nativeScrollY(id: Int): Float
    private external fun nativeNodeH(id: Int): Float
    private external fun nativeMaxScrollY(id: Int): Float
    private external fun nativeSwitchToggle(id: Int): Boolean
    private external fun nativeSliderSetAt(id: Int, localX: Float): Float
    private external fun nativeLocalX(id: Int, absX: Float): Float
    private external fun nativeEventInfo(id: Int, event: String): String?
    private external fun nativeNodeType(id: Int): String
    private external fun nativeRender(): Boolean
    private external fun nativeInvalidate()
    private external fun nativeShutdown()
}
