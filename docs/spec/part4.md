# PARTE II — CONFORMIDAD Y EVIDENCIA

## 17. Testing y TCK

### 17.1 Pirámide de testing — Implementado

Ordenada por ROI — de más barato/estable a más caro/frágil:

| Nivel | Qué valida | Infraestructura | Estado |
| --- | --- | --- | --- |
| Unit | IR, signals, reconciler, transporte, router, módulos, estado | vitest + jsdom en `tests/unit/` — <!-- docgen:test-counts -->**100 archivos, 957 tests**<!-- /docgen:test-counts --> | Verificado (<!-- docgen:unit-measured -->2026-10-13<!-- /docgen:unit-measured -->) |
| Paridad de motores | El mismo test en QuickJS-ng y Hermes | `tests/parity/` + `tests/stress/` — **<!-- docgen:parity-runs -->84/84<!-- /docgen:parity-runs --> runs, 0 fail**; `tests/parity-negative/` meta-testea que el runner detecta fallos (no-marker, zero-asserts, rejects-async) | Verificado |
| Wire corpus | Vectores byte-exactos del transporte binario | `cli/gen-wire-corpus.mjs` + lanes — **24/24 casos exactos** en ambos motores | Verificado |
| Wire property tests | Arbitrarios derivados de `wireSchema` (P1–P4) | fast-check + decoder espejo — cazó overflow `str16` | Implementado (ADR-0119) |
| Layout oracle nativo | Perfil L1 vs Yoga vendored | `native/layout-oracle/` + `tests/layout/corpus/` — **31/31** con tolerancia 0.5 pt | Verificado |
| Layout oracle web | El mismo corpus como CSS real en Chromium + casos web-only (`corpus-web/` — scroll-driven como `sticky`) | `cli/layout-oracle-web.mjs` — 29 ok, 6 divergencias documentadas | Implementado (ADR-0144) |
| Presupuesto de divergencias | Conteo por clase de las 3 fuentes (corpus + capacidad + estructurales) contra el budget | `cli/check-divergences.mjs` + `tests/unit/test-divergences.test.ts` — <!-- docgen:divergences -->34 divergencias: 11 normativas, 23 aproximaciones, 0 bugs aceptados (fuentes: 6 geométricas + 22 capability + 6 structural)<!-- /docgen:divergences --> | Implementado (ADR-0146) — gate en CI `core` |
| Paridad geométrica | Rects web ↔ Android por id, reloj fijado | `cli/visual-parity.mjs` + golden commiteado — **168/168, 0 divergentes** | Verificado (ADR-0139/0143) |
| TCK sesión | Estados de sesión, cola y coalescing, envelope, errores, T4 del wire — pasa **sin host**; en un host suma el carril de host: identidad declarada (`engine`/`platform`/`bridgeAbi`), frame real, timers y ack del commit | `tests/tck/entry.ts` | Implementado — 29/29 en qjs y hermes; **35/35 en el host Linux** (2026-10-12) |
| TCK módulos | Registry del host: negotiate, errores canónicos, permisos, eventos y su gate, cancel, handles, epoch, eco de strings hostiles, cero payloads inválidos — el carril que certifica al host | `src/native/tck.ts` + `tests/tck/modules.ts` | Implementado — **17/17 en Linux** con `elur.tck` en C++ (2026-10-12); **18/18 en Android físico** (Xiaomi charoite, 2026-10-12) |
| TCK semántica (T4) | Vocabulario, tabla de materialización y opcode 24 del wire (lado JS, dentro del carril de sesión); la materialización en el SO la observa el harness de plataforma | `tests/tck/entry.ts` | Verificado (JS) |
| TCK plataforma on-device | IME, TalkBack, scroll, geometrías, lifecycle, energía, ring CESM, codec binario | `docs/benchmarks/` + adb — verificado en físico 2026-10-04 (Xiaomi API 36); carril Linux por `cli/tck-platform-linux.mjs` (AT-SPI + XTest + capturas) — **29/29** (2026-10-12, ADR-0176/0177/0179) | Verificado |
| e2e web | Router, SSR, hidratación | Playwright (Chromium real) | Implementado |
| Stress | 10K×2 heap, 300 swipes, permutaciones de lista | scripts adb + lanes | Implementado |

### 17.2 Conformidad por niveles

El TCK define «ser Elur» por niveles — un host declara el nivel que certifica:

- **T1 — Runtime**: signals/computed/effect/batch con semántica idéntica (paridad de motores).
- **T2 — Transporte**: encode/decode byte-exacto del Display List a su ABI (corpus wire).
- **T3 — Reconciler**: IR → ops idénticas, detach/destroy, keyed diff, render transaccional.
- **T4 — Semántica**: `update-semantics` materializado según `SEMANTIC_PROPS`.
- **T5 — Módulos**: handshake, commands, host objects, platform views, eventos por clase, errores del contrato.
- **T6 — Plataforma**: IME/composición, back, lifecycle, a11y de SO, scroll — requiere device.

Los hallazgos de Fase 0 que quedaron como contrato (Apéndice H) se ejercitan por estos niveles — cada regla normativa tiene al menos un test que la certifica.

**Estándar de prueba declarado (ADR-0172)**: un TCK que solo pasan hosts del propio autor es una **suite de regresión del contrato** — prueba que la spec es autoconsistente y que el backend compartido no se rompe entre plataformas; no prueba que la spec sea implementable por terceros. La conformidad real exige que alguien distinto del autor implemente un host **desde el documento** (Apéndices E, F e I) sin leer `targets/`, corra `bun cli/run-tck.mjs --host "<su host>" --report r.json` y publique el reporte (contrato vigente, runtime declarado, checks por carril, commit). Hasta entonces el documento no llama «certificado» a ningún host propio. Linux fue el primer host escrito sobre la ABI explícita (ADR-0158) y falsificó la receta de §19.4 con fricción medible (ADRs 0160–0172), pero es obra del mismo autor.

**Qué certifica cada carril**: el de **sesión** certifica la sesión JS y el motor — pasa sin host — y, solo dentro de un host, sus obligaciones básicas (identidad, frame, timers, ack); el de **módulos** certifica el registry del host y la fidelidad del marshaling; el de **plataforma** (T6) observa el aplicador por las APIs del SO y su harness es por plataforma — hoy Android (`tck-platform.mjs`, adb) y Linux (`cli/tck-platform-linux.mjs`, AT-SPI + XTest — **29/29**, 2026-10-12). La geometría del aplicador la cubre la paridad de rects `[rect]` (§17.4). Lo que el repo no puede cerrar: el tercero, la publicación del repositorio (hoy privado — la licencia ya existe y el OWFa está suscrito: ADR-0173), la gobernanza de cambios (RFC) y las exclusiones de §23.2 — npm público, firma, device farm.

### 17.3 Evidencia on-device del batch ABI 9/10 — Cerrada (2026-10-04)

Corrida en dispositivo físico (Xiaomi charoite 25100RA69G, API 36) que certifica en device lo que v5.0 declaraba pendiente:

- **Ring CESM vía JNI**: `TCK-END passed=16` incluye el check "codec binario: echo viajó por {$bin} marker" — los args viajan por el ring `tck.bin` (CesmIo → `cesmRing*ByName` JNI → `Ring.h`).
- **`update-semantics` end-to-end**: TCK sesión `passed=28` + `ElurSemanticsTest` — label→contentDescription, role→roleDescription, live→accessibilityLiveRegion, checked/selected/disabled/hint/accessible=false materializados en el `AccessibilityNodeInfo` real.
- **Protocolo `composition` con IME real**: `ElurImeTest` conduce un `InputConnection` — `setComposingText` abre tramo SPAN_COMPOSING, el eco `value` programático se difiere, las fases llegan al JS y `commitText` aplica el valor diferido.
- **Codec binario `elur.binary-codec`**: `tckModuleDef.binaryCodec` sobre la región `tck.bin`; bug fix capturado — `codecInvoke().cancel()` temprano ya no se pierde (gate `early`).
- **Instrumentación**: `connectedDebugAndroidTest` 6/6 en físico — ATF + UIAutomator cold-launch + Macrobenchmark con traces válidos (cold 991/966/955 ms, warm 402/350/274 ms).

### 17.4 Caso de estudio: `examples/mareas` — la app real como oráculo

Mareas (tabla de mareas, A Coruña) es la app de referencia que valida el framework contra un producto real en vez de tests aislados. La motivación documentada: la primera versión arrastraba código «parchado» — parches por plataforma y wiring manual que ningún desarrollador escribiría — y divergencias visuales web↔Android. La reescritura universal (2026-10-06/07) eliminó **todos** los parches.

**Qué usa la app** (cero `if (platform)`): rutas file-based `app/` con `_layout`, `generateStaticParams` en `/puerto/[id]`, navegación `href` sin `@press`, `createTheme` (`system`/`day`/`night`, `persist:"mareas.theme"`), `persisted()` en favoritos/locale/unidades, `clock()`, zonas i18n con DST (`Atlantic`/`Canary`…), fuentes DejaVu registradas en `elur.app.json` (mismo TTF en ambos targets), listas nativas con plantillas `ui``, `stateStyle`, módulos ambient `@elurjs/kv`/`@elurjs/location`/`@elurjs/i18n` sin registro manual.

**Pruebas exitosas — verificadas 2026-10-07**:

| Prueba | Resultado |
| --- | --- |
| Typecheck (`tsc --noEmit`) | Limpio |
| Suite unitaria y paridad de motores | Cifras vigentes en §17.1 (generadas del código y re-medidas en CI) — no se duplican aquí |
| Compilación Kotlin Android | Tras corregir el import de `TextView` en `ElurRowYoga` |
| Paridad geométrica web↔Android | `web=168 android=168 comunes=168 divergentes=0` (tol ±1dp, texto ±8, viewport 390dp, `--now` fijado) |
| Golden web↔baseline | `nodos=168 divergentes=0 nuevos=0 quitados=0` (±0.5px) |
| Oráculo de layout en Chromium | 29 ok + 6 divergencias Yoga↔CSS documentadas (`web-divergences.json`), 0 fail |
| Build `--ssr` + server generado | `dist/ssr/server.js` sirve la app completa; `dev --ssr` reconstruye y reinicia en watch |
| Tema SSR sin flash | cookie `mareas.scheme` → `data-elur-scheme="dark"` + paleta noche en el HTML servido; `Accept-CH`/`Critical-CH`/`Vary` emitidos |
| Persistencia on-device | `mareas.theme:"night"` sobrevive `force-stop`+relaunch; `favorites`/`lang`/`nearest`/`unit` en `elur_kv.xml` |
| Navegación `href`-only Android | Tap en tarjeta → `/puerto/[id]` sin handler explícito |
| Tema en vivo Android | `Sistema`→`Noche` recolorea reactivo toda la paleta |
| Inspector overlay | Cajas+ids idénticos en web y Android |

**Pruebas que fallaron o dieron señal falsa — también documentadas**:

| Intento | Resultado | Resolución |
| --- | --- | --- |
| Diagnóstico «`UpdateStyle` no llega» | **Falso negativo** — los tests lanzaban `com.elur.universal.dev` (APK obsoleto); el paquete real era `com.elur.mareas.dev` (`applicationId`+`.dev`). El debugging previo era correcto pero contra el binario equivocado | `--config` en `visual-parity.mjs` deriva el paquete del `elur.app.json` |
| `persisted()` no escribía tras rewrite | **Fallo real**: los `declareModule` ambient vivían en páginas lazy — su `import()` corría post-negociación | Convención: `entry.ts` importa `./state` antes de `mountApp` (§11.1) |
| `measureRowNode` residual ±0.8dp | Estimado como residual permanente — **resultó corregible** aplicando `lineCount×lh×ts` a `TextView` en fila | Residual eliminado (ADR-0140 actualizado) |
| Residual id=5 (Δl=1.1dp nav right-anchored) | Acumulado sub-píxel de shaping de glifos trasladado al borde anclado; capturas idénticas | Absorbido por la tolerancia de contenedores text-only (ADR-0143) — 0 divergentes final; ruido real documentado, no éxito inflado |
| Primer build SSR bundling | **Falló**: `Could not resolve "@vitejs/devtools/config"` — el index de kit arrastraba Vite | Peers dev externalizados en `build-ssr.mjs` |
| Anti-flash SSR en noche | Render dark correcto pero el CSS anti-flash seguía día (`#EEF5F6` hardcodeado) | `data-elur-scheme` en `<html>` + CSS por esquema (ADR-0142) |
| Cuelgue de `gen:hbc` en `src/animations` | Bun se colgó >12 min; el bundle aislado compilaba en segundos | Cuelgue transitorio del bundler — re-run verde; no es defecto del framework |

**Lo que Mareas destapó** (bugs del framework que los tests unitarios no veían): `content-visibility` en listas web por tipo incorrecto, worklet `animate` viajando como prop, `@press=${undefined}` suprimiendo auto-navegación, `lineHeight` unitless mal mapeado en Android, `StaticLayout` no igualando `line-height` en última línea, `EditText` fuera del path off-UI, `measureKey` sin tipografía, `fontScale` rompiendo `lineSpacingExtra`, `lastSundayMs` de DST, `normalizeFonts` ausente en build-ssg, metadata sin swap en streaming. Todos corregidos con su ADR correspondiente.

## 18. Evidence ledger: tamaños y rendimiento medidos

Toda cifra declara fecha y entorno. Estados: **vigente**, **superada**, **re-medir**.

### 18.1 Ledger principal

| Afirmación | Medida | Estado | Entorno / fecha |
| --- | --- | --- | --- |
| Un IR, dos backends | `counter.ir.json` en DOM y Android nativo sin modificación | Vigente | 2026-08-27, emulador + web |
| Signals sin VDOM: O(nodo) | 1–2 ops por cambio; 169 ops/109 interacciones | Vigente con precisión: reorder de listas O(N log N) LIS | 2026-08-27 |
| Bridge no chatty | 1 cruce JNI por handler; flush en frame boundary | Vigente — admisión única en `flush()`, `MAX_IN_FLIGHT=4` acks, cota dura `HARD_PENDING=65536` (ADR-0064) | 2026-08-30 |
| Runtime DOM-free en motor embebido | `@elurjs/core` sin modificación en QuickJS-ng y Hermes | Vigente — <!-- docgen:parity-runs -->84/84<!-- /docgen:parity-runs --> lanes | Continuo (CI) |
| strict-flexbox portable | Perfil L1 certificado vs Yoga vendored + Chromium real | Vigente — **corpus 31/31 Yoga; 29 ok + 6 divergencias documentadas en Chromium** | 2026-10, ADR-0110/0144 |
| Modelo transaccional | Render inicial = 1 flush/31 ops | Vigente | 2026-08-30 |
| Reconciler único | Cero duplicación del walker (grep-verificado) | Vigente (nota: lista host-side añade interpretación de datos en host) | 2026-08-30 |
| Keyed diff minimal | Ops mínimas a 1000 items; 52 tests | Vigente (límite U02 corregido por ADR-0054/0057) | 2026-08-30 |
| Virtualización | 21 views máx/1000 items; 0.02 % jank | Vigente (mecanismo actualizado a RecyclerView + template ops) | 2026-08-31 |
| Text input bidireccional | 0.4–1.0 ms por keystroke; IME composition | Vigente + protocolo formal (ADR-0109, v2) | 2026-08-30 + device |
| Transporte binario | Parse 16–50× vs JSONObject; ~46 % menor; 200 ops/4.8 ms | Vigente (ABI <!-- docgen:dl-abi -->11<!-- /docgen:dl-abi -->, codecs generados) | 2026-08-30 |
| Viable en ARM mid-range | Redmi Note 15 Pro: JNI avg <0.1 ms, P99 14 ms | Vigente | 2026-08-30, ARM64 |
| Platform Views como default | Jank 0.074 % vs Ganesh 0.500 %; PSS 13.3 vs 39.8 MB | Vigente | 2026-08-31, 5400 frames ARM |
| Memoria predecible | 40K nodos ×2 rondas → baseline ~26.3 MB estable | Vigente | 2026-08-31 |
| Init Hermes bytecode | 12.09 ms vs 17.80 ms QuickJS source (1.47×) | Vigente con **HBC <!-- docgen:hbc -->99<!-- /docgen:hbc -->** (era 96) | Emulador, 3 runs |
| Router universal | Paridad 3 motores; ops nav-* en 6 modos Android | Vigente | 2026-09-03 |
| SSR + hidratación | `resolveSSR` 302 real; hidratación sin re-render (0 nodos) | Vigente | 2026-09-03 |
| Hermes bytecode en build | `compileHermesBytecode` + `.hbc` en assets | Vigente — HBC <!-- docgen:hbc -->99<!-- /docgen:hbc --> | 2026-09-03 |
| CESM ring + ops extendidas | 24→35 tests nativos; ring on-device (`tck.bin`); cas/wait/buffer/struct | **Vigente — implementado y verificado on-device (ADR-0105/0106/0113)** | 2026-10-04 |
| Semántica a11y | `update-semantics` ABI 9; T4 28/28; materialización on-device | Vigente (SEMANTICS 3) | 2026-10-04 |
| Semántica a11y v3 | `SEMANTICS_VERSION` 3 — expanded/invalid/required/valueMin-Max-Now-Text/actions/checked:"mixed" por `update-semantics`; evento `action` (EVENT_CONTRACT 3) en `performAccessibilityAction` + CustomEvent `elur:action` web (ADR-0152) | Vigente — unit + parity qjs/Hermes (15 asserts en `semantics.js`); Kotlin compile verde | 2026-10-07 <!-- docgen:skip --> |
| Energía | ~7.3 µAh/min sostenido 180 s; idle ~4.7 µAh/min | Vigente (evidencia de no-drenaje patológico, no precisión de laboratorio) | 2026-09, device |
| TCK plataforma | 30 passed / 0 failed en device | Vigente | 2026-09-25 |
| TCK re-corrida post-ABI 9/10 | sesión 28/28 + módulos 16/16 + instrumentación 6/6 | Vigente | 2026-10-04, Xiaomi charoite API 36 |
| Startup app real | cold 991/966/955 ms, warm 402/350/274 ms (Macrobenchmark); `am start -W`: 762/766/767 ms físico | Vigente | 2026-10-04, físico |
| Paridad geométrica Mareas | 168 nodos comunes web↔Android, 0 divergentes | Vigente | 2026-10-07, Chromium+emulador, `--now` fijado |
| Golden web CI | 168 nodos, ±0.5 px, 0 divergentes | Vigente — en CI por PR | 2026-10-07 |
| Medida `lineHeight` Android | `lineCount × lh × fontSize` = caja CSS exacta | Vigente (ADR-0140) — eliminó la divergencia tipográfica dominante (121→0) | 2026-10-07 |
| Persistencia ambient (`persisted`/kv) | `mareas.theme:"night"` sobrevive force-stop + relaunch | Vigente | 2026-10-07, emulador |
| SSR tema por request | `data-elur-scheme="dark"` por cookie; `Vary`/`Accept-CH`/`Critical-CH` | Vigente (ADR-0142) | 2026-10-07 |
| Build SSR autocontenido | `dist/ssr/server.js` sirve Mareas completo; `dev --ssr` reinicia en watch | Vigente (ADR-0141) | 2026-10-07 |
| % código compartido (Mareas) | **90.7 % líneas / 91.4 % código** compartido; 0 % de archivos exclusivos Android — lo único web-only es la superficie SSR (`serve.ts`/`head.ts`/`services.web.ts`) | Medido — `cli/measure-shared.mjs`, reproducible | 2026-10-07, bun 24.3.0 |
| Scroll restoration tras remount | `scroll` aditivo en NavStackSnapshot; tracker `__elur_sct` + `scrollTop` (ADR-0148) — web y Android lista/scroll-view | Vigente — unit + parity qjs/Hermes | 2026-10-07 |
| Focus management | `focus` aditivo en NavStackSnapshot; tracker `__elur_foc` + restore por `update-semantics focused`; TalkBack vía `TYPE_VIEW_ACCESSIBILITY_FOCUSED` (ADR-0149) | Vigente — unit + parity qjs/Hermes | 2026-10-07 |
| Migración de snapshots | Ventana `[STATE_SNAPSHOT_MIN_VERSION, CURRENT]` en `loadRestoreSnapshot`; descarte fuera de ventana o malformado con log `console.log` — el caso OTA no degrada en silencio (ADR-0151); misma ventana en `NAV_STATE_VERSION` | Vigente — unit + parity qjs/Hermes (26 asserts en `state.js`) | 2026-10-07 |
| Hermes vs QJS bytecode | `cli/measure-engines.mjs` sobre los 13 módulos del framework + stress native-list: init payload **qjs-source 80 ms → qjsc-bytecode 6.6 ms → hermes-hbc 2.6 ms** (el gap histórico era parse, no engine); stress **qjs-src 122 / qjs-bc 46 / hermes 37 ms**; bytecode **qjsc −25 % más chico que hbc** (app 195 vs 273 KB); RSS pico qjs-bc 5.6 MB vs hermes 14.5 MB (baselines de proceso distintos). **On-device** (ADR-0157): init quickjs 72.5→43.5 ms (−40 %) con `.qjsc` cargado por `JS_ReadObject`+`JS_EvalFunction`; assets −26.9 % vs hbc | Medido en host + device — `cli/measure-engines.mjs` reproducible + logcat `[perf]` | 2026-10-07, linux-x64 + emulator-5554 API 35, qjs 0.17.0@60984dc (BC 28) + clone hermes (par ADR-0072) |
| `sticky` en corpus/oráculo | Caso wire nº 12 (24/24 exactos) + `tests/layout/corpus-web/` con `scrollY` fijado — 4 casos: pin-threshold 0/antes/24 + clamp al containing block; el oráculo materializa `props` a CSS (`position:sticky`/`top`, unitless correctos) | Vigente — 29 ok / 0 fail en Chromium real | 2026-10-07, Chromium |
| Paridad multi-eje | `visual-parity --matrix`: carriles vp-320/390/768 + dark + rtl + fontScale android-only × 3 pantallas (`--screens` — web por URL, Android por deeplink del scheme de `elur.app.json`); diff perceptual `--perceptual`; **15 goldens por carril×pantalla estables ±0.5 px** + **21 corridas Android reales en emulador API 35** (emulator-5554, sdk_gphone64_x86_64): home converge 0-7 divergentes (ruido de shaping ≤1.5px), ajustes ~10 (8 labels de button plegados en el widget nativo — normativa), puerto ~20 (lista no-virtual `display:contents` vs `ElurListView` — ADR-0128), fontScale reacciona 118/168·36/39·66/98. Hallazgos reales: el carril `dark` era no-op en SSR+hydrate → `installWebThemeEnvironment` compartido; la dirección ambiente nunca llegaba a Yoga (`YGDirectionLTR` fijo → `g_direction` por `setViewport` — ADR-0155); texto vacío medía línea entera en Android (colapsado a 0×0 como CSS — solo TextView puro, EditText conserva su caja) | Implementado — web↔Android verificado en emulador | 2026-10-07, Chromium + emulator-5554 API 35 |
| Gate doc↔código | `gen-doc-data` + `check-doc-sync`: 8 archivos, 8 tipos de bloque `docgen` sincronizados desde `src/`/`WIRE_OPS`/conteos; guard inline cazó 3 versiones stale en prosa (ADR-0153) | Vigente — `bun run check:doc-sync` | 2026-10-07 |
| Host code del dev (Mareas) | `measure-shared.mjs` cuenta `*.kt`/`*.swift` propios del example (lo generado cae en `build/`): **0 líneas** — el framework cubrió el 100 % del host de una app con nav+i18n+kv | Medido, reproducible | 2026-10-07, bun |

### 18.2 Cifras superadas (registro histórico)

| Afirmación v4.1 | Estado v5 | Motivo |
| --- | --- | --- |
| Payload JS total 4.3 KB gz | Superada | Bundle actual de app: ~116 KB fuente / ~27.4 KB gz; camino Hermes: 176 KB ES5 → 127 KB HBC |
| «Keyed diff minimal» sin contexto | Matizada | 73/300 permutaciones fallaron en lista nativa pre-ADR-0054; corregido, re-medición continua |
| «Virtualización 21 views» | Superada en mecanismo | ADR-0054 cambió el mecanismo a RecyclerView+template; resultado equivalente |
| Yoga 2.0.1 con `dirty()` SIGABRT | Vigente (la regla se conserva en 3.2.1) | `calculateLayout` completo sigue siendo el camino |
| Hermes HBC 96 | Superada | HBC 99 (`hermes-android@260318099.0.2`, ADR-0016) <!-- docgen:skip --> |

### 18.3 Sin medir (promesas, no pruebas)

- 120 Hz efectivo — solicitud de refresh rate rechazada por el dispositivo de pruebas.
- TTI < 1 s end-to-end con app real (Mareas cold ~971 ms medido — el umbral específico TTI requiere marcador de interactividad).
- Perfetto/FrameTimeline profiling de producción (deps `androidx.tracing` ya cableadas — los slices de producción pendientes).

## 19. Matriz de soporte y plataformas

### 19.1 Matriz host × motor × estado

| Plataforma | Host | Motor | Nivel TCK | Estado |
| --- | --- | --- | --- | --- |
| Android | `targets/android` (Kotlin + JNI + C++) | QuickJS-ng y Hermes HBC 99 | T1–T6 | **Implementado, verificado en device físico** |
| Web | `src/backends/web` + Kit | V8/etc. del navegador | T1–T5 | **Implementado** (SSR + hidratación verificados) |
| iOS | `targets/ios` (futuro) | QuickJS-ng (spike); Hermes después (spec ADR-0010) | T1–T5 | **Planeado** — backend JS compartido ya en sitio; spike vía CI macOS, sin hardware propio |
| Linux nativo | `targets/linux`: GTK4 + Pango | QuickJS-ng in-process | T1–T6 (T4 sin `actions`; T5 sin platform views) | **Implementado** — host GTK4 con aplicador GtkFixed, medida Pango, eventos completos (ADR-0179: gestos + teclado con entrada real), módulos, transiciones, a11y AT-SPI e imágenes; TCK sesión 35/35, módulos 17/17 y plataforma 29/29 (§19.4) |
| Desktop D1 | Tauri + backend DOM | WebView del SO | T1–T3 | **Siguiente target confirmado** — etiquetado «empaquetado», no nativo |
| Desktop D2 | Host propio | QuickJS-ng + Skia + vistas SO | T1–T6 | **Futuro** — requiere renderer Skia de producción |
| Linux embebido | — | QuickJS-ng | T1–T3 | Futuro — viable por arquitectura (informativo, no normativo) |
| MCU potentes (ESP32-S3) | — | Motores mínimos (XS/Elk) + LVGL | — | Especulativo — subconjunto, sin compromiso de entrega |
| Arduino Uno y clase similar | — | — | — | **No** — físicamente imposible (2–8 KB RAM) |

### 19.2 Política de render por plataforma

| Plataforma | Default | Notas |
| --- | --- | --- |
| Android | **Platform Views** (ADR-0009) | `auto`/`native` → vistas SO; `custom` → path Skia (gate de promoción) |
| iOS (spec) | Platform Views | Mismo contrato; `custom` → Skia + Graphite/Metal previsto |
| Linux nativo | Platform Views GTK | Sin Skia: `custom`/`canvas` degrada por cap `supportsSkia` ausente — exclusión declarada del target |
| Web | DOM siempre | `custom` equivale a render declarativo, nunca canvas global |
| Desktop D1 | DOM (WebView SO) | «Empaquetado» honesto |
| Desktop D2 | Platform Views + Skia opt-in | Mismo modelo móvil |

### 19.3 Promotion gate de Skia

Skia solo puede promocionarse a default si cumple TODO (contrato desde v4.1, vigente): jank ≤ 1 % en ARM real; P99 no supera Platform Views en >2 ms; cero bitmap uploads de pantalla completa; memoria a baseline tras dos rondas; sin regresión de startup/energía/APK; texto, input y accesibilidad con estrategia comprobada; Graphite con fallback automático a Ganesh; ventaja medible en workloads reales.

Estado: el PoC midió Ganesh viable (23.4 % → 0.5 % jank con `eglSwapInterval(0)`), pero accesibilidad/IME sin estrategia y el árbol dual C++/Kotlin sin unificar — **Skia sigue opt-in, no promocionado**.

### 19.4 Cómo se añade una plataforma nueva — receta normativa

La arquitectura está diseñada para que añadir una plataforma sea barato **en la parte compartida** y honesto **en la parte que diverge**. La regla (AGENTS.md): toda plataforma nueva es `src/backends/<p>/` + `targets/<p>/` — pero la mitad JS casi nunca necesita código nuevo, porque la divergencia entra por cuatro niveles ordenados:

| Nivel | Mecanismo | Cuándo aplica |
| --- | --- | --- |
| 1 | **Capacidad opcional del bridge** (`supportsNativeList?`, `supportsSkia?`, `uiWorkletStart?`, `flushOps?`…) | El host no implementa la capacidad → el backend degrada a un fallback declarado. Es el nivel por defecto: no cuesta ni un archivo. |
| 2 | **`Platform.select({…})`** | Una constante o config difiere por plataforma (valores, no comportamiento). |
| 3 | **Archivo `X.<plat>.ts`** | Comportamiento JS realmente distinto — el resolver ADR-0101 (`.<plat> → .native → base`) lo elige en build sin tocar imports. |
| 4 | **`src/backends/<p>/` nuevo** | Solo si el contrato del bridge no alcanza. Si eso pasa, primero se discute ampliar el contrato (versionado, ADR) — bifurcar el backend es el último recurso. |

`backends/android` se renombró a `backends/native` en v5.6 exactamente por esto: el archivo no contenía nada Android-específico — todo sale por métodos genéricos de `ElurBridge`. Un host iOS, Linux o Windows que implemente la superficie completa **reutiliza el mismo archivo sin tocarlo**.

**Lo que una plataforma nueva reutiliza intacto (cero trabajo):** IR + reconciler + signals + router + `backends/native` + `mount.native.ts` + pipeline de bundles (`gen-bundle → gen:es5 → gen:qjsc/gen:hbc` — el bytecode es arch-independiente) + suite de paridad (<!-- docgen:parity-runs -->84/84<!-- /docgen:parity-runs --> lanes ejercitan el backend en qjs y hermes sin host) + harness de paridad geométrica (`ElurTrace` rects) + presupuesto de divergencias (§9.2) + TCK de módulos.

**Lo que una plataforma nueva escribe (todo en `targets/<p>/` + glue de `cli/`):**

| Pieza del host | Qué implementa | Linux (GTK4) | iOS (UIKit) | Windows (WinUI/Win32) |
| --- | --- | --- | --- | --- |
| Motor JS | QuickJS-ng embebido + eval de source/bytecode | C API in-process — sin JNI, `flush` recibe el string directo | QuickJS-ng vía ObjC++ bridge (Hermes-ios después) | QuickJS-ng in-process (C++/WinRT) |
| `flush*` | Recibir ops JSON/binario y aplicar al árbol de widgets | GLib main loop | Dispatch a main queue | DispatcherQueue |
| Aplicador | `create-node` → widget real; rects de Yoga → geometría | GtkFixed/posición absoluta (Yoga ya resolvió) | `UIView` + frames | `UIElement` + `Canvas`/`Arrange` |
| `requestFrame` | Un disparo por frame | `gtk_widget_add_tick_callback` | `CADisplayLink` | `CompositionTarget.Rendering` |
| `setTimer`/`clearTimer` | Timers del runtime | `g_timeout_add` | `Timer`/`DispatchQueue.asyncAfter` | `DispatcherQueueTimer` |
| Medida de texto | Métrica exacta del widget nativo | Pango (`pango_layout_get_pixel_size`) — síncrona in-process | `UILabel`/TextKit — `dispatch_sync` a main con timeout+drain (patrón Android) | DirectWrite/`TextBlock.Measure` |
| Lista nativa | Ops 18–23 (cap `supportsNativeList`) | `GtkListView` signal-factory ≈ inflateRow/bind | `UICollectionView` diffable — **el punto a falsar del spike** | `ItemsRepeater`/`ListView` |
| `openUrl`, `colorScheme`, lifecycle | Integración SO | `gtk_show_uri`, preferencia Adwaita dark | `UIApplication.open`, traitCollection | `Launcher`, `UISettings` |
| Empaquetado | `elur build --target <p>` | binario + `.desktop` → AppImage, luego `.deb`/`.rpm`/Flatpak | xcodebuild → `.ipa` (CI `macos-15`) | MSIX/`.exe` |
| Clave de plataforma | `PLATFORM_FILE_ORDER` | `linux` → `[linux, native]` (nueva — `desktop` está reservada a Tauri/DOM) | `ios` → ya existe | `windows` → `[windows, native]` (nueva) |

**Riesgos que la receta no elimina (declarados):**

- **Medida de texto** — Pango ≠ Paint Android ≠ TextKit ≠ DirectWrite. Es donde vive la divergencia semántica real; se mide con el harness de rects y se gobierna por el presupuesto §9.2, no se presume cero.
- **Cromo del tema del host** — GTK/Adwaita (y UIKit/AppKit) traen apariencia propia exactamente como el Material button de Android (ADR-0125): el contrato exige neutralizarla por widget — el aspecto sale del estilo.
- **Lista nativa** — la cap se puede omitir y caer al path JS, pero las listas son el caso de rendimiento: implementarla es parte del target serio, y su mapeo puede devolver ajuste de la abstracción (éxito del spike igualmente).
- **`canvas`/`custom`** — sin cap `supportsSkia` el target degrada; declarado como exclusión, no como bug.
- **Simulador ≠ device** — CI macOS valida corrección y geometría; el ledger de perf de iOS exige hardware real eventualmente.
- **Costo de iteración desigual** — Linux itera local y en CI ubuntu+`xvfb`; iOS itera por CI `macos-15` (minutos ×10 en repo privado); Windows exige MSVC (WinUI 3 no cross-compila con mingw) — runner `windows-*` o máquina real.

**Gaps del contrato que los targets desktop exponen** — enumeración completa con recomendaciones en `docs/propuestas/targets-nativos-nuevos.md` §4. El vocabulario de eventos era táctil (EVENT_CONTRACT 3) <!-- docgen:skip -->: `pointer`, `contextmenu` y `key` aterrizaron en `EVENT_CONTRACT 4` con el primer aplicador desktop (Linux fase 1, ADR-0159) — un solo bump + emisores, para no romper el parse fail-closed de envelopes antes de tiempo. Políticas ya declaradas en el mismo ADR: orden de Tab = orden de documento, focus ring gestionado por el host, scrollbars = cromo del host, cursor = heurística del host, texto seleccionable = exclusión inicial (paridad con móvil), `__elur_back` = atajo Alt+← donde aplique, suspend/resume sin equivalente desktop (solo `close`), una sola ventana, y `window{}` aditiva en `elur.app.json`.

**Faltantes iOS detectados al especificar** (propuesta §3.2): `UITextInput` más pesado que `InputConnection` → campos con `UITextField`/`UITextView` reales; safe-area → padding del root host-side; Dynamic Type → mismo mecanismo fontScale; ATS → image service https-only; universal links = entitlement + AASA server-side (fase 1 solo URL scheme); **veto JIT de iOS** — qjs/Hermes interpretados OK, el tier WASM de §20 queda vetado si depende de JIT; single-scene declarado; LaunchScreen obligatorio.

**Orden decidido (2026-10-07):** Linux primero, iOS después, Windows como cuarto host. Linux falsifica la pregunta «¿el `ElurBridge` es Android disfrazado?» con iteración local (máquina dev + CI ubuntu+`xvfb`, sin minutos ×10) y produce los dos prerequisitos que iOS consume: el lift de Yoga a `native/` y la especificación de los ~15 métodos del host object como ABI. El spike iOS llega entonces con el ciclo CI acotado al aplicador UIKit; Windows espera a que el ABI esté ejercido por dos hosts nativos — su toolchain MSVC-only lo hace el más caro de iterar.

**Estado (v5.10):** la receta quedó **falsada y ejecutada** — `targets/linux` es el segundo host nativo implementado (ADR-0160…0171, 0174…0177). QuickJS-ng in-process en un solo hilo GTK (mismo contexto JS — `flushOps` aplica las ops sin serialización); aplicador sobre `GtkFixed` + Yoga (`insert-child` con `index` → `gtk_widget_insert_before`, orden de inserción = z-order); medida Pango síncrona; `gtk_widget_add_tick_callback` para frames y GLib para timers. Sobre esa base el host cubre: vocabulario de eventos completo — incluidos `pointer`/`contextMenu`/`key`/`hover`/IME `composition`/`select` y los gestos `longPress`/`pan`/`submit`/`shortcut` con entrada real (ADR-0179) (payload `{start,end}` en unidades UTF-16 — ADR-0021); `spans` con hit-test de href (ADR-0167); `stateStyle` por pseudo-estados GTK (ADR-0168); `animate`/`animate-exit` con overlay zombie (ADR-0169); transiciones nav system y **declarativas** (`registerTransition` — ADR-0165) e **interactivas** (swipe-back edge-drag, ADR-0013 §6); `overflow:hidden` con clip a border-box redondeada (ADR-0163); ImageService vía libsoup single-thread (ADR-0170); `update-semantics` → AT-SPI con live-regions (ADR-0171); módulos `state`/`kv`/`location`/`i18n`; `fontScale` desde GSettings (ADR-0162); `--deeplink`/`--screens`/`--trace` para paridad de tooling con Android (ADR-0161). El TCK corre sobre el host real con `run-tck --host`: sesión **35/35** (carril de host incluido) y módulos **17/17** con el módulo de contrato `elur.tck` en C++. Los checks nuevos de ADR-0172 fallaron antes de corregir el host — JSON de replies con controles sin escapar, parser sin pares surrogate y `__elur_commit_ack` siempre con frame 0 — prueba de que ahora certifican algo (suite de regresión del contrato, no conformidad de tercero — §17.2). El carril de plataforma `cli/tck-platform-linux.mjs` (AT-SPI + XTest + capturas, ADR-0176) corre **29/29** (los 20 originales + 9 carriles de eventos con entrada XTest real — long-press, drag, atajo, teclas): geometría real, click/wheel inyectados (destapó el bug `snprintf`+locale que congelaba `scrollFeed`), IME, lifecycle, imagen, fuentes, i18n, `dir`→RTL, `as`→rol `heading` AT-SPI, NavState persistente tras SIGKILL+relaunch y memoria. **Pendiente declarado**: `semantics.actions` (GTK4 no expone acciones AT-SPI por instancia), `enterkey` (sin hint de acción IME en GTK4), `shell` (cromo móvil), delegado `layout`, platform views, `uiWorklet`, scrollbars (cromo de plataforma aceptado) y `flushBinary` (bajo valor — `flushOps` mismo-contexto ya evita serialización). Packaging fase 2 entregado: AppDir→AppImage con loaders gdk-pixbuf y fuentes del bundle (ADR-0177).

# PARTE III — JUSTIFICACIÓN

## 20. Opciones descartadas y por qué

| Opción | Veredicto | Razón |
| --- | --- | --- |
| Flutter-like: dibujar TODO con canvas | Descartado | Condena la web (SEO, accesibilidad, peso) |
| WebView única (Ionic/Cordova) | Descartado | No es nativo; rendimiento y UX limitados |
| react-native-web como capa web | Descartado | Capa de compatibilidad DOM sin IR ni contrato de renderer propio — sí soporta SSR (Next/Expo Router) y mapea `role`→ARIA; lo que le falta es la frontera serializable |
| WASM como runtime de UI | Descartado | Sin acceso maduro a DOM ni vistas del SO; peso adicional |
| WASM como tier de módulos portables | En evaluación (informativo, no normativo) | Un módulo de cómputo para todos los hosts — pendiente medir tamaño/arranque del runtime WASM en móvil; sin compromiso de entrega |
| Reescribir el core en Rust/C++ | Descartado | Elur es JS/TS: signals y tooling viven en ese ecosistema |
| ECS para la UI | Descartado | Diseñado para juegos; la UI reactiva se modela con grafos de dependencias |
| Impeller como renderer | Pospuesto | Sin SDK standalone; extraerlo de Flutter/engine tiene coste desproporcionado |
| Motor JS único para todo | Descartado | Hermes es mejor en prod móvil, QuickJS-ng en dev/worklets/desktop — roles fijados |
| SharedArrayBuffer como mecanismo único del bridge | Descartado | Hermes no lo soporta completo; en su lugar CESM opt-in |
| CSS completo como layout portable | Reformulado | Subconjunto por perfiles (L1 certificado por oráculo; L2+ futuro) |
| Vistas SO para todo el UI | Reencuadrado | Es el default de `auto`/`native` (ADR-0009); `custom` reserva el path Skia |
| Router dual (web + nativo) | Descartado | Una tabla declarativa con ejecutores por plataforma |
| Skia como renderer por defecto | Descartado (ADR-0009) | Platform Views gana en jank (0.074 % vs 0.500 %), memoria (−24 MB), IME/a11y gratis |
| FlatBuffers para el wire | Evaluado, no adoptado | Las vtables aumentan bytes/op; su encoder JS depende de `TextEncoder` (prohibido); codecs propios generados |
| JSC/V8/PrimJS como motor adicional | Descartado | JSC sería un tercer motor sin JIT para apps; V8 por tamaño; PrimJS ES2019 con comunidad pequeña |
| Segundo runtime Hermes para worklets | Descartado | QuickJS-ng en mini-contextos del hilo UI: instanciación barata, sin pausas GC en frame |
| ES5 para todos los motores | Reemplazado | Lowering por motor derivado del corpus de conformidad (45 probes) |
| Graphite/Vulkan en producción | Congelado | El prebuilt Skia m147a no trae símbolos `skgpu::graphite`; requiere build propio — diferido |
| Fork de Valdi como runtime | Descartado | Closed-source hasta finales de 2025 (snapcraft/valdi); su compilador a `.valdimodule` no aporta web ni contrato versionado — Elur converge al mismo diseño manteniendo IR+TCK+SSR |
| Compilar JS→Kotlin/Swift (vía uni-app x) | Descartado | Elimina el motor JS pero ata el DX a un lenguaje propio (uts/uvue) y rompe el modelo de bundle embebido/SDUI; Elur mantiene JS + protocolo versionado |
| React Strict DOM como capa | Descartado | Es vocabulario sobre React, no runtime: Elur ya tiene vocabulario semántico + runtime + host completo |
| JSX→IR como lane de autoría | **Diferido, no vetado** | El IR no casa con sintaxis (§4.1 #2): un compilador opcional JSX→IR aportaría tooling IDE + pool React manteniendo `ui`` ` como camino zero-build; el parser JSX es trabajo de toolchain, no de arquitectura |

## 21. Comparativa

Criterios verificables, no de marketing. Primero la anatomía real de cada plataforma (qué ejecuta el código, qué dibuja los píxeles, cómo cruzan la frontera), después las tablas por familia y las diferencias que importan.

### 21.1 Anatomía real de cada plataforma

| Plataforma | Lenguaje / motor | Layout | Qué dibuja | Frontera JS↔nativo | Web |
| --- | --- | --- | --- | --- | --- |
| **Elur Universal** | JS/TS — Hermes, QuickJS-ng o V8 | Yoga 3.2.1 vendored (perfil L1, unidades lógicas) | Vistas del SO; Skia opt-in en `canvas` | **Display List binario versionado** (DL_ABI <!-- docgen:dl-abi -->11<!-- /docgen:dl-abi -->) + canal `__elur_*` cerrado | DOM real + SSR + hidratación |
| **React Native** (+Expo Router) | JS/TS — Hermes/JSC | Yoga | Vistas del SO (árbol shadow Fabric en C++) | JSI bridgeless: referencias directas, sin stream de ops serializado | No nativo (RNW = shim; Expo DOM components en desarrollo) |
| **React Strict DOM** (Meta) | = el motor de RN / React DOM | CSS estricto ↔ Yoga | **Capa de vocabulario**, no runtime: `html.*` → `<div>` real en web (Babel flatten + StyleX estático) / `View` RN en nativo | La de RN subyacente | Nativa del diseño (subset DOM estricto); experimental |
| **Lynx** (ByteDance) | JS — PrimJS propio (fork QuickJS) | Motor de layout propio | **Element set propio** auto-renderizado — no vistas del SO | Dual-thread nativo del diseño (background + main) | Target web limitado, sin SSR |
| **Valdi** (Snap) | TSX → compilador → `.valdimodule`; QuickJS (Android/desktop) + JavaScriptCore (iOS) | Yoga (spec Flexbox web) | Vistas del SO (UIKit/Android Views); Skia en desktop | **Protocolo binario de comandos** (`CreateElement`, `MoveElementToParent`, `SetAttributeStyle`…) — el mismo patrón que el Display List | No hay target web |
| **uni-app x** (DCloud) | `uts` (TS-like propio) + uvue — **compila a Kotlin/Swift/ArkTS** | Motor uvue | Vistas nativas compiladas | **No existe** — el código ya es Kotlin/Swift (JS solo en web/mini-programas o «modo vapor») | H5/JS; el objetivo real son mini-programas |
| **Flutter** | Dart AOT | Motor propio | Canvas propio (Impeller) | Platform channels asíncronos | WASM/canvas, SEO deficiente |
| **Compose Multiplatform** | Kotlin | Compose layout propio | Skia/Skiko en todos los targets | Mismo lenguaje (sin puente) | WASM/canvas experimental |
| **Qt** (QML) | JS V4 + C++ | Anchors/layout propio | Scene-graph propio sobre RHI (Vulkan/Metal/D3D) | Bindings C++↔QML nativos | Qt for WebAssembly = canvas |
| **Ionic + Capacitor** | JS/TS del browser | CSS/DOM | **WebView siempre** | Bridge de plugins Capacitor | Nativa del diseño (la app ES web) |

### 21.2 Familia «JS → vistas nativas» — el espacio exacto de Elur

| Criterio | Elur | React Native | Lynx | Valdi |
| --- | --- | --- | --- | --- |
| Elementos renderizados | Vistas del SO | Vistas del SO | Element set propio (no vistas del SO) | Vistas del SO |
| Contrato JS→UI | Display List versionado + wire corpus byte-exacto | JSI imperativo sin serializar | Updates dual-thread propios | Stream binario de comandos (fijo, sin versión pública) |
| IR versionado + conformidad | IR <!-- docgen:ir -->10<!-- /docgen:ir --> / DL_ABI <!-- docgen:dl-abi -->11<!-- /docgen:dl-abi --> / TCK T1–T6 | No | No | No |
| UI en hilo dedicado | `UIThreadRunner` (QuickJS en UI thread, opt-in) | Reanimated worklets (opt-in) | Nativo: dual-thread desde el diseño | No (hot reload + pooling sí) |
| Módulos | Ambient + manifest generado + permisos mergeados + DSL de tipos | TurboModules + autolinking | Integración nativa manual | Integración nativa (custom views/attributos) |
| File-routes + `href` | Sí (ADR-0133) | Expo Router (capa DX) | No | No |
| Madurez | Mareas + TCK (joven) | Producción masiva | Producción masiva (ByteDance) | ~8 años en producción (Snapchat) |

**Valdi es la convergencia independiente más cercana**: mismo stack (QuickJS + Yoga + protocolo binario de ops + pooling de vistas + medida con placeholder) — valida la arquitectura de Elur. Diferencias reales: Elur añade IR/ABI versionado, TCK público, web DOM/SSR y el sistema de módulos ambient; Valdi añade compilador a `.valdimodule`, desktop ya entregado y madurez a escala Snap.

**React Strict DOM no compite — es ortogonal**: un subset estricto de APIs web escrito encima de React; en web se aplana a DOM real con CSS estático (cero overhead) y en nativo cae a vistas RN. No define runtime, router ni contrato — es la estrategia de Meta para converger React DOM y RN. Elur comparte la intuición (vocabulario semántico neutro) pero la implementa como plataforma completa.

**uni-app x es el enfoque opuesto**: en vez de un IR versionado interpretado por hosts, `uts` compila a lenguaje nativo — desaparece el motor JS del hot path (VDOM mode), con coste: DX propio (uts/uvue), tooling DCloud, y el objetivo real sigue siendo mini-programas chinos. uni-app clásico = JS + WebView/nvue, caso distinto.

### 21.3 Familia «renderer propio / WebView»

| Criterio | Elur Universal | Flutter | Compose Multiplatform | Qt (Qt Quick/QML) | Ionic |
| --- | --- | --- | --- | --- | --- |
| Renderer | Vistas SO + Skia opt-in (`custom`) | Canvas propio (Impeller) | Skia/Skiko en todos los targets | Scene-graph propio (RHI) | WebView siempre |
| A11y / text shaping | Del SO (T4 exigido) | Reimplementados | Reimplementados por target | Propios | Del browser |
| Web real | DOM + SSR + hidratación | Canvas/WASM, SEO deficiente | WASM/canvas, mismo límite | Qt for WebAssembly = canvas | DOM, pero nativo siempre es WebView |
| Desktop | D1→D2 (roadmap) | Sí | Sí (maduro, Compose Desktop) | Sí (origen del framework) | Sí (WebView/Electron) |
| Embedded | Futuro (JS mínimo) | No | No | Sí (histórico) | No |
| Lenguaje | JS/TS | Dart | Kotlin | C++/QML (JS V4) | JS/TS |
| Conformidad pública | TCK + wire corpus | No | No | No | No |

### 21.4 Diferencias reales que sostienen a Elur

1. **Web como target de primera clase sin WebView ni parche**: de las que renderizan vistas del SO (RN, Valdi, Lynx-en-elementos-propios), ninguna tiene DOM real + SSR + hidratación; de las web-first (Ionic), ninguna sale del WebView. RSD lo intuye pero es solo vocabulario.
2. **Contrato versionado verificable**: IR <!-- docgen:ir -->10<!-- /docgen:ir --> / DL_ABI <!-- docgen:dl-abi -->11<!-- /docgen:dl-abi --> / NATIVE_ABI <!-- docgen:native-abi -->7<!-- /docgen:native-abi --> / SEMANTICS <!-- docgen:semantics-v -->3<!-- /docgen:semantics-v --> + TCK + wire corpus byte-exacto — ningún alternativo publica equivalencia de conformidad.
3. **Módulos como arquitectura, no como feature**: ambient + manifest generado + permisos mergeados + DSL de tipos + sentinel de ausencia (§14). RN autolinking y los plugins de Capacitor son convenciones de empaquetado, no contrato negociado.
4. **Triple motor con paridad verificada**: Hermes/QuickJS-ng/V8 con <!-- docgen:parity-runs -->84/84<!-- /docgen:parity-runs --> lanes — RN fija Hermes/JSC, Valdi fija QuickJS/JSC por plataforma, Lynx su PrimJS.
5. **IR como target de generación por máquina** (§4.7): serializable + versionado + validable por esquema — el mismo diseño que A2UI (Google, nov-2025) exige a sus renderers y que SDUI lleva años improvisando por empresa (Airbnb/Lyft/Yelp). JSX y los widget-trees son sintaxis compilada a código, no un formato de datos con contrato.

### 21.5 Qué hace mejor cada uno (honesto)

- **Expo/RN**: ecosistema, madurez, librerías, OTA (EAS), comunidad — Elur no compite ahí todavía.
- **Valdi**: ~8 años en producción Snapchat, compilador a `.valdimodule`, desktop ya entregado, hot reload maduro — Elur no tiene esa escala ni el target desktop aún.
- **Lynx**: escala ByteDance, dual-thread desde el diseño — Elur lo tiene como worklets opt-in, no por defecto.
- **React Strict DOM**: la migración incremental React↔nativo vía subset web es una idea que Elur no ofrece (Elur exige `ui`` ` desde el principio).
- **uni-app x**: eliminar el motor JS compilando a nativo es la solución más radical al coste del bridge — y targets de mini-programas (WeChat/Alipay) fuera del alcance de Elur.
- **Flutter**: consistencia píxel-perfecta cross-platform, tooling maduro.
- **Compose Multiplatform**: `expect`/`actual` de KMP es un modelo de módulos por plataforma excelente (Elur lo aproxima con ambient + bindings); desktop ya estable.
- **Qt**: trayectoria en embedded/desktop, licencias para producto comercial real.
- **Ionic**: time-to-market para equipos web — el camino WebView es legítimo cuando no se necesita nativo.

**Lo que Elur toma de cada uno** (panorama de referencia): de RN/Expo Router, la ergonomía ambient de paquetes y la convención file-routes; de Flutter/GoRouter, la tabla de rutas única; de Reanimated, el modelo de worklets (con capturas validadas en vez de `toString`); de Lynx, la idea de primer frame síncrono y runtime UI-thread (implementado con QuickJS-ng, no PrimJS); de Valdi, pooling de vistas, medida con placeholder y el propio patrón del protocolo binario de comandos; de react-strict-dom, el vocabulario HTML-semántico sobre nativo; de Compose Multiplatform, el contrato por plataforma de KMP; de Yoga 3, errata W3C como comportamiento por defecto.

## 22. Riesgos y mitigaciones

### 22.1 Riesgos cerrados con evidencia (v4.1 → v5.4)

Transporte JSON (binario default), integración Hermes (standalone sin RN, HBC 99), divergencia dev/prod (suite en ambos motores, <!-- docgen:parity-runs -->84/84<!-- /docgen:parity-runs --> lanes en CI por PR), orden de hijos (fuente única + transacciones), native heap (plateau verificado), router universal (paridad + 6 modos), hidratación (sin re-render), CESM (ring + ops extendidas on-device), accesibilidad (op dedicada + T4 + materialización on-device + foco restaurado, ADR-0149), IME composición (protocolo + deferral con IME real), Yoga stale (3.2.1 con oráculo doble), divergencia visual web↔Android (paridad geométrica 168/168 automatizada en CI), flash de tema en SSR (cookie/client-hint), texto inline (spans `update-props`, ADR-0147), acumulación de divergencias (presupuesto + gate CI, ADR-0146), proliferación de opcodes (admisión enforceada en codegen, ADR-0145), divergencia de la lista nativa vs reconciler (ops dedicadas + generation tokens + TCK + misma matemática Yoga), ABI drift entre contratos (versiones pineadas + corpus wire byte-exacto + fail-loud), muerte de proceso mid-call (`session_reset` + snapshots de estado/NavState incl. scroll y foco por entry, ADR-0148/0149 — verificado en device), vocabulario semántico para formularios reales (estados expanded/invalid/required, rango valueMin-Max-Now-Text, acciones a11y custom y `action` como evento universal — ADR-0152).

### 22.2 Riesgos abiertos

La columna **Estado** distingue lo que falta de lo que ya está resuelto y solo se monitorea: **bloqueado** (hardware fuera del delivery actual), **latente** (mitigación activa, condición de cierre aún no cumplida), **parcial** (mitigación medida que no agota el riesgo) y **mitigado — permanente** (resuelto en la medida posible; el residual es inherente y se vigila, no es trabajo pendiente).

| Riesgo | Probabilidad | Impacto | Mitigación | Estado |
| --- | --- | --- | --- | --- |
| Accesibilidad del renderer custom es trabajo de años | Alta | Alto | No promocionar Skia sin el gate; Platform Views da a11y gratis | **Latente** — gate de ~10 condiciones (§19.3) sin satisfacer; la a11y real vive en views |
| iOS sin validar | Media | Alto | Spec ADR-0010 lista; spike planificado vía CI macOS tras el target Linux (§19.4) | **Parcial** — backend nativo compartido ya en sitio; falta `targets/ios` y el runner |
| Linux nativo sin validar (abstracción con un solo host) | Baja | Alto | `targets/linux` GTK4 como segundo host — falsificó el riesgo con iteración local (§19.4) | **Mitigado** — host GTK4 implementado sobre el mismo `backends/native` (ADR-0160…0172); el residual es T4/T5/T6 parciales (§19.1) |
| Spec no implementable por terceros | Alta | Alto | ABI de host como dato normativo (Apéndice I generado + test de deriva), TCK que certifica al host, `run-tck --host` con reporte (ADR-0172); licencia resuelta (ADR-0173) | **Parcial** — falta un tercero real, firma del OWFa, repo público y gobernanza; el mapeo estilo→Yoga es C++ compartido desde ADR-0174 (un tercero solo implementa su aplicador) |
| Escala real (apps 200+ nodos con imágenes) | Media | Alto | Primera app real como milestone; stress ya cubre 1000 items/40K nodos | **Parcial** — Mareas (matriz en emulador) + stress cubren el piso; falta app grande con imágenes |
| Dependencia de Yoga upstream | Baja | Medio | Vendored puro + oráculo detecta divergencias en cada bump | **Mitigado — permanente** — el residual (un bump futuro diverge) no se elimina, se detecta: doble oráculo por bump |
| Toolchain iOS no probado | Media | Alto | Fuera de scope; el pipeline Gradle/Kotlin ya probado como patrón | **Bloqueado** — mismo gate de hardware |
| Plugin ecosystem fragmentado | Media | Medio | Manifest + codegen + `plugin check/sync` + TCK-módulos | **Mitigado — permanente** — tooling en su lugar; el residual es adopción de ecosistema, no defecto |
| Lowering ES5 permanente (TDZ/BigInt distintos dev/prod) | Media | Medio | Corpus 45 probes en los 3 motores por PR; invariante documentado — impuesto irreductible de 3 motores | **Mitigado — permanente** — la semántica divergente está medida y congelada; el código embebido no puede depender de ella |

### 22.3 Deuda declarada activa (extracto de `docs/PENDIENTES.md`)

La deuda de v5.0 se cerró en bloque (plugin sync/lint, hot reload con estado, mini-flex→Yoga, PointScaleFactor, features Yoga 3.2.1, a11y state/hint, CESM CAS/wait/struct, métricas `getYogaCount`+heap JS, codecs generados, Coil 3, deps androidx + tooling de tests, delegado de layout, PoC Taffy, re-corrida TCK on-device). Lo que sigue abierto:

- Skia renderer del árbol completo (hit testing, foco, IME, a11y, texto shaping, GPU) — gate §19.3.
- **Contenido mixto inline / shaping completo — fase 2 de rich text, diferida** (ADR-0147): chips/imágenes dentro del flujo del párrafo y superficie `custom` con shaping completo requieren motor de texto con line-breaking (Skia Paragraph o TextLayout); el camino previsto es hoja medida vía `measureLeaf`, no delegado de rects. Los spans de estilo/enlace ya están implementados (§9.5).

Los tres riesgos de auditoría de la §9 de `PENDIENTES.md` quedaron cerrados en v5.3: rich text por `spans` (ADR-0147), presupuesto de divergencias con fichas y gate CI (ADR-0146), regla de admisión del vocabulario de opcodes con enforcement en codegen (ADR-0145). Y cuatro ítems más de esta lista se cerraron el 2026-10-07: scroll restoration tras remount (ADR-0148), gestión de foco por entry (ADR-0149), `sticky` como prop post-layout (ADR-0150 — el canal scroll→layout previsto resultó innecesario) y la métrica de % compartido — medida real sobre Mareas: **90.7 %** de líneas compartidas (`cli/measure-shared.mjs`), por encima del claim 70–80 %. De la revisión externa (§11 de PENDIENTES): política de migración de snapshots con ventana y drop con log (ADR-0151) y la comparación simétrica de motores — qjsc-bytecode reduce el init de QuickJS 80→6.6 ms (el gap era parse); Hermes sigue ganando eval (~24 % en stress) pero qjsc gana tamaño (−25 %) y RSS — `cli/measure-engines.mjs` §18.1 — y el vocabulario semántico para formularios reales: SEMANTICS_VERSION 3 con expanded/invalid/required/valueMin-Max-Now-Text/actions/mixed + evento `action` (ADR-0152). El segundo lote de §11 cerró otros cinco: `sticky` entró al corpus wire y al oráculo Chromium con paso de scroll fijado (29 ok / 0 fail — `aspect-ratio` convergió de paso); la matriz de paridad dejó de ser un punto (`visual-parity --matrix` con viewports/dark/RTL/fontScale + diff perceptual — ADR-0154, **carriles Android corridos en emulador API 35**: RTL ambiente cableado a Yoga — ADR-0155 — y dos divergencias estructurales fichadas en el manifiesto); la puerta doc↔código eliminó la copia manual de números (`doc-data.json` + bloques `docgen` + guard inline — ADR-0153); la métrica de % compartido pasó a ser honesta (cuenta el Kotlin/Swift que el dev escribe: Mareas declara 0 líneas); y la matriz de API Android quedó declarada en §15.3 generada de `build.gradle.kts`.

- Adopción Taffy como delegado `layout:"grid"` (evaluación hecha; espera consumidor de CSS Grid completo).
- `space-evenly` y resto del vocabulario Yoga sin consumidor.
- 120 Hz efectivo, Perfetto/FrameTimeline en producción.
- Divergencias Yoga↔CSS documentadas en `web-divergences.json` (semánticas, no bugs — se monitorean en CI).

## 23. Estado, deuda declarada y próximos pasos

### 23.1 Estado por fase

| Fase | Contenido | Estado |
| --- | --- | --- |
| Fase 0 — Spikes y validación | Transporte binario, Skia PoC + gate, Hermes, router Fase 0 | ✅ Cerrada (2026-08-31 / router 2026-09-03) |
| Phase 1 — MVP móvil Android | Renderer Platform Views, reconciler, módulos, toolchain build/release | ✅ Sustancialmente implementada |
| Phase 1.5 — Worklets/UI runner | UIThreadRunner QuickJS, CESM JS↔UI, gestures | ✅ Implementado con límites |
| Certificación v5 | Layout L1 + doble oráculo + Yoga 3.2.1, semántica op, IME protocol, codec binario, observabilidad, PSF | ✅ Implementado y verificado on-device (2026-10-04) |
| Phase 2 — Web completa | SSR/Kit + streaming + SSG universal + build `--ssr` + tema sin flash | ✅ Implementado (islands queda diferido) |
| DX/paridad (lecciones Mareas) | L1 en web, `ui`` expresiones, `createTheme`, file-routes, fuentes, i18n, paridad geométrica + CI | ✅ Implementado (§17.4) |
| Phase 3 — Desktop D1 + tooling extra | Tauri empaquetado | ⬜ Siguiente target confirmado |
| Linux nativo | `targets/linux` GTK4+Pango+QuickJS; lift de Yoga + ABI del bridge | ✅ Implementada — host funcional (§19.4) + packaging AppImage con loaders/fonts (ADR-0177) |
| Phase 4 — Desktop D2 + linter completo | QuickJS-ng + Skia desktop, linter de portabilidad completo | ⬜ Futuro |
| iOS | Spec lista; spike vía CI macOS, sin hardware propio | ⬜ Tras Linux |
| Futuro | SDUI (Capa 8), embebidos, WASM-tier (informativo, no normativo) | ⬜ |

### 23.2 Exclusiones de scope (declaradas, no deuda)

iOS completo (SPM/xcframework), Desktop D1/D2, publicación npm pública, AAR en Maven Central público, firma real del publisher, device farm y CI multi-host externo, OTA + SBOM firmado, app de producto fuera del repo, proceso de gobernanza/RFC externo.

### 23.3 Próximos pasos (orden sugerido por impacto/riesgo)

1. **Habilitar a un tercero** (ADR-0172/0173) — decisiones del autor: licencia ya elegida (ADR-0173 — falta la firma del OWFa y publicar), repositorio público (la fuente de este documento ya está versionada desde ADR-0178), proceso de RFC para contratos y registro de reportes `run-tck`. El mapeo estilo→Yoga ya es `native/layout` C++ compartido (ADR-0174) y el harness de plataforma Linux ya corre sobre AT-SPI + XTest real (29/29, §19.4).
2. **Desktop D1 (Tauri)** — target confirmado, reutiliza el backend DOM + build SSR.
3. **Linux nativo fase 2 — packaging** — binario + `.desktop` → AppImage, luego `.deb`/`.rpm`/Flatpak. La fase 1 (host GTK4) ya está implementada (§19.4).
4. **Spike iOS** vía CI macOS — Linux ya le dejó los prerequisitos resueltos y la ABI ejercida por dos hosts nativos (ADR-0010 + §19.4).
5. **Skia renderer del árbol completo** — habilita `custom` real y D2; gate §19.3.
6. **Taffy como delegado `layout:"grid"`** cuando un consumidor exija CSS Grid completo.
7. **Compilador JSX→IR (lane opcional)** — tooling IDE + pool React sin tocar el contrato; `ui`` ` sigue siendo el camino zero-build (§4.5).
8. **Capa 8 — SDUI / lane de UI agentiva** — el renderer y el IR ya existen; falta transporte + gateway + caché (§4.7). Un adaptador `A2UI→IR` validaría el posicionamiento con un protocolo externo real.

### 23.4 Licencia, patentes y marca (ADR-0173)

| Pieza | Régimen |
| --- | --- |
| Código (framework, hosts, CLI, paquetes, TCK) | **Apache-2.0** — `LICENSE` en `framework/`; `"license": "Apache-2.0"` en los `package.json` |
| Este documento | **CC-BY-4.0** (atribución: «Elur Universal — Documento Maestro de Arquitectura, versión N — Deiver Vasquez») |
| Implementaciones de la spec | **OWFa 1.0** del titular (`OWFA-1.0-Elur-Universal.md`): copyright para implementar + non-assert de patentes + compromiso RAND — cubre a un tercero que escribe un host **sin copiar código** |
| Nombre «Elur» | No licenciado — `TRADEMARKS.md`: fair use nominativo; «compatible con Elur» exige reporte `run-tck` en verde publicado |
| Contribuciones | **DCO 1.1** — `Signed-off-by` del autor humano en cada commit (`CONTRIBUTING.md`) |

Dependencias auditadas (2026-10-12): ninguna fuerza la elección —
runtime JS MIT/0BSD, QuickJS-NG y Hermes MIT, Yoga MIT vendorizado,
deps Android Apache-2.0, Skia BSD-3 condicional, pila GTK LGPL
**enlazada dinámicamente** (no distribuida), DejaVu (Bitstream Vera /
Arev) cuya licencia viaja con los `.ttf` en cada artefacto que el build
genera. `NOTICE` + `THIRD_PARTY_NOTICES.md` recogen los avisos.

**Pendiente**: la promesa OWFa está suscrita por el titular
(`OWFA-1.0-Elur-Universal.md`, `/s/` + 2026-10-12, versionada en este
repo) pero solo es visible para un tercero cuando el repositorio sea
público — hasta entonces la licencia existe en el árbol pero no la ve
nadie.
