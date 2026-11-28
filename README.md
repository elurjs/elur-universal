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
| **Native hosts** | Kotlin/JNI shell for Android, GTK4 host for Linux, WinUI 3 host for Windows — with vendored Yoga layout, platform views, IME, a11y and prebuilt binaries on npm so no C++ toolchain is needed. |
| **Web target** | SPA/SSG/SSR applicator with hydration-safe rendering and a reference Vite dev server. |
| **SDUI + A2UI** | Server-driven UI layer: signed envelopes (Ed25519), rich dialect with lowering, A2UI adapter (v0.9 + v1.0), live gateway (`/serve` + `/publish` + SSE/poll) and O(1) data-model patches. |
| **AI-native tooling** | MCP server (`elur sdui mcp`) that lets AI agents discover the vocabulary (`sdui_catalog`), validate layouts with a C++ Yoga oracle before publishing (`sdui_inspect`/`a2ui_inspect`), publish signed live UI and read user actions — an agent can build a complete multiplatform app in minutes using only the scaffolded docs. |
| **CLI toolchain** | `elur create/add/build/dev/doctor` plus code generators (ES5, Hermes bytecode, host integration) — runs directly on Node.js 20+ with any package manager. |
| **Open specification** | The architecture document and contracts (IR, Display List ABI, module ABI) are published CC-BY-4.0 with an OWFa 1.0 grant for implementers; compatibility is enforced by a public TCK. |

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
  sdui/          Server-driven UI: envelope, lowering, A2UI renderer
                 (v0.9 + v1.0), gateway live (/serve + /publish + MCP)
  backends/      JS side of the applicators: web/ (DOM) + native/
                 (marshaling to the ElurBridge host object)
  native/        Native module contract: def/manifest, wire registry,
                 codegen (TS/Kotlin/mock), sharedMemory (CESM facade +
                 ring), binaryCodec, platformView, trace, tck, webModule
  animations/    Worklets: main-thread + UIThreadRunner, gestures,
                 scroll, compositor binds, capture check
  app/           mountApp/mountEmbeddedApp, embedded host, state snapshot
  platform.ts    Escape hatch: platform({ web, native, default })
  layout/        Reserved (the Yoga instance lives in the target)

cli/             Toolchain: elur build/dev/doctor/create/debug/engines,
                 sdui (gateway/mcp/sign), plugin manifest|check|sync|codegen|
                 create|add, gen-es5 (Babel ie11), gen-hbc (hermesc HBC 99),
                 gen-qjsc, gen-bundle, gen-host-integration, layout-oracle,
                 run-tck/run-parity

targets/
  android/       Kotlin shell + JNI/C++ (QuickJS/Hermes bridges, Platform
                 Views renderers, vendored Yoga 3.2.1, CESM glue)
  linux/         Native GTK4 host (GtkFixed applicator, Pango measure,
                 AT-SPI a11y, platform views, packaging appimage/deb/rpm)
  windows/       Native WinUI 3 host (C++/WinRT, UIA a11y, unpackaged
                 self-contained)
  ios/           Future — spec ready (ADR-0010, requires Mac)
  web/           Reference Vite/SSR server

native/          Shared host C++, platform+engine agnostic:
                 cesm/ (core + qjs/hermes adapters, host tests) and
                 layout-oracle/ (binary against vendored Yoga)

packages/        Workspace packages (lockstep platform targets + domain modules):
                 Platforms: @elurjs/android, @elurjs/linux (+ @elurjs/linux-x64),
                            @elurjs/windows (+ @elurjs/windows-x64)
                 Modules:   @elurjs/i18n, @elurjs/kv, @elurjs/location

tests/           unit (vitest+jsdom) · parity (same tests on QuickJS-ng and
                 real Hermes) · stress · e2e (Playwright) · tck ·
                 wire corpus · layout corpus · i18n corpus · bench

docs/adr/        ADR-0013 … ADR-0223 (index in docs/adr/README.md)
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
npx @elurjs/universal@latest create my-app  # lightweight Web + Core scaffold
cd my-app && npm install
npm run dev                               # Web dev server + SSE reload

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
