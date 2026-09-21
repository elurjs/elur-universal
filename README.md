# Elur Universal — framework

Un solo framework: **un IR, un reconciler, backends puros**. Documento maestro:
`../Elur-Universal-Documento-Arquitectura-v4.1.pdf`.

> Estado: scaffold inicial (post-Fase 0). Las PoC de `../PoC` y `../PoC_router`
> quedaron como oráculo de tests y evidencia; este código se escribe de cero.

## Estructura

```text
src/
  ir/            Capa 0 — IRNode/IRDocument, irVersion, builder ui``
  reconciler/    Capa 3 — IR + signals → ops (DOM-free, engine-agnostic)
  transport/     Display List binario (runtime) + JSON (debug)
  router/        Router universal — core DOM-free + adapters (history, intent, ssr)
  hydration/     Marcadores data-elur + hydrate() (spike E1 como referencia)
  engine/        Capa 2 — contrato JsBridge, entry embebido, polyfills (setImmediate)
  backends/      Capa 4 — contract.ts (aplicador puro) + web/ (DOM)
  native/        §6.2 — defineNativeModule, elur.plugin.json, Commands/HostObjects/PlatformViews
  layout/        Capa 5 — Yoga (tipos/bindings; la instancia vive en el target)
  animations/    Capa 6 — worklets/animaciones (Phase 1.5, vacío por diseño)
  platform.ts    Escape hatch: platform({ web, native, default })

cli/             Capa 7 — elur build --target, gen-es5 (Babel), gen-hbc (hermesc HBC 96)

targets/
  android/       Shell Kotlin + JNI/C++ (bridges, renderers Platform Views/Skia, Yoga)
  ios/           Futuro — spike pendiente (ADR-0010, requiere Mac)
  web/           Vite/SSR server de referencia

tests/
  unit/          vitest + jsdom
  parity/        mismos tests en QuickJS-ng real (paridad dev/prod, §5.2)
  stress/        ops, heap, navegación, estrés on-device
  e2e/           Playwright (Chromium)

docs/adr/        ADR-0002 … ADR-0013 (textos formales — Phase 1)
```

## Reglas de oro (de los ADRs / A.7)

- `src/reconciler`, `src/router`, `src/engine`: **cero imports de DOM/plataforma**.
  Deben transpilar a ES5 y correr igual en V8, QuickJS-ng y Hermes.
- No `TextEncoder`/`TextDecoder` en código embebido (no existen en QuickJS/Hermes)
  → encode binario va en `src/transport/` con encoder nativo en targets.
- `effect()` corre síncrono al registrarse: render pass ≠ update pass; el flush
  es del reconciler/backend, nunca del effect.
- `remove-child` = detach (conserva nodo/estado); `delete-node` = destroy
  (libera recursos e índices auxiliares).
- El árbol del reconciler es la única fuente de verdad del orden de hijos.
- Logging por frame prohibido en benchmarks.

## Construir tu app

```bash
bun cli/elur.mjs build --target android --app path/to/tu-entry.ts [--apk]
bun cli/elur.mjs build --target web     --app path/to/tu-entry.ts
bun run bench                             # baseline reproducible (ADR-0052)
```

`--app` es el composition root: un módulo que importa el framework
(`src/index.ts`), llama a su `createApp()` y cablea el backend — ver
`targets/android/entry.ts` como plantilla. La app exporta
`createApp(): AppResult` (`{document, signals, handlers?}` o
`{router, routes, shells, handlers}`). Plugins nativos:
`defineNativeModule(def)` + `host.modules` (ADR-0043/0051); en el host,
`renderer.registerModule(impl: ElurModule)`.
