# ADR-0139 — Paridad geométrica automatizada, inspector y avisos strict

Estado: implementado — 2026-10-06. Tooling de verificación visual
(docs §3.16): runner web↔Android por `data-elur-id`, overlay `inspect`
en ambos targets y avisos strict de layout. Sin cambios de contrato
(observabilidad dev); el canal `ElurBridge.debugNow` es aditivo.

## Contexto

Las divergencias de render web↔Android encontradas con Mareas
(ADR-0125, L1/ADR-0127) no eran detectables por la suite: los tests
prueban contratos de datos, no geometría. Medir la paridad exigía leer
coords a mano en cada plataforma.

## Decisión

**Reloj determinista.** `clock()` consulta una hora fijable:
`setDebugNow(ms)` (API), `?__now=<ms>` en web (mountWebApp e
hydrateUniversal lo leen de `location.search`) y `-e now <ms>` en
Android (`MainActivity` → `ElurTrace.debugNowMs` →
`ElurBridge.debugNow()` JNI, ambos bridges). Con hora fijada el timer
no se arma — el signal queda congelado.

**Runner** `cli/visual-parity.mjs` (`elur visual-parity`): renderiza la
misma app en Chromium (Playwright, Chrome del sistema) y en Android con
`-e trace true`; recoge rects por `data-elur-id` (web) y por el volcado
`[rect] begin…end` que `ElurTrace` emite post-layout en unidades lógicas
relativas al container raíz (equivalente al viewport web). Mismo
`idMap` en ambos reconcilers (ADR-0019) → comparación por id con
tolerancia ±1 dp; los `data-elur-type` text/span admiten margen mayor
en `w` (métricas de fuente difieren entre CoreText/Skia/HarfBuzz —
`--text-w-tol`). Reporta divergencias, ids solo presentes en un lado y
capturas lado a lado (`--shots`); exit 1 si algo supera tolerancia.
Mareas es el primer fixture.

**Inspector.** Web: `?__inspect=1` instala un canvas overlay
(`pointer-events:none`, rAF) con cajas magenta, etiquetas id:tipo y los
avisos `[elur]` de console.warn — sin tocar el árbol de la app.
Android: `-e inspect true` añade un `Drawable` al `ViewOverlay` del
container que pinta los mismos rects e ids cada frame. `elur inspect`
reexpone ambos (`--target web --url` imprime la URL, `--target android`
relanza con los extras).

**Avisos strict en runtime.**
- Reconciler (DOM-free, `console.warn`): hijo de `row`+`flexWrap` con
  `flexBasis` sin `flexShrink` y texto largo (>32 chars) dentro de
  `row` sin `flexShrink` — los dos patrones §3.1 que en L1 desbordan
  donde CSS encogía.
- Host Android (tras layout, bajo `ElurTrace`): scroll-view cuyo
  contenido no supera su alto (`[strict] scroll-view id=N …`), una vez
  por id.
- El aviso "bordes por lado en Android" quedó obsoleto: ADR-0131 los
  implementó vía `ElurBoxDrawable`.

## Consecuencias

- La paridad visual deja de ser manual: `elur visual-parity` es la red
  que mide el resto de fases (P5 de la propuesta).
- `ElurTrace` gana dos usos dev (rects + inspector) sin coste en
  release: `enabled`/`inspect` solo se activan por extras del intent en
  builds dev.
- Pendiente del plan: enganchar el runner a CI (web en cada PR,
  Android nightly) — requiere el fixture de Mareas reescrito.
