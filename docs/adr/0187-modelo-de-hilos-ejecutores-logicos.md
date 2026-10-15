# ADR-0187: Modelo de hilos — cuatro ejecutores lógicos, invariantes y perfiles de conformidad

Fecha: 2026-10-15 · Estado: aceptado

## Contexto

El Apéndice I.4 exige un hilo JS **dueño único** del runtime y que el
`apply` corra en el hilo UI — pero nunca exige que sean hilos
distintos. Eso dejó dos huecos detectados por revisión:

1. **La topología no se declara ni se prueba.** Linux (GTK
   single-thread) es legal y su TCK 36/36 no puede ejercer carreras
   flush↔apply, visibilidad de memoria ni latches de medida — un bug de
   ordenamiento entre hilos pasaría en Linux y aparecería solo en
   Android (o iOS). A la inversa, el riesgo exclusivo del perfil de un
   solo hilo — **reentrancia**: una señal GTK que entra a JS durante
   un `applyFrame` anidaría un `JS_Call` sobre la pila del apply — solo
   se ve en Linux.
2. **CESM sin concurrencia real.** Seqlock, ring SPSC y CAS
   (ADR-0055/0113) solo cobran sentido con dos hilos; hoy solo el JNI
   de Android los ejerce.
3. Secundarios: medida de texto — el plan iOS (`dispatch_sync` a main)
   reintroduce un bloqueo js→ui; `ImageService` Linux usa libsoup
   single-thread (I/O async pero decode en el hilo UI, ADR-0170); el
   SIGABRT de `yoga.dirty()` (Ap. H §6) sigue protegido por convención.

Piezas ya existentes que este ADR formaliza, no inventa:
`CommandSpec.threading:"main"|"worker"|"any"` + `timeoutMs`
(ADR-0094), el error `cancelled` y el epoch de sesión, el runner de
worklets `MainThreadRunner`/`UiThreadRunner` (ya es una abstracción de
ejecutor), Coil/RenderThread/Core Animation como delegación de animación.

## Decisión

### Cuatro ejecutores lógicos

El contrato habla de ejecutores **lógicos**; cada host los mapea a lo
que tenga. El JS nunca direcciona un hilo — solo la semántica.

| Ejecutor | Rol | Android | Linux | iOS (spec) | Windows (spec) |
| --- | --- | --- | --- | --- | --- |
| `js` | dueño único del runtime | JsThread dedicado | hilo GTK (= `ui`, perfil S) o dedicado (perfil D) | hilo dedicado | hilo dedicado |
| `ui` | apply, input, medida | main | hilo GTK | main | DispatcherQueue |
| `bg` | I/O, decode, trabajo host | Executor/Coil | GTask/GThreadPool | GCD | ThreadPool |
| `compositor` | animación **delegada** (capability opcional, nunca direccionado por JS) | RenderThread | sin equivalente real (frame clock = hilo `ui`) | Core Animation — **otro proceso**, no un hilo | Composition |

### Invariantes normativos (Ap. I.4)

1. **Propiedad**: solo `js` toca el runtime — toda entrada host→JS se
   serializa por la cola del ejecutor `js`.
2. **Epoch**: todo resultado de `bg` re-entra por `js` con el epoch de
   sesión; epoch cambiado → se descarta (ya normativo vía registry).
3. **No-bloqueo js→ui**: ninguna llamada `js`→`ui` bloquea. La medida
   de texto es un **pull del ejecutor `ui`** durante el layout (hook de
   Yoga dentro de apply — Linux y Android ya lo hacen así), o usa el
   motor de texto con instancia propia (`PangoLayout`/`StaticLayout`/
   `CoreText`/`DirectWrite`) — nunca un latch de widget.
4. **Anti-reentrancia**: un callback host→JS mientras un apply está en
   curso se **encola**, nunca se anida en la pila del apply. Cierra el
   riesgo exclusivo del perfil S (señal GTK emitida por la mutación de
   un widget dentro de `applyFrame`).
5. **Cancelación**: `session_reset`/shutdown cancela lo que está en
   vuelo; los módulos responden `cancelled` (ya normativo).

### `threadModel` en el hello

El host declara su topología en `ElurBridge.threadModel` — `"S"` (JS y
UI mismo hilo) o `"D"` (distintos), igual que `engine`/`platform`
(ADR-0044): identidad declarada, nunca inferida. Aditivo en
`RuntimeDescriptor` — ausente → `"unknown"`, no rompe hosts viejos.

### Perfiles de conformidad

- **Perfil S**: carril de **reentrancia** obligatorio — un evento
  inyectado durante un apply debe llegar encolado, nunca anidado.
- **Perfil D**: carril de **orden/interleaving** — ack monótono,
  epoch válido, scheduler con semilla en el carril de sesión
  (interleaving determinista estilo loom/Shuttle, versión ligera).
- **Carril `sched` con semilla** (TCK sesión, ambos perfiles + CLI):
  64 pasos de un LCG sobre {emit, frame, suspend, resume, yield} —
  asserts de commits monótonos, estados válidos, cero excepciones y
  cola drenada tras el resume final. El `suspend` usa dwell real:
  el timer que sigue se **parquea** (ADR-0134) y el resume llega por
  el canal no parqueable (microtask que drena en la llegada del
  timer aparcado — mismo camino que un `onResume` del host).

### Linux Perfil D (`ELUR_THREAD_MODEL_D`)

Flag de **build** (honesto: TSan lo ve todo, sin branch oculto en
runtime). Diseño:

- El hilo `js` posee `JSRuntime`/`JSContext` y una cola de tareas
  (mutex+cond); todo `JS_Call`/eval corre ahí.
- El hilo `ui` (GTK) posee widgets **y un segundo contexto QuickJS
  parse-only** (`g_pctx`): las ops cruzan como JSON string; `flushOps`
  (JSValue vivo in-process) **no se instala** → `caps.flushOps=false`
  → el backend usa el carril `flush` JSON — frontera de marshal real,
  misma forma que el JNI de Android.
- Medida: hook de Yoga dentro de `applyFrame` → sigue en `ui`, sin
  latch (invariante 3 cumplida estructuralmente).
- Commit-ack/eventos/timers/deeplink postean a la cola de `js` —
  orden de emisión conservado.
- `threadModel` declara `"D"`. CI corre el smoke bajo
  **ThreadSanitizer** (`ELUR_TSAN=ON`).

Límite declarado: CESM en Linux-D ejerce el boundary de marshal y el
orden, pero su seqlock/SPSC solo recibe contención real cuando exista
un segundo accesor nativo (hoy: JNI Android; un stress CESM con hilo
C++ lector queda como carril optativo del TCK).

## Verificación (2026-10-15, implementado)

- **Build**: `-DELUR_THREAD_MODEL_D=ON` compila limpio; default OFF
  conserva el perfil S certificado.
- **TCK host Linux**: 40/40 en **ambos** perfiles (sesión + host +
  módulos + sched). El carril `sched` discrimina de verdad: perfil S
  midió `deferAck=61` (la contra-presión ejercitada por el ack que
  vuelve encolado a idle) contra `deferAck=0` en perfil D (el ack
  cruza por la cola js con otro timing) — mismo seed, interleavings
  distintos.
- **TSan** (`-DELUR_TSAN=ON`, `setarch -R` por ASLR): TCK completo
  en D sin una sola carrera en código Elur. Los 42 reports son
  internos de GLib (hilos `gdbus`/`dconf worker`/gallium que glib
  crea) — suprimidos por `targets/linux/ci/tsan.supp`; el job
  `linux-threads` de CI corre esto en cada push.
- **App real**: Mareas monta 170 rects bajo perfil D — idéntico al S.
- **Módulos bajo D**: 17/17 — dispatch en el hilo js, replies por la
  cola, sin tocar GTK (las factories `platformViews` las invoca el
  aplicador en `ui`).

## Consecuencias

- Ap. I.4 pasa a nombrar ejecutores + las 5 invariantes; §19.4 y el
  estado de Linux declaran ambos perfiles.
- `elur.worker` (contexto QuickJS propio, heap sin compartir,
  mensajes por codec binario + regiones CESM, ciclo de vida atado a
  sesión) queda **diferido declarado**: antes de él, el cómputo pesado
  va a módulos nativos `threading:"worker"`.
- Animación delegada al `compositor` (Core Animation/RenderThread/
  Composition): diferida — capability futura cuando un consumidor la
  exija (gate §19.3-style).

## Alternativas descartadas

- *Exigir dos hilos en el contrato*: ilegaliza el host GTK
  single-thread que ya está certificado; el contrato manda la
  semántica, no la topología.
- *threadModel como capability (`caps`)*: no es negociable ni
  desactivable — es un hecho del host, igual que `engine`. Va en el
  bloque de identidad.
- *Flag de runtime para el modo D de Linux*: una branch oculta que
  TSan/cobertura no verían; build flag honesto.
- *Third executor pool JS (workers) ahora*: sin consumidor — el
  canal de datos ya existe (CESM + codec binario), la capability
  `elur.worker` queda escrita como diferido, no implementada.

## Referencias

- Ap. I (ABI del bridge), Ap. G (CESM), §17.2 (estándar TCK), §19.4
- ADR-0044 (identidad declarada), ADR-0094 (threading/timeout por
  comando), ADR-0158 (ABI explícita), ADR-0170 (ImageService),
  ADR-0176 (TCK plataforma Linux), ADR-0181 (uiWorklet por
  MainThreadRunner)
