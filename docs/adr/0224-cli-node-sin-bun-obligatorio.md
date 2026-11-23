# ADR-0224: Toolchain `elur` ejecutable sobre Node.js 20+ sin requerir Bun instalado

- **Estado:** Implementado
- **Fecha:** 2026-04-20
- **Relacionado:** ADR-0101, ADR-0103, ADR-0142, ADR-0214, ADR-0223

## Contexto

Aunque los scripts de las aplicaciones consumidoras podían invocarse desde `npm` o `npx`, los puntos de entrada de `cli/*.mjs` declaraban `#!/usr/bin/env bun`, lanzaban subprocesos fijos con `"bun"`, empaquetaban con `Bun.build` / `Bun.resolveSync` y levantaban el servidor de desarrollo web y SSR con `Bun.serve`. Como consecuencia, cualquier desarrollador que ejecutara `npx @elurjs/universal create mi-app` sin tener Bun instalado en su máquina fallaba de inmediato.

## Decisión

1. **Entrypoints Node-first compatibles con Bun:** todos los binarios de consumidor (`cli/elur.mjs`, `create-app.mjs`, `add-platform.mjs`, `dev.mjs`, `doctor.mjs`, `sdui.mjs`, `inspect.mjs`, `plugin-manifest.mjs`, `package-linux.mjs`, `gen-host-integration.mjs`) pasan a `#!/usr/bin/env node`.
2. **Delegación de subprocesos agnóstica (`resolveJsRuntime`):** sobre Bun usa `process.execPath` directo; sobre Node.js inyecta `--import <tsx>` resuelto desde el propio paquete para evaluar fuentes `.ts` del framework y del proyecto del consumidor sin requerir pasos manuales de compilación previa.
3. **Bundler unificado (`cli/bundler.mjs`) sobre `esbuild`:** reemplaza `Bun.build` en `elur.mjs` (web SPA), `gen-bundle.mjs` (nativos), `gen-signals.mjs`, `build-ssr.mjs` y `build-ssg.mjs`, y `cli/platform-plugin.mjs` resuelve módulos con `node:module` (`createRequire`) + `build.resolve` de `esbuild`. Como `@elurjs/kit` ya dependía de `tsx` → `esbuild`, declararlos explícitamente en `@elurjs/universal` añade 0 MB adicionales en instalaciones limpias.
4. **Servidores HTTP portables (`node:http`):** `cli/dev.mjs` (SPA + SSE reload) y el `server.js` emitido por `cli/build-ssr.mjs` usan `node:http` estándar (al igual que el gateway SDUI en `cli/sdui.mjs`), funcionando de manera idéntica en Node.js 20+ y en Bun.
5. **Detección automática de package manager (`detectPm`):** `elur create`, `elur add` y `elur plugin add` detectan `npm`, `bun`, `pnpm` o `yarn` por lockfile o `npm_config_user_agent`, generando scripts, hints y configuración MCP (`"command": "node"` por defecto) acordes al entorno del desarrollador.

## Alternativas descartadas

- **Exigir Bun globalmente a todos los consumidores:** fricción innecesaria para equipos con Node.js/npm estándar.
- **Mantener dos pipelines de bundling distintos (`Bun.build` vs `esbuild` según el runtime):** introduciría divergencias sutiles en el código emitido hacia Hermes/QuickJS; un único bundler garantiza artefactos deterministas en todas las máquinas.

## Verificación

- `bun run typecheck`
- `bun run test -- tests/unit/test-platform-packages.test.ts` (incluye ejecución end-to-end bajo `node` con `PATH` sin `bun`)
- `bun run test:parity` (QuickJS-ng y Hermes sobre los bundles generados con `esbuild`)
- `bun cli/check-doc-sync.mjs --check`
