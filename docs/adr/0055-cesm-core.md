# ADR-0055 — CESM: CrossEngineSharedMemory, núcleo mínimo para worklets

## Estado

Aceptado — 2026-09-23.

## Contexto

La arquitectura confirmada (doc maestro §5/§6.1) ejecuta la app en Hermes
(hilo JS) y los worklets en mini-contextos QuickJS-ng del hilo UI. Dos
runtimes distintos implican dos heaps y dos GCs: ningún objeto JS puede
compartirse. Un worklet que captura un signal necesita leer su valor cada
frame sin pasar por la cola del hilo JS — un mensaje por frame por signal
es exactamente el tráfico que §6.4 diseñó evitar.

§6.4 define CESM completo (21 subsecciones: ring regions, audio/cámara,
suite completa de sync helpers). Este ADR fija el **subconjunto mínimo
implementable** que worklets requiere, dejando el resto para iteraciones
futuras. Reglas heredadas intactas: opt-in, capability
`elur.shared-memory`, nunca camino único, handles opacos, el core no
conoce motores, no aparece en el IR.

## Decisión

### Ubicación

`native/cesm/` — código C++ de host **compartido por todas las
plataformas nativas** (Android y Linux hoy; iOS, Windows y macOS después — ADR-0180). No vive en
`targets/android` porque es agnóstico de plataforma y de motor. Web no lo
consume (un solo motor; `SharedArrayBuffer` real exigiría COOP/COEP y no
cruza motores). El glue de plataforma (JNI si el host crea regiones)
vive en `targets/` como siempre.

### Núcleo (`core/`)

- `Region`: bloque de memoria nativa con nombre, `byteLength`, modo
  `plain` (ring difiere), acceso `read|write|readWrite`, flag
  `workletSafe`, refcount atómico y contador de proyecciones vivas.
  Una región **nunca se libera con una proyección JS viva** (regla §6.4.7).
- `Core`: `createRegion`, `attachRegion(name)`, `releaseRegion`,
  `registerEngine(id, adapter)`, y gate de capability inyectado por el
  host (`hasCapability`). Registry protegido por mutex; el acceso a datos
  de región es dominio del consumidor vía sync helpers.
- Handles `uint64_t` opacos; `0` inválido. Nada de punteros crudos a JS.

### Semántica de valor: slots latest-value con seqlock

La región `plain` se interpreta como `{ u64 seq, u64 slots[N] }`:

- **Escritura** (`slotWrite`/`slotsWrite`): `seq++` (impar) → escribir
  slots → `seq++` (par). Ambos pasos `memory_order_release`.
- **Lectura** (`slotRead`/`slotsRead`): leer `seq` (acquire) → copiar
  slots → releer `seq`. Si difiere o es impar → retry. El lector ve un
  snapshot consistente del lote, nunca lecturas rasgadas.
- **Latest-wins** por construcción: escrituras concurrentes se
  serializan por `seq`; el lector siempre obtiene el último lote
  completo.

Los sync helpers completos de §6.4.15 (`waitForSignal`, `notify`, CAS
expuesto) se difieren: el MVP solo expone lo que el seqlock necesita.

### Adapters (`adapters/`)

- `quickjs/`: proyección como `JS_NewArrayBuffer` sobre memoria externa
  (el `free_func` de QuickJS descuenta la proyección — garantiza la regla
  de vida) + `ElurSharedMemory.attach(name)`/`dispose()`/`version()`.
- `hermes/`: HostObject JSI con `MutableBuffer` externo cuyo destructor
  descuenta la proyección. Mismo contrato JS en ambos motores.

### Tres canales del worklet (completando §5.7 de la propuesta)

1. Registro: bytecode + capturas congeladas — mensaje serializado, una
   vez. No es CESM.
2. Lectura per-frame de signals: **CESM** — regiones `plain`
   latest-value.
3. Eventos worklet→app: bridge con epoch — no es CESM (§6.4.8).

### Fallback obligatorio

Si el host no ofrece CESM (capability ausente, web, adapter no
registrado), la misma actualización viaja como mensaje coalescido al
mini-contexto. El worklet funciona idéntico; solo cambia el coste. El
JS facade devuelve `null` y el llamador usa el camino de mensajes.

### Contrato de módulo

`NativeModuleDef` gana `sharedMemory?: Record<string, RegionDecl>` y la
capability `"elur.shared-memory"`; bump `NATIVE_ABI_VERSION` 1 → 2.

### Canal de eventos continuos (aplicación inmediata)

Los eventos continuos con payload **numérico** viajan por región en vez
de serializarse por tick:

- El host escribe slots con `cesmWrite` (JNI directo al core — el host
  también es "motor" en este contrato) y envía el envelope con marcador
  `data = {"$cesm":"ev:<handler>:<event>","keys":[...]}`.
- El backend resuelve el marcador en `dispatchEvent`:
  `{keys[i]: slots[i]}` + campos extra del marcador (contexto de attach
  como `key` de filas) → el handler recibe **el mismo objeto** que con
  JSON. El valor leído es el último escrito, aunque el tick coalescido
  fuera más viejo.
- Fallback intacto: con CESM deshabilitado o si create/write falla, el
  host emite el JSON `{y,vh}`/`{start,end}` de siempre — el marcador
  nunca llega a JS sin región creada.
- Aplicado hoy a: scroll por nodo (`{y,vh[,ty]}` — `ty` solo en ticks
  de fling) y `select` (`{start,end}`). No aplican: payloads con
  strings (`input`, row events), eventos discretos (`press`, `change`),
  ni canales de payload escalar sin envelope (`onScroll`,
  `onViewportResize`, `onDensity` — su contrato es el número crudo).
- Las regiones `ev:*` viven por sesión: release en `renderer.destroy()`
  + `Core.clear()` en `nativeDestroy` + `disposeSharedRegions()` en el
  `close()` del backend JS.

La decisión de API JS: el marcador se resuelve dentro del envelope y el
handler ve `env.data` idéntico al fallback — cero cambio de contrato
visible para la app.

## Alternativas descartadas

| Opción | Por qué no |
| --- | --- |
| Mensajería serializada para todo | Correcta como fallback; un signal por frame por worklet la convierte en la cola que CESM existe para evitar |
| Segundo runtime Hermes para worklets | Confirmado 2026-09-23: QuickJS-ng — instanciación barata y refcount sin pausas de GC en frame |
| `SharedArrayBuffer` estándar | Hermes no lo soporta completo; ataría el contrato a un motor |
| Cesm completo de §6.4 de entrada | Ring/audio/cámara/wait-notify sin consumidor hoy; se añaden cuando un módulo real lo pida |

## Consecuencias

- `native/` se convierte en el directorio de C++ de host compartido
  (primera entrada; AGENTS lo documenta).
- El TCK gana un test: worklet lee signal actualizado mid-frame → valor
  coalescido correcto; misma feature sin CESM vía fallback.
- Nada del camino estable cambia: display list, commands y eventos
  siguen siendo el transporte de UI.

## Evidencia de tests

Completada en `native/cesm/tests/README.md` — harness standalone x86:
core puro, seqlock bajo estrés multihilo, adapter QuickJS con runtime
real, ciclo de vida de proyecciones y fallback. Adapter Hermes:
compile-check contra headers JSI (sin `libhermes` enlazable en x86);
su test de runtime corre en dispositivo.
