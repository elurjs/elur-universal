# Elur Universal

**A platform for universal apps — not just a framework.** Elur Universal is
the full stack needed to build, ship and operate applications that run from
one codebase on Android, Linux, Windows and the Web: a universal UI runtime
(**one IR, one reconciler, pure backends**), native hosts per platform, a
server-driven UI layer with a live gateway, an AI-native developer toolchain,
and an open specification that third parties can implement.

The architecture is specified in the open specification set in
[spec/](spec/) — [`ARCHITECTURE-SPEC.md`](spec/ARCHITECTURE-SPEC.md) (normative
contracts), [`TCK-CONFORMANCE.md`](spec/TCK-CONFORMANCE.md) (conformance
levels) and [`EVIDENCE-AND-POSITIONING.md`](spec/EVIDENCE-AND-POSITIONING.md)
(measured evidence) — published under CC-BY-4.0 (see [License](#license)) and
evolved through the ADRs in [docs/adr/](docs/adr/README.md).

## The platform at a glance

| Piece | What it is |
| --- | --- |
| **Universal UI runtime** | Engine-agnostic core: IR, signals, reconciler and router with zero DOM/platform imports — the same code runs on V8, QuickJS-ng and Hermes, verified by parity lanes. |
| **Native hosts** | Kotlin/JNI shell for Android, GTK4 host for Linux, WinUI 3 host for Windows — with unified **Taffy 0.14** layout (Flexbox L1 + CSS Grid + Block) behind an engine-agnostic C-ABI (`elur_layout.h`), platform views, IME, a11y and prebuilt binaries on npm so no C++/Rust toolchain is needed. |
| **Web target** | SPA/SSG/SSR applicator with hydration-safe rendering and a reference Vite dev server. |
| **SDUI + A2UI v2** | Production-grade server-driven UI (`SDUI_VERSION 2`, `A2UI_WIRE_VERSION 2`): RFC 8785 JCS + Ed25519 (plus opt-in ECIES/HPKE, hybrid PQC `ed25519+ml-dsa-65`, Merkle audit log), `Root → Keyset → Delegation` trust chains, hash-chained frames, `SignedEpochReset` anti-rollback, PoP/WYSIWYS actions, **multi-user session isolation** `(tenantId, userId, surfaceId)` + JWT Data Plane auth, **declarative A2UI mutations (`idle→pending→success\|error` + automatic optimistic rollback)**, **declarative permissions & lifecycle hooks (`onMount`, `onFocus`, `requiresPermission`, live `requestPermission` push, fail-closed `grants.permissions`)**, **declarative `action.module` (fail-closed grants & sensitive-module blocking)**, multi-slot isolation, signed custom catalogs, offline cache and native SSE (`realtime`). |
| **Server SDKs & TCK** | Official multi-language server SDKs — `@elurjs/sdui-server` (TS/JS Web-Standard for Node 20+, Bun, Deno, Workers), `server-sdks/go` (Go 1.23+, zero deps) and `server-sdks/python` (Python 3.10+, ASGI + stdlib HTTP) — with multi-user session isolation, SQLite/Postgres/Redis/File stores, AWS/GCP/Vault KMS signers, A2A Agent Card (`/.well-known/agent.json`), AG-UI (`/interop/ag-ui`), OpenTelemetry (`traceparent`/`/metrics`) and executable Server TCK (`elur sdui tck-server`). |
| **App production APIs** | Reactive client data layer (`useQuery` / `useMutation` / `QueryClient`), RFC 7578 `multipart/form-data` uploads (`ElurFormData`/`ElurFile`), OAuth 2.0 + PKCE (`src/auth/` + Android Custom Tabs), declarative Android `permissions: [...]` in `elur.app.json`, optional OS-backed packages (`@elurjs/secure-storage`, `@elurjs/permissions`, `@elurjs/files`, `@elurjs/camera`, `@elurjs/microphone`, `@elurjs/location`), Android `swipeActions` + 50 MiB LRU disk image cache + `placeholderColor`, and full-stack SQLite CRUD reference (`examples/crud-ai/`). |
| **Design System (Elur Forma)** | `@elurjs/universal-ui` (ADR-0244): multiplatform tokens (`light`/`dark` WCAG AA, unitless `lineHeight`, `tabularNums`), 86 vector icons (Web Retina / Android / Linux Cairo), 22 Taffy CSS Grid components (`ElurPage`, `ElurGrid`, `ElurSplit`, `ElurStatGrid`, `ElurNavigationShell`, `ElurListItem`, etc.), non-invasive A2UI adapter (`createUniversalUiDesignAdapter`) and signed `universal-ui/v1` catalog exposed in MCP `sdui_catalog` / `sdui_schema`. |
| **AI-native tooling** | MCP Streamable HTTP + stdio (`sdui_catalog`, `sdui_schema` constrained decoding for OpenAI/Anthropic/Gemini/GBNF, multi-viewport `sdui_inspect`/`a2ui_inspect` with Taffy CLI / `layout_oracle.wasm` (~422 KB, Flexbox + CSS Grid) + SVG/PNG previews, `sdui_simulate`, `sdui_diff`, `a2ui_call_renderer`, Resources/Prompts push) plus bidirectional code bridge (`elur sdui eject` / `promote`). |
| **CLI toolchain** | `elur create [--mode universal-ai --server go\|ts\|js\|py]`, `add`, `build`, `dev`, `dev-workspace`, `doctor`, `sdui` (`schema`, `tck-server`, `eject`, `promote`, `reset-epoch`, `gateway`, `mcp`) — runs directly on Node.js 20+ with any package manager. |
| **Open specification** | Architecture, Gateway v1 (`SDUI-GATEWAY-SPEC.md`, OpenAPI 3.1, AsyncAPI 3.0, `catalog.v1.json`) and [`spec/elur-sdui-spec/`](spec/elur-sdui-spec/README.md) published under CC-BY-4.0 + OWFa 1.0, enforced by Host TCK, Server TCK and cross-language crypto vectors (`tests/corpus/crypto-v2.json`). |

Current status: [docs/ESTADO.md](docs/ESTADO.md) (living source per commit) ·
pending and deferred work: [docs/PENDIENTES.md](docs/PENDIENTES.md) ·
consolidated native implementation:
[docs/IMPLEMENTACION-NATIVA-v5.md](docs/IMPLEMENTACION-NATIVA-v5.md) ·
SOTA audit and roadmap:
[docs/AUDITORIA-STATE-OF-THE-ART-2026-11.md](docs/AUDITORIA-STATE-OF-THE-ART-2026-11.md).

## Structure

```text
src/
  ir/            IRNode/IRDocument, irVersion, ui`` builder, semantics.ts
  reconciler/    IR + signals → DisplayOps (DOM-free, engine-agnostic)
  transport/     Binary Display List (runtime) + JSON (debug)
  router/        Universal router — DOM-free core + adapters
  adapters/      Kit integration (bridge, SSR, request, history, nav)
  ssr/           SSR applicator (createHtmlApplicator) + render-page
  hydration/     Reserved (data-elur / hydrate() pending consumer)
  sdui/          Server-driven UI v2: RFC 8785 JCS, Crypto v2, trust chains
                 (TUF/UCAN), SignedEpochReset, PoP/WYSIWYS, HPKE/PQC/Merkle,
                 A2UI (v0.9 + v1.0 RPC), constrained schemas, custom catalogs,
                 multi-slot, streaming, offline cache, realtime, eject/promote,
                 AG-UI/A2A interop, OpenTelemetry and embedded `layout_oracle.wasm` (Taffy) loader
  backends/      JS side of the applicators: web/ (DOM) + native/
                 (marshaling to the ElurBridge host object)
  native/        Native module contract: def/manifest, wire registry,
                 codegen (TS/Kotlin/mock), sharedMemory (CESM facade +
                 ring), binaryCodec, platformView, trace, tck, webModule
  animations/    Worklets: main-thread + UIThreadRunner, gestures,
                 scroll, compositor binds, capture check
  app/           mountApp/mountEmbeddedApp, embedded host, state snapshot
  auth/          OAuth 2.0 + PKCE (RFC 7636 S256) + native browser session (ADR-0242)
  data/          Reactive client data layer: QueryClient, useQuery, useMutation (ADR-0242)
  platform.ts    Escape hatch: platform({ web, native, default })
  layout/        Reserved (layout runs in native hosts via `native/layout/elur_layout.h` → Taffy)

cli/             Toolchain: elur build/dev/doctor/create/debug/engines,
                 sdui (gateway/mcp/sign), plugin manifest|check|sync|codegen|
                 create|add, gen-es5 (Babel ie11), gen-hbc (hermesc HBC 99),
                 gen-qjsc, gen-bundle, gen-host-integration, layout-oracle,
                 run-tck/run-parity

targets/
  android/       Kotlin shell + JNI/C++ (QuickJS/Hermes bridges, Platform
                 Views renderers, Taffy layout via `elur_layout.h`, CESM glue)
  linux/         Native GTK4 host (GtkFixed applicator, Pango measure,
                 AT-SPI a11y, platform views, packaging appimage/deb/rpm)
  windows/       Native WinUI 3 host (C++/WinRT, UIA a11y, unpackaged
                 self-contained)
  ios/           Future — spec ready (ADR-0010, requires Mac)
  web/           Reference Vite/SSR server

native/          Shared native core, platform+engine agnostic:
                 layout/ (engine-agnostic C-ABI `elur_layout.h`),
                 layout-taffy/ (Rust Taffy 0.14 Flexbox + CSS Grid + `layout_oracle` CLI/WASM),
                 cesm/ (core + qjs/hermes adapters, host tests) and
                 layout-oracle/ (prebuilt `layout_oracle` CLI + `layout_oracle.wasm` ~422 KB)

packages/        Workspace packages (lockstep platform targets + server SDK + domain modules):
                 Platforms: @elurjs/android, @elurjs/linux (+ @elurjs/linux-x64),
                            @elurjs/windows (+ @elurjs/windows-x64)
                 Server:    @elurjs/sdui-server (TS/JS Web-Standard SDK)
                 Design:    @elurjs/universal-ui (Elur Forma Design System & signed A2UI universal-ui/v1 catalog)
                 Modules:   @elurjs/secure-storage, @elurjs/permissions, @elurjs/files, @elurjs/camera, @elurjs/microphone, @elurjs/i18n, @elurjs/kv, @elurjs/location

server-sdks/     Official non-JS server SDKs: go/ (Go 1.23+, zero external deps)
                 and python/ (Python 3.10+, ASGI + stdlib HTTP)

tests/           unit (vitest+jsdom) · parity (same tests on QuickJS-ng and
                 real Hermes) · stress · e2e (Playwright) · tck ·
                 wire corpus · crypto-v2 corpus · layout corpus · i18n corpus · bench

docs/adr/        ADR-0013 … ADR-0244 (index in docs/adr/README.md)
```

## Golden rules (from the ADRs / A.7)

- `src/reconciler`, `src/router`, `src/ir`, `src/transport`: **zero
  DOM/platform imports**. They must transpile to ES5 and run identically on
  V8, QuickJS-ng and Hermes — enforced by the parity lanes.
- No `TextEncoder`/`TextDecoder`/`SharedArrayBuffer`/class fields in embedded
  code → binary encoding lives in `src/transport/` with a native encoder in
  targets.
- `effect()` runs synchronously on registration: render pass ≠ update pass;
  the flush belongs to the reconciler/backend, never to the effect.
- `remove-child` = detach (keeps node/state); `delete-node` = destroy
  (frees resources and auxiliary indexes).
- The reconciler's tree is the single source of truth for child order.
- Per-frame logging is forbidden in benchmarks.

## Build your app

`@elurjs/universal` ships lightweight Core + Web + SDUI out of the box. Native
targets live in separate lockstep packages (Capacitor-style, ADR-0223) with
automatic OS/CPU prebuilt host binaries (`@elurjs/windows-x64`,
`@elurjs/linux-x64`) so consumers do not need MSVC or a GTK4 C++ toolchain to
develop and run:

The `elur` CLI runs directly on **Node.js 20+** (or Bun) with no extra runtime
required, and works with any package manager (`npm`, `bun`, `pnpm`, `yarn`) —
`elur add` detects yours from the lockfile:

```bash
npx @elurjs/universal@latest create my-app                       # lightweight Web + Core scaffold
npx @elurjs/universal@latest create my-ai --mode universal-ai --server ts --store sqlite   # or --store memory|postgres|redis; --server go|py|js
cd my-ai && npm install
npm install @elurjs/universal-ui          # optional: Elur Forma design system + signed universal-ui/v1 catalog
npm run dev                               # Server + Web dev server with SSE reload

# SDUI/A2UI AI-native tooling:
npx elur sdui schema --format openai --version 1.0
npx elur sdui tck-server --url http://127.0.0.1:8471 --tier GW-T3
npx elur sdui eject docs/home.envelope.json --out src/screens/Home.ts
npx elur sdui promote src/screens/Home.ts --out docs/home.envelope.json

# Add only the native platforms you need:
npx elur add windows                      # @elurjs/windows (+ prebuilt .exe on win32-x64)
npx elur add linux                        # @elurjs/linux   (+ prebuilt host on linux-x64)
npx elur add android                      # @elurjs/android (+ scaffolds targets/android/)

elur build --target web     --app src/entry.ts
elur build --target windows --app src/entry.ts   # dist/windows/elur-windows.exe + bundle
elur build --target linux   --app src/entry.ts   # dist/linux/elur-linux + bundle
elur build --target android --app src/entry.ts [--apk|--aab]
elur dev --target <web|android|linux|windows>    # watch → rebuild → relaunch/push
elur doctor                                # checks enabled platforms
```

`--app` is the composition root: `mountApp()` resolves to
`mount.<platform>.ts` at build time (ADR-0101). Native plugins:
`npm install @elurjs/x` + `import { createX }` — the import auto-declares the
module (ADR-0099/0100); `elur build` generates `ElurModuleRegistrar.kt`,
the permission merge and the sourceSets (ADR-0102/0103).

## Benchmarks

- Public reproducible benchmarks hub (source apps, runner, JSON results & mid-scroll screenshots): [**`benchmarks/`**](benchmarks/README.md) · [**Android `PulseFeed 1000` (Elur `0.4.3` vs React Native `0.88.1` vs Flutter `3.47.0`)**](benchmarks/android-pulsefeed-1000/README.md).
- Canonical multi-platform suite (`P1`–`P8` on Linux GTK4, physical Android, Windows 11 WinUI 3, Taffy WASM and SDUI): [docs/PERFORMANCE-SUITE.md](docs/PERFORMANCE-SUITE.md) · [2026-12-05-perf-suite-v0.4.2.md](docs/benchmarks/2026-12-05-perf-suite-v0.4.2.md).

## License

Code (framework, hosts, CLI, packages and TCK): **Apache-2.0** —
see [LICENSE](LICENSE), [NOTICE](NOTICE) and
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) (ADR-0173).

The **specification** — the document set in [spec/](spec/) — is published
under **CC-BY-4.0**, with the owner's **OWFa 1.0** for host implementers —
see [LICENSE-SPEC.md](LICENSE-SPEC.md) and
[OWFA-1.0-Elur-Universal.md](OWFA-1.0-Elur-Universal.md).

"Elur" is not licensed: trademark usage in [TRADEMARKS.md](TRADEMARKS.md) —
claiming to be "Elur compatible" requires a public green `run-tck` report.

Contributions: [CONTRIBUTING.md](CONTRIBUTING.md) (DCO 1.1 — `git commit -s`).
