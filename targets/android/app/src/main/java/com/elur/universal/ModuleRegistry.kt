package com.elur.universal

import android.util.Log
import org.json.JSONObject

// Registro de módulos nativos — §6.2 · NATIVE_ABI_VERSION 2 (ADR-0043/0051/0055)
//
// Contrato JS↔host:
//   JS → host:   ElurBridge.callCommand(callId, module, command, argsJson)
//                ElurBridge.cancelCommand(callId)          [cooperativo]
//   host → JS:   __elur_module_result '{"callId":N,"ok":bool,"data":…|error}'
//                __elur_module_event  '{"module":"x","event":"y","data":…}'
//
// dispatch() corre en main (los comandos suelen tocar Views/permisos);
// la respuesta vuelve por `postToJs` (JsThread.callHandlerWithString).
// El runtime JS descarta respuestas tardías de callIds cancelados —
// el registro no necesita filtrarlas, solo notificar onCancel.

/** Módulo nativo instalable — análogo a PlatformViews.register. */
interface ElurModule {
    val name: String
    /** Ejecuta el comando; responde por `reply` (puede ser asíncrono). */
    fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply)
    /** Petición de cancelación cooperativa para callId en vuelo. */
    fun onCancel(callId: Int) {}
}

interface ModuleReply {
    /** `dataJson` se inserta literal como `data` — debe ser JSON válido. */
    fun ok(dataJson: String)
    fun err(code: String, msg: String)
}

class ModuleRegistry(
        private val postToJs: (handler: String, payload: String) -> Unit,
) {

    private val modules = HashMap<String, ElurModule>()
    private val inFlight = HashMap<Int, ElurModule>()

    fun register(module: ElurModule) {
        modules[module.name] = module
    }

    fun unregister(name: String) {
        modules.remove(name)
        val it = inFlight.entries.iterator()
        while (it.hasNext()) if (it.next().value.name == name) it.remove()
    }

    /** Punto de entrada desde ElurRenderer.callCommand (hilo main). */
    fun dispatch(callId: Int, moduleName: String, command: String, argsJson: String) {
        val module = modules[moduleName]
        if (module == null) {
            postToJs(
                    "__elur_module_result",
                    errJson(callId, "ENOENT", "módulo '$moduleName' no registrado")
            )
            return
        }
        inFlight[callId] = module
        try {
            module.onCommand(callId, command, argsJson, replyFor(callId))
        } catch (t: Throwable) {
            inFlight.remove(callId)
            Log.e("ElurModule", "[$moduleName.$command] excepción", t)
            postToJs("__elur_module_result", errJson(callId, "EHOST", "excepción en comando"))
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

    /** Evento transversal de módulo → __elur_module_event (ADR-0043 §6.2.2). */
    fun emitEvent(module: String, event: String, dataJson: String) {
        postToJs(
                "__elur_module_event",
                "{\"module\":${JSONObject.quote(module)}," +
                        "\"event\":${JSONObject.quote(event)},\"data\":$dataJson}"
        )
    }

    fun clear() {
        modules.clear()
        inFlight.clear()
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

    private fun errJson(callId: Int, code: String, msg: String): String =
            "{\"callId\":$callId,\"ok\":false,\"error\":{\"code\":" +
                    "${JSONObject.quote(code)},\"msg\":${JSONObject.quote(msg)}}}"
}
