# Changelog

All notable changes to the `@elurjs/*` packages are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and versions follow [Semantic Versioning](https://semver.org/).

Since `0.2.0`, all platform packages (`@elurjs/android`, `@elurjs/linux`,
`@elurjs/linux-x64`, `@elurjs/windows`, `@elurjs/windows-x64`) are
released in lockstep with `@elurjs/universal` (ADR-0223).

<!-- markdownlint-disable MD024 — Keep a Changelog repeats ### Added/Changed/Fixed per release -->

## [0.2.3] — 2026-11-26

### Added

- **`sdui` scaffold: agent-friendly defaults.** `elur create --template sdui`
  now writes `.vscode/mcp.json` (VS Code MCP), `.cursorignore` +
  `.codeiumignore` (AI indexers skip `node_modules/`/`generated/`), an
  `AGENTS.md` section that bans reading `node_modules/` and documents
  `elur sdui catalog` as the no-MCP way to get the vocabulary, and an
  `README.md` SDUI section (gateway, catalog, inspect).
- **Every scaffold now emits per-client "always-on" rule files** so any
  AI agent loads the project rules on its very first prompt, whichever
  IDE/CLI it runs in: `CLAUDE.md` and `GEMINI.md` (`@AGENTS.md` import),
  `.github/copilot-instructions.md` (VS Code Copilot auto-attaches it)
  and `.cursor/rules/elur.mdc` (`alwaysApply: true`) — the latter two
  carrying the digest inline (no file-read required).
- **The Yoga oracle ships prebuilt** inside `@elurjs/universal`
  (`native/layout-oracle/prebuilt/<platform>-<arch>/`): `sdui_inspect` /
  `a2ui_inspect` get geometry diagnostics on Linux, Windows and macOS
  without cmake or a C++ toolchain on the consumer machine. Lookup order:
  `ELUR_ORACLE_BIN` → package prebuilt → `@elurjs/oracle-*` optional
  package → local cmake build (now also MSVC multi-config paths and
  `.exe`).
- **The `sdui gateway` persists its state** (`docs/.sdui-state.json`,
  gitignored): published docs, `rev`, `seq` floor, A2UI history and the
  action log survive a gateway restart instead of falling back to the
  on-disk seed.

### Fixed

- Clients no longer freeze on a stale page after a gateway restart: a
  `rev` regression is treated as a new epoch — the app resets its seq
  floor and refetches the live document (previously `rev <= revNum` was
  ignored forever and a restart reverted the UI to the seed page).
- `sdui.oracle` binary resolution on Windows: `yoga_oracle.exe` and
  multi-config build dirs (`build/Release`, `build/Debug`) were never
  found, so inspect degraded silently to `oracleAvailable:false`.

## [0.2.2] — 2026-11-23

### Fixed

- **`elur add` / `elur plugin add` on Windows no longer die silently**
  when the package manager resolves to a `.cmd` shim (e.g. Bun installed
  via `npm i -g bun`, which only provides `bun.cmd`). Node ≥ 20.12
  refuses to spawn `.cmd` files without a shell (CVE-2024-27980), so
  package-manager spawns now go through `cmd.exe` on Windows, which
  resolves `.exe`/`.cmd`/`.bat` via PATHEXT.
- The `elur add` failure message now reports the real spawn error
  instead of only printing a generic hint.

## [0.2.1] — 2026-11-23

### Changed

- **The `elur` toolchain no longer requires Bun** (ADR-0224). All CLI
  entrypoints run on Node.js 20+; Bun keeps working transparently when
  it is the invoking runtime.
- Bundling migrated from `Bun.build`/`Bun.resolveSync` to a shared
  esbuild wrapper (`cli/bundler.mjs`), used by the web, Android, Linux,
  Windows, SSR and SSG pipelines and by `gen-signals`/`gen-bundle`.
- The web dev server and the emitted `dist/ssr/server.js` now use
  `node:http` instead of `Bun.serve`.
- Generated MCP server configs now default to `"command": "node"`.
- Console hints, generated `AGENTS.md`/`README.md` and `elur add`
  installs now follow the consumer's package manager (npm, bun, pnpm or
  yarn), detected from lockfiles and the invoking user agent.
- `elur doctor` accepts Node.js 20+ or Bun as a valid runtime and audits
  only the platforms added to the project (prebuilt `*-x64` packages
  count as a valid host — no C++ toolchain required).

### Fixed

- CLI sub-commands propagate the child's exit code instead of dumping a
  `spawnSync` stack trace; a missing/existing directory or a failed
  build step now prints a single clean error line.
- Gradle invocation uses `gradlew.bat` on Windows hosts.
- The SSR server bundle no longer leaks dev-only peers (`vite`,
  `vitest`, `playwright`) and is self-contained.

## [0.2.0] — 2026-11-23

### Added

- **Modular platform packages** (ADR-0223): the monolithic package was
  split Capacitor-style —
  - `@elurjs/universal` — core, web backend, SDUI/A2UI, CLI (~777 KB).
  - `@elurjs/android` — Gradle/Kotlin/JNI project template + Hermes
    toolchain.
  - `@elurjs/linux` — GTK4 host sources + glue.
  - `@elurjs/linux-x64` — prebuilt `elur-linux` binary (`os`/`cpu`
    restricted).
  - `@elurjs/windows` — WinUI 3 host sources + glue.
  - `@elurjs/windows-x64` — prebuilt `elur-windows.exe` +
    `Microsoft.WindowsAppRuntime.Bootstrap.dll` (~2.1 MB total).
- `elur add <android|linux|windows|all>` installs the platform package,
  wires `dev:<target>`/`build:<target>` scripts and materializes
  `targets/android/`.
- `elur create` scaffolds a light core+web project (~56 KB); native
  platforms are opt-in via `elur add`.
- `elur build --target windows|linux` produces a ready-to-run
  `dist/<platform>/` output using the prebuilt host when available —
  no Visual Studio or CMake required (`--compile-host` forces a source
  build).
- CI workflow `build-hosts.yml` compiles the Linux and Windows hosts on
  their native runners and stages the six `npm pack` tarballs.

## [0.1.16] — 2026-11-23

### Fixed

- Windows host (WinUI 3): controls stretch correctly inside `ElurHost`,
  the native Button chrome is neutralized so Elur styles apply
  (ADR-0125), numeric style values are preserved, and the WinHTTP and
  Ed25519 paths were corrected.

## [0.1.15] — 2026-11-23

### Fixed

- SDUI gateway: `GET /` and `/favicon.ico` return `200` with a status
  document instead of `404`.
- Web dev server: `EventSource` is closed on `beforeunload`, avoiding
  stale reload connections.

## [0.1.14] — 2026-11-23

### Added

- Automatic free-port selection for the web dev server, the emitted SSR
  server and the SDUI gateway: when the preferred port is busy the CLI
  scans upward (+20) and reports the chosen port. `--strict-port`
  restores the fail-fast behavior.
- `elur inspect` now defaults to the dev-server port `3419`.

## [0.1.13] — 2026-11-21

### Fixed

- Documentation for compiling the Linux host from the installed package
  now points at the correct `node_modules/@elurjs/universal/targets/`
  paths.

## [0.1.12] — 2026-11-21

### Added

- Real native builds from the toolchain: `elur build --target linux`
  compiles `elur-linux` with CMake and `elur build --target windows`
  compiles `elur-windows.exe` with MSBuild on Windows.
- `elur dev` passes `--skip-host` by default (bundle-only hot loop);
  `--full` runs the native compile too.

## [0.1.11] — 2026-11-21

### Fixed

- `targets/windows` and `targets/linux` sources are shipped in the
  package `files`, so consumer projects can compile the hosts.
- `gen-qjsc` degrades gracefully when no QuickJS compiler is available
  (source-JS fallback).

## [0.1.10] — 2026-11-21

### Added

- `dev:windows` relaunches `elur-windows.exe` locally on Windows;
  the previous SSH flow (`ELUR_WIN_SSH`) remains as the remote option.
- `elur doctor` gained per-platform environment checks
  (web/android/linux/windows).

## [0.1.9] — 2026-11-21

### Added

- Scaffold parity for Windows: generated projects include
  `dev:windows`/`build:windows` scripts, and `doctor` covers
  Linux/Windows.

## [0.1.8] — 2026-11-20

### Added

- **A2UI v1.0 adapter** (ADR-0222): per-surface dialect detection
  (0.9 vs 1.0), `@`-directives, literal `{path}`/`{call}` semantics and
  bidirectional RPC (`a2ui.action` round trip).
- The A2UI version-detection guide ships in the `elur-sdui-mcp` skill
  and in the generated `AGENTS.md`.
- DevFest demo guide rewritten as a shareable walkthrough.

### Fixed

- The Windows catalog renders the real `Slider` control (MUXC) instead
  of a placeholder.

## [0.1.7] — 2026-11-20

### Changed

- `elur create` no longer copies framework-internal docs into consumer
  scaffolds.

## [0.1.6] — 2026-11-20

### Added

- `SDUI-ARQUITECTURA.md` and `RESPONSIVE.md` are shipped in the package
  and referenced by the scaffold.

## [0.1.5] — 2026-11-20

### Added

- Generated `AGENTS.md` now documents the code+surface architecture and
  the responsive (viewport/breakpoint) model.

## [0.1.4] — 2026-11-20

### Fixed

- Layout-oracle `row` case corrected.
- Scaffold `AGENTS.md` includes install/dev/build context, and the
  generated MCP configs were updated (Antigravity workspace, Cursor,
  OpenCode v2).

## [0.1.3] — 2026-11-20

### Added

- **Windows host parity push** (WinUI 3, verified live on Windows 10
  22H2 / Windows 11 23H2): `AutomationPeer` per node (selected,
  expanded, valueText, `accessible=false`), pinch gestures on all four
  backends, animated `nav-*` transitions, multiline `GtkTextView` and
  UTF-16 `maxlength` parity on Linux/Android, `text-input` crash
  resolved via code-only `IXamlMetadataProvider`, sticky headers and
  keyboard shortcuts in the applicator.
- TCK-UIA runner for Windows: **25/26 measured** on Windows 10 22H2
  (the remaining synthetic pan gesture requires real touch hardware).
- HUD/debug tooling (ADR-0221) — off by default.
- Installation and dev guides (`docs/INSTALACION-Y-DEV.md`).

## [0.1.2] — 2026-11-16

### Fixed

- npm packaging: `files` excludes build artifacts; `elur` bin and the
  `./sdui` export resolve correctly with `cwd` = consumer project.

## [0.1.1] — 2026-11-16

### Fixed

- Same-day republish correcting package metadata.

## [0.1.0] — 2026-11-16

### Added

- First public npm release of Elur Universal:
  - Fine-grained signals + the `` ui` `` tagged template → declarative
    IR (v10), single reconciler → Display List ABI (v11).
  - Web DOM backend and shared native bridge backend.
  - Android host (Kotlin/JNI, QuickJS-ng + Hermes HBC 99, native
    RecyclerView lists) and the first WinUI 3 Windows host.
  - Linux host (GTK4 + QuickJS-ng) with shared C++ CESM and Yoga layout.
  - Native modules ABI (v7) + plugin SDK (`elur plugin` commands,
    `elur.plugin.json`, generated registrant).
  - SDUI envelopes (v1) + A2UI v0.9 adapter, Ed25519 signing, gateway
    with SSE/poll and MCP tools (`elur sdui mcp`).
  - Router, SSR/SSG, worklets + scroll-driven animations, i18n as a
    workspace package (`@elurjs/i18n`).
  - TCK (`run-tck`), cross-engine parity suite (QuickJS-ng + Hermes) and
    divergence budgets enforced in CI.
  - `elur` CLI: `create`, `dev`, `build`, `doctor`, `inspect`,
    `sdui`, `plugin`, `engines`.

[0.2.1]: https://www.npmjs.com/package/@elurjs/universal/v/0.2.1
[0.2.0]: https://www.npmjs.com/package/@elurjs/universal/v/0.2.0
[0.1.16]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.16
[0.1.15]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.15
[0.1.14]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.14
[0.1.13]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.13
[0.1.12]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.12
[0.1.11]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.11
[0.1.10]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.10
[0.1.9]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.9
[0.1.8]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.8
[0.1.7]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.7
[0.1.6]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.6
[0.1.5]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.5
[0.1.4]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.4
[0.1.3]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.3
[0.1.2]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.2
[0.1.1]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.1
[0.1.0]: https://www.npmjs.com/package/@elurjs/universal/v/0.1.0
