# ADR-0204 — `load`/`error` de imagen y `fallbackSrc` en los tres hosts

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

El vocabulario `load`/`error` existía desde el contrato §3.3, pero
`EVENTS_CAPABILITY` los marcaba `no/no/no`: ningún backend los
despachaba. `fallbackSrc` solo tenía una implementación web parcial
(`{once:true}` sobre el primer error):

- no re-armaba el fallback al cambiar `src`;
- el `error` de la app llegaba igual aunque el fallback recuperase la
  imagen;
- un fallback que también fallaba no emitía nada;
- Android/Linux ignoraban la prop.

## Decisión

### Semántica común

- **`load`**: el recurso de imagen se materializó y está visible.
  Payload `{width, height, fallback?}` con las dimensiones del bitmap/
  textura final; `fallback:true` si el recurso mostrado es
  `fallbackSrc`.
- **`error`**: fallo **definitivo** de imagen. Payload
  `{message, fallback?}`; `fallback:true` cuando el fallback también
  falló. Un fallo primario que el fallback recupera **no** emite
  `error`.
- `origin` es `"program"` (el host materializa el recurso; no hay
  interacción de usuario). El contrato `EventOrigin` no cambia.
- Un `src` nuevo re-arma el fallback: el estado "usando fallback" no
  sobrevive a otro recurso.
- `error` es discreto; `load` se emite una vez por materialización
  (incluida la entrega desde cache).

### Web (`src/backends/web/index.ts`)

- Estado por `<img>` (`primary/fallback/usingFallback/suppressError`).
- Listener de error del fallback en **captura**: decide antes del
  listener de app; `suppressError` bloquea el evento recuperable.
- `pickEventData` de `load` lee `naturalWidth/naturalHeight`;
  `fallback` se deriva del estado.
- `setImageSrc`/`setImageFallback` rearman y, si se cambia el fallback
  mientras se muestra el anterior, vuelven a intentar el primario.

### Android (`ElurImageService` + `ElurRenderer`)

- `onDelivered(holderId, view, bmp)` entrega el resultado final (antes
  solo el holder). El renderer decide `load`, fallback o `error`.
- `imageEvents` guarda los canales `load`/`error` (attach/detach);
  `imageFallback`/`imageUsingFallback` guardan el estado.
- Un fallo con fallback reintenta una sola vez con el mismo pipeline
  (identidad de request, waiters, budgets y purga intactos).
- Cola de imágenes llena y `data:` sobredimensionado ahora **liquidan**
  los waiters con `null` (antes se descartaban en silencio, sin evento
  ni fallback).
- Pseudo-ids negativos de filas nativas conservan el mismo camino.

### Linux (`Applicator`)

- `imgSettle` es el punto único de liquidación: aplica la textura,
  emite `load`; si falla y hay fallback, relanza una vez con
  `imageLoad`; si no, vacía el `GtkPicture` y emite `error`.
- `imgDeliver`, cache hit, `data:` y la ruta local pasan por
  `imgSettle`.
- La ruta local deja `gtk_picture_set_filename` (no reporta fallo) y
  decodifica con `gdk_texture_new_from_filename`, para que un asset/ruta
  rota alimente `error`/`fallbackSrc`.
- El decode local/data es síncrono dentro del batch, así que el
  `attach-event` puede llegar después. Los últimos `imgLoaded`/
  `imgFailed` (dimensiones y flag de fallback) se **replican** en el
  attach; el host difiere la llamada JS a después del apply, como un
  evento GTK real.

### Niveles y presupuesto

- `fallbackSrc`, `load` y `error`: `web:"exact", linux:"exact",
  android:"approx"` con ficha ADR-0204. Android no se declara `exact`
  sin ejecución on-device (regla ADR-0196).
- `load`/`error` pasan de `no/no/no` (no divergían) a entradas
  divergentes; el presupuesto de aproximaciones sube **42 → 44**. La
  prop `fallbackSrc` ya era divergente: solo cambia de nivel/ficha.

## Alternativas descartadas

- **Emitir `error` también en el fallo primario** — la app mostraría un
  estado de error que el fallback inmediatamente corrige; el payload
  `fallback` basta para diagnóstico.
- **Fallback en bucle** — un fallback que falla se reintenta indefinida-
  mente; se limita a un intento por `src`.
- **Usar `GtkPicture.set_filename` y emitir `load` optimista** — mentiría
  con rutas rotas; el decode con error real es la única evidencia.
- **Tratar `load`/`error` como `user`** — no hay usuario; `program`
  refleja el origen real sin ampliar el contrato.

## Consecuencias

- `EventDataMap.load/error` ganan `fallback?: boolean` (aditivo).
- El renderer Skia opt-in de Linux sigue sin estos eventos; el nivel
  `exact` certifica el renderer por defecto (views), igual que el resto
  de la matriz.
- La app puede distinguir "cargó el alternativo" (`load.fallback`) y
  "no hay imagen" (`error` definitivo).

## Verificación

- Web: `tests/unit/test-image-fallback.test.ts` — 5 casos (load con
  dimensiones, fallback recuperable, fallback fallido, retirada de
  `src`, re-armado por `src`).
- Linux: probe real con `elur-linux`:
  - `EV load-ok {"width":1,"height":1}`
  - `EV load-fb {"width":1,"height":1,"fallback":true}` (primario
    `http://127.0.0.1:1` falla, data URI recupera)
  - `EV err-bad {"message":"image load failed"}` (sin fallback)
  - `EV err-fb2 {"message":"image load failed","fallback":true}`
    (fallback también falla)
  - `EV err-local {"message":"image load failed"}` (ruta local rota)
- Android: `compileDebugKotlin` + `testDebugUnitTest`
  (`ElurImageServiceTest` valida que el resultado null llega al
  renderer, incluida la cola acotada llena para `data:`/local);
  verificación funcional on-device pendiente de hardware.
- `check-divergences` con budget 44, `typecheck` y suite unitaria.
