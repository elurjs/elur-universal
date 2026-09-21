# ADR-0035 — Pipeline acotado de imágenes remotas en Android (R5.5)

## Estado

Aceptado — 2026-09-20.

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

### 1. Executor fijo

`newFixedThreadPool(4)` — fetch+decode acotado a 4 hilos. El excedente
encola (FIFO del executor) en vez de crear hilos. `destroy()` llama
`shutdownNow()` + limpia `imageInFlight`.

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
(`view.tag === src`). Fallo o éxito, la entrada se elimina — un error no
envenena el cache (el próximo `loadImage` reintenta).

### 4. Downsampling antes de alocar

Dos pasadas `BitmapFactory`: `inJustDecodeBounds` para leer dimensiones,
luego `inSampleSize` (potencia de 2) hasta que el lado mayor ≤ **1024 px**.
Nunca se materializa el bitmap a tamaño nativo para una celda de feed.

### 5. Stale + lifecycle

- `view.tag = src` por request — una vista reciclada a otro src descarta
  el bitmap tardío (la comparación es por identidad del String del src
  pedido, igual que antes, pero ahora sobre toda la lista de waiters).
- Todo post a main chequea `destroyed` antes de tocar vistas — no hay
  entrega tras `destroy()`.
- Error remoto → `ColorDrawable` neutro en los waiters aún ligados (nunca
  un bitmap de otra celda ni la vista en blanco con tag stale).

### 6. `data:` y assets quedan síncronos

`data:` decodifica inline (ya está en memoria, base64 → bytes) y assets
abre el stream local — ambos sin executor ni cache: el coste es el decode
puntual y la fuente es local. El pipeline acotado existe para la fuente
con latencia real y repetición: red.

## Alternativas descartadas

- **Glide/Coil**: añaden una dependencia de terceros al target y su modelo
  de ciclo de vida (RequestManager por Activity) duplica lo que ya
  resuelven `tag`+`destroyed`. El pipeline propio son ~60 líneas con
  contrato explícito y auditable.
- **Cache por count en vez de bytes**: una imagen 4K contaría como una
  thumbnail — el presupuesto de memoria real se violaría.
- **`inSampleSize` por tamaño de vista**: la vista no tiene bounds al
  llegar la imagen (Yoga mide con la imagen ausente). 1024px es el
  invariante del contrato; remeasure post-load corrige la geometría.

## Consecuencias

- Memoria de imágenes acotada: ≤16 MB cache + ≤4 decodes en vuelo.
- Hilos acotados: 4 fijos, mueren con el renderer.
- Trabajo de red acotado: 1 fetch por src único en vuelo; 0 en cache hit.
- `requestLeafRemeasure` por waiter aplicado — la geometría Yoga corrige
  cuando el bitmap materializa (la hoja medía 0×0 sin imagen).

## Verificación

- `assembleDebug` verde (Kotlin + NDK).
- No hay infraestructura de tests unitarios Kotlin en `targets/android`
  (solo `src/main`); la validación de comportamiento queda para el carril
  de dispositivo (feedstress con imágenes remotas) — pendiente explícito
  del item R5.5.
