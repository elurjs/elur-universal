package com.elur.universal

import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.recyclerview.widget.LinearLayoutManager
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
 * Layout de fila: los nodos internos no pasan por Yoga — se mapean a LinearLayout/FrameLayout
 * (flexDirection→orientación, padding/margin→insets, flexGrow→weight, width/height→lp, gap→ margins
 * entre hijos, alignItems/justifyContent→gravity aproximado). La raíz ocupa MATCH_PARENT ×
 * rowHeight (fija — el contrato virtual ya exige altura fija).
 */
interface ElurListHost {
    /** View por tipo IR; `key` es un pseudo-id negativo estable por nodo de plantilla. */
    fun createRowView(type: String, key: Int): View
    /** Estilos sobre la view de fila — misma aplicación que update-style. */
    fun applyRowStyles(view: View, style: Map<String, Any?>, pid: Int)
    /** Props sobre la view de fila — misma aplicación que update-props. */
    fun applyRowProps(view: View, pid: Int, props: Map<String, Any?>)
    fun loadRowImage(view: ImageView, src: String)
    /** Despacha el evento de la fila con `keyJson` mergeado en data del envelope. */
    fun dispatchRowEvent(handler: String, event: String, keyJson: String, continuous: Boolean)
    fun scheduleFrame()
}

class ElurListView(context: android.content.Context, private val host: ElurListHost) :
        FrameLayout(context) {

    private val recycler = RecyclerView(context)
    private val adapter = RowAdapter()
    private var density = resources.displayMetrics.density
    private var rowHeightPx = 0

    /** attach-event "scroll" del nodo lista → reporte {y,vh} en unidades lógicas. */
    var onScrollReport: ((y: Float, vh: Float) -> Unit)? = null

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
                        onScrollReport?.invoke(rv.computeVerticalScrollOffset() / d, rv.height / d)
                    }
                }
        )
        // Primer reporte: vh>0 llega cuando el widget mide (mismo contrato
        // que el scroll-view del path JS).
        recycler.viewTreeObserver.addOnGlobalLayoutListener {
            if (recycler.height > 0) {
                onScrollReport?.invoke(
                        recycler.computeVerticalScrollOffset() / d,
                        recycler.height / d
                )
            }
        }
    }

    fun setTemplate(templateJson: String, rowHeight: Double) {
        rowHeightPx = (rowHeight * density).toInt()
        val t = parseRow(JSONObject(templateJson))
        adapter.template = t
        adapter.notifyDataSetChanged()
    }

    fun setItems(itemsJson: String) {
        adapter.items = parseItems(JSONArray(itemsJson))
        adapter.notifyDataSetChanged()
    }

    fun splice(index: Int, removeCount: Int, itemsJson: String) {
        val inserted = if (itemsJson.isNotEmpty()) parseItems(JSONArray(itemsJson)) else emptyList()
        adapter.splice(index, removeCount, inserted)
    }

    fun updateItem(key: String, fieldsJson: String, removedJson: String) {
        adapter.updateFields(key, JSONObject(fieldsJson), removedJson)
    }

    fun move(from: Int, to: Int) {
        adapter.move(from, to)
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

    /** Pseudo-id negativo estable por NODO de plantilla (imágenes/transforms). */
    private fun rowPseudoId(t: TNode) = -(System.identityHashCode(t) and 0x3FFFFFFF) - 1

    private fun inflateRow(
            t: TNode,
            keyRef: Array<String>,
            binds: MutableList<Pair<Set<String>, (JSONObject) -> Unit>>
    ): View {
        val pid = rowPseudoId(t)
        // Contenedores flex → LinearLayout; el resto sale de la fábrica común.
        val view: View =
                when (t.type) {
                    "column" -> LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
                    "row" -> LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL }
                    "list" -> LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
                    else -> host.createRowView(t.type, pid)
                }
        // Estilo estático: layout (flex) se mapea a params/padding; lo
        // visual va por el aplicador compartido.
        applyLayoutStyle(view, t.style)
        host.applyRowStyles(view, t.style, pid)
        if (t.props.isNotEmpty()) host.applyRowProps(view, pid, t.props)
        if (view is TextView && t.staticText != null) view.text = t.staticText
        for (ev in t.events) wireEvent(view, ev, keyRef)
        // Binds por campo — cada uno declara los campos que lee, para que
        // updateFields re-bind SOLO lo que cambió (sin notifyItemChanged:
        // un tick de texto no es un "item changed" — no anima ni re-corre
        // binds ajenos como la imagen).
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
                                host.applyRowStyles(view, mapOf(k to fields.opt(f)), pid)
                            }
            )
        }
        if (view is ViewGroup) {
            val gap = (t.style["gap"] as? Number)?.toFloat()?.times(density)?.toInt() ?: 0
            t.children.forEachIndexed { i, c ->
                val child = inflateRow(c, keyRef, binds)
                val lp = childLayoutParams(view, c, i > 0, gap)
                view.addView(child, lp)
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
                host.applyRowStyles(view, label.style, rowPseudoId(label))
            }
        }
        return view
    }

    /** Layout params del hijo dentro del contenedor de fila (mini-flex). */
    private fun childLayoutParams(
            parent: View,
            c: TNode,
            withGap: Boolean,
            gap: Int
    ): ViewGroup.LayoutParams {
        val horizontal = (parent as? LinearLayout)?.orientation == LinearLayout.HORIZONTAL
        // Flexbox: el eje principal (width en row, height en column) usa
        // wrap — con flexGrow>0 la medida es 0+weight; el eje cruzado
        // estira (stretch) salvo tamaño explícito.
        val weight = (c.style["flexGrow"] as? Number)?.toFloat() ?: 0f
        val w = if (horizontal && weight > 0) 0 else dim(c.style["width"], !horizontal)
        val h = if (!horizontal && weight > 0) 0 else dim(c.style["height"], horizontal)
        val lp: ViewGroup.MarginLayoutParams =
                if (parent is LinearLayout) {
                    LinearLayout.LayoutParams(w, h).apply {
                        this.weight = weight
                        if (withGap && gap > 0) {
                            if (horizontal) marginStart = gap else topMargin = gap
                        }
                    }
                } else FrameLayout.LayoutParams(w, h)
        // margins del propio nodo (margin*)
        val m = margins(c.style)
        lp.leftMargin += m[0]
        lp.topMargin += m[1]
        lp.rightMargin += m[2]
        lp.bottomMargin += m[3]
        return lp
    }

    private fun dim(v: Any?, matchParentDefault: Boolean): Int =
            when {
                v is Number -> (v.toFloat() * density).toInt()
                matchParentDefault -> ViewGroup.LayoutParams.MATCH_PARENT
                else -> ViewGroup.LayoutParams.WRAP_CONTENT
            }

    /** [left, top, right, bottom] en px desde margin* de style. */
    private fun margins(s: Map<String, Any?>): IntArray {
        fun px(k: String) = ((s[k] as? Number)?.toFloat()?.times(density))?.toInt() ?: 0
        val all = px("margin")
        return intArrayOf(
                px("marginLeft") + all,
                px("marginTop") + all,
                px("marginRight") + all,
                px("marginBottom") + all
        )
    }

    /** Padding + gravity del contenedor desde style estático. */
    private fun applyLayoutStyle(view: View, s: Map<String, Any?>) {
        fun px(k: String) = ((s[k] as? Number)?.toFloat()?.times(density))?.toInt() ?: 0
        val pAll = px("padding")
        view.setPadding(
                px("paddingLeft") + pAll,
                px("paddingTop") + pAll,
                px("paddingRight") + pAll,
                px("paddingBottom") + pAll
        )
        (view as? LinearLayout)?.let { ll ->
            val horizontal = ll.orientation == LinearLayout.HORIZONTAL
            var g = 0
            when (s["justifyContent"]?.toString()) {
                "center" ->
                        g =
                                g or
                                        if (horizontal) android.view.Gravity.CENTER_HORIZONTAL
                                        else android.view.Gravity.CENTER_VERTICAL
                "flex-end", "end" ->
                        g =
                                g or
                                        if (horizontal) android.view.Gravity.END
                                        else android.view.Gravity.BOTTOM
                "space-between" -> {} // aproximación: sin pesos, gravity no lo expresa
            }
            when (s["alignItems"]?.toString()) {
                "center" ->
                        g =
                                g or
                                        if (horizontal) android.view.Gravity.CENTER_VERTICAL
                                        else android.view.Gravity.CENTER_HORIZONTAL
                "flex-end", "end" ->
                        g =
                                g or
                                        if (horizontal) android.view.Gravity.BOTTOM
                                        else android.view.Gravity.END
            }
            if (g != 0) ll.gravity = g
        }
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

    /** Listeners de la fila: leen la key ligada via `keyRef` (mutable por bind). */
    private fun wireEvent(view: View, ev: EvSpec, keyRef: Array<String>) {
        val keyJson = { "{\"key\":${JSONObject.quote(keyRef[0])}}" }
        when (ev.event) {
            "press" -> {
                view.isClickable = true
                view.setOnClickListener {
                    host.dispatchRowEvent(ev.handler, "press", keyJson(), ev.continuous)
                    host.scheduleFrame()
                }
            }
            "change" ->
                    (view as? android.widget.Switch)?.setOnCheckedChangeListener { _, c ->
                        host.dispatchRowEvent(
                                ev.handler,
                                "change",
                                "{\"key\":${JSONObject.quote(keyRef[0])},\"checked\":$c}",
                                ev.continuous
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
                                    host.dispatchRowEvent(
                                            ev.handler,
                                            "input",
                                            "{\"key\":${JSONObject.quote(keyRef[0])}," +
                                                    "\"text\":\"$progress\",\"progress\":$progress," +
                                                    "\"composing\":false}",
                                            ev.continuous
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
            val binds: List<Pair<Set<String>, (JSONObject) -> Unit>>
    ) : RecyclerView.ViewHolder(itemView)

    private inner class RowAdapter : RecyclerView.Adapter<RowVH>() {
        var template: TNode? = null
        var items = mutableListOf<RowItem>()
        private val stableIds = mutableMapOf<String, Long>()
        private var nextStableId = 1L

        override fun getItemCount() = items.size

        override fun getItemId(position: Int): Long =
                stableIds.getOrPut(items[position].key) { nextStableId++ }

        fun setAll(list: MutableList<RowItem>) {
            items = list
        }

        fun splice(index: Int, removeCount: Int, inserted: List<RowItem>) {
            val i = index.coerceIn(0, items.size)
            val rc = removeCount.coerceIn(0, items.size - i)
            if (rc > 0) {
                repeat(rc) { items.removeAt(i) }
                notifyItemRangeRemoved(i, rc)
            }
            if (inserted.isNotEmpty()) {
                items.addAll(i, inserted)
                notifyItemRangeInserted(i, inserted.size)
            }
        }

        fun updateFields(key: String, fields: JSONObject, removedJson: String) {
            // ADR-0054/0060: patch a nivel campo. El item se mergea
            // siempre (un bind futuro — reciclaje — lee el estado
            // completo); `removed` retira campos que el item dejó de
            // declarar (sin removal el merge conservaría el valor
            // previo). El rebind visual es quirúrgico: solo los binds
            // que leen campos del patch y solo si la fila está
            // materializada. Sin notifyItemChanged — evita el fade
            // "change" de 250ms y el rebind completo (imagen incluida)
            // por un tick de texto.
            val pos = items.indexOfFirst { it.key == key }
            if (pos < 0) return
            val merged = items[pos].fields
            val changed = fields.keys().asSequence().toMutableList()
            for (k in changed) merged.put(k, fields.get(k))
            val removed = JSONArray(removedJson)
            for (i in 0 until removed.length()) {
                val k = removed.getString(i)
                merged.remove(k)
                changed.add(k)
            }
            val vh = recycler.findViewHolderForAdapterPosition(pos) as? RowVH ?: return
            for ((deps, fn) in vh.binds) {
                if (deps.any { it in changed }) fn(merged)
            }
        }

        fun move(from: Int, to: Int) {
            if (from !in items.indices || to !in items.indices) return
            val it = items.removeAt(from)
            items.add(to, it)
            notifyItemMoved(from, to)
        }

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): RowVH {
            val t = template ?: throw IllegalStateException("set-list-items antes de template")
            val keyRef = arrayOf("")
            val binds = mutableListOf<Pair<Set<String>, (JSONObject) -> Unit>>()
            // La raíz de la fila ES la itemView — LP explícito con ancho
            // MATCH_PARENT: una view sin params llega al LayoutManager con
            // el default del parent y queda wrap-content (filas más
            // estrechas que el RecyclerView).
            val root = inflateRow(t, keyRef, binds)
            root.layoutParams =
                    RecyclerView.LayoutParams(
                            LayoutParams.MATCH_PARENT,
                            if (rowHeightPx > 0) rowHeightPx else LayoutParams.WRAP_CONTENT
                    )
            return RowVH(root, keyRef, binds)
        }

        override fun onBindViewHolder(vh: RowVH, position: Int) {
            val item = items[position]
            vh.keyRef[0] = item.key
            for ((_, fn) in vh.binds) fn(item.fields)
        }
    }
}
