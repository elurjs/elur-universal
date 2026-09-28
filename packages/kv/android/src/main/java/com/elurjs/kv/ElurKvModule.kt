package com.elurjs.kv

import android.content.Context
import com.elur.universal.ElurEventSource
import com.elur.universal.ElurModule
import com.elur.universal.HandleTable
import com.elur.universal.ModuleReply
import org.json.JSONArray
import org.json.JSONObject

// Módulo nativo "kv" de @elurjs/kv — hostObjects real (ADR-0079 §7.4):
// "store/create" devuelve {handleId, backend} y los métodos
// "store/<method>" resuelven el handle en la HandleTable. Cada set/del
// emite `changed` {handleId,key,value|null} — el runtime JS filtra por
// handleId, así que un store solo ve sus propios cambios.
// Backend: SharedPreferences dedicado "elur_kv" — persiste a disco,
// sobrevive a process-death. La liberación por epoch la garantiza
// onSessionEnd → releaseAll (la app no tiene que cerrar a mano).
class ElurKvModule(context: Context) : ElurModule, ElurEventSource {
    override val name = "kv"

    private val prefs = context.getSharedPreferences("elur_kv", Context.MODE_PRIVATE)
    private val handles = HandleTable()
    private var emit: (String, String, String?) -> Unit = { _, _, _ -> }

    override fun attach(emit: (event: String, dataJson: String, coalesceKey: String?) -> Unit) {
        this.emit = emit
    }

    override fun onSessionEnd() {
        handles.releaseAll()
    }

    override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
        val args = try {
            JSONObject(argsJson.ifEmpty { "{}" })
        } catch (t: Throwable) {
            reply.err("internal", "args JSON inválidos")
            return
        }
        when (command) {
            "store/create" -> {
                val id = handles.create(Unit)
                reply.ok(JSONObject().put("handleId", id).put("backend", "shared_prefs").toString())
            }
            "release" -> {
                handles.release(args.optString("handleId"))
                reply.ok("{}")
            }
            else -> {
                val store = handles.get(args.optString("handleId"))
                if (store == null) {
                    reply.err("unavailable", "handle_invalid")
                    return
                }
                when (command) {
                    "store/get" -> {
                        val key = args.optString("key")
                        reply.ok(
                                JSONObject()
                                        .put(
                                                "value",
                                                if (prefs.contains(key)) prefs.getString(key, null)
                                                else JSONObject.NULL,
                                        )
                                        .toString()
                        )
                    }
                    "store/set" -> {
                        val key = args.optString("key")
                        val value = args.optString("value")
                        prefs.edit().putString(key, value).apply()
                        emitChanged(args.optString("handleId"), key, value)
                        reply.ok("{}")
                    }
                    "store/del" -> {
                        val key = args.optString("key")
                        prefs.edit().remove(key).apply()
                        emitChanged(args.optString("handleId"), key, null)
                        reply.ok("{}")
                    }
                    "store/keys" -> {
                        val keys = JSONArray()
                        for (k in prefs.all.keys) keys.put(k)
                        reply.ok(JSONObject().put("keys", keys).toString())
                    }
                    else -> reply.err("unknown_command", "comando desconocido: $command")
                }
            }
        }
    }

    private fun emitChanged(handleId: String, key: String, value: String?) {
        emit(
                "changed",
                JSONObject()
                        .put("handleId", handleId)
                        .put("key", key)
                        .put("value", value ?: JSONObject.NULL)
                        .toString(),
                null,
        )
    }
}
