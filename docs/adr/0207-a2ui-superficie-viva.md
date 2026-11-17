# ADR-0207 — Superficie A2UI viva (`mountA2uiSurface`)

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

`createA2uiRenderer` acumula `createSurface`/`updateComponents`/
`updateDataModel` y expone `envelope(surfaceId)`. El consumidor debía
volver a llamar `envelope` + `mountEnvelope` + `createReconciler` por
cada mensaje. En un stream de agente eso destruye y recrea el árbol en
cada `updateDataModel`, pierde el foco del teclado y emite `create-node`
por toda la pantalla cuando solo cambió una signal.

## Decisión

Nuevo `src/sdui/a2uiSurface.ts` exportado desde `@elurjs/universal/sdui`:

```ts
const surface = mountA2uiSurface(renderer, "agent", {
    mount: (mounted) => ({ destroy: () => rec.destroy() }),
    actions: a2uiActions({ onAction }),
    warn,
});
for (const msg of stream) surface.apply(msg);
```

### Datos vs. estructura

- `updateDataModel` → **solo signals**: se recalculan las signals planas
  del model (`dataSignals`) y se escriben en el `mounted.signals` vivo
  dentro de un `batch()`. Las claves borradas se ponen a `null` para
  que un `when` no siga viendo el valor viejo.
- `createSurface`/`updateComponents`/`deleteSurface` → **remount**
  explícito: se destruye el mount anterior y se llama `opts.mount` con
  el nuevo `MountedSdui`. Sin root todavía (`createSurface` o
  `updateComponents` parcial) no se monta nada.
- Los errores de `mountEnvelope` se devuelven como diagnósticos; no
  rompen el stream.

### API del renderer

Se añaden métodos sin cambiar el wire:

- `dataSignals(surfaceId)` — `flattenModel` sin traducir componentes.
- `boundPaths(surfaceId)` — signal plana → JSON Pointer de los bindings
  two-way (`TextField`, `CheckBox`, `Slider`, `DateTimeInput`,
  `ChoicePicker`).
- `sendDataModel(surfaceId)` — flag de `createSurface`.
- `syncModel(surfaceId, read)` — escribe los bindings en el model y
  devuelve el snapshot.

### `sendDataModel`

Si la superficie nació con `sendDataModel: true`, `mountA2uiSurface`
envuelve `a2ui.action`/`a2ui.function`: antes de invocar al handler de
la app sincroniza los bindings y adjunta `dataModel` al payload. Sin
el flag no se toca el payload (compatibilidad).

## Alternativas descartadas

- **Meter el mount dentro de `createA2uiRenderer`** — el renderer es
  transporte/estado puro; el mount depende del backend (reconciler,
  host, testing). Un callback mantiene la separación.
- **Remontar siempre** — el bug que cierra este ADR.
- **Parchear todas las signals del envelope, incluidas las locales**
  — las locales (`__a2ui_tab_*`, `__a2ui_query_*`) no son model; el
  parcheo se limita a `dataSignals` y las claves borradas.
- **Sincronizar el model en cada tecla** — el contrato A2UI lo pide en
  la acción; hacerlo por keystroke multiplicaría writes y rompería la
  semántica de `sendDataModel`.

## Límites declarados

- Un `updateComponents` es estructural: remonta y pierde foco/estado
  local de Tabs/Modal. La actualización estructural incremental es una
  fase posterior.
- El consumidor es dueño del `destroy()` del mount anterior; el handle
  que devuelve `mount` se usa en el remount y en `surface.destroy()`.
- Solo se sincronizan paths declarados como binding two-way; cambios
  de signals que no son bindings no viajan al agente.
- `createA2uiSurface` (renderer propio) es una conveniencia para una
  sola superficie; varias superficies comparten un renderer con
  `mountA2uiSurface`.

## Consecuencias

- Un `updateDataModel` emite únicamente `update-text`/`update-props`
  (verificado con el reconciler real), nunca `create-node`/`delete-node`.
- El agente recibe `dataModel` en `a2ui.action` cuando lo pidió, sin
  que la app tenga que sincronizar a mano.
- `examples/sdui-demo` puede migrar a esta API sin cambiar el backend.

## Verificación

- `tests/unit/test-a2ui-surface.test.ts` — 4 casos:
  - patch O(1) y borrado de hoja;
  - remount estructural + destroy;
  - `sendDataModel` adjunta `dataModel`;
  - sin flag no lo adjunta;
  - con el reconciler real: solo `update-text`, cero
    `create-node`/`delete-node`.
- `tests/parity/sdui-a2ui.js` — qjs/Hermes: superficie viva, no
  remount en datos, `dataModel` sincronizado (24 probes).
- `bun run typecheck` y suite unitaria.
