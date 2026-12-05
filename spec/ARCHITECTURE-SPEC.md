# Elur Universal — Architecture Specification

> **Document family.** The Elur Universal specification is published as three
> companion documents, split by audience:
>
> - **This document** — the normative architecture specification: what an
>   implementer needs to build a conformant host, backend or tool.
> - [`TCK-CONFORMANCE.md`](TCK-CONFORMANCE.md) — the conformance kit: what
>   "being Elur" means, the T1–T6 levels, and how a third party certifies a host.
> - [`EVIDENCE-AND-POSITIONING.md`](EVIDENCE-AND-POSITIONING.md) — the living
>   companion: measured evidence, support matrix, rationale, comparison,
>   risks and project status. It changes with every release; the two
>   normative documents do not.

| Field | Detail |
| --- | --- |
| Project | Elur Universal |
| Document | Architecture Specification — English edition of the v6.1 master architecture document |
| Author | Deiver Vasquez |
| Status | Current |
| Scope | Native mobile (Android implemented; iOS specified, spike via macOS CI), Web (SPA/SSG/SSR with self-contained build), native desktop (Linux GTK4 + Windows WinUI 3 implemented; macOS and ChromeOS pending — ADR-0180/0220), Embedded (future), SDUI (implemented with live gateway + MCP, Appendix J) |
| Date | 2026-12 |
| Repository | `framework/` — `@elurjs/universal` |
| Code license | Apache-2.0 (ADR-0173 — `framework/LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`) |
| Document license | CC-BY-4.0 + OWFa 1.0 grant from the owner for implementers (ADR-0173 — `LICENSE-SPEC.md`, `OWFA-1.0-Elur-Universal.md`) |

## Contract status

Current versions, taken from the source (`src/`). Every change requires an ADR + version bump.

<!-- docgen:contracts -->
| Contract | Constant | Version | Source | Introduced by |
| --- | --- | --- | --- | --- |
| IR | `IR_VERSION` | 10 | `src/ir/schema.ts` | ADR-0127 (text style inheritance in the reconciler) |
| Display List ABI | `DL_ABI_VERSION` | 11 | `src/transport/format.ts` | ADR-0165 (custom `transition` carries a `str32` JSON with the declarative descriptor) |
| Native modules ABI | `NATIVE_ABI_VERSION` | 7 | `src/native/manifest.ts` | ADR-0113 (CESM `cas`/`wait`/`notify`/`buffer`/struct) |
| Navigation state | `NAV_STATE_VERSION` | 1 | `src/router/types.ts` | ADR-0012 |
| App state snapshot | `STATE_SNAPSHOT_VERSION` | 1 | `src/app/state.ts` | Process restoration |
| Event envelope | `EVENT_CONTRACT_VERSION` | 5 | `src/events.ts` | ADR-0179 (desktop gestures: hover/longPress/pan/submit/shortcut) |
| Semantic vocabulary | `SEMANTICS_VERSION` | 3 | `src/ir/semantics.ts` | ADR-0152 (expanded/invalid/required/valueMin-Max-Now-Text/actions/mixed) |
| Hermes bytecode | `HBC` | 99 | hermesc pin `latest-v1`; runtime `hermes-android@260318099.0.2` | ADR-0016 |
| Host bridge ABI | `BRIDGE_ABI_VERSION` | 1 | `src/backends/native/index.ts` | ADR-0158 |
| SDUI envelope | `SDUI_VERSION` | 2 | `src/sdui/envelope.ts` | ADR-0182/0227 (signed v2 envelope: RFC 8785 JCS, domain separation, context binding, hash-chain; Appendix J) |
<!-- /docgen:contracts -->

## Status convention

Every capability in this document family carries an explicit label:

- **Implemented** — code in the repo.
- **Verified** — implemented with test or measurement evidence (date + environment).
- **Implemented with limits** — works; the limits are declared in the text.
- **Deferred by decision** — evaluated and postponed with a reactivation trigger.
- **Future** — not implemented; design only.
- **Out of scope** — deliberately excluded from the current delivery.

The living source of truth is `docs/ESTADO.md`; declared debt lives in
`docs/PENDIENTES.md`; native implementation consolidation in
`docs/IMPLEMENTACION-NATIVA-v5.md`; operational guides in
`docs/INSTALACION-Y-DEV.md` (environment/dev/build/packaging),
`docs/RESPONSIVE.md` (viewport/breakpoint model) and `docs/SDUI-ARQUITECTURA.md`
(compiled shell + live region). This document is the architecture
specification; the ADRs (`docs/adr/`) preserve the provenance of every
decision. Measurements, dates and test counts cited here are snapshots —
the current figures live in
[`EVIDENCE-AND-POSITIONING.md`](EVIDENCE-AND-POSITIONING.md).

## Index

**Part I — the architecture**

1. Vision, scope and principles
2. Planes architecture model
3. Application model: surfaces, sessions and lifecycle
4. Universal vocabulary: elements, semantics, styles and events
5. Reactivity, ownership and transactions
6. Reconciliation, identity and recycling
7. Host protocol: Display List, transport, events and capabilities
8. Interaction protocols: lists, text/IME, gestures and focus
9. Layout, text and adaptive environment
10. Motion and transitions: worklets and runners
11. Navigation, predictive back and restoration
12. JavaScript engines and runtime
13. Web: SPA/SSG/SSR, hydration and SEO
14. Native surfaces and extensions: platform views, native modules and CESM
15. Toolchain, build and distribution
16. Observability and tooling

**Appendices — the normative contracts**

- A. Glossary
- B. References
- D. IR specification (IR_VERSION 10)
- E. Display List specification (DL_ABI_VERSION 11)
- F. Native modules contract (NATIVE_ABI_VERSION 7)
- G. CrossEngineSharedMemory (CESM) — operational spec
- H. Findings that became contract
- I. Host ABI: the `ElurBridge` surface (BRIDGE_ABI_VERSION 1)
- J. Layer 8 — SDUI: envelope, dialect, negotiation, security model and the A2UI adapter

---

## 1. Vision, scope and principles

### 1.1 Thesis

Elur Universal is **a cross-platform UI specification with reference hosts and a conformance kit** (the consumer lane is already falsified by third parties — the first external app running on web+Android+Windows native; the third-party-implemented host remains open — see [`TCK-CONFORMANCE.md`](TCK-CONFORMANCE.md)): a single declarative, immutable tree (the IR), a single reconciler, a single mutation protocol (the Display List) and a set of engines and hosts that materialize that semantics on each platform — real OS views on Android, semantic DOM on the web, and the native desktop hosts (Linux GTK4 + Windows WinUI 3); iOS remains a future target.

The claim that sustains the whole project: **"100% native when you want, one codebase when you can"**. There is no WebView on the mobile path and no canvas on the web path. The web gets real semantic DOM with SSR and hydration; mobile and desktop get OS views with Taffy layout (`elur_layout.h`, Flexbox L1 + CSS Grid), native text input, native accessibility and native navigation.

The developer uses a framework — `ui` templates, signals, `defineNativeModule`, `mountApp` — but "being Elur" is defined by passing the TCK at the level the host declares, not by matching a specific implementation. That distinction is what lets the same contract serve hosts that do not exist yet (iOS, desktop) without changing the semantics.

### 1.2 Normative principles

They replace the v4.1 principles. Each one has an enforceable consequence.

| # | Principle | Normative consequence |
| --- | --- | --- |
| P1 | **One semantics, many hosts.** | A host is Elur if it passes the TCK level it declares; the host × engine × OS × level matrix is published. |
| P2 | **Equivalence before optimization.** | No render-dial mode or fast path drops bindings, events or semantics; `auto` picks an equivalent path. |
| P3 | **Host sovereignty over latency.** | Scrolling, gestures, animations, text editing, back and first frame execute in the host from descriptors; JS decides, it does not drive frame by frame. |
| P4 | **Everything is data.** | IR, ops, semantics, animations, navigation, capabilities, sessions and states are serializable, versioned and validatable. |
| P5 | **Negotiated capabilities.** | The app declares required/optional modules and capabilities; the host publishes the supported ones; incompatibility is a build or startup error, never silent degradation. |
| P6 | **Standards first.** | Semantics and styles as strict subsets of W3C/WHATWG (ARIA roles, Input Events, CSS Flexbox); engines per ECMA-262; i18n messages with MessageFormat 2. |
| P7 | **Explicit ownership.** | Every resource and async work belongs to a scope; disposing it cancels and frees. |
| P8 | **Verifiable evidence.** | Every figure lives in the evidence ledger with commit, artifact, environment and raw data; the document cites, it does not promise. |

Kept from v4.1 as foundational principles: technical honesty (every figure declares its date and environment); non-optional text and accessibility (enforced by TCK T4); a DOM-free core free of native APIs (all of `src/` runs on QuickJS-ng, Hermes and V8 unmodified).

### 1.3 What Elur Universal is not

- Not a universal canvas renderer: the web uses the DOM, mobile uses OS views; the custom renderer (Skia) is opt-in per component.
- Not a WebView wrapper: there is no WebView in production mobile.
- Not a React Native superset: it shares neither its runtime, its bridge nor its module model; the resemblance is deliberate only in package-consumption ergonomics.
- It does not promise "a single engine": Hermes produces mobile production bytecode, QuickJS-ng serves dev, UI worklets and desktop, V8 serves web and tooling.

## 2. Planes architecture model

### 2.1 The planes

The v4.1 architecture presented "9 layers"; in v5 they are re-described as **planes with explicit ownership** — the numbering is kept as reference, but the contract is the boundary, not the layer.

```mermaid
block
    columns 1
    APP["Elur application — composition root"]
    C8["Layer 8 · SDUI — envelope · dialect · gateway"]
    C7["Layer 7 · Tooling — CLI · codegen · release · TCK"]
    C6["Layer 6 · Animations — worklets · runners"]
    C5["Layer 5 · Layout — Taffy 0.14 via elur_layout.h (Flexbox L1 + CSS Grid)"]
    C4["Layer 4 · Backends — web DOM · Views+Taffy Android/Linux/Windows"]
    C3["Layer 3 · Bridge — reconciler · DL ABI 11 · modules ABI 7 · CESM"]
    C2["Layer 2 · JS engine — Hermes HBC 99 · QuickJS-ng · V8"]
    C1["Layer 1 · Runtime — signals · effect · batch"]
    C0["Layer 0 · IR — serializable · versioned · IR 10"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    classDef partial fill:#fff2cc,stroke:#b09500,color:#1a1a1a
    classDef future fill:#f5f5f5,stroke:#999,color:#666
    classDef app fill:#dae8fc,stroke:#6c8ebf,color:#1a1a1a
    class C0,C1,C2,C3,C4,C5,C8 impl
    class C6,C7 partial
    class APP app
```

*Green: implemented and verified. Yellow: implemented with declared limits. Grey: future. Blue: the app's entry point.*

| Layer | Name | Contract owner | Status |
| --- | --- | --- | --- |
| 0 | IR vocabulary | `src/ir/schema.ts`, `src/ir/ui.ts`, `src/ir/semantics.ts` | Implemented (IR <!-- docgen:ir -->10<!-- /docgen:ir -->) |
| 1 | Reactive runtime | `src/signals` (signals/computed/effect/batch) | Implemented, parity verified |
| 2 | JS engine | QuickJS-ng/Hermes adapters, ES5 lowering, HBC <!-- docgen:hbc -->99<!-- /docgen:hbc --> | Implemented, parity <!-- docgen:parity-runs -->undefined/undefined<!-- /docgen:parity-runs --> |
| 3 | Bridge | `src/reconciler/`, `src/transport/`, `src/events.ts`, `src/native/` | Implemented (DL ABI <!-- docgen:dl-abi -->11<!-- /docgen:dl-abi -->) |
| 4 | Backends | `src/backends/web`, `src/backends/native` + `targets/<p>` (android/linux/windows implemented) | Implemented (web, Android, Linux, Windows) |
| 5 | Layout | Taffy 0.14 behind `native/layout/elur_layout.h` (ADR-0239), `native/layout-taffy/`, L1 + CSS Grid corpus + Chromium oracle | Implemented, corpus 38/38 (31 L1 + 7 CSS Grid) |
| 6 | Animations | `src/animations/` (worklets, runners, gestures, compose) | Implemented with limits |
| 7 | Tooling | `cli/` (build, dev, doctor, create, plugin, engines, debug, gen-*) | Implemented with limits |
| 8 | SDUI | `src/sdui/`, `cli/sdui.mjs` | Implemented, verified on-device (Appendix J) |

**Packages vs. layers** — the physical distribution of the ecosystem:

| Package | Role | Contains |
| --- | --- | --- |
| `@elurjs/universal` | Lightweight core + Web + SDUI + CLI (Layers 0–8, ~780 KB `.tgz`) | IR, signals, reconciler, transport, JS backends (`web`/`native`), router, builtin modules, SDUI/A2UI and the `elur` CLI on Node.js 20+ / Bun (ADR-0223/0224) |
| `@elurjs/{android,linux,windows}` | Modular native platforms (`elur add <target>`, ADR-0223) | Gradle/JNI template + Hermes (`android`) and glue + fallback CMake/MSBuild sources (`linux`/`windows`), lockstep-synced |
| `@elurjs/{linux-x64,windows-x64}` | Prebuilt native hosts per `os`/`cpu` (`optionalDependencies`) | `elur-linux` (GTK4) and `elur-windows.exe` + `Bootstrap.dll` (WinUI 3, no WebView2, no `.pdb`) — `dev`/`build` without a C++ compiler |
| `@elurjs/kit` | **Application framework** (separate repo) — the conventions layer on top of universal | `scanRoutes`/`scanActions` (file-routes → table §11.1), aria semantics, SSR actions surface, SSG, islands (deferred) |
| `@elurjs/{i18n,kv,location}` | Domain modules of the §14 contract | Packages with DOM-free `src/` + per-platform bindings + `elur.plugin.json` |

The boundary is deliberate: `universal` knows no app conventions (a route is a `RouteRecord`, not a file); `kit` translates files and conventions into the universal contract at build time — a consumer can write their own kit without touching the core.

### 2.2 Dependency rules

1. Dependencies are **strictly downward**: each layer consumes only lower layers. The runtime (Layer 1) does not know the IR; the reconciler (Layer 3) consumes Layers 0 and 1.
2. **Mandatory DOM-free** in `ir/`, `reconciler/`, `router/`, `transport/`, `native/`, `animations/`, `app/`, `signals`: all of this code runs on QuickJS-ng, Hermes and V8 unmodified. The parity tests verify it by construction.
3. **Backends are pure applicators**: they receive ops, they make no structural decisions. Every reconciliation decision lives in the single reconciler.
4. **Forbidden APIs in embedded code**: `TextEncoder`, `TextDecoder`, `SharedArrayBuffer`, class fields, anonymous class expressions, BigInt literals — absent or unsafe in the embedded engines. Semantics that the ES5 lowering eliminates uniformly (measured by `test:semantics`, corpus of 45 probes): TDZ does not throw and BigInt does not exist; embedded code cannot depend on TDZ failing.
5. **Versioned contracts**: every contract change (IR, Display List ABI, event vocabulary, NavState, module manifest, semantics) requires a new ADR in `docs/adr/` and a bump of the corresponding constant.

### 2.3 Compilation flow (build pipeline)

```mermaid
flowchart LR
    SRC["TS source<br/>app + framework"] --> ESB["esbuild (Node/Bun)<br/>ES module"]
    ESB --> ES5["Babel preset-env<br/>→ ES5"]
    ES5 --> HBC["hermesc<br/>→ HBC 99 (.hbc)"]
    ES5 --> QJS["QuickJS-ng<br/>BC 28 (.qjsc) / source"]
    HBC --> BUILD["<b>elur build --target</b><br/>1 platform resolution (X.plat.ts · __ELUR_PLATFORM__)<br/>2 scan imports → elur.plugin.json<br/>3 ElurModuleRegistrar.kt + sourceSets + keep rules<br/>4 merge permissions → AndroidManifest<br/>5 JS assets + manifest (hashes + dlAbi)<br/>6 Gradle / Linux·Windows prebuilt host"]
    QJS --> BUILD
    BUILD --> OUT["APK · AAB · dist/web<br/>dist/linux · dist/windows"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    classDef build fill:#dae8fc,stroke:#6c8ebf,color:#1a1a1a
    class SRC,ESB,ES5,HBC,QJS,OUT impl
    class BUILD build
```

Artifact identity: the ES5 bundle and the HBC derive from the same source with the same `--expose`; the Hermes runtime requires exact bytecode version match (BCProvider) — `libhermesvm.so` and `hermesc` are pinned as a pair (`latest-v1` = Hermes 1.0.0 / HBC 99). Bumping the dependency = ABI change → mandatory ADR.

## 3. Application model: surfaces, sessions and lifecycle

### 3.1 Composition root and mountApp — Implemented (ADR-0099/0101)

The app has **a single composition root** (`examples/*/entry.ts` — or `src/main.ts` in consumer apps created with `elur create`):

```ts
import { mountApp } from "@elurjs/universal";

const app = mountApp(App, {
  services: {
    modules: {
      required: [LocationModule],   // mandatory negotiation — fail-loud
      optional: [],                 // optional → sentinel if missing
    },
  },
});
```

`mountApp` is **build-time platform resolution** (ADR-0101): the CLI resolver prefers `mount.<platform>.ts` over `mount.ts` and `--target` injects `__ELUR_PLATFORM__`. The app never writes `if (platform === "android")` to mount; the `Platform` constant exists only for presentation values.

The full `services` surface (`AppDefinition.services`, `src/app/types.ts`): `modules` (required/optional → §14.2), `loadData(entry)` (per-entry loader in SPA navigation — R3.6), `importer(path)` (lazy page resolution), `onError(err, entry)` (async screen errors: loadData/importer/factory — without a handler falls back to `console.error`), `onDelegate(entry)`, and `data`/`dataUrl` for preloading. `state` declares `save()/restore()` for the §3.3 snapshot (embedded).

### 3.2 Surfaces and sessions — Implemented

A **session** is the life of a mounted bridge. The host handshake (`MODULE_CTL` → `hello`, module layer) returns:

```ts
type ModuleHello = {
  sessionId: number;        // session identity — every call carries it
  platform: string;         // "android" | "web" | ...
  moduleAbi?: number;       // host modules ABI — mismatch = fail-loud
  capabilities?: string[];  // host capabilities (e.g. "elur.binary-codec")
  modules?: string[];       // modules registered in the host
};
```

- **`session_reset`** is implemented: when the host restarts the session (dev reload, recovery), pending native calls drain correctly and state is renegotiated.
- **Generation epochs**: the renderer uses generation tokens so callbacks over destroyed surfaces are no-ops (validated in the Phase 0 GPU harness).
- **Teardown**: `unmount()` frees runners, listeners, CESM regions and module handles; `release-all` (courtesy ctl) empties the host bookkeeping.

### 3.3 Application state and restoration — Implemented (STATE_SNAPSHOT_VERSION 1)

`src/app/state.ts` defines the versioned state snapshot: the app can serialize its live state (registered signals) and restore it after process death or reload. On Android it integrates with the Activity lifecycle (`savedInstanceState` / restoration) — verified on device with kill + restore. Since v5.4 each stack entry can carry two additive fields (no version bump — old readers ignore them): `scroll` — a map {authoring id of the scrollable → logical `y`} that the `__elur_sct` tracker writes during life and that remount consumes by emitting `scrollTop` via `update-props` (ADR-0148) — and `focus` — authoring id of the last focused node, written by the `__elur_foc` tracker and restored as `update-semantics {focused:true}` on remount and on re-attach in pop-back (ADR-0149).

**Migration policy (ADR-0151):** the reader accepts the window `[STATE_SNAPSHOT_MIN_VERSION, STATE_SNAPSHOT_VERSION]` — a snapshot outside it (newer v: downgrade; v below the floor: unreadable format; malformed payload) is discarded **with a log** and the mount cold-boots. This is the OTA case: an update that kills the process between save and restore no longer degrades silently. Bump rule: additive fields do not bump `v`; a bump marks breakage and raises `MIN` to the last unreadable version + 1. The same window governs `NAV_STATE_VERSION` (the `elur-nav-state` SSR→client payload). The app's own payload (`snapshot.app`, `entry.state`, `persisted()` values) migrates in the app layer — `state.restore()` and the `persisted()` `accept` callback are the decision point; what cannot be lost lives in kv, durable across upgrades by design.

Status: **implemented and verified on device** (lifecycle restore in the platform TCK).

### 3.4 Hot reload with state preservation — Implemented (ADR-0111)

`elur dev --target web|android` runs watch → rebuild → push of assets to the device/emulator, with NDJSON events (`dev.start`, `dev.build.start|end`, `dev.watch`) in `--json` mode. The rebuild carries an increasing `devSeq` and signal state is seeded into the relaunch — process holder on Android, `sessionStorage` + restore gate in `mountWebApp` on web. Verified on-device: `getRestore has=true` after relaunch. With `--ssr`, `dev --target web` rebuilds and restarts the generated SSR server (ADR-0141).

### 3.5 Embedded contract: `mountEmbeddedApp` and the `__elur_*` channel — Implemented (ADR-0070/0134)

In embedded hosts (Android; same model for iOS/desktop), `mount.<platform>.ts` resolves to `mountEmbeddedApp` (`src/app/embedded.ts`): the app delivers its `AppDefinition`, the mount creates the `EmbeddedHost` over the native bridge, mounts `ScreenHost` (routed mode) or the reconciler (document mode) and installs the **reserved handlers** — the closed vocabulary through which the host delivers platform events to the app. A name outside this vocabulary is never invocable (R3.4: the embedded bundle only queries these names — the rest of the host object is not API):

| Handler | Payload | Delivery |
| --- | --- | --- |
| `__elur_back` | — | System back → `router.back()` |
| `__elur_swipe_begin` / `__elur_swipe_commit` / `__elur_swipe_cancel` | — | Predictive/edge back: `popPreview` + commit or cancel of the screen host |
| `__elur_deeplink` | url | Deep link → route table |
| `__elur_tab:<id>` | — | Shell tab activation → `router.setTab` |
| `__elur_timer` | id | Embedded timer firing (`setTimer`/`clearTimer`, ADR-0134) |
| `__elur_suspend` / `__elur_resume` / `__elur_close` | — | Host lifecycle: suspend pauses timers; close frees the session |
| `__elur_frame` | — | Frame callback (Choreographer-equivalent); one firing per `requestFrame` |
| `__elur_commit_ack` | frame | Ack of the applied commit — feeds `pendingAcks` (JS→UI lag) |
| `__elur_vscroll:<listId>` | offset | Virtual scroll of host-side native lists |
| `__elur_scheme` | `light`/`dark` | OS `uiMode` change → `setSystemColorScheme` |
| `__elur_uiwk` | `{id,status,finals}` | Worklet results from the `UIThreadRunner` |
| `__elur_viewport` / `__elur_insets` / `__elur_reduced_motion` | JSON / `1`/`0` | OS environment signals → `viewport`/`windowInsets`/`reducedMotion` (ADR-0197) |
| `__elur_span_href` | url | `href` activation in `spans` — JS decides internal/external (ADR-0147) |
| `__elur_module_*` | — | Module channel: `defs`, `ctl`, `event`, `handles`, `result`, `waiters` (§14) |

In the JS→host direction, the symmetric surface is equally closed: `flush`/`flushBinary`/`flushOps` (per-frame commits), `requestFrame`, `setTimer`/`clearTimer`, `openUrl`, `colorScheme`, `debugNow` — everything else on the host object is outside the contract. **The complete normative lists, generated from `src/backends/native/hostAbi.ts`, live in Appendix I** — I.1 (JS→host methods, ~30) and I.2 (host→JS channels); this table summarizes the UI-surface ones.

### 3.6 Application layer: primitives, overlays and utilities — Implemented

Above the reconciler lives a DOM-free authoring library (`src/primitives/`, `src/app/`): same ``ui`` templates + semantics the user writes, with no new APIs on the wire — **they are not IR elements**, they are controllers that emit trees:

- **Headless primitives** (ADR-0203/0205/0210): `Tabs`, `Accordion`, `Select`, `PinInput`; controls `NumberInput`, `RatingGroup`, `SegmentedControl`, `Steps`, `Tooltip`, `Popover`; and navigation `Menu`, `TreeView`, `Pagination` — internal state in signals, correct semantic props (`role`, `aria-selected`…) and identical behavior across the four hosts since they lower to the same vocabulary.
- **Overlay layer** (ADR-0200/0217): a region above the root with its own top-order — back interceptors (the top overlay consumes back before the router), inert content under the overlay and focus restoration; bottom sheet with **drag-to-dismiss** via gesture worklet and popover/tooltip anchored to their trigger.
- **`NodeRef` and measurement** (ADR-0202): `ref` in ``ui`` resolves to a real `NodeRef` — `measureInWindow` via the builtin `ui` module (`ui.measure`/`setBackIntercept`, ADR-0215 — alongside `http` as core-package modules, not plugins).
- **Safe WinterTC** (ADR-0198): `crypto.getRandomValues`/`randomUUID` with host-backed CSPRNG (`native/rand/elur_random.h`, Android/Linux/Windows bridges) — fail-closed fallback, never a custom PRNG.
- **Screen test harness** (ADR-0199): `@elurjs/universal/testing` — mounts ``ui`` screens against the real reconciler in a DOM-free context (QuickJS-compatible), assertions over the resulting IR without browser or host.

## 4. Universal vocabulary: elements, semantics, styles and events

Layer 0 is the authoring contract: what an Elur tree can express and what it cannot.

### 4.1 IR rules

| # | Rule | Consequence |
| --- | --- | --- |
| 1 | The IR is serializable and versioned | Enables SDUI (implemented, Appendix J), testing snapshots, debugging and record/replay. `IR_VERSION` = 10. |
| 2 | Backends are agnostic to the IR's origin | The same IR can come from the `ui` template, from SDUI or from a test; the backend cannot tell. |
| 3 | Web semantic mapping | `as="h1\|p\|nav\|main\|…"` produces real semantic HTML; on native it feeds accessibility. |
| 4 | Hydration markers | `data-elur` on every SSR-emitted node enables exact hydration without re-render. |
| 5 | L1 + CSS Grid layout profile in portable mode | The portable contract is the **L1 Flexbox + CSS Grid profile** verified against the Taffy native/WASM oracle and real Chromium (§9). |
| 6 | Declarative behavior | `overflow: "scroll"` and structural behaviors are IR data; auto-detection is forbidden (measured: −43% jank vs. imperative detection). |
| 7 | Stable identity | Every node is identified by structural position or explicit `key`; numeric wire IDs are assigned in deterministic render-pass order. |
| 8 | Explicit semantics | Role, name, state and actions are declared (`SEMANTIC_PROPS`) or derived by normative table, never inferred in the host. |
| 9 | Editable state with an owner | Text, selection, scroll and checked belong to the host; conflicting JS writes are deferred during IME composition (protocol §8.2). |
| 10 | Declared requirements | Modules and components declare capabilities, permissions and platforms; negotiation happens at build or mount (fail-loud), never silently at runtime. |

### 4.2 Vocabulary elements — Implemented

Universal node types (never native types): `column`, `row`, `text`, `button`, `image`, `text-input`, `scroll-view`, `slider`, `switch`, `platform-view`, `list`, `screen`, `shell`… The exact set lives in `src/ir/schema.ts` and grows only by ADR + `IR_VERSION` bump.

Universal props: `as`, `key`, accessibility (`SEMANTIC_PROPS`), `strict-flexbox` + CSS Grid style (`flexDirection`, `gap`, `padding`, `margin`, `alignItems`, `justifyContent`, `flexGrow/Shrink/Basis`, `width/height`, `min/max`, `aspectRatio`, `position:absolute`, `display:"grid"`, `gridTemplateColumns/Rows`, `gridColumn/Row`, `justifyItems/Self`), portable color/typography.

Per-backend materialization (generated from `ELEMENT_CATALOG`, `src/ir/catalog.ts` — the `IRNodeType` type requires one row per element):

<!-- docgen:elements -->
| IR element | Web | Android | Linux (GTK4) | windows |
| --- | --- | --- | --- | --- |
| `column` | `<div>` flex/grid | `FrameLayout` positioned by Taffy | `GtkFixed` positioned by Taffy | `Canvas` positioned by Taffy |
| `row` | `<div>` flex/grid | `FrameLayout` positioned by Taffy | `GtkFixed` positioned by Taffy | `Canvas` positioned by Taffy |
| `text` | `<span>` (or semantic `as`) | `TextView` | `GtkLabel` (wrap word-char) | `TextBlock` (wrap) |
| `button` | `<button>` | `Button` (theme insets nullified — Taffy rules) | `GtkButton` (children absorbed as label) | `Button` |
| `image` | `<img>` | `ImageView` + Coil 3 | `GtkPicture` + ImageService libsoup (ADR-0170) | `Image` + `BitmapImage` (UriSource) |
| `text-input` | `<input>` typed by `keyboard` | `ElurEditText` (IME protocol §8.2) | `GtkEntry` + parallel `GtkIMContext` (ADR-0109) | `TextBox` |
| `switch` | `<input type=checkbox>` | `Switch` | `GtkSwitch` | `ToggleSwitch` |
| `slider` | `<input type=range>` | `SeekBar` | `GtkScale` | `Slider` (min/max/value UIA-verified) |
| `scroll-view` | `<div>` overflow | `ElurScrollView` | `GtkScrolledWindow` + inner `GtkFixed` | `ScrollViewer` + inner `Canvas` |
| `list` | `<div>` marker `data-elur-type` | `ElurListView` → `RecyclerView` (§8.1) | `GtkFixed` — JS window (no `native-list` cap) | `Canvas` — JS window (no native widget) |
| `platform-view` | module-registered view | module-registered view | module `GtkWidget` (ElurPlatformViewSource, ADR-0181) | — (no platform-view source) |
| `canvas` | `<canvas>` 2D | `ElurCanvasView` (draw-list; Skia opt-in) | — (no canvas surface, ADR-0177) | — (no canvas surface) |
| `shell` | structural (`<div>`) | structural (`FrameLayout`) | `ElurClip` + inner `GtkFixed` (screen viewport + swipe-back) | `Canvas` (viewport; swipe-back unwired) |
<!-- /docgen:elements -->

**Props coverage per backend** (`PROPS_CAPABILITY`, normative source in `schema.ts`, one column per backend of `CAPABILITY_PLATFORMS`). Exact on all backends: <!-- docgen:props-exact -->`placeholder`, `value`, `checked`, `src`, `maxlength`, `accessible`, `role`, `selected`, `disabled`, `hint`, `focused`, `expanded`, `dir`, `spans`, `scrollTop`, `shortcut`, `variant`, `horizontal`, `scrollLeft`, `inverted`, `endReachedThreshold`, `columns`<!-- /docgen:props-exact -->. Entries with any non-exact backend — declared divergences, not silent ones:

<!-- docgen:props-matrix -->
| Prop | Web | Android | Linux (GTK4) | windows | Note |
| --- | --- | --- | --- | --- | --- |
| `min` | approx | exact | exact | approx | web: generic DOM property (input range); windows: Slider.Minimum wired; interactive slider verified on Win11 packaged (2026-11-19) |
| `max` | approx | exact | exact | approx | web: generic DOM property (input range); windows: Slider.Maximum wired; interactive slider verified on Win11 packaged (2026-11-19) |
| `url` | **no** | exact | **no** | **no** | web: `el.url = v` does not navigate an iframe — missing mapping to src; linux: no WebView in the GTK4 host; windows: no wiring in the WinUI applicator (warnOnce) |
| `draw` | exact | exact | **no** | **no** | linux: no `canvas` surface in the GTK4 host (declared pending, ADR-0177); windows: no wiring in the WinUI applicator (warnOnce) |
| `renderPolicy` | approx | exact | approx | approx | `canvas` only; web and linux: single surface (they ignore it); windows: single surface (ignores it), same as web/linux |
| `keyboard` | exact | exact | exact | approx | linux: GTK input purpose + visibility=false on password (ADR-0179); windows: TextBox.InputScope wired — IME layout effect without on-device measurement |
| `autocomplete` | exact | exact | approx | approx | linux: GTK4 has no autofill framework — the token is accepted without effect; windows: no system autofill — the token maps to InputScope (closest hint on desktop, ADR-0021) |
| `enterkey` | exact | exact | approx | approx | linux: no virtual keyboard with action key — Enter fires `submit` (ADR-0179); windows: same — physical Enter in TextBox fires submit (KeyDown wired); no IME-action to map |
| `selection` | exact | exact | exact | approx | windows: TextBox.SelectionStart/Length wired — caret position/range without on-device measurement |
| `label` | exact | exact | approx | exact | linux: on `text` the accessible-name of GtkLabel is its own text (GTK4 does not allow overriding it); exact on all other types; windows: SetName verified in UIA Win10 22H2 (a `text` with label is promoted to Group with the name); on 26H2 the UIA subtree is not exposed (#7321) |
| `live` | exact | exact | exact | approx | windows: AutomationProperties.SetLiveSetting wired; the property does not exist in Win10 managed UIA — effect not measurable with that toolchain |
| `focusable` | exact | exact | exact | approx | windows: IsTabStop wired (Control only — a `text` is not one, the flag does not apply there); state on controls without direct measurement |
| `invalid` | exact | exact | exact | approx | windows: AutomationProperties.SetIsDataValidForForm wired; the property does not exist in Win10 managed UIA — effect not measurable with that toolchain |
| `required` | exact | approx | exact | exact | android: no native flag → localized stateDescription; web: aria-required + required attr; linux: GTK_ACCESSIBLE_PROPERTY_REQUIRED; windows: SetIsRequiredForForm verified in UIA Win10 22H2 (req=True on slider) |
| `valueMin` | exact | exact | exact | approx | windows: materializes on Slider.Minimum — RangeValuePattern reports it (min=0 read in UIA, Win10 2026-11-19); UIA has no attached range prop for non-slider nodes (gap) |
| `valueMax` | exact | exact | exact | approx | windows: materializes on Slider.Maximum — RangeValuePattern reports it (max=10 read in UIA, Win10 2026-11-19); same gap as valueMin on non-slider |
| `valueNow` | exact | exact | exact | approx | windows: materializes on Slider.Value — RangeValuePattern reports it (cur=4 read in UIA, Win10 2026-11-19); same gap as valueMin on non-slider |
| `valueText` | exact | approx | exact | exact | android: stateDescription (no native value-text field); linux: GTK_ACCESSIBLE_PROPERTY_VALUE_TEXT; windows: custom peer's IValueProvider — Value='forty-two percent' read in UIA Win10 22H2, 2026-11-19 |
| `actions` | **no** | exact | approx | **no** | web: no DOM API for SR actions — programmatic CustomEvent does dispatch; linux: per-instance GAction via the widget muxer — the AT sees the id, no channel for the label (ADR-0190); windows: UIA has no named-actions pattern — those derived from `expanded` do enter via ExpandCollapsePattern → `action` (measured); the rest have no channel (warnOnce) |
| `href` | exact | approx | approx | approx | ADR-0133: internal → router.push (no @press), external → ElurBridge.openUrl (linux: GtkUriLauncher, windows: ShellExecuteW — verified on-device 2026-11-17 via span href → Edge); web: real link with as="a" |
| `as` | exact | approx | approx | approx | android/linux/windows: h1..h6 only → accessibility heading (AutomationProperties.HeadingLevel wired 2026-11-19 — the property is not readable in Win10 managed UIA, wiring without readback) |
| `shell` | exact | exact | **no** | **no** | desktop (linux+windows): the tab bar (BottomNavigationView) is mobile chrome with no idiomatic equivalent — the normative path is chrome:"none" + the app's own bar (ADR-0177/ADR-0221); the router/shell model does work |
| `animate` | exact | approx | approx | **no** | android: first→last keyframe only; no iterations or fill; linux: 6-prop subset, easing per iteration (not per interval, ADR-0169); windows: no wiring in the WinUI applicator (warnOnce) |
| `animate-exit` | approx | approx | approx | **no** | spec saved and run at delete-node — WAAPI subset everywhere; windows: no wiring in the WinUI applicator (warnOnce) |
| `stateStyle` | exact | approx | approx | **no** | android: hovered only with pointer; per-edge border corners not mitered; linux: `selected` only on widgets with their own selection (ADR-0168); windows: no wiring in the WinUI applicator (warnOnce) |
| `activeTab` | approx | exact | **no** | **no** | shell tabs: android selects the BNV item; web marks aria-current; linux: no tab bar (see `shell`); windows: no wiring in the WinUI applicator (warnOnce) |
| `layoutParams` | approx | exact | approx | approx | web and linux: received and explicitly ignored (no delegates yet); android: object passed to the delegate (masonry: columns/gap); windows: received and ignored (no delegates) |
| `sticky` | exact | exact | approx | approx | ADR-0150: web position:sticky+top; android translationY per scroll tick in ElurScrollView with clamp to parent (containing block); linux: re-positioning in GtkFixed by value-changed of the ancestor adjustment with clamp to parent (same model), implemented without measurement; windows: translationY by ViewChanged of the ancestor ScrollViewer with clamp to parent, wired without measurement |
| `maxLines` | exact | approx | exact | exact | ADR-0201: Linux verified on GTK host (line limit in measure and paint); Android pending on-device; windows: TextBlock.MaxLines verified on-device (truncation to 1 line) |
| `textOverflow` | exact | approx | approx | exact | ADR-0201: implemented on Android/Linux; on-device/GTK verification pending; windows: TextTrimming.CharacterEllipsis verified on-device |
| `selectable` | exact | approx | approx | approx | ADR-0201: implemented on Android/Linux; on-device/GTK verification pending; windows: TextBlock.IsTextSelectionEnabled wired, unmeasured |
| `multiline` | exact | approx | approx | approx | ADR-0201: Android EditText materializes multiline/rows; linux: swap GtkEntry→GtkScrolledWindow+GtkTextView with dual text paths — AT-SPI verified: input with real newlines reaches the JS, Enter=newline (GTK4 X11, 2026-11-19; placeholder does not exist on GtkTextView — declared gap); windows: TextBox.AcceptsReturn wired, unmeasured |
| `rows` | exact | approx | approx | approx | ADR-0201: Android EditText materializes multiline/rows; linux: rows×(fontSize×1.35) height via size_request of the scrolled, implemented without measurement; windows: TextBox.MinHeight wired, unmeasured |
| `readOnly` | exact | approx | approx | exact | ADR-0201: implemented on Android/Linux; on-device/GTK verification pending; windows: TextBox.IsReadOnly → ValuePattern.IsReadOnly=True + value 'read only' read in UIA (Win11 VM, 2026-11-19, uiprops) |
| `autoCapitalize` | exact | approx | approx | **no** | ADR-0201: implemented on Android/Linux; on-device/GTK verification pending; windows: no wiring in the WinUI applicator (warnOnce) |
| `spellcheck` | exact | approx | approx | approx | ADR-0201: implemented on Android/Linux; on-device/GTK verification pending; windows: TextBox.IsSpellCheckEnabled wired, unmeasured |
| `paging` | exact | exact | approx | approx | ADR-0216: web scroll-snap-type, Android PagerSnapHelper / page fling, Linux settle to page multiple; windows: horizontal paged list renders (snap unverified — requires input) |
| `refreshing` | exact | approx | approx | approx | ADR-0216: pull-to-refresh indicator active on web/Android/Linux; visual calibration on-device pending; windows: RefreshContainer mounts (pull-to-refresh unverified — requires touch gesture) |
| `fallbackSrc` | exact | approx | exact | exact | ADR-0204: fallback + load/error implemented on web/Linux (tested on GTK host); Android compiled, on-device verification pending; windows: error {fallback:true} verified on-device |
| `safeArea` | approx | approx | approx | approx | ADR-0196/0197: the reconciler applies reactive padding from windowInsets (emitted on Android; 0 by default on desktop/web); windows: the host does not emit windowInsets — padding 0 (like desktop) |
| `keyboardAvoiding` | approx | approx | approx | approx | ADR-0196/0197: the reconciler applies reactive paddingBottom from windowInsets.imeBottom (emitted on Android); windows: same — imeBottom not emitted, 0 |
| `ref` | exact | exact | exact | approx | windows: measureInWindow returns the Yoga rect relative to the parent (walk-up to window pending, M1) |
<!-- /docgen:props-matrix -->

`isPortableProp(key)`/`isPortableEvent(name)` derive portability from these same matrices — `approx` counts as portable because the degradation is documented in `note`. Since v5.3 every `approx`/`no` entry additionally carries a divergence record `{class, adr}` (normative | approximation | accepted bug) and the per-class count is budgeted in CI — ADR-0146, §9.2.

### 4.3 Accessibility semantics — Implemented (ADR-0108/0117/0152, SEMANTICS_VERSION 3)

Accessibility is **a dedicated Display List op** (`update-semantics`, opcode 24), not generic props. The vocabulary is closed and versioned (v3, ADR-0152 — real forms: `checked` also accepts `"mixed"` → `aria-checked="mixed"`/`indeterminate` web, `checkable+unchecked`+stateDescription Android):

<!-- docgen:semantics-matrix -->
| Key | Web | Android | Linux (GTK4) | windows |
| --- | --- | --- | --- | --- |
| `label` | img → alt; rest → aria-label | View.contentDescription | GTK_ACCESSIBLE_PROPERTY_LABEL (on `text`, GtkLabel uses its own text — approx) | AutomationProperties.SetName (UIA Name — verified UIA Win10 22H2 + Win11 packaged) |
| `accessible` | false → aria-hidden="true" | IMPORTANT_FOR_ACCESSIBILITY_NO / YES | false → accessible-role NONE (out of the AT tree); true restores the role | AutomationProperties.SetAccessibilityView (false → Raw, out of the UIA tree; true → Control) |
| `role` | role attribute | AccessibilityNodeInfoCompat.roleDescription | per-instance accessible-role + ROLE_DESCRIPTION with the ARIA name | AutomationProperties.SetLocalizedControlType + HeadingLevel on text h1-h6 |
| `live` | aria-live | View.accessibilityLiveRegion (1=polite, 2=assertive) | gtk_accessible_announce when text changes (polite/assertive) | AutomationProperties.SetLiveSetting (polite/assertive → UIA LiveRegionChanged event) |
| `checked` | input → .checked (native a11y; "mixed" → indeterminate); rest → aria-checked | CompoundButton.isChecked + nodeInfo.checkable/checked; "mixed" → stateDescription | GtkSwitch.active + GTK_ACCESSIBLE_STATE_CHECKED ("mixed" → native tristate) | IsOn/IsChecked of the control → UIA Toggle pattern ("mixed" → indeterminate) |
| `selected` | aria-selected | View.isSelected | GTK_ACCESSIBLE_STATE_SELECTED | ElurA11y peer → SelectionItem pattern |
| `disabled` | aria-disabled + disabled attribute on form elements | View.isEnabled = !v | gtk_widget_set_sensitive + GTK_ACCESSIBLE_STATE_DISABLED | Control.IsEnabled = !v + IsHitTestVisible (UIA inherits from the control) |
| `hint` | input/textarea → aria-placeholder; rest → aria-description | nodeInfo.hintText | GTK_ACCESSIBLE_PROPERTY_DESCRIPTION | AutomationProperties.SetHelpText (UIA HelpText) |
| `focused` | el.focus() / el.blur() | requestFocus() / clearFocus() | gtk_widget_grab_focus / gtk_root_set_focus(NULL) | Focus(Programmatic) of the inner control (deferred to Loaded if the node is not yet in the tree) |
| `focusable` | tabindex=0 \| -1; null removes | View.isFocusable | gtk_widget_set_focusable; null → widget default | IsTabStop of the inner control |
| `expanded` | aria-expanded | nodeInfo.addAction(ACTION_EXPAND\|ACTION_COLLAPSE) → `action` event | GTK_ACCESSIBLE_STATE_EXPANDED | ElurA11y peer → ExpandCollapse pattern |
| `invalid` | aria-invalid | nodeInfo.setContentInvalid(on) | GTK_ACCESSIBLE_STATE_INVALID (true/grammar/spelling) | AutomationProperties.SetIsDataValidForForm(!v) (≡ aria-invalid) |
| `required` | aria-required + required attribute on input/textarea/select | nodeInfo.stateDescription (approx — no native flag) | GTK_ACCESSIBLE_PROPERTY_REQUIRED | AutomationProperties.SetIsRequiredForForm |
| `valueMin` | aria-valuemin | nodeInfo.rangeInfo.min (RangeInfoCompat — requires min+max+now) | GTK_ACCESSIBLE_PROPERTY_VALUE_MIN | ElurA11y peer → RangeValue pattern (min) |
| `valueMax` | aria-valuemax | nodeInfo.rangeInfo.max (RangeInfoCompat — requires min+max+now) | GTK_ACCESSIBLE_PROPERTY_VALUE_MAX | ElurA11y peer → RangeValue pattern (max) |
| `valueNow` | aria-valuenow | nodeInfo.rangeInfo.current (RangeInfoCompat — requires min+max+now) | GTK_ACCESSIBLE_PROPERTY_VALUE_NOW | ElurA11y peer → RangeValue pattern (current) |
| `valueText` | aria-valuetext | nodeInfo.stateDescription (approx — TalkBack reads it as state) | GTK_ACCESSIBLE_PROPERTY_VALUE_TEXT | ElurA11y peer → Value pattern (value text) |
| `actions` | no DOM equivalent (the `elur:action` event does bind) | nodeInfo.addAction(AccessibilityActionCompat) → performAccessibilityAction → `action` | per-instance GAction (widget muxer, 'elur' group) → AT-SPI Action.DoAction → `action` — the AT announces `elur.<id>`, no channel for the label (ADR-0190) | no per-instance UIA channel — declared gap (custom actions per peer pending) |
<!-- /docgen:semantics-matrix -->

Every wire entry is typed (tag 3 = bool). A key unmapped on a backend is a hole that TCK T4 certifies — **28/28 on QuickJS and Hermes**. Verified on physical device (2026-10-04): `ElurSemanticsTest` materializes label→contentDescription, role→roleDescription, live→accessibilityLiveRegion and checked/selected/disabled/hint/accessible=false on the real nodeInfo; TalkBack, font scale and touch targets exercised in the platform report.

**Declared debt**: focus traps (focus containment in dialogs/overlays) are deferred — declarative focus restoration is already implemented (ADR-0149, §3.3/§11.3); the vocabulary grows by `SEMANTICS_VERSION` bump.

### 4.4 Universal events — Implemented (EVENT_CONTRACT_VERSION <!-- docgen:event-contract -->5<!-- /docgen:event-contract -->)

Intent vocabulary (`@press`, `@input`, `@change`, `@scroll`, `@select`, `@focus`, `@blur`, `@composition`, `@action`, `@hover`, `@contextMenu`, `@pointer`, `@key`, `@longPress`, `@pan`, `@submit`, `@shortcut`), never platform events. `@action` (ADR-0152) is the invocation of a declared a11y action — TalkBack `performAccessibilityAction` on Android (payload `{action:id}`; falls back to `press` if there is no handler), programmatic CustomEvent `elur:action` on web. `@pointer`/`@key` (ADR-0159) cover desktop input — pointer enter/leave/move with `{phase,x,y}` and physical key with `{key,ctrl?,alt?,shift?,meta?}`; `@contextMenu` gains a coordinates payload. Every event reaches the handler as a **uniform envelope** — the only shape the app sees:

```ts
interface EventEnvelope<E extends EventName> {
  v: number;              // EVENT_CONTRACT_VERSION (= 5)
  event: E;               // vocabulary name
  origin: "user" | "program";   // real gesture vs. programmatic write
  ts: number;             // host clock in ms — comparable across events
  data: EventDataMap[E];  // payload typed per event
}
```

Typed payloads (`EventDataMap`): `press {key?}`, `input {text, progress?, composing}`, `composition {phase: start|update|end, text}`, `change {checked}`, `scroll {y, vh, ty?, node?}`, `select {start,end}`, `focus`/`blur {}`, `pointer {phase, x, y}`, `key {key, ctrl?, alt?, shift?, meta?}`, `contextMenu {x, y}`.

**Event classes** (part of the module ABI):

| Class | Definition | Dispatch |
| --- | --- | --- |
| `discrete` (default) | Punctual occurrence | Guaranteed delivery by the bridge |
| `continuous` | Burst tied to gesture/scroll/sensor | Coalesced per frame: at most one continuous event per type per frame crosses the boundary |

ABI rule: changing `continuous ↔ discrete` requires a bump of the module's `abiVersion`.

**Honest origin**: `origin: "program"` declares programmatic writes (SeekBar.fromUser=false); a `setText` suppressed during composition does not arrive. Backends fill the field honestly — the TCK verifies it.

**Coverage per backend** (`EVENTS_CAPABILITY` in `schema.ts`; the default class comes from `EVENT_DEFAULT_CLASS`) — the full vocabulary with its real dispatch status:

<!-- docgen:events-matrix -->
| Event | Class | Web | Android | Linux (GTK4) | windows | Note |
| --- | --- | --- | --- | --- | --- | --- |
| `press` | discrete | exact | exact | exact | exact | · |
| `longPress` | discrete | exact | exact | exact | exact | ADR-0179: {x,y}; also on native-list template rows (android); windows: Holding (touch/pen) + DispatcherTimer 500ms for mouse (Holding does not fire with mouse), cancels >8px/release/exit/capture-loss — 'emit longPress' live and press suppressed by lpFired (Win11, 2026-11-19) |
| `hover` | continuous | exact | exact | exact | exact | ADR-0179: entry only; android: OnHoverListener (mouse/stylus); windows: PointerEntered — 'emit hover' live by cursor injection (Win11, 2026-11-19) |
| `focus` | discrete | exact | exact | exact | exact | windows: GotFocus — 'evt: focus' read from the UIA tree after SetFocus on the TextBox (Win10 22H2 + Win11 packaged, 2026-11-19) |
| `blur` | discrete | exact | exact | exact | exact | windows: LostFocus — 'emit blur' + 'emit focus' live when alternating focus between TextBox and button (Win11, 2026-11-19) |
| `contextMenu` | discrete | exact | exact | exact | exact | ADR-0159: payload {x,y}; android: context click (secondary button/stylus); linux: secondary click; windows: RightTapped — 'emit contextMenu' {x:36,y:16} live by injected right click (Win11, 2026-11-19) |
| `shortcut` | discrete | exact | exact | exact | approx | ADR-0179: {combo}; android: Activity.dispatchKeyEvent (physical keyboard); linux: key controller in capture on the window; windows: {id,combo} registration + PreviewKeyDown on root with editing guard (same GTK model), wired unmeasured |
| `pan` | continuous | exact | exact | exact | approx | ADR-0179: {phase,x,y,dx,dy}; a started pan does not produce press; windows: ManipulationDelta on the deep gestural element (the recognizer does not bubble deltas) with 8px slop + consumeGesture — no gestural measurement: injected input in the VM does not produce manipulation deltas (mouse_event/InjectTouchInput) |
| `scroll` | continuous | exact | exact | exact | exact | · |
| `input` | continuous | exact | exact | exact | exact | windows: TextBox.TextChanged — real typing via SendKeys produces 'value: abc'/'value: win11' in the JS (Win10 22H2 unpackaged + Win11 packaged, 2026-11-19) |
| `composition` | discrete | exact | exact | exact | approx | ADR-0109: compositionstart/update/end ↔ SPAN_COMPOSING span transitions; linux: own GtkIMContext in parallel; windows: TextBox.TextComposition* wired, unmeasured (no Asian IME in the test toolchain) |
| `change` | discrete | exact | exact | exact | exact | · |
| `select` | discrete | exact | exact | exact | exact | windows: SelectionChanged with real {start,end} payload — selection via TextPattern produces sel:{start:0,end:1} in the JS (Win10, 2026-11-19) |
| `submit` | discrete | exact | exact | exact | exact | ADR-0179: {text}; android: OnEditorActionListener; web: Enter on `<input>`; linux: GtkEntry::activate; windows: Enter in TextBox → 'evt: submit' verified live (Win10, 2026-11-19) |
| `action` | discrete | exact | exact | approx | **no** | linux: invocable only by AT (DoAction) — no programmatic firing equivalent to elur:action (ADR-0190); windows: no wiring in the WinUI applicator (warnOnce) |
| `pointer` | continuous | exact | exact | exact | exact | web: pointerenter/leave/move; android: hover enter/move/exit; linux: GtkEventControllerMotion → {phase,x,y}; windows: PointerEntered/Moved/Exited + AddHandler(handledToo) for down/up over controls that mark handled — 'emit pointer' ×N live by injection (Win11, 2026-11-19) |
| `key` | discrete | exact | exact | exact | exact | {key,ctrl,alt,shift,meta} in KeyboardEvent.key vocabulary; android/linux translate keycode/keyval (ADR-0179); windows: KeyDown/KeyUp — 'evt key:{key:x}' + 'emit key' live by SendKeys (Win11, 2026-11-19) |
| `refresh` | discrete | exact | approx | approx | approx | ADR-0216: pull-to-refresh (web touch/elur:refresh, Android over-pull at top edge, Linux GtkScrolledWindow::edge-overshot); windows: RefreshContainer.RefreshRequested wired — pull unverified (requires touch gesture) |
| `endReached` | discrete | exact | exact | exact | exact | ADR-0216: single firing per content size in the reconciler over `scroll` {y,x,vh,vw,ch,cw} |
| `load` | discrete | exact | approx | exact | approx | ADR-0204: image load {width,height,fallback?}; web/Linux tested, Android compiled (on-device pending); windows: ImageOpened wired (OK load path unverified — only failures measured) |
| `error` | discrete | exact | approx | exact | exact | ADR-0204: definitive failure {message,fallback?}; recoverable fallback emits no error; Android compiled (on-device pending); windows: ImageFailed verified on-device (error + fallback emitted) |
| `pinch` | continuous | approx | approx | approx | approx | ADR-0196: web synthesizes via PointerEvents (2 contacts, relative distance, midpoint) touch-action:none; android ScaleGestureDetector in NodeGestures, compiled without on-device; linux GtkGestureZoom scale-changed+focus, compiled without real gesture; windows ManipulationDelta Scale mode on the deep gestural element, gated to 2+ active contacts — no gestural measurement in VM |
<!-- /docgen:events-matrix -->

### 4.5 `ui` template authoring — Implemented (ADR-0127/0128/0130/0131)

The `ui` tag produces IR directly — it is the **zero-build** path: no JSX and no mandatory compilation step. The authoring syntax does not marry the IR (rule §4.1 #2: the backend cannot tell the origin) — three generators already coexist (the `ui` template, the `column()/text()` builders, tests) and a **JSX→IR compiler is a legitimate optional lane** (it would bring IDE tooling, intra-template type-checking and the React pool), deferred, not vetoed: `ui` remains the build-free path. On top of the `ui` base lives the ergonomics the reference app exercises without per-platform patches:

- **Reactive expressions** `${() => expr}` (ADR-0130): in text position (`${() => "Hello " + user()}`), in props (`href=${() => "/p/" + id()}`), in style per key (`opacity=${() => …}`) and as dynamic regions (``() => cond ? ui`…` : null`` → subtree that (un)mounts on change). The expression subscribes to the signals it reads and emits ops only for what is affected.
- **Dissolved fragments** (ADR-0128): an inline nested `ui` creates no wrapper node — its children dissolve into the parent; non-virtual `list` uses `display:contents` on web and transparent children-bbox on Android.
- **Text style inheritance** (ADR-0127, `IR_VERSION` 10): `fontSize`/`fontFamily`/`color`/`lineHeight` declared on a container inherit to descendant `text` nodes — the reconciler materializes the effective style; each backend only applies atomic keys.
- **`stateStyle`** (ADR-0131): per-state styles declared next to the base style — vocabulary `selected`/`hovered`/`focused`/`pressed`/`disabled` with **contractual priority order** from lowest to highest (CSS: last wins; Android's `StateListDrawable` inverts the order — first wins). Subset of applicable keys (`STATE_STYLE_KEYS`): color/background, per-edge borders, typographic decoration and transforms. Web uses the shared serializer (`:active`/`:focus`/attributes); Android materializes with `ElurBoxDrawable` + OS state lists.
- **Shorthands expanded in the reconciler** (ADR-0127): `flex: N` → `flexGrow/flexShrink/flexBasis` — `StyleKey` keeps atomic keys and strict mode does not leak the shorthand.

### 4.6 Escape hatches — Implemented

- `renderPolicy: "auto" | "custom" | "native"` per component (§6.4).
- `Platform` constant injected by build for presentation values.
- `when(capability)` — conditionals per negotiated capability, not per platform name.
- Native modules for everything the vocabulary does not cover (§14).

### 4.7 The IR as a generation target — positioning (implemented, Appendix J)

The strategic consequence of P4 ("everything is data"): a **serializable + versioned + schema-validatable** IR is a natural target for machine-generated UI — by server (SDUI) or by models (agentic UI). Neither JSX nor Flutter's widget-trees offer that property as cleanly: both are authoring syntax compiled to code, not a data format with a contract.

**External, verifiable support**:

- **A2UI (Google, Nov-2025, Apache-2.0)**: open protocol for "agent-generated UI" with the **same design as Elur's IR** — declarative JSON messages (`createSurface`/`updateComponents`/`updateDataModel`), a closed component catalog that the client announces and renders with its native widgets, and the shared hard rule: **UI travels as data, never as executable code** (the agent→renderer trust boundary). The independent convergence validates the design: a versioned IR + closed vocabulary + native renderers is exactly what A2UI needs on the client side — Elur already has all three pieces.
- **Mass-production SDUI**: Airbnb Ghost Platform (shared schema web/iOS/Android), Lyft (Server-Driven UI after Server-Supplemented), Yelp CHAOS (8 unified clients), Airbnb Lona (**versioned** component spec in JSON — the same pattern as `IR_VERSION`). The industry already pays the cost of maintaining these formats per company; Elur has it as a platform contract.
- **What exists vs. what is missing**: the IR, the closed vocabulary, version validation and the renderers are implemented and certified (TCK). **Layer 8 already exists too**: transport + gateway + cache policy are implemented and verified on-device (Appendix J) — and the `A2UI→envelope` lane exists as a real adapter over the same pipeline, not as new architecture.

It is not a promise: the cycle "agent/server emits → signed envelope → native renderer" runs verified end-to-end; what remains open is publishing the standard to a third party (see [`TCK-CONFORMANCE.md`](TCK-CONFORMANCE.md) and [`EVIDENCE-AND-POSITIONING.md`](EVIDENCE-AND-POSITIONING.md)).

### 4.8 Example: Counter (generated IR)

```ts
const count = signal(0);
const inc = () => { count.value = count.value + 1; };

const Counter = () => ui`
  <column gap={12} padding={16}>
    <text as="h1">Counter: ${count.value}</text>
    <button @press=${inc}>+</button>
  </column>
`;
```

The parser produces serializable IR with inline bindings (kind `signal`/`computed`/`template`), handler references by name, and props/style with only what is declared (never `undefined` fields). Full spec in Appendix D.

## 5. Reactivity, ownership and transactions (Layer 1)

### 5.1 The signals model — Implemented, parity verified

The reactive runtime is the DOM-free core (`@elurjs/core`): `signal`, `computed`, `effect`, `batch`, `untracked`. No VDOM: a signal change directly emits the ops of the affected nodes — **O(affected), not O(tree)**. Measured: 1–2 ops per signal change; 169 ops across 109 stress interactions.

```ts
const count = signal(0);
const double = computed(() => count.value * 2);

effect(() => {
  // runs synchronously when registered, then on every dependency change
  title.value = `Total: ${double.value}`;
});

batch(() => {           // a single flush even if N signals mutate
  a.value = 1;
  b.value = 2;
});
```

Contracts verified on QuickJS-ng, Hermes and V8 (<!-- docgen:parity-runs -->undefined/undefined<!-- /docgen:parity-runs --> parity lanes):

- `effect()` executes synchronously on registration — the foundation of the transactional model (§5.2).
- `batch()` groups notifications; effects fire only once.
- Signals are the only reactivity that crosses to plugins: plugins never receive signals, they receive resolved values — reactivity dies in the reconciler.

### 5.2 Transactional model: render pass vs update pass — Implemented (ADR-0002)

The Display List operates under two phases with distinct contracts; their absence produced three of the four structural bugs of Phase 0.5.

- **Render pass (transactional)**: during initial construction, effects register but do NOT flush. The entire tree (`create-node`, `update-style`, `insert-child`, `attach-event`) is emitted as a single frame. No update op can interleave.
- **Update pass**: once the render is finished, every signal change emits accumulated ops that cross the bridge once per frame (`__elurFlush()` at frame boundary).
- **Emit ≠ flush**: flush control is the exclusive responsibility of the reconciler, never of the effect. Validated: initial render = 1 flush with 31 ops (1 JNI crossing).

### 5.3 Detach vs destroy — Implemented (ADR-0002)

The Display List explicitly distinguishes:

- `remove-child` (opcode 6) = **detach**: the node and its state survive; a later `insert-child` re-attaches it. The basis of show/hide and list recycling.
- `delete-node` (opcode 8) = **destroy**: the node and its resources are freed; re-inserting requires a new `create-node`. When processing `delete-node`, **all** auxiliary indices are cleaned, including inverse ones (`yogaToNodeId`) — a rule derived from a real leak, verified: 2 rounds of 10K interactions with real creation/destruction → stable baseline.

No emitter can create a node that already exists; no backend can assume `remove-child` frees.

### 5.4 Ownership and resources — Implemented

- Every native handle (host objects, CESM regions, worklet runners, animation handles) belongs to a scope; `dispose`/`release` frees deterministically.
- Full teardown (`unmount`, `session_reset`, `release-all`) is implemented and covered by lifecycle tests.
- Structured concurrency in measurement: commands with declared `timeoutMs` the host rejects with `timeout`; full structured cancellation (AbortSignal propagated to commands) is **deferred with trigger** — noted in `docs/PENDIENTES.md`.

## 6. Reconciliation, identity and recycling

### 6.1 The single Reconciler — Implemented (ADR-0003)

`src/reconciler/` is the single TypeScript source: it walks the IR, subscribes bindings to signals and emits Display List ops. Web imports it directly; native hosts (Android, Linux and Windows) bundle it via `gen-bundle.mjs` (`esbuild` + linking of `@elurjs/core/*` subpaths to `globalThis`, ADR-0195/0224). Backends are pure op applicators — porting to a new platform = implementing the ~24 opcode applicators, never re-implementing reactivity.

Rules:

1. One reconciler for all backends — reconciliation bugs get fixed once.
2. The Reconciler is DOM-free — it runs on QuickJS-ng, Hermes and V8 unmodified (parity verified).
3. The Reconciler's tree is the single source of truth for child order; the OS view tree is a derived mirror.
4. Positions computed by Yoga are applied **inside** the OS layout system (margins/layout frames), never as visual translations — `translationX/Y` survives `layout()` but desynchronizes from the rect Yoga recomputes on the next pass: the displacement would still apply over a box that no longer means the same thing. The declared exception is host-driven post-layout adjustment — `sticky` (ADR-0150) and `transform` (ADR-0038) are deliberate *visual* translations over correct rects, not layout positions.
5. The Reconciler knows no platforms — it only emits ops.

### 6.2 Keyed diff — Implemented

Keyed lists with `keyFn` + `renderItem` template. The diff uses relative indices and LIS for permutations: add/remove/shuffle with minimal ops over 1000 items (52 vitest tests + parity).

**Incident U02 closed with permanent gate** (audit): native reorder emitted invalid indices (73/300 stress permutations in wrong order, 2025-09). Fixed with `set-list-template`/`list-splice`/`list-move`/`reset-node` (ADR-0054/0057/0060/0062) and **permanent verification**: `tests/unit/test-native-list.test.ts` runs 500 seeded LCG permutations (same corpus on all 3 engines) and `tests/bench/bench.js` applies every emitted op to a shadow of the model order — divergence → `BENCH-FAIL`, the run produces no sample. It is not open debt: it is a gate that runs on every CI.

### 6.3 Recycling — Implemented

- **Web**: keyed diff over real DOM.
- **Android native**: two paths — (a) OS views for normal nodes, with pooling; (b) `ElurListView` with RecyclerView for host-side native lists: row template declared once (`set-list-template`, opcode 18), data as `{key, fields}` (`set-list-items`/`list-splice`/`list-update`/`list-move`, opcodes 19–22), `reset-node` (opcode 23) resets ephemeral state on pool rebind.
- Measured virtualization: 21 views maximum for 1000 logical items; 0.02% jank on real ARM.

### 6.4 The render policy dial — Implemented

Each component declares `renderPolicy`:

| Policy | Behavior |
| --- | --- |
| `auto` (default) | The backend decides: OS views for components with critical native integration (input, scroll, lists); the rest by the most efficient path. Logs the reason for the choice. |
| `custom` | Forces the custom renderer (Skia path): maximum visual consistency and pixel parity. **Status**: `canvas` with `renderPolicy:"custom"` paints via raster `libelur-skia.so` (ADR-0123) — flat-pool JNI of the complete draw-list, `skia` capability by presence, degradation to views with warn; verified pixel-equivalent on-device. The whole-tree Skia renderer still does not exist — promotion requires the Skia promotion gate — see [`EVIDENCE-AND-POSITIONING.md`](EVIDENCE-AND-POSITIONING.md). |
| `native` | Forces OS view: maximum integration (autofill, IME, accessibility, platform a11y). |

The dial applies to all nodes; `custom` never means "the JS path" — that is the internal fallback of `auto`/`native`.

**`canvas` vocabulary (`CanvasCmd`, ADR-0020)**: the `canvas` element receives a serializable command list via `update-props` (JSON — no ABI change required) with 1:1 replay on `CanvasRenderingContext2D` (web), `android.graphics.Canvas` (views) and Skia (opt-in). Contract: every command carries its paint (`fill`/`stroke`/`lineWidth`) — no ambient state between commands, deterministic replay; `save`/`restore` and transforms do mutate the context (they are the way to compose transformations without exposing matrices):

`clear` (background) · `rect` (+`radius`) · `circle` · `line` · `path` (`d` = SVG path data) · `text` (+`font`/`align`) · `save`/`restore` · `translate` · `rotate` (degrees) · `scale`.

### 6.5 Platform views as composition — Implemented

`platform-view` nodes are IR nodes created only via a module's `definePlatformView` (rule: the IR does not grow with the ecosystem — the Layer 0 vocabulary stays closed). The backend resolves the view via `NativeRegistry.getViewFactory(module, view)`; backends do not know plugins.

Per-frame props rules: zero loose messages; only props that changed (the diff happens in JS); serializable props (no functions — that is what Host Objects are for); guaranteed order within the frame.

**Composition restrictions** (when coexisting with the custom renderer): no rotations or skew over OS views, no non-rectangular clip, simple z-order always above their region's surface, full opacity over Skia content. They cover virtually all real uses.

## 7. Host protocol: Display List, transport, events and capabilities

### 7.1 The Display List — Implemented (DL_ABI_VERSION 11)

The Display List is the batch of UI mutation commands that accumulates during a frame and crosses the bridge once. It is imperative, ephemeral and backend-agnostic — the "HOW" versus the declarative "WHAT" of the IR.

**Binary format** (default since ADR-0008; JSON remains only as debug/tooling format):

```text
header:  magic 'EL'(2) + abiVersion(1) + flags(1) + i32 frame + i32 opCount  = 12 bytes
ops:     each op = u8 opcode + payload per opcode
strings: str16 (u16 len + UTF-8 bytes)
props:   str16 key + u8 tag + typed payload
```

The decoder rejects `abiVersion` mismatch — fail-loud, never optimistic parsing. Results measured in v4.1 and still current: native parse 16–50× faster than `JSONObject`; ~46% smaller than JSON; 200 ops in 4.8 ms.

**ABI 10 (ADR-0120)** — the pipeline migrated to logical units end to end: viewport and rects travel in logical dp/pt, `YGConfigSetPointScaleFactor(ρ)` rounds absolute edges to the pixel grid inside Yoga, and `applyLayout` converts once in the host. It eliminates style-by-style double rounding and the px vs dp divergence across platforms. Verified on-device (API 35, ρ=2.625): every emitted coordinate is an exact multiple of 1/ρ. <!-- docgen:skip -->

**Ops vocabulary (ABI 11)** — 24 opcodes in six families: tree (1–8: create, text, typed style, JSON props, insert/remove/move child with `index` = paint order, destroy), events (9–10: `attach-event` with discrete/continuous class and context payload), navigation (11–13: `nav-*` with `transition` and authoritative stack state), surfaces (14–16 platform views, 17 `layout` — host-internal: produced by its layout engine, JS never emits it), native list (18–23, scope `component`) and semantics (24). The table with each op's exact payload and its ADR is generated from `WIRE_OPS` in Appendix E.2 — there is no other copy.

**Vocabulary admission rule (ADR-0145, v5.3)** — the growth of per-component ops is bounded by contract, not by convention. Every `WIRE_OPS` entry declares admission metadata in the schema itself (`src/transport/wireSchema.ts`, canonical source): provenance `adr`, `scope` (`core` | `component`) and mandatory `justification` for component-scope ones. The 6 ops dedicated to native list/pool (18–23) are `scope:"component"` with explicit justification; the rest are `core`. `cli/gen-wire-codec.mjs` validates the metadata before emitting — a new op without resolvable ADR, without justification or outside the closed set of component-ops breaks codegen (and with it `gen:all`/CI); the metadata belongs to the schema, it does not travel on the wire (byte-identical, no ABI bump). The norm: per-node configuration travels through the generic channels (`update-props` JSON, `update-style`, `update-semantics`, `platform-view`, `layout` delegates, worklets); a dedicated op is only justified when the host must act structurally (child order, pooling, view-holding, navigation).

### 7.2 Frame-boundary batching — Implemented

The flush happens at the frame boundary, not at the event. Backend contract (runtime- and target-agnostic): `scheduleFrame()` registers the next frame's callback; `flushPending()` calls `__elurFlush()` and applies the ops; `notifyHandlerCalled()` marks pending and schedules the frame. Mapping: Android = `Choreographer.postFrameCallback`; Web = `requestAnimationFrame`.

Evidence: 3 consecutive keystrokes → 1 flush with 6 ops in 146 bytes. Hard rule: the transport is replaceable; the ops contract is not.

**Incident U09 closed** (ADR-0064): the overflow escape at 8192 ops was a back door over the backpressure — `emit()` published even when the consumer was stopped. Today `flush()` is the only admission gate (frame, native pull, `resume()` and acks converge there), `MAX_IN_FLIGHT = 4` unconfirmed commits defer without losing work, and `HARD_PENDING = 65536` is a hard bound with explicit failure (`overflowFailed++` + session to `closing`). `list-update` coalescible per `(id,key)` latest-wins.

### 7.3 Transport — Implemented

- **Binary over JNI** is the mobile default (encoder in `src/transport/`, Kotlin decoders in `targets/android` for both engines).
- **UTF-8 encoding in JS** without `TextEncoder` (forbidden in embedded): implemented manually; measured 3.6× slower than `JSON.stringify` in the worst case — accepted; the native encoder via Host Object remains a deferred optimization (binary transport is already sufficient at the measured scale).
- **Binary payload codec** (ADR-0106): opt-in per capability `elur.binary-codec`. LE payload with 7 tags (full IEEE-754: NaN, ±∞, ±0, subnormals — no `DataView`) traveling through an on-demand CESM ring created with the `cesm.create` ctl; `{$bin, len}` marker in the commands channel; request-scoped replies. Kotlin mirror `BinaryCodec.kt`. 23 parity asserts.
- **Schema-generated wire codecs** (ADR-0119): `src/transport/wireSchema.ts` is the canonical op→fields table; the TS encoder interprets it at runtime and `cli/gen-wire-codec.mjs` compiles `dlOps.inc` (shared C++ emit for the qjs/jsi encoders) + `DlOpsDecode.kt` (decoder readers). Verified byte-exact: vitest corpus + `DlDecoderTest` JVM + `ENC-PARITY PASS` 1006B/30ops on QuickJS and Hermes on-device. Encoders are no longer hand-written per consumer.
- **Wire corpus**: `tests/wire/` + `gen-wire-corpus.mjs` freeze byte-exact vectors per ABI — 24/24 cases verified byte by byte on both engines. Property tests with fast-check (arbitraries derived from the `wireSchema` itself, mirror decoder) detected a silent `str16`/navState overflow — now fail-fast in all 3 encoders.

### 7.4 Event channel and module commands

The bridge multiplexes over the same transport: Display List ops (unidirectional JS→host), events (host→JS: the host calls `__elurCallHandler(name)` or `__elurCallHandlerWithString(name, payload)` with the §4.4 envelope or a reserved `__elur_*` channel), and the module control channel `__elur_module_ctl` (`hello` handshake, `invoke`, `subscribe`/`unsubscribe`, `release-all`, `session_reset`, `cesm.create`; replies via `__elur_module_result`, events via `__elur_module_event`). The complete surface — methods, channels, globals and ordering/environment obligations — is Appendix I, generated from `hostAbi.ts`; the module protocol is Appendix F.

### 7.5 Cross-contract compatibility policy — Implemented

Versioned contracts resolve their bundle↔host combination explicitly — never silent degradation:

| Combination | Rule |
| --- | --- |
| `IR_VERSION` bundle ≠ host | Strict rejection at mount — the IR is data; a host that does not understand a field would misinterpret it. |
| `DL_ABI_VERSION` ops vs decoder | The decoder validates the blob header; unknown opcode = protocol error (fail-fast in all 3 encoders), not skip. |
| `def.abiVersion` ≠ `hello.moduleAbi` | Explicit error at mount (`NATIVE_ABI_VERSION` 7) — the module declares the ABI it was compiled against. |
| New bundle + old host | Fails at the first contract that differs — the same rules apply in both directions. |
| Capability not announced by the host | The feature simply does not exist: the app detects it via `hello.capabilities` / `unavailable` sentinel — it is never assumed. |
| Unknown semantic op (`SEMANTICS_VERSION` 3) | The host applies the subset it knows — semantics is additive by design. |
| `STATE_SNAPSHOT_VERSION`/`NAV_STATE_VERSION` outside `[MIN, CURRENT]` | Snapshot/payload discarded **with a log** and cold boot (ADR-0151): restorable window — newer v = downgrade, v < MIN = unreadable format; an OTA update that kills the process no longer loses state silently. |

General rule: **contract version = mandatory bump + ADR**; host and bundle upgrades are independent but the first to detect the mismatch reports it. For snapshots the rule is refined (ADR-0151): **additive** fields travel without a bump (readers tolerate the field in both directions); the bump marks breakage and sets the new restorable `MIN` floor.

## 8. Interaction protocols: lists, text/IME, gestures and focus

### 8.1 Lists and viewport — Implemented (ADR-0054/0057)

Two mechanisms coexist, chosen by the backend per policy:

- **Reconciled list** (JS-side): normal IR nodes inside `scroll-view`/`list` — keyed diff, backend's own virtualization.
- **Host-side native list** (`ElurListView` → RecyclerView): the row template is declared as IR (`set-list-template`) once; data flows as `{key, fields}` records (`set-list-items`, `list-splice`, `list-update`, `list-move`); row events enter with `data.key` merged into the envelope (the attach declares the item's `{"key"}`); `reset-node` cleans ephemeral state on pool rebind.

Evidence: 1000 items, 20–29 visible, 300 offsets, 5400 frames measured; scroll 0.02% jank, P99 14–21 ms.

**Yoga per view-holder** (ADR-0121): `ElurListView`'s internal mini-flex was eliminated — each holder carries its own Yoga tree sharing `g_config` (logical units + PointScaleFactor), `YogaRowScope` positions by rects and leaves measure via `ElurRowYoga.measureRowNode` in marked context (UI thread). In-row `TextView` measurement uses the same `lineCount × lineHeight × textSize` math as the off-UI path (ADR-0140). On-device (Pixel_7): exact geometry, recycling, 56 fps with 600 items.

**`ui` templates for rows** (ADR-0138): `repeat({template})` declares the row as `ui` instead of flat fields — `row.*` marks bindable subnodes (`kind:"field"`) and the template materializes as `set-list-template`. The app writes the row like any other UI fragment.

### 8.2 Text input and IME composition — Implemented (ADR-0109)

Editable state belongs to the host (rule 9). The protocol `src/backends/textInputProtocol.ts` (DOM-free, same file for both backends) defines:

- `composition {phase: start|update|end, text}` event of the event vocabulary (introduced in EVENT_CONTRACT_VERSION 2): `start` opens the provisional span, `update` refreshes it, `end` commits it. <!-- docgen:skip -->
- **Programmatic write deferral**: during `start..end`, JS-originated writes of `value`/`selection` are deferred — the host does not clobber the in-flight IME composition. Web uses `InputEvent.isComposing`; Android uses `SPAN_COMPOSING` + shared watcher.
- `input {text, composing}` always reports whether the text is provisional — the app decides.
- Measured bidirectional flow: native → JS → native in 0.4–1.0 ms per keystroke; verified with real IME on device.

### 8.3 Gestures — Implemented

`src/animations/gestureWorklets.ts`: gesture worklets bound to nodes (`uiGestureAdd`/`uiGestureDrop`), `swipeDismiss(opts)` for drag dismissal, and continuous events eligible for consumption on the UI thread without crossing to the JS thread. Android native back gesture verified on physical device (predictive back + edge swipe); `attachSwipeBack` provides the edge gesture in web SPA (pointer events over the shell, with parallax of the detached screen — ADR-0013); on Linux the same contract is executed by `GtkGestureDrag` on the shell with synchronous preview (ADR-0013 §6). Pan/pinch: complete wiring on all four backends (web pointer events, Android `ScaleGestureDetector`, Linux `GtkGestureDrag`/zoom, Windows `ManipulationDelta`+`ManipulationDelta.Scale`); synthetic measurement is limited on Windows — `mouse_event`/`SendInput` does not materialize `PointerMoved`/`ManipulationDelta` on the XAML island (TCK-EV-PAN, declared gap — ADR-0220) — verifying the real gesture requires touch hardware.

### 8.4 Focus — Implemented with limits

Focus/blur as vocabulary events with envelope; native focus integrated in text-input and navigation (DPAD verified on device); declarative focus restoration per entry after remount and on pop-back (ADR-0149). **Deferred**: focus traps (containment in dialogs/overlays) — registered in `docs/PENDIENTES.md`.

## 9. Layout, text and adaptive environment (Layer 5)

### 9.1 Unified Layout C-ABI & Taffy 0.14 — Implemented (ADR-0239)

Portable layout is resolved behind an **engine-agnostic C-ABI** (`native/layout/elur_layout.h`) backed by **Taffy 0.14** (`native/layout-taffy/`, Rust `staticlib`/`cdylib` + `wasm32-unknown-unknown`). Meta Yoga 3.2.1 (`native/yoga/`, ADR-0110) remains in the repository strictly as a temporary fallback excluded from default builds and published npm bundles (`!native/yoga` in `package.json`).

- **Engine-agnostic contract**: `native/layout/elur_layout.h` exposes opaque `ElurLayoutTree*` / `ElurLayoutNode` handles, style setters/resetters (`Flexbox L1` + `CSS Grid` + `Block` + `RTL` + logical edges + `overflow`), transparent `display:contents` hoisting, leaf `ElurMeasureFn`/`ElurBaselineFn` hooks, `PointScaleFactor`, and capability introspection (`elur_layout_engine_name() == "taffy"`, `elur_layout_has_capability("flex"|"grid"|"block"|"rtl")`).
- **Three native hosts migrated**: Linux GTK4 (`targets/linux`), Android JNI QuickJS + Hermes V1 (`targets/android`), and Windows WinUI 3 (`targets/windows`) all link `libelur_layout_taffy` through `elur_layout.h` with zero Yoga headers.
- **L1 & W3C CSS Grid defaults**: `display: "flex"` keeps the exact L1 defaults (`flexDirection: column`, `flexShrink: 0`, `alignContent: flex-start`, `boxSizing: border-box`, L1 `aspectRatio` rule — verified 31/31 against legacy C++ Yoga within 0.5 pt); `display: "grid"` uses W3C CSS Grid defaults (`alignContent: normal`) for pixel-exact parity with Chromium/Safari/Firefox.
- **`PointScaleFactor(ρ)`** (ADR-0120): the pipeline stays in logical units end to end, with pixel-grid snapping inside `ElurLayoutTree`.

### 9.2 L1 + CSS Grid layout profile and dual oracle — Implemented, verified (ADR-0107/0127/0144/0239)

The portable contract is the **L1 Flexbox profile + CSS Grid Level 1** (`subgrid` from Level 2 is not yet implemented by Taffy 0.14 and is rejected fail-loud), certified against two oracles:

- **Native & WASM oracle (`layout_oracle`)**: `native/layout-taffy/` produces both the native CLI binary (`layout_oracle`, ~675 KB) and the zero-WASI WebAssembly oracle (`layout_oracle.wasm`, **~422 KB**, ~7× smaller than the legacy Yoga WASI build; backward-compatible aliases `yoga_oracle` / `yoga_oracle.wasm` preserved). Both share the exact same Taffy engine that runs in Android, Linux and Windows (`cli/layout-oracle.mjs` verifies 0.00 px CLI↔WASM drift).
- **Chromium oracle** (ADR-0144): `cli/layout-oracle-web.mjs` executes every case as real CSS Flexbox / CSS Grid in Chromium and compares against `expect`. Legitimate Flexbox L1↔CSS divergences live documented in `tests/layout/corpus/web-divergences.json`; a new divergence breaks CI. Status: **36 ok, 6 documented Flexbox L1 divergences, 0 fail** — all **7/7 CSS Grid cases match Chromium with 0 divergences**.
- **Divergence budget** (ADR-0146, v5.3): web↔native divergences live in three sources — the geometric corpus (`web-divergences.json`), the capability matrices (`PROPS_CAPABILITY`/`EVENTS_CAPABILITY`, `divergence` field in `approx`/`no` entries) and the `structural` section of `tests/divergences/manifest.json`. Each carries a `{class, adr, note}` record with class `normative` | `approximation` | `accepted-bug`. `cli/check-divergences.mjs` counts them by class and fails in CI (`core`) if the manifest budget is exceeded — <!-- docgen:divergence-budget -->approximation: 55 frozen, accepted-bug: 0, normative uncapped<!-- /docgen:divergence-budget --> (budget bumps are recorded in the manifest's `_doc`: ADR-0196, 0204, 0216, 0220); `--report` runs in android-parity nightly. Current count: <!-- docgen:divergences -->62 divergences: 7 normative, 55 approximations, 0 accepted bugs (sources: 6 geometric + 50 capability + 6 structural)<!-- /docgen:divergences -->. Raising the budget requires editing the manifest in the same PR — a trail in the diff.
- **The web backend applies L1 + CSS Grid** (ADR-0127/0239): `ELUR_BASE_CSS` injected by SSR/SPA/hydration (UA reset, `min-width/height:0`, `box-sizing:border-box`, `border:0 solid`, placeholder, focus, `color-scheme`); grid line keys (`gridColumn`, `gridRow`, `gridColumnStart/End`, `gridRowStart/End`) are emitted unitless in both Web DOM and SSR.
- **Corpus**: `tests/layout/corpus/` — **38 cases** (31 L1 Flexbox/RTL/aspectRatio/contents/static + 7 CSS Grid `css-grid.json`: `repeat()`, `fr`, `minmax()`, `auto-fit`, spans, negative lines, `justifyItems`/`justifySelf`, `alignContent`, RTL, `display:contents`) with 0.5 pt tolerance.
- **Result**: **38/38 on Taffy** (0.00 px CLI↔WASM drift) + **31/31 differential parity vs legacy C++ Yoga 3.2.1** + **36 ok / 0 fail on real Chromium**.
- **Documented normative divergence**: Elur pins `flexShrink = 0` by default on flex items (CSS says 1) — explicit decision, not a bug.

### 9.3 Adopted layout capabilities — Implemented (ADR-0118/0120/0239)

- **Flexbox L1 & logical properties**: `alignContent`, `aspectRatio`, `boxSizing`, `direction` (real RTL), `position:static`, `display:contents`, Inline/Block logical edges in padding/margin/inset, `border*Width` per edge, and baseline callback (`ElurBaselineFn`).
- **CSS Grid Level 1 (ADR-0239)**: `display: "grid" | "block"`, `gridTemplateColumns`, `gridTemplateRows`, `gridAutoColumns`, `gridAutoRows`, `gridAutoFlow`, `gridColumn`, `gridRow`, `gridColumnStart`, `gridColumnEnd`, `gridRowStart`, `gridRowEnd`, `justifyItems`, `justifySelf` — validated in `src/ir/schema.ts` (rejecting Level 2 `subgrid`/`masonry` fail-loud), exported in `spec/catalog.v1.json`, rendered natively in Web/SSR/Linux/Android/Windows and verified by `layout_oracle` CLI/WASM.
- **`PointScaleFactor`** (ADR-0120): full pipeline in logical units — viewport ÷density, unscaled styles, `elur_layout_tree_set_scale(ρ)` rounds edges to the pixel grid, `layout` op travels logical, `applyLayout` converts.

### 9.4 Outside the L1/Grid profile — delegates implemented, the rest honest

**Per-subtree layout delegate** (ADR-0122): the `layout` prop (StyleKey, travels via `update-style` — the tree is JsThread-confined) marks a node; the delegate runs post-pass — `customMeasure` sets auto dims and `customLayout` replaces the direct children's rects via `g_customRects`. `layoutParams` is a portable prop (web explicitly ignores it). Built-in delegates:

- **`masonry`** (reference, greedy per column): on-device — 487px columns+gap21, auto box = tallest column, tail below the box.
- **`grid`** (legacy delegate `columns`/`gap`, superseded for general 2D layouts by native `display: "grid"` in Taffy — ADR-0239).

**Deferred/excluded**: `inline` remains outside the **box** model — style spans already exist as the `spans` prop on text (ADR-0147, §9.5), but mixed inline content (chips/images inside the paragraph flow) requires a text engine with line-breaking (Skia Paragraph or TextLayout) and is deferred. `flow` is covered by `wrap` + delegates. `sticky` was implemented in v5.4 as an `update-props` prop (ADR-0150): it turned out to be post-layout visual adjustment — like `transform`, it moves no siblings and Yoga needs no scroll offset knowledge — web applies native `position:sticky` and Android translates the child per scroll tick with clamp to its containing block.

### 9.5 Text and measurement — Implemented, parity verified

- Text measurement via Yoga measure function: the host measures with real platform metrics (`TEXT_MEASURE_KEYS` in the renderer; web uses DOM measurement).
- **Off-UI-thread measurement** (ADR-0116): `TextView`/`Button` leaves are measured on the JsThread with `PrecomputedTextCompat` + `StaticLayout` — `EditText`, image and controls stay on the UI latch. On-device: 34/39 off-UI measurements, 0 timeouts.
- **Unitless `lineHeight` = exact CSS box** (ADR-0140): `setLineSpacing(0, N)` multiplied natural font metrics (~1.16–1.35em) — not equivalent to CSS `line-height:N` (= exact `N × fontSize`). The host stores the declared `lh` per view (`R.id.elur_line_height`), applies `setLineSpacing(lh × textSize, 0)` + `includeFontPadding=false`, and measurement with declared `lh` returns `lineCount × lh × textSize` + padding (the `StaticLayout` still resolves wraps and widths — its last-line extent never equals `N × fontSize`). `measureKey` includes spacing/padding; `EditText` enters the off-UI path; `ElurFontScale` re-resolves the px after config change. The same math runs in `measureRowNode` for `TextView` inside list rows. Result in Mareas: dominant typographic divergence eliminated (121 → 0 divergent after the per-node-class tolerance, see the evidence document).
- **Font registration** (ADR-0135): `elur.app.json` `fonts[]` (+ fonts declared by plugins) → `assets/fonts/` + `fonts.json` + `ElurFontRegistry` on Android (per-view stack: family × weight × italic); web serves `/_elur/fonts/` with `@font-face` in SSR. Mareas registers DejaVu Serif/Mono on both targets — same TTF, same metrics: a requirement of typographic parity.
- **`spans` — inline rich text** (ADR-0147, v5.3): serializable prop on `text` nodes with UTF-16 ranges `{start, end, style, href}` — overlap only by nesting (the DOM cannot express partially overlapping ranges); `style` is a typographic subset (`TEXT_SPAN_STYLE_KEYS`). It travels via `update-props` (no ABI or IR change — additive prop, precedent `stateStyle`/`href`). The reconciler validates the shape (`validateTextSpans`, all-or-nothing with warn) and backends clamp to the current text (a binding can be shorter than the ranges). Web materializes inline `<span>`/`<a>`; SSR serializes the same tree via shared `spanTree` (hydration without markup divergence); Android applies `SpannableStringBuilder` (`StyleSpan`/`AbsoluteSizeSpan`/`TypefaceSpan` via `ElurFontRegistry`/`SpanLetterSpacing`/`ClickableSpan` → internal `__elur_span_href` handler with the internal/external split of ADR-0133). Off-UI measurement does not change path — `PrecomputedTextCompat` accepts `Spanned` and `measureKey` includes the spans' identity. `text-input`/`EditText` ignores the prop (conflict with IME composition). **Declared limit (phase 2, deferred)**: mixed inline content — chips/images inside the flow — and full shaping per `custom` surface remain out; the planned design is a leaf measured by text engine via `measureLeaf`, not a rects delegate.
- Normative workaround (in force since 2.0.1, verified on 3.2.1): `flexGrow` on nodes with measure function does not expand — wrap the text in a container with `flexGrow: 1`.
- Custom fonts, RTL and font scale verified on device.
- `yoga.dirty()` is forbidden (aborts SIGABRT with nodes without prior layout — `calculateLayout` recomputes the whole tree; incremental O(changed) sync works without it).

### 9.6 Adaptive environment, theme and i18n — Implemented (ADR-0132/0134/0136)

- **Density**: pipeline in logical units with `PointScaleFactor` (ADR-0120) — JS works in dp/pt and the engine resolves the pixel grid.
- **`createTheme` + `systemColorScheme`** (ADR-0132): typed tokens per signals (`theme.tokens.color.*` = `Signal<string>`), `system`/explicit light/dark modes, `persist` over the ambient kv store. Web: `matchMedia("(prefers-color-scheme)")` feeds the system scheme; Android: `uiMode` + `__elur_scheme` re-seed on config change. SSR resolves the scheme per request via cookie/`Sec-CH-Prefers-Color-Scheme` and publishes `data-elur-scheme` on `<html>` — no theme flash (ADR-0142, §13).
- **`persisted()`** (ADR-0134): `signal` backed by the ambient kv — writes under subscription, hydrates when the module resolves; zero manual wiring in the app.
- **`clock()`** (ADR-0134): lazy clock signal — arms the `setInterval` on subscription and disarms it when subscribers run out; SSR disposes it with the reconciler. Embedded timers (`setTimer`/`__elur_timer`) pause on `suspended` and cancel on `close`.
- **i18n with zones/DST** (ADR-0136): `DateOpts.zone` with transition table **generated from the IANA database TZif** (`cli/gen-zones.mjs` → `zones.gen.ts`, 2544 real transitions 1970→2100 with POSIX extension; `ZONE_TZDATA_VERSION` identifies the database used) — no longer hand-evaluated rules: pre-current-rule history is also exact; precedence `tzOffsetMinutes` > `zone` > host; `locale` and `hostInfo` are reactive signals — changing language/time re-renders only the dependent parts; `createI18nSync` for deterministic SSR.
- **Safe-area/insets** via viewport; RTL verified on device.
- **Wired environment signals** (ADR-0197): `viewport` (`{width, height, breakpoint, fontScale}` — fixed breakpoints `compact`<600/`medium`<840/`expanded`≥840), `windowInsets` (safe-area + keyboard `imeBottom`) and `reducedMotion` (a11y) are DOM-free signals in `src/runtime/environment.ts` that the host feeds on resize/rotation/setting change — the responsive model is *signal + Yoga*, not media queries; `Platform.select({android|linux|windows|web})` branches per OS. In SDUI/A2UI documents the viewport enters through the code bridge (`ref` signal/`updateDataModel` + `when`/`switch`) — the handshake `profile` carries no screen size, only platform/versions.

## 10. Motion and transitions (Layer 6)

### 10.1 Worklet architecture — Implemented (ADR-0087/0090)

Worklets run in **two runners**:

- **`MainThreadRunner`**: executes in the main JS context — always available.
- **`UIThreadRunner`**: second **QuickJS-ng context on Android's UI thread** — runs eligible worklets without crossing to the JS thread per frame.

```ts
const fade = worklet((p) => {
  'worklet';
  opacity.value = 1 - p;
  translateX.value = p * 120;
});
```

**Build-validated captures** (ADR-0090): worklets serialize to **validated specs** — capture is of serializable data + explicit compositor whitelist, not generic `fn.toString()` (that v4.1 model was replaced). `captureCheck.ts` emits dev warnings for non-serializable captures; ineligible worklets fall back to the `MainThreadRunner` automatically.

**Signal name registry** (`src/ir/signal-names.ts`): global WeakMap signal→name correlation that crosses bundles (the separately compiled worklet references the same signal as the template) — without it, a worklet's capture and the `ui` binding would diverge when minified.

**Host-driven worklet lanes** (ADR-0087): besides JS-initiated `animate`, the `UIThreadRunner` consumes specs with native drivers — `list.scrollFx` declares a worklet evaluated by the RecyclerView offset (`__scroll_<nodeId>` signal, without waking the JsThread) and `list.rowFx` is evaluated **synchronously inside `onBindViewHolder`**: the row is born already transformed, no waiting frame. The reconciler registers when mounting the node and removes it on destroy/recycle.

### 10.2 Animation API — Implemented

- `animate(wk, timing)` → `AnimationHandle` (cancel/pause).
- `withSpring(...)`: spring physics.
- `withSequence(...)` / `withRepeat(...)`: composition — two forms over the same contract (ADR-0089): `runner.sequence` serializes the ENTIRE sequence as a `kind:"seq"` spec (the segments advance in the UI context without hops to the JsThread) vs JS chaining by `finished`.
- `toWorkletSpec(wk, timing)`: serialization for transport to the UI runner.
- UI-thread binding: `uiBindAdd`/`uiBindDrop` (signals↔nodes in the compositor), `UI_STYLE_KEYS` (properties eligible for the UI thread: transform/opacity — those not requiring layout).
- `coalesceContinuous`: per-frame coalescing of continuous events for worklet consumption.

### 10.3 JS↔UI state synchronization — Implemented

UI worklets consume shared state via CESM (§14.6): the UIThreadRunner attaches CESM regions to read the latest value of signals/continuous events without per-frame messages. Lifecycle with tombstones: a disposed worklet never writes to dead signals; `session_reset` drains the runner.

### 10.4 Gestures and transitions — Implemented with limits

- Gestures: `uiGestureAdd`, `swipeDismiss` (§8.3).
- Navigation transitions: `TransitionSpec`/`TransitionCode` (`System`/`None`/`Custom`) on the Display List; swipe-back and predictive back verified on device.
- **Deferred** (ADR-0013 reserved): full custom screen transitions with worklets interpolating the back gesture — infrastructure present, screen feature not closed.
- **Web**: browser-native WAAPI for declarative animations (compositor-accelerated) — the DOM backend emits Web Animations API.

### 10.5 Performance target

Stable 60/120 fps in declarative animations without crossing the bridge per frame. **Honest note**: effective 120 Hz remained unverified — the test device rejected the high refresh rate request (recorded as pending evidence in the companion document).

## 11. Navigation, predictive back and restoration

### 11.1 Universal router — Implemented

`src/router/` is a DOM-free router with a single declarative route table and per-platform executors (GoRouter model):

- **Matching**: URL paths with params, guards, redirects; the same table resolves on the server for SSR (`resolveSSR` with real 302 redirect).
- **Navigation operations**: `nav-push`/`nav-pop`/`nav-replace` (opcodes 11–13, ADR-0012) travel over the Display List — navigation is tree mutation, not a separate channel. Validated in 6 Android modes (2 engines × 3 renderers) and on web with View Transitions.
- **File-based routes** (ADR-0133): `elur gen-routes` scans `app/` and generates `routes.gen.ts` — lazy imports per page (`import()`), `_layout` applied in nesting order, `generateStaticParams` on dynamic pages for SSG, `server-only` loaders excluded from the client bundle. `href` on a node navigates without a handler (`router`/`openUrl`); `kind:"tabs", chrome:"none"` declares shells without their own chrome. The composition root convention requires importing state before the mount so ambient `declareModule`s negotiate in time (lazy imports arrive post-negotiation — Mareas lesson).

```mermaid
flowchart LR
    APP["app/<br/>page.ts · _layout.ts · [id].ts · generateStaticParams"] --> GEN["elur gen-routes"]
    GEN --> ROUTES["routes.gen.ts<br/>lazy imports · nested layouts · shells"]
    ROUTES --> MOUNT["mountApp<br/>declareModule → negotiate → mount"]
    MOUNT --> NAV["href → router<br/>nav-push/pop over Display List"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    classDef build fill:#dae8fc,stroke:#6c8ebf,color:#1a1a1a
    class APP,MOUNT,NAV impl
    class GEN,ROUTES build
```

- **Abstract shells**: `ShellKind` declares `stack | tabs | drawer | split` in the IR vocabulary, but real materialization today covers **stack and tabs** (web → semantic `<nav>` + transition layering; Android → native views) — `drawer`/`split` are declared for forward-compatibility with no executor materializing them yet. On web the shell is `position:relative; overflow-x:clip` with corrected layering — incoming on top in push, outgoing on top in pop — and `screenRoot`/`scroll-view` defaults (`flexShrink:1`, `minHeight:0`): eliminates movement and the spurious scroll bar when navigating (ADR-0128).
- **Screen hosts and detached screens**: screens off the top are kept detached (live state, outside the visual tree) — the basis of tabs with persistent state.
- **Emergent deep linking**: a table with URL paths gives App Links/Universal Links 1:1 without extra configuration; on web the routes are URLs.
- **Browser history synchronization** (`WebHistoryAdapter`, Contract A): `popstate` → router intents — each entry carries monotonic `elurIdx` + `entryId` in `history.state`; pop navigates to the **real destination** (index delta → `goto`, covers forward and `go(n)`), not a blind pop. A vetoing guard → `revert()` does `history.go(-delta)` preserving state (pushState would lose it). Hydrate mode: commits → `replaceState` (the browser is already at the URL); scroll restoration via `history.state`. The web executor (`WebNavExecutor`) degrades `nav-*` to View Transitions when available.

Historical parity: router-core with full parity on V8/QuickJS-ng/Hermes (283 tests + 7,818 stress assertions in Phase 0; current lanes cover router in the <!-- docgen:parity-runs -->undefined/undefined<!-- /docgen:parity-runs --> suite).

### 11.2 Predictive back and system gestures — Implemented, verified on device

- Android predictive back and edge swipe verified on physical device (platform report). Linux implements the same gesture with `GtkGestureDrag` on the shell: 24 px edge zone, preview mounted synchronously under the top (no commit to the router), commit ≥33% of width or flick ~300 px/s, `canPop` veto reverted on the spot (ADR-0013 §6).
- `TransitionSpec` declares transition per navigation (`System`/`None`/`Custom`); `Custom` references by name a `TransitionDef` registered with `registerTransition` — DOM-free descriptor (incoming/outgoing keyframes + easing/duration) that the host interprets: WAAPI on web, `ViewPropertyAnimator` on Android, frame-clock on Linux; unknown name → `system` + warnOnce. The `def` travels over the binary lane as `str32` JSON of the spec (DL_ABI 11 — ADR-0165).
- `swipeDismiss` (§10.4) provides the gesture-dismiss worklet.

### 11.3 Navigation state and restoration — Implemented (NAV_STATE_VERSION 1)

Versioned `NavStatePayload` serializes the stack (entries ordered base→top with emitter's `navV` — the host does not interpret, only stores). After process death: stack restoration + app state (§3.3) + **scroll and focus per entry** — `scroll`/`focus` are additive snapshot fields: the `__elur_sct`/`__elur_foc` trackers write them during life and remount consumes them (`scrollTop` via update-props on scroll-view/list, `focused:true` via update-semantics — ADR-0148/0149); the ScreenHost additionally re-applies focus on re-attach in pop-back/tab-switch. Verified on device: kill → restore returns the correct screen with its state.

### 11.4 Boundary with `@elurjs/core` — Resolved (ADR-0091)

The universal router coexists with the legacy router of the web core; the boundary is defined by ADR-0091: the universal router is the path in Elur hosts; the legacy remains as compatibility of the standalone core package.

## 12. JavaScript engines and runtime (Layer 2)

### 12.1 Roles per engine — Implemented

| Context | Engine | Reason |
| --- | --- | --- |
| Mobile production (Android today; iOS specified) | **Hermes** | Precompiled bytecode (HBC 99), fast startup, init 1.47× vs source |
| Development, UI worklets, native desktop hosts | **QuickJS-ng** 0.17.0 (`60984dc`, ADR-0156) | ~1 MB, frictionless embedding, cheap context instantiation (worklets) |
| Web | Browser engine | V8/SpiderMonkey/JavaScriptCore; zero integration cost |
| Tooling/CLI | Node.js 20+ / Bun | Build (`esbuild`), codegen, `node:http` servers, tests (ADR-0224) |

Recorded decision: **there is no second Hermes runtime for worklets** — QuickJS-ng mini-contexts on the UI thread have cheap instantiation and refcounting without GC pauses in frame (dual Hermes evaluated and discarded on 2026-09-23).

### 12.2 Hermes and bytecode — Implemented (ADR-0016)

- **Pin as a pair**: `hermesc` (from npm `hermes-compiler`, tag `latest-v1` = Hermes 1.0.0) emits **HBC 99**; `libhermesvm.so` in `targets/android` is `hermes-android@260318099.0.2`. The runtime demands exact version match (BCProvider) — that is why the pin is of a pair, not a piece.
- **ES5 lowering**: `gen:es5` (Babel preset-env ie 11) over the bundles; `gen:hbc` (`hermesc -emit-binary -O`) produces the `.hbc` assets and `gen:qjsc` (`qjsc -b -C -s -s`, `BC_VERSION` 28 gate) the `.qjsc` — ADR-0157. `elur build --target android` emits `elurSignals.{hbc,qjsc}`/`elurApp.{hbc,qjsc}` — each engine evaluates them directly (`JS_ReadObject`+`JS_EvalFunction` in quickjs) with fallback to source JS only in dev.
- Measured (emulator): Hermes bytecode init 12.09 ms vs 17.80 ms QuickJS source (1.47×); eval of signals/reconciler/encoder up to 60–100× faster in bytecode than source parse.

- **DOM-free subpaths in embedded bundles** (ADR-0195): `elurSignals.js` exports the complete `@elurjs/core` surface needed in embedded engine (signals + component context + helpers), not a partial shim — app bundles (`gen-bundle.mjs`) externalize `@elurjs/*` against those subpaths, so the app inside QuickJS/Hermes sees the same API as on web. The prior audit caught the broken shim (signals only, no `_pushComponentContext`) and the fix is certified by parity lanes.
- Post-lowering semantics measured (45-probe corpus): TDZ does not throw, BigInt nonexistent — uniform on both engines.
- Microtasks: QuickJS requires `JS_ExecutePendingJob` after each `callHandler` (without draining, the router's Promises never resolve); Hermes requires a `setImmediate` polyfill (synchronous queue). Both implemented in the bridges.

### 12.3 Engine parity — Verified

`bun run test:parity` runs the same tests on real QuickJS-ng and Hermes: **<!-- docgen:parity-runs -->undefined/undefined<!-- /docgen:parity-runs --> runs, 0 fail** (<!-- docgen:parity-lanes -->62<!-- /docgen:parity-lanes --> files × 2 engines), including byte-exact wire-corpus 24/24, v3 events, binary codec 23 asserts, modules, router, reconciler, state and text.

The dev/prod divergence (QuickJS dev vs Hermes prod) is kept mandatory in CI per PR — the suite runs on both.

### 12.4 Replaceable engine — Partial, honest

The bridge contract does not depend on the engine (ADR-0004): the reconciler/runtime suite runs on both engines; the documented fallback (if Hermes cost disproportionately, production adopts the already-validated QuickJS-ng) remains in force. **Limit**: parity executes the source/ES5+HBC pair; execution of the real `.hbc` on device Hermes is verified by `assembleDebug` + on-device TCK, not by parity lane — noted.

## 13. Web: SPA/SSG/SSR, hydration and SEO

### 13.1 DOM backend — Implemented

`src/backends/web/` applies DisplayOps to real DOM — never canvas. The backend applies the full L1 profile (ADR-0127): `ELUR_BASE_CSS` injected by SSR/SPA/hydration, `flex` shorthand expanded, `content-visibility` only on `list` rows (ADR-0129). The web document materializes the full `<head>` — metadata, title, links, theme-color (ADR-0126); streaming SSR swaps the `data-elur-head` tags when the resolved chunk arrives (ADR-0137).

| Mode | Description | Typical use |
| --- | --- | --- |
| `spa` | Client rendering, minimal bundle | Post-login apps, dashboards |
| `ssg` | HTML generated at build — universal | Marketing, docs, blogs |
| `ssr` | HTML on server + `data-elur` hydration + streaming | Indexable content with interactivity |

### 13.2 SSR and hydration — Implemented, verified

- The same `ui` tree runs on the server, emits semantic HTML with `data-elur` markers, and the client **hydrates by subscribing signals without re-render** (spike E1: zero nodes recreated). Hydration negotiates ambient modules after route replay and respects `onReady` (ADR-0134).
- `resolveSSR()` resolves the same route table on the server with real 302 redirect.
- **Streaming SSR**: `loading.ts` declares boundaries; the shell goes out immediately and resolved chunks swap content + `data-elur-head` tags (late metadata updated).
- **Per-request color scheme** (ADR-0142): `handleSsrRequest({schemeCookie})` resolves cookie → `Sec-CH-Prefers-Color-Scheme` → default, calls `setSystemColorScheme` before rendering and emits `<html data-elur-scheme>`; responds `Accept-CH`/`Critical-CH`/`Vary`. On the client, `createTheme({cookie})` seeds from `document.cookie` and the web backend persists the choice — zero theme flash.

```mermaid
flowchart LR
    REQ["Request"] --> CK{"cookie<br/>schemeCookie"}
    CK -- "light/dark" --> SCO["scheme resolved"]
    CK -- absent --> CH{"Sec-CH-Prefers<br/>-Color-Scheme"}
    CH -- "light/dark" --> SCO
    CH -- absent --> DEF["def default"]
    SCO --> SET["setSystemColorScheme<br/>request-scoped"]
    DEF --> SET
    SET --> REN["SSR render<br/>&lt;html data-elur-scheme&gt;"]
    REN --> HDR["Accept-CH · Critical-CH · Vary"]
    REN --> CLI["client: cookie seeds createTheme<br/>→ sink persists the choice"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    class REQ,SET,REN,HDR,CLI,SCO,DEF impl
```

- Hydration rules derived from real bugs: strict MIME `text/javascript; charset=utf-8` for ES modules; inline `<script type="module">` with `export` creates no local variables — the client router is served as a separate file; the SPA endpoint returns the complete HTML of the `#app` container.
- SEO and accessibility are native to the architecture (semantic HTML + `as` + `SEMANTIC_PROPS` → aria), not plugins.

### 13.3 Universal SSG — Implemented (ADR-0137)

`buildUniversalStatic` + `generateStaticParams` (on dynamic pages, e.g. `app/puerto/[id].ts`) + `elur build --target web --ssg` emit the static site: `staticSite` serves document nav without a data endpoint, sitemap included, fonts and `public/` copied.

### 13.4 Self-contained SSR build and dev — Implemented (ADR-0141)

`elur build --target web --ssr` (via `cli/build-ssr.mjs`) emits an executable `dist/ssr/`: `server.js` (`node:http`, runnable with `node` or `bun`, routes and page modules pre-bundled with no route fs or `.ts` loader at runtime — ADR-0141/0224), `_elur/` with static assets, `elur.client.js` hydration bundle (target `browser`) and `fonts/`. Development peers (`vite`, `@vitejs/devtools`, `vitest`, `playwright`) stay external — the artifact does not drag them. `elur dev --target web --ssr` runs the same build in watch and restarts the server when sources change. Configuration is read from `elur.app.json` (`name`, `lang`, `schemeCookie`, `fonts`); `--app` accepts the entry.ts or the routes directory indistinctly, and `<appRoot>/head.ts` (convention) exports `headLinks`/`headScripts`/`htmlAttributes` that travel embedded into the server. Verified end-to-end in Mareas and under pure Node without Bun in `PATH`: `data-elur-scheme="dark"` served per request with cookie.

```mermaid
flowchart LR
    APPD["app/ · elur.app.json<br/>· head.ts · fonts/"] --> SCAN["scanRoutes + scanActions<br/>@elurjs/kit"]
    SCAN --> SGEN["server.gen.ts<br/>SCANNED + ACTIONS + embedded MODULES"]
    SGEN --> BLD["esbuild · platform node · splitting<br/>dev peers external"]
    BLD --> OUT["dist/ssr/<br/>server.js · _elur/client.js · fonts/ · public/"]
    OUT --> RUN["node server.js (or bun)<br/>node:http + static importer<br/>self-contained"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    classDef build fill:#dae8fc,stroke:#6c8ebf,color:#1a1a1a
    class APPD,OUT,RUN impl
    class SCAN,SGEN,BLD build
```

### 13.5 Declared web debt

- Islands/partial per-route hydration: evaluated, unimplemented — signal hydration already avoids re-render.
- Qwik-style resumability: evaluated, not adopted — listener serialization is covered by handlers by reference.

## 14. Native surfaces and extensions: platform views, native modules and CESM

This chapter covers the complete extensibility system: how an external library contributes commands, live objects, views and shared memory without touching the engine API or registering manually in the host.

### 14.1 Module contract — Implemented (NATIVE_ABI_VERSION 7)

```ts
import { defineNativeModule } from "@elurjs/universal";

export const LocationModule = defineNativeModule({
  name: "location",
  abiVersion: 7,            // == NATIVE_ABI_VERSION — mismatch = fail-loud
  version: "1.0.0",
  capabilities: ["elur.location"],
  permissions: [
    { id: "location", required: true,
      android: "android.permission.ACCESS_FINE_LOCATION",
      ios: "NSLocationWhenInUseUsageDescription" },
  ],
  commands: {
    getCurrentPosition: {
      input:  { accuracy: "'high'|'balanced'?" },
      output: { coords: "GeoPoint" },
      threading: "worker",     // declared queue: main|worker|any
      timeoutMs: 10000,        // the host rejects with `timeout`
    },
  },
  hostObjects: {
    watcher: {
      methods: { start: { input: {}, output: {} }, stop: {...} },
      props:   { active: "boolean" },
      events:  { position: { class: "continuous" } },
    },
  },
  platformViews: {
    map: { props: { center: "GeoPoint", zoom: "number?" },
           events: { move: { class: "continuous" } }, fallbackWeb: true },
  },
  events: { permissionResult: { class: "discrete" } },
  types: { GeoPoint: { lat: "number", lng: "number" } },   // named structs (ADR-0081)
});
```

**Type-string DSL**: `"number"`, `"string"`, `"boolean"`, `"number?"`, `"'a'|'b'"` (literal unions), `"TypeName"` (struct from the module's `types` → projected class/interface in codegen), undeclared idents = opaque reference (structureless JSON). `?` = optional/nullable depending on position.

**Contract principles**: explicit (no magic native imports), versioned (`abiVersion` per module), static-first (registration at build/early startup), capability-based (negotiable capabilities), Elur abstraction only (no plugin touches the engine API — everything goes through Layer 3).

**The three primitives** + two cross-cutting capabilities:

| Primitive | What it is | When to use it | Equivalent |
| --- | --- | --- | --- |
| Commands | Serializable async request/response calls | Punctual operations: `takePhoto`, `readFile`, `requestPermission` | Native Modules / MethodChannel |
| Host Objects | Live native objects without per-call serialization | Persistent or high-frequency state: sessions, watchers | JSI Host Objects / TurboModules |
| Platform Views | OS views embedded in the tree | Visual surface: map, camera, video | View Managers / Platform Views |
| Events (cross-cutting) | Declared emission with `discrete`/`continuous` class | Module notifications | — |
| CESM (cross-cutting) | Shared memory regions | High-frequency binary data (§14.6) | — |

**Contract error codes**: `permission_denied`, `unavailable`, `cancelled`, `timeout`, `unknown_command`, `internal`, `shared_memory_unavailable`, `shared_memory_handle_invalid`, `shared_memory_access_denied`.

### 14.2 Handshake and negotiation — Implemented

At mount, the host answers `hello` (§3.2) with `sessionId`, `platform`, `moduleAbi`, `capabilities`, `modules`. The app declares:

```ts
services: {
  modules: {
    required: [LocationModule],  // host doesn't prove it → mount fails (fail-loud)
    optional: [CameraModule],    // absent → sentinel that rejects with `unavailable`
  },
}
```

- **Fail-loud ABI mismatch**: `def.abiVersion !== hello.moduleAbi` → explicit error at mount, never silent degradation.
- **Auto-declaration by import** (ADR-0100): imported but unlisted modules enter as `optional` automatically — `mergeModuleDecls` merges without duplicating; `services.modules.required` remains as explicit override.
- **Unavailable sentinel**: `resolveModule("camera")` over an absent module returns a proxy that rejects all calls with `unavailable` + reason — the app can feature-detect without import try/catch.

### 14.3 Ambient resolution and RN-style consumption — Implemented (ADR-0099–0103)

The consumption model eliminates `app.*` and manual registration:

1. `npm install @elurjs/location` (or `bun add` / `elur plugin add` wrapping it) — the package brings DOM-free `src/` + `android/` with the host binding + generated `elur.plugin.json`.
2. `import { LocationModule } from "@elurjs/location"` in JS is **the entire installation**: the build's import scan detects the package, reads its manifest and declares it.
3. `elur build` generates **`ElurModuleRegistrar.kt`** (ADR-0103): class with `registerAll()` that instantiates each `bindings.android.class`; sourceSets + R8 keep rules generated so plugin classes survive minify.
4. **Permission merge** (ADR-0102): the def's complete `PermissionDecl`s travel in `elur.plugin.json`; the build materializes `<uses-permission>` in the AndroidManifest (and Info.plist keys when iOS exists) **without opening the TS**.
5. `elur plugin sync` regenerates the def's manifest, verifies its shape **and cross-checks against the host** (ADR-0111): `bindings.<p>.class` must have a file declaring it (`<Simple>.kt`/`.swift` under `<p>/`); exported defs without manifest and `declareModule` without manifest are errors.
6. `elur plugin check` runs the **complete module linter** (ADR-0111): `lintModuleName` + `lintNativeModuleDef` — module names, duplicate capabilities, classless events, invalid props, unsupported targets, declared-but-unregistered modules.

```mermaid
flowchart LR
    A["import { LocationModule }"] --> B["import scan<br/>(build)"]
    B --> C["elur.plugin.json<br/>(def + permissions)"]
    C --> D["ElurModuleRegistrar.kt<br/>generated"]
    D --> E["host: registerAll()<br/>+ manifest merge"]
    E --> F["hello: negotiation<br/>required/optional"]
    F --> G["typed runtime<br/>or unavailable sentinel"]
    classDef step fill:#1a3a4a,stroke:#2dd4bf,color:#fff;
    class A,B,C,D,E,F,G step;
```

### 14.4 Per-platform strategy — Implemented

| Strategy | Description |
| --- | --- |
| Web equivalent | Real variant (`location.web.ts` with geolocation); the ideal when it exists |
| Degraded fallback | No web support: declarative placeholder; SSR emits it static (`fallbackWeb`) |
| Native only | Declared explicitly; the web build excludes it and SDUI negotiates by capability |

Builtin modules of the package (ADR-0215): `ui` (`measureInWindow` + `setBackIntercept`) and `http` (Linux `soup`, web `fetch`, Android `HttpURLConnection`) — they live in the core's `src/native/`, not in `packages/`; same negotiation and same errors as a plugin.

`src/native/webModule.ts` implements the JS side of the web variant: `registerWebModule(def, impl)` registers a DOM-free implementation that fulfills **the same wire contract** as the native binding — commands with reply, subscribed events, host objects, same error codes. Negotiation is identical to native: absent `required` module → `module_not_found` at mount; absent `optional` → `unavailable` sentinel (feature-detectable without try/catch). Thus a package serves a real web variant without the app distinguishing the host. `src/native/platformView.ts` the view declaration.

### 14.5 Plugin tooling — Implemented

| Command | Function |
| --- | --- |
| `elur plugin create <dir> --name @s/x --module x [--class FQN]` | Module package scaffold (ADR-0104) |
| `elur plugin add <spec>` | Installation with the project's package manager + host re-integration |
| `elur plugin manifest` | Regenerates `elur.plugin.json` from the def |
| `elur plugin check` | Validates manifest shape + binding present |
| `elur plugin sync` | Def↔manifest diff and rewrite |
| `cli/gen-host-integration.mjs` | Generates registrar + sourceSets + keep rules + permission merge |
| `src/native/codegen.ts` | Typed bindings codegen (TS/Kotlin) from the DSL |

### 14.6 CrossEngineSharedMemory (CESM) — Implemented (ADR-0055, ring per ADR-0105, extended ops per ADR-0113)

CESM is the zero-copy fast-path between engines/contexts when three conditions hold: the data is binary/numeric, it is high-frequency or large, and a serializable fallback exists. It does **not** communicate UI, app state or commands — it transports raw performance data.

**Architecture**: `native/cesm/` — engine-agnostic and platform-agnostic core in C++ (no JNI or OS headers); per-engine adapters (`adapters/quickjs`, `adapters/hermes`); platform glue in `targets/`. JS receives **opaque handles and projections**, never raw pointers.

**Modes**:

| Mode | Semantics | Status |
| --- | --- | --- |
| `plain` | f64 slots with seqlock | Implemented |
| `ring` | SPSC byte ring with fail-on-full partial `ringWrite`, FIFO `ringRead` with wraparound, `ringWait` | **Implemented** end-to-end (ADR-0105) and verified on-device 2026-10-04 (Xiaomi charoite API 36): binary args and replies travel through the `tck.bin` ring via JNI → `CesmIo` → `Ring.h`. |

**Extended ops** (ADR-0113, NATIVE_ABI 7): `cas` per f64 bits, `waitVersion`/`notify` by condition_variable, zero-copy `buffer()` ArrayBuffer projection, `writeBytes`/`readBytes`, `writeString`/`readString` (`[u32][utf8]`), `writeStruct`/`readStruct` with declarative layout, blocking `ringWait`. 35/35 host tests + qjs lanes.

**Current consumers**: (a) **UIThreadRunner** — worklet state JS↔UI-thread without per-frame messages; (b) **binary codec** (ADR-0106) — LE payloads travel through an on-demand ring created via `cesm.create` ctl, `{$bin,len}` marker in the commands channel; real consumer `elur.tck` on-device.

**Contract for modules**: mandatory `elur.shared-memory` capability; regions declared in the def's `sharedMemory` with `mode`, `access` (`read|write|readWrite`), `byteLength`. Lifecycle: create/attach by name → opaque handle → refcount → deterministic `dispose()`; a region is never freed with a live JS projection.

**Hard rules**: opt-in always; never the only path (mandatory fallback per coalesced event / command / display list); does not appear in the IR; plugins do not touch the engine API; explicit synchronization (no standard SAB semantics between engines). Details in Appendix G.

**When not to use CESM**: app state, forms, routing, UI mutations, reactive props, request/response, live resources, discrete events — all of that goes through its primitives.

### 14.7 Module threat model — Implemented

The contract bounds what a module — own or compromised — can do:

| Boundary | What it limits |
| --- | --- |
| **Capabilities** | A module only receives the capabilities it declares and the host announces (`hello.capabilities`); `elur.shared-memory`, `elur.binary-codec` are explicit opt-ins — without the capability there is no access to the primitive. |
| **Platform permissions** | The complete `PermissionDecl` travels in `elur.plugin.json` and materializes in the Manifest; the runtime permission is granted by the user, not the module. |
| **Handles and session** | Every module handle is opaque and lives in the mount's session; `session_reset`/`release-all` invalidates them deterministically — a handle from a previous session rejects (`shared_memory_handle_invalid`). |
| **Host objects** | Opaque host references — JS never sees the real object, only invokes methods declared in the def; `dispose()` is deterministic. |
| **Wire vocabulary** | The def can only declare commands/events/views/objects with the `specType.ts` DSL — there is no escape to arbitrary host code. |
| **SSR/server actions** | Server actions live in `app/` scanned file-routes; the surface is the route table — the client cannot name arbitrary endpoints. |
| **Embedded bundle** | R3.4: the bundle only queries contract names (`ElurBridge.*`, `__elur_*`) — the rest of the host object is not API. |

Not covered (outside the current threat model): modules with malicious host code already signed inside the APK — the boundary is the process, as with any native plugin.

### 14.8 Windows host — WinUI 3 + QuickJS-ng (Implemented, ADR-0220)

Third native host of the repo (`targets/windows/`, C++/WinRT): unpackaged WinUI 3 app (`WindowsPackageType=None`, framework-dependent — requires the WASDK runtime installed), QuickJS-ng consuming `elurSignals.js` + the app bundle, Yoga+CESM shared from `native/`. The applicator materializes the tree in native XAML (Border/Canvas/TextBlock/TextBox/ScrollViewer…) with `IsTapEnabled`/`IsHoldingEnabled` for event hit-testing, `label`→`AutomationProperties` on the inner control, keyboard focus deferred to `PointerReleased` (XAML's focus-by-pointer clobbers the programmatic one) and full UIA on containers. Color parsing with `#rgb`/`#rgba` shorthand — parity with GTK/Android. Images via `WriteAsync(IBuffer)` stream with `Source` assigned in the `Completed` marshaled to the `DispatcherQueue` (documented WinUI race). Local dev loop on Windows over the prebuilt host `@elurjs/windows-x64` (`elur-windows.exe` + `Bootstrap.dll`, no Visual Studio — ADR-0223) and remote from Linux/macOS via `ELUR_WIN_SSH`/`ELUR_WIN_DIR`/`ELUR_WIN_TASK` — scp of the bundle + `schtasks` relaunches the exe. Certification by TCK-UIA: **25/26** on Windows 11 23H2 and Windows 10 22H2 (2026-11-20, VirtualBox) — only fail `TCK-EV-PAN` due to synthetic injection (§8). Declared pending: MSIX pipeline (manifest present, signing+dev-register), Hermes engine, protocol deep-links, touch gestures on real hardware.

## 15. Toolchain, build and distribution (Layer 7)

### 15.1 The `elur` CLI — Implemented

<!-- docgen:cli -->
| Command | Function | Status |
| --- | --- | --- |
| `elur build --target web\|android\|linux\|windows [--apk --aab --release --engine hermes --splits --minify --compile-host]` | Full build: web → `targets/web/dist/`; android → assets + APK/AAB; linux/windows → `dist/<target>/` with the prebuilt host (`@elurjs/{linux,windows}-x64`) + `generated/` without requiring a C++ compiler (`--compile-host` forces CMake/MSBuild from source; `--skip-host` omits it in `dev`) | Implemented (ADR-0223) |
| `elur build --target web --ssr` | Emits self-contained `dist/ssr/`: `server.js` Node/Bun + `_elur/` + `elur.client.js` + `fonts/` | Implemented (ADR-0141) |
| `elur build --target web --ssg` | Universal static site (`buildUniversalStatic`, `generateStaticParams`, sitemap) | Implemented (ADR-0137) |
| `elur dev --target web\|android\|linux\|windows [--json] [--ssr] [--dev-fast] [--no-serve]` | Watch → rebuild → push/relaunch (web SSE reload `node:http`, Android `/data/local/tmp`, Linux GTK4 prebuilt/local, Windows WinUI 3 prebuilt local or remote via `ELUR_WIN_SSH`+`schtasks`); `--ssr` restarts the generated server; `--dev-fast` skips HBC/QJSC and regenerates `routes.gen.ts`; NDJSON events | Implemented (ADR-0111/0141/0213/0214/0220/0223/0224) |
| `elur doctor` | Environment per installed platform: Node.js 20+ / Bun, prebuilt host binaries (`@elurjs/{linux,windows}-x64`) or C++ compilers, Android SDK/NDK, 16 KB `.so` alignment and release signing status | Implemented (ADR-0223/0224) |
| `elur create <dir> [--template default\|sdui] [--platforms android,linux,windows]` | Lightweight scaffold (core + web) of a consumer app (`elur.app.json`, `AGENTS.md`; `--template sdui` generates ed25519 keys, seed envelope, skill and per-client MCP configs); without dragging native targets by default | Implemented (ADR-0103/0218/0223) |
| `elur add <android\|linux\|windows\|all>` | Adds modular native platforms Capacitor-style: installs `@elurjs/<target>` (with prebuilt binary `@elurjs/{linux,windows}-x64` per OS/CPU), registers `dev:<target>`/`build:<target>` scripts and materializes `targets/android/` when applicable | Implemented (ADR-0223) |
| `elur engines` | Publishes the `hermesvm` AAR to `dist/maven/` and to remote repo via `ELUR_MAVEN_URL/USER/PASS` | Implemented (publishable without credentials in the tree) |
| `elur plugin create/add/manifest/check/sync` | Module tooling: `sync` verifies manifest↔classes, `check` runs the full linter (§14.5) | Implemented (ADR-0111) |
| `elur gen-routes` / `gen-route-types` / `gen-ssr-client` | Scans `app/` → `routes.gen.ts` (lazy, ordered layouts, excluded loaders), route types and SSR client | Implemented (ADR-0133) |
| `elur debug [--trace]` | Streaming module trace (`--trace` non-blocking) | Implemented (ADR-0106) |
| `elur inspect` / `elur visual-parity` | Per-node id overlay + geometric parity runner web↔Android (`--web-only`, `--golden`, `--config`), multi-axis `--matrix` matrix and perceptual `--perceptual` diff | Implemented (ADR-0139/0143/0154) |
| `cli/layout-oracle.mjs` / `cli/layout-oracle-web.mjs` | L1 corpus against vendored Yoga and as real CSS in Chromium + divergence manifest | Implemented (ADR-0144) |
| `cli/check-divergences.mjs` | Counts divergences by class (geometric + capability of all matrix backends + structural) and fails if the budget is exceeded; `--report` without gate | Implemented (ADR-0146/0178) — CI `core` + nightly |
| `cli/measure-shared.mjs` / `cli/measure-engines.mjs` | % of shared code of an app (includes the dev's own host code) and engine comparison over the same payload (init, stress, RSS, size) | Implemented |
| `cli/gen-doc-data.mjs` + `cli/check-doc-sync.mjs` | Generates `docs/doc-data.json` from the code and re-injects/verifies the `docgen` blocks (normative tables included) + version guard with aliases; `--check --run-tests` re-measures the suite | Implemented (ADR-0153/0178) — CI `core` |
| `cli/gen-host-integration.mjs [--check]` | Materializes permissions, registrar, sourceSets, fonts and OSS notices from the plugin graph; `--check` is a drift gate | Implemented (ADR-0102/0103) — CI `android` |
| `cli/run-tck.mjs` / `cli/tck-platform.mjs` / `cli/tck-platform-linux.mjs` | Session and modules TCK (`--host` over any host) and T6 platform lane on Android (adb) and Linux (AT-SPI + XTest) | Implemented (ADR-0172/0176) |
| `cli/package-linux.mjs` | AppDir → AppImage/.deb/.rpm(recipe)/Flatpak(manifest) — gdk-pixbuf loaders, GIO modules, fonts, `.desktop`, metainfo | Implemented (ADR-0177/0186) |
| `cli/run-parity.mjs` / `run-semantics.mjs` / `run-bench.mjs` | qjs/hermes parity lanes, ES5 conformity corpus and benchmarks | Implemented |
| `cli/hermes-pair.mjs` | Verifies the hermesc↔libhermesvm pair (exact HBC) | Implemented |
| `elur sdui keygen\|sign\|validate\|lower\|serve\|gateway\|render\|inspect\|trace\|parity\|mcp` | SDUI/A2UI toolchain: ed25519 keys/signing, lowering, HTTP gateway (`POST /serve`, `/publish`, `/action`, SSE `/stream`, `/poll`) with CORS, headless Yoga oracle (with CMake-less fallback; scroll-axis aware — ADR-0219) and stdio MCP server (9 SDUI+A2UI tools) | Implemented (ADR-0182/0218) |
| `cli/gen-*.mjs` | gen-bundle, gen-doc-data, gen-es5, gen-hbc, gen-host-integration, gen-i18n-corpus, gen-manifest, gen-qjsc, gen-route-types, gen-routes, gen-signals, gen-ssr-client, gen-wire-codec, gen-wire-corpus, gen-worklet-src, gen-zones | Implemented (ADR-0119 wire codec; ADR-0157 qjsc) |
<!-- /docgen:cli -->

### 15.2 App configuration — `elur.app.json`

```json
{
  "name": "MyApp",
  "applicationId": "com.example.myapp",
  "scheme": "myapp",
  "engine": "hermes",
  "versionName": "1.0.0", "versionCode": 1,
  "fonts": [{ "family": "MySerif", "src": "fonts/my-serif.ttf", "weight": 400 }]
}
```

`fonts[]` (ADR-0135): the build copies the TTFs to `assets/fonts/` + `fonts.json` on Android (resolution by `ElurFontRegistry`) and to `/_elur/fonts/` + `@font-face` on web — same font, same metrics on both targets. The dev host installs with `applicationId + ".dev"` — runners derive it from the config with `--config` so as not to launch stale packages (Mareas lesson).

### 15.3 Android release and distribution — Implemented

- **AAB + APK**: `assembleRelease`/`bundleRelease` with R8/minify.
- **ABI splits**: per-ABI APKs via `--splits`.
- **16 KB page alignment**: `doctor` verifies `.so` alignment (Google Play requirement since Android 15).
- **Signing**: `targets/android/keystore/release.properties` (gitignored) or env `ELUR_STORE_FILE/ELUR_STORE_PASSWORD/ELUR_KEY_ALIAS/ELUR_KEY_PASSWORD`; `doctor` reports the status (properties/env/absent → explicit debug fallback). **Out of scope**: real publisher signing — requires external credentials.
- **Engine AAR**: `elur engines` packages `hermesvm` as a publishable Maven AAR.
- **Adopted androidx deps** (ADR-0114): explicit `core`, `activity` (unified back via `ComponentActivity` + `OnBackPressedCallback` — eliminates the dual-path <33/33+/34+), `window` (eager viewport via `WindowMetricsCalculator`), `tracing` (apply loops to Perfetto), `profileinstaller` (baseline profile state in dev). Coil 3 for images (ADR-0115): `fetchRemoteDecoded` (disk cache + okhttp + downsampling) delegates to Coil; `ElurImageService` keeps request identity, waiters, budgets and purge — 16/16 JVM tests, verified on-device with feedstress.

**Android API matrix** (declared — generated from `build.gradle.kts` by `cli/check-doc-sync.mjs`):

<!-- docgen:api-matrix -->
| compileSdk | 36 |
| targetSdk | 36 |
| minSdk | 24 |
| API guards in renderer | API 23+, API 26+, API 29+ |
<!-- /docgen:api-matrix -->

- **Floor**: API 24 (Android 7.0) — below that it does not install. ABIs: `arm64-v8a` + `x86_64` (64-bit only — Hermes V1 does not support 32-bit).
- **Effective guards**: platform `PrecomputedText` only on API 29+ (below it the compat path measures the same via `PrecomputedTextCompat` — slower, same result); `breakStrategy`/`hyphenationFrequency` with API 23 guard (dead today — below the floor, compat covers it). The remaining API differences are absorbed by `androidx.core` 1.16 (a11y nodeInfo, back, window metrics).
- **Real verification**: API 36 (Xiaomi charoite, 2026-10-04) — the intermediate API matrix is coverage declared by compat, not measured per device. Low-end pending.

### 15.4 Modular npm distribution and Node.js 20+ runtime — Implemented (ADR-0223/0224)

The ecosystem is published on `registry.npmjs.org` with lockstep-synchronized version (`0.2.9` current, via `cli/sync-platform-packages.mjs`):

- **`@elurjs/universal`** (~780 KB `.tgz`): Core + Web + SDUI/A2UI + `elur` CLI. No `@babel/*`, `hermes-compiler` or native templates — `elur create` generates a clean ~56 KB project.
- **`@elurjs/windows`** + **`@elurjs/windows-x64`** (`os: ["win32"], cpu: ["x64"]`): glue + fallback `.vcxproj` sources and prebuilt binary `elur-windows.exe` + `Microsoft.WindowsAppRuntime.Bootstrap.dll` (~985 KB `.tgz`, no `.pdb` or `WebView2`). `elur add windows` enables `dev:windows` and `build:windows` (`dist/windows/`) without Visual Studio or MSBuild.
- **`@elurjs/linux`** + **`@elurjs/linux-x64`** (`os: ["linux"], cpu: ["x64"]`): glue + CMake/GTK4 sources and prebuilt binary `elur-linux` (~940 KB `.tgz`). `elur add linux` enables `dev:linux` and `build:linux` (`dist/linux/`) without CMake (`--compile-host` forces compilation from source).
- **`@elurjs/android`** (~3.0 MB `.tgz`): Gradle/Kotlin/JNI template + `@babel/*` + `hermes-compiler` (HBC 99), materialized in `targets/android/` when running `elur add android`.
- **CLI runtime without mandatory Bun (ADR-0224)**: all `cli/` entrypoints use `#!/usr/bin/env node`, resolve TypeScript in Node via `tsx` (`resolveJsRuntime`), bundle with `esbuild` (`cli/bundler.mjs`), serve `dev`/SSR/gateway over `node:http` and automatically detect the consumer's package manager (`npm`/`pnpm`/`yarn`/`bun` by lockfile or `npm_config_user_agent`). Bun remains transparently supported and as the internal monorepo manager.

### 15.5 Out of scope of the current delivery

Publication of the AAR on Maven Central, SPM/xcframework for iOS, `arm64` binary packages for Windows/Linux desktop, external infra (device farm, automatic multi-host CI, OTA, signed SBOM). *(Public npm publication was resolved in 2026-11 with the 6 `@elurjs/*` packages.)* Declared — it is not debt, it is scope.

## 16. Observability and tooling — Implemented (ADR-0106)

### 16.1 Module trace

`src/native/trace.ts`: bounded buffer of `call`/`result`/`event` events with per-invocation latencies; **NDJSON** export for tooling consumption. `elur debug --trace` replays it streaming via `spawn` (does not block the session).

### 16.2 Structured dev events

`elur dev --json` emits `dev.start`, `dev.build.start`, `dev.build.end`, `dev.watch` in clean NDJSON — consumable by editors/CI.

### 16.3 Native metrics — Implemented (ADR-0112)

`dumpNativeHeap()` on both bridges; `clock_gettime(CLOCK_MONOTONIC)` instrumentation in C++; `gfxinfo` and uiautomator for on-device verification. Normative measurement rule: **per-frame logging disabled during benchmarks** — logcat I/O contaminates the measurement.

- **`nativeYogaNodeCount`** (ADR-0112): JNI on both bridges reads `g_nodes.size()` confined to the JsThread via `postStamped` + generation guard (a synchronous read would race with the JS thread); lands in `ElurMetrics.yogaNodeCount` via main callback. On-device: `"nodes":15`.
- **JS heap** (ADR-0112): QuickJS `JS_ComputeMemoryUsage` (`memory_used_size`) and Hermes `instrumentation().getHeapInfo(false)` (`hermes_allocatedBytes`/`heapSize`), same JsThread-confined discipline; `ElurMetrics.jsHeapBytes` → `mem.jsBytes` of the dump. On-device: ~2.1 MB in QuickJS.

### 16.4 Geometric parity and inspector — Implemented (ADR-0139/0143)

`cli/visual-parity.mjs` runs the same app in Chromium (Playwright) and Android with the `ElurTrace` trace active, collects the per-id rects of the Display List (`data-elur-id` web ↔ `[rect]` logcat Android — same idMap, invariant ADR-0019) and compares in logical units. The clock is pinned identically on both (`?__now=` / `-e now`). It classifies as environmental the viewportΔ (status bar) and the flex-fills that absorb it; text-only containers use shaping tolerance — glyph noise does not count as divergence. `--config` derives the package from `elur.app.json`. Modes `--web-only --golden <file>`/`--write-golden` compare against committed baseline (`tests/e2e/golden/`) with ±0.5px. `--matrix` (ADR-0154) repeats the comparison per lane — viewports 320/390/768, `dark`, `rtl` and `font-1.3/2.0` (android-only: no CSS equivalent) — with per-lane goldens (`tests/e2e/golden/matrix/`), multi-screen per `--screens` (web by URL, Android by deeplink of the `scheme` declared in `elur.app.json`) and optional perceptual `--perceptual` diff (pixels inside Chromium, informative or gate with `--perceptual-tol`). The Android lanes run over connected device (explicit SKIP via `adb get-state` if none); verified on emulator API 35 — 21 runs: home converges to 0 divergent on all non-viewport lanes, settings/port keep the filed normative divergences (`button` labels folded in the native widget, non-virtual `list` `display:contents`). Ambient direction reaches Yoga via `setViewport(…,rtl)` → `g_direction` (ADR-0155); the runner normalizes Android density to the lane width and restores the prior override on exit.

```mermaid
flowchart LR
    APP["Same app<br/>pinned clock · viewport 390dp"] --> WEB["Chromium (Playwright)<br/>rects by data-elur-id"]
    APP --> AND["Android + ElurTrace<br/>[rect] by id in logcat"]
    WEB --> CMP["visual-parity.mjs<br/>±1dp · text with shaping tol.<br/>viewportΔ/flex-fill environmental"]
    AND --> CMP
    CMP --> GOLD{"--web-only<br/>--golden?"}
    GOLD -- yes --> BASE["committed golden<br/>tests/e2e/golden ±0.5px"]
    GOLD -- no --> DIFF["divergent report<br/>per node and property"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    class APP,WEB,AND,CMP,BASE,DIFF impl
```

`elur inspect` activates the id overlay (`?__inspect=1` web / `-e inspect true` Android) — boxes and id per node, same ids on both platforms.

**CI** (ADR-0143): `visual-parity-web` job per PR in `ci.yml` (Chromium oracle + Mareas SSR + golden 168 nodes); `android-parity.yml` workflow nightly + manual with KVM emulator API 34 (boot+assemble ≈15 min — not PR-gating).

### 16.5 Additional test observability

Property tests with fast-check over the wire (ADR-0119), axe-core over the web backend (complete a11y screen 0 violations; broken screen detects `image-alt`), androidx.test on-device (`connectedDebugAndroidTest` — UIAutomator cold-launch + ATF via `AccessibilityChecks` over the real hierarchy) and Macrobenchmark (`:benchmark` module — cold 991/966/955 ms and warm 402/350/274 ms on physical; fallback `am start -W` where the environment emits no slices).

---

## Appendix A. Glossary

| Term | Definition |
| --- | --- |
| IR | Intermediate Representation: serializable, versioned (IR_VERSION 10), platform-agnostic data tree — the declarative "WHAT" |
| Display List | Batch of imperative ops accumulated per frame and sent once — the "HOW"; ABI <!-- docgen:dl-abi -->11<!-- /docgen:dl-abi -->, binary transport default, logical units |
| Backend | Layer 4 implementation for a platform (DOM on web; Views+Yoga on Android): pure op applicator |
| Reconciler | Layer 3 sub-module that walks the IR, subscribes bindings to signals and emits ops — single one for all backends |
| Render pass | Transactional construction phase: effects register without flushing; a single frame when the tree completes |
| Update pass | Later reactive phase: signal changes batched per frame |
| Detach / Destroy | `remove-child` keeps node and state (re-insertable); `delete-node` destroys it and cleans indices |
| Opcode | Integer identifier of a Display List op on the binary wire (1–24) |
| strict-flexbox / L1 profile | Certified Flexbox subset implemented by Yoga; the portable layout contract, verified by the oracle |
| Layout oracle | Host-side binary (`native/layout-oracle/`) that runs the L1 corpus against the same vendored Yoga that ships |
| Render policy | `auto`/`custom`/`native` dial per component deciding which backend materializes the node |
| Platform View | OS view embedded in the tree, declared by a module via `definePlatformView` |
| Host Object | Live native object exposed to JS by handles bound to the session epoch, without per-call serialization |
| Worklet | Serialized function (validated spec, serializable captures) running in `MainThreadRunner` or `UIThreadRunner` (QuickJS on the UI thread) |
| CESM | CrossEngineSharedMemory: shared native memory regions between contexts/engines, opt-in, with `plain` and `ring` modes |
| Engine Adapter | Adapter registering a concrete engine (QuickJS-ng, Hermes) in the CESM core |
| Event envelope | Uniform shape of every event delivered to the app: `{v, event, origin, ts, data}` — contract v5 |
| Native module | Package declared by `defineNativeModule` with commands/hostObjects/platformViews/events/sharedMemory/types + `elur.plugin.json` |
| Handshake | Host `hello` response: `sessionId`, `platform`, `moduleAbi`, `capabilities`, `modules` |
| Sentinel | Unavailable-module proxy that rejects with `unavailable` — enables feature-detection |
| Ambient resolution | Module detection by build-time import scan — `import` is the entire installation |
| `mountApp` | Single composition root; resolves to `mount.<platform>.ts` at build |
| `elur.plugin.json` | Generated module manifest: abiVersion, capabilities, complete permissions, host bindings, exports |
| `ElurModuleRegistrar` | Generated Kotlin class with `registerAll()` that instantiates declared bindings |
| Session | Life of a mounted bridge; `sessionId` identifies calls; `session_reset` drains pending work |
| Epoch / generation token | Generation counter that invalidates callbacks over destroyed surfaces |
| NavStatePayload | Serialized, versioned navigation state (NAV_STATE_VERSION 1) for restoration |
| State snapshot | Versioned app-state snapshot (STATE_SNAPSHOT_VERSION 1) for restore after process death; since v5.4 each entry additionally carries additive `scroll`/`focus` (ADR-0148/0149) |
| TCK | Technology Compatibility Kit: per-level suites T1–T6 that define "being Elur" — see [`TCK-CONFORMANCE.md`](TCK-CONFORMANCE.md) |
| Wire corpus | Frozen byte-exact vectors of the binary transport per ABI version |
| SDUI | Server-Driven UI: the server emits versioned envelopes and clients render them (Layer 8 — implemented, Appendix J) |
| Elur Kit | `@elurjs/kit` — application framework over universal (separate repo): file-routes `app/` → `scanRoutes`/`scanActions`, aria semantics, SSR actions, SSG, islands |
| A2UI | Google's open protocol (Nov-2025) for agent-generated UI: declarative JSON messages + closed component catalog rendered natively — same design as the IR (§4.7) |
| Hydration | Subscription of signals over existing SSR HTML using `data-elur`, without re-render |
| `composition` | Vocabulary event (phase start/update/end) for the IME cycle; origin of write deferral |
| Evidence ledger | Record of measurements with date, environment and artifact — lives in [`EVIDENCE-AND-POSITIONING.md`](EVIDENCE-AND-POSITIONING.md) |
| Parity golden | Committed baseline of web rects (`tests/e2e/golden/`) — CI compares every PR at ±0.5 px (ADR-0143) |
| `web-divergences.json` | `{class,adr,note}` records of Yoga↔CSS divergences of the L1 corpus — a new divergence breaks the web oracle (ADR-0144); counted in the global budget (ADR-0146) |
| `data-elur-scheme` | Attribute on `<html>` with the server-resolved scheme (cookie/`Sec-CH`) — reactive anti-flash CSS (ADR-0142) |
| `persisted()` | Signal backed by the ambient kv — persists and rehydrates without manual wiring (ADR-0134) |
| `createTheme` | Signal-typed theme with system/light/dark modes + ambient persistence (ADR-0132) |

## Appendix B. References

- Elur and Elur Kit — official project documentation.
- Yoga 3.2.1 (Meta, MIT) — Flexbox layout engine; vendored pure in `targets/android/app/src/main/cpp/yoga/`.
- Hermes (Meta, MIT) — mobile production JS engine; pin `hermes-android@260318099.0.2`, HBC 99.
- QuickJS-ng 0.17.0 (MIT, pin `60984dc`, ADR-0156) — dev, UI worklets, native desktop hosts (Linux + Windows implemented; macOS pending).
- Skia (Google, BSD-3) — opt-in `custom` renderer; HarfBuzz for text.
- Reanimated (Software Mansion) — reference for the worklet model.
- GoRouter (Flutter) — reference for the universal router.
- Lynx (PrimJS) and Valdi (Snap) — references for UI-thread runtime and pooling.
- Expo Router, uni-app/Taro, Compose Multiplatform, Qt/QML — comparison targets in the companion document.
- react-strict-dom (Meta) — reference for the semantic-HTML vocabulary over native.

## Appendix D. IR specification (IR_VERSION 10)

### D.1 Formal definition

The IR is the intermediate representation of the UI: a serializable, versioned, cross-platform data tree. It is not DOM, UIKit, Compose, Skia or display list. The parser converts `ui` into a typed object; each backend decides how to materialize it.

```ts
type IRDocument = {
  irVersion: number;                    // == IR_VERSION (10); strict rejection on mismatch
  root: IRNode;
  handlers?: Record<string, HandlerDescriptor>;
};

type IRNode = {
  id?: string;
  type: string;                          // universal vocabulary — never native types
  props?: Record<string, unknown | Binding>;
  style?: Style;                         // only set props; the backend resolves shorthands
  children?: IRNode[] | IRNode[][];      // child arrays admitted (ADR-0027)
  text?: string | TextBinding;
  events?: Record<string, EventBinding>;

  // Platform views (only via a module's definePlatformView)
  module?: string;
  view?: string;

  renderPolicy?: "auto" | "custom" | "native";

  // Lists (two orthogonal axes — ADR-0056):
  list?: {
    items: Binding;
    keyFn: string;
    renderItem: IRNode | string;         // IR template or factory id (ADR-0037)
    materialization?: "auto" | "host" | "js";  // window owner
  };

  semantics?: Partial<Record<SemanticKey, unknown>>;   // ADR-0108
};

type Binding = {
  kind: "signal" | "computed" | "template" | "expression";
  signal?: string;
  parts?: string[];
  expressions?: unknown[];              // ${() => expr} — reactive regions/props/styles (ADR-0130)
};

type EventBinding = {
  handler: string;                        // reference, never the function
  class?: "discrete" | "continuous";
};

// `spans` prop on `text` nodes (ADR-0147): UTF-16 ranges overlapping
// only by nesting; travels via update-props (additive prop, no IR bump).
type TextSpan = {
  start: number; end: number;
  style?: Partial<Record<TextSpanStyleKey, number | string>>;
  href?: string;                          // ADR-0133 navigation via __elur_span_href
};

type HandlerDescriptor = {
  name?: string;
  kind: "js" | "command" | "worklet";    // worklet = validated serializable spec
};
```

### D.2 Golden rules

The IR DOES carry: `irVersion` always; universal types; universal props (`as`, declarative semantics); L1-profile style; `children[]`; events by handler reference with optional class; inline bindings; `module`/`view` metadata of platform views.

The IR does NOT carry: functions; platform nodes (DOM/Views/Compose); renderer commands; resolved coordinates (`x,y,w,h` belong to the Display List); real handlers; live state; platform APIs.

### D.3 IR generation

- **Runtime level (implemented)**: the `ui` template tag parses to IR with bindings on every render.
- **Manual builder**: `column()/text()/button()` functions produce the same IR — the basis of tests and SDUI.
- **Static compiler**: build-time transformation of `ui` to `createIR()` — future, not needed for the contract (the IR is already data).

### D.4 Style vocabulary (`StyleKey`)

The exact set lives in `src/ir/schema.ts` (`type StyleKey`) — closed, grows only by ADR + `IR_VERSION` bump. By semantic group:

<!-- docgen:style-keys -->
| Group | Keys | Route | Note |
| --- | --- | --- | --- |
| Dimensions | `width`, `height`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight`, `boxSizing`, `direction` | Taffy / CSS | `boxSizing` border-box by default (W3C); `direction` resolves logical edges and inverts flex/grid (ADR-0118/0239) |
| Flexbox | `flexDirection`, `flexWrap`, `alignItems`, `alignSelf`, `justifyContent`, `alignContent`, `flexGrow`, `flexShrink`, `flexBasis`, `gap`, `rowGap`, `columnGap`, `flex` | Taffy / CSS | `flex` is a shorthand: the reconciler expands it to longhands, it never travels to the wire (ADR-0127) |
| CSS Grid (Level 1) | `gridTemplateColumns`, `gridTemplateRows`, `gridAutoColumns`, `gridAutoRows`, `gridAutoFlow`, `gridColumn`, `gridRow`, `gridColumnStart`, `gridColumnEnd`, `gridRowStart`, `gridRowEnd`, `justifyItems`, `justifySelf` | Taffy / CSS | CSS Grid Level 1 via Taffy 0.14 behind `native/layout/elur_layout.h` (`fr`, `repeat()`, `minmax()`, `auto-fit`/`auto-fill`, spans, negative lines; Level 2 `subgrid` is not supported and rejected fail-loud — ADR-0239) |
| Aspect | `aspectRatio` | Taffy / CSS | with respectful min/max (ADR-0118) |
| Spacing | `padding`, `paddingTop`, `paddingRight`, `paddingBottom`, `paddingLeft`, `paddingInline`, `paddingInlineStart`, `paddingInlineEnd`, `paddingBlock`, `paddingBlockStart`, `paddingBlockEnd`, `margin`, `marginTop`, `marginRight`, `marginBottom`, `marginLeft`, `marginInline`, `marginInlineStart`, `marginInlineEnd`, `marginBlock`, `marginBlockStart`, `marginBlockEnd` | Taffy / CSS | physical + logical `Inline*`/`Block*` resolved by `direction` |
| Position | `position`, `top`, `right`, `bottom`, `left`, `zIndex`, `inset`, `insetInlineStart`, `insetInlineEnd`, `insetBlockStart`, `insetBlockEnd`, `display`, `overflow` | Taffy + applicator | `position:static` = in flow without offsets; `display` accepts `flex`, `grid`, `block`, `contents`, `none` |
| Layout delegate | `layout` | backend | per-subtree delegate (e.g. `masonry`): sets auto dims and replaces children's rects; parameters via the `layoutParams` prop (ADR-0122) |
| Text/color | `color`, `backgroundColor`, `fontSize`, `fontWeight`, `lineHeight`, `fontFamily`, `fontStyle`, `textTransform`, `textAlign`, `textDecoration`, `letterSpacing` | applicator | unitless `lineHeight` = exact CSS box (ADR-0140) |
| Visual | `opacity`, `boxShadow`, `objectFit`, `backgroundGradient`, `cursor`, `accentColor` | applicator | · |
| Borders | `borderRadius`, `borderTopLeftRadius`, `borderTopRightRadius`, `borderBottomRightRadius`, `borderBottomLeftRadius`, `borderWidth`, `borderColor`, `borderStyle`, `borderTopWidth`, `borderRightWidth`, `borderBottomWidth`, `borderLeftWidth`, `borderInlineStartWidth`, `borderInlineEndWidth`, `borderBlockStartWidth`, `borderBlockEndWidth` | Taffy + applicator | Taffy reserves the per-edge width; Android draws with `ElurBoxDrawable` (ADR-0131) |
| Transforms | `translateX`, `translateY`, `scaleX`, `scaleY`, `rotate` | compositor | post-layout, do not pass through Taffy; `translateX/Y` in logical units, `rotate` in degrees. R6.1: a worklet-animated value must not also be written by update-style (last writer wins; not yet detected) |
<!-- /docgen:style-keys -->

`CanvasCmd` (drawing vocabulary of the `canvas` element): §6.4.

## Appendix E. Display List specification (DL_ABI_VERSION 11)

### E.1 Binary wire format

```text
frame_header:  u8 'E' | u8 'L' | u8 abiVersion | u8 flags | i32 frame | i32 opCount
op:            u8 opcode + payload
str16:         u16 byteLen + UTF-8 bytes
props entry:   str16 key + u8 tag + typed payload
attach-event:  + u8 class                                     (ADR-0034)
nav ops:       authoritative depth + navV + stack ids base→top (ADR-0032)
semantics:     str16 key | u8 tag | payload — null key removes (ADR-0108)
layout op:     x/y/w/h in logical units — the host converts; PSF rounds in Yoga (ADR-0120)
transition:    u8 kind; custom adds str32 JSON of the resolved
               spec {kind,name,duration?,def?} (ADR-0165 — bump 10→11)
```

Enumerated codes — the table is generated from the same constants the encoder writes (`src/transport/format.ts`; the source of E.1 after the v5.8 erratum, ADR-0178):

<!-- docgen:wire-enums -->
| Field | Code | Value | Source |
| --- | --- | --- | --- |
| `transition` (u8 kind) | 0 | `system` | `TransitionCode` — ADR-0165 |
| `transition` (u8 kind) | 1 | `none` | `TransitionCode` — ADR-0165 |
| `transition` (u8 kind) | 2 | `custom` | `TransitionCode` — ADR-0165 |
| `attach-event` (u8 class) | 0 | `discrete` | `EVENT_CLASS_CODE` — ADR-0034 |
| `attach-event` (u8 class) | 1 | `continuous` | `EVENT_CLASS_CODE` — ADR-0034 |
| typed entry (u8 tag) | 0 | `f64` | `ENTRY_TAG` — ADR-0050/0108 |
| typed entry (u8 tag) | 1 | `str16` | `ENTRY_TAG` — ADR-0050/0108 |
| typed entry (u8 tag) | 2 | `null` | `ENTRY_TAG` — ADR-0050/0108 |
| typed entry (u8 tag) | 3 | `bool` | `ENTRY_TAG` — ADR-0050/0108 |
<!-- /docgen:wire-enums -->

- The decoder rejects `abiVersion` mismatch (fail-loud).
- Wire IDs: **numeric** — the bridge maintains an `idMap` string→number (v4.1 decision A.6, in force).
- JSON remains available in debug/tooling mode; never at runtime.

### E.2 Ops catalog

Generated from `WIRE_OPS` (`src/transport/wireSchema.ts`, the canonical table that compiles the encoders and the decoder): each op's payload after its `u8 opcode`, in wire order. `str16`/`str32` = u16/i32 length + UTF-8 bytes; `entries` = i32 count + (str16 key · u8 tag · payload) — tags in table E.1; `json` = str32 with JSON. Op 17 is host-internal (§7.1).

<!-- docgen:wire-ops -->
| Opcode | Op | Payload (after the opcode) | Scope | ADR |
| --- | --- | --- | --- | --- |
| 1 | `create-node` | i32 id · str16 type | core | ADR-0002 |
| 2 | `update-text` | i32 id · str32 value | core | ADR-0002 |
| 3 | `update-style` | i32 id · entries style | core | ADR-0050 |
| 4 | `update-props` | i32 id · str32 json changedProps | core | ADR-0002 |
| 5 | `insert-child` | i32 parentId · i32 childId · i32 index | core | ADR-0002 |
| 6 | `remove-child` | i32 parentId · i32 childId | core | ADR-0002 |
| 7 | `move-child` | i32 parentId · i32 childId · i32 index | core | ADR-0006 |
| 8 | `delete-node` | i32 id | core | ADR-0002 |
| 9 | `attach-event` | i32 id · str16 event · str16 handler · u8 class (1 = continuous) · u8 + str32? payload | core | ADR-0034 |
| 10 | `detach-event` | i32 id · str16 event | core | ADR-0034 |
| 11 | `nav-push` | str16 shellId · str16 entryId · transition (u8 kind; custom + str32 json) · navState (u16 depth · u8 navV · u8 n · str16[n]) | core | ADR-0012 |
| 12 | `nav-pop` | str16 shellId · str16 entryId · transition (u8 kind; custom + str32 json) · navState (u16 depth · u8 navV · u8 n · str16[n]) | core | ADR-0012 |
| 13 | `nav-replace` | str16 shellId · str16 fromId · str16 toId · transition (u8 kind; custom + str32 json) · navState (u16 depth · u8 navV · u8 n · str16[n]) | core | ADR-0012 |
| 14 | `create-platform-view` | i32 id · str16 module · str16 view · str32 json props | core | ADR-0080 |
| 15 | `update-platform-view-props` | i32 id · str32 json changedProps | core | ADR-0080 |
| 16 | `set-platform-view-visible` | i32 id · u8 visible (0/1) | core | ADR-0080 |
| 17 | `layout` | i32 id · f32 x · f32 y · f32 w · f32 h | core | ADR-0018 |
| 18 | `set-list-template` | i32 id · f64 rowHeight · str32 json template | component | ADR-0056 |
| 19 | `set-list-items` | i32 id · str32 json items | component | ADR-0056 |
| 20 | `list-splice` | i32 id · i32 index · i32 removeCount · str32 json items | component | ADR-0056 |
| 21 | `list-update` | i32 id · str16 key · str32 json fields · str32 json removed | component | ADR-0060 |
| 22 | `list-move` | i32 id · i32 from · i32 to | component | ADR-0056 |
| 23 | `reset-node` | i32 id | component | ADR-0057 |
| 24 | `update-semantics` | i32 id · entries semantics (tag 3 = bool) | core | ADR-0108 |
<!-- /docgen:wire-ops -->

New-op admission (ADR-0145): every `WIRE_OPS` entry declares `adr`/`scope`/`justification`; `gen-wire-codec` rejects ops without resolvable ADR, `component` without justification or outside the closed set — the metadata belongs to the schema, it does not travel on the wire.

### E.3 Bridge rules

1. Props per frame batch — zero loose messages; the chatty bridge does not return.
2. Only props that changed — the diff happens in JS.
3. Plugins do not receive signals — they receive resolved values.
4. Serializable props — no functions or live references.
5. Guaranteed order within the frame.
6. A single crossing per frame — `__elurFlush()` at frame boundary.
7. Single commit admission point with hard bound and explicit failure (ADR-0064): overflow without silent loss.

### E.4 Coexistence with platform views

`create-platform-view` / `update-platform-view-props` / `set-platform-view-visible` position real OS views inside the tree; the custom renderer (when it exists) respects their rectangle as an opaque overlay per the §6.5 rules.

## Appendix F. Native modules contract (NATIVE_ABI_VERSION 7)

### F.1 Pieces of the contract

| Piece | Source | Role |
| --- | --- | --- |
| `defineNativeModule(def)` | `src/native/module.ts` | JS definition — the package's contract |
| `elur.plugin.json` | package root, generated | Manifest verifiable by `plugin sync` |
| `bindings.android.class` / `bindings.ios` | manifest (authorable) | FQN of the host class + ctor args |
| `ElurModuleRegistrar.kt` | generated by build | `registerAll()` instantiates bindings |
| `ModuleHello` | handshake | sessionId/platform/moduleAbi/capabilities/modules |
| `MODULE_CTL` | control channel | hello/invoke/subscribe/release-all/session_reset/cesm.create |
| `resolveModule(name)` | runtime | Negotiated handle or `unavailable` sentinel |

### F.2 Handshake and errors

```ts
// hello →
{ sessionId: 7, platform: "android", moduleAbi: 7,
  capabilities: ["elur.binary-codec"], modules: ["location","kv","i18n"] }

// invoke → { module, command, args, sessionId } → result | error
// error → { code: "permission_denied"|"unavailable"|"cancelled"|"timeout"|
//                  "unknown_command"|"internal"|"shared_memory_*" }
```

- `permission.request` is a standard ABI command (ADR-0093).
- Declared dispatch per command: `threading: "main"|"worker"|"any"` + `timeoutMs` (ADR-0094).
- Host Objects by handles bound to the session epoch (ADR-0079): a handle from a dead session is invalid — fail-loud.
- The event class (`discrete`/`continuous`) is part of the module ABI.

### F.3 Package build flow

1. Authoring: `defineNativeModule` + DOM-free `src/` + `<platform>/` with host binding.
2. `elur plugin manifest` generates `elur.plugin.json` (exports per primitive + `types` + complete permissions + `platforms` + `fallback.web`).
3. Consumer: `npm install` (or `bun add`) + `import` — the build scan auto-declares.
4. `elur build` → Kotlin registrar + sourceSets + keep rules + merged `<uses-permission>`.
5. Verification: `plugin check`/`plugin sync` + modules-TCK (`runModuleTck`, `elur.tck` lane).

### F.4 The def's type DSL (`specType.ts`)

The types of commands/events/props are declared in a closed string DSL — `src/native/specType.ts` parses and validates it fail-loud:

```text
"string" | "number" | "boolean" | "bytes"      — primitives
"\"a\"|\"b\""                                  — literal union
"<type>?"                                      — nullable
name?: <type>                                  — optional field
"<type>[]"                                     — array
"MyStruct"                                     — named struct (def's types{})
"@HostObject"                                  — opaque host object reference
```

`bytes` = binary payload (travels via codec/CESM where the capability exists). Named structs resolve against `def.types`. From each def the projections are generated: typed TS on the JS side, Kotlin on the host side, and the `types` entry of `elur.plugin.json` — one DSL feeds all three.

### F.5 Reference packages

`@elurjs/i18n` (DOM-free i18n profile with embedded CLDR, ADR-0074/0078), `@elurjs/kv`, `@elurjs/location` — they live in `packages/` and exercise the complete contract including permissions and real Android bindings.

## Appendix G. CrossEngineSharedMemory (CESM) — operational spec

### G.1 Purpose

Zero-copy fast-path between engines/contexts for binary or numeric data of high frequency/large size, with mandatory serializable fallback. It never communicates UI, app state or commands.

### G.2 Architecture

```mermaid
flowchart LR
    JS["JS / Worklet"] --> PR["JS projection<br/><i>opaque handle</i>"] --> AD["Engine Adapter<br/><code>quickjs · hermes</code>"] --> CORE["CESM Core<br/><code>native/cesm/</code>"] --> MEM["Native memory<br/><i>JNI in targets/android</i>"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    class JS,PR,AD,CORE,MEM impl
```

The core knows no engines; the adapters do. Plugins interact with CESM only through Layer 3.

### G.3 Region modes

| Mode | Semantics | Use |
| --- | --- | --- |
| `plain` | f64 slots + seqlock | Shared numeric state JS↔UI (worklets) |
| `ring` | SPSC byte ring: fail-on-full partial `ringWrite`, FIFO `ringRead` with wraparound | Binary payloads (codec ADR-0106), streams |

Control: `cesm.create` (module-channel ctl) creates regions on demand; `attachSharedRing` (public facade) attaches an existing ring. Gating by declaration in the def's `sharedMemory` + `elur.shared-memory` capability.

### G.4 Lifecycle and synchronization

create/attach by name → opaque handle → refcount → deterministic `dispose()`. A region is never freed with a live JS projection. Synchronization is explicit: `atomicLoad/Store/Add`, `lock/unlock`, `cas` (compare-exchange), `waitVersion`/`notify` (futex without polling), `buffer()` (zero-copy ArrayBuffer projection), `bytes`/`string`/`struct` in ring and `ringWait` for bounded blocking consumption — no standard `SharedArrayBuffer`/`Atomics` semantics guaranteed between engines (ADR-0113, NATIVE_ABI 7).

### G.5 Fallbacks and per-target behavior

| Feature with CESM | Mandatory fallback |
| --- | --- |
| Gesture state for worklet | Continuous event coalesced by bridge |
| Large binary payload (codec) | Normal serialized JSON command |
| Sensors/streams | Normal continuous event |
| Animation | Batched display list |

| Target | Behavior |
| --- | --- |
| Android production | Native backing + JNI on both bridges; opt-in with fallback |
| Web | No CESM by default; serialized fallback always |
| Native desktop (Linux + Windows implemented; macOS pending) | QuickJS-ng + CESM = real fast-path (Linux already runs it in-process) |
| iOS (future) | Same contract via Obj-C++ adapter |

### G.6 Errors and hard rules

`shared_memory_unavailable`, `shared_memory_handle_invalid`, `shared_memory_access_denied` — fail-loud. Rules: opt-in always; mandatory capability; never the only path; opaque handles; refcount; explicit synchronization; the Display List remains the UI path; CESM does not appear in the IR.

### G.7 Declared deferrals

CESM multi-queues and dev/prod bytecode splitting — see the companion document. (CAS, `wait`/`notify`, `ArrayBuffer` projection, strings/structs in ring and on-device ring verification arrived in ADR-0113 + the 2026-10-04 run: 24 native host tests + qjs lanes + TCK on device.) Adoption of the binary codec by a real consumer — the generated codec (ADR-0119) already covers the frame path; a module with measurable JSON overhead is missing.

## Appendix H. Findings that became contract

Rules derived from real bugs/measurement, with their TCK certification:

1. Declarative behavior in IR (`overflow:"scroll"` as data; auto-detection forbidden) — −43% jank measured.
2. `effect()` executes synchronously on registration — foundation of the transactional model.
3. The flush belongs to the reconciler/backend, never to the effect — emit ≠ flush.
4. `delete-node` cleans all auxiliary indices including inverse ones — real leak fixed.
5. `eglSwapInterval(0)` mandatory when the renderer is paced by Choreographer (Skia PoC path).
6. No `yoga.dirty()` with nodes without prior layout — untrappable native SIGABRT (in force on 3.2.1).
7. `flexGrow` does not go on nodes with measure function — wrap the text in a container.
8. Hermes requires ES5: Babel + `hermesc` HBC 99 in build; dev/prod parity mandatory in CI.
9. `TextEncoder` does not exist in QuickJS/Hermes — manual UTF-8 encode in JS (3.6× worst case, accepted).
10. Per-frame logging contaminates benchmarks — disable during measurement.
11. Pending jobs in QuickJS: `JS_ExecutePendingJob` after each `callHandler`; Hermes requires a `setImmediate` polyfill.
12. Inline ES module with `export` creates no local variables — the client router is served as a separate file.
13. Strict MIME `text/javascript; charset=utf-8` for ES modules.
14. The SPA endpoint returns the complete HTML of the `#app` container.
15. One authority per event source: coalescing by node identity, envelope with `node`, real detach (ADR-0063).
16. Single commit admission point with hard bound and explicit failure — overflow without silent loss (ADR-0064).
17. Positions always inside the OS layout system — never visual translations.
18. Module handles bound to the session epoch — a handle from a dead session is invalid (ADR-0079).
19. The layout pipeline runs in logical units end-to-end — Yoga's `PointScaleFactor` does the pixel snapping (ADR-0120, DL_ABI 10). <!-- docgen:skip -->
20. `plugin.json` carries complete `PermissionDecl`s — the build materializes permissions without opening the TS.
21. `applicationId` is derived from `elur.app.json` — runners take `--config` so as not to launch the wrong package (Mareas lesson, ADR-0143).
22. Ambient modules: `declareModule` must execute before `negotiate` — the composition root imports the app state before the mount; lazy page loading cannot declare them (Mareas lesson, §14.5).
23. Unitless `lineHeight` is an exact CSS box (`lineCount × lh × fontSize`) — the font's natural metrics do not define line height on any platform (ADR-0140).

## Appendix I. Host ABI: the `ElurBridge` surface (BRIDGE_ABI_VERSION 1)

What a host implements to run an Elur bundle, generated from `src/backends/native/hostAbi.ts` (ADR-0158, ADR-0172). `tests/unit/test-host-abi.test.ts` ties these tables to the backend's real interface and to the channels the Android and Linux hosts dispatch: a missing, extra entry or one citing a nonexistent ADR breaks CI. Together with Appendix E (Display List) and F (modules) it is everything a third party needs to read — not another host's code.

### I.1 JS → host: members of the `ElurBridge` global object

Capability is declared by the member's presence; those marked "required" must always exist. The backend uses the first flush lane present: `flushOps` > `flushBinary` > `flush`.

<!-- docgen:host-abi-calls -->
| Member | Signature | Capability | ADR | Contract |
| --- | --- | --- | --- | --- |
| `flush` | `flush(json: string): void` | required | ADR-0008 | The frame's Display List as JSON `{frame, ops}` (debug lane and mandatory minimum). The backend uses the first lane present: flushOps > flushBinary > flush. |
| `flushBinary` | `flushBinary(bytes: ArrayBuffer): void` | flushBinary | ADR-0008 | Same frame in the binary wire (Appendix E); the decoder rejects `abiVersion` ≠ DL_ABI_VERSION. |
| `flushOps` | `flushOps(frame: number, ops: DisplayOp[]): void` | flushOps | ADR-0017 | Ops as JS objects of the same context — the host encodes or applies without going through a string (Android encodes in C++; Linux applies directly). |
| `requestFrame` | `requestFrame(): void` | requestFrame | ADR-0025 | Requests ONE frame callback (host vsync) → `__elur_frame`. Several requests before the frame count as one. Without the method, batching falls back to the microtask. |
| `setTimer` | `setTimer(id: number, ms: number): void` | timers | ADR-0134 | Arms (or re-arms) the one-shot timer `id` → `__elur_timer` with payload `id` after `ms`. The backend installs `setTimeout`/`setInterval` on top. |
| `clearTimer` | `clearTimer(id: number): void` | timers | ADR-0134 | Cancels timer `id`; an already-cancelled firing must not arrive. |
| `openUrl` | `openUrl(url: string): void` | openUrl | ADR-0133 | Opens an external URL with the system app. |
| `colorScheme` | `colorScheme(): "light" \| "dark"` | colorScheme | ADR-0132 | OS color scheme at startup; live changes arrive via `__elur_scheme`. |
| `debugNow` | `debugNow(): number` | debugNow | ADR-0139 | Pinned clock for parity/captures (ms epoch); ≤ 0 = real clock. |
| `supportsNativeList` | `supportsNativeList(): boolean` | nativeList | ADR-0054 | true = the host understands ops 18–23 and owns windowing, recycling and per-item bind. |
| `supportsSkia` | `supportsSkia(): boolean` | skia | ADR-0123 | true = `canvas` with renderPolicy "custom" is painted in the host; absent, degrades to views with warn. |
| `supportsSkiaTree` | `supportsSkiaTree(): boolean` | skiaTree | ADR-0194 | true = the host can paint the whole tree via native/skia-tree ("custom" surface); absent, that surface degrades to Platform Views with warn. |
| `skiaBackend` | `skiaBackend(): string` | skiaTree | ADR-0194 | Skia-tree lane backend declared by the host: "raster" \| "gl" \| "vulkan"; "" = no lib. Descriptor, not a gate. |
| `callCommand` | `callCommand(callId: number, module: string, command: string, argsJson: string): void` | modules | ADR-0076 | Invokes a module command; answers exactly once via `__elur_module_result`, never blocks. `module = "__elur_module_ctl"` is the control channel (handshake/subscribe/unsubscribe/release-all/cesm.*) served by the host registry (Appendix F). |
| `cancelCommand` | `cancelCommand(callId: number): void` | modules | ADR-0076 | Cooperative cancellation; the module may answer `cancelled` or ignore it. |
| `uiWorkletStart` | `uiWorkletStart(specJson: string): void` | uiWorklet | ADR-0087 | Starts a worklet in the UI-thread JS context; results via `__elur_uiwk`. |
| `uiWorkletCancel` | `uiWorkletCancel(id: string): void` | uiWorklet | ADR-0087 | Cancels worklet `id`. |
| `uiWorkletSyncSignal` | `uiWorkletSyncSignal(name: string, v: number): void` | uiWorklet | ADR-0087 | Propagates to the UI context a signal captured by a live worklet. |
| `uiWorkletReset` | `uiWorkletReset(): void` | uiWorklet | ADR-0087 | Teardown of the session's UI context. |
| `workletArm` | `workletArm(polls?: number): void` | workletQuota | ADR-0188 | Arms the runtime CPU quota for the next worklet fn call (interrupt-handler polls; host default). The abort arrives as an uncatchable exception (neither catch nor finally run): the handler disarms it when firing and the host must invoke `__elurInterruptRecovery` after the abort so the runner expels the in-flight animation and re-arms the frame. |
| `workletDisarm` | `workletDisarm(): void` | workletQuota | ADR-0188 | Disarms the quota after the call — the runtime counts uncapped again. Covers the normal/catchable path; on uncatchable abort the interrupt handler self-disarms when firing. |
| `reportError` | `reportError(kind: string, json: string): void` | reportError | ADR-0191 | Structured production-error channel (session-overflow/session-close/unhandled-rejection/engine-init/js-stall/prev-exit). JSON payloads with counters/ids — never app payloads (no PII). Best-effort: never breaks the session. |
| `engine` | `engine: string` | required | ADR-0044 | Engine DECLARED by the host ("quickjs-ng", "hermes", …) — the runtime never infers it. |
| `platform` | `platform: string` | required | ADR-0044 | Declared platform ("android" \| "ios" \| "linux" \| "windows" \| "desktop"); feeds `Platform.OS` without a define. Absent = "android" (legacy). |
| `bridgeAbi` | `bridgeAbi: number` | required | ADR-0172 | Version of this surface the host implements. ≠ the bundle's BRIDGE_ABI_VERSION → the session does not start (fail-loud); absent = pre-declaration host. |
| `threadModel` | `threadModel: "S" \| "D"` | required | ADR-0187 | DECLARED executor topology: "S" = js and ui are the same thread (the host→JS queue is the main loop; callbacks during an apply are queued, never nested); "D" = own js thread and every host→JS entry crosses by explicit posting. Never inferred from the engine. Absent = "unknown". |
<!-- /docgen:host-abi-calls -->

### I.2 Host → JS: channels

The host delivers each channel by calling `__elurCallHandler(name)` or `__elurCallHandlerWithString(name, payload)`.

<!-- docgen:host-abi-channels -->
| Channel | Payload | When | ADR |
| --- | --- | --- | --- |
| `__elur_frame` | — | Once per served requestFrame (vsync callback). | ADR-0025 |
| `__elur_timer` | timer id (decimal) | A timer armed with setTimer and not cancelled expires. | ADR-0134 |
| `__elur_commit_ack` | applied frame (decimal) | After applying commit N in the native tree. Cumulative; enables backpressure (MAX_IN_FLIGHT): a host that never acks never defers. | ADR-0064 |
| `__elur_scheme` | "light" \| "dark" | The OS color scheme changes live. | ADR-0132 |
| `__elur_viewport` | JSON {width,height,fontScale?} (logical) | The logical viewport changes (resize/rotation/split-screen). | ADR-0197 |
| `__elur_insets` | JSON {top,right,bottom,left,imeBottom} (logical) | System insets or the IME change. | ADR-0197 |
| `__elur_reduced_motion` | "1" \| "0" | The OS reduced-motion preference changes. | ADR-0197 |
| `__elur_suspend` | — | The surface goes to background (no desktop equivalent, ADR-0159). | ADR-0048 |
| `__elur_resume` | — | The surface returns to foreground. | ADR-0048 |
| `__elur_close` | — | Session teardown; later late work is discarded and counted. | ADR-0048 |
| `__elur_module_result` | JSON `{callId, ok, data \| error:{code,message}}` | Unique reply to a callCommand. | ADR-0076 |
| `__elur_module_event` | JSON `{module, event, sessionId, data}` | Module event with live subscription in the current epoch; an event emitted during onCommand goes out before its reply. | ADR-0076 |
| `__elur_uiwk` | JSON of the worklet result | A UI worklet finishes or is cancelled. | ADR-0087 |
| `__elur_back` | — | System back (button, gesture or Alt+← on desktop). | ADR-0022 |
| `__elur_deeplink` | `path?query` (scheme and host discarded) | Startup or reopening by link, after evaluating the bundle and draining jobs. | ADR-0022 |
| `__elur_swipe_begin` | — | A back edge-swipe starts (≤ 24 px from the edge) — JS mounts the preview synchronously. | ADR-0013 |
| `__elur_swipe_commit` | — | Released with progress ≥ 33% or flick ≥ 0.3 px/ms. | ADR-0013 |
| `__elur_swipe_cancel` | — | Released below the thresholds. | ADR-0013 |
| `__elur_tab:<id>` | — | Selection of a tab of the shell's native bar; `<id>` = tab id (the ScreenHost registers one handler per tab). | ADR-0022 |
| `__elur_span_href` | span url | Activation of a `spans` `href` (JS decides internal/external). | ADR-0147 |
| `onScroll` | displacement in physical px (decimal) | Legacy scalar channel: root container scroll. | ADR-0055 |
| `onDensity` | display density (decimal) | Legacy scalar channel: once at first layout. | ADR-0055 |
| `onViewportResize` | viewport height (decimal) | Legacy scalar channel: viewport height changes. | ADR-0055 |
| `<attach-event handler>` | envelope JSON `{v, event, origin, ts, data}` (§4.4); a non-envelope payload arrives raw | Event of a node with the `handler` assigned by the `attach-event` op. Includes the reconciler's internal handlers (`__elur_sct:*`, `__elur_foc:*`, `__elur_vscroll:*`) — the host cannot tell them apart. | ADR-0047 |
<!-- /docgen:host-abi-channels -->

### I.3 Globals the bundle registers

<!-- docgen:host-abi-globals -->
| Global | Signature | Contract |
| --- | --- | --- |
| `__elurCallHandler` | `__elurCallHandler(name: string): void` | Dispatches a channel or handler without payload. |
| `__elurCallHandlerWithString` | `__elurCallHandlerWithString(name: string, payload: string): void` | Dispatches a channel or handler with string payload (UTF-8 → JS string lossless, astral included). |
| `__elurFlush` | `__elurFlush(): void` | Pull: the host requests the commit of pending ops (same admission as the frame). |
| `__elurInterruptRecovery` | `__elurInterruptRecovery(): void` | `workletQuota` cap (ADR-0188): the host invokes it after an interrupt abort — the exception is uncatchable, so this hook is what expels the in-flight animation and re-arms the frame. Only exists if the host declared `workletArm`/`workletDisarm`. |
<!-- /docgen:host-abi-globals -->

### I.4 Ordering and environment obligations

<!-- docgen:host-abi-obligations -->
1. The host declares its logical-executor model (`js` sole owner of the runtime, `ui` applying frames and input, `bg` for work, and `compositor` for delegated animation as an optional capability) via `ElurBridge.threadModel`: "S" = js and ui are the same thread; "D" = distinct threads with explicit posting. Never inferred from the engine (ADR-0187). The apply of each flush runs on the `ui` executor, in frame order (ADR-0158).
2. Only `js` touches the runtime: every call into the bundle (eval, `__elurCallHandler*`, `__elurFlush`) happens on it — in profile D each entry is posted to its queue; nothing shares `JSValue`/`JSContext` between threads (in Linux-D ops cross as JSON to a parse-only ui context).
3. Every `bg` executor result re-enters through `js` with the session epoch; if the epoch changed, it is discarded (cooperative cancellation — modules answer `cancelled`).
4. No `js`→`ui` call blocks. Text measurement is pull by `ui` itself during layout (Yoga hook) or uses the text engine with its own instance (`PangoLayout`/`StaticLayout`/`CoreText`/`DirectWrite`) — never a widget latch or `dispatch_sync` to main.
5. Anti-reentrancy: a host→JS callback while an `applyFrame` is in progress is queued — a `JS_Call` is never nested over the apply's stack (in profile D the queue provides it; in S the explicit guard demands it).
6. Before the bundle: install `ElurBridge` (with `engine`, `platform`, `bridgeAbi`, `threadModel`) and `console.log/warn/error` towards the host log. Do not install `setTimeout`: the backend puts it over `setTimer`.
7. Install `__elurRandom(len) → ArrayBuffer|TypedArray` before the bundle: synchronous OS CSPRNG (/dev/urandom on Linux/Android; SecureRandom on Android). Without it, `crypto.getRandomValues`/`randomUUID` fail closed (ADR-0198) — never weak bytes.
8. Evaluate the signals bundle and then the app bundle, and drain the jobs queue (Promises) after each runtime entry before returning to the host loop.
9. Wire strings in lossless UTF-8 in both directions; wire numbers with locale-independent formatting and parsing (ADR-0160). Host-emitted JSON conforming to RFC 8259 (escaped controls).
10. Every callCommand receives exactly one response; `session_reset`/shutdown cancels what is in flight.
11. After `__elur_close` nothing more is dispatched to the session; a new session over the same context re-registers its globals.
<!-- /docgen:host-abi-obligations -->

### I.5 Declaring conformance

1. Implement I.1–I.4, Appendix E (decoder if using `flushBinary`, or the `flushOps`/`flush` objects) and the module registry of Appendix F, plus the `elur.tck` contract module registered only for `elurTck*` bundles.
2. Make the host accept a bundle directory and the app bundle name, and dump `console.log` to its output.
3. Run `bun cli/run-tck.mjs --host "<command with {dir} and {name}>" --report report.json`. The runner regenerates the TCK bundles, rejects a runtime whose versions do not match the current contract and writes the report: contract, declared runtime (engine, platform, `bridgeAbi`, capabilities), per-lane checks, commit and date.
4. Publish the report. A host is conformant at the level its report demonstrates; until a third party has done it, the TCK is contract regression — see [`TCK-CONFORMANCE.md`](TCK-CONFORMANCE.md).

## Appendix J. Layer 8 — SDUI / A2UI (`SDUI_VERSION` 1 & v2, ADR-0182 · ADR-0227..0238)

The implemented server/agent→client lane (ADR-0182; reference consumer `examples/sdui-demo`, ADR-0184; security model ADR-0185; SDUI/A2UI v2 AI-Native Standard ADR-0227..0238). External normative documents: `SDUI.md` (repo root) and `spec/elur-sdui-spec/` (independent multi-language standard + JSON Schemas + golden vectors). Hard rule shared with A2UI: **UI travels as data, never as executable code** — remote `kind:"js"` handlers are rejected; the only computation that travels is the `src` of `doc.worklets`, bounded by quotas and covered by the envelope signature (§J.6).

### J.1 Architecture

```mermaid
flowchart LR
    SRV["Server / agent<br/><i>gateway · POST /serve</i>"] --> ENV["SduiEnvelope<br/><code>doc · signals · sig</code>"] --> SIG["Signature + keyring<br/><i>Ed25519 · kid</i>"] --> VAL["validateEnvelope<br/><i>schema · grants · quotas</i>"] --> LOW["lowerDocument<br/><i>dialect → IR</i>"] --> REC["Reconciler<br/><i>same pipeline as the app</i>"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    class SRV,ENV,SIG,VAL,LOW,REC impl
```

The envelope is untrusted input at every arrow: the signature authenticates the emitter, validation bounds what the document can request, lowering produces the same IR as the local app. The gateway is a pure function (`serveEnvelope`) wrapped in an HTTP process; nothing in the pipeline lives only on the server.

### J.2 The envelope

Versioned `SduiEnvelope` (`sdui` = `SDUI_VERSION` 1, **independent of `IR_VERSION`** — the dialect lowers to IR before the reconciler, so an IR bump does not break the wire):

| Field | Type | Signed? | Role |
| --- | --- | --- | --- |
| `sdui` | number = 1 | — (verified before signing) | wire version |
| `doc.root` | RichNode | yes | tree in rich dialect |
| `doc.handlers` | Record&lt;name, HandlerDescriptor&gt; | yes | named descriptors — remote `kind:"js"` forbidden |
| `doc.worklets` | Record&lt;name, {src, capture, cesm?, release?}&gt; | yes | the only computation that travels (§J.6.3) |
| `doc.transitions` | Record&lt;name, TransitionDef&gt; | yes | nav transitions by name |
| `doc.machines` | Record&lt;name, SduiMachine&gt; | yes | flat statecharts → homonymous signal |
| `signals` | Record&lt;name, value&gt; | yes | initial state materialized at mount |
| `requires` | {nodes?, intents?} | yes | **declaration** of use — never a grant |
| `manifest` | SduiManifest | yes | surface generated from the `NativeModuleDef`s (negotiation) |
| `etag` | opaque string | yes | conditional cache validator (§J.5 transport) |
| `ttl` | seconds | yes | freshness (`envelopeFresh`) |
| `seq` | integer ≥ 0 | yes | monotonic anti-replay per signer (§J.6.2) |
| `notAfter` | epoch-ms | yes | signed expiry |
| `sig` | {alg:"ed25519", key, sig, kid?} | — | signature over `canonicalJson(env−sig)` |

`canonicalJson` is RFC 8785 (JCS) deterministic JSON — byte-stable across JS, Go and native engines. Since the signature covers `seq`/`notAfter`/`etag`, an attacker cannot strip them without invalidating it. Strict validation before touching the reconciler: schema/version/capability errors → `sdui.*` diagnostics with `rule`/`class`/`severity`, never a late throw or partial mount.

**Wire v2 (`sdui: 2`, ADR-0227..0238, `0.3.x`)** extends the v1 envelope (kept backward-compatible) with:
- **Domain-separated RFC 8785 JCS signing** (`"elur-sdui-v2\0" || jcs(env − sig)`) and **context binding** (`docId`, `aud`, `surfaceId`, `tenant`) so an envelope signed for one app/tenant/surface cannot be replayed in another.
- **Trust chain & key management**: `SignedKeyset` (rotated public keys), `DelegationCert` (UCAN-style scope attenuation), and `SignedEpochReset` (signed anti-replay floor reset without local wipe).
- **Control Plane / Data Plane separation**: `/publish`, `/actions`, `/keyset`, `/epoch-reset` require authenticated Control Plane headers (RFC 9421 HTTP Message Signatures, Bearer token or JWT); `/serve`, `/events` (SSE), `/poll` and `/action` operate on the Data Plane.
- **Action integrity (PoP + WYSIWYS)**: `POST /action` carries Proof-of-Possession over the device key and the `frameHash` of the rendered surface state so actions bind to what the user saw.
- **Confidentiality, PQC & batching (ADR-0236..0238)**: field-level encryption via **HPKE RFC 9180** (`X25519 + HKDF-SHA256 + ChaCha20Poly1305`, cross-verified between Node.js and native OpenSSL), **hybrid post-quantum signatures** (`ed25519+ml-dsa-65`, fail-closed when ML-DSA-65 is unavailable), and **Merkle batching** for multi-surface updates.
- **Multi-language servers & TCK**: reference SDKs in TypeScript/JS (`@elurjs/sdui-server`, with Memory/File/SQLite WAL/Postgres/Redis stores and PEM/AWS/GCP/Vault KMS signers) and Go 1.23+ (`server-sdks/go`), certified against the language-agnostic Server TCK (`elur sdui tck-server`).
- **Native SSE & embedded oracle**: native hosts (Android, Linux, Windows) expose `realtime` (SSE with `Last-Event-ID` reconnect, automatic fallback to `/poll`) and `crypto` v1.1 (`hash`, `hpkeSeal`, `hpkeOpen`, `verifyHybrid`); `@elurjs/universal` ships `layout_oracle.wasm` (~422 KB Taffy WASM, Flexbox + CSS Grid, 0.0 px parity with the native CLI; `yoga_oracle.wasm` alias kept) and `<surface-slot>` for embedding live surfaces inside compiled shells (`elur sdui eject` / `promote` graduate screens between both worlds).

### J.3 The rich dialect and lowering

A single DOM-free evaluator (`lowerDocument`) runs in two places: **client** (`mode:"live"` — `when`/`switch` lower to computed `display` bindings: subtree mounted but hidden, state preserved) and **gateway** (`mode:"static"` — evaluates once and serves the winning branch to dialect-less profiles; never executes worklets).

**Total expression-AST** — the expression surface is a closed set; unknown op → `sdui.expr.op`, no implicit branch:

| Class | Ops |
| --- | --- |
| Data | `lit` (opaque, not traversed), `ref` (signal or `result`/`event` local of the `do`-block) |
| Logic | `not`, `and`, `or`, `eq`, `neq`, `if` |
| Order | `lt`, `lte`, `gt`, `gte` |
| Arithmetic | `add`, `sub`, `mul`, `div`, `mod` |
| Aggregates | `concat`, `get` (path), `len` |

**Sequential intents** (executed in order; each with its grant class, §J.6.4):

| Intent | Shape | Authority |
| --- | --- | --- |
| `module` | `{module:"mod.cmd", args}` | invokes host module command → `modules` grant |
| `set` | `{set:signal, value:Expr, from?}` | writes document signal → implicit grant (own state) |
| `emit` | `{emit:name, args}` | action of the app's registry → `emit` grant |
| `nav` | `{nav:path \| {path, params, transition}}` | navigation → `nav` grant by prefix |
| `send` | `{send:{machine, event}}` | statechart transition → `send` grant |
| `http.request` | via `module` | egress → `hosts` grant (host[:port], case-insensitive) |

Additionally: `list:{items,fields,renderItem}` — serializable row template with field context (`{expr:{ref:"field"}}` binds to the item's `fields`, never to envelope refs); it is the contract's list mechanism — **there is no `each` directive on the wire** (ADR-0138). `doc.worklets` are referenced by `scrollFx`/`rowFx`/`dragFx` markers. `doc.machines` materializes one homonymous signal per machine; `send` applies `cond` (Expr) as guard and `do` chains intents (anti-loop bound of 16).

### J.4 Negotiation and downlevel

`serveEnvelope(env, profile)` decides by `SduiProfile` `{sdui, ir, platform, caps, manifestDigest}` — compatibility is resolved **at the server**, never by client posture:

| Profile declares | Result |
| --- | --- |
| current `sdui` + dialect | `live` — envelope as-is |
| current `sdui`, lower `ir` | `static` + `downlevelDocument` by steps `STEPS[to]` (chain 10→1, each step with its ADR; missing step → rejection `sdui.downlevel.*`, future `ir` → rejection) |
| absent/future `sdui` | rejection (409 negotiation / 400 policy) |

Per-node `fallback` substitutes types without materialization on the profile's platform. Different manifest → warn `sdui.gateway.manifest`, never tacit approval. **`manifestDigest` (FNV-1a) is negotiation, never authentication** — it is not a security boundary (§J.6.6). Continuous contract obligation: every `IR_VERSION` bump adds its step.

### J.5 Transport, cache and signature

`elur sdui gateway --port`: `POST /serve {doc, profile, etag?}` — the server owns the store. Client `etag` = conditional validator (304 without body if current; the cached copy belongs to the consumer — `materializeServed` refuses to mount it without payload); `ttl` (seconds) = freshness since fetch — absent/0 → always revalidate, and a restore never mounts a stale copy without revalidating. `etag`/`ttl` are **cache, not security**: they do not prevent replaying an old signature — anti-replay is `seq`/`notAfter` (§J.6.2). `--require-sig --pubkey` verifies at the server as filtering courtesy; the deciding policy is the **client's** (`SduiPolicy`, §J.6).

In embedded hosts verification goes through the host module `crypto.verify` (`verifyEnvelopeViaModule` — one call: resolve ambient → moduleVerifier → verify; Ed25519 via Conscrypt or `eddsa` provider on API<33; real `isSupported()` probe decides — without capability → `sdui.sig.unavailable`, never a mute module nor a pass by transport).

### J.6 Security model (ADR-0185 + hardening ADR-0188/0189)

**Trust boundary**: the signature proves *who emitted* the envelope, not that its content is safe. All policy lives in the client (`SduiPolicy` in the composition root): the wire cannot self-grant anything — `requires`/`manifest` are declarations of use, not grants.

| Threat | Defense | Diagnostic | Residual limit |
| --- | --- | --- | --- |
| Unsigned envelope under policy | `requireSig`/`trustedSigners` in the client — rejection by default, not a server flag | `sdui.sig.absent` | without configured policy there is no boundary |
| Downgrade `live`→`static` | `mode:"static"` rejected under policy (flat IR does not travel signed) | `sdui.sig.absent`/`invalid` | — |
| Substituted key (`kid` points elsewhere) | pin checked **after** verifying | `sdui.sig.untrusted` | — |
| Replay of valid old signature | monotonic `seq` per signer + signed `notAfter` + durable floor `SeqStore` (J.6.2) | `sdui.env.rollback`/`expired`/`seq.persist` | restoring a kv backup reopens the window (declared; wipe = reset) |
| Intent outside grant | `grants` per signer, static check at validation — including the `worklets` class | `sdui.grant.*` | without grants everything is allowed to the signer |
| Egress to arbitrary origin | `hosts` allowlist in grants + `httpTransport` + **per-hop** redirect re-check in the host + default-deny reserved ranges + **DNS pinning** (the connected IP is the one from the validated response — ADR-0189) | `sdui.grant.hosts`/`sdui.http.host`/`egress_denied` | no multi-IP fallback with pin (declared); the envelope fetch itself belongs to the consumer |
| Infinite/giant worklet | literal form (dual-oracle verified) + 8 KiB + globals + forbidden `import()` + identifier captures + intrinsics lockdown in UI context + native interrupt/heap/stack + main-runtime quota on Linux + **dedicated Worker with watchdog on web** (ADR-0189) | `sdui.worklet.{size,form,src}` | thread isolation, not realm isolation, on web; worker egress left to CSP (§J.6.5) |

**J.6.1 Signature and keyring.** `sig.kid` identifies the key. `policy.trustedSigners` is the client keyring — `Record<kid,pubkey>` (rotation by kid; revoke = delete the entry) or a list of pinned pubkeys. The pin is checked **after** verifying: a `kid` resolving to another key → `sdui.sig.untrusted`. Rejection by default: active policy + unsigned envelope → `sdui.sig.absent`; without injected `VerifyFn` → `sdui.sig.unavailable`; `mode:"static"` under policy → rejected (also with `seqs` active — the downgrade cannot skip the floor).

**J.6.2 Anti-replay.** `envelope.seq` (integer ≥0, signed): with `policy.lastSeq` or `policy.seqs` the doc must carry `seq` (`sdui.env.seq` if missing) and `seq <= floor` → `sdui.env.rollback`. `envelope.notAfter` (epoch-ms, signed): expired → `sdui.env.expired` — freshness hint, depends on the device clock; `seq` is the real defense.

**Durable floor (ADR-0188)** — `policy.seqs: SeqStore` (`src/sdui/seqStore.ts`, DOM-free) persists the last accepted `seq` per signer:

- The effective floor is `max(lastSeq, seqs.read(kid))` — the worse of the two wins.
- The client **awaits** `seqs.write(kid, seq)` *before* accepting the envelope: write failure → `sdui.env.seq.persist` and the document does not mount — accepting without persisting would reopen the window at cold start. It is only written with verified signature: an unsigned doc never raises the floor.
- `kvSeqStore(kv, prefix)` implements it over the kv module (one `prefix+kid` key per signer; corrupt value → `null`, degrades to flat policy). `wipeSeqStore` is the intentional trust reset.
- **Restore/wipe rule**: restoring a kv backup is a floor rollback — the replay window reappears by construction until the next envelope; wipe documents the correct path.

**J.6.3 Worklet quotas** — eight layers, all fail-closed:

- **Size**: `SDUI_WORKLET_MAX_SRC` = 8192 → `sdui.worklet.size`.
- **Form**: `src` must be a literal function (`function…{…}` or `params => body` ending at its `}`) — evaluating `return (src)` would execute an IIFE in the materializer with no budget (measured on-device: 100% spin on the JS thread). `isWorkletSrcLiteral` → `sdui.worklet.form`. **Dual oracle (ADR-0188)**: the scanner is differentially verified against `@babel/parser` (accept ⇒ pure literal or does not even parse) + `fast-check` fuzz of ~40k cases; it caught three real false-passes (comma tail after arrow, keyword-boundary `functionx`/`asyncfunction`, tail-operator after block). Frozen corpus in parity.
- **Globals**: the worklet evaluates with ambient names shadowed to `undefined` (`globalThis`/`self`/`window`/`global`, `Function`, `eval`, `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `importScripts`, `Worker`, `postMessage`, timers, `Promise`, `require`/`process`/`module`/`exports`, `Proxy`/`Reflect`/`SharedArrayBuffer`/`Atomics`, alternative egress/comms — `navigator` *sendBeacon*, `WebTransport`, `BroadcastChannel`, `MessageChannel` — storage — `indexedDB`, `localStorage`, `sessionStorage`, `caches` — `WebAssembly`, DOM surface — `document`/`location`/`history`, `Image`/`Audio`, `open`, `addEventListener`, observers, `requestAnimationFrame` — and host internals: `ElurBridge`, `ElurSharedMemory`, `__elur_*` including `__elurInterruptRecovery` — invocable to expel others' animations) under a `"use strict"` wrapper — `this` is `undefined`; all call sites invoke `.call(void 0,…)` (a member-call delivered the runner's internal object as `this`). Captures bound only to declared signals → `sdui.worklet.signal`.
- **Payload and param-list (ADR-0189)**: dynamic `import()` is forbidden at every compilation frontier (`hasDynamicImport` — it is syntax, not a shadowable name: the imported module would run with real globals) → `sdui.worklet.src`; and `capture` locals must be valid identifiers (`isIdentName` → `sdui.worklet.signal`) — they travel as parameters of the compiled factory and a non-identifier name injected syntax into the list. The frontier contract lives in `src/animations/workletForm.ts` (form + shadows + import + ident) — shared by main realm, native UI context and web Worker.
- **Intrinsics (native UI context, ADR-0188)**: the prelude runs in an IIFE with its functions unreachable after installation — `eval`/`Function`/`globalThis`/timers/`__uiwk*` removed from the global object, intrinsics frozen and the `.constructor`s of Function/AsyncFunction/GeneratorFunction/AsyncGeneratorFunction poisoned via `defineProperty`; compilation by the native `__uiwkCompile` and mirror form-check in the prelude itself. The internal registry lives in the native map `g_fns` — one worklet cannot sabotage another's. Verified by 54 escape probes in parity (constructor×4, direct/indirect eval, intrinsics mutation, registry sabotage, legitimate cases).
- **CPU/memory/stack (native UI context)**: the UI context's QuickJS-ng installs `JS_SetInterruptHandler` + `JS_SetMemoryLimit` 8 MiB + `JS_SetMaxStackSize` 256 KiB. The budget is measured in interpreter *polls* (~10k jumps per poll): `UIWK_POLLS_PER_CALL` 5000 per JNI call and `UIWK_POLLS_PER_FN` 200 re-armed before each invocation. Exhausted → `InternalError` → worklet removed. Real unit bug fixed (ADR-0185): the original budget was counted as ops and came out at ~4×10⁹ — ANR at 5 s measured.
- **CPU (main runtime — Linux, ADR-0188)**: `workletQuota` cap (`ElurBridge.workletArm(polls?)`/`workletDisarm`, `ELUR_WK_POLLS_PER_FN` 200) + `JS_SetMemoryLimit` 64 MiB + `JS_SetMaxStackSize` 2 MiB on the main runtime **and** on the parse-only context of profile D. The abort is **uncatchable** (`JS_SetUncatchableError` — neither catch nor finally run, and the `src` cannot intercept it): the handler self-disarms when firing, the animation is marked `inFlight` and the host invokes `__elurInterruptRecovery` to expel it and re-arm the frame — without freezing the runner or its sisters (TCK `quotaLane`: 42/42 in profiles S and D).
- **CPU (web, ADR-0189)**: eligible worklets (literal `src`, no `import()`, declared identifier captures) run in a dedicated `Worker` (`backends/web/workerRunner.ts`) with the same model as the native UI context — re-evaluation of `src` against `.value` proxies per capture, eased timing on the main thread, writes returned batched per frame (+1 frame latency, declared). The quota is **watchdog + `terminate()`**: a tick batch without response within `budgetMs` (48 ms default) declares the worker hung and kills it — the Worker is the isolation unit, same uncatchable pattern; `finished` rejects `worklet aborted (cpu quota)`, responses from dead generations are discarded by `epoch` and the next `animate()` re-creates a clean worker. The worker prelude carries the mirror lockdown of the native one (shadows by parameter + strict wrapper + poisoned ctors + deleted globals + frozen intrinsics; `Function` is kept — the only compilation path on web). Worklets with closure captures (`__mainCaptures`), non-literal or in `Worker`-less environments fall back to the internal `MainThreadRunner` — declared fallback with single warn, installed by `mountWebApp`/`hydrateUniversal` (verified: real protocol in isolated realm, kill, respawn, four fallback paths — 11 tests).

**J.6.4 Least privilege per signer.** `policy.grants: Record<kid|key, SignerGrants>` — policy with active grants and signer without entry → `sdui.grant.scope` (`grants:{}` = deny everything). Classes: `modules` (`"mod.cmd"` exact or `"mod.*"`), `emit`, `send` (machines), `nav` (prefixes), `hosts` (`module:http.request` egress — `host[:port]` case-insensitive; `u@h` and authority-less URLs do not slip through) and **`worklets`** (ADR-0188 — allowed names or `"*"`; default-deny when `grants` exist → `sdui.grant.worklet`: an agent-emitter signs only data and declarative intents without putting `src` in the engine). The check is **static at validation** — a document outside its grant does not mount, it does not "fail at execution". For no-code effects the `Expr` AST covers `min`/`max`/`abs`/`clamp`/`lerp`/`interpolate` (strict — finite only, invalid → `null` — within `EXPR_MAX_DEPTH`/`_NODES`): a scroll-fx by interpolation travels as data through the already-verified channel. Defense in depth at transport: `httpTransport(entry,{allowHosts})` filters again before invoking the module.

**J.6.5 What it does NOT cover** (declared):

- *Malicious signer*: the keyring decides who may emit; a legitimate but hostile signer is only bounded by grants/quotas.
- *Thread isolation on web*: the `Worker` shares the process — CPU is covered by the watchdog, but runaway memory takes down the whole worker (recoverable) and the worker's own egress is left to the prelude's shadowing+lockdown (`fetch`/`importScripts`/`navigator.sendBeacon`/`WebTransport`/comms/storage/`WebAssembly` forbidden by name; platform APIs not yet named in `SHADOWED_GLOBALS` remain reachable — the last mile is the host's CSP, `script-src`/`worker-src`, normative recommendation). Without `Worker` available, worklets fall to the main thread **without quota** — declared fallback with warn, same hole as hosts without the `workletQuota` cap (declared by capability, never silence).
- *Shared main realm*: intrinsics lockdown is of the dedicated UI context and the web Worker; in the app realm the frontier is signature + grant + form + quota — mutating intrinsics there would mutate the consumer's prototypes.
- *Distributed revocation*: the keyring is local — no CRL/OCSP; revoking = updating the client policy or the signer's `expiresAt`.
- *Backup restoration*: a kv restore reopens the replay window by construction (J.6.2) — `wipeSeqStore` is the declared reset.
- *DNS pinning — cost*: the connection is pinned to the first IP of the validated response (ADR-0189); the stack's multi-IP fallback is lost — a dead pinned IP yields `network`, no retry to another IP of the same response.
- *Origins of the document fetch*: the allowlist covers `http.request` egress by intents; the envelope fetch itself is the consumer's responsibility (TLS/pinning outside the contract).

**J.6.6 What is NOT security**: `manifestDigest` (FNV-1a) negotiates capabilities, it does not authenticate. `etag`/`ttl` manage cache, they do not prevent replay. The presence of `sig` does not imply trust without a keyring — `sig` with unknown `kid` under policy is rejection, not a warning.

### J.7 Consumer and A2UI adapter

`examples/sdui-demo` closes the cycle on-device with full policy: negotiate (`http`+`crypto` auto-declared by import, ADR-0100) → profile with digest → `POST /serve` → `verifyEnvelopeSignature` + `checkTrustedSigner` (keyring `kid:"demo"`) → `validateEnvelope` (seq/notAfter/grants/worklet form, `grants.worklets` included) → `mountEnvelope` → reconciler (multi-root: `parentId:0` has persistent root in the Taffy layout mirror). The anti-replay floor is durable: `kvSeqStore(kv)` over the auto-declared kv module — a cold start does not reopen the replay window (§J.6.2). Failures → error document mounted with the `sdui.*` diagnostics — never the rejected document.

The **A2UI adapter v0.9/v1.0** (`src/sdui/a2ui.ts`, ADR-0222) translates the agent stream (`createSurface`/`updateComponents`/`updateDataModel`/`deleteSurface`) into envelopes of the same pipeline — **A2UI messages inherit exactly the same security model**: data model → signals by JSON Pointer (RFC 6901), `ChildList` with template → `list`, `action.event` → `a2ui.action` with resolved context (+ `userMessage` v1.0), `action.functionCall` → `a2ui.function` (the host decides, never eval), inputs with two-way binding. **The dialect is fixed per surface** in `createSurface` (`version` or catalog URL; no hints → 0.9): in 1.0 the directives are `@path`/`@call`/`@index`, plain `{path}`/`{call}` are **literals** (escape `@@→@`), mixins travel prefixed (`@checks` → DynamicBoolean/`ValidationResult`, `@accessibility` → semantic props, `@catalogId` → strict resolution component→surface→error, no version mixing), `createSurface` accepts `components`+`dataModel` inline, `updateDataModel` requires `value` and `null` deletes, `theme` is rejected with warn and duplicate `surfaceId` is an error. **Bidirectional RPC v1.0** without eval: `callRendererFunction` only invokes host-registered handlers → `rendererFunctionResponse`/`error{code,functionCallId}`; `callAgentFunction`/`agentFunctionResponse` travel through the `takeOutbound`/`onOutbound` queue with `callId`. Declared subset of the basic catalog in the JSDoc — without honest mapping → `sdui.a2ui.{component,function,catalog,directive}`, never silence.

### J.8 Hard rules and declared deferrals

Hard rules (all verified by tests and on-device):

1. UI travels as data; remote `kind:"js"` is always rejected.
2. Signature policy lives in the client; the server verifies only as courtesy.
3. Strict validation before the reconciler; fail-closed with `sdui.*` diagnostics, never late throw or silent degradation.
4. `seq`/`notAfter`/`etag`/`ttl`/`worklets.src` covered by the signature.
5. Static grants: a document outside its grant does not mount.
6. Fail-closed worklet quota in three engines (form/size/globals) + native interrupt in the UI context + main-runtime quota where the host declares it (Linux `workletQuota`; the abort is uncatchable — the host recovers, not the JS `catch`).
7. `manifestDigest` is never authentication; `etag`/`ttl` are never anti-replay; durable anti-replay is `seq` + persisted `SeqStore` (wipe = explicit trust reset).

Declared deferrals: downlevel steps for future `IR_VERSION` bumps (continuous obligation §J.4); `crypto.verify` on real API<33 certified by `eddsa` provider on API 35 — the lower emulator is missing; real worklet sandbox (exposed prototypes); CRL/OCSP for revocation (mitigated by short-lived `SignedKeyset` + `DelegationCert` expiry); native ML-DSA-65 verification inside host C++/JVM bindings (hybrid `ed25519+ml-dsa-65` fails closed today until host PQC libraries land); TCK passed by a third-party host (see the companion document — npm publication and the public repo are already resolved: `@elurjs/universal` and `@elurjs/sdui-server` on the registry).

**A2UI v1.0 closure (ADR-0233..0235, `0.3.x`)**: all six v1.0 deferrals from ADR-0222 are now **implemented and verified**: `@index` in `list` templates (`lower.ts`), `Slider.steps` → native `step` prop across all four applicators (Web, Android `SeekBar`, Linux `GtkAdjustment`, Windows `Slider.StepFrequency`), `ValidationResult.{code,severity}` propagation in `@checks`, `allowedParents`/`allowedChildren` structural enforcement, signed custom catalog registry (`defineCatalogComponent` / `createCatalogRegistry`), and bidirectional RPC wiring (`/rpc/agent`, `/rpc/response`) alongside MCP Streamable HTTP (`/mcp`), AG-UI (`/interop/ag-ui`) and A2A (`/.well-known/agent.json`).

### J.9 Declared verification

| Lane | Result |
| --- | --- |
| Unit vitest | `test-sdui-security` 55 cases; full suite <!-- docgen:test-counts -->**148 files, 1494 tests**<!-- /docgen:test-counts --> |
| qjs/Hermes parity | `sdui-security.js` 24/24 on both engines (correct toolchain pair — `hermesc` from the same checkout, ADR-0072); HBC 99 regenerated |
| On-device API 35 (emulator) | signature by `eddsa` provider, 304 over etag, live `list-update`/`list-splice` in RecyclerView, worklet in UI context driving `opacity` by real scroll (pixel), statechart `observando→midiendo→publicado`, A2UI surface → `a2ui.action` with context |
| Measured security on-device | literal `while(true)` → `InternalError: interrupted`, worklet removed, app ~3% CPU; malicious IIFE → `sdui.worklet.form` without evaluating; signature from another key under `kid:"demo"` → `sdui.sig.invalid`/`untrusted` on screen |
| Live gateway + MCP (ADR-0218 · ADR-0227..0239) | `/serve`+`/publish`+SSE+poll+`/action`+`/rpc/agent`+`/mcp`+`/interop/ag-ui`+`/.well-known/agent.json`; `elur sdui mcp` stdio with 12 tools (`sdui_catalog`/`schema`/`validate`/`lower`/`render`/`inspect`/`simulate`/`diff`/`publish`, `a2ui_inspect`/`publish`, `sdui_actions`) + MCP Resources/Prompts + PNG/SVG wireframe preview (`renderPreview: true`); native `realtime` SSE + `crypto` v1.1 verified live on Linux GTK4 (Xephyr + OpenSSL HPKE ↔ Node.js), Android unit tests, Windows CI build, and Taffy `layout_oracle.wasm` (~422 KB, Flexbox + CSS Grid, 0.0 px parity) |
| Scaffold `--mode universal-ai` / `--template sdui` | Single-app (`--server none`) or multi-language workspace (`--server ts\|js\|go`, `--auth dev-token\|rfc9421\|jwt`, `--store memory\|sqlite\|postgres\|redis`) with `elur.workspace.json`, `contracts/`, `app/` (`<surface-slot>`), `server/`, Ed25519 keys, per-client MCP configs (`.mcp.json`, `.vscode/mcp.json`, `.agents/mcp_config.json`, `.cursor/mcp.json`, `opencode.json`), `docs/skills/elur-sdui-mcp`, and `elur sdui tck-server` — published lockstep across 7 npm packages + Go SDK `server-sdks/go@v0.3.1` |

---

*End of the Architecture Specification. For conformance levels and host certification see [`TCK-CONFORMANCE.md`](TCK-CONFORMANCE.md); for measured evidence, platform matrix, comparison, risks and project status see [`EVIDENCE-AND-POSITIONING.md`](EVIDENCE-AND-POSITIONING.md).*

