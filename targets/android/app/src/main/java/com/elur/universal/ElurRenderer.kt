package com.elur.universal

import android.graphics.drawable.GradientDrawable
import android.util.Log
import android.view.Choreographer
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.TextView
import androidx.annotation.Keep
import com.facebook.yoga.YogaAlign
import com.facebook.yoga.YogaConfigFactory
import com.facebook.yoga.YogaEdge
import com.facebook.yoga.YogaFlexDirection
import com.facebook.yoga.YogaGutter
import com.facebook.yoga.YogaJustify
import com.facebook.yoga.YogaMeasureFunction
import com.facebook.yoga.YogaMeasureMode
import com.facebook.yoga.YogaMeasureOutput
import com.facebook.yoga.YogaNode
import com.facebook.yoga.YogaNodeFactory
import com.facebook.yoga.YogaPositionType
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.json.JSONObject

class ElurRenderer(
        private val container: FrameLayout,
        private val bridge: JsBridge = ElurBridge,
        private val benchmarkMode: Boolean = false
) {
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
    private val views = mutableMapOf<Int, View>()
    private val yogaNodes = mutableMapOf<Int, YogaNode>()
    private val handlers = mutableMapOf<Int, String>()
    private val focusHandlers = mutableMapOf<Int, Pair<String?, String?>>()
    private val yogaConfig = YogaConfigFactory.create()
    private var rootYogaNode: YogaNode? = null

    // Deferred render: batch multiple applyDisplayList calls into one VSync-aligned frame
    private val pendingBatches = mutableListOf<String>()
    private var frameCallbackScheduled = false
    private val frameCallback =
            Choreographer.FrameCallback { frameTimeNanos ->
                frameCallbackScheduled = false

                // Flush any pending JS ops before processing batches.
                // This groups multiple handler calls into 1 flush per frame.
                try {
                    bridge.flushPending()
                } catch (e: Exception) {}

                if (pendingBatches.isEmpty()) return@FrameCallback

                val t0 = System.nanoTime()
                val mergedOps = org.json.JSONArray()
                var frame = 0
                for (json in pendingBatches) {
                    val batch = JSONObject(json)
                    frame = batch.optInt("frame", 0)
                    val ops = batch.getJSONArray("ops")
                    for (i in 0 until ops.length()) {
                        mergedOps.put(ops.get(i))
                    }
                }
                val t1 = System.nanoTime()
                pendingBatches.clear()

                Log.i(
                        "ElurRenderer",
                        "[applyDisplayList] merged ${mergedOps.length()} ops from frame=$frame"
                )
                applyOps(mergedOps)
                val t2 = System.nanoTime()

                val parseMs = (t1 - t0) / 1_000_000.0
                val applyMs = (t2 - t1) / 1_000_000.0
                val totalMs = (t2 - t0) / 1_000_000.0
                Log.i(
                        "ElurRenderer",
                        "[perf] ops=${mergedOps.length()} parse=${String.format("%.2f", parseMs)}ms apply=${String.format("%.2f", applyMs)}ms total=${String.format("%.2f", totalMs)}ms"
                )
            }

    private val measureFunction =
            YogaMeasureFunction { node, width, widthMode, height, heightMode ->
                val entry = yogaNodes.entries.find { it.value === node }
                val view = entry?.let { views[it.key] }
                if (view == null || view === container) {
                    return@YogaMeasureFunction YogaMeasureOutput.make(0f, 0f)
                }

                val specWidth =
                        when (widthMode) {
                            YogaMeasureMode.EXACTLY ->
                                    View.MeasureSpec.makeMeasureSpec(
                                            width.toInt(),
                                            View.MeasureSpec.EXACTLY
                                    )
                            YogaMeasureMode.AT_MOST ->
                                    View.MeasureSpec.makeMeasureSpec(
                                            width.toInt(),
                                            View.MeasureSpec.AT_MOST
                                    )
                            else ->
                                    View.MeasureSpec.makeMeasureSpec(
                                            0,
                                            View.MeasureSpec.UNSPECIFIED
                                    )
                        }
                val specHeight =
                        when (heightMode) {
                            YogaMeasureMode.EXACTLY ->
                                    View.MeasureSpec.makeMeasureSpec(
                                            height.toInt(),
                                            View.MeasureSpec.EXACTLY
                                    )
                            YogaMeasureMode.AT_MOST ->
                                    View.MeasureSpec.makeMeasureSpec(
                                            height.toInt(),
                                            View.MeasureSpec.AT_MOST
                                    )
                            else ->
                                    View.MeasureSpec.makeMeasureSpec(
                                            0,
                                            View.MeasureSpec.UNSPECIFIED
                                    )
                        }

                view.measure(specWidth, specHeight)
                YogaMeasureOutput.make(view.measuredWidth.toFloat(), view.measuredHeight.toFloat())
            }

    @Keep
    fun applyDisplayList(json: String) {
        Log.i("ElurRenderer", "[applyDisplayList] queued: $json")
        container.post {
            pendingBatches.add(json)
            scheduleFrameCallback()
        }
    }

    /**
     * Schedule a frame callback to flush pending JS ops and apply batches. Called after handler
     * invocations and after applyDisplayList.
     */
    fun scheduleFrameCallback() {
        if (!frameCallbackScheduled) {
            frameCallbackScheduled = true
            Choreographer.getInstance().postFrameCallback(frameCallback)
        }
    }

    fun benchmarkScrollTo(offsetPx: Int) {
        views.values
                .filterIsInstance<android.widget.ScrollView>()
                .firstOrNull()
                ?.scrollTo(0, offsetPx)
    }

    fun getViewCount(): Int = views.size
    fun getYogaCount(): Int = yogaNodes.size

    @Keep
    fun applyDisplayListBinary(data: ByteArray) {
        val t0 = System.nanoTime()
        val buf = ByteBuffer.wrap(data).order(ByteOrder.BIG_ENDIAN)

        // Header ABI v2 (ADR-0015): 'E','L' + abiVersion + flags +
        // frame(i32) + opCount(i32). Magic/abi inválido → fallo explícito
        // (nunca parseo corrupto silencioso).
        val magicHi = buf.get().toInt() and 0xFF
        val magicLo = buf.get().toInt() and 0xFF
        val abiVersion = buf.get().toInt() and 0xFF
        buf.get() // flags — reservado
        require(magicHi == 0x45 && magicLo == 0x4C) { "display list: magic inválido" }
        require(abiVersion == 2) { "display list: abiVersion=$abiVersion != 2" }
        val frame = buf.getInt()
        val opCount = buf.getInt()

        // Parse + apply ops directly (binary mode — no JSONObject)
        for (i in 0 until opCount) {
            val opCode = buf.get().toInt() and 0xFF
            when (opCode) {
                1 -> { // OP_CREATE_NODE
                    val id = buf.getInt()
                    val typeLen = buf.getShort().toInt() and 0xFFFF
                    val typeBytes = ByteArray(typeLen)
                    buf.get(typeBytes)
                    val type = String(typeBytes, Charsets.UTF_8)
                    createNode(id, type)
                }
                2 -> { // OP_UPDATE_TEXT
                    val id = buf.getInt()
                    val valueLen = buf.getInt()
                    val valueBytes = ByteArray(valueLen)
                    buf.get(valueBytes)
                    val value = String(valueBytes, Charsets.UTF_8)
                    updateText(id, value)
                }
                3 -> { // OP_UPDATE_STYLE
                    val id = buf.getInt()
                    val jsonLen = buf.getInt()
                    val jsonBytes = ByteArray(jsonLen)
                    buf.get(jsonBytes)
                    val styleJson = String(jsonBytes, Charsets.UTF_8)
                    val styleObj = JSONObject(styleJson)
                    val styleMap = mutableMapOf<String, Any>()
                    val keys = styleObj.keys()
                    while (keys.hasNext()) {
                        val key = keys.next()
                        styleMap[key] = styleObj.get(key)
                    }
                    updateStyle(id, styleMap)
                }
                4 -> { // OP_UPDATE_PROPS
                    val id = buf.getInt()
                    val jsonLen = buf.getInt()
                    val jsonBytes = ByteArray(jsonLen)
                    buf.get(jsonBytes)
                    val propsJson = String(jsonBytes, Charsets.UTF_8)
                    val propsObj = JSONObject(propsJson)
                    val propsMap = mutableMapOf<String, Any>()
                    val keys = propsObj.keys()
                    while (keys.hasNext()) {
                        val key = keys.next()
                        propsMap[key] = propsObj.get(key)
                    }
                    updateProps(id, propsMap)
                }
                5 -> { // OP_INSERT_CHILD
                    val parentId = buf.getInt()
                    val childId = buf.getInt()
                    val index = buf.getInt()
                    insertChild(parentId, childId, index)
                }
                6 -> { // OP_REMOVE_CHILD
                    val parentId = buf.getInt()
                    val childId = buf.getInt()
                    removeChild(parentId, childId)
                }
                7 -> { // OP_MOVE_CHILD
                    val parentId = buf.getInt()
                    val childId = buf.getInt()
                    val index = buf.getInt()
                    moveChild(parentId, childId, index)
                }
                8 -> { // OP_DELETE_NODE
                    val id = buf.getInt()
                    deleteNode(id)
                }
                9 -> { // OP_ATTACH_EVENT
                    val id = buf.getInt()
                    val eventLen = buf.getShort().toInt() and 0xFFFF
                    val eventBytes = ByteArray(eventLen)
                    buf.get(eventBytes)
                    val event = String(eventBytes, Charsets.UTF_8)
                    val handlerLen = buf.getShort().toInt() and 0xFFFF
                    val handlerBytes = ByteArray(handlerLen)
                    buf.get(handlerBytes)
                    val handler = String(handlerBytes, Charsets.UTF_8)
                    attachEvent(id, event, handler)
                }
                10 -> { // OP_DETACH_EVENT
                    val id = buf.getInt()
                    val eventLen = buf.getShort().toInt() and 0xFFFF
                    buf.get(ByteArray(eventLen)) // skip event name
                }
                14 -> { // OP_CREATE_PLATFORM_VIEW
                    val id = buf.getInt()
                    val moduleLen = buf.getShort().toInt() and 0xFFFF
                    val moduleBytes = ByteArray(moduleLen)
                    buf.get(moduleBytes)
                    val viewLen = buf.getShort().toInt() and 0xFFFF
                    val viewBytes = ByteArray(viewLen)
                    buf.get(viewBytes)
                    val propsLen = buf.getInt()
                    val propsBytes = ByteArray(propsLen)
                    buf.get(propsBytes)
                    val propsJson = String(propsBytes, Charsets.UTF_8)
                    createPlatformView(
                            id,
                            String(moduleBytes, Charsets.UTF_8),
                            String(viewBytes, Charsets.UTF_8),
                            if (propsJson.isEmpty()) null else JSONObject(propsJson)
                    )
                }
                15 -> { // OP_UPDATE_PLATFORM_VIEW_PROPS
                    val id = buf.getInt()
                    val jsonLen = buf.getInt()
                    val jsonBytes = ByteArray(jsonLen)
                    buf.get(jsonBytes)
                    val propsObj = JSONObject(String(jsonBytes, Charsets.UTF_8))
                    val propsMap = mutableMapOf<String, Any>()
                    val keys = propsObj.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        propsMap[k] = propsObj.get(k)
                    }
                    updateProps(id, propsMap)
                }
                16 -> { // OP_SET_PLATFORM_VIEW_VISIBLE
                    val id = buf.getInt()
                    val visible = buf.get().toInt() != 0
                    views[id]?.visibility = if (visible) View.VISIBLE else View.GONE
                }
                11, 12 -> { // OP_NAV_PUSH / OP_NAV_POP — hint semántico (ADR-0012)
                    val shellLen = buf.getShort().toInt() and 0xFFFF
                    val shellBytes = ByteArray(shellLen)
                    buf.get(shellBytes)
                    val entryLen = buf.getShort().toInt() and 0xFFFF
                    val entryBytes = ByteArray(entryLen)
                    buf.get(entryBytes)
                    buf.get() // transition code — system/none/custom (Phase 1.5)
                    // sin animación aún: el stack físico ya se aplicó via
                    // remove/insert-child en este mismo frame
                }
                13 -> { // OP_NAV_REPLACE — idem
                    buf.get(ByteArray(buf.getShort().toInt() and 0xFFFF)) // shellId
                    buf.get(ByteArray(buf.getShort().toInt() and 0xFFFF)) // fromId
                    buf.get(ByteArray(buf.getShort().toInt() and 0xFFFF)) // toId
                }
                17 -> { // OP_LAYOUT — reservado (resultados Yoga, path Skia)
                    buf.getInt() // id
                    buf.getFloat()
                    buf.getFloat()
                    buf.getFloat()
                    buf.getFloat()
                }
            }
        }

        val t1 = System.nanoTime()
        val totalMs = (t1 - t0) / 1_000_000.0
        if (!benchmarkMode) {
            Log.i(
                    "ElurRenderer",
                    "[binary-perf] frame=$frame ops=$opCount total=${String.format("%.2f", totalMs)}ms"
            )
        }

        // Schedule layout after binary apply
        calculateAndApplyLayout()
    }

    private fun applyOps(ops: org.json.JSONArray) {
        var hasInsertChild = false

        for (i in 0 until ops.length()) {
            val op = ops.getJSONObject(i)
            when (op.getString("op")) {
                "create-node" -> createNode(op.getInt("id"), op.getString("type"))
                "update-text" -> updateText(op.getInt("id"), op.getString("value"))
                "update-props" -> {
                    val propsObj = op.getJSONObject("changedProps")
                    val propsMap = mutableMapOf<String, Any>()
                    val keys = propsObj.keys()
                    while (keys.hasNext()) {
                        val key = keys.next()
                        propsMap[key] = propsObj.get(key)
                    }
                    updateProps(op.getInt("id"), propsMap)
                }
                "update-style" -> {
                    val styleObj = op.getJSONObject("style")
                    val styleMap = mutableMapOf<String, Any>()
                    val keys = styleObj.keys()
                    while (keys.hasNext()) {
                        val key = keys.next()
                        styleMap[key] = styleObj.get(key)
                    }
                    updateStyle(op.getInt("id"), styleMap)
                }
                "insert-child" -> {
                    hasInsertChild = true
                    insertChild(op.getInt("parentId"), op.getInt("childId"), op.getInt("index"))
                }
                "attach-event" ->
                        attachEvent(op.getInt("id"), op.getString("event"), op.getString("handler"))
                "delete-node" -> {
                    hasInsertChild = true
                    deleteNode(op.getInt("id"))
                }
                "remove-child" -> {
                    hasInsertChild = true
                    removeChild(op.getInt("parentId"), op.getInt("childId"))
                }
                "move-child" -> {
                    hasInsertChild = true
                    moveChild(op.getInt("parentId"), op.getInt("childId"), op.getInt("index"))
                }
                "detach-event" -> detachEvent(op.getInt("id"), op.getString("event"))
                "create-platform-view" -> {
                    hasInsertChild = true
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
            }
        }

        // Only calculate layout when the tree structure changed
        if (hasInsertChild) {
            calculateAndApplyLayout()
        }
    }

    private fun createNode(id: Int, type: String) {
        val yogaNode = YogaNodeFactory.create(yogaConfig)

        // Implicit flex direction from type
        when (type) {
            "column" -> yogaNode.setFlexDirection(YogaFlexDirection.COLUMN)
            "row" -> yogaNode.setFlexDirection(YogaFlexDirection.ROW)
        }

        if (id == 1) {
            views[id] = container
            rootYogaNode = yogaNode
            yogaNodes[id] = yogaNode
            return
        }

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
                    "button" -> Button(container.context)
                    "text-input" ->
                            EditText(container.context).apply {
                                textSize = 16f
                                // Guard contra loop infinito: cuando JS envía update-props(value),
                                // no queremos re-disparar onInput
                                tag = "elur-text-input"
                            }
                    "switch" -> android.widget.Switch(container.context)
                    "slider" -> android.widget.SeekBar(container.context)
                    "image" -> android.widget.ImageView(container.context)
                    "list" -> FrameLayout(container.context)
                    "canvas" -> FrameLayout(container.context) // Skia path: Phase 1 (ADR-0009)
                    "scroll-view" ->
                            android.widget.ScrollView(container.context).apply {
                                isFillViewport = true
                                val density = context.resources.displayMetrics.density
                                var densityReported = false
                                var lastViewportHeight = -1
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
                                        }
                                        scheduleFrameCallback()
                                    }
                                }
                                viewTreeObserver.addOnScrollChangedListener {
                                    bridge.callHandlerWithString("onScroll", scrollY.toString())
                                    scheduleFrameCallback()
                                }
                            }
                    else -> TextView(container.context)
                }
        views[id] = view
        yogaNodes[id] = yogaNode

        // Set measure function only on true leaf nodes (no children expected)
        if (type == "text" ||
                        type == "image" ||
                        type == "text-input" ||
                        type == "switch" ||
                        type == "slider"
        ) {
            yogaNode.setMeasureFunction(measureFunction)
        }
    }

    /**
     * Materialización del shell (§12.4): kind=tabs → BottomNavigationView nativa anclada abajo
     * (menú con ripple/estado selected de Material). Los screens siguen insertando en el container
     * (id=1); el padding bottom evita que el contenido quede bajo la barra. Tab tap →
     * bridge.callHandler("__elur_tab:<id>") → router.setTab.
     */
    private fun materializeShell(value: Any) {
        val def = value as? JSONObject ?: return
        if (def.optString("kind") != "tabs") return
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
            }
            insets
        }
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(container) { v, insets ->
            val sys = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.systemBars())
            v.setPadding(0, sys.top, 0, 0)
            insets
        }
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
        val yogaNode = YogaNodeFactory.create(yogaConfig)
        val v = PlatformViews.create(module, view, container.context)
        if (v == null) {
            Log.e("ElurRenderer", "platform-view no registrado: $module:$view")
            return
        }
        views[id] = v
        yogaNodes[id] = yogaNode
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

    private fun updateText(id: Int, value: String) {
        (views[id] as? TextView)?.text = value
    }

    private fun updateProps(id: Int, props: Map<String, Any>) {
        val view = views[id] ?: return
        for ((key, value) in props) {
            when (key) {
                "placeholder" -> (view as? EditText)?.hint = value.toString()
                "value" -> {
                    // Guard contra loop: solo actualizar si el valor es diferente
                    val et = view as? EditText
                    if (et != null && et.text.toString() != value.toString()) {
                        et.setText(value.toString())
                    }
                    // slider: value = progreso
                    (view as? android.widget.SeekBar)?.progress =
                            value.toString().toFloatOrNull()?.toInt() ?: return
                }
                "checked" ->
                        (view as? android.widget.Switch)?.isChecked = value.toString() == "true"
                "min" ->
                        (view as? android.widget.SeekBar)?.min = value.toString().toIntOrNull() ?: 0
                "max" ->
                        (view as? android.widget.SeekBar)?.max =
                                value.toString().toIntOrNull() ?: 100
                "src" -> loadImage(view as? android.widget.ImageView, value.toString())
                "url" -> (view as? android.webkit.WebView)?.loadUrl(value.toString())
                "shell" -> materializeShell(value)
            }
        }
    }

    private fun updateStyle(id: Int, style: Map<String, Any>) {
        val node = yogaNodes[id] ?: return
        val density = container.context.resources.displayMetrics.density

        for ((key, value) in style) {
            val numValue =
                    when (value) {
                        is Number -> value.toFloat() * density
                        is String -> value.toFloatOrNull() ?: 0f
                        else -> 0f
                    }
            when (key) {
                "flexDirection" -> {
                    when (value) {
                        "column" -> node.setFlexDirection(YogaFlexDirection.COLUMN)
                        "row" -> node.setFlexDirection(YogaFlexDirection.ROW)
                    }
                }
                "justifyContent" -> {
                    when (value) {
                        "center" -> node.setJustifyContent(YogaJustify.CENTER)
                        "flex-start" -> node.setJustifyContent(YogaJustify.FLEX_START)
                        "flex-end" -> node.setJustifyContent(YogaJustify.FLEX_END)
                        "space-between" -> node.setJustifyContent(YogaJustify.SPACE_BETWEEN)
                        "space-around" -> node.setJustifyContent(YogaJustify.SPACE_AROUND)
                    }
                }
                "alignItems" -> {
                    when (value) {
                        "center" -> node.setAlignItems(YogaAlign.CENTER)
                        "flex-start" -> node.setAlignItems(YogaAlign.FLEX_START)
                        "flex-end" -> node.setAlignItems(YogaAlign.FLEX_END)
                        "stretch" -> node.setAlignItems(YogaAlign.STRETCH)
                    }
                }
                "gap" -> node.setGap(YogaGutter.ALL, numValue)
                "rowGap" -> node.setGap(YogaGutter.ROW, numValue)
                "columnGap" -> node.setGap(YogaGutter.COLUMN, numValue)
                "padding" -> node.setPadding(YogaEdge.ALL, numValue)
                "paddingTop" -> node.setPadding(YogaEdge.TOP, numValue)
                "paddingRight" -> node.setPadding(YogaEdge.RIGHT, numValue)
                "paddingBottom" -> node.setPadding(YogaEdge.BOTTOM, numValue)
                "paddingLeft" -> node.setPadding(YogaEdge.LEFT, numValue)
                "margin" -> node.setMargin(YogaEdge.ALL, numValue)
                "marginTop" -> node.setMargin(YogaEdge.TOP, numValue)
                "marginRight" -> node.setMargin(YogaEdge.RIGHT, numValue)
                "marginBottom" -> node.setMargin(YogaEdge.BOTTOM, numValue)
                "marginLeft" -> node.setMargin(YogaEdge.LEFT, numValue)
                "width" -> node.setWidth(numValue)
                "height" -> {
                    node.setHeight(numValue)
                    // ScrollView children need explicit LayoutParams height
                    val view = views[id]
                    if (view != null) {
                        val parent = view.parent
                        if (parent is android.widget.ScrollView) {
                            view.layoutParams =
                                    android.widget.FrameLayout.LayoutParams(
                                            android.widget.FrameLayout.LayoutParams.MATCH_PARENT,
                                            numValue.toInt()
                                    )
                        }
                    }
                }
                "flexGrow" -> node.setFlexGrow(numValue)
                "flexShrink" -> node.setFlexShrink(numValue)
                "position" -> {
                    when (value) {
                        "absolute" -> node.setPositionType(YogaPositionType.ABSOLUTE)
                        "relative" -> node.setPositionType(YogaPositionType.RELATIVE)
                    }
                }
                "top" -> node.setPosition(YogaEdge.TOP, numValue)
                "bottom" -> node.setPosition(YogaEdge.BOTTOM, numValue)
                "left" -> node.setPosition(YogaEdge.LEFT, numValue)
                "right" -> node.setPosition(YogaEdge.RIGHT, numValue)
            }
        }

        // Apply visual styles to the native View (not just Yoga layout)
        val view = views[id] ?: return
        for ((key, value) in style) {
            when (key) {
                "backgroundColor" -> {
                    val color = (value as? Number)?.toInt() ?: 0xFF000000.toInt()
                    view.setBackgroundColor(color)
                }
                "color" -> {
                    val color = (value as? Number)?.toInt() ?: 0xFF000000.toInt()
                    when (view) {
                        is TextView -> view.setTextColor(color)
                        is Button -> view.setTextColor(color)
                    }
                }
                "fontSize" -> {
                    val size = (value as? Number)?.toFloat() ?: 14f
                    when (view) {
                        is TextView -> view.textSize = size
                        is Button -> view.textSize = size
                    }
                }
                "borderRadius" -> {
                    // Will be applied together with backgroundColor via GradientDrawable
                    applyRoundedBackground(view, style)
                }
                "opacity" -> {
                    val opacity = (value as? Number)?.toFloat() ?: 1f
                    view.alpha = opacity
                }
            }
        }
    }

    private fun applyRoundedBackground(view: View, style: Map<String, Any>) {
        val bgColor = (style["backgroundColor"] as? Number)?.toInt() ?: 0xFF000000.toInt()
        val radius = (style["borderRadius"] as? Number)?.toFloat() ?: 0f
        val density = container.context.resources.displayMetrics.density
        val drawable = GradientDrawable()
        drawable.setColor(bgColor)
        drawable.cornerRadius = radius * density
        view.background = drawable
    }

    private fun insertChild(parentId: Int, childId: Int, index: Int) {
        val parent = views[parentId]
        val child = views[childId] ?: return
        val parentNode = yogaNodes[parentId]
        val childNode = yogaNodes[childId]

        // Button special case: text child becomes button label, not a separate view
        if (parent is Button) {
            val text = (child as? TextView)?.text?.toString() ?: ""
            parent.text = text
            // Remove from yogaNodes so applyYogaLayoutRecursive skips it
            yogaNodes.remove(childId)
            // Button has no Yoga children now — set measure function so Yoga can size it
            parentNode?.setMeasureFunction(measureFunction)
            return
        }

        // Yoga tree — clamp: el índice es semántico (posición en el stack);
        // los hijos detached no ocupan slot, así que puede exceder childCount.
        if (parentNode != null && childNode != null) {
            parentNode.addChildAt(childNode, minOf(index, parentNode.childCount))
        }

        // View tree — add to ViewGroup
        val group = parent as? ViewGroup ?: return
        if (child.parent != null) return

        // ScrollView special case: add child with LayoutParams height
        if (group is android.widget.ScrollView) {
            val lp =
                    android.widget.FrameLayout.LayoutParams(
                            android.widget.FrameLayout.LayoutParams.MATCH_PARENT,
                            60000
                    )
            group.addView(child, lp)
        } else {
            group.addView(child, minOf(index, group.childCount))
        }
    }

    /**
     * Carga una imagen en un ImageView. src="data:...;base64,..." → decode directo; src="archivo" →
     * desde assets/. URLs remotas (http) quedan para Phase 1 (loader con cache).
     */
    private fun loadImage(view: android.widget.ImageView?, src: String) {
        if (view == null) return
        try {
            when {
                src.startsWith("data:") -> {
                    val b64 = src.substringAfter(",")
                    val bytes = android.util.Base64.decode(b64, android.util.Base64.DEFAULT)
                    view.setImageBitmap(
                            android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                    )
                }
                src.startsWith("http") ->
                        Log.w("ElurRenderer", "image src remoto no soportado aún: $src")
                else -> {
                    val bmp =
                            android.graphics.BitmapFactory.decodeStream(
                                    container.context.assets.open(src)
                            )
                    view.setImageBitmap(bmp)
                }
            }
        } catch (e: Exception) {
            Log.e("ElurRenderer", "image load failed: $src", e)
        }
    }

    private fun attachEvent(id: Int, event: String, handler: String) {
        when (event) {
            "press" -> {
                handlers[id] = handler
                val view = views[id]
                if (view != null) {
                    view.isClickable = true
                    view.setOnClickListener {
                        bridge.callHandler(handler)
                        scheduleFrameCallback()
                    }
                }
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
                                    if (fromUser) {
                                        bridge.callHandlerWithString(handler, progress.toString())
                                        scheduleFrameCallback()
                                    }
                                }
                                override fun onStartTrackingTouch(sb: android.widget.SeekBar?) {}
                                override fun onStopTrackingTouch(sb: android.widget.SeekBar?) {}
                            }
                    )
                    return
                }
                val et = views[id] as? EditText ?: return
                et.addTextChangedListener(
                        object : android.text.TextWatcher {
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
                                // afterTextChanged = composition committed (IME-safe)
                                val value = s?.toString() ?: ""
                                // Guard contra loop: no re-disparar si el cambio vino de
                                // updateProps
                                if (et.tag == "elur-text-input") {
                                    bridge.callHandlerWithString(handler, value)
                                    scheduleFrameCallback()
                                }
                            }
                        }
                )
            }
            "change" -> {
                val sw = views[id] as? android.widget.Switch ?: return
                sw.setOnCheckedChangeListener { _, isChecked ->
                    bridge.callHandlerWithString(handler, isChecked.toString())
                    scheduleFrameCallback()
                }
            }
            "focus" -> {
                val v = views[id] ?: return
                val existing = focusHandlers[id]
                focusHandlers[id] = handler to (existing?.second)
                v.setOnFocusChangeListener { _, hasFocus ->
                    val (focusH, blurH) = focusHandlers[id] ?: (null to null)
                    if (hasFocus) focusH?.let { bridge.callHandler(it) }
                    else blurH?.let { bridge.callHandler(it) }
                    scheduleFrameCallback()
                }
            }
            "blur" -> {
                val v = views[id] ?: return
                val existing = focusHandlers[id]
                focusHandlers[id] = (existing?.first) to handler
                v.setOnFocusChangeListener { _, hasFocus ->
                    val (focusH, blurH) = focusHandlers[id] ?: (null to null)
                    if (hasFocus) focusH?.let { bridge.callHandler(it) }
                    else blurH?.let { bridge.callHandler(it) }
                    scheduleFrameCallback()
                }
            }
        }
    }

    private fun detachEvent(id: Int, event: String) {
        if (event == "press") {
            handlers.remove(id)
            views[id]?.setOnClickListener(null)
        }
    }

    private fun deleteNode(id: Int) {
        val view = views[id]
        val yogaNode = yogaNodes[id]

        // Remove from Yoga tree
        if (yogaNode != null) {
            val parent = yogaNode.owner
            if (parent != null) {
                for (i in 0 until parent.childCount) {
                    if (parent.getChildAt(i) === yogaNode) {
                        parent.removeChildAt(i)
                        break
                    }
                }
            }
            // Remove all children before resetting (Yoga crashes if reset with children)
            while (yogaNode.childCount > 0) {
                yogaNode.removeChildAt(0)
            }
            // ADR-0002: destroy frees the Yoga node (detach does NOT).
            // Yoga 2.0.1 no tiene free() — la memoria nativa se libera via
            // YogaNodeJNIFinalizer cuando el objeto Java se GC'a. reset()
            // limpia el estado del nodo para acelerar la recolección.
            yogaNode.reset()
        }

        // Remove from View tree
        if (view != null && view !== container) {
            (view.parent as? ViewGroup)?.removeView(view)
        }

        views.remove(id)
        yogaNodes.remove(id)
        handlers.remove(id)
    }

    private fun removeChild(parentId: Int, childId: Int) {
        val parent = views[parentId]
        val child = views[childId]
        val parentNode = yogaNodes[parentId]
        val childNode = yogaNodes[childId]

        // Yoga tree
        if (parentNode != null && childNode != null) {
            for (i in 0 until parentNode.childCount) {
                if (parentNode.getChildAt(i) === childNode) {
                    parentNode.removeChildAt(i)
                    break
                }
            }
        }

        // View tree
        if (parent is ViewGroup && child != null) {
            parent.removeView(child)
        }
    }

    private fun moveChild(parentId: Int, childId: Int, index: Int) {
        val parent = views[parentId]
        val child = views[childId]
        val parentNode = yogaNodes[parentId]
        val childNode = yogaNodes[childId]

        // Yoga tree: remove and re-insert at new index
        if (parentNode != null && childNode != null) {
            for (i in 0 until parentNode.childCount) {
                if (parentNode.getChildAt(i) === childNode) {
                    parentNode.removeChildAt(i)
                    break
                }
            }
            parentNode.addChildAt(childNode, minOf(index, parentNode.childCount))
        }

        // View tree: remove and re-add at new index
        if (parent is ViewGroup && child != null) {
            parent.removeView(child)
            parent.addView(child, minOf(index, parent.childCount))
        }
    }

    private fun calculateAndApplyLayout() {
        val root = rootYogaNode ?: return
        val width = container.width.toFloat()
        val height = container.height.toFloat()

        // If container not laid out yet, use screen size
        val w =
                if (width > 0) width
                else container.context.resources.displayMetrics.widthPixels.toFloat()
        val h =
                if (height > 0) height
                else container.context.resources.displayMetrics.heightPixels.toFloat()

        root.calculateLayout(w, h)
        Log.i("ElurRenderer", "[Yoga] calculateLayout($w, $h)")

        applyYogaLayoutRecursive(root, 0f, 0f)

        // After layout, request layout on any ScrollView so it re-measures
        // its child with the updated LayoutParams height
        for (view in views.values) {
            if (view is android.widget.ScrollView) {
                view.requestLayout()
            }
        }
    }

    private fun applyYogaLayoutRecursive(node: YogaNode, parentX: Float, parentY: Float) {
        val x = parentX + node.layoutX
        val y = parentY + node.layoutY
        val w = node.layoutWidth
        val h = node.layoutHeight

        // Find the view for this yoga node
        val entry = yogaNodes.entries.find { it.value === node }
        val view = entry?.let { views[it.key] }

        if (view != null && view !== container) {
            // ScrollView children: set explicit height for scroll range
            val parent = view.parent
            if (parent is android.widget.ScrollView) {
                val lp =
                        view.layoutParams as? android.widget.FrameLayout.LayoutParams
                                ?: android.widget.FrameLayout.LayoutParams(w.toInt(), h.toInt())
                lp.width = android.widget.FrameLayout.LayoutParams.MATCH_PARENT
                lp.height = h.toInt()
                view.layoutParams = lp
                // Force minimum height so ScrollView can scroll
                view.setMinimumHeight(h.toInt())
                Log.i(
                        "ElurRenderer",
                        "[Yoga] view=${entry.key} x=$x y=$y w=$w h=$h (ScrollView child)"
                )
            } else {
                val params =
                        view.layoutParams as? FrameLayout.LayoutParams
                                ?: FrameLayout.LayoutParams(w.toInt(), h.toInt())
                params.width = w.toInt()
                params.height = h.toInt()
                // Margins are RELATIVE to the parent view, not absolute.
                // node.layoutX/layoutY are relative to the yoga parent,
                // which matches the view parent.
                params.leftMargin = node.layoutX.toInt()
                params.topMargin = node.layoutY.toInt()
                view.layoutParams = params
                Log.i("ElurRenderer", "[Yoga] view=${entry.key} x=$x y=$y w=$w h=$h")
            }
        }

        for (i in 0 until node.childCount) {
            applyYogaLayoutRecursive(node.getChildAt(i), x, y)
        }
    }
}
