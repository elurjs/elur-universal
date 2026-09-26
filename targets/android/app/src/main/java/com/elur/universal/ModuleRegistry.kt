package com.elur.universal

import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

// Registro de módulos nativos — §6.2 · NATIVE_ABI_VERSION 3
// (ADR-0043/0051/0055/0076)
//
// Contrato JS↔host:
//   JS → host:   ElurBridge.callCommand(callId, module, command, argsJson)
//                ElurBridge.cancelCommand(callId)          [cooperativo]
//                — control: handshake/subscribe/unsubscribe viajan como
//                  commands sobre el módulo reservado "__elur_module_ctl";
//                  el registry los atiende internamente, nunca los
//                  despacha a módulos de usuario (spec §4.1).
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
// sessionId++ y las suscripciones del epoch anterior se purgan. Un
// subscribe/unsubscribe con sessionId de otra sesión rechaza
// session_reset; los eventos llevan el epoch emisor y el runtime JS
// descarta los ajenos.

/** Módulo nativo instalable — análogo a PlatformViews.register. */
interface ElurModule {
    val name: String
    /** Ejecuta el comando; responde por `reply` (exactamente una vez por callId — §4.2.2). */
    fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply)
    /** Petición de cancelación cooperativa para callId en vuelo. */
    fun onCancel(callId: Int) {}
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
        modules.remove(name)
        val it = inFlight.entries.iterator()
        while (it.hasNext()) if (it.next().value.name == name) it.remove()
        val subs = subscriptions.iterator()
        while (subs.hasNext()) {
            if (subs.next().startsWith("$name:")) subs.remove()
        }
    }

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
        modules.clear()
        inFlight.clear()
        subscriptions.clear()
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
