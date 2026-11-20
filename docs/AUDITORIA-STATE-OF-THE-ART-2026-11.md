# Auditoría completa — Elur Universal frente al estado del arte (2026-11-07)

> **Edición 2 (verificación reforzada):** se repitió la prueba P0 con el
> build real de `examples/mareas` y con Hermes además de QuickJS-ng. Las
> salidas exactas están en el **Apéndice E**. Se corrigieron dos
> generalizaciones del primer borrador (el desglose de la matriz y el
> conteo de archivos de paridad).
>
> **Actualización 2026-11-13 — P0 ejecutado:** cerré P0.1 (`gen-bundle`
> subpaths), P0.2 (matriz honesta + gate), P0.3 (A2UI Image/label/
> variantes), P0.4 (CSPRNG host-backed), P0.5 (gates doc↔código), P0.6
> (`elur.app.json` en los 25 ejemplos) y P1.6 (cableado de entorno).
> Estado verificado: paridad **114/114**, unit **134 archivos / 1.268
> tests**, typecheck, build Linux, assemble Android (Kotlin + QuickJS +
> Hermes), `check-divergences` (44/44), `gen-doc-data --check` y
> `check-doc-sync --check` verdes. Además, `@elurjs/universal/testing`
> (ADR-0199), `persisted.ready`/`hydrated`, overlays con back/inert/foco
> (ADR-0200), paridad nativa fase 1 de texto/input (ADR-0201),
> `NodeRef.measureInWindow` web (ADR-0202), primitivas headless fase 1+2
> (ADR-0203/0205), `load`/`error`/`fallbackSrc` de imagen (ADR-0204),
> catálogo A2UI Tabs/Modal/ChoicePicker/Icon (ADR-0206), superficie A2UI
> viva (ADR-0207), `checks` de validación (ADR-0208), `loadData` nativo
> por defecto (ADR-0209), primitivas de navegación (ADR-0210), formato
> A2UI localizado (ADR-0211). Red/offline queda fuera del core
> (ADR-0212) y el dev loop gana `--dev-fast` + auto `gen-routes` +
> servidor web/reload (ADR-0213/0214). Las cifras del cuerpo de este
> documento son el diagnóstico fechado 2026-11-07 y se conservan como
> evidencia; el estado vigente está en `docs/ESTADO.md`.

**Alcance:** `framework/` completo (`src/`, `cli/`, `packages/`, `native/`, `targets/android`, `targets/linux`, `tests/`) más el corpus documental (`docs/`, ADRs, `docs/propuestas/investigacion-apps-completas/`, documento maestro v6.0). No se auditan los repos hermanos (`@elurjs/core`, `@elurjs/kit`, `@elurjs/query`, `@elurjs/auth`, etc.) salvo su integración en este repo.

**Método:** lectura del código real, ejecución de los gates del proyecto, reproducción de fallos en QuickJS-ng, contraste con `PENDIENTES-CORE-APPS-COMPLETAS.md` (2026-10-19) y comparación con el estado del arte público a 2026-11-07.

**Veredicto en una frase:** la infraestructura de contratos, motores y hosts es de nivel alto y muy por encima de la media; la **capa de aplicación** y la **veracidad de la matriz de capacidades** van por detrás, y hoy existe un **fallo de empaquetado que rompe el runtime embebido** en QuickJS-ng/Hermes. Antes de añadir features hay que cerrar ese fallo, decir la verdad sobre lo implementado y completar la capa de app.

---

## 0. Resumen para decidir

### 0.1 Los cinco hallazgos que cambian la prioridad

| # | Hallazgo | Severidad | Evidencia |
| --- | --- | --- | --- |
| 1 | **El bundle embebido rompe las APIs de aplicación.** `gen-bundle.mjs` externaliza `@elurjs/core` y su shim `__require` solo devuelve *signals*. `screen-host` importa `_pushComponentContext`/`_popComponentContext` y los llama en **cada** mount; `forms`, `store`, `plugins` y `context` se emiten como `__require("@elurjs/core/...")`. Resultado: `TypeError: not a function` en QuickJS-ng/Hermes. Reproducido con un entry mínimo; el build real de `examples/mareas` contiene la misma llamada rota. | **P0 — bloquea release** | `cli/gen-bundle.mjs:49-56,120-125`; `src/router/screen-host.ts:10,320-324`; `generated/elurRouter.js:30,592`; `bun run test:parity` → 104/114 OK, 10 FAIL |
| 2 | **La matriz de capacidades sobredeclara.** 19 props y 5 eventos figuran `exact` en los tres backends: 15 props solo están implementadas en web (una, `columns`, también parcialmente en Android), 2 (`refreshing`, `endReachedThreshold`) no están en ningún backend, 2 (`safeArea`, `keyboardAvoiding`) dependen de insets que ningún host actualiza, y los 5 eventos no se despachan en ningún backend. El validador SDUI y `strictProps` confían en ella, así que un documento puede validar una prop que el host ignora en silencio. | **P0 — integridad del contrato** | `src/ir/schema.ts:701-901,949-974`; `ElurRenderer.kt:2953`; `elur_applicator.cpp:1530`; `src/backends/web/index.ts:1578-1660` |
| 3 | **La capa de aplicación está a medias.** No existen overlays/portales/back interceptors, primitivas headless, testing harness, `@elurjs/query`, SSE/WebSocket, subida de ficheros, SDUI app-level (`doc.lifecycle/queries/commands/forms/overlays`, `sduiScreen`) ni AG-UI/MCP Apps. | **P1 — apps completas** | `src/` no tiene `overlays/`, `primitives/`, `testing/`; `package.json` no depende de `@elurjs/query`; `src/sdui/envelope.ts` no tiene esas secciones |
| 4 | **APIs públicas “de papel” (casi cerrado).** `viewport`/`windowInsets`/`reducedMotion` cableados (ADR-0197), `persisted.ready`/`hydrated`, `appState` Linux, `NodeRef.measureInWindow` web (ADR-0202) y `loadData` nativo por defecto (ADR-0209). Queda: medida nativa de NodeRef. | **P1 — DX y correctness** | `src/runtime/environment.ts`; `src/app/load-data.ts`; ADR-0202/0209 |
| 5 | **Seguridad y gates (corregido).** `crypto.getRandomValues` ya usa CSPRNG host-backed (ADR-0198); `gen-doc-data`/`check-doc-sync` verdes; 25/25 ejemplos con `elur.app.json`. Queda CRL/OCSP y el plan histórico desactualizado (snapshot). | **P1/P2 — gobernanza residual** | `wintertc-globals.ts`; `docs/ESTADO.md` 2026-11-13; `find examples -name elur.app.json` = 25 |

### 0.2 Lo que ya está y no hay que rehacer

- Contratos versionados y verificados: `IR_VERSION 10`, `DL_ABI_VERSION 11`, `NATIVE_ABI_VERSION 7`, `BRIDGE_ABI_VERSION 1`, `EVENT_CONTRACT_VERSION 5`, `SEMANTICS_VERSION 3`, `SDUI_VERSION 1`, `NAV_STATE_VERSION 1`.
- 121 archivos / **1.203 tests unitarios verdes**; `tsc --noEmit` verde; 57 archivos de paridad en la corrida actual (5 fallan hoy; el doc-data declara 56 carriles).
- Reconciliador DOM-free, wire binario, listas virtuales y nativas, router universal, SSR/SSG, hidratación, worklets/CESM, módulos nativos ambient, codegen, TCK, oráculo Yoga, paridad geométrica, source maps, observabilidad.
- Capa de aplicación de octubre: ciclo de vida (`onMount/onEnter/onLeave`), `appState`, formularios universales, store/context, WinterTC, `fetch` universal, `page.data.ts`/`loading.ts`/`error.ts`, `detachedByTab`, NodeRef (parcial), i18n/kv/location.
- SDUI/A2UI: envelope firmado, canonical JSON, anti-replay, gateway, downlevel 10→1, ETag/TTL, worklets como dato, máquinas de estado, listas nativas, adaptador A2UI v0.9/v1.0 (ADR-0222), MCP stdio.
- Linux GTK4 real, packaging AppImage/.deb/RPM/Flatpak, TCK de plataforma, perfil S/D de hilos, Skia tree en Linux, matriz de paridad multi-eje.

### 0.3 Veredicto por dimensión

| Dimensión | Nota | Comentario |
| --- | --- | --- |
| Contratos y runtime | **A** | IR + DL + ABI + versiones + TCK; fallo de empaquetado empaña el resultado |
| Reconciliador y reactividad | **A** | Transaccional, keyed diff, scopes, listas, worklets |
| Backend web / SSR | **A−** | DOM real, SSR/SSG, hidratación, streaming; faltan PWA y algunas props |
| Android | **B+** | Renderer maduro, listas nativas, a11y, IME; props nuevas sin materializar |
| Linux GTK4 | **B** | Host real y TCK; CESM/canvas/pinch y props nuevas pendientes |
| SDUI / A2UI | **B** | Base excelente; app-level y catálogo A2UI incompletos |
| Capa de aplicación | **C+** | Ciclo de vida y forms bien; overlays/data/primitivas/testing ausentes |
| DX y tooling | **B−** | Build/doctor/visual parity muy buenos; dev loop, templates, assets y testing harness faltan |
| Ecosistema / plugins | **D** | Solo i18n/kv/location; el resto es trabajo de paquetes |
| Seguridad | **B** | Firma/anti-replay/grants sólidos; CSPRNG host-backed ya implementado (ADR-0198); CRL/OCSP pendientes |
| Gobernanza / conformidad | **C** | Licencia y TCK listos; repo privado, npm sin publicar, cero terceros |

### 0.4 Recomendación estratégica

El foso de Elur no es competir con Expo/Flutter en amplitud de ecosistema. Es ser **la única plataforma con un IR universal, SDUI/A2UI nativo y web DOM real bajo el mismo contrato verificable**. La secuencia correcta es:

1. **P0 — Hacer que lo que ya existe funcione de verdad** en QuickJS/Hermes y decir la verdad en la matriz.
2. **P1 — Cerrar la capa de aplicación** (overlays, data, primitivas, testing).
3. **P2 — Explotar la ventaja agéntica** (AG-UI + MCP Apps + SDUI app-level) y el ciclo comercial (assets/PWA/OTA).
4. **P3 — Plataformas y escala** (iOS/Windows/macOS, view flattening, first frame, terceros).

No se recomienda abrir iOS/Windows ni el renderer Skia completo antes de P0/P1.

---

## 1. Evidencia de la verificación (2026-11-07)

### 1.1 Comandos ejecutados

```bash
cd framework
bun run typecheck                 # exit 0
bun run test -- --maxWorkers=2    # 121 files, 1203 tests passed (54.86 s)
bun run test:parity               # 57 files: 52 OK, 5 FAIL; 114 runs: 104 OK, 10 FAIL
bun cli/check-divergences.mjs     # OK: 9 normativas + 25 aproximaciones (presupuesto 25/25)
bun cli/gen-doc-data.mjs --check  # exit 1: doc-data.json desincronizado
bun cli/check-doc-sync.mjs --check # exit 1: 16 drifts en ../v6-src/part*.md
```

### 1.2 Drift de `doc-data.json`

`gen-doc-data --check` detectó:

```text
propsCapability: 44 → 64
eventsCapability: 17 → 22
universalEvents:  16 → 21
unitFiles:       117 → 121
parityLanes:      53 → 56
```

El `docs/doc-data.json` tiene fecha 2026-11-07 pero sus números son anteriores a los cambios del 2026-10-19. Es decir: **el gate doc↔código está rojo** y el documento maestro publicado no refleja el código actual.

### 1.3 Fallos de paridad (no son hardware)

`bun run test:parity` falla en **5 archivos**, en QuickJS-ng y Hermes:

| Archivo | Fallo | Causa inmediata |
| --- | --- | --- |
| `tests/parity/data-entry.js` | 3 asserts | `_pushComponentContext is not a function` |
| `tests/parity/screen-host.js` | `TypeError: not a function`, sin `PARITY-END` | idem |
| `tests/parity/lifecycle-forms-data.js` | 3 asserts | idem + `@elurjs/core/form` |
| `tests/parity/transitions.js` | 7 asserts | idem |
| `tests/parity/mount-embedded.js` | mount de app routed no emite `nav` ni monta `topEntry` | idem |

Reproducción mínima:

```bash
cat > /tmp/context-entry.ts <<'EOF'
import { provide, inject, createInjectionKey } from ".../src/index.ts";
const K = createInjectionKey<number>("k");
provide(K, 42);
console.log(inject(K));
EOF
bun cli/gen-bundle.mjs /tmp/context-entry.ts /tmp/context-entry.js
qjs --std -I generated/elurSignals.js /tmp/context-entry.js
# TypeError: not a function
```

El bundle generado contiene:

```js
var __require = function(name) { return { signal: globalThis.signal, ... }; };
var import_context2 = __require("@elurjs/core/context");
```

El shim no tiene `provide`, `inject`, `createInjectionKey`, ni `_pushComponentContext`. Lo mismo ocurre con `@elurjs/core/form`, `/store` y `/plugins`.

**El camino real de build lo confirma** (no solo el harness de paridad):

```bash
bun cli/elur.mjs build --target linux \
  --app examples/mareas/entry.ts --config examples/mareas/elur.app.json
# exit 0

grep -n '_pushComponentContext\|__require("@elurjs/core/context")' generated/elurApp.js
# 7757:        import_context._pushComponentContext();
# 8145:    import_context = __require("@elurjs/core/context");
```

Es decir: `elur build` termina en verde, pero el artefacto que evalúa QuickJS/Hermes contiene la llamada rota. El test `tests/unit/test-core-boundary.test.ts` no lo detecta porque solo busca fugas DOM (`popstate`, `pushState`, `RouterView`), no `__require` de subpaths.

**Por qué no se había visto antes:** el `generated/elurApp.js` que había en el árbol antes de esta auditoría tenía fecha **2026-10-17 23:01**, anterior al cambio del 19-oct que introdujo `@elurjs/core/context`. El APK/bundle que se probó en dispositivo no contenía el import roto. Un build fresco (2026-11-07) sí. Es una regresión de la capa de aplicación de octubre, no un fallo histórico del renderer.

**Consecuencia:** cualquier app routed que use `mountApp`/`mountEmbeddedApp` llama `_pushComponentContext()` en `renderEntry`; el bundle de Mareas también contiene el `__require`. En Vitest no se ve porque Vite resuelve el paquete real. En QuickJS/Hermes revienta el mount. Esto invalida hoy la afirmación “paridad 108/108” y es el primer blocker de release.

### 1.4 Evidencia de la matriz

`src/ir/schema.ts` declara hoy **64 props** y **22 eventos**. De ellos, figuran `exact` en web/android/linux:

- Props: `maxLines`, `textOverflow`, `selectable`, `multiline`, `rows`, `readOnly`, `autoCapitalize`, `spellcheck`, `variant`, `horizontal`, `scrollLeft`, `paging`, `inverted`, `refreshing`, `endReachedThreshold`, `columns`, `fallbackSrc`, `safeArea`, `keyboardAvoiding` (19).
- Eventos: `refresh`, `endReached`, `load`, `error`, `pinch` (5).

La implementación real:

- **Android** (`ElurRenderer.kt:2953 applyPropsOnView`): no aplica las 15 props de texto/lista (`maxLines`, `textOverflow`, `selectable`, `multiline`, `rows`, `readOnly`, `autoCapitalize`, `spellcheck`, `variant`, `horizontal`, `scrollLeft`, `paging`, `inverted`, `columns`, `fallbackSrc`). `maxLines` solo aparece en la medición off-UI (`:972`), no como prop. `safeArea`/`keyboardAvoiding` se resuelven en el reconciliador, no en el aplicador, y dependen de insets que no llegan.
- **Linux** (`elur_applicator.cpp:1530 applyProp`): mismo caso: no aplica las 15 props de texto/lista; `safeArea`/`keyboardAvoiding` quedan en el reconciliador con insets 0.
- **Web** (`backends/web/index.ts:1578-1660`): aplica 15 de 19; no aplica `refreshing`, `endReachedThreshold`, `safeArea`, `keyboardAvoiding`.
- **Eventos**: `refresh`, `endReached`, `load`, `error` y `pinch` no se despachan en ningún backend. `error` solo existe como listener interno de `fallbackSrc` en web, no como evento de app.

`check-divergences` no detecta esto porque solo valida forma y presupuesto, no implementación. `strictProps` sí usa `isPortableProp`, así que **acepta** esas props y el host las ignora: exactamente el fallo silencioso que el proyecto prohíbe.

---

## 2. Estado real por capa

### 2.1 Contratos y runtime

| Pieza | Estado | Evidencia |
| --- | --- | --- |
| IR / builder `ui``` | ✅ | `src/ir/`, `src/ir/ui.ts`, tests IR |
| Reconciliador transaccional | ✅ | `src/reconciler/reconciler.ts`, keyed diff, scopes |
| Display List binario | ✅ | `DL_ABI 11`, corpus byte-exacto, `tests/parity/transport-encode.js` |
| Router universal | ✅ | `src/router/`, paridad y stress 3315 asserts |
| Ciclo de vida de pantalla | ✅ | `onMount/onEnter/onLeave`, `appState`, tests |
| Formularios / store / context | 🟡 | Implementados y testeados en Vitest; **rotos en bundle embebido** por el shim |
| WinterTC (ECMA-429) | ✅ | API completa; `crypto.getRandomValues` host-backed con fail-closed (ADR-0198) |
| `fetch` universal | ✅ | `src/native/http.ts`, Headers/Request/Response/AbortSignal, tests |
| Módulos nativos / CESM | ✅ | `native/`, codegen, TCK, Android/Linux |
| Worklets / animaciones | ✅ | `src/animations/`, CESM, UIThreadRunner, lockdown |
| Observabilidad / errores | ✅ | Métricas, source maps, `symbolicate`, reporte de errores |

### 2.2 Web / SSR

- DOM real, SSR/SSG, hidratación, streaming, `page.data.ts`, tema sin flash, fuentes, i18n, `href`, metadata, paridad geométrica.
- Faltan: PWA (`manifest.webmanifest`, service worker, offline), `refresh`/`endReached`/`pinch`, `safeArea`/`keyboardAvoiding` reales (dependen de insets) y `refreshing` visual. `load`/`error` de imagen ya están (ADR-0204).
- `elur dev --target web` sirve `dist/` con SSE auto-reload (ADR-0214; `--no-serve` para desactivarlo).
- `elur dev --dev-fast` y auto `gen-routes` ya están (ADR-0213).

### 2.3 Android

- Renderer maduro: Platform Views, listas nativas, Yoga, IME, a11y, imágenes Coil, transiciones, swipe-back, métricas, source maps.
- Faltan: 7 props de lista/scroll (`variant`, `horizontal`, `scrollLeft`, `paging`, `inverted`, `columns`, `refreshing`), 3 eventos (`refresh`/`endReached`/`pinch`), overlays/back interceptors, view flattening/global pool, first frame pre-baked, brownfield (`ElurView`/`ElurFragment`). Texto/input (ADR-0201) e imagen `load`/`error`/`fallbackSrc` (ADR-0204) implementados, pendientes de verificación on-device.
- `targetSdk 36`: el back en raíz con un modal abierto cierra la app (`isEnabled = depth > 1`), porque no hay interceptores.

### 2.4 Linux GTK4

- Host real: GtkFixed+Yoga, Pango, AT-SPI, IME, eventos, plataformas, image service, packaging.
- Faltan: CESM real (`elur_modules.cpp:429` devuelve “CESM no activo”), `canvas`, `pinch`, delegado `layout`, props de lista/scroll y `semantics.actions`. `appState`/`reducedMotion` ya emiten (ADR-0197); texto/input (ADR-0201) e imagen `load`/`error`/`fallbackSrc` (ADR-0204) implementados.
- Perfil S/D de hilos verificado; TSan limpio.

### 2.5 SDUI / A2UI

| Pieza | Estado |
| --- | --- |
| Envelope firmado, canonical JSON, seq/notAfter, grants | ✅ |
| Gateway `serveEnvelope`, downlevel 10→1, ETag/TTL | ✅ |
| `doc.worklets`, `doc.transitions`, `doc.machines` | ✅ |
| `list.{items,fields,renderItem}` | ✅ |
| A2UI v0.9/v1.0: catálogo básico + dialecto por superficie, RPC bidireccional (ADR-0222) | ✅ |
| A2UI: Tabs/Modal/ChoicePicker/Icon | ✅ (ADR-0206) |
| A2UI: Video/AudioPlayer | 🔴 (sin nodo de media portable) |
| A2UI live surface / `updateDataModel` O(1) | ✅ (ADR-0207) |
| `sduiScreen`, `doc.lifecycle`, `doc.queries`, `doc.commands`, `doc.forms`, `doc.overlays` | 🔴 |
| AG-UI v1.0 | 🔴 |
| MCP Apps (SEP-1865) | 🔴 (solo servidor MCP CLI) |

**Bugs A2UI verificados:**

1. `Image` emite `props = { url: ... }` (`a2ui.ts:517`), pero el catálogo portable usa `src`; en web y Linux no pinta; en Android `url` solo aplica a WebView.
2. `Image` escribe `node.semantics = { label }` (`a2ui.ts:525`), pero `lower.ts` no lee `semantics`; el label accesible se pierde en los tres backends.
3. `objectFit: "scale-down"` ya está en `ENUMS.objectFit`, pero Android lo mapea a `FIT_CENTER` y Linux fija `GTK_CONTENT_FIT_COVER`; no es exacto.
4. ~~`CheckBox` sin `variant:"checkbox"`, `TextField longText` sin `multiline`, `DateTimeInput` con warning~~ corregido en ADR-0195/P0.3; ~~`checks` no se ejecutan~~ corregido en ADR-0208 (<code>invalid</code> + primer mensaje).

### 2.6 Toolchain

| Comando | Estado |
| --- | --- |
| `elur build` web/android/linux, SSR/SSG, HBC/QJSC | ✅ |
| `elur doctor`, `plugin *`, `create`, `engines`, `debug`, `inspect`, `visual-parity` | ✅ |
| `elur sdui *` + MCP stdio | ✅ |
| `elur dev` | 🟡: ✅ `--dev-fast`, auto `gen-routes` y web reload (ADR-0213/0214); falta watch Linux |
| `elur create --template` | 🔴 |
| `elur assets` (iconos/splash/PWA) | 🔴 |
| `package-linux` | ✅ (RPM/Flatpak con receta si falta tool) |

### 2.7 Testing

- 1.203 tests unitarios, 57 archivos de paridad en la corrida actual (56 carriles declarados en `doc-data`), stress, TCK, semantics, visual parity, layout oracle, wire corpus, i18n corpus.
- Faltan: `@elurjs/universal/testing` (render en memoria, `fire.press`, queries por rol/label), tests de `environment.ts`, tests de overlays/primitivas, lane de `provide/inject` en paridad (hoy falla), y medición on-device fresca tras el cambio del 19-oct.

---

## 3. P0 — El runtime embebido está roto (detalle)

### 3.1 Causa raíz

`cli/gen-bundle.mjs`:

```ts
const SIGNAL_API = ["Signal", ..., "onCleanup"];
const signalsShim = `{ ${SIGNAL_API.map(...)} }`;
output = output
  .replace(/var __require = import\.meta\.require;/g,
           `var __require = function(name) { return ${signalsShim}; };`)
  .replace(/__require\(["']@elurjs\/core(?:\/signals)?["']\)/g,
           `(${signalsShim})`);
```

Bun deja `__require("@elurjs/core/context")`, `@elurjs/core/form`, `@elurjs/core/store`, `@elurjs/core/plugins` porque los subpaths no están en `external` ni resueltos por el plugin. El shim los trata como si fueran `@elurjs/core/signals`.

`src/router/screen-host.ts` importa `_pushComponentContext`/`_popComponentContext` y los invoca **sin condición** en cada factory. Por eso no es solo un problema de quien use `provide/inject`: **toda app routed** pasa por ahí.

### 3.2 Corrección recomendada

**Opción A (mínima, recomendada):** ampliar el shim para que cada subpath devuelva el objeto correcto desde `globalThis`:

- Exponer en `elurSignals.js` (o en un nuevo `elurCore.js`) las APIs de `@elurjs/core/context`, `/form`, `/store` y `/plugins`.
- En `gen-bundle.mjs`, mapear explícitamente:
  - `@elurjs/core/context` → `globalThis.__elurCoreContext`
  - `@elurjs/core/form` → `globalThis.__elurCoreForm`
  - `@elurjs/core/store` → `globalThis.__elurCoreStore`
  - `@elurjs/core/plugins` → `globalThis.__elurCorePlugins`
- Alternativa: dejar de externalizar esos subpaths y bundlearlos, confiando en el plugin que redirige `./signals.js` a `@elurjs/core/signals`. Esto evita duplicar la instancia de signals, pero aumenta el tamaño y puede duplicar helpers.

**Opción B (estructural):** crear un `elurCore.js` que exponga **toda** la superficie DOM-free de `@elurjs/core` (signals + context + form + store + plugins) y usarlo como único external. Es más limpio a futuro, pero exige un paso de build más y un contrato de globals.

### 3.3 Criterios de aceptación

- `bun run test:parity` verde en qjs y Hermes (0 FAIL).
- Un lane nuevo `tests/parity/context.js` que ejercite `provide`/`inject`/`createInjectionKey`, `createForm`, `createStore` y `onMount` en un bundle real.
- Un test de humo que compile `examples/mareas/entry.ts` y ejecute `mountEmbeddedApp` contra un host falso en qjs.
- `bun cli/gen-bundle.mjs` no debe emitir ningún `__require("@elurjs/...")` fuera del shim explícito. Añadir un assert al generador: si queda un `__require` de un paquete no mapeado, fallar el build.

---

## 4. P0 — La matriz de capacidades debe decir la verdad

### 4.1 Qué se declara vs. qué se implementa

| Capacidad | Matriz | Web | Android | Linux | Veredicto |
| --- | --- | --- | --- | --- | --- |
| `maxLines` | exact/approx/exact | ✅ | 🟡 | ✅ | implementada (ADR-0201); Linux verificado en GTK |
| `textOverflow` | exact/approx/approx | ✅ | 🟡 | 🟡 | implementada; verificación GTK/on-device pendiente |
| `selectable` | exact/approx/approx | ✅ | 🟡 | 🟡 | implementada; verificación GTK/on-device pendiente |
| `multiline` | exact/approx/no | ✅ | 🟡 | 🔴 | Android implementado; Linux usa GtkEntry de 1 línea |
| `rows` | exact/approx/no | ✅ | 🟡 | 🔴 | Android implementado; Linux usa GtkEntry de 1 línea |
| `readOnly` | exact/approx/approx | ✅ | 🟡 | 🟡 | implementada; verificación GTK/on-device pendiente |
| `autoCapitalize` | exact/approx/approx | ✅ | 🟡 | 🟡 | implementada; verificación GTK/on-device pendiente |
| `spellcheck` | exact/approx/approx | ✅ | 🟡 | 🟡 | implementada; verificación GTK/on-device pendiente |
| `variant` | exact/no/no | ✅ | 🔴 | 🔴 | pendiente (P1.1) |
| `horizontal` | exact/no/no | ✅ | 🔴 | 🔴 | pendiente (P1.1) |
| `scrollLeft` | exact/no/no | ✅ | 🔴 | 🔴 | pendiente (P1.1) |
| `paging` | exact/no/no | ✅ | 🔴 | 🔴 | pendiente (P1.1) |
| `inverted` | exact/no/no | ✅ | 🔴 | 🔴 | pendiente (P1.1) |
| `refreshing` | no/no/no | 🔴 | 🔴 | 🔴 | sin implementación (vocabulario) |
| `endReachedThreshold` | no/no/no | 🔴 | 🔴 | 🔴 | sin implementación (vocabulario) |
| `columns` | exact/no/no | ✅ | 🔴 | 🔴 | pendiente (P1.1) |
| `fallbackSrc` | exact/approx/exact | ✅ | 🟡 | ✅ | implementada (ADR-0204); Linux probado en GTK |
| `safeArea` | approx/approx/approx | 🟡 | 🟡 | 🟡 | lógica en reconciler; insets reales pendientes |
| `keyboardAvoiding` | approx/approx/approx | 🟡 | 🟡 | 🟡 | lógica en reconciler; insets reales pendientes |
| `refresh` (evento) | no/no/no | 🔴 | 🔴 | 🔴 | sin emisor |
| `endReached` (evento) | no/no/no | 🔴 | 🔴 | 🔴 | sin emisor |
| `load` (evento) | exact/approx/exact | ✅ | 🟡 | ✅ | implementado (ADR-0204); Linux probado en GTK |
| `error` (evento) | exact/approx/exact | ✅ | 🟡 | ✅ | implementado (ADR-0204); Linux probado en GTK |
| `pinch` (evento) | no/no/no | 🔴 | 🔴 | 🔴 | sin emisor |

**Notas:**

- `safeArea`/`keyboardAvoiding` sí tienen lógica en el reconciliador (`reconciler.ts`), pero dependen de `windowInsets`; Linux/Android ya emiten viewport/insets y la verificación de padding real queda en el carril on-device.
- `columns` en Android solo existe en `ElurCustomLayout` (delegado `layout`), no en `ElurListView`; en Linux no existe.
- La evidencia de `exact` vive en `tests/unit/test-capability-truth.test.ts`; `approx` exige nota + ficha y no se promueve sin ejecución real.

### 4.2 Por qué importa

1. **SDUI/A2UI validan contra la matriz.** `validateEnvelope` usa `PROPS_CAPABILITY`; un documento remoto con `refreshing` o `pinch` pasa la validación y el host no hace nada. Eso es exactamente el “fail-silent” que ADR-0086/0145 prohíben.
2. **`strictProps` tampoco protege.** `isPortableProp` devuelve `true` si los tres niveles no son `no`; con `exact` los deja pasar.
3. **La documentación publicaba una tabla falsa.** `doc-data.json` y el documento maestro generan §4.3/§4.4 desde esa matriz; tras ADR-0196/0201/0204 los niveles ya reflejan la implementación real.
4. **El presupuesto de divergencias estaba ciego.** Pasó de 25 a 42 (ADR-0196) y a 44 (ADR-0204) al declarar la deuda real; el gate ahora falla si una capacidad nueva diverge sin ADR.

### 4.3 Corrección recomendada (decisión por capacidad)

No se debe “arreglar” solo bajando niveles: hay que decidir caso por caso.

| Grupo | Props/eventos | Decisión recomendada |
| --- | --- | --- |
| **Fácil, nativo** | `maxLines`, `textOverflow`, `selectable`, `multiline`, `rows`, `readOnly`, `autoCapitalize`, `spellcheck`, `variant`, `fallbackSrc` | Implementar en Android/Linux (TextView/EditText/GtkLabel/GtkEntry/GtkPicture); 5-8 días. |
| **Medio** | `horizontal`, `scrollLeft`, `paging`, `inverted`, `columns` | Implementar en `ElurListView`/`GtkScrolledWindow`; 5-7 días. |
| **Requiere diseño** | `refreshing`, `endReachedThreshold`, `refresh`, `endReached` | Diseñar contrato de scroll (`{y,x,vh,vw,ch,cw}`) y pull-to-refresh; 5-7 días. |
| **Requiere host** | `safeArea`, `keyboardAvoiding`, `pinch` | Cablear `windowInsets`/`viewport` en hosts y gesto multi-touch; 4-6 días. |
| **No implementar aún** | `columns` en Linux, `pinch` si no hay consumidor | Declarar `no`/`approx` con ficha y presupuesto explícito. |

**Regla de oro propuesta:** una capacidad no puede pasar a `exact` hasta que exista:

1. implementación en el backend,
2. test unitario del backend (jsdom/Kotlin/JVM/GTK),
3. caso en el corpus de paridad o TCK,
4. fila en `PROPS_CAPABILITY`/`EVENTS_CAPABILITY` con evidencia.

### 4.4 Gate de verdad (nuevo)

Añadir `tests/unit/test-capability-truth.test.ts` con una tabla explícita `BACKEND_IMPLEMENTED: Record<platform, Set<prop|event>>` mantenida a mano y verificada contra la matriz. No es perfecta (puede desincronizarse), pero es **visible y falla en CI**; mejor que un grep heurístico. Alternativa más fuerte: generar la tabla desde marcadores `// @capability web:maxLines` en los aplicadores y verificar que cada `exact` tiene marcador en los tres. Se puede empezar por la tabla manual y evolucionar.

También conviene que `check-divergences --report` imprima, por entrada `exact`, la evidencia declarada (archivo/símbolo). Sin evidencia, no es `exact`.

---

## 5. Brechas por dimensión (estado del arte 2026)

### 5.1 Ciclo de vida, datos y estado

| Capacidad | Estado real | Brecha | Referencia SOTA |
| --- | --- | --- | --- |
| `onMount`/`onEnter`/`onLeave` | ✅ module-level hooks, `ScreenHost` | `ctx.isActive` no existe; `onEnter` no revalida queries por sí solo | React Activity / Expo Router focus effects; Ionic `ionViewWillEnter` |
| `appState` | ✅ Android/Web/Linux | Linux emite `notify::is-active` (ADR-0197) | RN AppState; Capacitor App |
| `page.data.ts` | ✅ SSR/SPA | Nativo con default `loadData` (ADR-0209) | Expo Router loader / Remix loader |
| `page.server.ts` | ✅ SSR, excluido del bundle | No hay BFF nativo por defecto | Next.js Server Actions |
| `loading.ts`/`error.ts` | ✅ streaming + boundary | Sin overlay de error dev | React Suspense/Error Boundary |
| `@elurjs/query` | 🔴 no es dependencia | Sin caché, dedupe, retry, offline queue, revalidación al foco | TanStack Query / SWR |
| Persistencia | 🟡 `persisted()` | `ready`/`hydrated` ya existen; faltan `version`/`migrate` y `clear(prefix)`; `keys` existe | Zustand persist / MMKV |
| Estado global | ✅ store/context | Roto en bundle embebido (P0) | Redux/Zustand/Jotai |

**Recomendación:** integrar `@elurjs/query` como dependencia opcional y añadir `page.data.ts` universal con default `fetch` en nativo; `persisted` ya expone `ready`/`hydrated`, falta `version`/`migrate` y `clear(prefix)`; tests de ciclo de vida + query.

### 5.2 Formularios y controles

| Capacidad | Estado | Brecha |
| --- | --- | --- |
| `createForm`/`elurField` | ✅ en Vitest | Roto en bundle (P0); sin `useField` de array en UI |
| Validadores | ✅ required/email/pattern/min/max/matchField; `checks` A2UI vía Expr (ADR-0208) | `pattern` nativo SDUI pendiente |
| Formato | ✅ `formatNumber`/`formatCurrency`/`formatDate`/`pluralize` con `format` inyectado por mount (ADR-0211) | Integración i18n es opt-in de la app |
| `text-input` multilínea/readonly/máscaras | 🟡 web exact; Android approx (implementado); Linux aprox/no multilínea | Fase 1 ADR-0201; faltan máscaras y picker nativo |
| `switch` checkbox/radio | 🟡 web; 🔴 nativo | `variant` sigue en deuda (P1.1 fase 2) |
| `select`/combobox/date/time | 🔴 | Sin primitiva universal ni picker nativo |
| `progress`/spinner | 🔴 | No hay nodo ni primitiva; solo semántica `valueNow` |
| PIN/OTP, number input, rating | 🔴 | Solo en `@elurjs/ui-brain` (Zag/DOM) |

**Recomendación:** cerrar primero la paridad nativa de las props existentes; después `Select`/`DatePicker`/`Progress` como primitivas compuestas, no opcodes nuevos.

### 5.3 Overlays, back y foco

**Implementado (ADR-0200):** `src/overlays` + hosts lazy `overlay-host`/
`toast-host` en el shell, `createModal`/`createBottomSheet`/`createToast`,
back LIFO (`ScreenHost.handleBack`/`pushBackInterceptor`), inert del
fondo (`accessible:false`) y `restoreFocus()` al cerrar; Escape web y
`__elur_back` Android/Linux consumen el overlay antes del router.
Tests unitarios 4/4; los hosts son lazy para no alterar SSR/hidratación.

**Pendiente del bloque:** drag nativo del bottom sheet, `Popover`/
`ContextMenu`/`Tooltip`/`Loading`, focus trap de tabulación explícito y
proyección SDUI (`doc.overlays` + intents `overlay.open/close`, `toast`).

### 5.4 Primitivas headless

Implementadas en `src/primitives` (ADR-0203 fase 1, ADR-0205 fase 2 y
ADR-0210 fase 3): `createTabs`, `createAccordion`, `createSelect`,
`createPinInput`, `createNumberInput`, `createRatingGroup`,
`createSegmentedControl`, `createSteps`, `createTooltip`,
`createPopover`, `createCombobox`, `createMenu`, `createTreeView` y
`createPagination` — estado + prop-getters + `render()` por defecto,
DOM-free y testeadas con `renderTestScreen`. Queda el `Combobox`
adaptativo y `aria-activedescendant` (requiere ampliar
`SEMANTIC_PROPS`).

### 5.5 Listas y scroll

| Capacidad | Estado |
| --- | --- |
| Virtualización, reciclaje, keyed diff | ✅ |
| Lista nativa Android | ✅ |
| Lista nativa Linux | 🔴 (ventana JS) |
| Alturas variables en JS | 🔴 (`rowHeight` fijo) |
| `horizontal`/`scrollLeft`/`paging`/`inverted` | 🟡 web; 🔴 nativo |
| Pull-to-refresh / `endReached` | 🔴 |
| Payload `scroll` con `ch/cw` | 🔴 |
| Grid/masonry en `list` | 🟡 Android delegado; web parcial; Linux no |

**Lectura:** la lista nativa Android y el `scroll-view` Linux ya existen
(ADR-0054 y ADR-0033): RecyclerView con reciclaje/scroll/scrollTop y
GtkScrolledWindow con scroll/scrollTop. P1.1 fase 3 **no reimplementa la
lista**: completa props/eventos que faltan sobre esas bases
(`horizontal`, `scrollLeft`, `paging`, `inverted`, `columns`,
`refresh`/`endReached`). Linux no tiene lista nativa con ventana
propia; su `list` es el path JS.

**Recomendación:** definir el contrato de scroll completo (`{y,x,vh,vw,ch,cw}`), implementar `refresh`/`endReached` una vez en el reconciliador y exponerlos en los tres backends; añadir Fenwick/prefix-sum para alturas variables en web/Linux.

### 5.6 Imagen, iconos, media y canvas

| Capacidad | Estado |
| --- | --- |
| `image` src/Coil/libsoup | ✅ |
| `@load`/`@error` | ✅ web/Linux; 🟡 Android (impl., on-device pendiente) |
| `fallbackSrc` | ✅ web/Linux; 🟡 Android (impl., on-device pendiente) |
| Placeholder/blurhash/AVIF | 🔴 |
| Iconos/SVG | 🔴 (no hay `<icon>` ni path portable) |
| `canvas` web/Android | ✅ |
| `canvas` Linux | 🔴 |
| `arc`/`svgPath` | 🟡 schema+web; 🔴 nativo |
| Audio/vídeo | 🔴 |
| PDF/captura de nodo | 🔴 (SkPDF está en libskia) |

**Recomendación:** completar `fallbackSrc`/`load`/`error` en Android on-device (ADR-0204) y en el renderer Skia opt-in de Linux; `svgPath` compartido (Path2D/Android Path/Skia); `canvas` Linux con GtkDrawingArea/Cairo; después `<icon>` como primitiva, no opcode.

### 5.7 Layout y estilo

- Yoga 3.2.1, L1, unidades lógicas, RTL, logical edges, `row-reverse`, `aspectRatio`, `display:contents`, `sticky`, transforms, stateStyle.
- Faltan: `backgroundGradient` en Android/Linux (solo web), radios por esquina en Android/Linux (solo schema/web), `cursor` explícito, `grid` real (Taffy diferido), inline/rich text mixto, container queries, `transition` automática por cambio de estilo.
- `objectFit` no es exacto en Android/Linux para `scale-down`/`none`.

**Recomendación:** tabla de verdad por StyleKey y backend (igual que la matriz de props); implementar gradientes/radios en `ElurBoxDrawable` y CSS GTK; no adoptar Taffy hasta que haya consumidor.

### 5.8 Entorno, ventana y shells

- `viewport`, `windowInsets`, `reducedMotion` existen como signals, pero **ningún host los actualiza**.
- `safeArea`/`keyboardAvoiding` dependen de ellos; en la práctica son 0.
- `ShellKind` declara `drawer`/`split`; solo `stack`/`tabs` están implementados.
- No hay multi-ventana, tray, menú nativo, drag & drop de archivos, atajos globales, PiP.
- Android: `statusBar`/nav bar/splash no se controlan desde JS.
- Linux: no hay `window.setTitle/setSize/fullscreen`.

**Recomendación:** cablear `setViewport`/`setWindowInsets`/`setReducedMotion` en Android/Linux/Web (este es el fix más rentable: tres llamadas y un test); después `drawer`/`split`; después ventana desktop como paquete.

### 5.9 Red, storage y background

- `fetch` universal ✅, `AbortSignal` ✅, baseUrl ✅.
- Sin WebSocket/SSE, sin multipart/upload con progreso, sin descarga de ficheros, sin SQLite, sin red reactiva en core, sin background tasks, sin cola offline. Red/offline pertenece a `@elurjs/query` o a un paquete `@elurjs/network` (ADR-0212).
- `http` acota body a 4 MiB y solo texto; no sirve para fotos/PDF.
- `loadData` nativo ya tiene default (ADR-0209); falta caché/dedupe de `@elurjs/query`.

**Recomendación:** paquete `@elurjs/network` (isOnline/connectionType) y `@elurjs/http` extendido (stream/WS/SSE/upload/download); `@elurjs/sqlite` y `@elurjs/files` como paquetes, no core; `@elurjs/query` para caché/retry/offline.

### 5.10 Plugins de dispositivo

Hoy solo `@elurjs/i18n`, `@elurjs/kv`, `@elurjs/location`.

Faltan (paquetes, no core): `files`, `image-picker`, `camera`, `media` (audio/vídeo), `notifications`, `secure-storage`, `biometrics`, `web-browser` (OAuth/PKCE), `clipboard`, `share`, `haptics`, `app-info`/`device`, `network`, `sqlite`, `webview`, `maps`, `sensors`, `ble`, `nfc`, `speech`, `iap`, `passkeys`, `attestation`, `store-review`, `app-update`, `pdf`, `capture-node`, `image-manipulator`, `crypto` ampliado.

**Prioridad:** `secure-storage`, `web-browser`, `files`, `media`, `notifications`, `clipboard`/`share`/`haptics`, `sqlite`, `webview`/`maps`; el resto cuando haya consumidor.

### 5.11 Seguridad y criptografía

- Firma Ed25519, canonical JSON, anti-replay, grants, allowlist, pinning DNS, cuotas de worklet: **muy bien**.
- ~~`crypto.getRandomValues` es xorshift con semilla de tiempo~~ **corregido (ADR-0198)**: `__elurRandom` host-backed (/dev/urandom; QuickJS + Hermes), orden host → WebCrypto → opt-in inseguro → throw fail-closed.
- `crypto` solo expone `ed25519Verify`; sin SHA-256/512, HMAC, AES-GCM, PBKDF2/HKDF.
- Sin CRL/OCSP, sin rotación de claves documentada, sin attestation.
- Web sin CSP/SRI generados; sin Trusted Types.

**Recomendación:** ampliar `@elurjs/crypto` (hash/HMAC/AES-GCM/KDF) como paquete; CRL/OCSP y attestation cuando haya consumidor. El CSPRNG ya está cerrado.

### 5.12 SDUI, A2UI y agentic UI

Lo que ya está es el mayor diferenciador del proyecto. Lo que falta:

| Pieza | Prioridad | Nota |
| --- | --- | --- |
| A2UI Image `src` + label + tests | P0 | bug real |
| `ChoicePicker`, `Tabs`, `Modal`, `Icon` | ✅ | ADR-0206; Video/AudioPlayer siguen fallback |
| `Video`/`AudioPlayer` A2UI | P1 | requieren nodo/Platform View de media |
| `mountA2uiSurface` + update O(1) | ✅ | ADR-0207; `sendDataModel` incluido |
| `checks` de validación A2UI | ✅ | ADR-0208: required/numeric/email/regex/length + `invalid`/mensaje |
| `formatNumber`/`formatCurrency`/`formatDate`/`pluralize` | ✅ | ADR-0211: ops Expr + `format` inyectado por mount; fallback sin locale |
| `doc.lifecycle`/`queries`/`commands`/`forms`/`overlays` | P1 | app-level SDUI |
| `sduiScreen` en Router/ScreenHost | P1 | navegación híbrida |
| AG-UI v1.0 (`STATE_SNAPSHOT`, `STATE_DELTA`, `TOOL_CALL_*`) | P2 | transporte de agente |
| MCP Apps (`ui://`, CSP, iframe/nativo) | P2 | host de herramientas |
| SSE/streaming de patches | P1 | push del servidor |
| Certificado de oráculos por niveles | P2 | confianza del agente |

**Posicionamiento:** A2UI + AG-UI + MCP Apps son complementarios, no competidores. Elur puede ser el **renderer nativo** que ninguno de los tres tiene: A2UI declara, AG-UI transporta, MCP Apps hospeda; Elur monta en Views nativas, web DOM y desktop. Esa es la historia de “nuevo estado del arte” más defendible.

### 5.13 DX, testing y DevTools

- `elur build`, `doctor`, `visual-parity`, `inspect`, `debug`, `sdui` están muy bien.
- `elur dev`: `--dev-fast`, auto `gen-routes` y servidor web con reload SSE (ADR-0213/0214); falta watch Linux.
- `elur create`: sin plantillas `routed`/`tabs`/`fullstack`/`sdui`.
- Sin `@elurjs/universal/testing` (render en memoria, `fire.press`, búsqueda por rol/label).
- Sin devtools unificado (signals, árbol, router, módulos, query), sin error overlay dev.
- Sin benchmark de cold start real ni Perfetto/FrameTimeline de producción.

**Recomendación:** testing harness primero (es lo que más acelera a un tercero); dev-fast y plantillas después; devtools al final (requiere contrato de depuración).

### 5.14 Build, assets, PWA, OTA y distribución

- Build web/android/linux, SSR/SSG, HBC/QJSC, signing, AAB, splits, minify, 16 KB: ✅.
- Sin `elur assets` (iconos adaptativos, splash, monochrome, `.desktop`, favicons, `manifest.webmanifest`).
- Sin PWA/service worker/offline.
- Sin OTA firmada con rollback (Zipline/Expo Updates como referencia).
- Sin brownfield (`ElurView`/`ElurFragment`).
- npm sin publicar; repo privado; sin RFC; sin reportes de terceros.

**Recomendación:** `elur assets` + PWA es un fin de semana y desbloquea apps web completas; OTA/brownfield son P2; publicación/gobernanza es decisión del autor, no técnica.

### 5.15 Performance y escala

- Medido: paridad geométrica 168/168, listas 1000 items, stress 40K nodos, qjsc init 72.5→43.5 ms, Hermes vs QJS.
- Sin view flattening/phantom nodes, sin global view pool entre pantallas, sin first frame pre-baked, sin 120 Hz efectivo verificado, sin app de 200+ nodos con imágenes en producción.
- `ElurCustomLayout` ya prueba el mecanismo de delegados; falta el aplanado automático.

**Recomendación:** view flattening + pool global después de P1; first frame pre-baked es el mayor golpe de percepción (Lynx IFR); medir cold start real antes de prometer.

### 5.16 Accesibilidad

- Excelente en Android/Linux/Web: roles, estados, live regions, foco, acciones, axe, AT-SPI.
- Faltan: focus traps en overlays, `inert` del fondo, `semantics.actions` en Linux (gap certificado), `actions` web (sin API SR) y tests de lector de pantalla en overlays. Formularios A2UI ya exponen label/error (`invalid` + mensaje, ADR-0208).

### 5.17 Plataformas

- Android y Linux implementados; web completa.
- iOS: spec y backend compartido, sin `targets/ios`; bloqueado por Mac/CI.
- Windows: ADR-0180, sin target; bloqueado por Windows real.
- macOS/ChromeOS: pendientes.
- Embebidos: futuro.

**Recomendación:** no abrir un target nuevo hasta que P0/P1 estén verdes; el coste de mantener tres hosts ya es alto.

---

## 6. Comparativa con el estado del arte (2026-11)

### 6.1 Frameworks

| Criterio | Elur | React 19.3 + RN 0.83–0.84 (Expo 55) | Flutter 3.41 (Impeller) | Lynx | Valdi | Compose MP |
| --- | --- | --- | --- | --- | --- | --- |
| Render | Vistas SO + Skia opt-in | Vistas SO (Fabric) | Canvas propio | Vistas SO/element set | Vistas SO | Skia/Skiko |
| Web real | DOM + SSR/SSG | RNW (shim) / RSC web | Canvas/Wasm | Limitado | No | Wasm/canvas |
| Contrato versionado + TCK | **Sí** | No | No | No | No | No |
| SDUI/A2UI nativo | **Sí** (Capa 8) | No (librerías) | No | Parcial | No | No |
| Dual-thread/worklets | Worklets opt-in + CESM | Reanimated worklets | UI thread propio | Dual-thread por diseño | No | No |
| View flattening/pool | No | Fabric (parcial) | No | No | **Sí** (phantom/pool) | No |
| OTA firmada | No | EAS Update (bytecode diff) | No | No | Zipline | No |
| Ecosistema | Muy pequeño | **Enorme** | **Enorme** | Pequeño | Beta | Grande |
| Madurez | Joven | **Producción masiva** | **Producción masiva** | TikTok | 8 años Snap | Estable |

**Lectura:** Elur no compite en ecosistema ni madurez; compite en **contrato + web real + SDUI/agentic**. Expo SDK 55 usa RN 0.83 + React 19.2; RN 0.84 pone Hermes V1 por defecto y la New Architecture es obligatoria desde RN 0.82; React 19.3 aporta Actions/Activity/View Transitions y React Compiler 1.0; Flutter 3.41/Impeller es el referente de fluidez; Lynx/Valdi son la referencia de rendimiento nativo (IFR, phantom nodes, pool). Elur debe tomar de ellos las optimizaciones concretas (flattening, pool, first frame, OTA) sin copiar su modelo.

### 6.2 Agentic UI

| Protocolo | Qué resuelve | Elur hoy | Recomendación |
| --- | --- | --- | --- |
| **A2UI** v0.9.1 / v1.0 candidate | UI declarativa que el host renderiza con componentes nativos | Adaptador v0.9 parcial | Completar catálogo + live surface; es el foso |
| **AG-UI** v1.0 | Transporte de eventos agente↔frontend (`STATE_SNAPSHOT`, `STATE_DELTA`, `TOOL_CALL_*`) | No | Implementar `src/sdui/agui.ts` (~150 líneas) |
| **MCP Apps** SEP-1865 (estable 2026-01-26) | Herramientas MCP con UI `ui://` en iframe sandbox | Solo servidor MCP CLI | Nivel A: iframe con CSP; Nivel B: traducir a A2UI/SDUI |
| **WinterTC** ECMA-429 | APIs web mínimas en runtimes no-browser | Implementado; CSPRNG host-backed (ADR-0198) | Tests de host + fail-closed |

**Posicionamiento:** ser el renderer nativo de A2UI y el host de MCP Apps en Android/Linux/web es una categoría que ni React Native ni Flutter ocupan hoy. Es la mejor oportunidad de “nuevo estado del arte”.

---

## 7. Hoja de ruta priorizada

Los esfuerzos son orientativos (días ideales de una persona con el conocimiento del repo), no compromisos.

### 7.1 P0 — Integridad y release (1-2 semanas)

**Estado 2026-11-14:** P0.1 ✅, P0.2 ✅, P0.3 ✅, P0.4 ✅, P0.5 ✅,
P0.6 ✅, P0.7 ✅; P1.1 fase 1 (texto/input) ✅ parcial, P1.1 fase 2
(imagen load/error/fallbackSrc) ✅, P1.2 (overlays/back/inert/foco) ✅,
P1.3 fase 1-3 (Tabs/Accordion/Select/PinInput + controles + menú/
árbol/paginación) ✅, P1.5 (arnés de tests) ✅,
`persisted.ready`/`hydrated` ✅ y catálogo A2UI
Tabs/Modal/ChoicePicker/Icon ✅ (ADR-0206), superficie A2UI viva ✅
(ADR-0207), `checks` de validación ✅ (ADR-0208), `loadData` nativo
por defecto ✅ (ADR-0209), navegación ✅ (ADR-0210), formato A2UI ✅
(ADR-0211); red/offline fuera del core (ADR-0212). Paridad 114/114 y
unit 1.268 tras el cierre. El siguiente bloque es P1.4 (data layer) y,
en paralelo, la fase 3 nativa de list/scroll (requiere medición
horizontal/grid en Android y un list nativo en Linux).

| ID | Acción | Archivos | Esfuerzo | Aceptación | ADR |
| --- | --- | --- | --- | --- | --- |
| P0.1 | Arreglar subpaths de `@elurjs/core` en `gen-bundle` | `cli/gen-bundle.mjs`, `cli/gen-signals.mjs`, `src/index.ts`, `src/context/index.ts` | S (0.5-1 d) | `test:parity` 0 FAIL; lane `context.js`; assert de `__require` desconocido | ADR-0195 |
| P0.2 | Gate de verdad de la matriz + decisión por capacidad | `src/ir/schema.ts`, `tests/unit/test-capability-truth.test.ts`, `tests/divergences/manifest.json` | M (2-4 d) | Toda entrada `exact` tiene evidencia; `check-divergences` verde con presupuesto explícito | ADR-0196 |
| P0.3 | A2UI: `src` en Image, label en props, tests | `src/sdui/a2ui.ts`, `src/sdui/lower.ts`, `tests/unit/test-sdui-a2ui.test.ts` | S (0.5 d) | Imagen pinta en web/Android/Linux; label llega a a11y; 3 tests nuevos | — |
| P0.4 | CSPRNG para `getRandomValues`/`randomUUID` | ✅ `src/runtime/wintertc-globals.ts`, `native/rand/elur_random.h`, bridges Android/Linux, `hostAbi.ts` | M (1-2 d) | Token/UUID con fuente segura; fallback fail-closed; tests | ADR-0198 |
| P0.5 | Regenerar gates de documentación | `docs/doc-data.json`, `../v6-src/*.md`, `docs/ESTADO.md`, `docs/PENDIENTES.md` | S (0.5 d) | `gen-doc-data --check` y `check-doc-sync --check` verdes | ADR-0153 |
| P0.6 | `elur.app.json` en los 21 ejemplos + check en `doctor` | `examples/*`, `cli/doctor.mjs` | S (0.5 d) | `find examples -name elur.app.json` = 23; doctor falla si falta | — |
| P0.7 | Re-medir y actualizar claims (parity 114, unit 1203, props 64/events 22) | docs | S | Cifras reales en documento y README | ADR-0153 |

**Criterio de salida P0:** `typecheck`, `test`, `test:parity`, `check-divergences`, `gen-doc-data --check` y `check-doc-sync --check` verdes; bundle de Mareas ejecuta mount en qjs y Hermes.

### 7.2 P1 — Apps completas (4-6 semanas)

| ID | Acción | Esfuerzo | Dependencias | Aceptación |
| --- | --- | --- | --- | --- |
| P1.1 | Paridad nativa de props/eventos (19+5) | L (10-15 d) | P0.2 | Matriz exacta en los 3 hosts; tests JVM/GTK/jsdom + TCK |
| P1.2 | Overlays: `overlay-host`, Modal/Toast/BottomSheet, back interceptors, focus trap, inert | ✅ MVP 2026-11-13 (ADR-0200); faltan drag/Popover/Tooltip/SDUI | P1.1, P0.1 | Modal en raíz no cierra app; foco vuelve al trigger; a11y de fondo oculta; test e2e |
| P1.3 | Primitivas headless mínimas | ✅ fase 1-3 2026-11-14 (ADR-0203/0205/0210) | P1.2, `SduiMachine` | 14 controles DOM-free con tests; falta Combobox adaptativo/aria-activedescendant y SDUI/A2UI |
| P1.4 | Data layer: `@elurjs/query`, SSE/WebSocket, upload/download | L (10-15 d) | P0.1, `fetch` | ✅ default `loadData` nativo (ADR-0209); red/offline en query o paquete de red (ADR-0212); SSE en web/Android/Linux; subida con progreso |
| P1.5 | `@elurjs/universal/testing` (`renderTestScreen`, `fire`, queries) | M (3-5 d) | P0.1 | Tests de pantalla en <2 ms sin jsdom; docs y ejemplos |
| P1.6 | Cablear `viewport`/`windowInsets`/`reducedMotion` + NodeRef real | M (3-5 d) | ✅ entorno + NodeRef web + `loadData` nativo (ADR-0197/0202/0209); medida nativa de NodeRef pendiente | `viewport` cambia con rotación/resize; `safeArea`/`keyboardAvoiding` reciben insets; `measureInWindow` > 0 |
| P1.7 | `elur dev --dev-fast`, auto `gen-routes`, web reload, Linux | M (3-5 d) | ✅ dev-fast + auto gen-routes + web reload (ADR-0213/0214); falta watch Linux | Guardado→pantalla ~150 ms; rutas nuevas sin comando manual; Linux watch |

### 7.3 P2 — Ecosistema y SOTA (6-10 semanas)

| ID | Acción | Esfuerzo | Aceptación |
| --- | --- | --- | --- |
| P2.1 | A2UI completo + `mountA2uiSurface` O(1) | M | ✅ Tabs/Modal/ChoicePicker/Icon (ADR-0206) + superficie viva/`sendDataModel` (ADR-0207); faltan Video/AudioPlayer |
| P2.2 | SDUI app-level: `doc.lifecycle/queries/commands/forms/overlays`, `sduiScreen` | L | App multi-pantalla SDUI con router, caché ETag y lifecycle |
| P2.3 | AG-UI v1.0 + MCP Apps (nivel A iframe + nivel B A2UI) | M-L | `STATE_DELTA` actualiza signals; tool calls con confirmación; `ui://` con CSP |
| P2.4 | `elur assets` + PWA (manifest, SW, iconos, splash) | M | `elur assets` genera Android/Linux/Web; PWA offline básica |
| P2.5 | OTA firmada con rollback y bytecode diff | L | Bundle firmado, watchdog, rollback, snapshot restaurado |
| P2.6 | Brownfield Android (`ElurView`/`ElurFragment`) | M | Pantalla Elur embebida en app nativa con `setRoute`/`sendEvent` |
| P2.7 | View flattening + global pool Android | L | 40-60 % menos Views en pantallas típicas; pool por tipo |
| P2.8 | DevTools/error overlay unificado | M | Signals, árbol, router, módulos y query inspeccionables |
| P2.9 | Paquetes: secure-storage, web-browser, files, media, notifications, clipboard/share/haptics, sqlite, webview/maps | XL (continuo) | Cada paquete con def, binding Android/Linux/Web, manifest y TCK |

### 7.4 P3 — Plataformas y escala (continuo)

- iOS `targets/ios` (spike macOS CI).
- Windows `targets/windows` (WinUI 3; requiere Windows real).
- macOS/ChromeOS.
- Linux CESM real + canvas + semantics.actions.
- First frame pre-baked (IFR).
- 120 Hz/Perfetto/FrameTimeline.
- Tercero real que pase el TCK; repo público; npm; RFC.
- Device farm/SBOM/OTA de producto.

### 7.5 Secuencia recomendada

```text
Semana 1      P0.1 → P0.3 → P0.5 → P0.6 → P0.7
Semana 2      P0.2 → P0.4
Semanas 3-6   P1.1 → P1.6 → P1.7
Semanas 5-9   P1.2 → P1.3 → P1.5
Semanas 7-11  P1.4
Semanas 10-16 P2.1 → P2.2 → P2.3
Paralelo      P2.9 (paquetes con consumidor real)
Después       P2.4/P2.5/P2.6/P2.7/P2.8 y P3
```

### 7.6 Qué no hacer ahora

- No abrir iOS/Windows/macOS antes de que P0/P1 estén verdes.
- No implementar el renderer Skia del árbol completo antes del gate §19.3.
- No añadir opcodes por componente (`ADR-0145`).
- No prometer paridad “exacta” sin test en el backend.
- No convertir el core en un catálogo de plugins; los plugins van a `packages/`.
- No reescribir el documento maestro a v6 antes de que sus números sean verdaderos.

---

## 8. Reconciliación con el plan existente (`PENDIENTES-CORE-APPS-COMPLETAS.md`)

El plan del 2026-10-19 está **parcialmente ejecutado y desactualizado**: varias fases figuran sin marcar pero el código ya existe. Esta es la reconciliación verificada.

| Fase / ítem | Estado real | Evidencia | Acción |
| --- | --- | --- | --- |
| Fase 0 — npm/consumidor/agentes | ✅ hecha | `package.json` sin `private`, `bin`, `exports`, `files`; `cli/*` resuelven `cwd`; tarball 5.2 MB documentado | Solo falta publicar |
| 1.1 — core 4.0.5 + gen-signals | ✅ hecha | `@elurjs/core ^4.0.5`; `gen-signals` con Bun.build, queueMicrotask, exposes; tests core4 | — |
| 1.1 — `createScope` en reconciler | 🟡 superada | El reconciler conserva su `Scope` propio (más rico: árbol, postorder, idempotencia); no es deuda | Documentar la decisión |
| 1.2 — WinterTC | ✅ hecha | `src/runtime/wintertc-globals.ts`; instalado en backends/native; parity `test-wintertc.js`; CSPRNG host-backed (ADR-0198) | — |
| 1.3 — `fetch` universal | ✅ hecha | `src/native/http.ts`; `installFetchGlobals`; Headers/Request/Response/abort; baseUrl | Añadir multipart/streaming/WS (P1.4) |
| 2.1 — lifecycle/appState | ✅ hecha | `src/router/lifecycle.ts`; tests; Android/Web/Linux (ADR-0197) | — |
| 2.2 — page.data/loading/error | ✅ SSR/SPA/nativo | `kit-ssr`, `ScreenHost` loader/error; `loadData` nativo default (ADR-0209); falta `@elurjs/query` (caché/dedupe) | P1.4 |
| 2.3 — forms/persisted/detachedByTab | ✅ forms/detached; 🟡 persisted | `src/forms`, `src/app/state.ts`; `persisted` sin `ready`/migrate | P1.4 |
| 3.1 — props/text/input/switch/list/image/canvas/style | 🟡 | texto/input/fase 1 y `fallbackSrc`/load/error hechos; quedan 6 props de lista/scroll + `variant`; `canvas` Linux no; `arc/svgPath` web no | P1.1 fase 3 |
| 3.2 — entorno/safeArea/shells/pinch/NodeRef | 🟡 | viewport/insets/reducedMotion cableados; `NodeRef.measureInWindow` web >0; medida nativa, `drawer/split` y `pinch` pendientes | P1.6 |
| 4.1 — overlays/back | ✅ MVP | `src/overlays` (ADR-0200); hosts lazy, back/inert/foco; faltan drag/Popover/Tooltip | P1.2 |
| 4.2 — primitivas headless | ✅ | `src/primitives` (ADR-0203/0205/0210): 14 controles, getters + `render()`, tests DOM-free; falta Combobox adaptativo | — |
| 5 — A2UI bugs/live/catálogo | 🟡 | `url`/label, catálogo Tabs/Modal/ChoicePicker/Icon (ADR-0206) y superficie viva O(1) (ADR-0207) resueltos; Video/AudioPlayer pendientes | P2.1 |
| 5 — SDUI app-level / AG-UI | 🔴 | no `doc.lifecycle/queries/commands/forms/overlays`, no `sduiScreen`, no `agui.ts` | P2.2/P2.3 |
| 6 — Linux CESM | 🔴 | `elur_modules.cpp:429` stub | P3 |
| 6 — view flattening/pool | 🔴 | no hay phantom nodes/pool global | P2.7 |
| 6 — i18n/location/kv | 🟡 | 3 locales; `locate` solo; `persisted` sin ready | P2.9 |
| 6 — templates/assets | 🔴 | `create` sin `--template`; no `elur assets` | P2.4 |
| 6 — checklist final | 🟡 | typecheck/unit verdes; parity 10 FAIL; doc-sync rojo; npm pack no re-verificado | P0 |

**Conclusión:** el plan no debe reescribirse desde cero. Hay que **marcar lo hecho**, añadir la columna de evidencia y abrir los ítems nuevos (P0.1-P0.7, P1.1-P1.7) en el mismo formato.

---

## 9. Gates y métricas propuestas

### 9.1 Definition of Done (por feature)

1. Implementación en `src/` DOM-free si aplica, y en cada backend declarado.
2. Test unitario (`tests/unit`) y de paridad (`tests/parity`) si es DOM-free.
3. Test de backend real: jsdom (web), JVM (Android), GTK/TCK (Linux) o e2e cuando toque pintar.
4. Fila en `PROPS_CAPABILITY`/`EVENTS_CAPABILITY` con evidencia y nivel honesto.
5. ADR si cambia contrato o hay decisión no trivial.
6. Documento/bloque `docgen` actualizado y `check-doc-sync` verde.
7. Medición on-device si la afirmación es de rendimiento.

### 9.2 KPIs

| KPI | Hoy | Objetivo 2026-Q1 |
| --- | --- | --- |
| `test:parity` | 104/114 | 100 % |
| `check-doc-sync` | rojo (16) | verde |
| `gen-doc-data --check` | rojo | verde |
| Props `exact` con evidencia | ~35/64 | 64/64 |
| Eventos `exact` con evidencia | ~16/22 | 22/22 |
| Ejemplos con `elur.app.json` | 2/23 | 23/23 |
| Bundle embedded mount en qjs | falla | verde |
| Cold start real | sin medir | medido y publicado |
| Tercero TCK | 0 | 1 |

---

## 10. Anexos

### A. Archivos clave citados

- Empaquetado: `cli/gen-bundle.mjs`, `cli/gen-signals.mjs`, `src/router/screen-host.ts`, `src/context/index.ts`, `src/forms/index.ts`, `src/store/index.ts`.
- Matriz: `src/ir/schema.ts`, `src/ir/catalog.ts`, `tests/unit/test-divergences.test.ts`, `tests/divergences/manifest.json`.
- A2UI: `src/sdui/a2ui.ts`, `src/sdui/lower.ts`, `src/sdui/envelope.ts`, `src/sdui/intents.ts`.
- Runtime: `src/runtime/wintertc-globals.ts`, `src/runtime/environment.ts`, `src/native/http.ts`, `src/backends/native/index.ts`.
- Hosts: `targets/android/app/src/main/java/com/elur/universal/ElurRenderer.kt`, `MainActivity.kt`, `targets/linux/src/elur_applicator.cpp`, `elur_modules.cpp`.
- Paquetes: `packages/i18n`, `packages/kv`, `packages/location`.
- Plan: `docs/PENDIENTES-CORE-APPS-COMPLETAS.md`, `docs/PENDIENTES.md`, `docs/ESTADO.md`.

### B. Comandos reproducibles

```bash
# Salud
bun run typecheck
bun run test -- --maxWorkers=2
bun run test:parity
bun cli/check-divergences.mjs --report
bun cli/gen-doc-data.mjs --check
bun cli/check-doc-sync.mjs --check

# Reproducción del runtime roto
bun cli/gen-bundle.mjs examples/mareas/entry.ts /tmp/mareas.js --platform android
grep -n '__require("@elurjs/core' /tmp/mareas.js    # → context
qjs --std -I generated/elurSignals.js /tmp/mareas.js # falla al montar

# Matriz
bun -e "import {PROPS_CAPABILITY,EVENTS_CAPABILITY} from './src/ir/schema.ts'; console.log(Object.keys(PROPS_CAPABILITY).length, Object.keys(EVENTS_CAPABILITY).length)"
```

### C. Fuentes externas consultadas (2026-11-07)

- React 19.2/19.3 y React Compiler 1.0: `react.dev/blog`, `react.dev/reference/react/Activity`, `react.dev/reference/react/ViewTransition`.
- React Native 0.84 / Expo SDK 55: `reactnative.dev/blog/2026/02/11/react-native-0.84`, `expo.dev/changelog/sdk-55`.
- Flutter 3.41 / Impeller: `flutter.dev/blog/flutter-darts-2026-roadmap`, `docs.flutter.dev/perf/impeller`.
- Lynx / Valdi: documentación pública y comparativas 2026 (Sparkling, Snap Valdi).
- A2UI / AG-UI / MCP Apps: `a2ui.org/introduction/agent-ui-ecosystem/`, `docs.ag-ui.com`, `developers.googleblog.com/a2ui-and-mcp-apps/`, SEP-1865.
- WinterTC ECMA-429: especificación pública.
- Tauri v2 / Electron / Compose Multiplatform: comparativas 2026.

### D. Glosario mínimo

- **IR**: árbol declarativo serializable (`IRDocument`).
- **DL**: Display List, protocolo de mutaciones (`DL_ABI 11`).
- **A2UI**: protocolo de UI declarativa para agentes.
- **AG-UI**: protocolo de eventos agente↔frontend.
- **MCP Apps**: extensión de MCP para UI `ui://` en iframe sandbox.
- **CESM**: memoria compartida cross-engine.
- **TCK**: suite de conformidad.

---

### E. Reproducciones exactas de esta edición

#### E.1 `mount-embedded` en QuickJS-ng (app routed)

```bash
qjs --std -I generated/elurSignals.js \
         -I generated/elurRouter.js \
         -I generated/elurMount.js \
         tests/parity/mount-embedded.js
```

Salida relevante:

```text
[screen-host] error de pantalla: TypeError: not a function
[screen-host] error de pantalla: TypeError: not a function
[screen-host] error de pantalla: TypeError: not a function
  FAIL: cadena async — not a function
  FAIL: routed: op nav emitida tras settled
  FAIL: routed: topEntry montada
PARITY-END mount-embedded passed=12 failed=3
```

#### E.2 `mount-embedded` en Hermes (ES5 → HBC → runtime)

```bash
cat generated/elurSignals.js generated/elurRouter.js generated/elurMount.js \
    tests/parity/mount-embedded.js > /tmp/mount-embedded-combined.js
hermesc -emit-binary -O -out /tmp/mount-embedded.hbc /tmp/mount-embedded-combined.js
hermes /tmp/mount-embedded.hbc
```

Salida relevante:

```text
[screen-host] error de pantalla: TypeError: undefined is not a function
  FAIL: cadena async — undefined is not a function
PARITY-END mount-embedded passed=10 failed=1
```

#### E.3 Build real de Mareas

```bash
bun cli/elur.mjs build --target linux \
  --app examples/mareas/entry.ts --config examples/mareas/elur.app.json
# exit 0

grep -n '_pushComponentContext\|__require("@elurjs/core/context")' generated/elurApp.js
# 7757:        import_context._pushComponentContext();
# 8145:    import_context = __require("@elurjs/core/context");

grep -c '_pushComponentContext\|__require("@elurjs/core/context")' \
  targets/android/app/src/main/assets/elurApp.js
# 0   (assets del 17-oct — por eso el APK viejo no lo tenía)
```

#### E.4 Reproducción A2UI (Image/CheckBox/TextField/DateTimeInput/Tabs)

Entrada: `Image { url, description, fit:"scaleDown" }`, `CheckBox`, `TextField variant:"longText"`, `DateTimeInput`, `Tabs`.

Salida del traductor:

```json
{
  "id": "img", "type": "image",
  "props": { "url": "https://x/a.png" },
  "style": { "objectFit": "scale-down" },
  "semantics": { "label": "Foto" }
}
```

Tras `lowerDocument`:

```text
lowered image props { url: "https://x/a.png" }   // label perdido
```

El resto:

- `CheckBox` → `switch` sin `variant`.
- `TextField` `longText` → `text-input` sin `multiline`.
- `DateTimeInput` → `text-input` con warning, sin `keyboard:"date"`.
- `Tabs` → `text` literal `"[Tabs: no soportado]"`.

#### E.5 Escaneo heurístico de la matriz

El escaneo busca cada clave en `src/backends/web/index.ts`,
`ElurRenderer.kt` y `elur_applicator.cpp` (no prueba semántica, solo
presencia; la lectura de esas funciones es la evidencia principal).

```text
exact props total=43; con hueco en algún backend=20
  (incluye `ref`, que se resuelve en el reconciliador, no en el backend)

maxLines        web=true  android=false linux=false
textOverflow    web=true  android=false linux=false
selectable      web=true  android=false linux=false
multiline       web=true  android=false linux=false
rows            web=true  android=false linux=false
readOnly        web=true  android=false linux=false
autoCapitalize  web=true  android=false linux=false
spellcheck      web=true  android=false linux=false
variant         web=true  android=false linux=false
horizontal      web=true  android=false linux=false
scrollLeft      web=true  android=false linux=false
paging          web=true  android=false linux=false
inverted        web=true  android=false linux=false
columns         web=true  android=false*  linux=false
fallbackSrc     web=true  android=false linux=false
refreshing      web=false android=false linux=false
endReachedThreshold web=false android=false linux=false
safeArea        web=false android=false linux=false
keyboardAvoiding web=false android=false linux=false

event refresh   web=false android=false linux=false
event endReached web=false android=false linux=false
event load      web=false android=false linux=false
event error     web=true*  android=false linux=false
event pinch     web=false android=false linux=false
```

`* columns` sí existe en `ElurCustomLayout.kt` para el delegado `layout`,
no para la prop `columns` de `list`. `error` solo aparece como listener
interno de `fallbackSrc`, no como evento de app.

#### E.6 Gates de documentación

```text
$ bun cli/gen-doc-data.mjs --check
[doc-data] drift en docs/doc-data.json: counts, capabilities, styleGroups
  propsCapability: 44 → 64
  eventsCapability: 17 → 22
  universalEvents:  16 → 21
  unitFiles:       117 → 121
  parityLanes:      53 → 56

$ bun cli/check-doc-sync.mjs --check
[doc-sync] 16 drift(s)
exit 1
```

#### E.7 Lo que esta auditoría NO verificó

- Ejecución on-device del build del 19-oct o posterior (el APK y los
  assets del árbol son del 17-oct).
- `npm pack`/`npm publish` real (solo se revisó `package.json`).
- Rendimiento en dispositivo físico, 120 Hz, Perfetto/FrameTimeline.
- `test:tck`/`test:semantics` completos fuera del carril de paridad.
- El código de los repos hermanos (`@elurjs/query`, `@elurjs/auth`,
  `@elurjs/ui-brain`, `@elurjs/ionic`, `@elurjs/devtools`).
- Un host implementado por un tercero.

---

**Cierre:** Elur Universal ya tiene lo más difícil: un contrato propio, tres hosts reales, paridad geométrica, TCK y una capa SDUI/A2UI con ventaja estructural. Lo que falta no es “más framework”, es **cerrar la verdad y la capa de aplicación**: hacer que el bundle embebido funcione, que la matriz no mienta, que existan overlays/datos/primitivas/testing y que el ciclo de distribución sea real. Si se ejecuta P0 y P1 en ese orden, el resto (P2/P3) es ampliación, no rescate.
