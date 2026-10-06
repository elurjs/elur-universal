# ADR-0132 — `createTheme`: modos nombrados, esquema del SO y persistencia

Estado: implementado — 2026-10-06. API nueva DOM-free en `src/style/theme.ts`
(exportada por `src/app` y `src/index`); el backend alimenta el esquema del
SO — sin cambio de ABI (canal `__elur_scheme` + `ElurBridge.colorScheme()`
son aditivos al contrato del bridge, ADR-0087).

## Contexto

El día/noche de Mareas era un `computed` por token que leía una signal
global `scheme` — cada token (`ink`, `paper`, `accent`…) repetía el
ternario, no había persistencia y el modo inicial venía hardcodeado. El
SO cambia de esquema (dark mode) y la app debe poder seguirlo o fijar
elección propia.

## Decisión

```ts
const theme = createTheme({
    modes: { day: { ink, paper, … }, night: { ink, paper, … } },
    initial: "system",                    // o un modo fijo
    system: { light: "day", dark: "night" }, // obligatorio con "system"
    persist: "app.theme",                 // kv ambient, opcional
});
theme.choice   // Signal<"day"|"night"|"system"> — set() escribe aquí
theme.mode     // ReadonlySignal — resuelto tras aplicar system
theme.tokens.* // un Signal por token, usable tal cual en style/ui``
```

- **`systemColorScheme`** (`"light"|"dark"`, readonly para la app) es el
  signal compartido: web lo alimenta con `matchMedia` en
  `createWebApplier`, Android con `ElurBridge.colorScheme()` al montar +
  evento `__elur_scheme` en `onConfigurationChanged` (`uiMode` en
  `configChanges`). SSR arranca en `light`; el handler puede fijarlo con
  `setSystemColorScheme` antes del render para coincidir con el cliente.
- **`initial:"system"`** hace que `mode` siga al SO vía `system:{light,
  dark}`; `set(modo)` desconecta del SO; `set("system")` reconecta.
- **`persist`** habla el ABI del módulo kv ambient (objeto `store`,
  `get`/`set` JSON) vía `whenModule` — sin importar `@elurjs/kv` desde
  `src/` (no hay ciclo de paquetes).
- Validación al crear: `modes` vacío lanza; `initial:"system"` sin mapa
  `system` lanza; el tipo `M` se infiere **solo** de `modes` (`NoInfer`
  en `initial`/`system` — sin él TS unificaba `M` con el literal).

## Limitaciones

- Sin media-query de esquema en SSR por defecto: el servidor no sabe el
  esquema del cliente; `setSystemColorScheme` por request (cookie/
  `Sec-CH-Prefers-Color-Scheme`) queda como hook del handler.
- `persist` es best-effort: si kv no está disponible o el JSON es
  inválido, el tema arranca en `initial`.

## Verificación (2026-10-06)

- `tests/unit/test-theme-clock.test.ts` (7): modos, system, persist con
  el kv ambient real, validaciones.
- `tests/parity/dx-authoring.js`: el ciclo system→modo→token corre en
  QuickJS-ng y Hermes.
