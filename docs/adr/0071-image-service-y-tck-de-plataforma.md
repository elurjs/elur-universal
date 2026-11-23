# ADR-0071 — ImageService extraído + TCK de plataforma on-device

Estado: aceptado — 2026-09-25 · hallazgo U17 (auditoría v4.1 §12)

## Contexto

La auditoría U17 marcaba dos frentes:

1. **Pipeline de imágenes con defectos de ownership**: waiters duplicados
   por cada rebind de la misma imagen en vuelo; los pseudo-IDs de holders
   de lista nativa no se purgaban en `deleteNode(listId)`; `data:` se
   decodificaba entero antes de verificar el límite de bytes; la cache se
   identificaba solo por URL aunque el decode depende del tamaño destino;
   la cota de cache no contaba bytes de bitmap.
2. **Sin certificación de plataforma**: cero tests en `src/test`, dumps
   históricos stale, nada probaba IME en filas recicladas, a11y, RTL,
   fuentes ni memoria/energía en dispositivo.

## Decisión 1 — `ElurImageService<V, B>` genérico, ownership explícito

El pipeline se extrajo de `ElurRenderer` a una clase **100% Kotlin puro**
genérica en `<V view, B bitmap>` con todas las primitivas Android
inyectadas (submit, postMain, fetchRemote, fetchLocal, decode, setImage,
tagOf, isAlive, byteCountOf, decodeBase64, log, onDelivered). La semántica
completa es JVM-testable sin Robolectric:

- **Identidad de request** = `src + destBucket` (el bucket cuantiza el
  tamaño destino) — dos destinos distintos no comparten request.
- **Waiters dedup por view** — el mismo view rebindeado no duplica waiter;
  la segunda `load` sólo actualiza la entrada del waiter.
- **Purga por holder** — `removeViews(views)` cancela waiters de un set de
  vistas; `deleteNode(listId)` itera los ImageViews de los holders
  reciclados (`ElurListView.collectImageViews`).
- **Budgets**: cola acotada (64), entrada comprimida ≤16 MB con lectura
  acotada (nunca materializa un cuerpo mayor), lado decodificado ≤1024,
  waiters/request acotados, LRU acotada por **bytes de bitmap reales**
  (`byteCountOf`), no por entradas.
- **`data:`**: tamaño del payload verificado ANTES de decodificar base64 —
  un data URI gigante ni siquiera se materializa.
- **Guards de entrega**: tag del view (`tagOf`) para reciclados +
  liveness (`isAlive`, pseudo-ids negativos de filas siempre "vivos" pero
  con tag de generation) — un bitmap tardío nunca cae en una vista que ya
  muestra otra cosa.
- **Errores → placeholder** a todos los waiters + entrada inFlight
  liberada → reintentos posteriores permitidos.

## Decisión 2 — prop universal `dir`

`dir="ltr"|"rtl"` se añade al vocabulario de props universales (viaja en
`update-props` JSON — sin bump de ABI):

- **Web**: `el.setAttribute("dir", v)` — semántica HTML completa.
- **Android**: `view.layoutDirection` + `TextView.textDirection`.

**Limitación documentada**: el orden de hijos de un `row` NO se invierte
bajo `dir=rtl` — Yoga resuelve posiciones absolutas en LTR y el renderer
posiciona por `leftMargin`. RTL verificado a nivel **texto** (alineación
y bidi dentro del leaf). El mirroring de flex queda pendiente de que el
layout engine soporte dirección — no se presenta como implementado.

Bug asociado corregido: `applyLayout` usaba la gravedad default de
`FrameLayout` (`TOP|START`), que bajo `layoutDirection=RTL` en el padre
reinterpreta el margen desde la derecha y superpone a TODOS los hijos en
el borde derecho. La gravedad queda fijada a `TOP|LEFT` — posiciones
absolutas inmunes a la dirección del ancestro.

## Decisión 3 — TCK de plataforma reproducible

`tests/tck/platform.ts` + `tests/tck/platform-entry.ts` +
`cli/tck-platform.mjs`: un solo APK que ejercita todos los carriles y un
harness que los verifica con **evidencia real** (uiautomator dump +
screencap con pixel-checks vía PIL + logcat + dumpsys), no "no crashea":

| Carril | Verificación |
| --- | --- |
| boot | `engine ready` + `caps=…,nativeList` en logcat |
| img remote | pixel verde (server del harness en 10.0.2.2:8377) |
| img slow | headers+body streameado 8s: placeholder→bitmap (waiters) |
| img error | puerto muerto → placeholder gris + `ElurImageService` en logcat |
| img data:/asset | pixel rojo/azul — data decodificada, asset de `assets/` |
| dir | centroide de tinta: `dir=rtl` alinea el texto a la derecha |
| fuentes | `fontFamily` serif/mono — nodos + screenshot de evidencia |
| IME | tap en EditText → `mInputShown`; `input text` → texto en dump |
| a11y | `label`→`content-desc` en dump; `accessible=false` nota INFO |
| reciclaje | 15 flings → filas nuevas en dump + imágenes de fila verdes |
| memoria | `dumpsys meminfo` PSS antes/después (delta acotado, reportado) |
| energía | `dumpsys batterystats` por-uid (INFO — el emulador no estima) |
| lifecycle | force-stop + relaunch → sesión limpia `engine ready` |
| crash | cero `FATAL EXCEPTION` en toda la sesión |

Resultado: **17/17 en QuickJS y 17/17 en Hermes** (2026-09-25,
emulator-5554 x86_64 API 35). Reporte + screenshot en
`docs/benchmarks/tck-platform-*/`.

`network_security_config.xml` permite cleartext **solo** a `10.0.2.2`
(host del emulador) — el server del TCK no usa TLS; todo otro dominio
sigue exigiendo HTTPS (`base-config cleartextTrafficPermitted=false`).

## Loader nativo maduro — evaluado y descartado (por ahora)

La auditoría pedía "evaluar un loader nativo maduro detrás del puerto".
Glide/Coil/Picasso resuelven el problema general de imágenes pero:

- ninguno expone el contrato de este framework: waiters por view con
  purga por holder, presupuesto de bytes compartido con la LRU, decode
  muestreado a bucket destino, guards tag+liveness contra reciclaje;
- añaden ~1 MB de AAR y su propio modelo de lifecycle que habría que
  re-adaptar a los pseudo-IDs de lista nativa;
- el servicio extraído son ~250 líneas con semántica completamente
  JVM-testable — el riesgo de mantenerlo es menor que el de adaptar.

El puerto queda: `ElurImageService` ya es inyectable — un loader externo
puede reemplazar `fetchRemote`/`decode` sin tocar el renderer.

## Pendientes honestos (no certificados)

- **TalkBack real** (orden de foco, acciones) — uiautomator no lo
  ejercita; requiere instrumentation + servicio a11y.
- **RTL en orden de hijos flex** — limitación de layout (ver Decisión 2).
- **Energía** — `batterystats` en emulador no estima por-uid; se captura
  como evidencia pero no es medición. Requiere dispositivo físico.
- **Fuentes** — typeface verificado por evidencia visual, no por
  aserción de métricas tipográficas.
- **iOS/desktop/Skia** — fuera de alcance; no se presentan como
  implementados.

## Tests

- `ElurImageServiceTest` — 14 tests JVM puros: cache hit, single-flight,
  dedup de waiter por view, purga por holder, stale tag, vista muerta,
  data URI ok/oversize/decodificación, remoto ok/fallo, asset ok/fallo,
  queue saturada → reintento, waiter cap, entrega sin cache bajo presión.
- `cli/tck-platform.mjs` — 17 checks on-device por engine.
