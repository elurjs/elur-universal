# ADR-0165 — Transiciones nav declarativas

Estado: **implementada** (web + Linux; Android pendiente — su host
degrada `custom` a `system` hasta que exista el intérprete Kotlin).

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
   - `flushOps`/binario: tras `u8=Custom` se serializa el def
     (duración f32, easing u8 por tabla, flags u8 de props presentes,
     props f32) — **requiere `DL_ABI_VERSION` bump**; hasta entonces el
     carril binario cae a `system` (declarado). Linux hoy solo consume
     flush JSON, así que la limitación no le aplica todavía.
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
   - **Android**: pendiente — el host consume flush JSON así que el
     `def` llega, pero falta el intérprete `View.animate()`; degrada a
     `system` como antes.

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
  `easing` (resueltos por el solver común en Linux, nativo CSS en web).
- Carril binario sin `def` (ver §Flujo.3) — cae a `system` hasta el
  bump de `DL_ABI_VERSION`.
- Android sin intérprete todavía — `custom` degrada a `system`.
- Coreografía de dos capas solo (incoming/outgoing) — no hay "héroe
  compartido" entre pantallas (shared-element queda fuera de alcance).

## Verificación (2025, Linux GTK 4.14.5 + qjs 0.17 + vitest/jsdom)

- `tests/unit/test-transitions.test.ts` — resolución del spec (7 casos:
  def viaja, unknown→system+warnOnce, precedencia de duration).
- `tests/parity/transitions.js` — el mismo contrato bajo QuickJS-ng
  vía router+screen-host reales (ops nav-* con def adjunto).
- `tests/unit/test-web-transitions.test.ts` — def→WAAPI (keyframes,
  easing, parallax del saliente, spring aprox).
- Probe `examples/navtrans` en el host GTK real: `zoom-push`
  (incoming scale 0.5→1 + x 100%→0, outgoing x 0→-30%) interpolado por
  frame-clock ~600 ms; cleanup posterior sin transform residual.
