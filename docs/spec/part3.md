## 11. Navegación, back predictivo y restauración

### 11.1 Router universal — Implementado

`src/router/` es un router DOM-free con una única tabla declarativa de rutas y ejecutores por plataforma (modelo GoRouter):

- **Matching**: paths URL con params, guards, redirects; misma tabla resuelve en servidor para SSR (`resolveSSR` con redirect 302 real).
- **Operaciones de navegación**: `nav-push`/`nav-pop`/`nav-replace` (opcodes 11–13, ADR-0012) viajan por el Display List — la navegación es mutación de árbol, no un canal aparte. Validadas en 6 modos Android (2 motores × 3 renderers) y en web con View Transitions.
- **Rutas por fichero** (ADR-0133): `elur gen-routes` escanea `app/` y genera `routes.gen.ts` — imports lazy por página (`import()`), `_layout` aplicados en orden de anidación, `generateStaticParams` en páginas dinámicas para SSG, loaders `server-only` excluidos del bundle cliente. `href` en un nodo navega sin handler (`router`/`openUrl`); `kind:"tabs", chrome:"none"` declara shells sin chrome propio. La convención de composition root exige importar el estado antes del mount para que los `declareModule` ambient negocien a tiempo (los imports lazy llegan post-negociación — lección Mareas).

```mermaid
flowchart LR
    APP["app/<br/>page.ts · _layout.ts · [id].ts · generateStaticParams"] --> GEN["elur gen-routes"]
    GEN --> ROUTES["routes.gen.ts<br/>imports lazy · layouts anidados · shells"]
    ROUTES --> MOUNT["mountApp<br/>declareModule → negotiate → mount"]
    MOUNT --> NAV["href → router<br/>nav-push/pop por Display List"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    classDef build fill:#dae8fc,stroke:#6c8ebf,color:#1a1a1a
    class APP,MOUNT,NAV impl
    class GEN,ROUTES build
```

- **Shells abstractos**: `ShellKind` declara `stack | tabs | drawer | split` en el vocabulario IR, pero la materialización real hoy cubre **stack y tabs** (web → `<nav>` semántico + layering de transición; Android → vistas nativas) — `drawer`/`split` están declarados para forward-compatibilidad sin ejecutor que los materialice aún. En web el shell es `position:relative; overflow-x:clip` con layering corregido — entrante arriba en push, saliente arriba en pop — y defaults `screenRoot`/`scroll-view` (`flexShrink:1`, `minHeight:0`): elimina el movimiento y la barra de scroll espuria al navegar (ADR-0128).
- **Screen hosts y detached screens**: las pantallas fuera del tope se conservan detaches (estado vivo, fuera del árbol visual) — base de tabs con estado persistente.
- **Deep linking emergente**: una tabla con paths URL da App Links/Universal Links 1:1 sin configuración extra; en web las rutas son URLs.
- **Sincronización del historial del browser** (`WebHistoryAdapter`, Contrato A): `popstate` → intents del router — cada entry lleva `elurIdx` monotónico + `entryId` en `history.state`; el pop navega al **destino real** (delta de índices → `goto`, cubre forward y `go(n)`), no un pop ciego. Un guard que veta → `revert()` hace `history.go(-delta)` preservando el state (pushState lo perdería). Modo hydrate: commits → `replaceState` (el browser ya está en la URL); scroll restoration via `history.state`. El ejecutor web (`WebNavExecutor`) degrada `nav-*` a View Transitions cuando están disponibles.

Paridad histórica: router-core con paridad total en V8/QuickJS-ng/Hermes (283 tests + 7.818 assertions de estrés en la Fase 0; los lanes actuales cubren router en la suite <!-- docgen:parity-runs -->84/84<!-- /docgen:parity-runs -->).

### 11.2 Back predictivo y gestos de sistema — Implementado, verificado en device

- Android predictive back y edge swipe verificados en dispositivo físico (informe de plataforma). Linux implementa el mismo gesto con `GtkGestureDrag` en el shell: zona de borde 24 px, preview montado síncrono bajo la top (sin commit al router), commit ≥33 % del ancho o flick ~300 px/s, veto `canPop` revertido en el acto (ADR-0013 §6).
- `TransitionSpec` declara transición por navegación (`System`/`None`/`Custom`); `Custom` referencia por nombre un `TransitionDef` registrado con `registerTransition` — descriptor DOM-free (keyframes incoming/outgoing + easing/duration) que el host interpreta: WAAPI en web, `ViewPropertyAnimator` en Android, frame-clock en Linux; nombre desconocido → `system` + warnOnce. El `def` viaja por el carril binario como `str32` JSON del spec (DL_ABI 11 — ADR-0165).
- `swipeDismiss` (§10.4) provee el worklet de dismiss por gesto.

### 11.3 Estado de navegación y restauración — Implementado (NAV_STATE_VERSION 1)

`NavStatePayload` versionado serializa el stack (entries ordenadas base→top con `navV` del emisor — el host no interpreta, solo almacena). Tras muerte de proceso: restauración del stack + estado de app (§3.3) + **scroll y foco por entry** — `scroll`/`focus` son campos aditivos del snapshot: los trackers `__elur_sct`/`__elur_foc` los escriben en vida y el remount los consume (`scrollTop` por update-props en scroll-view/list, `focused:true` por update-semantics — ADR-0148/0149); el ScreenHost además re-aplica el foco al re-attach en pop-back/tab-switch. Verificado en dispositivo: kill → restore devuelve la pantalla correcta con su estado.

### 11.4 Frontera con `@elurjs/core` — Resuelto (ADR-0091)

El router universal convive con el router legacy del core web; el boundary está definido por ADR-0091: el router universal es el camino en hosts Elur; el legacy queda como compatibilidad del paquete core standalone.

## 12. Motores JavaScript y runtime (Capa 2)

### 12.1 Roles por motor — Implementado

| Contexto | Motor | Motivo |
| --- | --- | --- |
| Producción móvil (Android hoy; iOS especificado) | **Hermes** | Bytecode precompilado (HBC 99), arranque rápido, init 1.47× vs source |
| Desarrollo, worklets UI, desktop D2 | **QuickJS-ng** 0.17.0 (`60984dc`, ADR-0156) | ~1 MB, embebible sin fricción, instanciación barata de contextos (worklets) |
| Web | Motor del navegador | V8/SpiderMonkey/JavaScriptCore; cero coste de integración |
| Tooling/CLI | Bun/Node | Build, codegen, tests |

Decisión registrada: **no hay segundo runtime Hermes para worklets** — los mini-contextos QuickJS-ng en el hilo UI tienen instanciación barata y refcount sin pausas de GC en frame (evaluado y descartado el Hermes dual el 2026-09-23).

### 12.2 Hermes y bytecode — Implementado (ADR-0016)

- **Pin como par**: `hermesc` (de npm `hermes-compiler`, tag `latest-v1` = Hermes 1.0.0) emite **HBC 99**; `libhermesvm.so` en `targets/android` es `hermes-android@260318099.0.2`. El runtime exige match exacto de versión (BCProvider) — por eso el pin es de par, no de pieza.
- **Lowering ES5**: `gen:es5` (Babel preset-env ie 11) sobre los bundles; `gen:hbc` (`hermesc -emit-binary -O`) produce los `.hbc` de assets y `gen:qjsc` (`qjsc -b -C -s -s`, gate `BC_VERSION` 28) los `.qjsc` — ADR-0157. `elur build --target android` emite `elurSignals.{hbc,qjsc}`/`elurApp.{hbc,qjsc}` — cada engine los evalúa directo (`JS_ReadObject`+`JS_EvalFunction` en quickjs) con fallback a source JS solo en dev.
- Medido (emulador): init Hermes bytecode 12.09 ms vs 17.80 ms QuickJS source (1.47×); eval de signals/reconciler/encoder hasta 60–100× más rápido en bytecode que parse de source.
- Semántica post-lowering medida (corpus 45 probes): TDZ no lanza, BigInt inexistente — uniforme en ambos motores.
- Microtasks: QuickJS requiere `JS_ExecutePendingJob` tras cada `callHandler` (sin drenar, las Promises del router nunca resuelven); Hermes requiere polyfill de `setImmediate` (cola síncrona). Ambos implementados en los bridges.

### 12.3 Paridad de motores — Verificado

`bun run test:parity` corre los mismos tests en QuickJS-ng real y Hermes: **<!-- docgen:parity-runs -->84/84<!-- /docgen:parity-runs --> runs, 0 fail** (<!-- docgen:parity-lanes -->42<!-- /docgen:parity-lanes --> archivos × 2 motores), incluyendo wire-corpus byte-exacto 24/24, eventos v3, codec binario 23 asserts, módulos, router, reconciler, estado y texto.

La divergencia dev/prod (QuickJS dev vs Hermes prod) se mantiene en CI obligatoria por PR — la suite corre en ambos.

### 12.4 Motor reemplazable — Parcial, honesto

El contrato del bridge no depende del motor (ADR-0004): la suite de reconciler/runtime corre en ambos motores; el fallback documentado (si Hermes costara desproporcionado, producción adopta QuickJS-ng ya validado) sigue vigente. **Límite**: la paridad ejecuta el par source/ES5+HBC; la ejecución del `.hbc` real en Hermes de device se verifica por `assembleDebug` + TCK on-device, no por lane de paridad — anotado.

## 13. Web: SPA/SSG/SSR, hidratación y SEO

### 13.1 Backend DOM — Implementado

`src/backends/web/` aplica DisplayOps a DOM real — nunca canvas. El backend aplica el perfil L1 completo (ADR-0127): `ELUR_BASE_CSS` inyectada por SSR/SPA/hidratación, shorthand `flex` expandido, `content-visibility` solo en filas de `list` (ADR-0129). El documento web materializa `<head>` completo — metadata, title, enlaces, theme-color (ADR-0126); el streaming SSR swapea los tags `data-elur-head` cuando el chunk resuelto llega (ADR-0137).

| Modo | Descripción | Uso típico |
| --- | --- | --- |
| `spa` | Render en cliente, bundle mínimo | Apps tras login, dashboards |
| `ssg` | HTML generado en build — universal | Marketing, docs, blogs |
| `ssr` | HTML en servidor + hidratación `data-elur` + streaming | Contenido indexable con interactividad |

### 13.2 SSR e hidratación — Implementado, verificado

- El mismo árbol `ui`` ` corre en servidor, emite HTML semántico con marcadores `data-elur`, y el cliente **hidrata suscribiendo signals sin re-render** (spike E1: cero nodos recreados). La hidratación negocia módulos ambient tras el replay de rutas y respeta `onReady` (ADR-0134).
- `resolveSSR()` resuelve la misma tabla de rutas en servidor con redirect 302 real.
- **Streaming SSR**: `loading.ts` declara boundaries; el shell sale de inmediato y los chunks resueltos swapean contenido + tags `data-elur-head` (metadata tardía actualizada).
- **Esquema de color por request** (ADR-0142): `handleSsrRequest({schemeCookie})` resuelve cookie → `Sec-CH-Prefers-Color-Scheme` → default, llama `setSystemColorScheme` antes de renderizar y emite `<html data-elur-scheme>`; responde `Accept-CH`/`Critical-CH`/`Vary`. En cliente, `createTheme({cookie})` siembra desde `document.cookie` y el backend web persiste la elección — cero flash de tema.

```mermaid
flowchart LR
    REQ["Request"] --> CK{"cookie<br/>schemeCookie"}
    CK -- "light/dark" --> SCO["esquema resuelto"]
    CK -- ausente --> CH{"Sec-CH-Prefers<br/>-Color-Scheme"}
    CH -- "light/dark" --> SCO
    CH -- ausente --> DEF["default del def"]
    SCO --> SET["setSystemColorScheme<br/>request-scoped"]
    DEF --> SET
    SET --> REN["render SSR<br/>&lt;html data-elur-scheme&gt;"]
    REN --> HDR["Accept-CH · Critical-CH · Vary"]
    REN --> CLI["cliente: cookie siembra createTheme<br/>→ sink persiste la elección"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    class REQ,SET,REN,HDR,CLI,SCO,DEF impl
```
- Reglas de hidratación derivadas de bugs reales: MIME estricto `text/javascript; charset=utf-8` para ES modules; `<script type="module">` inline con `export` no crea variables locales — el client router se sirve como archivo separado; el endpoint SPA retorna el HTML completo del contenedor `#app`.
- SEO y accesibilidad son nativos de la arquitectura (HTML semántico + `as` + `SEMANTIC_PROPS` → aria), no plugins.

### 13.3 SSG universal — Implementado (ADR-0137)

`buildUniversalStatic` + `generateStaticParams` (en páginas dinámicas, p.ej. `app/puerto/[id].ts`) + `elur build --target web --ssg` emiten el sitio estático: `staticSite` sirve document nav sin endpoint de datos, sitemap incluido, fuentes y `public/` copiados.

### 13.4 Build y dev SSR autocontenidos — Implementado (ADR-0141)

`elur build --target web --ssr` (vía `cli/build-ssr.mjs`) emite `dist/ssr/` ejecutable: `server.js` (Bun, rutas preescaneadas inyectadas por define, sin fs en runtime), `_elur/` con assets estáticos, `elur.client.js` de hidratación (target `browser`) y `fonts/`. Los peers de desarrollo (`vite`, `@vitejs/devtools`) quedan externos — el artefacto no los arrastra. `elur dev --target web --ssr` corre el mismo build en watch y reinicia el server al cambiar fuentes. La configuración se lee de `elur.app.json` (`name`, `lang`, `schemeCookie`, `fonts`); `--app` acepta el entry.ts o el directorio de rutas indistintamente, y `<appRoot>/head.ts` (convención) exporta `headLinks`/`headScripts`/`htmlAttributes` que viajan embebidos al server. Verificado end-to-end en Mareas: `data-elur-scheme="dark"` servido por request con cookie.

```mermaid
flowchart LR
    APPD["app/ · elur.app.json<br/>· head.ts · fonts/"] --> SCAN["scanRoutes + scanActions<br/>@elurjs/kit"]
    SCAN --> SGEN["server.gen.ts<br/>SCANNED + ACTIONS + MODULES embebidos"]
    SGEN --> BLD["bun build · target bun · splitting<br/>peers dev externos"]
    BLD --> OUT["dist/ssr/<br/>server.js · _elur/client.js · fonts/ · public/"]
    OUT --> RUN["bun server.js<br/>handler universal + importer estático<br/>sin fs en runtime"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    classDef build fill:#dae8fc,stroke:#6c8ebf,color:#1a1a1a
    class APPD,OUT,RUN impl
    class SCAN,SGEN,BLD build
```

### 13.5 Deuda web declarada

- Islands/hidratación parcial por ruta: evaluado, sin implementación — la hidratación por signals ya evita el re-render.
- Resumabilidad estilo Qwik: evaluada, no adoptada — la serialización de listeners se cubre con handlers por referencia.

## 14. Superficies nativas y extensiones: platform views, módulos nativos y CESM

Este capítulo cubre el sistema de extensibilidad completo: cómo una librería externa aporta comandos, objetos vivos, vistas y memoria compartida sin tocar la API del motor ni registrar manualmente en el host.

### 14.1 Contrato de módulo — Implementado (NATIVE_ABI_VERSION 7)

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
      threading: "worker",     // cola declarada: main|worker|any
      timeoutMs: 10000,        // el host rechaza con `timeout`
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
  types: { GeoPoint: { lat: "number", lng: "number" } },   // structs nombrados (ADR-0081)
});
```

**DSL de type-strings**: `"number"`, `"string"`, `"boolean"`, `"number?"`, `"'a'|'b'"` (uniones literales), `"TypeName"` (struct del `types` del módulo → clase/interface proyectada en codegen), idents no declarados = referencia opaca (JSON sin estructura). `?` = opcional/nullable según posición.

**Principios del contrato**: explícito (nada de imports nativos mágicos), versionado (`abiVersion` por módulo), static-first (registro en build/arranque temprano), capability-based (capabilities negociables), abstracción Elur únicamente (ningún plugin toca la API del motor — todo pasa por la Capa 3).

**Las tres primitivas** + dos capacidades transversales:

| Primitiva | Qué es | Cuándo usarla | Equivalente |
| --- | --- | --- | --- |
| Commands | Llamadas async request/response serializables | Operaciones puntuales: `takePhoto`, `readFile`, `requestPermission` | Native Modules / MethodChannel |
| Host Objects | Objetos nativos vivos sin serialización por llamada | Estado persistente o de alta frecuencia: sesiones, watchers | JSI Host Objects / TurboModules |
| Platform Views | Vistas del SO embebidas en el árbol | Superficie visual: mapa, cámara, video | View Managers / Platform Views |
| Events (transversal) | Emisión declarada con clase `discrete`/`continuous` | Notificaciones del módulo | — |
| CESM (transversal) | Regiones de memoria compartida | Datos binarios de alta frecuencia (§14.6) | — |

**Códigos de error del contrato**: `permission_denied`, `unavailable`, `cancelled`, `timeout`, `unknown_command`, `internal`, `shared_memory_unavailable`, `shared_memory_handle_invalid`, `shared_memory_access_denied`.

### 14.2 Handshake y negociación — Implementado

Al montar, el host responde `hello` (§3.2) con `sessionId`, `platform`, `moduleAbi`, `capabilities`, `modules`. La app declara:

```ts
services: {
  modules: {
    required: [LocationModule],  // host no lo prueba → mount falla (fail-loud)
    optional: [CameraModule],    // ausente → sentinel que rechaza con `unavailable`
  },
}
```

- **Fail-loud ABI mismatch**: `def.abiVersion !== hello.moduleAbi` → error explícito en mount, nunca degradación silenciosa.
- **Auto-declaración por import** (ADR-0100): los módulos importados pero no listados entran como `optional` automáticamente — `mergeModuleDecls` fusiona sin duplicar; `services.modules.required` queda como override explícito.
- **Sentinel de no disponible**: `resolveModule("camera")` sobre módulo ausente devuelve un proxy que rechaza todas las llamadas con `unavailable` + razón — la app puede feature-detectar sin try/catch de import.

### 14.3 Resolución ambient y consumo tipo RN — Implementado (ADR-0099–0103)

El modelo de consumo elimina el `app.*` y el registro manual:

1. `bun add @elurjs/location` (o `elur plugin add` que lo envuelve) — el paquete trae `src/` DOM-free + `android/` con el binding host + `elur.plugin.json` generado.
2. `import { LocationModule } from "@elurjs/location"` en JS es **toda la instalación**: el scan de imports del build detecta el paquete, lee su manifest y lo declara.
3. `elur build` genera **`ElurModuleRegistrar.kt`** (ADR-0103): clase con `registerAll()` que instancia cada `bindings.android.class`; sourceSets + keep rules de R8 generados para que las clases plugin sobrevivan minify.
4. **Merge de permisos** (ADR-0102): los `PermissionDecl` completos del def viajan en `elur.plugin.json`; el build materializa `<uses-permission>` en el AndroidManifest (y las claves de Info.plist cuando exista iOS) **sin abrir el TS**.
5. `elur plugin sync` regenera el manifest del def, verifica su forma **y cruza contra el host** (ADR-0111): `bindings.<p>.class` debe tener fichero que la declare (`<Simple>.kt`/`.swift` bajo `<p>/`); defs exportadas sin manifest y `declareModule` sin manifest son error.
6. `elur plugin check` corre el **linter de módulos completo** (ADR-0111): `lintModuleName` + `lintNativeModuleDef` — nombres de módulo, capabilities duplicadas, eventos sin clase, props no válidas, targets no soportados, módulos declarados-no-registrados.

```mermaid
flowchart LR
    A["import { LocationModule }"] --> B["scan de imports<br/>(build)"]
    B --> C["elur.plugin.json<br/>(def + permisos)"]
    C --> D["ElurModuleRegistrar.kt<br/>generado"]
    D --> E["host: registerAll()<br/>+ manifest merge"]
    E --> F["hello: negociación<br/>required/optional"]
    F --> G["runtime tipado<br/>o sentinel unavailable"]
    classDef step fill:#1a3a4a,stroke:#2dd4bf,color:#fff;
    class A,B,C,D,E,F,G step;
```

### 14.4 Estrategia por plataforma — Implementado

| Estrategia | Descripción |
| --- | --- |
| Equivalente web | Variante real (`location.web.ts` con geolocation); el ideal cuando existe |
| Fallback degradado | Sin soporte web: placeholder declarativo; SSR lo emite estático (`fallbackWeb`) |
| Solo nativo | Se declara explícitamente; el build web lo excluye y SDUI negocia por capability |

`src/native/webModule.ts` implementa el lado JS de la variante web: `registerWebModule(def, impl)` registra una implementación DOM-free que cumple **el mismo contrato wire** que el binding nativo — comandos con reply, eventos suscritos, host objects, mismos códigos de error. La negociación es idéntica a la nativa: módulo `required` ausente → `module_not_found` en mount; `optional` ausente → sentinel `unavailable` (feature-detectable sin try/catch). Así un paquete sirve una variante web real sin que la app distinga el host. `src/native/platformView.ts` la declaración de vistas.

### 14.5 Tooling de plugins — Implementado

| Comando | Función |
| --- | --- |
| `elur plugin create <dir> --name @s/x --module x [--class FQN]` | Scaffold de paquete módulo (ADR-0104) |
| `elur plugin add <spec>` | `bun add` + re-integración de host |
| `elur plugin manifest` | Regenera `elur.plugin.json` desde el def |
| `elur plugin check` | Valida forma del manifest + binding presente |
| `elur plugin sync` | Diff def↔manifest y re-escritura |
| `cli/gen-host-integration.mjs` | Genera registrar + sourceSets + keep rules + merge de permisos |
| `src/native/codegen.ts` | Codegen de bindings tipados (TS/Kotlin) desde el DSL |

### 14.6 CrossEngineSharedMemory (CESM) — Implementado (ADR-0055, ring por ADR-0105, ops extendidas por ADR-0113)

CESM es el fast-path zero-copy entre motores/contextos cuando se cumplen tres condiciones: el dato es binario/numérico, es de alta frecuencia o gran tamaño, y existe fallback serializable. **No** comunica UI, estado de app ni comandos — transporta datos crudos de rendimiento.

**Arquitectura**: `native/cesm/` — core engine-agnostic y platform-agnostic en C++ (sin JNI ni headers de SO); adapters por motor (`adapters/quickjs`, `adapters/hermes`); glue de plataforma en `targets/`. JS recibe **handles opacos y proyecciones**, nunca punteros crudos.

**Modos**:

| Modo | Semántica | Estado |
| --- | --- | --- |
| `plain` | Slots f64 con seqlock | Implementado |
| `ring` | Byte ring SPSC con `ringWrite` parcial fail-on-full, `ringRead` FIFO con wraparound, `ringWait` | **Implementado** end-to-end (ADR-0105) y verificado on-device 2026-10-04 (Xiaomi charoite API 36): args y replies binarios viajan por el ring `tck.bin` vía JNI → `CesmIo` → `Ring.h`. |

**Ops extendidas** (ADR-0113, NATIVE_ABI 7): `cas` por bits f64, `waitVersion`/`notify` por condition_variable, proyección `buffer()` ArrayBuffer zero-copy, `writeBytes`/`readBytes`, `writeString`/`readString` (`[u32][utf8]`), `writeStruct`/`readStruct` con layout declarativo, `ringWait` bloqueante. 35/35 tests host + lanes qjs.

**Consumidores actuales**: (a) **UIThreadRunner** — estado de worklets JS↔hilo-UI sin mensajes por frame; (b) **codec binario** (ADR-0106) — payloads LE viajan por ring creado bajo demanda vía ctl `cesm.create`, marcador `{$bin,len}` en el canal de comandos; consumidor real `elur.tck` on-device.

**Contrato para módulos**: capability `elur.shared-memory` obligatoria; regiones declaradas en `sharedMemory` del def con `mode`, `access` (`read|write|readWrite`), `byteLength`. Ciclo de vida: create/attach por nombre → handle opaco → refcount → `dispose()` determinista; una región nunca se libera con proyección JS viva.

**Reglas duras**: opt-in siempre; nunca camino único (fallback obligatorio por evento coalescido / comando / display list); no aparece en el IR; los plugins no tocan la API del motor; sincronización explícita (sin semántica SAB estándar entre motores). Detalles en Apéndice G.

**Cuándo no usar CESM**: state de app, formularios, routing, mutations de UI, props reactivas, request/response, recursos vivos, eventos discretos — todo eso va por sus primitivas.

### 14.7 Modelo de amenaza de módulos — Implementado

El contrato acota qué puede hacer un módulo — propio o comprometido:

| Frontera | Lo que limita |
| --- | --- |
| **Capabilities** | Un módulo solo recibe las capabilities que declara y el host anuncia (`hello.capabilities`); `elur.shared-memory`, `elur.binary-codec` son opt-in explícitas — sin capability no hay acceso a la primitiva. |
| **Permisos de plataforma** | `PermissionDecl` completo viaja en `elur.plugin.json` y se materializa en el Manifest; el permiso de runtime lo concede el usuario, no el módulo. |
| **Handles y sesión** | Todo handle de módulo es opaco y vive en la sesión del mount; `session_reset`/`release-all` los invalida determinísticamente — un handle de una sesión previa rechaza (`shared_memory_handle_invalid`). |
| **Host objects** | Referencias opacas del host — el JS nunca ve el objeto real, solo invoca métodos declarados en el def; `dispose()` es determinista. |
| **Vocabulario wire** | El def solo puede declarar comandos/eventos/vistas/objetos con el DSL de `specType.ts` — no hay escape a código arbitrario del host. |
| **SSR/server actions** | Las actions del server viven en `app/` fichero-rutas escaneadas; la superficie es la tabla de rutas — el cliente no nombra endpoints arbitrarios. |
| **Bundle embebido** | R3.4: el bundle solo consulta los nombres del contrato (`ElurBridge.*`, `__elur_*`) — el resto del host object no es API. |

No cubierto (fuera del threat model actual): módulos con código host malicioso ya firmado dentro del APK — la frontera es el proceso, como en cualquier plugin nativo.

## 15. Toolchain, build y distribución (Capa 7)

### 15.1 El CLI `elur` — Implementado

| Comando | Función | Estado |
| --- | --- | --- |
| `elur build --target web\|android [--apk --aab --release --engine hermes --splits --minify]` | Build completo: bundling, lowering, assets, integración de host, Gradle | Implementado |
| `elur build --target web --ssr` | Emite `dist/ssr/` autocontenido: `server.js` Bun + `_elur/` + `elur.client.js` + `fonts/` | Implementado (ADR-0141) |
| `elur build --target web --ssg` | Sitio estático universal (`buildUniversalStatic`, `generateStaticParams`, sitemap) | Implementado (ADR-0137) |
| `elur dev --target web\|android [--json] [--ssr]` | Watch → rebuild → push assets; preserva estado por `devSeq`+snapshot; `--ssr` reinicia el server generado; eventos NDJSON | Implementado (ADR-0111/0141) |
| `elur doctor` | Entorno: toolchains, NDK, alineación 16 KB de `.so`, estado de firma release | Implementado |
| `elur create <dir>` | Scaffold de app consumidora (composition root, `elur.app.json`) | Implementado |
| `elur engines` | Publica el AAR `hermesvm` a `dist/maven/` y a repo remoto por `ELUR_MAVEN_URL/USER/PASS` | Implementado (publicable sin credenciales en el árbol) |
| `elur plugin create/add/manifest/check/sync` | Tooling de módulos: `sync` verifica manifest↔clases, `check` corre el linter completo (§14.5) | Implementado (ADR-0111) |
| `elur gen-routes` | Escanea `app/` → `routes.gen.ts` (lazy, layouts ordenados, loaders excluidos) | Implementado (ADR-0133) |
| `elur debug [--trace]` | Traza de módulos streaming (`--trace` no bloquea) | Implementado (ADR-0106) |
| `elur inspect` / `cli/visual-parity.mjs` | Overlay de ids por nodo + runner de paridad geométrica web↔Android (`--web-only`, `--golden`, `--config`) + matriz multi-eje `--matrix` (viewports/dark/RTL/fontScale-android-only) y diff perceptual `--perceptual` (ADR-0154) | Implementado (ADR-0139/0143/0154) |
| `cli/layout-oracle.mjs` | Corre el corpus L1 contra el Yoga vendored | Implementado |
| `cli/layout-oracle-web.mjs` | Corpus L1 como CSS real en Chromium + manifiesto de divergencias | Implementado (ADR-0144) |
| `cli/check-divergences.mjs` | Cuenta divergencias web↔nativo por clase (geométricas + capacidad + estructurales) y falla si se supera el presupuesto del manifiesto; `--report` sin gate | Implementado (ADR-0146) — en CI `core` + nightly |
| `cli/measure-shared.mjs` | % de código compartido de una app: clasifica fuentes por convención de plataforma (`*.<platform>.ts`, `serve.ts`/`head.ts` web-only) + **host code propio del dev** (`*.kt`/`*.swift` del example; lo generado cae en `build/`) y desglose `--features` — Mareas mide 90.7 % compartido y 0 líneas de Kotlin propio | Implementado (§18.1) |
| `cli/measure-engines.mjs` | Comparación de motores sobre el mismo payload: init/stress/RSS/tamaño de qjs-source, qjsc-bytecode (`qjs -c` standalone) y hermes-hbc — cierra la asimetría source-vs-bytecode del ledger histórico | Implementado (§18.1) |
| `cli/gen-zones.mjs` | Genera `zones.gen.ts` desde la TZif v2 de `/usr/share/zoneinfo` (transiciones reales + extensión POSIX hasta 2100); `--check` detecta drift — la tabla DST ya no se mantiene a mano | Implementado |
| `cli/gen-doc-data.mjs` + `cli/check-doc-sync.mjs` | Genera `docs/doc-data.json` desde el código (contratos, `WIRE_OPS`, capabilities, conteos, divergencias, API Android de `build.gradle.kts`) y reinyecta/verifica bloques `<!-- docgen:* -->` en los .md vivos + guard inline de versiones stale (ADR-0153) | Implementado — `bun run check:doc-sync` |
| `cli/build-ssr.mjs` | Build SSR autocontenido (server bundle + cliente de hidratación + fuentes) | Implementado (ADR-0141) |
| `cli/gen-*.mjs` | gen-bundle, gen-reconciler, gen-wire-corpus, gen-wire-codec, gen-manifest, gen-es5, gen-hbc, gen-qjsc, gen-host-integration, gen-signals, gen-routes, gen-route-types, gen-ssr-client, gen-worklet-src, gen-i18n-corpus, plugin-manifest | Implementado (ADR-0119 para el wire codec; ADR-0157 para qjsc) |
| `cli/run-tck.mjs` / `tck-platform.mjs` | Runner del TCK de sesión + lane de plataforma | Implementado |
| `cli/run-parity.mjs` / `run-semantics.mjs` / `run-bench.mjs` | Lanes de paridad qjs/hermes, corpus de conformidad ES5 (45 probes) y benchmarks | Implementado |
| `cli/hermes-pair.mjs` | Verifica el par hermesc↔libhermesvm (HBC 99 exacto) | Implementado |

### 15.2 Configuración de app — `elur.app.json`

```json
{
  "name": "MiApp",
  "applicationId": "com.ejemplo.miapp",
  "scheme": "miapp",
  "engine": "hermes",
  "versionName": "1.0.0", "versionCode": 1,
  "fonts": [{ "family": "MiSerif", "src": "fonts/mi-serif.ttf", "weight": 400 }]
}
```

`fonts[]` (ADR-0135): la build copia los TTF a `assets/fonts/` + `fonts.json` en Android (resolución por `ElurFontRegistry`) y a `/_elur/fonts/` + `@font-face` en web — misma fuente, mismas métricas en ambos targets. El dev host instala con `applicationId + ".dev"` — los runners lo derivan del config con `--config` para no lanzar paquetes obsoletos (lección Mareas).

### 15.3 Release y distribución Android — Implementado

- **AAB + APK**: `assembleRelease`/`bundleRelease` con R8/minify.
- **ABI splits**: APKs por ABI vía `--splits`.
- **16 KB page alignment**: `doctor` verifica la alineación de `.so` (requisito Google Play desde Android 15).
- **Firma**: `targets/android/keystore/release.properties` (gitignored) o env `ELUR_STORE_FILE/ELUR_STORE_PASSWORD/ELUR_KEY_ALIAS/ELUR_KEY_PASSWORD`; `doctor` reporta el estado (properties/env/ausente → fallback debug explícito). **Fuera de scope**: firma real del publisher — requiere credenciales externas.
- **AAR del motor**: `elur engines` empaqueta `hermesvm` como AAR Maven publicable.
- **Deps androidx adoptadas** (ADR-0114): `core` explícito, `activity` (back unificado vía `ComponentActivity` + `OnBackPressedCallback` — elimina el dual-path <33/33+/34+), `window` (viewport eager vía `WindowMetricsCalculator`), `tracing` (loops de apply a Perfetto), `profileinstaller` (estado del baseline profile en dev). Coil 3 para imágenes (ADR-0115): `fetchRemoteDecoded` (disk cache + okhttp + downsampling) delega en Coil; `ElurImageService` conserva identidad de request, waiters, budgets y purga — 16/16 tests JVM, verificado on-device con feedstress.

**Matriz de API Android** (declarada — generada desde `build.gradle.kts` por `cli/check-doc-sync.mjs`):

<!-- docgen:api-matrix -->
| compileSdk | 36 |
| targetSdk | 36 |
| minSdk | 24 |
| Guards de API en renderer | API 23+, API 29+ |
<!-- /docgen:api-matrix -->

- **Piso**: API 24 (Android 7.0) — debajo no se instala. ABIs: `arm64-v8a` + `x86_64` (solo 64-bit — Hermes V1 no soporta 32-bit).
- **Guards efectivos**: `PrecomputedText` de plataforma solo en API 29+ (bajo ella el path compat mide igual vía `PrecomputedTextCompat` — más lento, mismo resultado); `breakStrategy`/`hyphenationFrequency` con guard API 23 (muerto hoy — por debajo del piso, lo cubre el compat). El resto de diferencias de API las absorbe `androidx.core` 1.16 (a11y nodeInfo, back, window metrics).
- **Verificación real**: API 36 (Xiaomi charoite, 2026-10-04) — la matriz de APIs intermedias es cobertura declarada por compat, no medida por dispositivo. Gama baja pendiente (§11 PENDIENTES).

### 15.4 Fuera de scope del delivery actual

Publicación npm pública de `@elurjs/*`, publicación del AAR en Maven Central, SPM/xcframework para iOS, infra externa (device farm, CI multi-host, OTA, SBOM firmado). Declarado — no es deuda, es scope.

## 16. Observabilidad y herramientas — Implementado (ADR-0106)

### 16.1 Traza de módulos

`src/native/trace.ts`: buffer acotado de eventos `call`/`result`/`event` con latencias por invocación; export **NDJSON** para consumo por tooling. `elur debug --trace` lo reproduce en streaming vía `spawn` (no bloquea la sesión).

### 16.2 Eventos estructurados de dev

`elur dev --json` emite `dev.start`, `dev.build.start`, `dev.build.end`, `dev.watch` en NDJSON limpio — consumible por editores/CI.

### 16.3 Métricas nativas — Implementado (ADR-0112)

`dumpNativeHeap()` en ambos bridges; instrumentación `clock_gettime(CLOCK_MONOTONIC)` en C++; `gfxinfo` y uiautomator para verificación on-device. Regla de medición normativa: **logging por frame desactivado durante benchmarks** — el I/O de logcat contamina la medición.

- **`nativeYogaNodeCount`** (ADR-0112): JNI en ambos bridges lee `g_nodes.size()` confinado al JsThread vía `postStamped` + generation guard (un read síncrono haría race con el hilo JS); aterriza en `ElurMetrics.yogaNodeCount` por callback main. On-device: `"nodes":15`.
- **Heap JS** (ADR-0112): QuickJS `JS_ComputeMemoryUsage` (`memory_used_size`) y Hermes `instrumentation().getHeapInfo(false)` (`hermes_allocatedBytes`/`heapSize`), misma disciplina JsThread-confined; `ElurMetrics.jsHeapBytes` → `mem.jsBytes` del dump. On-device: ~2.1 MB en QuickJS.

### 16.4 Paridad geométrica e inspector — Implementado (ADR-0139/0143)

`cli/visual-parity.mjs` corre la misma app en Chromium (Playwright) y Android con la traza `ElurTrace` activa, recoge los rects por id del Display List (`data-elur-id` web ↔ `[rect]` logcat Android — mismo idMap, invariante ADR-0019) y compara en unidades lógicas. El reloj se fija igual en ambos (`?__now=` / `-e now`). Clasifica como ambiental el viewportΔ (barra de estado) y los flex-fill que lo absorben; los contenedores de solo-texto usan tolerancia de shaping — el ruido de glifos no cuenta como divergencia. `--config` deriva el paquete de `elur.app.json`. Modos `--web-only --golden <file>`/`--write-golden` comparan contra baseline commiteada (`tests/e2e/golden/`) con ±0.5px. `--matrix` (ADR-0154) repite la comparación por carril — viewports 320/390/768, `dark`, `rtl` y `font-1.3/2.0` (android-only: sin equivalente CSS) — con goldens por carril (`tests/e2e/golden/matrix/`), multi-pantalla por `--screens` (web por URL, Android por deeplink del `scheme` declarado en `elur.app.json`) y diff perceptual opcional `--perceptual` (píxeles dentro de Chromium, informativo o gate con `--perceptual-tol`). Los carriles Android corren sobre dispositivo conectado (SKIP explícito vía `adb get-state` si no hay); verificado en emulador API 35 — 21 corridas: home converge a 0 divergentes en todos los carriles no-viewport, ajustes/puerto conservan las divergencias normativas fichadas (labels de `button` plegados en el widget nativo, `list` no-virtual `display:contents`). La dirección ambiente llega a Yoga por `setViewport(…,rtl)` → `g_direction` (ADR-0155); el runner normaliza densidad Android al ancho del carril y restaura el override previo al salir.

```mermaid
flowchart LR
    APP["Misma app<br/>reloj fijado · viewport 390dp"] --> WEB["Chromium (Playwright)<br/>rects por data-elur-id"]
    APP --> AND["Android + ElurTrace<br/>[rect] por id en logcat"]
    WEB --> CMP["visual-parity.mjs<br/>±1dp · texto con tol. shaping<br/>viewportΔ/flex-fill ambiental"]
    AND --> CMP
    CMP --> GOLD{"--web-only<br/>--golden?"}
    GOLD -- sí --> BASE["golden commiteada<br/>tests/e2e/golden ±0.5px"]
    GOLD -- no --> DIFF["reporte de divergentes<br/>por nodo y propiedad"]

    classDef impl fill:#d5e8d4,stroke:#4d7a4d,color:#1a1a1a
    class APP,WEB,AND,CMP,BASE,DIFF impl
```

`elur inspect` activa el overlay de ids (`?__inspect=1` web / `-e inspect true` Android) — cajas e id por nodo, mismos ids en ambas plataformas.

**CI** (ADR-0143): job `visual-parity-web` por PR en `ci.yml` (oráculo Chromium + SSR Mareas + golden 168 nodos); workflow `android-parity.yml` nightly + manual con emulador KVM API 34 (boot+assemble ≈15 min — no es gating por PR).

### 16.5 Observabilidad de tests adicional

Property tests con fast-check sobre el wire (ADR-0119), axe-core sobre el backend web (pantalla a11y completa 0 violaciones; pantalla rota detecta `image-alt`), androidx.test on-device (`connectedDebugAndroidTest` — UIAutomator cold-launch + ATF vía `AccessibilityChecks` sobre la jerarquía real) y Macrobenchmark (módulo `:benchmark` — cold 991/966/955 ms y warm 402/350/274 ms en físico; fallback `am start -W` donde el entorno no emite slices).
