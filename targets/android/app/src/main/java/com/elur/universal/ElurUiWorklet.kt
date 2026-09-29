package com.elur.universal

import android.annotation.SuppressLint
import android.view.Choreographer
import android.view.View
import org.json.JSONObject

/**
 * UIThreadRunner host-side (ADR-0087): segundo contexto JS en el hilo de UI — los worklets
 * re-evaluados corren en el Choreographer del propio hilo sin tocar el JsThread principal.
 * Señal→View por el mapa `binds` del spec: cada write del worklet muta la propiedad compositor
 * directa (alpha/translationX/Y/scaleX/Y/rotation — subconjunto del vocabulario que no pasa por
 * Yoga).
 *
 * Ciclo de vida: register/cancel/syncSignal postean al hilo UI (son llamados desde JsThread); el
 * frame callback se auto-postea mientras el contexto UI tenga worklets vivos (idle = cero coste).
 * Los resultados "done|cancelled" vuelven a JS por postToJs del renderer (__elur_uiwk). reset()
 * cierra todo — teardown de sesión.
 */
object ElurUiWorklet {

    var viewLookup: (Int) -> View? = { null }
    var postToJs: (handler: String, payload: String) -> Unit = { _, _ -> }
    var density: Float = 1f

    // ADR-0087 §cesm — resolución de región workletSafe → Region* la hace
    // el bridge del motor activo (lo cablea el renderer en attach). 0 =
    // canal off / región inexistente / no workletSafe → lecturas neutras.
    var cesmAttach: (name: String) -> Long = { 0 }
    var cesmDetach: (name: String) -> Unit = {}
    /** Regiones con attach vivo — para detach en reset (vida = sesión). */
    private val cesmAttached = mutableSetOf<String>()

    /** specId → viewId con canal drag adjunto — para detach en cancel/reset. */
    private val dragViews = HashMap<String, Int>()

    // ADR-0087 §bind — listas con row-worklets vivos (gate Kotlin: bindRow
    // sale sin JNI si la lista no tiene worklet — el bind es el hot-path
    // más caliente del sistema). specId → listId para retirar en cancel.
    private val bindLists = mutableSetOf<Int>()
    private val bindBySpec = HashMap<String, Int>()

    /** {"ok":bool} — eval de src fallida → cancelled inmediato. */
    external fun nativeRegister(specJson: String): String
    /** Finals del punto de corte ({id,finals}) — null si el id no existía. */
    external fun nativeCancel(id: String): String
    /** true si el set marcó scroll-worklets dirty — el llamador debe postear frame. */
    external fun nativeSetSignal(name: String, v: Double): Boolean
    external fun nativeReset()
    /** {"finished":[{id,finals}], "cancelled":[{id,finals}]} */
    external fun nativeTick(nowMs: Double): String
    external fun nativeHasActive(): Boolean
    /** {"finished":[],"cancelled":[{id,finals}]} — eval síncrono de kind:"bind". */
    external fun nativeBindRow(listId: Int, rowView: View, pos: Double): String
    /** Registra nombre → Region* en el contexto UI (0 = no adjuntar). */
    external fun nativeCesmBind(name: String, addr: Long)

    fun attach(lookup: (Int) -> View?, post: (String, String) -> Unit) {
        viewLookup = lookup
        postToJs = post
    }

    /** Desde JsThread (ElurBridge.uiWorkletStart) — cola al hilo UI. */
    fun register(specJson: String, container: View) {
        container.post {
            val res = JSONObject(nativeRegister(specJson))
            if (res.optBoolean("ok")) {
                val spec = JSONObject(specJson)
                // ADR-0087 §cesm — las regiones del spec se resuelven a
                // Region* y se registran en el contexto (una vez por
                // nombre; compartidas entre worklets de la sesión).
                spec.optJSONObject("cesm")?.let { cm ->
                    for (alias in cm.keys()) {
                        val rn = cm.getString(alias)
                        if (rn !in cesmAttached) {
                            nativeCesmBind(rn, cesmAttach(rn))
                            cesmAttached.add(rn)
                        }
                    }
                }
                if (spec.optString("kind") == "bind") {
                    val l = spec.getInt("list")
                    bindLists.add(l)
                    bindBySpec[spec.getString("id")] = l
                }
                val d = spec.optInt("drag", -1)
                if (d >= 0) {
                    attachDrag(d, container)
                    dragViews[spec.getString("id")] = d
                }
                postFrame()
            } else {
                emit(JSONObject(specJson).optString("id"), "cancelled", null)
            }
        }
    }

    fun cancel(id: String, container: View) {
        container.post {
            val dv = dragViews.remove(id)
            if (dv != null) detachDrag(dv)
            val bl = bindBySpec.remove(id)
            if (bl != null && !bindBySpec.values.contains(bl)) bindLists.remove(bl)
            val res = JSONObject(nativeCancel(id))
            emit(
                    id,
                    "cancelled",
                    if (res.isNull("finals")) null else res.optJSONObject("finals"),
            )
        }
    }

    /** Sync main→UI del valor de signal fuera del ciclo del worklet. */
    fun syncSignal(name: String, v: Double, container: View) {
        container.post { if (nativeSetSignal(name, v)) postFrame() }
    }

    /**
     * Feed scroll-driven (ADR-0087 §scroll): el RecyclerView reporta su offset al signal
     * `__scroll_<listId>` del contexto UI. SOLO desde el hilo UI (onScrolled ya corre ahí — postear
     * colaría el evento un frame tarde). Si el set marcó scroll-worklets dirty se agenda el frame
     * que los re-evalúa; sin subs es un map-set barato (no-op funcional).
     */
    fun setSignalNow(name: String, v: Double) {
        if (nativeSetSignal(name, v)) postFrame()
    }

    fun reset(container: View) {
        container.post {
            nativeReset()
            for (v in dragViews.values) detachDrag(v)
            dragViews.clear()
            bindLists.clear()
            bindBySpec.clear()
            for (rn in cesmAttached) cesmDetach(rn)
            cesmAttached.clear()
        }
    }

    /**
     * ADR-0087 §bind — desde ElurListView.onBindViewHolder (ya corre en el hilo UI): los
     * kind:"bind" de esta lista evalúan síncrono con el proxy `row` escribiendo sobre este
     * itemView, antes de su primer dibujo.
     */
    fun bindRow(listId: Int, rowView: View, pos: Int) {
        if (listId !in bindLists) return
        // El eval arranca de identidad compositor — la fila reciclada no
        // arrastra el transform que el worklet escribió en el bind previo.
        rowView.alpha = 1f
        rowView.translationX = 0f
        rowView.translationY = 0f
        rowView.scaleX = 1f
        rowView.scaleY = 1f
        rowView.rotation = 0f
        drain(JSONObject(nativeBindRow(listId, rowView, pos.toDouble())), "cancelled", "cancelled")
    }

    /**
     * Canal táctil de kind:"drag" (ADR-0087 §gestures + ADR-0089): el listener alimenta
     * `__drag_<viewId>_dx|_dy|_p|_vx|_vy` en unidades lógicas — delta desde el DOWN, fase
     * 1=down/2=move/0=up|cancel y velocidad de suelta en lógicas/s (VelocityTracker, 0 en
     * DOWN/MOVE). Datos antes que p: el tick siempre lee un snapshot consistente. El listener
     * consume el gesto (true): en v1 el canal drag es dueño del toque sobre ese view — click queda
     * vedado por diseño.
     */
    private fun attachDrag(viewId: Int, container: View, tries: Int = 0) {
        val view = viewLookup(viewId)
        if (view == null) {
            // El create-node del mismo commit puede aplicarse después de este
            // post — reintenta unos frames antes de rendirse.
            if (tries < 5) container.postDelayed({ attachDrag(viewId, container, tries + 1) }, 16)
            else android.util.Log.w("elur-uiwk", "attachDrag: viewId=$viewId no resuelto")
            return
        }
        var downX = 0f
        var downY = 0f
        var vel: android.view.VelocityTracker? = null
        @SuppressLint("ClickableViewAccessibility")
        view.setOnTouchListener { _, ev ->
            when (ev.actionMasked) {
                android.view.MotionEvent.ACTION_DOWN -> {
                    downX = ev.rawX
                    downY = ev.rawY
                    vel?.recycle()
                    vel = android.view.VelocityTracker.obtain().apply { addMovement(ev) }
                    feedDrag(viewId, 0.0, 0.0, 1.0, 0.0, 0.0)
                    // Eval síncrono de la fase down: si el primer MOVE
                    // coalesciera en el mismo frame el worklet perdería
                    // el evento de ancla del gesto (ADR-0087 §gestures).
                    tick(System.nanoTime() / 1_000_000.0)
                }
                android.view.MotionEvent.ACTION_MOVE -> {
                    vel?.addMovement(ev)
                    feedDrag(
                            viewId,
                            ((ev.rawX - downX) / density).toDouble(),
                            ((ev.rawY - downY) / density).toDouble(),
                            2.0,
                            0.0,
                            0.0,
                    )
                }
                android.view.MotionEvent.ACTION_UP, android.view.MotionEvent.ACTION_CANCEL -> {
                    // ADR-0089 §gestures — la velocidad de suelta la
                    // decide el worklet (fling → dismiss/snap-back), no
                    // el host: VelocityTracker da px/s y viaja en
                    // unidades lógicas como el resto del canal.
                    val t = vel
                    var vx = 0.0
                    var vy = 0.0
                    if (t != null) {
                        t.addMovement(ev)
                        t.computeCurrentVelocity(1000)
                        vx = (t.xVelocity / density).toDouble()
                        vy = (t.yVelocity / density).toDouble()
                        t.recycle()
                        vel = null
                    }
                    feedDrag(
                            viewId,
                            ((ev.rawX - downX) / density).toDouble(),
                            ((ev.rawY - downY) / density).toDouble(),
                            0.0,
                            vx,
                            vy,
                    )
                }
            }
            true
        }
    }

    private fun detachDrag(viewId: Int) {
        viewLookup(viewId)?.setOnTouchListener(null)
    }

    private fun feedDrag(viewId: Int, dx: Double, dy: Double, p: Double, vx: Double, vy: Double) {
        val base = "__drag_${viewId}_"
        setSignalNow(base + "dx", dx)
        setSignalNow(base + "dy", dy)
        setSignalNow(base + "vx", vx)
        setSignalNow(base + "vy", vy)
        setSignalNow(base + "p", p)
    }

    private var framePosted = false
    private fun postFrame() {
        if (framePosted) return
        framePosted = true
        Choreographer.getInstance().postFrameCallback { nowNs ->
            framePosted = false
            tick(nowNs / 1_000_000.0)
        }
    }

    private fun tick(nowMs: Double) {
        val res = JSONObject(nativeTick(nowMs))
        drain(res, "finished", "done")
        drain(res, "cancelled", "cancelled")
        if (nativeHasActive()) postFrame()
    }

    private fun drain(res: JSONObject, field: String, status: String) {
        val arr = res.optJSONArray(field) ?: return
        for (i in 0 until arr.length()) {
            val e = arr.optJSONObject(i) ?: continue
            emit(e.optString("id"), status, e.optJSONObject("finals"))
        }
    }

    private fun emit(id: String, status: String, finals: JSONObject?) {
        val p = JSONObject().put("id", id).put("status", status)
        if (finals != null) p.put("finals", finals)
        postToJs("__elur_uiwk", p.toString())
    }

    /**
     * Write compositor — invocado desde C++ (UI thread) por cada binding de un write de signal del
     * worklet. Whitelist del vocabulario (ADR-0024): sin Yoga, sin bridge — la propiedad de View
     * directa. translate* llega en unidades lógicas (px = lógico × density).
     */
    @JvmStatic
    fun applyProp(viewId: Int, key: String, value: Double) {
        val view = viewLookup(viewId) ?: return
        applyPropOn(view, key, value)
    }

    /**
     * ADR-0087 §bind — mismo mapa compositor que applyProp pero sobre un View directo: el itemView
     * siendo bindeado por un row-worklet kind:"bind", que no tiene viewId propio en el renderer.
     */
    @JvmStatic
    fun applyPropOn(view: View, key: String, value: Double) {
        val px = (value * density).toFloat()
        val v = value.toFloat()
        when (key) {
            "opacity" -> view.alpha = v
            "translateX" -> view.translationX = px
            "translateY" -> view.translationY = px
            "scaleX" -> view.scaleX = v
            "scaleY" -> view.scaleY = v
            "rotate" -> view.rotation = v
        }
    }
}
