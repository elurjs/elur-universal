// cli/commands.mjs — catálogo del toolchain (ADR-0178): fuente de la
// tabla §15.1 del documento maestro. tests/unit/test-catalog.test.ts lo
// ata a la realidad: cada `sub` debe estar en el dispatch de
// cli/elur.mjs (y cada subcomando del dispatch, aquí) y cada `scripts`
// debe existir en cli/. La lista de generadores cli/gen-*.mjs no se
// escribe: gen-doc-data la lee del directorio.

/**
 * @typedef {{ cmd: string, fn: string, estado: string,
 *             sub?: string[], scripts?: string[] }} CliCommand
 * @type {CliCommand[]}
 */
export const CLI_COMMANDS = [
    {
        cmd: "`elur build --target web|android|linux|windows [--apk --aab --release --engine hermes --splits --minify --compile-host]`",
        fn: "Build completo: web → `targets/web/dist/`; android → assets + APK/AAB; linux/windows → `dist/<target>/` con el host prebuilt (`@elurjs/{linux,windows}-x64`) + `generated/` sin requerir compilador C++ (`--compile-host` fuerza CMake/MSBuild desde fuente; `--skip-host` lo omite en `dev`)",
        estado: "Implementado (ADR-0223)", sub: ["build"],
    },
    {
        cmd: "`elur build --target web --ssr`",
        fn: "Emite `dist/ssr/` autocontenido: `server.js` Node/Bun + `_elur/` + `elur.client.js` + `fonts/`",
        estado: "Implementado (ADR-0141)", sub: ["build"], scripts: ["build-ssr.mjs"],
    },
    {
        cmd: "`elur build --target web --ssg`",
        fn: "Sitio estático universal (`buildUniversalStatic`, `generateStaticParams`, sitemap)",
        estado: "Implementado (ADR-0137)", sub: ["build"], scripts: ["build-ssg.mjs"],
    },
    {
        cmd: "`elur dev --target web|android|linux|windows [--json] [--ssr] [--dev-fast] [--no-serve]`",
        fn: "Watch → rebuild → push/relaunch (web SSE reload `node:http`, Android `/data/local/tmp`, Linux GTK4 prebuilt/local, Windows WinUI 3 prebuilt local o remoto por `ELUR_WIN_SSH`+`schtasks`); `--ssr` reinicia el server generado; `--dev-fast` omite HBC/QJSC y regenera `routes.gen.ts`; eventos NDJSON",
        estado: "Implementado (ADR-0111/0141/0213/0214/0220/0223/0224)", sub: ["dev"],
    },
    {
        cmd: "`elur dev-workspace`",
        fn: "Arranca `dev:server` y `dev:app` en paralelo en workspaces `--mode universal-ai` / `--mode hybrid` con logs prefijados `[server]`/`[app]` y reinicio automático del servidor al editar fuentes",
        estado: "Implementado (ADR-0242)", sub: ["dev-workspace"], scripts: ["dev-workspace.mjs"],
    },
    {
        cmd: "`elur doctor`",
        fn: "Entorno por plataforma instalada: Node.js 20+ / Bun, binarios host prebuilt (`@elurjs/{linux,windows}-x64`) o compiladores C++, Android SDK/NDK, alineación 16 KB de `.so` y estado de firma release",
        estado: "Implementado (ADR-0223/0224)", sub: ["doctor"],
    },
    {
        cmd: "`elur create <dir> [--template default|sdui] [--platforms android,linux,windows]`",
        fn: "Scaffold ligero (core + web) de app consumidora (`elur.app.json`, `AGENTS.md`; `--template sdui` genera llaves ed25519, envelope semilla, skill y configs MCP por cliente); sin arrastrar targets nativos por defecto",
        estado: "Implementado (ADR-0103/0218/0223)", sub: ["create"], scripts: ["create-app.mjs"],
    },
    {
        cmd: "`elur add <android|linux|windows|all>`",
        fn: "Añade plataformas nativas modulares al estilo Capacitor: instala `@elurjs/<target>` (con binario prebuilt `@elurjs/{linux,windows}-x64` por SO/CPU), registra scripts `dev:<target>`/`build:<target>` y materializa `targets/android/` cuando aplica",
        estado: "Implementado (ADR-0223)", sub: ["add"], scripts: ["add-platform.mjs", "lib-platforms.mjs", "sync-platform-packages.mjs"],
    },
    {
        cmd: "`elur engines`",
        fn: "Publica el AAR `hermesvm` a `dist/maven/` y a repo remoto por `ELUR_MAVEN_URL/USER/PASS`",
        estado: "Implementado (publicable sin credenciales en el árbol)", sub: ["engines"],
    },
    {
        cmd: "`elur plugin create/add/manifest/check/sync`",
        fn: "Tooling de módulos: `sync` verifica manifest↔clases, `check` corre el linter completo (§14.5)",
        estado: "Implementado (ADR-0111)", sub: ["plugin"],
    },
    {
        cmd: "`elur gen-routes` / `gen-route-types` / `gen-ssr-client`",
        fn: "Escanea `app/` → `routes.gen.ts` (lazy, layouts ordenados, loaders excluidos), tipos de rutas y cliente SSR",
        estado: "Implementado (ADR-0133)", sub: ["gen-routes", "gen-route-types", "gen-ssr-client"],
    },
    {
        cmd: "`elur debug [--trace]`",
        fn: "Traza de módulos streaming (`--trace` no bloquea)",
        estado: "Implementado (ADR-0106)", sub: ["debug"],
    },
    {
        cmd: "`elur inspect` / `elur visual-parity`",
        fn: "Overlay de ids por nodo + runner de paridad geométrica web↔Android (`--web-only`, `--golden`, `--config`), matriz multi-eje `--matrix` y diff perceptual `--perceptual`",
        estado: "Implementado (ADR-0139/0143/0154)", sub: ["inspect", "visual-parity"], scripts: ["visual-parity.mjs"],
    },
    {
        cmd: "`cli/layout-oracle.mjs` / `cli/layout-oracle-web.mjs`",
        fn: "Corpus L1 + CSS Grid contra el oráculo Taffy 0.14 (CLI/WASM) y como CSS real en Chromium + manifiesto de divergencias",
        estado: "Implementado (ADR-0144/0239)", scripts: ["layout-oracle.mjs", "layout-oracle-web.mjs"],
    },
    {
        cmd: "`cli/check-divergences.mjs`",
        fn: "Cuenta divergencias por clase (geométricas + capacidad de todos los backends de la matriz + estructurales) y falla si se supera el presupuesto; `--report` sin gate",
        estado: "Implementado (ADR-0146/0178) — CI `core` + nightly", scripts: ["check-divergences.mjs"],
    },
    {
        cmd: "`cli/measure-shared.mjs` / `cli/measure-engines.mjs`",
        fn: "% de código compartido de una app (incluye host code propio del dev) y comparación de motores sobre el mismo payload (init, stress, RSS, tamaño)",
        estado: "Implementado (§18.1)", scripts: ["measure-shared.mjs", "measure-engines.mjs"],
    },
    {
        cmd: "`cli/gen-doc-data.mjs` + `cli/check-doc-sync.mjs`",
        fn: "Genera `docs/doc-data.json` desde el código y reinyecta/verifica los bloques `docgen` (tablas normativas incluidas) + guard de versiones con alias; `--check --run-tests` re-mide la suite",
        estado: "Implementado (ADR-0153/0178) — CI `core`", scripts: ["gen-doc-data.mjs", "check-doc-sync.mjs"],
    },
    {
        cmd: "`bun run build:spec`",
        fn: "Build reproducible del documento maestro (fuente interna → md/docx/pdf), con el gate doc↔código como precondición",
        estado: "Implementado (ADR-0178)", scripts: ["build-spec.mjs"],
    },
    {
        cmd: "`cli/gen-host-integration.mjs [--check]`",
        fn: "Materializa permisos, registrar, sourceSets, fuentes y avisos OSS del grafo de plugins; `--check` es gate de drift",
        estado: "Implementado (ADR-0102/0103) — CI `android`", scripts: ["gen-host-integration.mjs"],
    },
    {
        cmd: "`cli/run-tck.mjs` / `cli/tck-platform.mjs` / `cli/tck-platform-linux.mjs`",
        fn: "TCK de sesión y módulos (`--host` sobre cualquier host) y carril de plataforma T6 en Android (adb) y Linux (AT-SPI + XTest)",
        estado: "Implementado (ADR-0172/0176)", scripts: ["run-tck.mjs", "tck-platform.mjs", "tck-platform-linux.mjs"],
    },
    {
        cmd: "`cli/package-linux.mjs`",
        fn: "AppDir → AppImage/.deb/.rpm(receta)/Flatpak(manifest) — loaders gdk-pixbuf, módulos GIO, fuentes, `.desktop`, metainfo",
        estado: "Implementado (ADR-0177/0186)", scripts: ["package-linux.mjs"],
    },
    {
        cmd: "`cli/run-parity.mjs` / `run-semantics.mjs` / `run-bench.mjs`",
        fn: "Carriles de paridad qjs/hermes, corpus de conformidad ES5 y benchmarks",
        estado: "Implementado", scripts: ["run-parity.mjs", "run-semantics.mjs", "run-bench.mjs"],
    },
    {
        cmd: "`cli/hermes-pair.mjs`",
        fn: "Verifica el par hermesc↔libhermesvm (HBC exacto)",
        estado: "Implementado", scripts: ["hermes-pair.mjs"],
    },
    {
        cmd: "`elur sdui keygen|sign|validate|lower|serve|gateway|render|inspect|trace|parity|schema|tck-server|eject|promote|reset-epoch|mcp`",
        fn: "Toolchain SDUI/A2UI v2: claves/firma Ed25519, lowering, gateway HTTP/SSE, Server TCK (`GW-T1`..`GW-T3`), constrained schemas, `eject`/`promote`, oráculo Taffy 0.14 CLI/WASM y servidor MCP stdio (14 tools SDUI+A2UI unificadas con `/mcp`)",
        estado: "Implementado (ADR-0182/0218/0230..0243)", sub: ["sdui"], scripts: ["sdui.mjs"],
    },
];
