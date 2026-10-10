# ADR-0170 — ImageService en Linux: libsoup async + misma identidad de request

## Estado

Aceptado e implementado (Linux).

## Contexto

`image src="http…"` era el gap más visible de paridad: el host solo
avisa. El contrato vive en `ElurImageService` (ADR-0071): identidad de
request `(src, bucket)`, waiters dedup por vista, cache acotado por
bytes, presión live, cota de fetch 16MB.

## Decisión

Port del contrato al modelo single-thread (ADR-0158) — sin pool de
threads propio:

- **Fetch**: `soup_session_send_and_read_async` (libsoup-3, dependencia
  nueva del target) — el finish vuelve al main context; nada corre
  fuera del hilo GTK.
- **Decode**: `gdk_texture_new_from_bytes` — PNG/JPEG/WebP vía los
  loaders de GTK4 (glycin). Sin downsampling al bucket: `GtkPicture`
  escala la paintable; el bucket sigue siendo la identidad del cache
  (aproximación declarada — Android sí sub-muestrea ahorrando RAM).
- **data:**: estimación `len*3/4` previa a materializar (rechazo sin
  decodificar si >16MB, igual que Android) + `g_base64_decode` +
  texture; sin cache (la fuente es inline).
- **Local**: `gtk_picture_set_filename` directo (GTK ya carga async
  internamente) — Android lo encola en el service; divergencia
  invisible.
- **Waiters**: `imgInFlight_["bucket|src"]` = ids de nodos esperando;
  rebind sale de la lista vieja (`imgDropWaiter`) y entra en la nueva;
  la entrega solo aplica si `n.imgSrc` sigue siendo el del request
  (nunca entrega fantasma). Entradas in-flight vacías se conservan —
  borrarlas duplicaría el fetch.
- **Cache**: LRU por bytes de textura (`w*h*4`), 16MB; presión live —
  cada nodo contabiliza `imgBytes` de su textura entregada y solo se
  cachea si `imgLiveBytes ≤ 64MB`.
- **Purga**: `destroyAppNode` saca al nodo de waiters y descuenta su
  presión; `shutdown` cancela el cancellable y libera sesión+cache.

## Verificación

`examples/imgtest` — tres fuentes en un frame: `http://localhost:8791`
(servidor python, PNG roja), `data:image/png;base64,…` (triángulo
amarillo/morado) y `/tmp/…png` local (azul/elipse). Las tres pintan
correctas; sin criticals ni fetches duplicados en el log del servidor.

## Consecuencias

`libsoup-3.0` entra al `pkg_check_modules` del target (GTK4 ya la trae
como dependencia habitual del escritorio). Sin cambio de contrato: el
prop `src` ya viajaba por `update-props`.
