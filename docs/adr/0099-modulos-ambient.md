# ADR-0099 — Resolución ambient de módulos (facades estilo RN)

Estado: aceptado (implementado) — 2026-09-30

## Contexto

El contrato de módulos exponía solo el nivel crudo: la app declaraba
defs en `services.modules`, el mount negociaba, y cada llamada al
paquete exigía pescar y pasar el handle — `locate(mount.modules["location"])`.
Eso es equivalente a usar `NativeModules` crudo: correcto pero hostil
como API de consumo de librerías de terceros. Todo framework relevante
(RN `NativeModules`/`TurboModuleRegistry`, Flutter `MethodChannel`,
Capacitor `Plugins`, Tauri `invoke`) resuelve el binding vía un
registro **global** — la librería se usa con `import { x }; x()`.

## Decisión

**Registro ambient nombre→`ModuleEntry` sobre `globalThis`, poblado por
`negotiate` y retirado por `reset`:**

- `negotiate` publica handles vivos **y** sentinels — el ambient ve la
  misma disponibilidad que `mount.modules`.
- Cada `ModuleRuntime` publica con un token propio; `reset` retira solo
  sus entradas — un reset no invalida handles de otro mount vivo, y un
  epoch muerto no deja handles rancios.
- `resolveModule(name, override?)`: `override` explícito gana siempre
  (tests, multi-mount); sin slot publicado → sentinel
  `{status:"unavailable", reason:"capability"}` — fail-loud, nunca
  null implícito.
- El registro vive en `globalThis.__elur_module_handles` porque los
  bundles generados inlinan `src/native` por copia — un mapa por-módulo
  se duplicaría y quedaría vacío en `elurLocation.js`.
- Facades de paquete: `locate()`, `createKvStore()`, `createI18n()` —
  el arg explícito queda como override (`undefined` → ambient, `null`
  = opt-out del host).

Semántica de consumo resultante:

```ts
const app = mountEmbeddedApp(myApp, { modules: { optional: [locationModuleDef] } });
await app.ready;
const fix = await locate();            // resuelve el handle ambient
```

## Consecuencias

- API de consumo al nivel de RN/Flutter: `import + llamar`, sin
  pescar handles ni pasarlos por llamada.
- La declaración `services.modules` sigue siendo el gate: sin declarar,
  nada se negocia y el ambient devuelve sentinel — no hay binding
  implícito que escape la negociación.
- Tests y multi-mount conservan el camino explícito (arg u
  `opts.module`) — el ambient es el default, no el único camino.
- Descartado — bind explícito `bindLocation(mount)`: una línea por lib
  y propagación del objeto; ningún framework mainstream lo exige.
- Descartado — facades construidas por el mount (`app.modules.x.y()`):
  acopla el def (dato serializable, genera el plugin.json) con
  factories de comportamiento.
