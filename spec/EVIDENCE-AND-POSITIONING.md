# Elur Universal — Evidence and Positioning

> **Informative companion document** — part of the Elur Universal specification set together with [`ARCHITECTURE-SPEC.md`](ARCHITECTURE-SPEC.md) (normative) and [`TCK-CONFORMANCE.md`](TCK-CONFORMANCE.md) (normative conformance).
> License: CC-BY-4.0 (document) + OWFa 1.0 (patents) — see `LICENSE-SPEC.md` at the repository root.
> This document is the **living companion**: everything volatile — measured results, support matrix, evidence ledger, comparison with alternatives, risks, project status, declared debt and the ADR registry. Nothing here is normative; conformance is defined only by `TCK-CONFORMANCE.md`. Figures declare date and environment; they age and are re-measured.

## 1. Testing infrastructure — measured results

The conformance levels themselves are defined in [`TCK-CONFORMANCE.md`](TCK-CONFORMANCE.md). What follows is the project's internal QA pyramid — ordered by ROI, from cheapest/most stable to most expensive/fragile — with its measured state:

| Level | What it validates | Infrastructure | State |
| --- | --- | --- | --- |
| Unit | IR, signals, reconciler, transport, router, modules, state | vitest + jsdom in `tests/unit/` — <!-- docgen:test-counts -->**153 files, 1494 tests**<!-- /docgen:test-counts --> | Verified (<!-- docgen:unit-measured -->2026-11-20<!-- /docgen:unit-measured -->) |
| Engine parity | The same test in QuickJS-ng and Hermes | `tests/parity/` + `tests/stress/` — **<!-- docgen:parity-runs -->128/128<!-- /docgen:parity-runs --> runs, 0 fail**; `tests/parity-negative/` meta-tests that the runner detects failures (no-marker, zero-asserts, rejects-async) | Verified |
| Wire corpus | Byte-exact vectors of the binary transport | `cli/gen-wire-corpus.mjs` + lanes — **24/24 exact cases** on both engines | Verified |
| Wire property tests | Arbitraries derived from `wireSchema` (P1–P4) | fast-check + mirror decoder — caught `str16` overflow | Implemented (ADR-0119) |
| Native & WASM layout oracle | L1 Flexbox + CSS Grid Level 1 on Taffy 0.14 behind `native/layout/elur_layout.h` | `native/layout-taffy/` + `tests/layout/corpus/` — **43/43** (31 L1 + 12 CSS Grid, 0.00 px CLI↔WASM 422 KB drift) + C-ABI harness (`c_abi_test.c`) | Verified (ADR-0239) |
| Web layout oracle | The same corpus as real CSS Flexbox & CSS Grid in Chromium + web-only cases (`corpus-web/` — scroll-driven like `sticky`) | `cli/layout-oracle-web.mjs` — **41 ok, 6 documented Flexbox L1 divergences, 0 fail** (12/12 CSS Grid cases match Chromium with 0 divergences) | Verified (ADR-0144/0239) |
| Divergence budget | Count by class of the 3 sources (corpus + capability + structural) against the budget | `cli/check-divergences.mjs` + `tests/unit/test-divergences.test.ts` — <!-- docgen:divergences -->62 divergences: 7 normative, 55 approximations, 0 accepted bugs (sources: 6 geometric + 50 capability + 6 structural)<!-- /docgen:divergences --> | Implemented (ADR-0146) — gate in CI `core` |
| Geometric parity | web ↔ Android rects by id, pinned clock | `cli/visual-parity.mjs` + committed golden — **168/168, 0 divergent** | Verified (ADR-0139/0143) |
| TCK session | Session states, queue and coalescing, envelope, errors, T4 of the wire — passes **without a host**; in a host adds the host lane: declared identity (`engine`/`platform`/`bridgeAbi`), real frame, timers and commit ack | `tests/tck/entry.ts` | Implemented — 29/29 in qjs and hermes; **40/40 on the Linux host** (session + `sched` interleaving lane, both S and D profiles — ADR-0187; `quotaLane` 42/42 — a lane apart from the 40/40 session, ADR-0188); on **Android** verified on-device 35/35 + modules 18/18 through the real bridge (2026-10-13, Xiaomi charoite) |
| TCK modules | Host registry: negotiate, canonical errors, permissions, events and their gate, cancel, handles, epoch, hostile-string echo, zero invalid payloads — the lane that certifies the host | `src/native/tck.ts` + `tests/tck/modules.ts` | Implemented — **17/17 on Linux** with `elur.tck` in C++ (2026-10-12); **18/18 on physical Android** (Xiaomi charoite, 2026-10-12) |
| TCK semantics (T4) | Vocabulary, materialization table and wire opcode 24 (JS side, inside the session lane); OS materialization is observed by the platform harness | `tests/tck/entry.ts` | Verified (JS) |
| TCK platform on-device | IME, TalkBack, scroll, geometries, lifecycle, energy, CESM ring, binary codec | `docs/benchmarks/` + adb — verified on physical device 2026-10-04 (Xiaomi API 36); Linux lane by `cli/tck-platform-linux.mjs` (AT-SPI + XTest + captures) — **36/36** (2026-10-12, ADR-0176/0177/0179/0181); events lane on physical Android by `cli/tck-events-android.mjs` (`ElurEventsTckTest`, real UiDevice) — **10/10** (2026-10-13, charoite API 36, ADR-0179) | Verified |
| TCK platform Windows (UIA) | UIA structure of the materialized tree, semantic props (`label`→`AutomationProperties`), focus, scroll, geometries, captures, lifecycle — input by `mouse_event`/`SendInput` + PowerShell | `cli/tck-platform-windows.mjs` + `tck-windows-uia.ps1` on the VM — verified **25/26 on Windows 11 23H2** and **25/26 on Windows 10 22H2** (2026-11-20, VirtualBox; app-local binary with `vcruntime140`/`msvcp140` on Win11, `elurSignals.js` synchronized on Win10) — only fail `TCK-EV-PAN`: injection does not generate `ManipulationDelta`/`PointerMoved` in the XAML island (declared gap — requires touch hardware, see gestures in [`ARCHITECTURE-SPEC.md`](ARCHITECTURE-SPEC.md) §8/ADR-0220) | Verified |
| e2e web | Router, SSR, hydration | Playwright (real Chromium) | Implemented |
| Stress | 10K×2 heap, 300 swipes, list permutations | adb scripts + lanes | Implemented |

### 1.1 What is already falsified by third parties (2026-11-20)

**The complete consumer lane.** **PetRutine** (`mi-demo`) is the first app built by someone other than the author using only the public npm packages (`elur create --template sdui` over `@elurjs/universal@0.1.13`, without access to the framework repo): the same `src/app.ts` runs on web, Android and native Windows (WinUI 3 compiled and launched on their machine — `hostInit ok`/`eval app 1` in `elur-run.log`). That is: the spec already produces real apps in third-party hands; the remaining gap is the third-party **host** (own applicator + TCK report), not consumption. See [`TCK-CONFORMANCE.md`](TCK-CONFORMANCE.md) for the standard this evidence is measured against.

### 1.2 On-device evidence of batch ABI 9/10 — Closed (2026-10-04)

Run on physical device (Xiaomi charoite 25100RA69G, API 36) certifying on device what v5.0 declared pending:

- **CESM ring via JNI**: `TCK-END passed=16` includes the check "binary codec: echo traveled by {$bin} marker" — args travel through the `tck.bin` ring (CesmIo → `cesmRing*ByName` JNI → `Ring.h`).
- **`update-semantics` end-to-end**: TCK session `passed=28` + `ElurSemanticsTest` — label→contentDescription, role→roleDescription, live→accessibilityLiveRegion, checked/selected/disabled/hint/accessible=false materialized in the real `AccessibilityNodeInfo`.
- **`composition` protocol with real IME**: `ElurImeTest` drives an `InputConnection` — `setComposingText` opens the SPAN_COMPOSING span, the programmatic `value` echo is deferred, phases reach JS and `commitText` applies the deferred value.
- **Binary codec `elur.binary-codec`**: `tckModuleDef.binaryCodec` over the `tck.bin` region; captured bug fix — early `codecInvoke().cancel()` is no longer lost (`early` gate).
- **Instrumentation**: `connectedDebugAndroidTest` 6/6 on physical — ATF + UIAutomator cold-launch + Macrobenchmark with valid traces (cold 991/966/955 ms, warm 402/350/274 ms).

### 1.3 Case study: `examples/mareas` — the real app as oracle

Mareas (tide table, A Coruña) is the reference app that validates the framework against a real product instead of isolated tests. The documented motivation: the first version dragged "patched" code — per-platform patches and manual wiring no developer would write — plus web↔Android visual divergences. The universal rewrite (2026-10-06/07) removed **all** the patches.

**What the app uses** (zero `if (platform)`): file-based routes `app/` with `_layout`, `generateStaticParams` in `/puerto/[id]`, `href` navigation without `@press`, `createTheme` (`system`/`day`/`night`, `persist:"mareas.theme"`), `persisted()` in favorites/locale/units, `clock()`, i18n zones with DST (`Atlantic`/`Canary`…), DejaVu fonts registered in `elur.app.json` (same TTF on both targets), native lists with `ui` templates, `stateStyle`, ambient modules `@elurjs/kv`/`@elurjs/location`/`@elurjs/i18n` without manual registration.

**Successful tests — verified 2026-10-07**:

| Test | Result |
| --- | --- |
| Typecheck (`tsc --noEmit`) | Clean |
| Unit suite and engine parity | Current figures in §1 (generated from code and re-measured in CI) — not duplicated here |
| Android Kotlin compilation | After fixing the `TextView` import in `ElurRowYoga` |
| Geometric parity web↔Android | `web=168 android=168 common=168 divergent=0` (tol ±1dp, text ±8, viewport 390dp, pinned `--now`) |
| Golden web↔baseline | `nodes=168 divergent=0 new=0 removed=0` (±0.5px) |
| Layout oracle in Chromium | 29 ok + 6 documented Yoga↔CSS divergences (`web-divergences.json`), 0 fail |
| Build `--ssr` + generated server | `dist/ssr/server.js` serves the complete app; `dev --ssr` rebuilds and restarts in watch |
| SSR theme without flash | cookie `mareas.scheme` → `data-elur-scheme="dark"` + night palette in the served HTML; `Accept-CH`/`Critical-CH`/`Vary` emitted |
| On-device persistence | `mareas.theme:"night"` survives `force-stop`+relaunch; `favorites`/`lang`/`nearest`/`unit` in `elur_kv.xml` |
| `href`-only navigation Android | Tap on card → `/puerto/[id]` without explicit handler |
| Live theme Android | `Sistema`→`Noche` reactively recolors the whole palette |
| Inspector overlay | Boxes+ids identical on web and Android |

**Tests that failed or gave false signal — also documented**:

| Attempt | Result | Resolution |
| --- | --- | --- |
| "`UpdateStyle` doesn't arrive" diagnostic | **False negative** — the tests launched `com.elur.universal.dev` (obsolete APK); the real package was `com.elur.mareas.dev` (`applicationId`+`.dev`). The prior debugging was correct but against the wrong binary | `--config` in `visual-parity.mjs` derives the package from `elur.app.json` |
| `persisted()` not writing after rewrite | **Real failure**: the ambient `declareModule`s lived in lazy pages — their `import()` ran post-negotiation | Convention: `entry.ts` imports `./state` before `mountApp` |
| `measureRowNode` residual ±0.8dp | Estimated as permanent residual — **turned out correctable** by applying `lineCount×lh×ts` to `TextView` in row | Residual eliminated (ADR-0140 updated) |
| Residual id=5 (Δl=1.1dp nav right-anchored) | Accumulated sub-pixel of glyph shaping carried to the anchored edge; identical captures | Absorbed by the text-only container tolerance (ADR-0143) — 0 final divergent; real documented noise, not inflated success |
| First SSR bundling build | **Failed**: `Could not resolve "@vitejs/devtools/config"` — the kit index dragged Vite | Dev peers externalized in `build-ssr.mjs` |
| SSR anti-flash in night | Correct dark render but the anti-flash CSS was still day (`#EEF5F6` hardcoded) | `data-elur-scheme` in `<html>` + per-scheme CSS (ADR-0142) |
| `gen:hbc` hang in `src/animations` | Bun hung >12 min; the isolated bundle compiled in seconds | Transient bundler hang — green re-run; not a framework defect |

**What Mareas uncovered** (framework bugs the unit tests didn't see): `content-visibility` in web lists by incorrect type, worklet `animate` traveling as prop, `@press=${undefined}` suppressing auto-navigation, unitless `lineHeight` badly mapped on Android, `StaticLayout` not matching `line-height` on last line, `EditText` outside the off-UI path, `measureKey` without typography, `fontScale` breaking `lineSpacingExtra`, `lastSundayMs` of DST, `normalizeFonts` missing in build-ssg, metadata without swap in streaming. All fixed with their corresponding ADR.

## 2. Evidence ledger: measured sizes and performance

Every figure declares date and environment. States: **current**, **superseded**, **re-measure**.

### 2.1 Main ledger

| Claim | Measure | State | Environment / date |
| --- | --- | --- | --- |
| One IR, two backends | `counter.ir.json` in DOM and native Android unmodified | Current | 2026-08-27, emulator + web |
| Signals without VDOM: O(node) | 1–2 ops per change; 169 ops/109 interactions | Current with precision: list reorder O(N log N) LIS | 2026-08-27 |
| Non-chatty bridge | 1 JNI crossing per handler; flush at frame boundary | Current — single admission in `flush()`, `MAX_IN_FLIGHT=4` acks, hard bound `HARD_PENDING=65536` (ADR-0064) | 2026-08-30 |
| DOM-free runtime in embedded engine | `@elurjs/core` unmodified in QuickJS-ng and Hermes | Current — <!-- docgen:parity-runs -->128/128<!-- /docgen:parity-runs --> lanes | Continuous (CI) |
| Portable L1 Flexbox + CSS Grid Level 1 | Taffy 0.14 behind `elur_layout.h` certified vs Chromium | Current — **corpus 43/43 Taffy (31 L1 + 12 CSS Grid, 0.00 px CLI↔WASM); 41 ok + 0 fail in Chromium** | 2026-12, ADR-0239 |
| Transactional model | Initial render = 1 flush/31 ops | Current | 2026-08-30 |
| Single reconciler | Zero walker duplication (grep-verified) | Current (note: host-side list adds data interpretation in host) | 2026-08-30 |
| Minimal keyed diff | Minimal ops at 1000 items; 52 tests | Current (limit U02 fixed by ADR-0054/0057) | 2026-08-30 |
| Virtualization | 21 views max/1000 items; 0.02% jank | Current (mechanism updated to RecyclerView + template ops) | 2026-08-31 |
| Bidirectional text input | 0.4–1.0 ms per keystroke; IME composition | Current + formal protocol (ADR-0109, v2) | 2026-08-30 + device |
| Binary transport | Parse 16–50× vs JSONObject; ~46% smaller; 200 ops/4.8 ms | Current (ABI <!-- docgen:dl-abi -->11<!-- /docgen:dl-abi -->, generated codecs) | 2026-08-30 |
| Viable on ARM mid-range | Redmi Note 15 Pro: JNI avg <0.1 ms, P99 14 ms | Current | 2026-08-30, ARM64 |
| Platform Views as default | Jank 0.074% vs Ganesh 0.500%; PSS 13.3 vs 39.8 MB | Current | 2026-08-31, 5400 frames ARM |
| Windows host WinUI 3 | TCK-UIA **25/26** on Win11 23H2 and **25/26** on Win10 22H2 (single gap: `TCK-EV-PAN` by injection — [`ARCHITECTURE-SPEC.md`](ARCHITECTURE-SPEC.md) §8) | Current | 2026-11-20, VirtualBox, ADR-0220 |
| Cross-platform perf suite (`P1`–`P8`, `v0.4.2`) | Official protocol (`docs/PERFORMANCE-SUITE.md`): **Linux GTK4** cold start 269.4 ms p50 / 75.5 MB PSS; **Android physical Redmi Note 15 (`mt6789`, API 36)** cold start 602 ms (Hermes HBC 99, 7.07 ms app init) / 615 ms (QuickJS), warm 124 ms, **0.0 % jank** (1,118–1,156 frames, p50=8 ms / p95=16 ms), Native Heap 14.9–20.8 MB; **Windows 11 Pro (VM)** WinUI 3 cold start 490.8 ms p50 / 17.95 MB PrivateBytes / 64.24 MB WorkingSet; **Taffy 0.14 WASM** 1,000-cell Grid 5.87 ms (**170.6k nodes/s**, 0.000 px CLI↔WASM); **SDUI** Ed25519 sign 0.099 ms, `updateDataModel` 10k O(1) 0.002 ms, `sdui_verify` 0.742 ms, HTTP `/serve` 1,590 req/s (TS) / 2,354 req/s (Python) | Current — `docs/benchmarks/2026-12-05-perf-suite-v0.4.2.md` | 2026-12-05, Ryzen 7 7730U + Xiaomi Redmi Note 15 + Win11 VM |
| Android head-to-head `PulseFeed 1000` (`v0.4.3` vs RN `0.88.1` vs Flutter `3.47.0`) | Identical 1,000-card app on physical Redmi Note 15 (Helio G99, Android 16, 100 ms flings, Release `arm64-v8a`): **APK** Elur **5.69 MB** vs Flutter 14.83 MB vs RN 15.03 MB; **TTFD (`Fully drawn`)** RN **541 ms** vs Elur 585 ms vs Flutter 641 ms; **Warm** Elur **90 ms** vs RN 100 ms vs Flutter 132 ms; **Scroll p50/p90/p95** Flutter Impeller **5.9–6.4/7.9–10.1/9.2–11.7 ms** vs Elur `RecyclerView` 10/12/13 ms (0.11 % jank, 0 blanking) vs RN Fabric 7/19/21 ms; **Mutate 1,000 items p50/p95** Flutter **4.5/6.1 ms** vs Elur 10/44 ms vs RN 15/250 ms; **Post-load RAM PSS** Elur **107.1 MB** (Native Heap 20.0 MB) vs Flutter 154.0 MB vs RN 190.6 MB (+103 MB ΔPSS) | Current — `docs/benchmarks/2026-12-05-android-head-to-head-elur-vs-rn-vs-flutter.md` | 2026-12-05, Xiaomi Redmi Note 15 (ADR-0240) |
| Modular npm packages + Node 20+ CLI | 6 synchronized packages `@elurjs/{universal,android,linux,linux-x64,windows,windows-x64}@0.2.9` on registry.npmjs.org; `create`, `add`, `doctor`, `sdui`, `build` web/windows and `SSR` verified under pure Node.js 20+ with `PATH` filtered without `bun` (ADR-0223/0224) | Current | 2026-11 |
| Live SDUI gateway | `/serve`+`/publish`+SSE in one process; MCP stdio with 9 tools (`sdui_*`/`a2ui_*`) signing Ed25519; publish observed rev→rev in dev web client | Current (ADR-0218) | 2026-11, DevFest demo |
| Predictable memory | 40K nodes ×2 rounds → baseline ~26.3 MB stable | Current | 2026-08-31 |
| Hermes bytecode init | 12.09 ms vs 17.80 ms QuickJS source (1.47×) | Current with **HBC <!-- docgen:hbc -->99<!-- /docgen:hbc -->** (was 96) | Emulator, 3 runs |
| Universal router | 3-engine parity; nav-* ops in 6 Android modes | Current | 2026-09-03 |
| SSR + hydration | `resolveSSR` real 302; hydration without re-render (0 nodes) | Current | 2026-09-03 |
| Hermes bytecode in build | `compileHermesBytecode` + `.hbc` in assets | Current — HBC <!-- docgen:hbc -->99<!-- /docgen:hbc --> | 2026-09-03 |
| CESM ring + extended ops | 24→35 native tests; ring on-device (`tck.bin`); cas/wait/buffer/struct | **Current — implemented and verified on-device (ADR-0105/0106/0113)** | 2026-10-04 |
| a11y semantics | `update-semantics` ABI 9; T4 28/28; materialization on-device | Current (SEMANTICS 3) | 2026-10-04 |
| a11y semantics v3 | `SEMANTICS_VERSION` 3 — expanded/invalid/required/valueMin-Max-Now-Text/actions/checked:"mixed" by `update-semantics`; `action` event (EVENT_CONTRACT 3) in `performAccessibilityAction` + web CustomEvent `elur:action` (ADR-0152) | Current — unit + parity qjs/Hermes (15 asserts in `semantics.js`); Kotlin compile green | 2026-10-07 <!-- docgen:skip --> |
| Energy | ~7.3 µAh/min sustained 180 s; idle ~4.7 µAh/min | Current (evidence of non-pathological drain, not laboratory precision) | 2026-09, device |
| TCK platform | 30 passed / 0 failed on device | Current | 2026-09-25 |
| TCK re-run post-ABI 9/10 | session 28/28 + modules 16/16 + instrumentation 6/6 | Current | 2026-10-04, Xiaomi charoite API 36 |
| Real app startup | cold 991/966/955 ms, warm 402/350/274 ms (Macrobenchmark); `am start -W`: 762/766/767 ms physical | Current | 2026-10-04, physical |
| Mareas geometric parity | 168 common nodes web↔Android, 0 divergent | Current | 2026-10-07, Chromium+emulator, pinned `--now` |
| Web golden CI | 168 nodes, ±0.5 px, 0 divergent | Current — in CI per PR | 2026-10-07 |
| Android `lineHeight` measure | `lineCount × lh × fontSize` = exact CSS box | Current (ADR-0140) — eliminated the dominant typographic divergence (121→0) | 2026-10-07 |
| Ambient persistence (`persisted`/kv) | `mareas.theme:"night"` survives force-stop + relaunch | Current | 2026-10-07, emulator |
| Per-request SSR theme | `data-elur-scheme="dark"` by cookie; `Vary`/`Accept-CH`/`Critical-CH` | Current (ADR-0142) | 2026-10-07 |
| Self-contained SSR build | `dist/ssr/server.js` serves complete Mareas; `dev --ssr` restarts in watch | Current (ADR-0141) | 2026-10-07 |
| % shared code (Mareas) | **90.7% lines / 91.4% code** shared; 0% Android-exclusive files — the only web-only part is the SSR surface (`serve.ts`/`head.ts`/`services.web.ts`) | Measured — `cli/measure-shared.mjs`, reproducible | 2026-10-07, bun 24.3.0 |
| Scroll restoration after remount | additive `scroll` in NavStackSnapshot; tracker `__elur_sct` + `scrollTop` (ADR-0148) — web and Android list/scroll-view | Current — unit + parity qjs/Hermes | 2026-10-07 |
| Focus management | additive `focus` in NavStackSnapshot; tracker `__elur_foc` + restore by `update-semantics focused`; TalkBack via `TYPE_VIEW_ACCESSIBILITY_FOCUSED` (ADR-0149) | Current — unit + parity qjs/Hermes | 2026-10-07 |
| Snapshot migration | `[STATE_SNAPSHOT_MIN_VERSION, CURRENT]` window in `loadRestoreSnapshot`; discard outside window or malformed with `console.log` log — the OTA case does not degrade silently (ADR-0151); same window in `NAV_STATE_VERSION` | Current — unit + parity qjs/Hermes (26 asserts in `state.js`) | 2026-10-07 |
| Hermes vs QJS bytecode | `cli/measure-engines.mjs` over the 13 framework modules + native-list stress: init payload **qjs-source 80 ms → qjsc-bytecode 6.6 ms → hermes-hbc 2.6 ms** (the historical gap was parse, not engine); stress **qjs-src 122 / qjs-bc 46 / hermes 37 ms**; bytecode **qjsc −25% smaller than hbc** (app 195 vs 273 KB); peak RSS qjs-bc 5.6 MB vs hermes 14.5 MB (different process baselines). **On-device** (ADR-0157): init quickjs 72.5→43.5 ms (−40%) with `.qjsc` loaded by `JS_ReadObject`+`JS_EvalFunction`; assets −26.9% vs hbc | Measured in host + device — `cli/measure-engines.mjs` reproducible + logcat `[perf]` | 2026-10-07, linux-x64 + emulator-5554 API 35, qjs 0.17.0@60984dc (BC 28) + hermes clone (ADR-0072 pair) |
| `sticky` in corpus/oracle | Wire case #12 (24/24 exact) + `tests/layout/corpus-web/` with pinned `scrollY` — 4 cases: pin-threshold 0/before/24 + clamp to containing block; the oracle materializes `props` to CSS (`position:sticky`/`top`, correct unitless) | Current — 29 ok / 0 fail in real Chromium | 2026-10-07, Chromium |
| Multi-axis parity | `visual-parity --matrix`: vp-320/390/768 lanes + dark + rtl + android-only fontScale × 3 screens (`--screens` — web by URL, Android by deeplink of the `elur.app.json` scheme); perceptual diff `--perceptual`; **15 goldens per lane×screen stable ±0.5 px** + **21 real Android runs on API 35 emulator** (emulator-5554, sdk_gphone64_x86_64): home converges 0-7 divergent (shaping noise ≤1.5px), settings ~10 (8 button labels folded in the native widget — normative), port ~20 (non-virtual `display:contents` list vs `ElurListView` — ADR-0128), fontScale reacts 118/168·36/39·66/98. Real findings: the `dark` lane was no-op in SSR+hydrate → shared `installWebThemeEnvironment`; ambient direction never reached Yoga (`YGDirectionLTR` fixed → `g_direction` by `setViewport` — ADR-0155); empty text measured a whole line on Android (collapsed to 0×0 like CSS — pure TextView only, EditText keeps its box) | Implemented — web↔Android verified on emulator | 2026-10-07, Chromium + emulator-5554 API 35 |
| Doc↔code gate | `gen-doc-data` + `check-doc-sync`: 8 files, 8 types of `docgen` block synchronized from `src/`/`WIRE_OPS`/counts; inline guard caught 3 stale versions in prose (ADR-0153) | Current — `bun run check:doc-sync` | 2026-10-07 |
| Dev host code (Mareas) | `measure-shared.mjs` counts the example's own `*.kt`/`*.swift` (generated falls in `build/`): **0 lines** — the framework covered 100% of the host of an app with nav+i18n+kv | Measured, reproducible | 2026-10-07, bun |

### 2.2 Superseded figures (historical record)

| v4.1 claim | v5 state | Reason |
| --- | --- | --- |
| Total JS payload 4.3 KB gz | Superseded | Current app bundle: ~116 KB source / ~27.4 KB gz; Hermes path: 176 KB ES5 → 127 KB HBC |
| "Minimal keyed diff" without context | Qualified | 73/300 permutations failed in pre-ADR-0054 native list; fixed, continuous re-measurement |
| "Virtualization 21 views" | Superseded in mechanism | ADR-0054 changed the mechanism to RecyclerView+template; equivalent result |
| Yoga 2.0.1 with `dirty()` SIGABRT | Current (the rule is kept in 3.2.1) | Full `calculateLayout` remains the path |
| Hermes HBC 96 | Superseded | HBC 99 (`hermes-android@260318099.0.2`, ADR-0016) <!-- docgen:skip --> |

### 2.3 Unmeasured (promises, not proofs)

- Effective 120 Hz — refresh rate request rejected by the test device.
- TTI < 1 s end-to-end with real app (Mareas cold ~971 ms measured — the specific TTI threshold requires an interactivity marker).
- Production Perfetto/FrameTimeline profiling (`androidx.tracing` deps already wired — production slices pending).


## 3. Support and platform matrix

### 3.1 Host × engine × state matrix

| Platform | Host | Engine | TCK level | State |
| --- | --- | --- | --- | --- |
| Android | `targets/android` (Kotlin + JNI + C++) | QuickJS-ng and Hermes HBC 99 | T1–T6 | **Implemented, verified on physical device** |
| Web | `src/backends/web` + Kit | V8/etc. of the browser | T1–T5 | **Implemented** (SSR + hydration verified) |
| iOS | `targets/ios` (future) | QuickJS-ng (spike); Hermes later (spec ADR-0010) | T1–T5 | **Planned** — shared JS backend already in place; spike via macOS CI, no own hardware |
| Linux native | `targets/linux`: GTK4 + Pango | QuickJS-ng in-process | T1–T6 (T4 without `actions` — certified TCK-GAP gap) | **Implemented** — GTK4 host with GtkFixed applicator, Pango measure, complete events (ADR-0179: gestures + keyboard with real input), modules, **platform views by contracted factory** (ADR-0181), transitions, AT-SPI a11y and images; TCK session 40/40, modules 17/17 and platform 36/36. **Two thread profiles** (ADR-0187): S (js=ui=GTK, default) and D (own js thread, `-DELUR_THREAD_MODEL_D`, clean TSan in CI) |
| Windows native | `targets/windows` (C++/WinRT + WinUI 3) | QuickJS-ng in-process | T6 (UIA 25/26); T1–T5 without host lane yet — `actions` still gap and no platform-view | **Implemented** — unpackaged framework-dependent WinUI 3 host (ADR-0220), remote dev by `ELUR_WIN_SSH`+`schtasks`; TCK-UIA **25/26** on Win11 23H2 and Win10 22H2 (2026-11-20, VirtualBox) — single fail `TCK-EV-PAN` by synthetic injection. Pending: MSIX, Hermes, deep-links |
| macOS native | `targets/macos` (future) | QuickJS-ng + AppKit views | T1–T6 | Pending — shares much of the iOS recipe (ADR-0180) |
| ChromeOS | via Android (APK) or Linux | host engine | depends on path | Pending — covered by existing targets (ADR-0180) |
| Embedded Linux | — | QuickJS-ng | T1–T3 | Future — viable by architecture (informative, not normative) |
| Powerful MCUs (ESP32-S3) | — | Minimal engines (XS/Elk) + LVGL | — | Speculative — subset, no delivery commitment |
| Arduino Uno and similar class | — | — | — | **No** — physically impossible (2–8 KB RAM) |

### 3.2 Render policy per platform

| Platform | Default | Notes |
| --- | --- | --- |
| Android | **Platform Views** (ADR-0009) | `auto`/`native` → OS views; `custom` → Skia path (promotion gate) |
| iOS (spec) | Platform Views | Same contract; `custom` → Skia + Graphite/Metal planned |
| Linux native | GTK Platform Views | No Skia: `custom`/`canvas` degrades by absent `supportsSkia` cap — declared target exclusion |
| Web | DOM always | `custom` equals declarative render, never global canvas |
| Windows | WinUI Platform Views | Same native model as Android/Linux (ADR-0180) |
| macOS / ChromeOS | Platform Views | Pending (ADR-0180) |

### 3.3 Skia promotion gate

Skia can only be promoted to default if it fulfills ALL of this (contract since v4.1, in force): jank ≤ 1% on real ARM; P99 does not exceed Platform Views by >2 ms; zero full-screen bitmap uploads; memory at baseline after two rounds; no startup/energy/APK regression; text, input and accessibility with proven strategy; Graphite with automatic fallback to Ganesh; measurable advantage in real workloads.

State: the PoC measured viable Ganesh (23.4% → 0.5% jank with `eglSwapInterval(0)`), but accessibility/IME without strategy and the dual C++/Kotlin tree not unified — **Skia remains opt-in, not promoted**.

### 3.4 How a new platform is added — the executed recipe

The normative recipe itself lives in [`ARCHITECTURE-SPEC.md`](ARCHITECTURE-SPEC.md) (divergence levels 1–4: bridge capability → `Platform.select` → `X.<plat>.ts` file → new backend as last resort). What follows is the **measured execution record**:

`backends/android` was renamed to `backends/native` in v5.6 exactly because of this: the file contained nothing Android-specific — everything comes out through generic `ElurBridge` methods. A host implementing the complete surface **reuses the same file untouched**.

**What a new platform reuses intact (zero work):** IR + reconciler + signals + router + `backends/native` + `mount.native.ts` + bundle pipeline (`gen-bundle → gen:es5 → gen:qjsc/gen:hbc` — the bytecode is arch-independent) + parity suite (<!-- docgen:parity-runs -->128/128<!-- /docgen:parity-runs --> lanes exercise the backend in qjs and hermes without host) + geometric parity harness (`ElurTrace` rects) + divergence budget + modules TCK.

**What a new platform writes** — measured on Linux (GTK4) with iOS/Windows projections:

| Host piece | What it implements | Linux (GTK4) | iOS (UIKit) | Windows (WinUI/Win32) |
| --- | --- | --- | --- | --- |
| JS engine | QuickJS-ng embedded + source/bytecode eval | C API in-process — no JNI, `flush` receives the string directly | QuickJS-ng via ObjC++ bridge (Hermes-ios later) | QuickJS-ng in-process (C++/WinRT) |
| `flush*` | Receive JSON/binary ops and apply to the widget tree | GLib main loop | Dispatch to main queue | DispatcherQueue |
| Applicator | `create-node` → real widget; Yoga rects → geometry | GtkFixed/absolute position (Yoga already resolved) | `UIView` + frames | `UIElement` + `Canvas`/`Arrange` |
| `requestFrame` | One firing per frame | `gtk_widget_add_tick_callback` | `CADisplayLink` | `CompositionTarget.Rendering` |
| `setTimer`/`clearTimer` | Runtime timers | `g_timeout_add` | `Timer`/`DispatchQueue.asyncAfter` | `DispatcherQueueTimer` |
| Text measure | Exact metric of the native widget | Pango (`pango_layout_get_pixel_size`) — synchronous in-process | `CoreText` with own instance — off-main measurement (`dispatch_sync` to main forbidden) | DirectWrite/`TextBlock.Measure` |
| Native list | Ops 18–23 (`supportsNativeList` cap) | `GtkListView` signal-factory ≈ inflateRow/bind | `UICollectionView` diffable — **the point to falsify of the spike** | `ItemsRepeater`/`ListView` |
| `openUrl`, `colorScheme`, lifecycle | OS integration | `gtk_show_uri`, Adwaita dark preference | `UIApplication.open`, traitCollection | `Launcher`, `UISettings` |
| Packaging | `elur build --target <p>` | AppDir → AppImage / real `.deb` (`dpkg-deb`) / `.rpm` recipe + staging / Flatpak manifest + metainfo (ADR-0177/0186) | xcodebuild → `.ipa` (CI `macos-15`) | MSIX/`.exe` |
| Platform key | `PLATFORM_FILE_ORDER` | `linux` → `[linux, native]` (implemented) | `ios` → already exists | `windows` → `[windows, native]` (new) |

**Risks the recipe does not eliminate (declared):**

- **Text measure** — Pango ≠ Android Paint ≠ TextKit ≠ DirectWrite. This is where real semantic divergence lives; it is measured with the rects harness and governed by the divergence budget, not presumed zero.
- **Host theme chrome** — GTK/Adwaita (and UIKit/AppKit) bring their own look exactly like Android's Material button (ADR-0125): the contract requires neutralizing it per widget — appearance comes from style.
- **Native list** — the cap can be omitted falling to the JS path, but lists are the performance case: implementing it is part of a serious target, and its mapping may feed back abstraction adjustment (spike success equally).
- **`canvas`/`custom`** — without the `supportsSkia` cap the target degrades; declared as exclusion, not as bug.
- **Simulator ≠ device** — macOS CI validates correctness and geometry; the iOS perf ledger eventually demands real hardware.
- **Unequal iteration cost** — Linux iterates locally and in ubuntu+`xvfb` CI; iOS iterates through `macos-15` CI (macOS minutes bill ×10); Windows requires MSVC (WinUI 3 does not cross-compile with mingw) — `windows-*` runner or real machine.

**Contract gaps the desktop targets expose**: the event vocabulary was tactile (EVENT_CONTRACT 3) <!-- docgen:skip -->: `pointer`, `contextmenu` and `key` landed in `EVENT_CONTRACT 4` with the first desktop applicator (Linux phase 1, ADR-0159) — a single bump + emitters, so as not to break the fail-closed envelope parse prematurely. Policies already declared in the same ADR: Tab order = document order, focus ring managed by the host, scrollbars = host chrome, cursor = host heuristic, selectable text = initial exclusion (parity with mobile), `__elur_back` = Alt+← shortcut where applicable, suspend/resume without desktop equivalent (only `close`), single window, and additive `window{}` in `elur.app.json`.

**iOS gaps detected when specifying**: heavier `UITextInput` than `InputConnection` → fields with real `UITextField`/`UITextView`; safe-area → padding of the root host-side; Dynamic Type → same fontScale mechanism; ATS → https-only image service; universal links = entitlement + server-side AASA (phase 1 URL scheme only); **iOS JIT veto** — interpreted qjs/Hermes OK, the WASM tier is vetoed if it depends on JIT; declared single-scene; mandatory LaunchScreen.

**Decided order (2026-10-07):** Linux first, iOS after, Windows as fourth host. Linux falsifies the question "is `ElurBridge` Android in disguise?" with local iteration (dev machine + ubuntu+`xvfb` CI, no ×10 minutes) and produces the two prerequisites iOS consumes: the Yoga lift to `native/` and the specification of the ~15 host-object methods as ABI. **Real result**: Windows moved ahead (ADR-0220 — WinUI 3 host implemented and TCK-UIA verified); iOS remains the next target after Windows.

**State:** the recipe was **falsified and executed** — `targets/linux` is the second implemented native host (ADR-0160…0171, 0174…0177). QuickJS-ng in-process (profile S: single GTK thread, same JS context — `flushOps` applies the ops without serialization; profile D under `-DELUR_THREAD_MODEL_D`: own js thread and ops as JSON to a parse-only ui context — ADR-0187); applicator over `GtkFixed` + Yoga (`insert-child` with `index` → `gtk_widget_insert_before`, insertion order = z-order); synchronous Pango measure; `gtk_widget_add_tick_callback` for frames and GLib for timers. On that base the host covers: complete event vocabulary — including `pointer`/`contextMenu`/`key`/`hover`/IME `composition`/`select` and the gestures `longPress`/`pan`/`submit`/`shortcut` with real input (ADR-0179) (`{start,end}` payload in UTF-16 units — ADR-0021); `spans` with href hit-test (ADR-0167); `stateStyle` by GTK pseudo-states (ADR-0168); `animate`/`animate-exit` with zombie overlay (ADR-0169); system and **declarative** nav transitions (`registerTransition` — ADR-0165) and **interactive** (swipe-back edge-drag, ADR-0013 §6); `overflow:hidden` with clip to rounded border-box (ADR-0163); ImageService via single-thread libsoup (ADR-0170); `update-semantics` → AT-SPI with live-regions (ADR-0171); **platform views by `ElurPlatformViewSource`** — module contracted factory + gated events + teardown (ADR-0181); `state`/`kv`/`location`/`i18n` modules; `fontScale` from GSettings (ADR-0162); `--deeplink`/`--screens`/`--trace` for tooling parity with Android (ADR-0161). The TCK runs over the real host with `run-tck --host`: session **40/40** (host lane + seeded `sched` interleaving lane — in both S and D profiles) and modules **17/17** (also under D) with the `elur.tck` contract module in C++. The new ADR-0172 checks failed before the host was fixed — reply JSON with unescaped controls, parser without surrogate pairs… — exactly the falsification the standard demands.

## 4. Discarded options and why

| Option | Verdict | Reason |
| --- | --- | --- |
| Flutter-like: draw EVERYTHING with canvas | Discarded | Condemns the web (SEO, accessibility, weight) |
| Single WebView (Ionic/Cordova) | Discarded | Not native; limited performance and UX |
| react-native-web as web layer | Discarded | DOM compatibility layer without IR or own renderer contract — it does support SSR (Next/Expo Router) and maps `role`→ARIA; what it lacks is the serializable frontier |
| WASM as UI runtime | Discarded | No mature access to DOM or OS views; additional weight |
| WASM as portable modules tier | Under evaluation (informative, not normative) | One compute module for all hosts — pending measurement of WASM runtime size/startup on mobile; no delivery commitment |
| Rewriting the core in Rust/C++ | Discarded | Elur is JS/TS: signals and tooling live in that ecosystem |
| ECS for the UI | Discarded | Designed for games; reactive UI is modeled with dependency graphs |
| Impeller as renderer | Postponed | No standalone SDK; extracting it from Flutter/engine has disproportionate cost |
| Single JS engine for everything | Discarded | Hermes is better in mobile prod, QuickJS-ng in dev/worklets/desktop — fixed roles |
| SharedArrayBuffer as the bridge's sole mechanism | Discarded | Hermes does not fully support it; instead opt-in CESM |
| Full CSS as portable layout | Reformulated | Subset by profiles (L1 certified by oracle; L2+ future) |
| OS views for all the UI | Reframed | It is the default of `auto`/`native` (ADR-0009); `custom` reserves the Skia path |
| Dual router (web + native) | Discarded | One declarative table with per-platform executors |
| Skia as default renderer | Discarded (ADR-0009) | Platform Views wins in jank (0.074% vs 0.500%), memory (−24 MB), free IME/a11y |
| FlatBuffers for the wire | Evaluated, not adopted | Vtables increase bytes/op; its JS encoder depends on `TextEncoder` (forbidden); own generated codecs |
| JSC/V8/PrimJS as additional engine | Discarded | JSC would be a third JIT-less engine for apps; V8 for size; PrimJS ES2019 with small community |
| Second Hermes runtime for worklets | Discarded | QuickJS-ng in UI-thread mini-contexts: cheap instantiation, no GC pauses in frame |
| ES5 for all engines | Replaced | Per-engine lowering derived from the conformance corpus (45 probes) |
| Graphite/Vulkan in production | Frozen | The Skia m147a prebuilt has no `skgpu::graphite` symbols; requires own build — deferred |
| Valdi fork as runtime | Discarded | Closed-source until late 2025 (snapcraft/valdi); its `.valdimodule` compiler brings neither web nor versioned contract — Elur converges to the same design keeping IR+TCK+SSR |
| Compile JS→Kotlin/Swift (uni-app x path) | Discarded | Eliminates the JS engine but ties DX to a proprietary language (uts/uvue) and breaks the embedded bundle/SDUI model; Elur keeps JS + versioned protocol |
| React Strict DOM as layer | Discarded | It is vocabulary over React, not runtime: Elur already has semantic vocabulary + runtime + complete host |
| JSX→IR as authoring lane | **Deferred, not vetoed** | The IR does not pair with syntax: an optional JSX→IR compiler would bring IDE tooling + React pool keeping `ui` as the zero-build path; the JSX parser is toolchain work, not architecture |

## 5. Comparison

Verifiable criteria, not marketing. First the real anatomy of each platform (what executes the code, what draws the pixels, how they cross the frontier), then the tables by family and the differences that matter.

### 5.1 Real anatomy of each platform

| Platform | Language / engine | Layout | What draws | JS↔native frontier | Web |
| --- | --- | --- | --- | --- | --- |
| **Elur Universal** | JS/TS — Hermes, QuickJS-ng or V8 | Taffy 0.14 behind `elur_layout.h` (Flexbox L1 + CSS Grid Level 1, logical units) | OS views; opt-in Skia in `canvas` | **Versioned binary Display List** (DL_ABI <!-- docgen:dl-abi -->11<!-- /docgen:dl-abi -->) + closed `__elur_*` channel | Real DOM + SSR + hydration |
| **React Native** (+Expo Router) | JS/TS — Hermes/JSC | Yoga | OS views (Fabric shadow tree in C++) | Bridgeless JSI: direct references, no serialized ops stream | Not native (RNW = shim; Expo DOM components in development) |
| **React Strict DOM** (Meta) | = the RN / React DOM engine | Strict CSS ↔ Yoga | **Vocabulary layer**, not runtime: `html.*` → real `<div>` on web (Babel flatten + static StyleX) / RN `View` on native | That of the underlying RN | Native of the design (strict DOM subset); experimental |
| **Lynx** (ByteDance) | JS — own PrimJS (QuickJS fork) | Own layout engine | **Own element set** self-rendered — not OS views | Native dual-thread of the design (background + main) | Limited web target, no SSR |
| **Valdi** (Snap) | TSX → compiler → `.valdimodule`; QuickJS (Android/desktop) + JavaScriptCore (iOS) | Yoga (web Flexbox spec) | OS views (UIKit/Android Views); Skia on desktop | **Binary command protocol** (`CreateElement`, `MoveElementToParent`, `SetAttributeStyle`…) — the same pattern as the Display List | No web target |
| **uni-app x** (DCloud) | `uts` (own TS-like) + uvue — **compiles to Kotlin/Swift/ArkTS** | uvue engine | Compiled native views | **Does not exist** — the code already is Kotlin/Swift (JS only in web/mini-programs or "vapor mode") | H5/JS; the real target is mini-programs |
| **Flutter** | Dart AOT | Own engine | Own canvas (Impeller) | Asynchronous platform channels | WASM/canvas, poor SEO |
| **Compose Multiplatform** | Kotlin | Own Compose layout | Skia/Skiko on all targets | Same language (no bridge) | Experimental WASM/canvas |
| **Qt** (QML) | JS V4 + C++ | Anchors/own layout | Own scene-graph over RHI (Vulkan/Metal/D3D) | Native C++↔QML bindings | Qt for WebAssembly = canvas |
| **Ionic + Capacitor** | Browser JS/TS | CSS/DOM | **WebView always** | Capacitor plugins bridge | Native of the design (the app IS web) |

### 5.2 The "JS → native views" family — Elur's exact space

| Criterion | Elur | React Native | Lynx | Valdi |
| --- | --- | --- | --- | --- |
| Rendered elements | OS views | OS views | Own element set (not OS views) | OS views |
| JS→UI contract | Versioned Display List + byte-exact wire corpus | Imperative JSI without serializing | Own dual-thread updates | Binary command stream (fixed, no public version) |
| Versioned IR + conformance | IR <!-- docgen:ir -->10<!-- /docgen:ir --> / DL_ABI <!-- docgen:dl-abi -->11<!-- /docgen:dl-abi --> / TCK T1–T6 | No | No | No |
| UI on dedicated thread | `UIThreadRunner` (QuickJS on UI thread, opt-in) | Reanimated worklets (opt-in) | Native: dual-thread from the design | No (hot reload + pooling yes) |
| Modules | Ambient + generated manifest + merged permissions + types DSL | TurboModules + autolinking | Manual native integration | Native integration (custom views/attributes) |
| File-routes + `href` | Yes (ADR-0133) | Expo Router (DX layer) | No | No |
| Maturity | Mareas + TCK (young) | Massive production | Massive production (ByteDance) | ~8 years in production (Snapchat) |

**Valdi is the closest independent convergence**: same stack (QuickJS + Yoga + binary ops protocol + view pooling + placeholder measurement) — validates Elur's architecture. Real differences: Elur adds versioned IR/ABI, public TCK, DOM/SSR web and the ambient modules system; Valdi adds the `.valdimodule` compiler and Snap-scale maturity (desktop is no longer a differentiator: Elur ships Linux GTK4 and Windows WinUI 3).

**React Strict DOM does not compete — it is orthogonal**: a strict subset of web APIs written on top of React; on web it flattens to real DOM with static CSS (zero overhead) and on native falls to RN views. It defines no runtime, router or contract — it is Meta's strategy to converge React DOM and RN. Elur shares the intuition (neutral semantic vocabulary) but implements it as a complete platform.

**uni-app x is the opposite approach**: instead of a versioned IR interpreted by hosts, `uts` compiles to native language — the JS engine disappears from the hot path (VDOM mode), at a cost: proprietary DX (uts/uvue), DCloud tooling, and the real target remains Chinese mini-programs. Classic uni-app = JS + WebView/nvue, a different case.

### 5.3 The "own renderer / WebView" family

| Criterion | Elur Universal | Flutter | Compose Multiplatform | Qt (Qt Quick/QML) | Ionic |
| --- | --- | --- | --- | --- | --- |
| Renderer | OS views + opt-in Skia (`custom`) | Own canvas (Impeller) | Skia/Skiko on all targets | Own scene-graph (RHI) | WebView always |
| A11y / text shaping | From the OS (T4 required) | Reimplemented | Reimplemented per target | Own | From the browser |
| Real web | DOM + SSR + hydration | Canvas/WASM, poor SEO | WASM/canvas, same limit | Qt for WebAssembly = canvas | DOM, but native is always WebView |
| Desktop | Native Linux + Windows; macOS/ChromeOS pending | Yes | Yes (mature, Compose Desktop) | Yes (the framework's origin) | Yes (WebView/Electron) |
| Embedded | Future (minimal JS) | No | No | Yes (historic) | No |
| Language | JS/TS | Dart | Kotlin | C++/QML (JS V4) | JS/TS |
| Public conformance | TCK + wire corpus | No | No | No | No |

### 5.4 Real differences sustaining Elur

1. **Web as first-class target without WebView or patch**: of those rendering OS views (RN, Valdi, Lynx-in-own-elements), none has real DOM + SSR + hydration; of the web-first ones (Ionic), none leaves the WebView. RSD intuitions it but it is only vocabulary.
2. **Verifiable versioned contract**: IR <!-- docgen:ir -->10<!-- /docgen:ir --> / DL_ABI <!-- docgen:dl-abi -->11<!-- /docgen:dl-abi --> / NATIVE_ABI <!-- docgen:native-abi -->7<!-- /docgen:native-abi --> / SEMANTICS <!-- docgen:semantics-v -->3<!-- /docgen:semantics-v --> + TCK + byte-exact wire corpus — no alternative publishes conformance equivalence.
3. **Modules as architecture, not as feature**: ambient + generated manifest + merged permissions + types DSL + absence sentinel. RN autolinking and Capacitor plugins are packaging conventions, not negotiated contract.
4. **Triple engine with verified parity**: Hermes/QuickJS-ng/V8 with <!-- docgen:parity-runs -->128/128<!-- /docgen:parity-runs --> lanes — RN fixes Hermes/JSC, Valdi fixes QuickJS/JSC per platform, Lynx its PrimJS.
5. **IR as machine-generation target**: serializable + versioned + schema-validatable — the same design A2UI (Google, Nov-2025) demands of its renderers and that SDUI has been improvising per company for years (Airbnb/Lyft/Yelp). JSX and widget-trees are syntax compiled to code, not a data format with contract.

### 5.5 What each one does better (honest)

- **Expo/RN**: ecosystem, maturity, libraries, OTA (EAS), community — Elur does not compete there yet.
- **Valdi**: ~8 years in Snapchat production, `.valdimodule` compiler, desktop already shipped, mature hot reload — Elur does not have that scale (the Linux and Windows desktop targets do exist).
- **Lynx**: ByteDance scale, dual-thread from the design — Elur has it as opt-in worklets, not by default.
- **React Strict DOM**: incremental React↔native migration via web subset is an idea Elur does not offer (Elur demands `ui` from the start).
- **uni-app x**: eliminating the JS engine by compiling to native is the most radical solution to bridge cost — and mini-program targets (WeChat/Alipay) outside Elur's scope.
- **Flutter**: pixel-perfect cross-platform consistency, mature tooling.
- **Compose Multiplatform**: KMP's `expect`/`actual` is an excellent per-platform modules model (Elur approximates it with ambient + bindings); desktop already stable.
- **Qt**: trajectory in embedded/desktop, licenses for real commercial product.
- **Ionic**: time-to-market for web teams — the WebView path is legitimate when native is not needed.

**What Elur takes from each** (reference panorama): from RN/Expo Router, the ambient ergonomics of packages and the file-routes convention; from Flutter/GoRouter, the single routes table; from Reanimated, the worklets model (with validated captures instead of `toString`); from Lynx, the idea of synchronous first frame and UI-thread runtime (implemented with QuickJS-ng, not PrimJS); from Valdi, view pooling, placeholder measurement and the binary command protocol pattern itself; from react-strict-dom, the semantic-HTML vocabulary over native; from Compose Multiplatform, KMP's per-platform contract; from Yoga 3, W3C errata as default behavior.


## 6. Risks and mitigations

### 6.1 Risks closed with evidence (v4.1 → v5.4)

JSON transport (binary default), Hermes integration (standalone without RN, HBC 99), dev/prod divergence (suite on both engines, <!-- docgen:parity-runs -->128/128<!-- /docgen:parity-runs --> lanes in CI per PR), children ordering (single source + transactions), native heap (verified plateau), universal router (parity + 6 modes), hydration (without re-render), CESM (ring + extended ops on-device), accessibility (dedicated op + T4 + on-device materialization + restored focus, ADR-0149), IME composition (protocol + deferral with real IME), stale Yoga (3.2.1 with dual oracle), web↔Android visual divergence (automated 168/168 geometric parity in CI), SSR theme flash (cookie/client-hint), inline text (`update-props` spans, ADR-0147), divergence accumulation (budget + CI gate, ADR-0146), opcode proliferation (enforced admission in codegen, ADR-0145), native list vs reconciler divergence (dedicated ops + generation tokens + TCK + same Yoga math), ABI drift between contracts (pinned versions + byte-exact wire corpus + fail-loud), mid-call process death (`session_reset` + state/NavState snapshots incl. scroll and focus per entry, ADR-0148/0149 — verified on device), semantic vocabulary for real forms (expanded/invalid/required states, valueMin-Max-Now-Text range, custom a11y actions and `action` as universal event — ADR-0152).

### 6.2 Open risks

The **State** column distinguishes what is missing from what is already resolved and only monitored: **blocked** (hardware outside current delivery), **latent** (active mitigation, closing condition not yet met), **partial** (measured mitigation that does not exhaust the risk) and **mitigated — permanent** (resolved to the extent possible; the residual is inherent and is watched, not pending work).

| Risk | Probability | Impact | Mitigation | State |
| --- | --- | --- | --- | --- |
| Custom renderer accessibility is years of work | High | High | Do not promote Skia without the gate; Platform Views gives free a11y | **Latent** — ~10-condition gate unsatisfied; real a11y lives in views |
| iOS unvalidated | Medium | High | ADR-0010 spec ready; spike planned via macOS CI after the Windows target | **Partial** — shared native backend already in place; `targets/ios` and the runner missing |
| Linux native unvalidated (abstraction with a single host) | Low | High | `targets/linux` GTK4 as second host — falsified the risk with local iteration | **Mitigated** — GTK4 host implemented over the same `backends/native` (ADR-0160…0172); the residual is partial T4/T5/T6 |
| Spec not implementable by third parties | High | High | Host ABI as normative data (generated appendix + drift test), TCK certifying the host, `run-tck --host` with report (ADR-0172); license resolved (ADR-0173) | **Partial** — the consumer lane is already falsified (PetRutine, first third-party app on web+Android+Windows, 2026-11); a third-party **host** and governance are missing; style→Yoga mapping is shared C++ since ADR-0174 (a third party only implements their applicator) |
| Real scale (apps 200+ nodes with images) | Medium | High | First real app as milestone; stress already covers 1000 items/40K nodes | **Partial** — Mareas (emulator matrix) + stress cover the floor; large app with images missing |
| Yoga upstream dependency | Low | Medium | Pure vendored + oracle detects divergences on every bump | **Mitigated — permanent** — the residual (a future bump diverges) is not eliminated, it is detected: dual oracle per bump |
| iOS toolchain untested | Medium | High | Out of scope; the Gradle/Kotlin pipeline already proven as pattern | **Blocked** — same hardware gate |
| Fragmented plugin ecosystem | Medium | Medium | Manifest + codegen + `plugin check/sync` + modules-TCK | **Mitigated — permanent** — tooling in place; the residual is ecosystem adoption, not defect |
| Permanent ES5 lowering (distinct TDZ/BigInt dev/prod) | Medium | Medium | 45-probe corpus on the 3 engines per PR; documented invariant — irreducible tax of 3 engines | **Mitigated — permanent** — the divergent semantics is measured and frozen; embedded code cannot depend on it |

### 6.3 Active declared debt (extract of `docs/PENDIENTES.md`)

The v5.0 debt was closed in bulk (plugin sync/lint, hot reload with state, mini-flex→Yoga, PointScaleFactor, Yoga 3.2.1 features, a11y state/hint, CESM CAS/wait/struct, `getYogaCount`+JS heap metrics, generated codecs, Coil 3, androidx deps + test tooling, layout delegate, Taffy PoC, on-device TCK re-run). What remains open:

- Skia renderer of the complete tree (hit testing, focus, IME, a11y, text shaping, GPU) — gate §3.3.
- **Mixed inline content / complete shaping — rich text phase 2, deferred** (ADR-0147): chips/images inside the paragraph flow and `custom` surface with complete shaping require a text engine with line-breaking (Skia Paragraph or TextLayout); the planned path is leaf measured via `measureLeaf`, not rect delegation. Style/link spans are already implemented.
- Taffy adoption as `layout:"grid"` delegate (evaluation done; awaits a full CSS Grid consumer).
- `space-evenly` and the rest of the Yoga vocabulary without consumer.
- Effective 120 Hz, Perfetto/FrameTimeline in production.
- Yoga↔CSS divergences documented in `web-divergences.json` (semantic, not bugs — monitored in CI).

## 7. Project state and roadmap

### 7.1 State by phase

| Phase | Content | State |
| --- | --- | --- |
| Phase 0 — Spikes and validation | Binary transport, Skia PoC + gate, Hermes, Phase 0 router | ✅ Closed (2026-08-31 / router 2026-09-03) |
| Phase 1 — Android mobile MVP | Platform Views renderer, reconciler, modules, build/release toolchain | ✅ Substantially implemented |
| Phase 1.5 — Worklets/UI runner | UIThreadRunner QuickJS, CESM JS↔UI, gestures | ✅ Implemented with limits |
| v5 certification | Layout L1 + dual oracle + Yoga 3.2.1, semantics op, IME protocol, binary codec, observability, PSF | ✅ Implemented and verified on-device (2026-10-04) |
| Phase 2 — Complete web | SSR/Kit + streaming + universal SSG + `--ssr` build + flash-free theme | ✅ Implemented (islands remain deferred) |
| DX/parity (Mareas lessons) | L1 on web, `ui` expressions, `createTheme`, file-routes, fonts, i18n, geometric parity + CI | ✅ Implemented (§1.3) |
| Phase 3 — Native desktop | `targets/linux` GTK4+Pango+QuickJS implemented: Yoga lift + bridge ABI + packaging AppImage/`.deb`/RPM/Flatpak (ADR-0177/0186) | ✅ Implemented |
| Phase 4 — Remaining desktop + complete linter | Windows WinUI 3 implemented (ADR-0220 — TCK-UIA 25/26 Win11+Win10); native macOS/ChromeOS and complete portability linter | 🟡 Partial |
| iOS | Spec ready; spike via macOS CI, no own hardware | ⬜ After Windows |
| Layer 8 — SDUI | Signed envelope, rich dialect + lowering, profile negotiation, gateway, etag/ttl cache, reference consumer, A2UI adapter | ✅ Implemented and verified on-device |
| Future | Embedded, WASM-tier (informative, not normative) | ⬜ |

### 7.2 Scope exclusions (declared, not debt)

Complete iOS (SPM/xcframework), native macOS/ChromeOS, real publisher signing, device farm and external multi-host CI, OTA + signed SBOM, **product** app outside the repo, external governance/RFC process. Resolved since the last edition: native Windows (ADR-0220, WinUI 3 host + TCK-UIA — MSIX pipeline pending), **public modular npm distribution** (`@elurjs/{universal,android,linux,linux-x64,windows,windows-x64}@0.2.1` with `--access public`, `elur add` and prebuilt x64 hosts — ADR-0223), **toolchain over Node.js 20+ without requiring Bun** (ADR-0224) and **first third-party app** (PetRutine — built by an external developer with only the npm packages, running on web+Android+native Windows, 2026-11-20).

### 7.3 Next steps (order suggested by impact/risk)

1. **Enable a third party** (ADR-0172/0173) — author's decisions: license already chosen (ADR-0173 — OWFa already signed by the owner (`/s/` + 2026-10-12, versioned in the repo)), public repository (resolved), RFC process for contracts and `run-tck` report registry. The style→Yoga mapping is already shared `native/layout` C++ (ADR-0174) and the Linux platform harness already runs over real AT-SPI + XTest (36/36). **The consumer lane is already falsified** — PetRutine, first third-party app from public npm on web+Android+Windows (2026-11-20); what remains open is the third-party-implemented host with TCK report.
2. **Windows phase 2** — MSIX pipeline (manifest + signing + dev-register for distribution without WASDK runtime), Hermes engine, protocol deep-links and touch gestures on real hardware (ADR-0220); macOS and ChromeOS remain pending as new targets (ADR-0180).
3. **Linux native phase 2 — packaging** — ✅ done (ADR-0177/0186): AppDir → AppImage, real `.deb` verified executing it on Xorg, `.rpm` recipe and Flatpak manifest with metainfo; non-blocking residual: native modules as in-process `.so`.
4. **iOS spike** via macOS CI — Linux already left the prerequisites resolved and the ABI exercised by two native hosts (ADR-0010).
5. **Skia renderer of the complete tree** — enables real `custom` in adopting hosts; gate §3.3.
6. **Taffy as `layout:"grid"` delegate** when a consumer demands full CSS Grid.
7. **JSX→IR compiler (optional lane)** — IDE tooling + React pool without touching the contract; `ui` remains the zero-build path.
8. **SDUI towards third parties** — Layer 8 is already implemented and verified: what follows is publishing the standard (item 1) with real consumers — the A2UI adapter already validates the positioning with an external protocol. Downlevel steps per future `IR_VERSION` bumps (continuous contract obligation).
9. **Deferred executors (ADR-0187)** — `elur.worker` (own QuickJS context with messages by binary codec/CESM, opt-in) and delegated animation to the `compositor` executor (Core Animation/RenderThread/Composition — iOS runs it in **another process**) remain declared but unimplemented: before the JS worker, heavy compute goes to `threading:"worker"` modules. A CESM stress with second C++ reader thread remains as optional TCK lane (today only Android's JNI exercises the real seqlock/SPSC contention).

### 7.4 License, patents and trademark (ADR-0173)

| Piece | Regime |
| --- | --- |
| Code (framework, hosts, CLI, packages, TCK) | **Apache-2.0** — `LICENSE` in `framework/`; `"license": "Apache-2.0"` in the `package.json`s |
| The specification documents | **CC-BY-4.0** (attribution: «Elur Universal — architecture specification — Deiver Vasquez») |
| Implementations of the spec | **OWFa 1.0** of the owner (`OWFA-1.0-Elur-Universal.md`): copyright to implement + patent non-assert + RAND commitment — covers a third party writing a host **without copying code** |
| The "Elur" name | Not licensed — `TRADEMARKS.md`: nominative fair use; "compatible with Elur" requires published green `run-tck` report |
| Contributions | **DCO 1.1** — `Signed-off-by` of the human author in every commit (`CONTRIBUTING.md`) |

Audited dependencies (2026-10-12): none forces the choice — JS runtime MIT/0BSD, QuickJS-NG and Hermes MIT, vendored Yoga MIT, Android deps Apache-2.0, conditional Skia BSD-3, GTK stack LGPL **dynamically linked** (not distributed), DejaVu (Bitstream Vera / Arev) whose license travels with the `.ttf`s in every artifact the build generates. `NOTICE` + `THIRD_PARTY_NOTICES.md` collect the notices.

**Signed**: the OWFa promise is signed by the owner (`OWFA-1.0-Elur-Universal.md`, `/s/` + 2026-10-12, versioned in this repo) and is visible to a third party now that the repository is public.


## 8. Decision registry: what each ADR built

The ADRs live in `docs/adr/` (ADR-0002…0012 exist as index entries of the v4.1 era; <!-- docgen:adr-range -->the formal texts run from 0013 to 0243 (231 ADRs)<!-- /docgen:adr-range -->). This table registers **what was built**, not the history — each ADR cited in the specification is normative source of the described functionality.

<!-- docgen:adr-registry -->
| ADR | Decision |
| --- | --- |
| 0013 | Navigation transitions (stack) |
| 0014 | `list.renderItem` admits per-item factory |
| 0015 | Versioned header in the binary Display List (ABI v2) |
| 0016 | Hermes V1 runtime on Android: artifacts and jsi |
| 0017 | Native Display List encoder (P1-ENC) |
| 0018 | Single Yoga tree in C++ (P1-TREE) |
| 0019 | Universal SSR: `ui` → semantic HTML + hydration by adoption |
| 0020 | canvas — serializable draw-list (opt-in Skia) |
| 0021 | Complete text-input — keyboard/autofill/selection + `select` event |
| 0022 | deep links / App Links — `__elur_deeplink` → router.push |
| 0023 | `animate` prop: serializable declarative animation |
| 0024 | Reactive styles per key + expanded `StyleKey` vocabulary |
| 0025 | Worklets: contract now, pluggable runner |
| 0026 | Android threading model — JS runtime on dedicated thread |
| 0027 | `ui` accepts child arrays + per-row signal scope |
| 0028 | Per-frame commit in the embedded host (real batching) |
| 0029 | Latest-wins render commit in ScreenHost |
| 0030 | Explicit recursive destruction and monotonic IDs |
| 0031 | Formal scopes model and LRU row pool |
| 0032 | Navigation commit with authoritative state (DL_ABI v3) |
| 0033 | Virtual list: materialized window in the reconciler (IR v6) |
| 0034 | `attach-event` with delivery class + strict styles (DL_ABI v4, R4.6) |
| 0035 | Bounded remote-image pipeline on Android (R5.5) |
| 0036 | Per-entry data in SPA navigation + `/__elur-js/data` endpoint (R3.6) |
| 0037 | Serializable IR: `renderItem` by id, runtime factories (IR v7, F12) |
| 0038 | Compositor transforms vocabulary (IR v8, R6.1) |
| 0039 | Postorder destruction, handler ownership and `ScreenCtx.onCleanup` |
| 0040 | Embedded outbound lane: barriers, lossless overflow and bounded acks |
| 0041 | Keyed diff with implicit treap + strict `irVersion` rejection |
| 0042 | Hardened `/__elur-js/data` endpoint + generated `meta.hasLoader` (V08) |
| 0043 | Single DOM applicator with create/adopt strategy (V09) |
| 0044 | Explicit runtime descriptor: engine identity and host-declared capabilities |
| 0045 | Versioned NavStatePayload and settle-aware scroll restoration |
| 0046 | Parity harness and fail-closed asset build |
| 0047 | Normalized event envelope (web ≡ Android) |
| 0048 | Stateful embedded session (EmbeddedHost) |
| 0049 | strictStyles validates values + portable `as` semantics |
| 0050 | Typed update-style in the Display List (ABI v5) |
| 0051 | Plugin SDK: defineNativeModule + ModuleRuntime + ModuleRegistry |
| 0052 | Reproducible benchmarks harness (DOM-free layer) |
| 0053 | Native fling target (`ty`) and structural row pool |
| 0054 | Native list: `renderPolicy` on the `list` node (ABI v6) |
| 0055 | CESM: CrossEngineSharedMemory, minimal core for worklets |
| 0056 | List: two orthogonal axes — `renderPolicy` (surface) vs `list.materialization` (window owner) — IR v9 |
| 0057 | Structural pool: compatibility signature by applied keys + `reset-node` op — DL ABI v7 |
| 0058 | Provisional mount scope with commit/rollback (U10) |
| 0059 | On-device U01 trace and single scroll producer per node |
| 0060 | `list-update` as precise per-field patch (U05) |
| 0061 | Template eligibility for the native list (U06) |
| 0062 | Complete invalidation of the native list adapter |
| 0063 | One authority per event source: coalescing by identity, envelope with node, real detach |
| 0064 | Single commit admission point: hard bound, explicit failure and list-update merge |
| 0065 | Session runtime: real suspend, stamped epochs, ready/failed and ordered teardown (U11) |
| 0066 | Declared layout profile, per-node style-state, universal safe-area/IME and measure cache (U12) |
| 0067 | Robust session: idempotent init, destroy tokens, epoch with owner and build provenance (U13) |
| 0068 | Benchmark methodology: correctness before timing, alternated replicas and verifiable lane (U14) |
| 0069 | Closed wire schema and common codec corpus (U15) |
| 0070 | Public application model and common composition root (U16) |
| 0071 | Extracted ImageService + on-device platform TCK |
| 0072 | Declared and verified Hermes compiler+runtime pair |
| 0073 | Cross-engine semantics corpus and the ES5 lowering frontier |
| 0074 | i18n profile: DOM-free formatting with embedded CLDR data |
| 0075 | Predictive back, NavState restoration and adaptive layout |
| 0076 | Native modules contract, layer 1 (ABI v3) |
| 0077 | Plugin manifest `elur.plugin.json` and `elur plugin sync` |
| 0078 | i18n extraction to `@elurjs/i18n` |
| 0079 | Host Objects by handles bound to the session epoch |
| 0080 | Platform Views as contract primitive |
| 0081 | Codegen of the closed modules DSL (layer 4) |
| 0082 | Web variant of native modules (`fallback.web`) |
| 0083 | Dev/release profiles: declared engine in the manifest |
| 0084 | Base instrumentation: bounded, exportable metrics, no per-frame log |
| 0085 | Grouped measurement on main: collect → drain → re-dirty + bound responses |
| 0086 | Props and events capability matrix + strict mode |
| 0087 | UIThreadRunner: second QuickJS context on the UI thread |
| 0088 | `__src`: static provenance of the worklet src |
| 0089 | Animation composition (`kind:"seq"`) and post-release drag settle |
| 0090 | Static worklet-captures linter (Layer 7) |
| 0091 | `@elurjs/core` router vs universal router: layer boundary |
| 0092 | `SharedRegionDecl` normalized to DSL type-strings |
| 0093 | `permission.request` as standard ABI command |
| 0094 | `worker`/`any` dispatch and `timeoutMs` in ModuleRegistry |
| 0095 | TCK-modules lane (`elur.tck` + `runModuleTck`) |
| 0096 | CESM `mode: "ring"`: deferral with fixed semantics |
| 0097 | Deferred plugin tooling: `create`, `add`, debugger, binary codec |
| 0098 | `moduleAbi` declared by the host in the handshake |
| 0099 | Ambient module resolution (RN-style facades) |
| 0100 | Auto-declaration of modules by import (`declareModule`) |
| 0101 | Per-platform resolution in build + `Platform` constant + `mountApp` |
| 0102 | `plugin.json` → `AndroidManifest` permissions merge in build |
| 0103 | Generated modules registrant + hybrid ownership of the native project |
| 0104 | Release toolchain: signing, AAB, splits, keep-rules, 16 KB, AAR engines, `elur dev`, `plugin create/add` |
| 0105 | CESM `mode:"ring"`: byte-oriented SPSC ring buffer |
| 0106 | Modules observability: trace, `elur debug`, binary codec, `dev --json` |
| 0107 | L1 layout profile + host-side Yoga oracle |
| 0108 | Semantics (a11y) as dedicated Display List op |
| 0109 | Composition-safe text input protocol |
| 0110 | Vendored Yoga 2.0.1 → 3.2.1 |
| 0111 | Hot reload with state preservation + complete modules linter |
| 0112 | Real native metrics: Yoga node count + JS heap |
| 0113 | CESM: extended projection (CAS, wait/notify, raw bytes, strings, structs) |
| 0114 | androidx dependencies: real adoption, not decorative |
| 0115 | Coil 3 as remote image fetch+decode engine |
| 0116 | Off-UI text measurement with PrecomputedTextCompat |
| 0117 | Semantics v2: structured state, hint and focus |
| 0118 | Yoga 3.2.1 vocabulary: logical edges, boxSizing, static, contents, baseline |
| 0119 | Wire codecs generated from canonical schema |
| 0120 | Logical-units layout pipeline + PointScaleFactor |
| 0121 | Per-view-holder Yoga trees in ElurListView |
| 0122 | Per-subtree layout delegate |
| 0123 | `canvas` with `renderPolicy:"custom"` over raster Skia |
| 0124 | Taffy evaluation as native CSS Grid engine |
| 0125 | Android visual parity: buttons, leaf padding and system bars |
| 0126 | Web document: per-page metadata, configurable `<head>` and real links |
| 0127 | L1 profile in both engines, `flex` shorthand and text style inheritance |
| 0128 | Screens that fill the shell, recipe-less scroll and transparent fragments |
| 0129 | `content-visibility` only in `list` rows and Android `canvas` in logical units |
| 0130 | `${() => expr}` in `ui`: reactive expressions and dynamic regions |
| 0131 | `stateStyle`: declarative visual states (pressed/hovered/focused/selected/disabled) |
| 0132 | `createTheme`: named modes, OS scheme and persistence |
| 0133 | Navigation: `app/` as single source of routes, navigating `href` and tabs with own chrome |
| 0134 | Ambient platform services: `whenModule`, negotiation hydration, timers, `clock()` and `persisted()` |
| 0135 | Font registry: `elur.app.json` → Android assets + web `@font-face` |
| 0136 | i18n: named zones with DST, reactive locale and `createI18nSync` |
| 0137 | Universal SSG: `buildUniversalStatic`, `generateStaticParams` and `elur build --target web --ssg` |
| 0138 | `ui` row templates with `row.*` for the native list |
| 0139 | Automated geometric parity, inspector and strict warnings |
| 0140 | Unitless `lineHeight` measurement as exact CSS box on Android |
| 0141 | Self-contained SSR build (`--ssr` in `elur build`/`dev --target web`) |
| 0142 | SSR color scheme by cookie / `Sec-CH-Prefers-Color-Scheme` |
| 0143 | Automated geometric parity in CI |
| 0144 | Layout oracle certified against Chromium |
| 0145 | Opcode vocabulary admission rule |
| 0146 | Web↔native semantic divergence budget |
| 0147 | `spans`: inline rich text in `text` nodes |
| 0148 | Scroll restoration after remount (process death) |
| 0149 | Focus management: per-entry memory, restore and accessibility focus |
| 0150 | `sticky`: pinning scroll-view children to the top edge |
| 0151 | Snapshot migration policy: restorable window and drop with log |
| 0152 | Semantics vocabulary v3: form states, range and a11y actions |
| 0153 | Doc↔code gate: `docgen` blocks + `doc-data.json` |
| 0154 | Multi-axis parity matrix (visual-parity --matrix) |
| 0155 | RTL ambient direction in the native Yoga tree |
| 0156 | Vendored QuickJS-ng bump: v0.16.2 → 0.17.0@60984dc |
| 0157 | `.qjsc` bytecode in the Android host (QuickJS lane) |
| 0158 | Explicit host ABI: `BRIDGE_ABI_VERSION`, thread contract and declared platform |
| 0159 | Pointer and keyboard input: desktop vocabulary (EVENT_CONTRACT 4) |
| 0160 | Linux port: locale-invariant wire, host font aliases and `--trace` semantics |
| 0161 | `--screens` parity: native deeplink and structural id alignment |
| 0162 | fontScale on Linux: factor source and live watch |
| 0163 | overflow:hidden on Linux: ElurClip + kv isolation in the runner |
| 0164 | nav-* transitions on Linux: tick-callback + outgoing overlay |
| 0165 | Declarative nav transitions |
| 0166 | IME composition on Linux: parallel observer GtkIMContext |
| 0167 | `spans` on Linux: PangoAttrList + href hit-test |
| 0168 | `stateStyle` on Linux: GTK pseudo-states in the node provider |
| 0169 | `animate` on Linux: per-keyframe curves over tick + zombie overlay for exit |
| 0170 | ImageService on Linux: async libsoup + same request identity |
| 0171 | update-semantics → AT-SPI on Linux (per-instance GTK4 a11y) |
| 0172 | Third-party host conformance: ABI as normative data, TCK lanes certifying the host and conformance report |
| 0173 | Licenses: Apache-2.0 for code, CC-BY-4.0 + OWFa 1.0 for the specification, trademark policy and DCO |
| 0174 | Shared style→Yoga table in `native/layout` |
| 0175 | Normative named easings (exact CSS cubic-bezier) |
| 0176 | Linux platform harness (T6) + decimal locale bug |
| 0177 | Reachable Linux gaps — `dir`, `as` (heading) and persistent NavState |
| 0178 | Linux enters the normative matrix + all document tables generated |
| 0179 | Gesture and keyboard events — longPress, pan, submit, shortcut (EVENT_CONTRACT 5) |
| 0180 | Desktop strategy: native on Linux, Windows, macOS and ChromeOS; D1/Tauri and D2 discarded |
| 0181 | Linux — platform views, uiWorklet by declared fallback and certified TCK gaps |
| 0182 | SDUI — versioned envelope, rich dialect and shared lowering |
| 0183 | Hermes — ES6BlockScoping in the bridge runtime (correct source eval) |
| 0184 | SDUI — reference consumer, `http` module and gateway |
| 0185 | SDUI — envelope security model (keyring, anti-replay, grants, quotas) |
| 0186 | Linux phase 2 — native packages (deb/rpm/flatpak) |
| 0187 | Threading model — four logical executors, invariants and conformance profiles |
| 0188 | SDUI — security model hardening (six fronts) |
| 0189 | Web worklets in dedicated `Worker` + egress pinning |
| 0190 | `semantics.actions` on Linux via widget GtkActionMuxer |
| 0191 | Production error reporting (structured channel) |
| 0192 | Source maps and production stack symbolication |
| 0193 | Opt-in Skia renderer on Linux (phases 0-1 of `skia-renderer-arbol`) |
| 0194 | Declared surface (`surface`) and Skia-tree lane on Android |
| 0195 | DOM-free subpaths of `@elurjs/core` in embedded bundles |
| 0196 | Honest capability matrix and native parity debt |
| 0197 | `viewport`, `windowInsets` and `reducedMotion` wiring |
| 0198 | Host-backed CSPRNG for WinterTC (`crypto.getRandomValues`) |
| 0199 | DOM-free screen test harness (`@elurjs/universal/testing`) |
| 0200 | Overlays, back interceptors and focus/inert |
| 0201 | Native parity of text/input props (phase 1) |
| 0202 | Real `NodeRef` in `ui` and web `measureInWindow` |
| 0203 | Universal headless primitives (Tabs/Accordion/Select/PinInput) |
| 0204 | Image `load`/`error` and `fallbackSrc` on the three hosts |
| 0205 | Headless primitives phase 2 (controls) |
| 0206 | A2UI: Tabs, Modal, ChoicePicker and Icon of the basic catalog |
| 0207 | Live A2UI surface (`mountA2uiSurface`) |
| 0208 | A2UI `checks`: validation and semantic `invalid` |
| 0209 | Native `loadData` by default |
| 0210 | Navigation primitives phase 3 (Menu/TreeView/Pagination) |
| 0211 | A2UI: localized formatting with injectable formatters |
| 0212 | Network/offline outside the core (boundary correction) |
| 0213 | `elur dev --dev-fast` and automatic route regeneration |
| 0214 | Web dev server with auto-reload (SSE) |
| 0215 | Builtin `"ui"` module (`measureInWindow` + `setBackIntercept`), `"http"` on Linux and app-layer fixes |
| 0216 | Native parity of `<switch variant>` and `<scroll-view>`/`<list>` props/events (P1.1 phases 2–3) |
| 0217 | Bottom-sheet drag-to-dismiss and anchored popover/tooltip in the overlays layer |
| 0218 | Live SDUI/A2UI gateway (CORS + SSE + poll), complete MCP tools and self-contained npm scaffold `--template sdui` |
| 0219 | `{ref:"event"}` resolves to the EventEnvelope and scroll-axis-aware oracle |
| 0220 | Windows target with native WinUI 3 host |
| 0221 | `shell` kind:"tabs" on desktop: `chrome:"none"` + own bar |
| 0222 | A2UI v1.0: per-surface dialect + bidirectional RPC |
| 0223 | Modular per-platform distribution (`elur add`) and prebuilt binaries per OS/CPU |
| 0224 | `elur` toolchain executable on Node.js 20+ without requiring Bun installed |
| 0225 | `accentColor` in the IR + control visual parity and A2UI adapter design tokens |
| 0226 | SDUI/A2UI E2E hardening: A2UI channel Ed25519 signing, conditional-wrapper transparency, composite buttons, epoch anti-regression and hardened validation |
| 0227 | SDUI/A2UI v2 cryptography (RFC 8785 JCS, domain separation, context binding, hash-chained frames, CBOR/COSE_Sign1) |
| 0228 | Control Plane / Data Plane separation, `SignedEpochReset` anti-rollback, and PoP + WYSIWYS action integrity |
| 0229 | Trust chain `Root → SignedKeyset (TUF M-of-N) → DelegationToken (UCAN)` with strict grant attenuation |
| 0230 | Normative Gateway v1 spec (`SDUI-GATEWAY-SPEC.md`, OpenAPI/AsyncAPI, `spec/catalog.v1.json`) and executable Server TCK (`GW-T1..T3`) |
| 0231 | Reentrant layout oracle C ABI (`elur_oracle.h`) and in-process WebAssembly loader (`src/sdui/wasmOracle.ts`) |
| 0232 | Multi-language workspace scaffold (`--mode universal-ai --server go\|ts\|js`) and official `@elurjs/sdui-server` + Go SDKs |
| 0233 | Constrained decoding schema compiler (`json-schema`/`openai`/`anthropic`/`gemini`/`gbnf`) and signed custom catalogs |
| 0234 | A2UI v1.0 closure, visual/interactive feedback loop (`renderWireframeSvg`, `simulateEnvelope`, `diffEnvelopes`) and MCP Resources/Prompts |
| 0235 | Progressive authenticated streaming, `<surface-slot>` multi-agent isolation, native SSE `realtime` and offline cache + PoP outbox |
| 0236 | Opt-in HPKE RFC 9180 confidentiality, hybrid PQC agility (`ed25519+ml-dsa-65`), and RFC 6962 Merkle transparency log |
| 0237 | Bidirectional AI ↔ Code bridge (`ejectEnvelopeToTs`, `promoteUiSourceToEnvelope`, 3-lane behavioral equivalence) |
| 0238 | A2A Agent Card (`/.well-known/agent.json`), AG-UI adapter (`/interop/ag-ui`), OpenTelemetry (`traceparent`/`/metrics`) and `spec/elur-sdui-spec/` |
| 0239 | Replacement of Meta Yoga with Taffy 0.14 behind engine-agnostic C-ABI (`native/layout/elur_layout.h`), CSS Grid Level 1 across hosts/web/SSR/SDUI, and `layout_oracle.wasm` (~426 KB without WASI) |
| 0240 | Full Taffy eligibility in Android `ElurListView` (`RecyclerView` with `flexShrink`/`flexBasis`/`min*`/`max*`/`rowGap`/`columnGap`, button `styleBinds`, dirty-leaf re-measure on recycle), flash-free cold start (`drainMeasureBatch` null-filter, Debug `declaredEngine`, skip `.js` on HBC, pre-draw gate + `reportFullyDrawn()`), and R8 keep rules for `fbjni`/`SoLoader` |
| 0241 | Hardened `GW-T3` conformance (`tck-server.mjs` executing MCP `initialize`/`tools`/`resources`/`prompts`, A2A, AG-UI + optional `--verify-tools`; full parity in Go & Python SDKs + HTTP `413` socket drain), structural `updateComponents` draft/focus/selection preservation (`a2uiSurface.ts` + maintenance scenario #13), and JSON↔Markdown benchmark audit gate (`check-bench-json.mjs`) |
| 0242 | Production app pillars: multi-user isolated sessions `(tenantId, userId, surfaceId)` + JWT Data Plane auth across TS/JS, Go, and Python gateways; optional client `@elurjs/secure-storage` (Android Keystore AES-256-GCM, Windows Credential Manager, Linux Secret Service, WebCrypto) + OAuth 2.0 PKCE (`src/auth/oauth.ts`, Android Custom Tabs); declarative A2UI mutation lifecycle (`idle→pending→success\|error` + auto button disable + optimistic rollback); RFC 7578 `multipart/form-data` uploads (`ElurFormData`/`ElurFile`/`bodyBase64`) + native file/image picker (`src/native/files.ts`, `ElurFilesModule.kt`); reactive client data layer (`useQuery`/`useMutation`/`QueryClient`); Android `ItemTouchHelper` swipe actions + 50 MiB LRU disk image cache + `placeholderColor`; unified `elur dev-workspace` command and full-stack SQLite `examples/crud-ai/` |
| 0243 | Media plugins (`@elurjs/camera`, `@elurjs/microphone`), declarative Android `permissions: [...]` in `elur.app.json`, fail-closed `action.module` (sensitive modules blocked by default + `grants.modules`/`hosts`/`manifest.modules`), and cross-SDK/host security hardening (`v0.5.10`: anti-IDOR in TS/Go/Python, PoP/Root fail-closed, `intersectGrants(permissions)`, RFC 9421 mandatory `created` + query binding, Go data race fix, rotated keyset verification, persisted `scopedLiveItems`, 14-tool MCP parity, Taffy FFI `repeat<=256` + `catch_unwind`, and Android/Linux/Windows/Web plugin hardening) |
<!-- /docgen:adr-registry -->

---

*End of the companion document. The normative contracts are in [`ARCHITECTURE-SPEC.md`](ARCHITECTURE-SPEC.md); the conformance definition is in [`TCK-CONFORMANCE.md`](TCK-CONFORMANCE.md).*

