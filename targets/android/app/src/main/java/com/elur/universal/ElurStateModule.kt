package com.elur.universal

import org.json.JSONObject

// Módulo nativo "state" (U21/ADR-0075): retiene el último snapshot de
// NavState emitido por JS (comando "save", fire-and-forget) y lo
// devuelve por "getRestore" cuando la activity se recrea tras muerte
// de proceso. La serialización es íntegramente JS (src/app/state.ts —
// el host nunca inspecciona el payload, solo lo almacena en el Bundle).
//
// Flujo: JS empuja {v,nav,app} tras cada commit de nav → MainActivity
// escribe lastSnapshot en onSaveInstanceState → tras force-stop el
// sistema recrea con savedInstanceState → el módulo nace ya sembrado
// con ese json → mount negocia getRestore antes del push inicial.
//
// Hot reload (dev, ADR-0111): un relaunch por devSeq/engine-flip con
// mismo asset siembra el snapshot vía el holder de proceso
// `pendingHotSnapshot` — finish()+startActivity no entrega
// savedInstanceState; la memoria del proceso sí sobrevive. El seed se
// consume una sola vez: un boot posterior sin el extra `hotReload` no
// lo ve.
class ElurStateModule(savedJson: String?) : ElurModule {
    override val name = "state"

    /** Último snapshot recibido — MainActivity lo vuelca a outState. */
    var lastSnapshot: String? = null
        private set

    /** Snapshot rescatado del Bundle o del holder de hot reload — inmutable tras la recreación. */
    private val restoreJson: String? = savedJson

    companion object {
        /**
         * Snapshot en tránsito entre instancias de activity del mismo proceso — solo se
         * siembra/consume en el relaunch dev con `hotReload=true`.
         */
        @Volatile var pendingHotSnapshot: String? = null

        fun consumeHotSnapshot(): String? {
            val s = pendingHotSnapshot
            pendingHotSnapshot = null
            return s
        }
    }

    override fun onCommand(callId: Int, command: String, argsJson: String, reply: ModuleReply) {
        when (command) {
            // argsJson ya es el snapshot completo ({v,nav,app}) — se
            // almacena tal cual, sin parsear campos.
            "save" -> {
                lastSnapshot = argsJson
                android.util.Log.i("ElurState", "[state] save len=${argsJson.length}")
                // §4.2.2: reply único por callId — aunque JS lo invoque
                // fire-and-forget, una invocación sin respuesta deja el
                // slot pending ocupado hasta reset (fuga de callIds).
                reply.ok("{}")
            }
            "getRestore" -> {
                android.util.Log.i("ElurState", "[state] getRestore has=${restoreJson != null}")
                if (restoreJson != null) {
                    reply.ok(JSONObject().put("snapshot", JSONObject(restoreJson)).toString())
                } else {
                    reply.ok(JSONObject().put("snapshot", JSONObject.NULL).toString())
                }
            }
            else -> reply.err("unknown_command", "comando desconocido: $command")
        }
    }
}
