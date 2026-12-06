package com.elur.universal

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.ProgressBar
import android.widget.TextView
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.ItemTouchHelper
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.PagerSnapHelper
import androidx.recyclerview.widget.RecyclerView
import org.json.JSONArray
import org.json.JSONObject

/**
 * ADR-0054 — host nativo de `list` (cap "native-list"). El RecyclerView posee ventana, recycle y
 * bind a nivel item: el reconciler emite la plantilla de fila UNA vez (IR serializable, misma forma
 * que `list.renderItem` template-mode) y después solo datos (`{key, fields}`). Cero
 * create-node/update por fila durante el scroll — el bind corre síncrono en el hilo UI.
 *
 * Contrato de plantilla (subconjunto IR):
 * - `type` → view nativa (misma fábrica que create-node).
 * - `style`/`props` → estáticas se aplican al inflar; `{kind:"signal", signal:F}` es un bind
 * ```
 *    al campo F del item (`fields[F]` en cada bind — signals desenvueltos JS-side).
 * ```
 * - `text` → string estático, o `{binding:{kind:"signal"|"template"}, initial}`: signal bindea
 * ```
 *    `fields[signal]`; template interpola `parts[]` con `fields[expressions[i].signal]`.
 * ```
 * - `events` → listeners con dispatch de `{"key": itemKey}` mergeado en data del envelope
 * ```
 *    (mismo contrato que attach-event payload en el path JS).
 * ```
 * - `children` → recursivo.
 *
 * Layout de fila (ADR-0121): un árbol Yoga por view-holder — los nodos internos se registran al
 * inflar (`ElurRowLayout.node`/`style`) y [ElurRowScope] posiciona a las hijas por los rects del
 * cálculo real (gap, justifyContent, alignItems, flexGrow, edges lógicos… todo el vocabulario del
 * wrapper). Las hojas miden su View real vía `measureRowNode`. La raíz ocupa MATCH_PARENT ×
 * rowHeight (fija — el contrato virtual ya exige altura fija).
 */
interface ElurListHost {
    /** View por tipo IR; `key` es un pseudo-id negativo estable por (holder, nodo). */
    fun createRowView(type: String, key: Int): View
    /** Estilos sobre la view de fila — misma aplicación que update-style. */
    fun applyRowStyles(view: View, style: Map<String, Any?>, pid: Int)
    /** Props sobre la view de fila — misma aplicación que update-props. */
    fun applyRowProps(view: View, pid: Int, props: Map<String, Any?>)
    fun loadRowImage(view: ImageView, src: String)
    /**
     * Despacha el evento de la fila con `keyJson` mergeado en data del envelope. `itemKey`+`origin`
     * (U08): la clave alimenta la coalescencia por fila (dos filas con el mismo handler continuo no
     * se descartan) y el origen es honesto — un write programático de `progress` reporta "program",
     * no "user".
     */
    fun dispatchRowEvent(
            handler: String,
            event: String,
            keyJson: String,
            continuous: Boolean,
            itemKey: String,
            origin: String
    )
    fun scheduleFrame()
}

class ElurListView(context: android.content.Context, private val host: ElurListHost) :
        FrameLayout(context) {

    private val recycler = RecyclerView(context)
    private val adapter = RowAdapter()
    private var density = resources.displayMetrics.density
    private var rowHeightPx = 0
    private var rowHeightLogical = 0f
    /** Árboles Yoga vivos de los holders — se liberan en release()/template swap (ADR-0121). */
    private val liveTrees = mutableSetOf<ElurRowLayout.RowTree>()
    /** Último {y,vh} reportado — dedup del layout listener (ver init). */
    private var lastReportedY = -1f
    private var lastReportedX = -1f
    private var lastReportedVh = -1f
    private var lastReportedVw = -1f
    private var isHorizontal = false
    private var isInverted = false
    private var columnCount = 1
    private var isPaging = false
    private var snapHelper: PagerSnapHelper? = null
    private var refreshSpinner: ProgressBar? = null
    private var pullStartY = -1f
    private var pullArmed = false

    /** attach-event "scroll" del nodo lista → reporte {y,x,vh,vw,ch,cw} en unidades lógicas. */
    var onScrollReport: ((y: Float, x: Float, vh: Float, vw: Float, ch: Float, cw: Float) -> Unit)? = null

    /** Acción declarativa de gesto swipe horizontal en filas (ADR-0242). */
    data class SwipeActionSpec(
        val id: String,
        val label: String,
        val color: Int,
    )

    private var swipeLeftAction: SwipeActionSpec? = null
    private var swipeRightAction: SwipeActionSpec? = null
    private var swipeHelper: ItemTouchHelper? = null

    /** attach-event "refresh" del nodo lista → gesto pull-to-refresh en borde inicial. */
    var onRefreshTrigger: (() -> Unit)? = null

    /** attach-event "swipeAction" del nodo lista → gesto swipe horizontal en fila (ADR-0242). */
    var onSwipeAction: ((itemKey: String, actionId: String, direction: String) -> Unit)? = null

    /**
     * ADR-0087 §scroll — reporte directo al contexto UI de worklets: el offset alimenta el signal
     * `__scroll_<listId>` sin cruzar el JsThread. Coexiste con onScrollReport: el handler JS recibe
     * su envelope por el path normal (si lo hay), este canal solo despierta al segundo contexto.
     */
    var uiScrollReport: ((y: Float) -> Unit)? = null

    /**
     * ADR-0087 §bind — hook de row-worklet: corre DENTRO del bind (ya en el hilo UI) con el
     * itemView siendo bindeado — la fila nace transformada. Reciclaje: el eval arranca de identidad
     * compositor (el worklet es puro por posición); sin reset una fila rebindeada arrastraría el
     * transform del bind anterior.
     */
    var uiBindRow: ((view: View, pos: Int) -> Unit)? = null

    init {
        recycler.layoutManager = LinearLayoutManager(context)
        // setHasStableIds antes de asignar el adapter: una vez registrado
        // ya tiene observers y el flag es inmutable (IllegalStateException).
        adapter.setHasStableIds(true)
        recycler.adapter = adapter
        // ADR-0054: las updates de campo (list-update) re-bindean datos —
        // no son un "cambio de item" semántico. Sin esto cada list-update
        // disparaba la animación change (fade cruzado ~250ms) del
        // DefaultItemAnimator: un like = 15 frames de alpha-blend por fila.
        // Insert/remove/move siguen animados por el ItemAnimator.
        (recycler.itemAnimator as? androidx.recyclerview.widget.SimpleItemAnimator)
                ?.supportsChangeAnimations = false
        // La lista ES la scroller — no participa en nested scrolling con
        // un ancestro (un fling dentro de un ScrollView host quedaría
        // repartido entre dos scrollers).
        recycler.isNestedScrollingEnabled = false
        addView(recycler, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        val d = density
        recycler.addOnScrollListener(
                object : RecyclerView.OnScrollListener() {
                    override fun onScrolled(rv: RecyclerView, dx: Int, dy: Int) {
                        val y = rv.computeVerticalScrollOffset() / d
                        val x = rv.computeHorizontalScrollOffset() / d
                        val vh = rv.height / d
                        val vw = rv.width / d
                        val ch = rv.computeVerticalScrollRange() / d
                        val cw = rv.computeHorizontalScrollRange() / d
                        onScrollReport?.invoke(y, x, vh, vw, ch, cw)
                        uiScrollReport?.invoke(if (isHorizontal) x else y)
                    }
                }
        )
        recycler.viewTreeObserver.addOnGlobalLayoutListener {
            if (recycler.height > 0 || recycler.width > 0) {
                val y = recycler.computeVerticalScrollOffset() / d
                val x = recycler.computeHorizontalScrollOffset() / d
                val vh = recycler.height / d
                val vw = recycler.width / d
                if (y != lastReportedY || x != lastReportedX ||
                        vh != lastReportedVh || vw != lastReportedVw) {
                    lastReportedY = y
                    lastReportedX = x
                    lastReportedVh = vh
                    lastReportedVw = vw
                    val ch = recycler.computeVerticalScrollRange() / d
                    val cw = recycler.computeHorizontalScrollRange() / d
                    onScrollReport?.invoke(y, x, vh, vw, ch, cw)
                }
            }
        }
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (onRefreshTrigger != null && !isHorizontal) {
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    if (!recycler.canScrollVertically(-1)) {
                        pullStartY = ev.y
                        pullArmed = false
                    } else {
                        pullStartY = -1f
                    }
                }
                MotionEvent.ACTION_MOVE -> {
                    if (pullStartY >= 0f) {
                        if (recycler.canScrollVertically(-1)) {
                            pullStartY = -1f
                            pullArmed = false
                        } else {
                            pullArmed = (ev.y - pullStartY) >= 56f * density
                        }
                    }
                }
                MotionEvent.ACTION_UP -> {
                    if (pullArmed) {
                        pullArmed = false
                        pullStartY = -1f
                        onRefreshTrigger?.invoke()
                    }
                }
                MotionEvent.ACTION_CANCEL -> {
                    pullStartY = -1f
                    pullArmed = false
                }
            }
        }
        return super.dispatchTouchEvent(ev)
    }

    fun applyListConfig(horizontal: Boolean, inverted: Boolean, columns: Int, paging: Boolean) {
        val cols = columns.coerceAtLeast(1)
        val layoutChanged =
                horizontal != isHorizontal || inverted != isInverted || cols != columnCount
        isHorizontal = horizontal
        isInverted = inverted
        columnCount = cols
        if (layoutChanged) {
            val orientation = if (horizontal) RecyclerView.HORIZONTAL else RecyclerView.VERTICAL
            recycler.layoutManager =
                    if (cols > 1) {
                        GridLayoutManager(context, cols, orientation, inverted)
                    } else {
                        LinearLayoutManager(context, orientation, inverted).apply {
                            stackFromEnd = inverted
                        }
                    }
            adapter.templateVersion++
            adapter.notifyDataSetChanged()
        }
        if (paging != isPaging) {
            isPaging = paging
            if (paging) {
                if (snapHelper == null) snapHelper = PagerSnapHelper()
                snapHelper?.attachToRecyclerView(recycler)
            } else {
                snapHelper?.attachToRecyclerView(null)
            }
        }
    }

    fun setRefreshing(refreshing: Boolean) {
        if (refreshing && refreshSpinner == null) {
            val size = (28 * density).toInt()
            val pb = ProgressBar(context).apply { isIndeterminate = true }
            val lp = LayoutParams(size, size).apply {
                gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
                topMargin = (8 * density).toInt()
            }
            addView(pb, lp)
            refreshSpinner = pb
        }
        refreshSpinner?.visibility = if (refreshing) View.VISIBLE else View.GONE
    }

    /** ADR-0242 — configura acciones nativas de swipe horizontal vía `ItemTouchHelper`. */
    fun setSwipeActions(left: SwipeActionSpec?, right: SwipeActionSpec?) {
        swipeLeftAction = left
        swipeRightAction = right
        swipeHelper?.attachToRecyclerView(null)
        swipeHelper = null
        if (left == null && right == null) return
        val dirs = (if (left != null) ItemTouchHelper.LEFT else 0) or
                (if (right != null) ItemTouchHelper.RIGHT else 0)
        val bgPaint = Paint()
        val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 14f * density
            isFakeBoldText = true
        }
        val helper = ItemTouchHelper(object : ItemTouchHelper.SimpleCallback(0, dirs) {
            override fun onMove(
                rv: RecyclerView,
                vh: RecyclerView.ViewHolder,
                target: RecyclerView.ViewHolder,
            ): Boolean = false

            override fun onSwiped(vh: RecyclerView.ViewHolder, direction: Int) {
                val pos = vh.bindingAdapterPosition
                val itemKey = if (pos >= 0 && pos < adapter.items.size) adapter.items[pos].key else ""
                val spec = if (direction == ItemTouchHelper.LEFT) swipeLeftAction else swipeRightAction
                val dirName = if (direction == ItemTouchHelper.LEFT) "left" else "right"
                if (spec != null && itemKey.isNotEmpty()) {
                    onSwipeAction?.invoke(itemKey, spec.id, dirName)
                }
                if (pos >= 0) adapter.notifyItemChanged(pos)
            }

            override fun onChildDraw(
                c: Canvas,
                rv: RecyclerView,
                vh: RecyclerView.ViewHolder,
                dX: Float,
                dY: Float,
                actionState: Int,
                isCurrentlyActive: Boolean,
            ) {
                val iv = vh.itemView
                val spec = if (dX < 0) swipeLeftAction else if (dX > 0) swipeRightAction else null
                if (spec != null && kotlin.math.abs(dX) > 4f) {
                    bgPaint.color = spec.color
                    if (dX < 0) {
                        c.drawRect(iv.right + dX, iv.top.toFloat(), iv.right.toFloat(), iv.bottom.toFloat(), bgPaint)
                        val tw = textPaint.measureText(spec.label)
                        val tx = (iv.right - 20f * density - tw).coerceAtLeast(iv.right + dX + 12f * density)
                        val ty = iv.top + (iv.height + textPaint.textSize) / 2f - 3f * density
                        c.drawText(spec.label, tx, ty, textPaint)
                    } else {
                        c.drawRect(iv.left.toFloat(), iv.top.toFloat(), iv.left + dX, iv.bottom.toFloat(), bgPaint)
                        val tx = iv.left + 20f * density
                        val ty = iv.top + (iv.height + textPaint.textSize) / 2f - 3f * density
                        c.drawText(spec.label, tx, ty, textPaint)
                    }
                }
                super.onChildDraw(c, rv, vh, dX, dY, actionState, isCurrentlyActive)
            }
        })
        helper.attachToRecyclerView(recycler)
        swipeHelper = helper
    }

    fun scrollToLogicalX(x: Float) {
        val lm = recycler.layoutManager as? LinearLayoutManager ?: return
        if (isHorizontal && rowHeightLogical > 0f) {
            val count = adapter.itemCount
            if (count == 0) return
            val pos =
                    kotlin.math
                            .floor((x / rowHeightLogical).toDouble())
                            .toInt()
                            .coerceIn(0, count - 1)
            val offsetPx = -((x - pos * rowHeightLogical) * density).toInt()
            lm.scrollToPositionWithOffset(pos, offsetPx)
        } else {
            val targetPx = (x * density).toInt()
            recycler.scrollBy(targetPx - recycler.computeHorizontalScrollOffset(), 0)
        }
    }

    /**
     * ADR-0148 — restore de scroll: `y` lógica → posición de fila + offset intra-fila. Antes del
     * primer layout el LayoutManager lo retiene como scroll pendiente y lo aplica al medir. Fuera
     * de rango se clampea al borde más cercano del dataset actual.
     */
    fun scrollToLogical(y: Float) {
        val lm = recycler.layoutManager as? LinearLayoutManager ?: return
        if (rowHeightLogical > 0f) {
            val count = adapter.itemCount
            if (count == 0) return
            val pos =
                    kotlin.math
                            .floor((y / rowHeightLogical).toDouble())
                            .toInt()
                            .coerceIn(0, count - 1)
            val offsetPx = -((y - pos * rowHeightLogical) * density).toInt()
            lm.scrollToPositionWithOffset(pos, offsetPx)
        } else {
            // Sin rowHeight (lista no virtual): desplazamiento directo.
            val targetPx = (y * density).toInt()
            recycler.scrollBy(0, targetPx - recycler.computeVerticalScrollOffset())
        }
    }

    fun setTemplate(template: JSONObject, rowHeight: Double) {
        rowHeightPx = (rowHeight * density).toInt()
        rowHeightLogical = rowHeight.toFloat()
        // Los holders de la plantilla previa se scrappean con ella —
        // sus árboles Yoga mueren aquí (los nuevos se crean al inflar).
        liveTrees.forEach { ElurRowLayout.treeFree(it) }
        liveTrees.clear()
        val t = parseRow(template)
        indexTree(t, intArrayOf(0))
        // ADR-0062: la versión de plantilla ES el viewType. Un cambio de
        // plantilla con notifyDataSetChanged solo re-bindea los holders
        // existentes sobre su estructura vieja; con viewType distinto
        // RecyclerView no puede reciclarlos y los reinfla con el nuevo
        // árbol.
        adapter.templateVersion++
        adapter.template = t
        adapter.notifyDataSetChanged()
    }

    /** Asigna `idx` DFS a cada nodo — base del pseudo-id por instancia. */
    private fun indexTree(t: TNode, next: IntArray) {
        t.idx = next[0]++
        for (c in t.children) indexTree(c, next)
    }

    fun setItems(items: JSONArray) {
        adapter.setAll(parseItems(items))
        adapter.notifyDataSetChanged()
    }

    fun splice(index: Int, removeCount: Int, items: JSONArray) {
        val inserted = if (items.length() > 0) parseItems(items) else emptyList()
        // Hop adapter de la traza DoD — la op del commit aterriza en el
        // RecyclerView (notify* dentro de adapter.splice).
        if (ElurTrace.enabled) {
            android.util.Log.i(
                    "ElurTrace",
                    "[trace] adapter splice index=$index rm=$removeCount add=${inserted.size}"
            )
        }
        adapter.splice(index, removeCount, inserted)
    }

    fun updateItem(key: String, fields: JSONObject, removed: JSONArray) {
        if (ElurTrace.enabled) {
            android.util.Log.i("ElurTrace", "[trace] adapter update key=$key")
        }
        adapter.updateFields(key, fields, removed)
    }

    fun move(from: Int, to: Int) {
        if (ElurTrace.enabled) {
            android.util.Log.i("ElurTrace", "[trace] adapter move $from→$to")
        }
        adapter.move(from, to)
    }

    /** Libera los árboles Yoga de los holders — el renderer lo llama al morir el nodo lista. */
    fun release() {
        liveTrees.forEach { ElurRowLayout.treeFree(it) }
        liveTrees.clear()
    }

    // ── Modelo de datos del adapter ──────────────────────────────────

    private class RowItem(val key: String, val fields: JSONObject)

    private fun parseItems(arr: JSONArray): MutableList<RowItem> {
        val out = ArrayList<RowItem>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            out.add(RowItem(o.getString("key"), o.optJSONObject("fields") ?: JSONObject()))
        }
        return out
    }

    // ── Plantilla compilada ──────────────────────────────────────────

    private class EvSpec(val event: String, val handler: String, val continuous: Boolean)

    private class TNode(
            val type: String,
            /** Índice DFS dentro de la plantilla — parte del pseudo-id por instancia. */
            var idx: Int = 0,
            val style: MutableMap<String, Any?>,
            val styleBinds: MutableList<Pair<String, String>>,
            val props: MutableMap<String, Any?>,
            val propBinds: MutableList<Pair<String, String>>,
            var staticText: String?,
            var textField: String?,
            var textParts: List<String>?,
            var textExprs: List<String>?,
            val events: MutableList<EvSpec>,
            val children: MutableList<TNode>
    )

    private fun parseRow(o: JSONObject): TNode {
        val n =
                TNode(
                        type = o.getString("type"),
                        style = mutableMapOf(),
                        styleBinds = mutableListOf(),
                        props = mutableMapOf(),
                        propBinds = mutableListOf(),
                        staticText = null,
                        textField = null,
                        textParts = null,
                        textExprs = null,
                        events = mutableListOf(),
                        children = mutableListOf()
                )
        o.optJSONObject("style")?.let { s ->
            for (k in s.keys()) {
                val v = s.get(k)
                if (v is JSONObject && v.optString("kind") == "signal") {
                    n.styleBinds.add(k to v.getString("signal"))
                } else {
                    n.style[k] = v
                }
            }
        }
        o.optJSONObject("props")?.let { p ->
            for (k in p.keys()) {
                val v = p.get(k)
                if (v is JSONObject && v.optString("kind") == "signal") {
                    n.propBinds.add(k to v.getString("signal"))
                } else {
                    n.props[k] = v
                }
            }
        }
        when (val t = o.opt("text")) {
            is String -> n.staticText = t
            is JSONObject -> {
                val b = t.optJSONObject("binding")
                if (b != null) {
                    when (b.optString("kind")) {
                        "signal", "computed" -> n.textField = b.getString("signal")
                        "template" -> {
                            val parts = b.optJSONArray("parts")
                            val exprs = b.optJSONArray("expressions")
                            n.textParts =
                                    (0 until (parts?.length() ?: 0)).map { parts!!.getString(it) }
                            n.textExprs =
                                    (0 until (exprs?.length() ?: 0)).map {
                                        exprs!!.getJSONObject(it).getString("signal")
                                    }
                        }
                    }
                }
            }
        }
        o.optJSONObject("events")?.let { ev ->
            for (name in ev.keys()) {
                val eb = ev.getJSONObject(name)
                n.events.add(
                        EvSpec(name, eb.getString("handler"), eb.optString("class") == "continuous")
                )
            }
        }
        o.optJSONArray("children")?.let { arr ->
            for (i in 0 until arr.length()) n.children.add(parseRow(arr.getJSONObject(i)))
        }
        return n
    }

    // ── Inflado + bind ───────────────────────────────────────────────

    /**
     * Pseudo-id negativo por (holder, nodo de plantilla): recursos keyed por id en el aplicador
     * (textTransforms) son por INSTANCIA — con un id por nodo compartido entre holders, un bind de
     * transform en la fila A pisaría la entrada de la fila B (mismo nodo, mismo id). `seq` es la
     * secuencia de creación del holder.
     */
    private fun rowPseudoId(seq: Int, t: TNode) = -(seq * 0x10000 + t.idx) - 1

    private fun inflateRow(
            t: TNode,
            keyRef: Array<String>,
            binds: MutableList<Pair<Set<String>, (JSONObject) -> Unit>>,
            guard: BooleanArray,
            seq: Int,
            tree: ElurRowLayout.RowTree,
            parentKey: Int
    ): View {
        val pid = rowPseudoId(seq, t)
        // ADR-0121: contenedores → ElurRowScope (posiciona por rects del
        // árbol); el resto sale de la fábrica común.
        val view: View =
                when (t.type) {
                    "column", "row", "list" ->
                            ElurRowScope(context).apply {
                                rowTree = tree
                                nodeKey = pid
                            }
                    "switch" -> {
                        val v = t.props["variant"]?.toString()
                        val rowType =
                                if (v == "checkbox" || v == "radio") "switch:$v" else "switch"
                        host.createRowView(rowType, pid)
                    }
                    else -> host.createRowView(t.type, pid)
                }
        ElurRowLayout.node(tree, pid, parentKey, t.type)
        tree.views[pid] = view
        // Estilo estático: todo al nodo Yoga EXCEPTO padding en hojas —
        // ahí es visual (setPadding entra en la medida intrínseca;
        // mandarlo además a Yoga doblaría el inset). En contenedores el
        // padding es puro Yoga (el padding de la ViewGroup es inerte).
        val isScope = view is ElurRowScope
        for ((k, v) in t.style) {
            if (!isScope && k.startsWith("padding")) applyRowPadding(view, mapOf(k to v))
            else ElurRowLayout.style(tree, pid, k, v)
        }
        host.applyRowStyles(view, t.style, pid)
        if (t.props.isNotEmpty()) host.applyRowProps(view, pid, t.props)
        if (view is TextView && t.staticText != null) view.text = t.staticText
        for (ev in t.events) wireEvent(view, ev, keyRef, guard)
        // Binds por campo — cada uno declara los campos que lee: un
        // list-update re-bind solo los binds que leen campos del patch
        // (ADR-0060/0062 — vía notifyItemChanged con payload).
        if (view is TextView && (t.textField != null || t.textParts != null)) {
            val deps = if (t.textField != null) setOf(t.textField!!) else t.textExprs!!.toSet()
            binds.add(deps to { fields -> view.text = resolveText(t, fields) })
        }
        for ((k, f) in t.propBinds) {
            binds.add(
                    setOf(f) to
                            { fields ->
                                val v = fields.opt(f)
                                if (k == "src" && view is ImageView) {
                                    host.loadRowImage(view, v?.toString() ?: "")
                                } else {
                                    host.applyRowProps(view, pid, mapOf(k to v))
                                }
                            }
            )
        }
        for ((k, f) in t.styleBinds) {
            binds.add(
                    setOf(f) to
                            { fields ->
                                val v = fields.opt(f)
                                // ADR-0121: bind de style que toca layout
                                // parchea el nodo Yoga (misma key, mismo
                                // contrato — null resetea a Undefined).
                                // padding en hoja queda visual (feeds la
                                // medida intrínseca, no el nodo).
                                if (k in ROW_LAYOUT_BIND_KEYS) {
                                    if (!isScope && k.startsWith("padding")) {
                                        applyRowPadding(view, mapOf(k to v))
                                    } else {
                                        ElurRowLayout.style(tree, pid, k, v)
                                    }
                                    view.requestLayout()
                                } else {
                                    host.applyRowStyles(view, mapOf(k to v), pid)
                                }
                            }
            )
        }
        if (view is ElurRowScope) {
            for (c in t.children) {
                val child = inflateRow(c, keyRef, binds, guard, seq, tree, pid)
                view.addKeyedChild(child, rowPseudoId(seq, c))
            }
        } else if (view is android.widget.Button) {
            // Contrato del aplicador (insertChild): el hijo text de un
            // button no es una view — se aplana como label del botón.
            val label = t.children.firstOrNull { it.type == "text" }
            if (label != null) {
                if (label.staticText != null) view.text = label.staticText
                if (label.textField != null || label.textParts != null) {
                    val deps =
                            if (label.textField != null) setOf(label.textField!!)
                            else label.textExprs!!.toSet()
                    binds.add(deps to { fields -> view.text = resolveText(label, fields) })
                }
                host.applyRowStyles(view, label.style, rowPseudoId(seq, label))
                val labelPid = rowPseudoId(seq, label)
                for ((k, f) in label.styleBinds) {
                    binds.add(
                            setOf(f) to
                                    { fields ->
                                        host.applyRowStyles(
                                                view,
                                                mapOf(k to fields.opt(f)),
                                                labelPid
                                        )
                                    }
                    )
                }
            }
        }
        return view
    }

    /**
     * Keys de style que cambian geometría — un bind reactivo sobre ellas parchea el nodo Yoga, no
     * solo repinta (U12/ADR-0121).
     */
    private val ROW_LAYOUT_BIND_KEYS =
            setOf(
                    "width",
                    "height",
                    "minWidth",
                    "maxWidth",
                    "minHeight",
                    "maxHeight",
                    "flexGrow",
                    "flexShrink",
                    "flexBasis",
                    "gap",
                    "rowGap",
                    "columnGap",
                    "margin",
                    "marginTop",
                    "marginRight",
                    "marginBottom",
                    "marginLeft",
                    "padding",
                    "paddingTop",
                    "paddingRight",
                    "paddingBottom",
                    "paddingLeft"
            )

    /**
     * Padding visual sobre una HOJA de fila (text/image/button): queda en la View porque entra en
     * su medida intrínseca — mandarlo además al nodo Yoga doblaría el inset. Longhand hace override
     * del shorthand (CSS), no suma. `null` → 0 (reset al reciclar).
     */
    private fun applyRowPadding(view: View, s: Map<String, Any?>) {
        fun px(k: String, fallback: Int) =
                ((s[k] as? Number)?.toFloat()?.times(density))?.toInt() ?: fallback
        val pAll = px("padding", 0)
        view.setPadding(
                px("paddingLeft", pAll),
                px("paddingTop", pAll),
                px("paddingRight", pAll),
                px("paddingBottom", pAll)
        )
    }

    private fun resolveText(t: TNode, fields: JSONObject): String {
        t.textField?.let {
            return fields.opt(it)?.toString() ?: ""
        }
        val parts = t.textParts ?: return ""
        val exprs = t.textExprs ?: emptyList()
        val sb = StringBuilder()
        for (i in parts.indices) {
            sb.append(parts[i])
            if (i < exprs.size) sb.append(fields.opt(exprs[i])?.toString() ?: "")
        }
        return sb.toString()
    }

    /**
     * Listeners de la fila: leen la key ligada via `keyRef` (mutable por bind). `guard` suprime el
     * eco programático: un bind que escribe `isChecked`/`progress` dispara el listener
     * sincrónicamente — sin guardia cada reciclaje emitiría un change/input espurio hacia la key
     * nueva (ADR-0062).
     */
    private fun wireEvent(view: View, ev: EvSpec, keyRef: Array<String>, guard: BooleanArray) {
        val keyJson = { "{\"key\":${JSONObject.quote(keyRef[0])}}" }
        // R4.7 §1.4: las vistas interactivas de la fila (<48dp: botones de
        // 40dp, switches) obtienen el mismo target expandido que el renderer
        // — el delegate vive en el padre y sobrevive al reciclaje (el rebind
        // solo refresca su rect). post: el rect se computa tras el layout.
        view.post { ElurTouchTargets.register(view) }
        when (ev.event) {
            "press" -> {
                view.isClickable = true
                view.setOnClickListener {
                    if (guard[0]) return@setOnClickListener
                    host.dispatchRowEvent(
                            ev.handler,
                            "press",
                            keyJson(),
                            ev.continuous,
                            keyRef[0],
                            "user"
                    )
                    host.scheduleFrame()
                }
            }
            // ADR-0179: long-press en filas template (seleccionar un item es el caso típico).
            // El touch-down da las coordenadas; true consume el gesto (el UP no es press).
            "longPress" -> {
                val down = floatArrayOf(Float.NaN, Float.NaN)
                view.setOnTouchListener { _, e ->
                    if (e.actionMasked == android.view.MotionEvent.ACTION_DOWN) {
                        down[0] = e.x
                        down[1] = e.y
                    }
                    false
                }
                view.setOnLongClickListener {
                    if (guard[0]) return@setOnLongClickListener false
                    val d = view.resources.displayMetrics.density
                    val x = (if (down[0].isNaN()) view.width / 2f else down[0]) / d
                    val y = (if (down[1].isNaN()) view.height / 2f else down[1]) / d
                    host.dispatchRowEvent(
                            ev.handler,
                            "longPress",
                            "{\"key\":${JSONObject.quote(keyRef[0])},\"x\":$x,\"y\":$y}",
                            ev.continuous,
                            keyRef[0],
                            "user"
                    )
                    host.scheduleFrame()
                    true
                }
            }
            "change" ->
                    (view as? android.widget.Switch)?.setOnCheckedChangeListener { _, c ->
                        if (guard[0]) return@setOnCheckedChangeListener
                        host.dispatchRowEvent(
                                ev.handler,
                                "change",
                                "{\"key\":${JSONObject.quote(keyRef[0])},\"checked\":$c}",
                                ev.continuous,
                                keyRef[0],
                                "user"
                        )
                        host.scheduleFrame()
                    }
            "input" ->
                    (view as? android.widget.SeekBar)?.setOnSeekBarChangeListener(
                            object : android.widget.SeekBar.OnSeekBarChangeListener {
                                override fun onProgressChanged(
                                        sb: android.widget.SeekBar?,
                                        progress: Int,
                                        fromUser: Boolean
                                ) {
                                    if (guard[0]) return
                                    // Origen honesto (U08): un write
                                    // programático de progress no se
                                    // reporta como interacción.
                                    host.dispatchRowEvent(
                                            ev.handler,
                                            "input",
                                            "{\"key\":${JSONObject.quote(keyRef[0])}," +
                                                    "\"text\":\"$progress\",\"progress\":$progress," +
                                                    "\"composing\":false}",
                                            ev.continuous,
                                            keyRef[0],
                                            if (fromUser) "user" else "program"
                                    )
                                    host.scheduleFrame()
                                }
                                override fun onStartTrackingTouch(sb: android.widget.SeekBar?) {}
                                override fun onStopTrackingTouch(sb: android.widget.SeekBar?) {}
                            }
                    )
        }
    }

    // ── Adapter ──────────────────────────────────────────────────────

    private inner class RowVH(
            itemView: View,
            val keyRef: Array<String>,
            /** (campos leídos, aplicador) — deps permiten el rebind parcial. */
            val binds: List<Pair<Set<String>, (JSONObject) -> Unit>>,
            /** true mientras corren binds — suprime ecos programáticos de listeners. */
            val bindGuard: BooleanArray
    ) : RecyclerView.ViewHolder(itemView)

    private inner class RowAdapter : RecyclerView.Adapter<RowVH>() {
        var template: TNode? = null
        /** Parte del viewType — holders de una plantilla previa no se reciclan. */
        var templateVersion = 0
        var items = mutableListOf<RowItem>()
        private val stableIds = mutableMapOf<String, Long>()
        private var nextStableId = 1L

        /** Índice key→posición mantenido con cada cambio estructural (ADR-0062: update O(1)). */
        private val keyToIndex = HashMap<String, Int>()

        private var holderSeq = 0

        override fun getItemCount() = items.size

        override fun getItemId(position: Int): Long =
                stableIds.getOrPut(items[position].key) { nextStableId++ }

        override fun getItemViewType(position: Int) = templateVersion

        private fun reindex() {
            keyToIndex.clear()
            items.forEachIndexed { i, it -> keyToIndex[it.key] = i }
        }

        fun setAll(list: MutableList<RowItem>) {
            items = list
            // El id por key es estable mientras el item vive; keys que ya
            // no están en el modelo no conservan id ni índice.
            val live = list.mapTo(HashSet()) { it.key }
            stableIds.keys.retainAll(live)
            reindex()
        }

        fun splice(index: Int, removeCount: Int, inserted: List<RowItem>) {
            val i = index.coerceIn(0, items.size)
            val rc = removeCount.coerceIn(0, items.size - i)
            if (rc > 0) {
                repeat(rc) {
                    stableIds.remove(items[i].key)
                    items.removeAt(i)
                }
                notifyItemRangeRemoved(i, rc)
            }
            if (inserted.isNotEmpty()) {
                items.addAll(i, inserted)
                notifyItemRangeInserted(i, inserted.size)
            }
            reindex()
        }

        fun updateFields(key: String, fields: JSONObject, removed: JSONArray) {
            // ADR-0060/0062: merge del modelo siempre (un bind futuro lee
            // el estado completo); `removed` retira campos que el item
            // dejó de declarar. La invalidación es notifyItemChanged con
            // payload = campos del patch: marca dirty al holder sea cual
            // sea su estado — attached (rebind parcial por payloads),
            // scrap/prefetch (rebind al volver). El bind manual por
            // findViewHolderForAdapterPosition dejaba al holder cacheado
            // volver con el campo viejo. post() porque notify* durante
            // layout/scroll lanza IllegalStateException — un like durante
            // un fling cae dentro de un layout pass.
            val pos = keyToIndex[key] ?: return
            val merged = items[pos].fields
            val changed = fields.keys().asSequence().toMutableList()
            for (k in changed) merged.put(k, fields.get(k))
            for (i in 0 until removed.length()) {
                val k = removed.getString(i)
                merged.remove(k)
                changed.add(k)
            }
            if (changed.isEmpty()) return
            recycler.post {
                // La posición se re-resuelve: un splice posterior en el
                // mismo batch pudo mover el item antes de este notify.
                val p = keyToIndex[key] ?: return@post
                notifyItemChanged(p, changed)
            }
        }

        fun move(from: Int, to: Int) {
            if (from !in items.indices || to !in items.indices) return
            val it = items.removeAt(from)
            items.add(to, it)
            notifyItemMoved(from, to)
            reindex()
        }

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): RowVH {
            val t = template ?: throw IllegalStateException("set-list-items antes de template")
            val keyRef = arrayOf("")
            val guard = booleanArrayOf(false)
            val binds = mutableListOf<Pair<Set<String>, (JSONObject) -> Unit>>()
            // La raíz de la fila ES la itemView — LP explícito con ancho
            // MATCH_PARENT: una view sin params llega al LayoutManager con
            // el default del parent y queda wrap-content (filas más
            // estrechas que el RecyclerView).
            // ADR-0121: un árbol Yoga por holder — la plantilla se
            // registra al inflar y los binds la parchean por pseudo-id.
            val tree = ElurRowLayout.treeCreate()
            liveTrees.add(tree)
            val seq = holderSeq++
            val root = inflateRow(t, keyRef, binds, guard, seq, tree, 0)
            (root as? ElurRowScope)?.apply {
                isTreeRoot = true
                fixedHeightPx = if (!isHorizontal) rowHeightPx else 0
            }
            if (rowHeightLogical > 0f) {
                ElurRowLayout.style(
                        tree,
                        rowPseudoId(seq, t),
                        if (isHorizontal) "width" else "height",
                        rowHeightLogical,
                )
            }
            collectImageViews(root)
            root.layoutParams =
                    if (isHorizontal) {
                        RecyclerView.LayoutParams(
                                if (rowHeightPx > 0) rowHeightPx else LayoutParams.WRAP_CONTENT,
                                LayoutParams.MATCH_PARENT,
                        )
                    } else {
                        RecyclerView.LayoutParams(
                                LayoutParams.MATCH_PARENT,
                                if (rowHeightPx > 0) rowHeightPx else LayoutParams.WRAP_CONTENT,
                        )
                    }
            return RowVH(root, keyRef, binds, guard)
        }

        override fun onBindViewHolder(vh: RowVH, position: Int) {
            val item = items[position]
            vh.keyRef[0] = item.key
            vh.bindGuard[0] = true
            try {
                for ((_, fn) in vh.binds) fn(item.fields)
            } finally {
                vh.bindGuard[0] = false
            }
            // ADR-0087 §bind — el row-worklet evalúa tras los binds de
            // datos, sobre el itemView ya bindeado (transform por
            // posición aplicado antes del primer dibujo de la fila).
            uiBindRow?.invoke(vh.itemView, position)
        }

        override fun onBindViewHolder(vh: RowVH, position: Int, payloads: MutableList<Any>) {
            if (payloads.isEmpty()) {
                onBindViewHolder(vh, position)
                return
            }
            // Payload = campos del patch (list-update): rebind parcial —
            // solo binds que leen un campo cambiado. RecyclerView acumula
            // los payloads de notifies consecutivos en esta lista.
            val item = items[position]
            vh.keyRef[0] = item.key
            val changed = HashSet<String>()
            for (p in payloads) @Suppress("UNCHECKED_CAST")
            (p as? List<String>)?.let { changed.addAll(it) }
            vh.bindGuard[0] = true
            try {
                for ((deps, fn) in vh.binds) {
                    if (deps.any { it in changed }) fn(item.fields)
                }
            } finally {
                vh.bindGuard[0] = false
            }
            uiBindRow?.invoke(vh.itemView, position)
        }

        override fun onViewRecycled(vh: RowVH) {
            // Estado efímero por instancia (ADR-0062): sin reset una fila
            // reciclada puede reaparecer pressed/focused o con el ripple
            // a medio camino. Los campos ligados no se tocan — el rebind
            // los escribe.
            resetViewState(vh.itemView)
        }
    }

    /**
     * ImageViews creados para holders de esta lista (U17/ADR-0071): el renderer los usa para purgar
     * waiters de imagen cuando el nodo de la lista muere — los pseudo-ids negativos no existen en
     * `views`, así que la purga va por identidad de vista.
     */
    private val holderImageViews =
            java.util.Collections.newSetFromMap(
                    java.util.WeakHashMap<android.widget.ImageView, Boolean>()
            )

    private fun collectImageViews(root: View) {
        if (root is android.widget.ImageView) holderImageViews.add(root)
        (root as? ViewGroup)?.let { g ->
            for (i in 0 until g.childCount) collectImageViews(g.getChildAt(i))
        }
    }

    /**
     * Vistas de imagen de todos los holders creados (para purga al destruir la lista). WeakHashMap:
     * un holder GC'd sale solo.
     */
    fun collectImageViews(): Set<android.widget.ImageView> = holderImageViews

    private fun resetViewState(v: View) {
        v.isPressed = false
        v.isSelected = false
        v.isActivated = false
        v.isHovered = false
        v.jumpDrawablesToCurrentState()
        if (v.hasFocus()) v.clearFocus()
        (v as? ViewGroup)?.let { g ->
            for (i in 0 until g.childCount) resetViewState(g.getChildAt(i))
        }
    }
}
