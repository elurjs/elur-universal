package com.elur.universal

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

    fun attach(lookup: (Int) -> View?, post: (String, String) -> Unit) {
        viewLookup = lookup
        postToJs = post
    }

    /** Desde JsThread (ElurBridge.uiWorkletStart) — cola al hilo UI. */
    fun register(specJson: String, container: View) {
        container.post {
            val res = JSONObject(nativeRegister(specJson))
            if (res.optBoolean("ok")) {
                postFrame()
            } else {
                emit(JSONObject(specJson).optString("id"), "cancelled", null)
            }
        }
    }

    fun cancel(id: String, container: View) {
        container.post {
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
        container.post { nativeReset() }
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
