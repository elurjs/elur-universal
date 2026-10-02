package com.elur.universal

import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

// Registro de módulos nativos — §6.2 · NATIVE_ABI_VERSION 6
// (ADR-0043/0051/0055/0076/0079/0093/0094/0095/0098)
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

    /**
     * Permisos declarados en el def: `id` → nombre de permiso de la plataforma (spec §10.2, ABI v5
     * — ADR-0093). El registry atiende el comando estándar `permission.request` contra este mapa —
     * el módulo no implementa el flujo, solo lo declara.
     */
    val permissions: Map<String, String>
        get() = emptyMap()

    /**
     * Cola declarada del comando (spec §12, ADR-0094): `"main" | "worker" | "any"` — default
     * `"main"`. `"worker"` ejecuta `onCommand` en el executor del registry (nunca en main); `"any"`
     * corre donde cayó el dispatch. Comandos que tocan Views/permisos deben quedarse en `"main"`.
     */
    fun threading(command: String): String = "main"

    /**
     * Presupuesto del comando en ms (`CommandSpec.timeoutMs` — §12, ADR-0094): ≤0 = sin límite. Al
     * excederse el registry responde `timeout`, pide cancelación cooperativa (`onCancel`) y
     * descarta la reply tardía del módulo.
     */
    fun timeoutMs(command: String): Long = 0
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

/**
 * Acceso CESM para el codec binario y `cesm.create` (ADR-0106): ElurRenderer lo ata al JsBridge
 * cuando CESM está activo; null = host sin memoria compartida → "cesm.create" responde
 * `unavailable` y los marcadores `$bin` fallan `internal`.
 */
class CesmIo(
        /** Crea región (ring si `ring`) → handle CESM; 0 = fallo. */
        val createRegion: (name: String, bytes: Long, ring: Boolean, workletSafe: Boolean) -> Long,
        /** Consume hasta `n` bytes del ring por nombre; null = no es ring. */
        val ringRead: (name: String, n: Int) -> ByteArray?,
        /** Escribe al ring por nombre → bytes que entraron. */
        val ringWrite: (name: String, bytes: ByteArray) -> Long,
)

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
        /**
         * Executor para commands `threading:"worker"` (§12, ADR-0094). El default es un pool cached
         * de hilos daemon `elur-module-worker`; `clear()` lo apaga. Las replies salen por
         * `postToJs` desde cualquier hilo — callHandlerWithString postea al hilo JS.
         */
        private val workerExecutor: java.util.concurrent.Executor =
                java.util.concurrent.Executors.newCachedThreadPool { r ->
                    Thread(r, "elur-module-worker").apply { isDaemon = true }
                },
        /**
         * Planificador de `timeoutMs` — `postDelayed` del hilo main (ElurRenderer lo inyecta; null
         * en JVM-tests desactiva el enforcement, que igual cae a cancelación cooperativa).
         */
        private val timeoutScheduler: ((delayMs: Long, action: () -> Unit) -> Unit)? = null,
        /**
         * Flujo de permiso de plataforma para el comando estándar `permission.request` (§10.2):
         * recibe el permiso Android ya resuelto y continúa con granted. `false` = el flujo no puede
         * ejecutarse (p.ej. sin Activity) → `unavailable`. ElurRenderer lo ata a
         * ElurPermissionGate.
         */
        private val permissionRequester:
                ((permission: String, cont: (Boolean) -> Unit) -> Boolean)? =
                null,
        /**
         * ADR-0106 — transporte binario sobre rings CESM: provider para que el flag de CESM
         * (activado tras construir el renderer) decida por llamada; null = host sin memoria
         * compartida → "cesm.create" responde `unavailable` y los marcadores `$bin` fallan
         * `internal`.
         */
        private val cesmIo: () -> CesmIo? = { null },
) {

    companion object {
        const val CTL_MODULE = "__elur_module_ctl"

        /** Comando estándar de petición de permiso (spec §10.2, ABI v5). */
        const val PERMISSION_REQUEST = "permission.request"

        /**
         * Versión declarada del ABI de módulos que implementa este host — espejo de
         * `NATIVE_ABI_VERSION` (src/native/manifest.ts). La loguea MainActivity al init (R7.3); el
         * runtime JS valida `def.abiVersion` contra la suya — un drift se ve en logcat.
         */
        const val MODULE_ABI_VERSION = 7
    }

    // Las replies pueden llegar desde el pool worker (§12) — los mapas
    // tocados por dispatch/emitEvent son concurrentes.
    private val modules = java.util.concurrent.ConcurrentHashMap<String, ElurModule>()
    private val inFlight = java.util.concurrent.ConcurrentHashMap<Int, ElurModule>()
    /** Suscripciones vivas "modulo:evento" del epoch actual. */
    private val subscriptions = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    /**
     * callId → región `$bin` del request — la reply se codifica al ring `<region>/out` cuando la
     * request llegó binaria (ADR-0106).
     */
    private val binaryCalls = java.util.concurrent.ConcurrentHashMap<Int, String>()
    /** Epoch de sesión — se abre en handshake; los eventos lo llevan. */
    @Volatile private var sessionId = 0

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
        // Comando estándar (spec §10.2, ADR-0093): el registry lo atiende
        // contra `module.permissions` — nunca cae al onCommand del
        // módulo ni sale del hilo main (el flujo de permiso es UI).
        if (command == PERMISSION_REQUEST) {
            handlePermissionRequest(callId, module, argsJson)
            return
        }
        // ADR-0106 — marcador {$bin:region,len}: los args viajaron por
        // el ring CESM; se decodifican y el módulo recibe el MISMO JSON
        // que por el camino textual (el codec es transporte, no API).
        var wireArgs = argsJson
        val bin =
                try {
                    JSONObject(argsJson).let { o -> if (o.has("\$bin")) o else null }
                } catch (t: Throwable) {
                    null
                }
        if (bin != null) {
            val io = cesmIo()
            val region = bin.optString("\$bin")
            val len = bin.optInt("len", 0)
            val bytes = io?.ringRead?.invoke(region, len)
            if (io == null || bytes == null || bytes.size < len) {
                postToJs(
                        "__elur_module_result",
                        errJson(callId, "internal", "args \$bin ilegibles en '$region'")
                )
                return
            }
            val decoded =
                    try {
                        BinaryCodec.decode(bytes.copyOfRange(0, len))
                    } catch (t: Throwable) {
                        postToJs(
                                "__elur_module_result",
                                errJson(callId, "internal", "args \$bin malformed: ${t.message}")
                        )
                        return
                    }
            // El resultado de una request binaria vuelve binario si
            // cabe (request-scoped negotiation — §2.3 del ADR).
            binaryCalls[callId] = region
            wireArgs =
                    when (decoded) {
                        is JSONObject -> decoded.toString()
                        else -> JSONObject().put("_", decoded).toString()
                    }
        }
        inFlight[callId] = module
        armTimeout(moduleName, module, callId, command)
        // §12/ADR-0094: la cola la declara el comando, no el módulo.
        // "worker" → executor del registry; "main"/"any" → el hilo
        // del caller (dispatch llega en main).
        if (module.threading(command) == "worker") {
            try {
                workerExecutor.execute { runCommand(module, callId, command, wireArgs) }
            } catch (t: Throwable) {
                inFlight.remove(callId)
                binaryCalls.remove(callId)
                postToJs(
                        "__elur_module_result",
                        errJson(callId, "unavailable", "worker queue rechazada")
                )
            }
        } else {
            runCommand(module, callId, command, wireArgs)
        }
    }

    private fun runCommand(module: ElurModule, callId: Int, command: String, argsJson: String) {
        try {
            module.onCommand(callId, command, argsJson, replyFor(callId))
        } catch (t: Throwable) {
            // Si ya respondió (p.ej. reply + throw) la entrada se fue —
            // la excepción tardía no puede reclamar el callId.
            if (inFlight.remove(callId) != null) {
                Log.e("ElurModule", "[${module.name}.$command] excepción", t)
                postToJs(
                        "__elur_module_result",
                        errJson(callId, "internal", "excepción en comando")
                )
            }
        }
    }

    /**
     * Comando estándar `permission.request {id} → {granted}` (spec §10.2): id no declarado →
     * `unknown_command`; host sin flujo → `unavailable`. El diálogo del SO lo ejecuta
     * `permissionRequester` (ElurPermissionGate).
     */
    private fun handlePermissionRequest(callId: Int, module: ElurModule, argsJson: String) {
        val id =
                try {
                    JSONObject(argsJson).optString("id")
                } catch (t: Throwable) {
                    postToJs(
                            "__elur_module_result",
                            errJson(callId, "internal", "args de permission.request inválidos")
                    )
                    return
                }
        val perm = module.permissions[id]
        if (perm == null) {
            postToJs(
                    "__elur_module_result",
                    errJson(
                            callId,
                            "unknown_command",
                            "permiso '$id' no declarado en ${module.name}"
                    )
            )
            return
        }
        val requester = permissionRequester
        if (requester == null) {
            postToJs(
                    "__elur_module_result",
                    errJson(callId, "unavailable", "host sin flujo de permisos")
            )
            return
        }
        inFlight[callId] = module
        val started =
                try {
                    requester(perm) { granted ->
                        replyFor(callId).ok(JSONObject().put("granted", granted).toString())
                    }
                } catch (t: Throwable) {
                    inFlight.remove(callId)
                    Log.e("ElurModule", "[${module.name}.permission.request] excepción", t)
                    postToJs(
                            "__elur_module_result",
                            errJson(callId, "internal", "flujo de permiso falló")
                    )
                    return
                }
        if (!started) {
            inFlight.remove(callId)
            postToJs(
                    "__elur_module_result",
                    errJson(callId, "unavailable", "flujo de permisos no disponible")
            )
        }
    }

    /**
     * `timeoutMs` del comando (§12): sin scheduler inyectado no hay enforcement (JVM-tests lo
     * sustituyen por uno manual). Al expirar responde `timeout` + cancelación cooperativa — la
     * reply tardía se descarta en replyFor.
     */
    private fun armTimeout(moduleName: String, module: ElurModule, callId: Int, command: String) {
        val ms = module.timeoutMs(command)
        if (ms <= 0) return
        val scheduler = timeoutScheduler ?: return
        scheduler.invoke(ms) {
            if (inFlight.remove(callId) != null) {
                safeCancel(module, callId)
                postToJs(
                        "__elur_module_result",
                        errJson(callId, "timeout", "$moduleName.$command excedió ${ms}ms")
                )
            }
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
                                        // ABI declarado del host — el
                                        // runtime JS lo verifica en
                                        // negotiate (abi_mismatch →
                                        // sentinel, ADR-0098).
                                        .put("moduleAbi", MODULE_ABI_VERSION)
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
            "cesm.create" -> {
                // ADR-0106 — creación bajo demanda de regiones CESM
                // declaradas (codec binario, rings de streaming):
                // {name, byteLength, mode?, workletSafe?} → {handle}.
                val io = cesmIo()
                if (io == null) {
                    postToJs(
                            "__elur_module_result",
                            errJson(callId, "unavailable", "CESM no activo en el host")
                    )
                    return
                }
                try {
                    val a = JSONObject(argsJson)
                    val ring = a.optString("mode") == "ring"
                    val h =
                            io.createRegion(
                                    a.getString("name"),
                                    a.getLong("byteLength"),
                                    ring,
                                    a.optBoolean("workletSafe")
                            )
                    if (h == 0L) {
                        postToJs(
                                "__elur_module_result",
                                errJson(
                                        callId,
                                        "internal",
                                        "cesm.create falló (duplicado o inválido)"
                                )
                        )
                    } else {
                        postToJs(
                                "__elur_module_result",
                                okJson(callId, JSONObject().put("handle", h).toString())
                        )
                    }
                } catch (t: Throwable) {
                    postToJs(
                            "__elur_module_result",
                            errJson(callId, "internal", "args de cesm.create inválidos")
                    )
                }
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
        safeCancel(module, callId)
    }

    /**
     * Cancelación cooperativa (§4.2.3): corre en el hilo del caller — un onCancel pesado es culpa
     * del módulo, no del registry. La reply tardía del comando se descarta en replyFor.
     */
    private fun safeCancel(module: ElurModule, callId: Int) {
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
        (workerExecutor as? java.util.concurrent.ExecutorService)?.shutdown()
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
                // Una reply por callId (§4.2.2): la entrada inFlight se
                // consume al responder — una segunda reply, o la tardía
                // tras cancel/timeout, se descarta aquí (antes viajaba
                // al hilo JS y el runtime la ignoraba; ahora además no
                // gasta el bridge).
                override fun ok(dataJson: String) {
                    if (inFlight.remove(callId) != null) {
                        // ADR-0106 — request binaria → reply binaria por
                        // `<region>/out` si el encode cabe; JSON si no.
                        val binRegion = binaryCalls.remove(callId)
                        if (binRegion != null) {
                            val io = cesmIo()
                            val encoded =
                                    try {
                                        BinaryCodec.encode(
                                                org.json.JSONTokener(dataJson).nextValue()
                                        )
                                    } catch (t: Throwable) {
                                        null
                                    }
                            val out = binRegion + "/out"
                            val wrote =
                                    if (io != null && encoded != null) io.ringWrite(out, encoded)
                                    else 0L
                            if (encoded != null && wrote == encoded.size.toLong()) {
                                postToJs(
                                        "__elur_module_result",
                                        "{\"callId\":$callId,\"ok\":true," +
                                                "\"data\":{\"\$bin\":" +
                                                "${JSONObject.quote(out)},\"len\":${encoded.size}}}"
                                )
                                return
                            }
                            // encode/ring fallaron → texto (el JS lo
                            // resuelve igual — marcador solo si viajó).
                        }
                        postToJs(
                                "__elur_module_result",
                                "{\"callId\":$callId,\"ok\":true,\"data\":$dataJson}"
                        )
                    }
                }
                override fun err(code: String, msg: String) {
                    if (inFlight.remove(callId) != null) {
                        binaryCalls.remove(callId)
                        postToJs("__elur_module_result", errJson(callId, code, msg))
                    }
                }
            }

    private fun okJson(callId: Int, dataJson: String): String =
            "{\"callId\":$callId,\"ok\":true,\"data\":$dataJson}"

    private fun errJson(callId: Int, code: String, msg: String): String =
            "{\"callId\":$callId,\"ok\":false,\"error\":{\"code\":" +
                    "${JSONObject.quote(code)},\"msg\":${JSONObject.quote(msg)}}}"
}
