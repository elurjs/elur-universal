# ADR-0115 — Coil 3 como engine de fetch+decode remoto de imágenes

Estado: implementado — 2026-10-02.

## Contexto

PENDIENTES §5 listaba "Coil 3 para imágenes — hoy loader propio
(LruCache + BitmapFactory)". El loader propio es `ElurImageService` —
una capa JVM-pura con contratos que Coil no replica tal cual:
identidad de request (src + bucket destino), waiters deduplicados por
view, purga por holder, budgets por bytes (cache 16MB, live 64MB,
fetch 16MB), guards de generación por tag. 16 tests JVM los cubren.

Sustituir el servicio entero por Coil perdería esos invariantes — y
re-escribirlos sobre la API de Coil (Lifecycle, singleton) no aporta:
el renderer ya gestiona ciclo de vida de vistas por holder.

## Decisión

Adopción por delegación: **Coil solo materializa el bitmap remoto**.

- `ElurImageService` gana `fetchRemoteDecoded: ((src, targetPx) -> B?)?`
  — cuando existe, `loadRemote` lo usa en vez del par
  `fetchRemote`+`decode` propios. Toda la semántica alrededor (single-
  flight por ReqKey, waiters, budgets, purga, entrega por generación)
  es idéntica en ambos paths — los tests JVM los ejercitan igual.
- `ElurRenderer` construye un `coil3.ImageLoader` con
  `OkHttpNetworkFetcherFactory` y `memoryCachePolicy(DISABLED)` —
  Coil aporta su disk cache + okhttp (redirects, retry, pooling,
  downsampling a `Size(bucket)`); el memory cache propio se mantiene
  porque ya contabiliza los bytes entregados a vistas vivas
  (double-counting si ambos cachean).
- `fetchRemote`+`decode` (HttpURLConnection+decodeSampled) quedan como
  fallback si el loader Coil no inicializa (`runCatching` → null).
- `data:`/`assets` NO pasan por Coil — son fetch local síncrono y el
  path propio ya es correcto (estimación de bytes antes de
  materializar, mismo sampling).
- Coil ejecuta dentro de `runBlocking` sobre el `imageExecutor`
  acotado existente — la cota de cola (`MAX_IMAGE_QUEUE`) y el rechazo
  explícito conservan su efecto (Coil no encola fuera del pool).

## Verificación

- 16/16 tests JVM de ElurImageServiceTest incluyen el nuevo test del
  path delegado (waiters dedup + una sola llamada de fetch para dos
  views + entrega por generación).
- On-device emulator-5554: feedstress (600 filas con
  `https://picsum.photos/seed/eN/96/96`) renderiza thumbnails reales
  por Coil a ~26fps con scroll en vivo — fetch+decode funciona
  end-to-end.

## Consecuencias

Deps nuevas: `io.coil-kt.coil3:coil:3.2.0`,
`coil-network-okhttp:3.2.0`, `kotlinx-coroutines-android:1.10.2`.
El servicio conserva su capa JVM pura — el único punto de contacto con
Coil es la lambda `fetchRemoteDecoded` inyectada desde el renderer.
