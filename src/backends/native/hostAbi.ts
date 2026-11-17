// ABI de host — la superficie `ElurBridge` (BRIDGE_ABI_VERSION) como
// dato normativo (ADR-0158, ADR-0172). Fuente del Apéndice I del
// documento maestro (bloques docgen `host-abi-*`): un host de terceros
// implementa estas tablas sin leer el backend ni otro host.
// tests/unit/test-host-abi.test.ts falla si el backend declara o usa un
// método/canal que no esté aquí, si un host (Linux/Android) despacha un
// canal no listado, o si una entrada queda sin uso.
// DOM-free: datos puros.

/** JS → host: método o propiedad del host object global `ElurBridge`. */
export interface HostCall {
    name: string;
    /** Firma TS de la llamada (o tipo de la propiedad). */
    sig: string;
    /** Capacidad que activa su presencia; vacío = requerido. */
    cap: string;
    adr: string;
    doc: string;
}

/** Host → JS: nombre que el host pasa a `__elurCallHandler(name)` o
 *  `__elurCallHandlerWithString(name, payload)`. */
export interface HostChannel {
    name: string;
    /** Forma del payload string; "—" = sin payload. */
    payload: string;
    /** Cuándo lo despacha el host. */
    when: string;
    adr: string;
}

/** Globals que el bundle registra y el host invoca. */
export interface JsGlobal {
    name: string;
    sig: string;
    doc: string;
}

export const HOST_CALLS: readonly HostCall[] = [
    {
        name: "flush", sig: "flush(json: string): void", cap: "",
        adr: "ADR-0008",
        doc: "Display List del frame como JSON `{frame, ops}` (carril de debug y mínimo obligatorio). El backend usa el primer carril presente: flushOps > flushBinary > flush.",
    },
    {
        name: "flushBinary", sig: "flushBinary(bytes: ArrayBuffer): void", cap: "flushBinary",
        adr: "ADR-0008",
        doc: "Mismo frame en el wire binario (Apéndice E); el decoder rechaza `abiVersion` ≠ DL_ABI_VERSION.",
    },
    {
        name: "flushOps", sig: "flushOps(frame: number, ops: DisplayOp[]): void", cap: "flushOps",
        adr: "ADR-0017",
        doc: "Ops como objetos JS del mismo contexto — el host codifica o aplica sin pasar por string (Android codifica en C++; Linux aplica directo).",
    },
    {
        name: "requestFrame", sig: "requestFrame(): void", cap: "requestFrame",
        adr: "ADR-0025",
        doc: "Pide UN callback de frame (vsync del host) → `__elur_frame`. Varias peticiones antes del frame cuentan como una. Sin el método el batching cae al microtask.",
    },
    {
        name: "setTimer", sig: "setTimer(id: number, ms: number): void", cap: "timers",
        adr: "ADR-0134",
        doc: "Arma (o re-arma) el timer one-shot `id` → `__elur_timer` con payload `id` tras `ms`. El backend instala `setTimeout`/`setInterval` encima.",
    },
    {
        name: "clearTimer", sig: "clearTimer(id: number): void", cap: "timers",
        adr: "ADR-0134",
        doc: "Cancela el timer `id`; un disparo ya cancelado no debe llegar.",
    },
    {
        name: "openUrl", sig: "openUrl(url: string): void", cap: "openUrl",
        adr: "ADR-0133",
        doc: "Abre una URL externa con la app del sistema.",
    },
    {
        name: "colorScheme", sig: "colorScheme(): \"light\" | \"dark\"", cap: "colorScheme",
        adr: "ADR-0132",
        doc: "Esquema de color del SO al arrancar; los cambios en vivo llegan por `__elur_scheme`.",
    },
    {
        name: "debugNow", sig: "debugNow(): number", cap: "debugNow",
        adr: "ADR-0139",
        doc: "Reloj fijado para paridad/capturas (ms epoch); ≤ 0 = reloj real.",
    },
    {
        name: "supportsNativeList", sig: "supportsNativeList(): boolean", cap: "nativeList",
        adr: "ADR-0054",
        doc: "true = el host entiende las ops 18–23 y posee ventana, reciclaje y bind por ítem.",
    },
    {
        name: "supportsSkia", sig: "supportsSkia(): boolean", cap: "skia",
        adr: "ADR-0123",
        doc: "true = `canvas` con renderPolicy \"custom\" se pinta en el host; ausente, degrada a vistas con warn.",
    },
    {
        name: "supportsSkiaTree", sig: "supportsSkiaTree(): boolean", cap: "skiaTree",
        adr: "ADR-0194",
        doc: "true = el host puede pintar el árbol completo vía native/skia-tree (surface \"custom\"); ausente, esa superficie degrada a Platform Views con warn.",
    },
    {
        name: "skiaBackend", sig: "skiaBackend(): string", cap: "skiaTree",
        adr: "ADR-0194",
        doc: "Backend del carril Skia-árbol declarado por el host: \"raster\" | \"gl\" | \"vulkan\"; \"\" = sin lib. Descriptor, no gate.",
    },
    {
        name: "callCommand", sig: "callCommand(callId: number, module: string, command: string, argsJson: string): void", cap: "modules",
        adr: "ADR-0076",
        doc: "Invoca un comando de módulo; responde exactamente una vez por `__elur_module_result`, nunca bloquea. `module = \"__elur_module_ctl\"` es el canal de control (handshake/subscribe/unsubscribe/release-all/cesm.*) que atiende el registry del host (Apéndice F).",
    },
    {
        name: "cancelCommand", sig: "cancelCommand(callId: number): void", cap: "modules",
        adr: "ADR-0076",
        doc: "Cancelación cooperativa; el módulo puede responder `cancelled` o ignorarla.",
    },
    {
        name: "uiWorkletStart", sig: "uiWorkletStart(specJson: string): void", cap: "uiWorklet",
        adr: "ADR-0087",
        doc: "Arranca un worklet en el contexto JS del hilo de UI; resultados por `__elur_uiwk`.",
    },
    {
        name: "uiWorkletCancel", sig: "uiWorkletCancel(id: string): void", cap: "uiWorklet",
        adr: "ADR-0087", doc: "Cancela el worklet `id`.",
    },
    {
        name: "uiWorkletSyncSignal", sig: "uiWorkletSyncSignal(name: string, v: number): void", cap: "uiWorklet",
        adr: "ADR-0087", doc: "Propaga al contexto UI un signal capturado por un worklet vivo.",
    },
    {
        name: "uiWorkletReset", sig: "uiWorkletReset(): void", cap: "uiWorklet",
        adr: "ADR-0087", doc: "Teardown del contexto UI de la sesión.",
    },
    {
        name: "workletArm", sig: "workletArm(polls?: number): void", cap: "workletQuota",
        adr: "ADR-0188",
        doc: "Arma la cuota CPU del runtime para la próxima llamada a fn de worklet (polls del interrupt handler; default del host). El aborto llega como excepción uncatchable (ni catch ni finally corren): el handler la desarma al disparar y el host debe invocar `__elurInterruptRecovery` tras el aborto para que el runner expulse la animación in-flight y re-arme el frame.",
    },
    {
        name: "workletDisarm", sig: "workletDisarm(): void", cap: "workletQuota",
        adr: "ADR-0188",
        doc: "Desarma la cuota tras la llamada — el runtime vuelve a contar sin tope. Cubre el path normal/catchable; en aborto uncatchable el propio interrupt handler se auto-desarma al disparar.",
    },
    {
        name: "reportError", sig: "reportError(kind: string, json: string): void", cap: "reportError",
        adr: "ADR-0191",
        doc: "Canal estructurado de errores de producción (session-overflow/session-close/unhandled-rejection/engine-init/js-stall/prev-exit). Payloads JSON con contadores/ids — nunca payloads de app (sin PII). Best-effort: nunca rompe la sesión.",
    },
    {
        name: "engine", sig: "engine: string", cap: "",
        adr: "ADR-0044",
        doc: "Motor DECLARADO por el host (\"quickjs-ng\", \"hermes\", …) — el runtime nunca lo infiere.",
    },
    {
        name: "platform", sig: "platform: string", cap: "",
        adr: "ADR-0044",
        doc: "Plataforma declarada (\"android\" | \"ios\" | \"linux\" | \"windows\" | \"desktop\"); alimenta `Platform.OS` sin define. Ausente = \"android\" (legado).",
    },
    {
        name: "bridgeAbi", sig: "bridgeAbi: number", cap: "",
        adr: "ADR-0172",
        doc: "Versión de esta superficie que el host implementa. ≠ BRIDGE_ABI_VERSION del bundle → la sesión no arranca (fail-loud); ausente = host previo a la declaración.",
    },
    {
        name: "threadModel", sig: "threadModel: \"S\" | \"D\"", cap: "",
        adr: "ADR-0187",
        doc: "Topología de ejecutores DECLARADA: \"S\" = js y ui son el mismo hilo (la cola host→JS es el main loop; los callbacks durante un apply se encolan, nunca anidan); \"D\" = hilo js propio y toda entrada host→JS cruza por posteo explícito. Nunca se infiere del engine. Ausente = \"unknown\".",
    },
];

export const HOST_CHANNELS: readonly HostChannel[] = [
    {
        name: "__elur_frame", payload: "—",
        when: "Una vez por cada requestFrame atendido (callback de vsync).", adr: "ADR-0025",
    },
    {
        name: "__elur_timer", payload: "id del timer (decimal)",
        when: "Vence un timer armado con setTimer y no cancelado.", adr: "ADR-0134",
    },
    {
        name: "__elur_commit_ack", payload: "frame aplicado (decimal)",
        when: "Tras aplicar el commit N en el árbol nativo. Acumulativo; habilita el backpressure (MAX_IN_FLIGHT): un host que nunca ackea nunca difiere.", adr: "ADR-0064",
    },
    {
        name: "__elur_scheme", payload: "\"light\" | \"dark\"",
        when: "Cambia el esquema de color del SO en vivo.", adr: "ADR-0132",
    },
    {
        name: "__elur_viewport", payload: "JSON {width,height,fontScale?} (lógicas)",
        when: "Cambia el viewport lógico (resize/rotación/split-screen).",
        adr: "ADR-0197",
    },
    {
        name: "__elur_insets",
        payload: "JSON {top,right,bottom,left,imeBottom} (lógicas)",
        when: "Cambian los insets de sistema o el IME.",
        adr: "ADR-0197",
    },
    {
        name: "__elur_reduced_motion", payload: "\"1\" | \"0\"",
        when: "Cambia la preferencia de movimiento reducido del SO.",
        adr: "ADR-0197",
    },
    {
        name: "__elur_suspend", payload: "—",
        when: "La superficie pasa a background (sin equivalente en desktop, ADR-0159).", adr: "ADR-0048",
    },
    {
        name: "__elur_resume", payload: "—",
        when: "La superficie vuelve a foreground.", adr: "ADR-0048",
    },
    {
        name: "__elur_close", payload: "—",
        when: "Teardown de la sesión; trabajo tardío posterior se descarta y se cuenta.", adr: "ADR-0048",
    },
    {
        name: "__elur_module_result", payload: "JSON `{callId, ok, data | error:{code,message}}`",
        when: "Respuesta única a un callCommand.", adr: "ADR-0076",
    },
    {
        name: "__elur_module_event", payload: "JSON `{module, event, sessionId, data}`",
        when: "Evento de módulo con suscripción viva en el epoch actual; un evento emitido durante onCommand sale antes que su reply.", adr: "ADR-0076",
    },
    {
        name: "__elur_uiwk", payload: "JSON del resultado del worklet",
        when: "Un worklet de UI termina o se cancela.", adr: "ADR-0087",
    },
    {
        name: "__elur_back", payload: "—",
        when: "Back del sistema (botón, gesto o Alt+← en desktop).", adr: "ADR-0022",
    },
    {
        name: "__elur_deeplink", payload: "`path?query` (scheme y host descartados)",
        when: "Arranque o reapertura por enlace, tras evaluar el bundle y drenar jobs.", adr: "ADR-0022",
    },
    {
        name: "__elur_swipe_begin", payload: "—",
        when: "Empieza un edge-swipe de back (≤ 24 px del borde) — el JS monta el preview de forma síncrona.", adr: "ADR-0013",
    },
    {
        name: "__elur_swipe_commit", payload: "—",
        when: "Se suelta con progreso ≥ 33 % o flick ≥ 0.3 px/ms.", adr: "ADR-0013",
    },
    {
        name: "__elur_swipe_cancel", payload: "—",
        when: "Se suelta por debajo de los umbrales.", adr: "ADR-0013",
    },
    {
        name: "__elur_tab:<id>", payload: "—",
        when: "Selección de una pestaña de la barra nativa del shell; `<id>` = id de la tab (el ScreenHost registra un handler por tab).", adr: "ADR-0022",
    },
    {
        name: "__elur_span_href", payload: "url del span",
        when: "Activación de un `href` de `spans` (el JS decide interna/externa).", adr: "ADR-0147",
    },
    {
        name: "onScroll", payload: "desplazamiento en px físicos (decimal)",
        when: "Canal escalar heredado: scroll del contenedor raíz.", adr: "ADR-0055",
    },
    {
        name: "onDensity", payload: "densidad del display (decimal)",
        when: "Canal escalar heredado: una vez al primer layout.", adr: "ADR-0055",
    },
    {
        name: "onViewportResize", payload: "alto del viewport (decimal)",
        when: "Canal escalar heredado: cambia el alto del viewport.", adr: "ADR-0055",
    },
    {
        name: "<handler de attach-event>", payload: "envelope JSON `{v, event, origin, ts, data}` (§4.4); un payload que no es envelope llega crudo",
        when: "Evento de un nodo con el `handler` que asignó la op `attach-event`. Incluye los handlers internos del reconciler (`__elur_sct:*`, `__elur_foc:*`, `__elur_vscroll:*`) — el host no los distingue.", adr: "ADR-0047",
    },
];

export const JS_GLOBALS: readonly JsGlobal[] = [
    {
        name: "__elurCallHandler", sig: "__elurCallHandler(name: string): void",
        doc: "Despacha un canal o handler sin payload.",
    },
    {
        name: "__elurCallHandlerWithString", sig: "__elurCallHandlerWithString(name: string, payload: string): void",
        doc: "Despacha un canal o handler con payload string (UTF-8 → string JS sin pérdida, astral incluido).",
    },
    {
        name: "__elurFlush", sig: "__elurFlush(): void",
        doc: "Pull: el host pide el commit de las ops pendientes (misma admisión que el frame).",
    },
    {
        name: "__elurInterruptRecovery", sig: "__elurInterruptRecovery(): void",
        doc: "Cap `workletQuota` (ADR-0188): el host la invoca tras un aborto por interrupt — la excepción es uncatchable, así que es este hook quien expulsa la animación in-flight y re-arma el frame. Solo existe si el host declaró `workletArm`/`workletDisarm`.",
    },
];

/** Obligaciones del host que no son un método — orden y entorno. */
export const HOST_OBLIGATIONS: readonly string[] = [
    "El host declara su modelo de ejecutores lógicos (`js` dueño único del runtime, `ui` que aplica frames e input, `bg` de trabajo, y `compositor` de animación delegada como capability opcional) vía `ElurBridge.threadModel`: \"S\" = js y ui son el mismo hilo; \"D\" = hilos distintos con posteo explícito. Nunca se infiere del engine (ADR-0187). El apply de cada flush corre en el ejecutor `ui`, en orden de frame (ADR-0158).",
    "Solo `js` toca el runtime: toda llamada al bundle (eval, `__elurCallHandler*`, `__elurFlush`) ocurre en él — en perfil D cada entrada se postea a su cola; nada comparte `JSValue`/`JSContext` entre hilos (en Linux-D las ops cruzan como JSON a un contexto parse-only del ui).",
    "Todo resultado del ejecutor `bg` re-entra por `js` con el epoch de sesión; si el epoch cambió, se descarta (cancelación cooperativa — los módulos responden `cancelled`).",
    "Ninguna llamada `js`→`ui` bloquea. La medida de texto es pull del propio `ui` durante el layout (hook de Yoga) o usa el motor de texto con instancia propia (`PangoLayout`/`StaticLayout`/`CoreText`/`DirectWrite`) — nunca un latch de widget ni `dispatch_sync` a main.",
    "Anti-reentrancia: un callback host→JS mientras un `applyFrame` está en curso se encola — nunca se anida un `JS_Call` sobre la pila del apply (en perfil D lo da la cola; en S lo exige el guard explícito).",
    "Antes del bundle: instalar `ElurBridge` (con `engine`, `platform`, `bridgeAbi`, `threadModel`) y `console.log/warn/error` hacia el log del host. No instalar `setTimeout`: lo pone el backend sobre `setTimer`.",
    "Instalar `__elurRandom(len) → ArrayBuffer|TypedArray` antes del bundle: CSPRNG síncrono del SO (/dev/urandom en Linux/Android; SecureRandom en Android). Sin él, `crypto.getRandomValues`/`randomUUID` fallan cerrados (ADR-0198) — nunca bytes débiles.",
    "Evaluar el bundle de signals y después el de la app, y drenar la cola de jobs (Promises) tras cada entrada al runtime antes de volver al loop del host.",
    "Strings del wire en UTF-8 sin pérdida en ambas direcciones; números del wire con formato y parseo independientes del locale (ADR-0160). JSON emitido por el host conforme a RFC 8259 (controles escapados).",
    "Cada callCommand recibe exactamente una respuesta; `session_reset`/shutdown cancela lo que está en vuelo.",
    "Tras `__elur_close` nada más se despacha a la sesión; una sesión nueva sobre el mismo contexto vuelve a registrar sus globals.",
];
