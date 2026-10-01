package com.elur.universal

import java.util.concurrent.ConcurrentHashMap
import org.json.JSONObject

// Carril TCK-módulos (spec §18, ADR-0095): impl host conforme del
// módulo de contrato "elur.tck". Espejo semántico de
// src/native/tck.ts#createTckModuleImpl — mismo wire, mismos errores,
// mismo ciclo de vida de handles. Un host es module-capable si
// runModuleTck(runtime) pasa contra esta clase registrada.
//
// Ejercita el contrato completo:
//   echo        — request/response main
//   slow        — worker + cancel cooperativo (nunca responde solo)
//   fail        — propagación del vocabulario canónico de errores
//   emitTick    — evento discrete
//   emitFrame   — evento continuous con coalesceKey (colapsa a último)
//   probe/*     — host object con estado nativo + handle_invalid
//   tck-perm    — permission.request estándar vía permissionRequester
class ElurTckModule : ElurModule, ElurEventSource {
    override val name = "elur.tck"
    override val permissions =
            mapOf(
                    "tck-perm" to "android.permission.POST_NOTIFICATIONS",
            )

    private var emit: ((String, String, String?) -> Unit)? = null
    private val probes = HandleTable()
    private val pendings = ConcurrentHashMap<Int, ModuleReply>()
    @Volatile private var probeN = 0

    override fun attach(e: (String, String, String?) -> Unit) {
        emit = e
    }

    override fun threading(command: String): String = if (command == "slow") "worker" else "main"

    override fun onCommand(
            callId: Int,
            command: String,
            argsJson: String,
            reply: ModuleReply,
    ) {
        val args =
                try {
                    JSONObject(argsJson)
                } catch (t: Throwable) {
                    JSONObject()
                }
        when (command) {
            "echo" -> reply.ok(JSONObject().put("pong", args.optString("msg")).toString())
            "slow" -> pendings[callId] = reply
            "fail" -> reply.err(args.optString("code").ifEmpty { "internal" }, "tck fail")
            "emitTick" -> {
                emit?.invoke("tick", "{\"v\":${args.optDouble("v")}}", null)
                reply.ok("{}")
            }
            "emitFrame" -> {
                emit?.invoke(
                        "frame",
                        "{\"v\":${args.optDouble("v")}}",
                        "$name:frame",
                )
                reply.ok("{}")
            }
            "probe/create" -> {
                val id = probes.create(JSONObject())
                reply.ok(JSONObject().put("handleId", id).put("n", probeN).toString())
            }
            "probe/bump" -> {
                val hid = args.optString("handleId")
                if (probes.get(hid) == null) {
                    reply.err("unavailable", "handle_invalid")
                } else {
                    probeN++
                    reply.ok(JSONObject().put("n", probeN).toString())
                }
            }
            "release" -> {
                probes.release(args.optString("handleId"))
                reply.ok("{}")
            }
            else -> reply.err("unknown_command", command)
        }
    }

    override fun onCancel(callId: Int) {
        pendings.remove(callId)?.err("cancelled", "tck cancel")
    }

    override fun onSessionEnd() {
        probes.releaseAll()
        probeN = 0
        for ((_, reply) in pendings) {
            reply.err("session_reset", "fin de epoch")
        }
        pendings.clear()
    }
}
