package com.elur.universal

import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

// Registro de módulos nativos — §6.2 · NATIVE_ABI_VERSION 4
// (ADR-0043/0051/0055/0076/0079)
//
// Contrato JS↔host:
//   JS → host:   ElurBridge.callCommand(callId, module, command, argsJson)
//                ElurBridge.cancelCommand(callId)          [cooperativo]
//                — control: handshake/subscribe/unsubscribe/release-all
//                  viajan como commands sobre el módulo reservado
//                  "__elur_module_ctl"; el registry los atiende
//                  internamente, nunca los despacha a módulos de
//                  usuario (spec §4.1).
//   host → JS:   __elur_module_result '{"callId":N,"ok":bool,"data":…|error}'
//                __elur_module_event
//                  '{"module":"x","event":"y","sessionId":N,"data":…}'
//
// dispatch() corre en main (los comandos suelen tocar Views/permisos);
// la respuesta vuelve por `postToJs` (JsThread.callHandlerWithString).
// El runtime JS descarta respuestas tardías de callIds cancelados —
// el registro no necesita filtrarlas, solo notificar onCancel.
//
// Epoch (ADR-0076 §11.2.3): cada handshake abre una sesión nueva —
// sessionId++, las suscripciones del epoch anterior se purgan y cada
// módulo recibe onSessionEnd() para soltar sus handles (spec §7.4.3 —
// la garantía es el bookkeeping host, no el release-all del JS).
// Un subscribe/unsubscribe con sessionId de otra sesión rechaza
// session_reset; los eventos llevan el epoch emisor y el runtime JS
// descarta los ajenos.
//
// Handles (ADR-0079 §7): convención de wire —
//   creación   "<objeto>/create"    → reply {"handleId":"h-N",…props}
//   método     "<objeto>/<método>"  args {"handleId":…,…}
//   liberación "release"            args {"handleId":…}
// El módulo resuelve handleId→objeto (HandleTable lo hace genérico);
// id desconocido/expirado → `unavailable` con handle_invalid.

/** Módulo nativo instalable — análogo a PlatformViews.register. */
interface ElurModule {
    val name: String
    /** Ejecuta el comando; responde por `reply` (exactamente una vez por callId — §4.2.2). */
    fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply)
    /** Petición de cancelación cooperativa para callId en vuelo. */
    fun onCancel(callId: Int) {}
    /**
     * Cierre de epoch (ADR-0079 §7.4.3): el módulo libera TODOS sus handles — el handshake que abre
     * sesión nueva lo invoca antes de responder, y el ctl "release-all" (cortesía JS) lo repite. No
     * espera args ni reply: es bookkeeping host, nunca comando de usuario.
     */
    fun onSessionEnd() {}
}

/**
 * Tabla handleId→objeto nativo para módulos con hostObjects (ADR-0079 §7.4.4) — bookkeeping
 * genérico; el módulo delega create/get/release/ clear. Los ids son opacos ("h-N" por tabla) y
 * mueren con la sesión: `releaseAll()` desde onSessionEnd es la garantía de epoch.
 */
class HandleTable {
    private var seq = 0
    private val table = HashMap<String, Any>()

    /** Crea handle opaco para el objeto nativo. */
    fun create(obj: Any): String {
        val id = "h-" + (++seq)
        table[id] = obj
        return id
    }

    /** Resuelve handleId→objeto; null = desconocido o liberado (handle_invalid). */
    fun get(id: String): Any? = table[id]

    /** Libera un handle; false si ya estaba liberado (idempotente → ok silencioso). */
    fun release(id: String): Boolean = table.remove(id) != null

    /** Purga todos los handles — invocar desde ElurModule.onSessionEnd(). */
    fun releaseAll(): Int {
        val n = table.size
        table.clear()
        return n
    }

    val size: Int
        get() = table.size
}

/**
 * Módulo productor de eventos (ADR-0076 §11.2.4): el registry inyecta el emisor gated al registrar
 * — el evento solo sale si hay suscriptor JS vivo en el epoch actual. `onEventSubscription` avisa
 * las transiciones por evento (primera suscripción enciende el producer; última baja lo apaga) para
 * que el nativo no genere trabajo sin consumidor.
 */
interface ElurEventSource {
    fun attach(emit: (event: String, dataJson: String, coalesceKey: String?) -> Unit)
    fun onEventSubscription(event: String, active: Boolean) {}
}

/**
 * Emisor de eventos de una platform-view (ADR-0080 §13): la vista nativa dispara por nombre — el
 * registry enruta al handler attach-event del nodo (instance-scoped; la clase discrete/continuous
 * la fijó el def y viajó en la op).
 */
typealias PlatformViewEmit = (event: String, dataJson: String) -> Unit

/**
 * Módulo dueño de platform views (ADR-0080 §13): declara factories `view → (Context, emit) → View`.
 * El registry las resuelve desde `create-platform-view` — una vista que el módulo no declara no se
 * crea por este carril (la app la ve declarada en el def y el handshake la hace verificable: módulo
 * ausente → vista inexistente).
 */
interface ElurPlatformViewSource {
    val platformViews: Map<String, (android.content.Context, PlatformViewEmit) -> android.view.View>
}

interface ModuleReply {
    /** `dataJson` se inserta literal como `data` — debe ser JSON válido. */
    fun ok(dataJson: String)
    fun err(code: String, msg: String)
}

class ModuleRegistry(
        private val postToJs: (handler: String, payload: String) -> Unit,
        /**
         * Carril coalesced para eventos continuous (latest-wins por coalesceKey) — ADR-0055/0076
         * §11.3.
         */
        private val postToJsCoalesced:
                (handler: String, payload: String, coalesceKey: String) -> Unit =
                { h, p, _ ->
                    postToJs(h, p)
                },
        /**
         * Catálogo de primitivas que el host prueba en el handshake — ElurRenderer lo declara
         * (p.ej. "sharedMemory" si CESM está activo).
         */
        private val capabilities: () -> Set<String> = { setOf("commands", "events") },
) {

    companion object {
        const val CTL_MODULE = "__elur_module_ctl"
    }

    private val modules = HashMap<String, ElurModule>()
    private val inFlight = HashMap<Int, ElurModule>()
    /** Suscripciones vivas "modulo:evento" del epoch actual. */
    private val subscriptions = HashSet<String>()
    /** Epoch de sesión — se abre en handshake; los eventos lo llevan. */
    private var sessionId = 0

    fun register(module: ElurModule) {
        modules[module.name] = module
        if (module is ElurEventSource) {
            module.attach { event, dataJson, coalesceKey ->
                emitEvent(module.name, event, dataJson, coalesceKey)
            }
        }
    }

    fun unregister(name: String) {
        val m = modules.remove(name)
        m?.onSessionEnd()
        val it = inFlight.entries.iterator()
        while (it.hasNext()) if (it.next().value.name == name) it.remove()
        val subs = subscriptions.iterator()
        while (subs.hasNext()) {
            if (subs.next().startsWith("$name:")) subs.remove()
        }
    }

    /**
     * Factory de platform-view declarada por el módulo (ADR-0080 §13): null = el módulo no existe o
     * no declara esa vista.
     */
    fun platformViewFactory(
            module: String,
            view: String,
    ): ((android.content.Context, PlatformViewEmit) -> android.view.View)? =
            (modules[module] as? ElurPlatformViewSource)?.platformViews?.get(view)

    /** Punto de entrada desde ElurRenderer.callCommand (hilo main). */
    fun dispatch(callId: Int, moduleName: String, command: String, argsJson: String) {
        if (moduleName == CTL_MODULE) {
            dispatchCtl(callId, command, argsJson)
            return
        }
        val module = modules[moduleName]
        if (module == null) {
            postToJs(
                    "__elur_module_result",
                    errJson(callId, "module_not_found", "módulo '$moduleName' no registrado")
            )
            return
        }
        inFlight[callId] = module
        try {
            module.onCommand(callId, command, argsJson, replyFor(callId))
        } catch (t: Throwable) {
            inFlight.remove(callId)
            Log.e("ElurModule", "[$moduleName.$command] excepción", t)
            postToJs("__elur_module_result", errJson(callId, "internal", "excepción en comando"))
        }
    }

    /**
     * Canal de control reservado — handshake / subscribe / unsubscribe (ADR-0076 §11.2). Responde
     * siempre por el callId del comando.
     */
    private fun dispatchCtl(callId: Int, command: String, argsJson: String) {
        when (command) {
            "handshake" -> {
                sessionId += 1
                subscriptions.clear()
                // Epoch nuevo (§7.4.3): los handles de la sesión anterior
                // mueren por bookkeeping host — no dependen de un
                // release-all que la sesión moribunda podría no emitir.
                endAllSessions()
                postToJs(
                        "__elur_module_result",
                        okJson(
                                callId,
                                JSONObject()
                                        .put("sessionId", sessionId)
                                        .put("platform", "android")
                                        .put("primitives", JSONArray(capabilities()))
                                        .put("modules", JSONArray(modules.keys))
                                        .toString()
                        )
                )
            }
            "subscribe", "unsubscribe" -> {
                val args =
                        try {
                            JSONObject(argsJson)
                        } catch (t: Throwable) {
                            postToJs(
                                    "__elur_module_result",
                                    errJson(callId, "internal", "args ctl inválidos")
                            )
                            return
                        }
                val mod = args.optString("module")
                val ev = args.optString("event")
                // sessionId 0 = JS pre-handshake (subscribe encolado) —
                // pertenece a la sesión que el handshake acaba de abrir.
                val sid = args.optInt("sessionId", -1)
                if (sid > 0 && sid != sessionId) {
                    postToJs(
                            "__elur_module_result",
                            errJson(
                                    callId,
                                    "session_reset",
                                    "suscripción de epoch $sid en sesión $sessionId"
                            )
                    )
                    return
                }
                val key = "$mod:$ev"
                val module = modules[mod]
                if (command == "subscribe") {
                    // Alta a módulo inexistente = fail-loud — el listener
                    // JS quedaría mudo sin señal de por qué.
                    if (module == null) {
                        postToJs(
                                "__elur_module_result",
                                errJson(
                                        callId,
                                        "module_not_found",
                                        "suscripción a '$mod' no registrado"
                                )
                        )
                        return
                    }
                    if (subscriptions.add(key) && module is ElurEventSource) {
                        module.onEventSubscription(ev, true)
                    }
                } else {
                    // Baja idempotente: sin alta previa se ignora igual —
                    // la carrera unsubscribe→subscribe no deja basura.
                    if (subscriptions.remove(key) && module is ElurEventSource) {
                        module.onEventSubscription(ev, false)
                    }
                }
                postToJs("__elur_module_result", okJson(callId, "{}"))
            }
            "release-all" -> {
                // Cortesía JS (§7.4.3): el runtime pide liberar los
                // handles de su sesión — bookkeeping idempotente.
                endAllSessions()
                postToJs("__elur_module_result", okJson(callId, "{}"))
            }
            else ->
                    postToJs(
                            "__elur_module_result",
                            errJson(callId, "unknown_command", "ctl desconocido: $command")
                    )
        }
    }

    fun cancel(callId: Int) {
        val module = inFlight.remove(callId) ?: return
        try {
            module.onCancel(callId)
        } catch (t: Throwable) {
            Log.e("ElurModule", "onCancel(${module.name}) excepción", t)
        }
    }

    /**
     * Evento transversal de módulo → __elur_module_event (ADR-0043 §6.2.2 / ADR-0076 §11). Gate por
     * suscriptor: sin JS suscrito el producer no consume el carril. `coalesceKey` activa el carril
     * latest-wins (eventos continuous); null = payload por envelope.
     */
    fun emitEvent(module: String, event: String, dataJson: String, coalesceKey: String? = null) {
        if (!subscriptions.contains("$module:$event")) return
        val payload =
                "{\"module\":${JSONObject.quote(module)}," +
                        "\"event\":${JSONObject.quote(event)}," +
                        "\"sessionId\":$sessionId,\"data\":$dataJson}"
        if (coalesceKey != null) {
            postToJsCoalesced("__elur_module_event", payload, coalesceKey)
        } else {
            postToJs("__elur_module_event", payload)
        }
    }

    fun clear() {
        endAllSessions()
        modules.clear()
        inFlight.clear()
        subscriptions.clear()
    }

    /** Notifica a cada módulo el cierre de su epoch (§7.4.3). */
    private fun endAllSessions() {
        for (m in modules.values) {
            try {
                m.onSessionEnd()
            } catch (t: Throwable) {
                Log.e("ElurModule", "onSessionEnd(${m.name}) excepción", t)
            }
        }
    }

    private fun replyFor(callId: Int): ModuleReply =
            object : ModuleReply {
                override fun ok(dataJson: String) {
                    postToJs(
                            "__elur_module_result",
                            "{\"callId\":$callId,\"ok\":true,\"data\":$dataJson}"
                    )
                }
                override fun err(code: String, msg: String) {
                    postToJs("__elur_module_result", errJson(callId, code, msg))
                }
            }

    private fun okJson(callId: Int, dataJson: String): String =
            "{\"callId\":$callId,\"ok\":true,\"data\":$dataJson}"

    private fun errJson(callId: Int, code: String, msg: String): String =
            "{\"callId\":$callId,\"ok\":false,\"error\":{\"code\":" +
                    "${JSONObject.quote(code)},\"msg\":${JSONObject.quote(msg)}}}"
}
