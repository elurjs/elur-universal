package com.elur.universal

import org.json.JSONObject

/**
 * Módulo builtin "ui" (ADR-0200 / ADR-0202):
 * - `measureInWindow { id }` → `{ x, y, width, height }` en unidades lógicas
 * - `setBackIntercept { active }` → `{}` (habilita `OnBackPressedCallback` en la ruta raíz)
 *
 * Ambos comandos corren en el hilo `main` (UI), garantizando orden FIFO tras cualquier
 * `applyDisplayList` previamente encolado.
 */
class ElurUiModule(private val renderer: ElurHostRenderer) : ElurModule {
    override val name = "ui"

    override fun threading(command: String): String = "main"

    override fun onSessionEnd() {
        renderer.onBackInterceptChanged?.invoke(false)
    }

    override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
        val args = runCatching { JSONObject(argsJson) }.getOrNull() ?: JSONObject()
        when (command) {
            "setBackIntercept" -> {
                renderer.onBackInterceptChanged?.invoke(args.optBoolean("active", false))
                reply.ok("{}")
            }
            "measureInWindow" -> {
                val id = args.optInt("id", 0)
                val rect = if (id > 0) renderer.measureNodeInWindow(id) else null
                if (rect != null && rect.size >= 4) {
                    reply.ok(
                            JSONObject()
                                    .put("x", rect[0].toDouble())
                                    .put("y", rect[1].toDouble())
                                    .put("width", rect[2].toDouble())
                                    .put("height", rect[3].toDouble())
                                    .toString()
                    )
                } else {
                    reply.ok("{\"x\":0,\"y\":0,\"width\":0,\"height\":0}")
                }
            }
            else -> reply.err("unknown_command", "comando desconocido: $command")
        }
    }
}
