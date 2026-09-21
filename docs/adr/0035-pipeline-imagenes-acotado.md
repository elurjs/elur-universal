# ADR-0035 — Pipeline acotado de imágenes remotas en Android (R5.5)

## Estado

Aceptado — 2026-09-20. **Enmendado 2026-09-20 (V11)**: la auditoría
encontró que los límites eran parciales — la cola del executor, los
bytes comprimidos y la identidad de los waiters seguían sin cota/correctos.
La decisión se endurece en §1, §4, §5 y §6.

## Contexto

`ElurRenderer.loadRemoteImage` cargaba cada `http(s)` src con:

- `newCachedThreadPool()` — pool sin cota: scroll sostenido sobre un feed
  con imágenes creaba un hilo por request concurrente.
- `BitmapFactory.decodeStream` a tamaño nativo — un JPEG 4000×3000 en una
  celda de 52dp asignaba ~48 MB de bitmap por imagen.
- Cero cache — una fila que salía y volvía a ventana re-fetcheaba y
  re-decodificaba.
- Cero dedupe — dos filas con el mismo src lanzaban dos fetches
  concurrentes.
- `view.tag` como única protección de stale — correcta para una vista,
  pero sin estructura para fan-out ni para ciclo de vida del renderer.

En una lista virtual (ADR-0033) las filas reciclan vistas y los src se
repiten: cada defecto anterior se multiplica por el churn del scroll.

## Decisión

Contrato del pipeline en `ElurRenderer` (host Android — no es wire, no
cambia ABI):

### 1. Executor fijo **con cola acotada** (V11)

`ThreadPoolExecutor(4, 4, ArrayBlockingQueue(64))` — `newFixedThreadPool`
usa `LinkedBlockingQueue` **sin cota** (la auditoría demostró 1000+
tareas pendientes con 4 workers bloqueados). Cola llena →
`RejectedExecutionException` en el hilo que encola → el caller libera la
entrada `imageInFlight` y los waiters conservan su tag: el próximo
`loadImage` de ese src reintenta. Nada se encola sin cota y ningún
waiter queda colgado. `destroy()` llama `shutdownNow()` + limpia
`imageInFlight` + `imageCache.evictAll()`.

### 2. Cache LRU por bytes

`LruCache<String, Bitmap>` con `sizeOf = bitmap.byteCount` y techo
**16 MB**. Los límites por *bytes* (no por count) son los correctos para
memoria: el cache nunca excede su presupuesto aunque los bitmaps varíen
de tamaño. Hit = `setImageBitmap` inmediato + `requestLeafRemeasure`,
sin fetch ni decode.

### 3. Single-flight por src

`ConcurrentHashMap<src, CopyOnWriteArrayList<(nodeId, view)>>`. El primer
caller registra la lista de waiters y lanza el trabajo; callers
posteriores con el mismo src se anexan (`putIfAbsent`). Al completar, el
post a main itera waiters y aplica solo a los que siguen ligados
(`view.tag == src && views[wid] === wview` — V11: contenido, no
identidad; nodo vivo). Fallo o éxito, la entrada se elimina — un error no
envenena el cache (el próximo `loadImage` reintenta).

### 4. Bytes comprimidos acotados + downsampling a destino (V11)

- **Fetch con byte cap**: `Content-Length > MAX_IMAGE_BYTES` (16 MB)
  falla antes de leer; sin Content-Length, `readBounded` lee como máximo
  el presupuesto y lanza — un body sin límite no agota el heap. Antes
  `readBytes()` materializaba la respuesta completa sin cota.
- **`disconnect()` en `finally`** — un throw en la lectura ya no deja
  la conexión abierta.
- Dos pasadas `BitmapFactory`: `inJustDecodeBounds` + `inSampleSize`
  hasta que el lado decodificado sea **≤ target**, donde target es el
  lado mayor del view si ya está medido (post-layout) o 1024 px si no.
  El bucle anterior paraba con lado ≤ 2048 — la mitad del presupuesto
  declarado.

### 5. Generación por contenido + lifecycle (V11)

- `view.tag = src` en `loadImage` para **toda** fuente — antes solo el
  branch remoto lo fijaba: cambiar de http a `data:`/asset dejaba el tag
  viejo y un fetch tardío podía sobreescribir la imagen nueva.
- La entrega compara `view.tag == src` (contenido) — **no** `===`:
  dos Strings iguales de distinta instancia compartían fetch pero el
  segundo caller nunca recibía el bitmap. La semántica de staleness se
  conserva: un src distinto cambia el contenido del tag.
- La entrega exige además `views[wid] === wview` (nodo vivo) y
  `deleteNode` purga los waiters del id — delete-node cancela la
  entrega y libera la referencia del View.
- Todo post a main chequea `destroyed` — también el camino de error.
- Error remoto o decode nulo → `ColorDrawable` neutro en los waiters
  aún ligados.

### 6. `data:` y assets pasan por el pool (V11)

Ambas fuentes decodifican en `imageExecutor` (fuera de main — un base64
de 10 MB ya no bloquea la UI) con el mismo byte cap y el mismo
sampling a destino que la vía remota. El stream de asset se cierra con
`use`. Rechazo de cola → tag marcado, reintento al próximo `loadImage`.

## Alternativas descartadas

- **Glide/Coil**: añaden una dependencia de terceros al target y su modelo
  de ciclo de vida (RequestManager por Activity) duplica lo que ya
  resuelven `tag`+`destroyed`. El pipeline propio son ~60 líneas con
  contrato explícito y auditable.
- **Cache por count en vez de bytes**: una imagen 4K contaría como una
  thumbnail — el presupuesto de memoria real se violaría.
- ~~**`inSampleSize` por tamaño de vista**~~ *(superseded V11)*: la vista
  a menudo no tiene bounds al pedir la imagen, pero cuando sí los tiene
  (post-layout, reattach) el sampling los usa — `max(width,height)`
  clampado a 1024px. Sin bounds el techo es 1024px; remeasure post-load
  corrige la geometría.

## Consecuencias

- Memoria acotada de verdad (V11): ≤16 MB cache + ≤4 decodes en vuelo +
  ≤64 tareas encoladas + ≤16 MB comprimidos por fetch. Antes la cola y
  los bytes comprimidos eran ilimitados — "memoria acotada" era falso.
- Hilos acotados: 4 fijos, mueren con el renderer; bitmaps liberados por
  `evictAll()` en destroy.
- Trabajo de red acotado: 1 fetch por src único en vuelo; 0 en cache hit;
  rechazo de cola → reintento natural al próximo loadImage.
- Cancelación real: delete-node purga el waiter (libera el View) y la
  entrega exige tag + nodo vivo; ningún post toca vistas tras destroy.
- `requestLeafRemeasure` por waiter aplicado — la geometría Yoga corrige
  cuando el bitmap materializa (la hoja medía 0×0 sin imagen).

## Verificación

- `assembleDebug` verde (Kotlin + NDK).
- No hay infraestructura de tests unitarios Kotlin en `targets/android`
  (solo `src/main`); la validación de comportamiento queda para el carril
  de dispositivo (feedstress con imágenes remotas) — pendiente explícito
  del item R5.5.
