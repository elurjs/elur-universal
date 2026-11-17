# Elur Universal — framework

Un solo framework: **un IR, un reconciler, backends puros**. Documento maestro:
`../Elur-Universal-Documento-Arquitectura-v5.16.pdf` (la propuesta v5 vive en
`../planes/PROPUESTA-DOCUMENTO-MAESTRO-v5.md`).

Estado vigente: `docs/ESTADO.md` (fuente viva por commit) · pendientes y
diferidos: `docs/PENDIENTES.md` · implementación nativa consolidada:
`docs/IMPLEMENTACION-NATIVA-v5.md` · auditoría SOTA y hoja de ruta:
`docs/AUDITORIA-STATE-OF-THE-ART-2026-11.md`.

## Estructura

```text
src/
  ir/            IRNode/IRDocument, irVersion, builder ui``, semantics.ts
  reconciler/    IR + signals → DisplayOps (DOM-free, engine-agnostic)
  transport/     Display List binario (runtime) + JSON (debug)
  router/        Router universal — core DOM-free + adapters
  adapters/      Integración con Kit (bridge, SSR, request, history, nav)
  ssr/           Aplicador SSR (createHtmlApplicator) + render-page
  hydration/     Reservado (data-elur / hydrate() pendiente de consumidor)
  backends/      Capa JS de los aplicadores: web/ (DOM) + android/
                 (marshaling a ElurBridge) + textInputProtocol.ts
  native/        Contrato de módulos nativos: def/manifest, registry wire,
                 codegen (TS/Kotlin/mock), sharedMemory (CESM facade +
                 ring), binaryCodec, platformView, trace, tck, webModule
  animations/    Worklets: runner main-thread + UIThreadRunner, gestos,
                 scroll, binds compositor, capture check
  app/           mountApp/mountEmbeddedApp, host embebido, snapshot de estado
  platform.ts    Escape hatch: platform({ web, native, default })
  layout/        Reservado (la instancia Yoga vive en el target)

cli/             Toolchain: elur build/dev/doctor/create/debug/engines,
                 plugin manifest|check|sync|codegen|create|add, gen-es5
                 (Babel ie11), gen-hbc (hermesc HBC 99), gen-bundle,
                 gen-host-integration, layout-oracle, run-tck/run-parity

targets/
  android/       Shell Kotlin + JNI/C++ (bridges QuickJS/Hermes, renderers
                 Platform Views, Yoga 3.2.1 vendored, CESM glue)
  ios/           Futuro — spec lista (ADR-0010, requiere Mac)
  web/           Vite/SSR server de referencia

native/          C++ host compartido, platform+engine agnóstico:
                 cesm/ (core+adapters qjs/hermes, tests host) y
                 layout-oracle/ (binario contra el Yoga vendored)

packages/        Librerías de dominio sobre el contrato de módulos:
                 @elurjs/i18n, @elurjs/kv, @elurjs/location

tests/           unit (vitest+jsdom) · parity (mismos tests en QuickJS-ng y
                 Hermes reales) · stress · e2e (Playwright) · tck ·
                 wire corpus · layout corpus · i18n corpus · bench

docs/adr/        ADR-0013 … ADR-0110 (índice en docs/adr/README.md)
```

## Reglas de oro (de los ADRs / A.7)

- `src/reconciler`, `src/router`, `src/ir`, `src/transport`: **cero imports
  de DOM/plataforma**. Deben transpilar a ES5 y correr igual en V8,
  QuickJS-ng y Hermes — verificado por los lanes de paridad.
- No `TextEncoder`/`TextDecoder`/`SharedArrayBuffer`/class fields en código
  embebido → encode binario va en `src/transport/` con encoder nativo en
  targets.
- `effect()` corre síncrono al registrarse: render pass ≠ update pass; el
  flush es del reconciler/backend, nunca del effect.
- `remove-child` = detach (conserva nodo/estado); `delete-node` = destroy
  (libera recursos e índices auxiliares).
- El árbol del reconciler es la única fuente de verdad del orden de hijos.
- Logging por frame prohibido en benchmarks.

## Construir tu app

```bash
bun cli/elur.mjs create mi-app          # scaffold consumidor
bun cli/elur.mjs build --target android --app path/to/entry.ts [--apk|--aab]
bun cli/elur.mjs build --target web     --app path/to/entry.ts
bun cli/elur.mjs dev --target android   # watch → rebuild → push assets
bun cli/elur.mjs doctor                 # sanidad del entorno
```

`--app` es el composition root: `mountApp()` resuelve a
`mount.<plataforma>.ts` en build (ADR-0101). Plugins nativos:
`bun add @elurjs/x` + `import { createX }` — el import auto-declara el
módulo (ADR-0099/0100); `elur build` genera `ElurModuleRegistrar.kt`, el
merge de permisos y los sourceSets (ADR-0102/0103).

## Licencia

Código (framework, hosts, CLI, paquetes y TCK): **Apache-2.0** —
ver `LICENSE`, `NOTICE` y `THIRD_PARTY_NOTICES.md` (ADR-0173).

La **especificación** (Documento Maestro de Arquitectura) se publica
bajo **CC-BY-4.0**, con el **OWFa 1.0** del titular para quien
implementa hosts — ver `LICENSE-SPEC.md` y
`OWFA-1.0-Elur-Universal.md`.

"Elur" no se licencia: uso de la marca en `TRADEMARKS.md` — declararse
"compatible con Elur" exige un reporte `run-tck` público en verde.

Contribuciones: `CONTRIBUTING.md` (DCO 1.1 — `git commit -s`).
