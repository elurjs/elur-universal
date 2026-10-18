# ADR-0194 — Superficie declarada (`surface`) y carril Skia-árbol en Android

Fecha: 2026-10-19 · Estado: aceptado

## Contexto

`docs/propuestas/skia-renderer-arbol.md` (fases 0-4) deja el carril
Skia del árbol completo como **característica adicional opt-in**:
Platform Views es y sigue siendo el renderer por defecto en todos los
targets (decisión ratificada en conversación — sin promoción a
default). En Linux la selección ya existe por flag/env
(`--renderer skia`, `ELUR_RENDERER=skia`, ADR-0193); Android carecía
de mecanismo equivalente y el runtime JS no tenía forma de conocer la
capacidad del árbol-Skia ni el backend que la alimenta.

La declaración tiene dos niveles con la misma forma que `engine`
(ADR-0083): el desarrollador la fija en `elur.app.json`
(`"surface": "native" | "custom" | "auto"`), el build la copia al
manifiesto, y en dev un extra del intent (`-e surface custom`) la
pide sin rebuild. En release el manifiesto gobierna — los extras no
existen.

## Decisión

### Vocabulario `surface`

- **`native`** — default efectivo. El árbol se materializa en
  Platform Views reales (ElurRenderer). Ausencia del campo = native.
- **`custom`** — el host pinta el árbol completo con Skia
  (`native/skia-tree` + glue del target). En Android:
  `ElurSkiaTreeRenderer` sobre `SurfaceView` raster. Los Platform
  Views (nodos 100 % nativos o elegidos por el framework, ADR-0080)
  siguen siendo Views reales en un overlay hermano — el carril no
  los simula.
- **`auto`** — el framework decide la superficie por plataforma y
  capacidad. Hoy ≡ `native` en todos los targets; la promoción de
  `auto` hacia Skia exige el gate §19.3 de la propuesta (A/B vs
  views + validación Android) — este ADR no la habilita.

### Capacidades declaradas al runtime

Dos miembros nuevos del host object `ElurBridge` (ADR-0158, tabla en
`src/backends/native/hostAbi.ts`):

- **`supportsSkiaTree(): boolean`** — el host puede pintar el árbol
  completo vía `native/skia-tree` (la lib del carril está linkeada).
  `caps.skiaTree` en el `RuntimeDescriptor`. Distinto de
  `caps.skia` (ADR-0123): aquel cubre `canvas` con
  `renderPolicy:"custom"`, un nodo; este cubre la superficie
  completa.
- **`skiaBackend(): string`** — backend que el carril usaría:
  `"raster"` | `"gl"` | `"vulkan"`; `""` = sin lib. Viaja en el
  descriptor como `skiaBackend` (no es booleano — no entra en
  `caps`).

La selección es de arranque, nunca en caliente: cambiar `surface`
exige relanzar la actividad/host.

### Android

- `ElurSkiaTreeRenderer` implementa la misma superficie que el bridge
  invoca por nombre (`applyDisplayListBinary`, `measureNode`,
  `baselineNode`, `setTimer`, `openUrl`, `uiWorklet*`… — la vtable
  duck-typed de `ElurRenderer`) más `ElurHostRenderer`/`ElurSwipeDriver`
  para `MainActivity`/`ElurShellView`.
- Sin `libelur-skiatree.so` en el build, `surface:"custom"` cae a
  views con warn explícito — misma regla de degradación que ADR-0123
  (`canvas` custom sin `libelur-skia.so`).

## Alternativas descartadas

- **`renderer` como nombre de campo** — rechazado: `renderer` en el
  vocabulario del producto ya cubre "quién aplica las ops" a nivel
  host; `surface` describe la superficie de composición (native |
  custom | auto) y evita la ambigüedad con el flag `--renderer` de
  Linux (que queda como detalle del target, no del contrato).
- **Decidir el carril en el backend JS** — rechazado: los backends
  son aplicadores puros (AGENTS.md); la composición es del host.
  JS solo conoce la capacidad declarada.
- **Bump de `BRIDGE_ABI_VERSION`** — no aplica: los dos miembros son
  opcionales (cap por presencia); un host previo simplemente no los
  declara y `caps.skiaTree` es false. Mismo precedente que
  `workletArm`/`reportError` (ADR-0188/0191).

## Consecuencias

- `elur.app.json` admite `surface`; `cli/gen-manifest.mjs` lo copia
  al manifiesto; `ElurManifest.surfaceOf` lo lee con validación del
  vocabulario.
- `NativeBridge`, `HostCapabilities` y `RuntimeDescriptor` ganan las
  declaraciones; el test de ABI los liga a la tabla.
- Android expone `ElurBridge.supportsSkiaTree`/`skiaBackend` en ambos
  bridges (QuickJS y Hermes); Linux los declara bajo
  `ELUR_HAS_SKIA`.
- La promoción de `auto`/`default` queda explícitamente fuera de
  alcance hasta cerrar la fase 4c (A/B + gate §19.3).
