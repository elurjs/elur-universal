# ADR-0165 — Transiciones nav declarativas (pendiente — propuesta)

Estado: **propuesta** — no implementada. Documenta el diseño acordado
para la fase futura de transiciones custom multiplataforma.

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

## Decisión (propuesta)

**Descriptor declarativo de transición** — el dev registra datos, no
código:

```ts
// src/transitions/ (DOM-free — compartido por los 3 targets)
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
2. Commit nav-*: el screen-host resuelve `name` → `def` y emite
   `transition: {kind:"custom", name, def}` en la op.
   - `name` desconocido → `system` + warnOnce (misma regla en los 3).
3. Wire:
   - JSON flush: `def` viaja dentro del op — sin cambio de codec.
   - `flushOps`/binario: tras `u8=Custom` se serializa el def
     (duración f32, easing u8 por tabla, flags u8 de props presentes,
     props f32) — **requiere `DL_ABI_VERSION` bump**; hasta entonces el
     carril binario cae a `system` (declarado).
4. Interpretación por host (~50 líneas cada uno — esa es la ganancia):
   - **web**: `element.animate([from, to], {duration, easing})` sobre
     entrante y saliente — mismo choreography que `system` hoy.
   - **Android**: `View.animate().translationX/scaleX/alpha` con el
     interpolador equivalente.
   - **Linux**: el tick-callback existente interpola `gtk_fixed_move` +
     `gtk_widget_set_opacity` (scale pendiente — sin transform en
     GtkFixed; declarar como limitación o emular con size_request).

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

- `scale` en Linux sin transform de GtkFixed — emular via
  `set_size_request` (aproximación) o omitir con warnOnce.
- `spring` es la única easing que no es cubic-bezier — cada host usa su
  curva nativa aproximada (documentar parámetros por host).
- Coreografía de dos capas solo (incoming/outgoing) — no hay "héroe
  compartido" entre pantallas (shared-element queda fuera de alcance).
