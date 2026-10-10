# ADR-0165 — Transiciones nav declarativas

Estado: **implementada** en los tres targets (web WAAPI + Android
ViewPropertyAnimator + Linux frame-clock). El carril binario lleva el
`def` desde **ABI v11**.

## Contexto

Hoy el contrato permite elegir transición por llamada
(`router.push(url, {transition})`, `TransitionSpec = system | none |
custom{name,duration}` — ADR-0013), pero la *definición* es
solo-web: `registerTransition(name, fn)` ejecuta una función JS que
manipula el `HTMLElement` con WAAPI. En nativo esa `fn` no tiene
sujeto (no hay DOM, y el JS del dev no conduce widgets por frame — eso
sería `uiWorklet`), así que Android y Linux degradan `custom` a
`system`.

Además, el carril binario (`flushOps`) serializa solo el `u8` del
`TransitionCode` — el `name` nunca llega al host nativo; solo el flush
JSON lo lleva. El descriptor declarativo debe viajar en ambos.

## Decisión

**Descriptor declarativo de transición** — el dev registra datos, no
código:

```ts
// src/router/transitions.ts (DOM-free — compartido por los 3 targets)
registerTransition("zoom-push", {
  duration: 280,
  easing: "ease-out",
  incoming: { from: { x: "100%" }, to: { x: 0 } },
  outgoing: { from: { x: 0 }, to: { x: "-30%" } },
});
```

Forma del descriptor:

```ts
type TransitionDef = {
  duration?: number;   // ms (default 250)
  easing?: EasingName; // set cerrado
  incoming?: Keyframes; // omite → comportamiento system del host
  outgoing?: Keyframes;
};
type Keyframes = { from?: Props; to?: Props };
type Props = {
  x?: number | string;   // px o "±N%" del ancho del shell
  y?: number | string;
  scale?: number;        // uniforme (scaleX/Y juntos)
  opacity?: number;      // 0..1
};
type EasingName =
  "linear" | "ease-in" | "ease-out" | "ease-in-out" | "spring";
```

## Flujo

1. `registerTransition(name, def)` — registry JS compartido
   (DOM-free), sustituye a la firma web actual con una sobrecarga que
   conserva la variante `fn` solo para web.
2. Commit nav-*: el screen-host resuelve `name` → `def` con
   `resolveTransitionSpec` y emite `transition: {kind:"custom", name,
   duration?, def}` en la op.
   - `name` desconocido → `system` + warnOnce (misma regla en los 3).
   - Precedencia de duración: `spec.duration` (hint por-navegación)
     gana a `def.duration`; default 250 ms.
3. Wire:
   - JSON flush: `def` viaja dentro del op — sin cambio de codec.
   - `flushOps`/binario (**ABI v11**): tras `u8=Custom` sigue un
     `str32` con el spec resuelto serializado
     (`{kind,name,duration?,def?}`). La propuesta original era campos
     tipados (f32/u8); se eligió str32 JSON porque es autodescriptivo,
     reutiliza `DlReader.str32` y el descriptor es chico y por-op —
     el coste de un JSON vs tablas f32 no justifica otro codec
     ad hoc. `DL_ABI_VERSION` 10→11.
   - Linux `flushOps` pasa JSValues vivos al applicator (sin codec) —
     lee el `def` del objeto directo; el wire v11 solo afecta al
     encoder nativo de Android (qjs + jsi) y al `DlDecoder` Kotlin.
4. Interpretación por host:
   - **web** (`src/backends/web/index.ts`): `applyDefTransition` →
     `element.animate([from,to], {duration,easing})` sobre entrante y
     saliente (overlay absoluto detachado, misma coreografía que
     `system`). El registry web conserva la variante `fn` (WAAPI
     directo) — tiene precedencia si ambas formas existen.
   - **Linux** (`targets/linux/src/elur_applicator.cpp`): el tick por
     frame-clock (`NavAnim`) interpola `gtk_fixed_move` (x/y),
     `gtk_widget_set_opacity` (opacity) y `transform:` CSS por nodo
     (scale — resuelto, no hizo falta el workaround de size_request).
   - **Android** (`ElurRenderer.applyDefNavTransition`): interpolador
     nativo por easing (`PathInterpolator` para `cubic-bezier(a,b,c,d)`,
     `OvershootInterpolator` para `spring`) + `View.animate()` con
     translationX/Y, scaleX/Y y alpha — keyframes implícitos WAAPI
     (prop ausente en `to` → valor natural del view).

## Por qué no ejecutar JS del dev en el host

Alternativa descartada: exponer los widgets y dejar que una `fn` JS los
anime — exige `uiWorklet` (canal por frame JS↔host sin bloquear) y
rompe el invariante de hosts aplicadores puros. El set cerrado de
primitivas (`x/y/scale/opacity` × `from/to` × easing) cubre el espacio
real de transiciones de navegación (slide/fade/zoom/parallax/reveal) y
se interpreta igual en todo host — incluidos los futuros.

## Verificación multiplataforma

- Test unitario DOM-free del registry + resolver (paridad bajo qjs).
- Mismo `def` registrado → misma geometría final en web/Android/Linux:
  el visual-parity runner mide rects post-transición por plataforma.
- Capturas mid-slide por host (XTest ya probado en Linux; screencap en
  Android; Playwright frames en web).
- Regla para hosts futuros: el contrato declara las primitivas; cada
  host nuevo implementa el intérprete y pasa el mismo test de geometría
  final.

## Limitaciones declaradas

- `spring` es la única easing que no es cubic-bezier — aproximación por
  host: web usa `cubic-bezier(.34,1.56,.64,1)` (sobreimpulso suave);
  Linux la misma curva por el solver exacto de `animEase`.
- Los hosts además admiten el literal `cubic-bezier(a,b,c,d)` en
  `easing` (resueltos por el solver común en Linux, nativo CSS en web,
  `PathInterpolator` en Android).
- Capa `incoming`/`outgoing` **declarada** especifica todo su
  movimiento: una prop ausente no anima (posición natural) — no hereda
  la coreografía system. La capa ausente sí degrada a system.
  (Divergencia hallada y corregida en Linux durante la verificación:
  un fade-only deslizaba además por el baseline -30%/push.)
- Coreografía de dos capas solo (incoming/outgoing) — no hay "héroe
  compartido" entre pantallas (shared-element queda fuera de alcance).

## Verificación (2025, Linux GTK 4.14.5 + qjs 0.17 + vitest/jsdom)

- `tests/unit/test-wire-property.test.ts` — decoder/proyección del
  campo transition v11 (roundtrip con spec custom).
- `tests/wire/corpus.json` — caso nav custom con `def` (bytes golden
  que el `DlDecoder` Kotlin decodifica en `DlDecoderTest`).

- `tests/unit/test-transitions.test.ts` — resolución del spec (7 casos:
  def viaja, unknown→system+warnOnce, precedencia de duration).
- `tests/parity/transitions.js` — el mismo contrato bajo QuickJS-ng
  vía router+screen-host reales (ops nav-* con def adjunto).
- `tests/unit/test-web-transitions.test.ts` — def→WAAPI (keyframes,
  easing, parallax del saliente, spring aprox).
- Probe `examples/navtrans` en el host GTK real: `zoom-push`
  (incoming scale 0.5→1 + x 100%→0, outgoing x 0→-30%) interpolado por
  frame-clock ~600 ms; cleanup posterior sin transform residual.
